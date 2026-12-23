// Minimal PNG reader: proves a screenshot really shows the page state.
import { inflateSync } from "node:zlib";
export function readPng(base64) {
  const b = Buffer.from(base64, "base64");
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let off = 8, idat = [], w, h, depth, type, interlace;
  while (off < b.length) {
    const len = b.readUInt32BE(off), t = b.toString("latin1", off + 4, off + 8), d = b.subarray(off + 8, off + 8 + len);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; interlace = d[12]; }
    else if (t === "IDAT") idat.push(d);
    else if (t === "IEND") break;
    off += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !ch || interlace) throw new Error(`unsupported PNG ${depth}/${type}/${interlace}`);
  const raw = inflateSync(Buffer.concat(idat)), stride = w * ch, px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], s = y * (stride + 1) + 1, o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[o + x - ch] : 0, up = y ? px[o + x - stride] : 0, ul = y && x >= ch ? px[o + x - stride - ch] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = up; else if (f === 3) p = (a + up) >> 1;
      else if (f === 4) { const e = a + up - ul, pa = Math.abs(e - a), pb = Math.abs(e - up), pc = Math.abs(e - ul); p = pa <= pb && pa <= pc ? a : pb <= pc ? up : ul; }
      px[o + x] = (raw[s + x] + p) & 255;
    }
  }
  return { width: w, height: h, channels: ch, px, at: (x, y) => { const i = (y * w + x) * ch; return ch >= 3 ? [px[i], px[i + 1], px[i + 2]] : [px[i], px[i], px[i]]; } };
}
