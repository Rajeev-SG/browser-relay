// Screenshots are captured with Chromium's fast PNG encoder: same pixels, much
// quicker, but larger files. Clients that hand the image to a model have a size
// limit, so an oversized image is re-compressed here (still lossless).
import { constants, deflateRaw, inflate } from "node:zlib";
import { promisify } from "node:util";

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
    if (!data.length) return base64;
    // Compress slices on the thread pool and join them as one stream. The pixels
    // are unchanged, so the original stream's trailing checksum is still right.
    const packed = Buffer.concat(data), raw = await promisify(inflate)(packed);
    const size = Math.max(1 << 20, Math.ceil(raw.length / 8)), slices = [];
    for (let at = 0; at < raw.length; at += size) slices.push(raw.subarray(at, at + size));
    const parts = await Promise.all(slices.map((slice, i) => promisify(deflateRaw)(slice, {
      level: 6, finishFlush: i < slices.length - 1 ? constants.Z_SYNC_FLUSH : constants.Z_FINISH,
    })));
    const stream = Buffer.concat([Buffer.from([0x78, 0x9c]), ...parts, packed.subarray(-4)]);
    const smaller = Buffer.concat([SIGNATURE, ...before, chunk("IDAT", stream), ...after]).toString("base64");
    return smaller.length < base64.length ? smaller : base64;
  } catch {
    return base64;
  }
}
