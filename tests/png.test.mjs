import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync, inflateSync } from "node:zlib";
import { shrinkPng } from "../server/png.js";
import { readPng } from "../bench/opus56/png.mjs";

const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, body) => { const head = Buffer.alloc(4), t = Buffer.concat([Buffer.from(type, "latin1"), body]), tail = Buffer.alloc(4); head.writeUInt32BE(body.length); tail.writeUInt32BE(crc(t)); return Buffer.concat([head, t, tail]); };
function png(width, height, level) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set([(x * 7) & 255, (y * 5) & 255, (x ^ y) & 255, 255], y * (width * 4 + 1) + 1 + x * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level })), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

test("an oversized screenshot shrinks to a valid PNG with identical pixels", async () => {
  // Large enough to be compressed in several joined slices.
  const big = png(1100, 1000, 1), small = await shrinkPng(big, 1000);
  assert(small.length < big.length);
  const bytes = Buffer.from(small, "base64"), types = [];
  for (let at = 8; at < bytes.length; ) {
    const size = bytes.readUInt32BE(at);
    types.push(bytes.toString("latin1", at + 4, at + 8));
    assert.equal(crc(bytes.subarray(at + 4, at + 8 + size)), bytes.readUInt32BE(at + 8 + size), "chunk checksum");
    // inflateSync also verifies the stream's own checksum
    if (types.at(-1) === "IDAT") assert.equal(inflateSync(bytes.subarray(at + 8, at + 8 + size)).length, (1100 * 4 + 1) * 1000);
    at += 12 + size;
  }
  assert.deepEqual(types, ["IHDR", "IDAT", "IEND"]);
  const a = readPng(big), b = readPng(small);
  for (let i = 0; i < 2000; i++) { const x = (i * 397) % 1100, y = (i * 211) % 1000; assert.deepEqual(b.at(x, y), a.at(x, y)); }
});

test("small, malformed or non-PNG data passes through untouched", async () => {
  const ok = png(4, 4, 6), junk = Buffer.from("not a png at all, but long enough").toString("base64");
  assert.equal(await shrinkPng(ok), ok);
  assert.equal(await shrinkPng(junk, 4), junk);
  const cut = ok.slice(0, 80);
  assert.equal(await shrinkPng(cut, 4), cut);
  assert.equal(await shrinkPng(undefined), undefined);
});
