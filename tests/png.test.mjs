import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync, inflateSync } from "node:zlib";
import { shrinkPng, shrinkShot } from "../server/png.js";
import { createAutomation } from "../extension/automation.js";
import { readPng } from "../bench/opus56/png.mjs";

const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, body) => { const head = Buffer.alloc(4), t = Buffer.concat([Buffer.from(type, "latin1"), body]), tail = Buffer.alloc(4); head.writeUInt32BE(body.length); tail.writeUInt32BE(crc(t)); return Buffer.concat([head, t, tail]); };
// Rows cycle through the given PNG row types, so a reader has to undo them all.
function png(width, height, level, { bpp = 4, types = [0] } = {}) {
  const stride = width * bpp + 1, raw = Buffer.alloc(stride * height), px = Buffer.alloc(raw.length);
  for (let y = 0; y < height; y++) {
    const row = y * stride + 1, type = types[y % types.length];
    raw[row - 1] = type;
    for (let x = 0; x < width; x++) px.set([(x * 7) & 255, (y * 5) & 255, (x ^ y) & 255, 255].slice(0, bpp), row + x * bpp);
    for (let i = 0; i < stride - 1; i++) {
      const a = i < bpp ? 0 : px[row + i - bpp], b = y ? px[row + i - stride] : 0, c = y && i >= bpp ? px[row + i - stride - bpp] : 0;
      const e = a + b - c, [pa, pb, pc] = [a, b, c].map((v) => Math.abs(e - v)), paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      raw[row + i] = px[row + i] - [0, a, b, (a + b) >> 1, paeth][type];
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr.set([8, bpp === 4 ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level })), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

test("an oversized screenshot shrinks to a valid PNG with identical pixels", async () => {
  // Large enough to be compressed in several joined slices.
  for (const bpp of [3, 4]) {
    const big = png(1100, 1003, 1, { bpp, types: [2, 0, 4, 1, 3] }), small = await shrinkPng(big, 1000);
    assert(small.length < big.length / 2, `${small.length} of ${big.length}`);
    const bytes = Buffer.from(small, "base64"), chunks = [];
    for (let at = 8; at < bytes.length; ) {
      const size = bytes.readUInt32BE(at);
      chunks.push(bytes.toString("latin1", at + 4, at + 8));
      assert.equal(crc(bytes.subarray(at + 4, at + 8 + size)), bytes.readUInt32BE(at + 8 + size), "chunk checksum");
      // inflateSync also verifies the stream's own checksum
      if (chunks.at(-1) === "IDAT") assert.equal(inflateSync(bytes.subarray(at + 8, at + 8 + size)).length, (1100 * bpp + 1) * 1003);
      at += 12 + size;
    }
    assert.deepEqual(chunks, ["IHDR", "IDAT", "IEND"]);
    assert(readPng(small).px.equals(readPng(big).px));
  }
});

test("the oversized image is found in every kind of reply", async () => {
  // Noise, so that the image is over the limit by itself.
  const width = 1500, height = 1000, raw = Buffer.alloc((width * 3 + 1) * height);
  for (let i = 0, s = 1; i < raw.length; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; raw[i] = i % (width * 3 + 1) ? (s >>> 16) & 127 : 0; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  const data = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]).toString("base64");
  const shot = () => ({ ok: true, format: "png", data }), size = async (reply, pick) => pick(await shrinkShot(reply)).data.length;
  for (const [reply, pick] of [
    [shot(), (r) => r],
    [{ snapshot: "", screenshot: shot() }, (r) => r.screenshot],
    [{ ok: true, task: { observation: shot() } }, (r) => r.task.observation],
    [{ ok: true, task: { observation: { snapshot: "", screenshot: shot() } } }, (r) => r.task.observation.screenshot],
    [{ ok: true, results: [{ result: { snapshot: "" } }, { result: shot() }, { ok: false }] }, (r) => r.results[1].result],
  ]) assert(await size(reply, pick) < data.length * 0.95);
  for (const plain of [undefined, null, { ok: false }, { snapshot: "x" }, { ok: true, task: {} }]) assert.deepEqual(await shrinkShot(structuredClone(plain)), plain);
});

test("only replies through the local relay use the fast encoder; remote clients get the image as before", async () => {
  const asked = [];
  const executor = createAutomation({
    resolveTab: async () => 1,
    send: async (_tab, method, params) => {
      if (method === "Page.captureScreenshot") { asked.push(params.optimizeForSpeed === true); return { data: png(4, 4, 6) }; }
      return { result: { value: { url: "", title: "", viewport: { width: 4, height: 4, scrollX: 0, scrollY: 0, dpr: 1 } } } };
    },
  });
  for (const transport of ["local", "remote"]) {
    await executor.request("POST", "/api/observe", { tabId: "t_AAAAAAAAAA", mode: "screenshot" }, transport);
    await executor.request("POST", "/api/actions", { tabId: "t_AAAAAAAAAA", observe: "screenshot", actions: [{ type: "key", key: "a" }] }, transport);
  }
  assert.deepEqual(asked, [true, true, false, false]);
});

test("small, malformed or non-PNG data passes through untouched", async () => {
  const ok = png(4, 4, 6), junk = Buffer.from("not a png at all, but long enough").toString("base64");
  assert.equal(await shrinkPng(ok), ok);
  assert.equal(await shrinkPng(junk, 4), junk);
  const cut = ok.slice(0, 80);
  assert.equal(await shrinkPng(cut, 4), cut);
  assert.equal(await shrinkPng(undefined), undefined);
});
