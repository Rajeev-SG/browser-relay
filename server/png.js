// Screenshots are captured with Chromium's fast PNG encoder: same pixels, much
// quicker, but files that can be half as large again or more. Whoever reads the
// image has a size limit (often 5 MB, counted in bytes or in base64), so one
// that could miss it is packed again here, still lossless, to about the size
// the slow encoder makes.
import { constants, deflateRaw, inflate } from "node:zlib";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";

const deflating = promisify(deflateRaw), inflating = promisify(inflate);
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const MAX_FAST_IMAGE_CHARS = 5_000_000;

// zlib.crc32 only exists from Node 20.15; this package supports 18.
const CRC = Int32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, body) {
  const out = Buffer.allocUnsafe(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, "latin1");
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8);
  return out;
}

// PNG stores each row as the difference from a prediction: nothing, the pixel to
// the left, the one above, their mean, or whichever neighbour is nearest.
// `row` and `above` hold real pixels, with an empty pixel in front.
const nearest = (a, b, c) => { const p = b - c, q = a - c, r = p + q, pa = p < 0 ? -p : p, pb = q < 0 ? -q : q, pc = r < 0 ? -r : r; return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
function readRow(type, raw, at, n, bpp, row, above) {
  if (type === 0) for (let i = 0; i < n; i++) row[i + bpp] = raw[at + i];
  else if (type === 1) for (let i = 0; i < n; i++) row[i + bpp] = raw[at + i] + row[i];
  else if (type === 2) for (let i = 0; i < n; i++) row[i + bpp] = raw[at + i] + above[i + bpp];
  else if (type === 3) for (let i = 0; i < n; i++) row[i + bpp] = raw[at + i] + ((row[i] + above[i + bpp]) >> 1);
  else if (type === 4) for (let i = 0; i < n; i++) row[i + bpp] = raw[at + i] + nearest(row[i], above[i + bpp], above[i]);
  else throw new Error("Unknown PNG row type");
}
function writeRow(type, out, at, n, bpp, row, above) {
  if (type === 0) for (let i = 0; i < n; i++) out[at + i] = row[i + bpp];
  else if (type === 1) for (let i = 0; i < n; i++) out[at + i] = row[i + bpp] - row[i];
  else if (type === 2) for (let i = 0; i < n; i++) out[at + i] = row[i + bpp] - above[i + bpp];
  else if (type === 3) for (let i = 0; i < n; i++) out[at + i] = row[i + bpp] - ((row[i] + above[i + bpp]) >> 1);
  else for (let i = 0; i < n; i++) out[at + i] = row[i + bpp] - nearest(row[i], above[i + bpp], above[i]);
}

// The fast encoder predicts every row from the one above. Which prediction packs
// best differs per row, so take the one that leaves the least varied bytes
// (lowest entropy), judged on every fourth pixel. Slices are compressed on the
// thread pool and join into one stream; other requests get a turn in between.
async function repack(raw, stride, bpp) {
  const n = stride - 1, height = raw.length / stride, perSlice = Math.ceil(Math.max(height / 16, (1 << 20) / stride));
  const counts = new Uint32Array(5 * 256), weight = Float64Array.from({ length: n + 1 }, (_, c) => (c ? c * Math.log2(c) : 0));
  let row = new Uint8Array(n + bpp), above = new Uint8Array(n + bpp), s1 = 1, s2 = 0;
  const parts = [];
  for (let from = 0; from < height; from += perSlice) {
    const to = Math.min(height, from + perSlice), out = Buffer.allocUnsafe((to - from) * stride);
    for (let y = from, start = 0; y < to; y++, start += stride) {
      readRow(raw[y * stride], raw, y * stride + 1, n, bpp, row, above);
      counts.fill(0);
      for (let pixel = 0; pixel < n; pixel += 4 * bpp) for (let i = pixel; i < pixel + bpp; i++) {
        const x = row[i + bpp], a = row[i], b = above[i + bpp];
        counts[x]++;
        counts[256 + ((x - a) & 255)]++;
        counts[512 + ((x - b) & 255)]++;
        counts[768 + ((x - ((a + b) >> 1)) & 255)]++;
        counts[1024 + ((x - nearest(a, b, above[i])) & 255)]++;
      }
      let best = 0, most = -1;
      for (let type = 0; type < 5; type++) {
        let sum = 0;
        for (let v = type * 256, end = v + 256; v < end; v++) sum += weight[counts[v]];
        if (sum > most) { most = sum; best = type; }
      }
      out[start] = best;
      writeRow(best, out, start + 1, n, bpp, row, above);
      [row, above] = [above, row];
    }
    for (let i = 0; i < out.length; ) {
      for (const end = Math.min(i + 3800, out.length); i < end; i++) { s1 += out[i]; s2 += s1; }
      s1 %= 65521; s2 %= 65521;
    }
    parts.push(deflating(out, { level: 6, finishFlush: to < height ? constants.Z_SYNC_FLUSH : constants.Z_FINISH }));
    await setImmediate();
  }
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(((s2 << 16) | s1) >>> 0);
  return Buffer.concat([Buffer.from([0x78, 0x9c]), ...(await Promise.all(parts)), checksum]);
}

/** Returns a smaller base64 PNG with identical pixels, or the input unchanged. */
export async function shrinkPng(base64, limit = MAX_FAST_IMAGE_CHARS) {
  if (typeof base64 !== "string" || base64.length <= limit) return base64;
  try {
    const png = Buffer.from(base64, "base64");
    if (!png.subarray(0, 8).equals(SIGNATURE)) return base64;
    const before = [], after = [], data = [];
    for (let at = 8; at < png.length; ) {
      const size = png.readUInt32BE(at), type = png.toString("latin1", at + 4, at + 8);
      const whole = png.subarray(at, at + 12 + size);
      if (type === "IDAT") data.push(png.subarray(at + 8, at + 8 + size));
      else (data.length ? after : before).push(whole);
      at += 12 + size;
    }
    // Chromium writes 8-bit RGB or RGBA, not interlaced. Leave anything else be.
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)], bpp = { 2: 3, 6: 4 }[png[25]], stride = width * bpp + 1;
    if (!data.length || png[24] !== 8 || !bpp || png[28]) return base64;
    const raw = await inflating(Buffer.concat(data));
    if (raw.length !== stride * height) return base64;
    const smaller = Buffer.concat([SIGNATURE, ...before, chunk("IDAT", await repack(raw, stride, bpp)), ...after]).toString("base64");
    return smaller.length < base64.length ? smaller : base64;
  } catch {
    return base64;
  }
}

/** Does that for the screenshot inside an observation, action or batch reply. */
export async function shrinkShot(reply) {
  if (Array.isArray(reply?.results)) await Promise.all(reply.results.map((entry) => shrinkShot(entry?.result)));
  const observation = reply?.task?.observation ?? reply, shot = observation?.screenshot ?? observation;
  if (shot?.format === "png") shot.data = await shrinkPng(shot.data);
  return reply;
}
