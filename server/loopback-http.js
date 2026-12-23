// One HTTP request over a bare socket, for one-shot CLI calls to the relay on
// this machine. Loading node:http takes ~10 ms, a quarter of a whole CLI call;
// node:net takes ~1.5 ms. HTTP/1.0 keeps it simple: one request, one reply with
// a Content-Length, which our relay always sends. Anything else (other hosts,
// credentials in the URL, https, long-lived clients) stays on node:http or fetch.
//
// Known limit: a chunked reply is refused ("fetch failed"), never half read. An
// HTTP/1.0 request must not get one, so only a local proxy in front of the relay
// that chunks regardless can hit this. Point the CLI at the relay itself.
import net from "node:net";

export function isLoopback(target) {
  const url = new URL(target);
  return url.protocol === "http:" && !url.username && !url.password && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

// Resolves and rejects like httpFetch in sdk.js.
export function loopbackFetch(target, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const url = new URL(target), payload = Buffer.from(body ?? "");
    const lines = [`${method} ${url.pathname}${url.search} HTTP/1.0`, `Host: ${url.host}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
    if (body !== undefined || method !== "GET") lines.push(`Content-Length: ${payload.length}`);
    const settle = (fn, value) => {
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      fn(value);
    };
    const fail = (cause) => settle(reject, new TypeError("fetch failed", { cause }));
    const onAbort = () => settle(reject, signal.reason);
    if (lines.some((line) => /[\r\n]/.test(line))) return reject(new TypeError("Invalid character in request"));
    const socket = net.connect({ host: url.hostname.replace(/[[\]]/g, ""), port: Number(url.port) || 80 });
    const chunks = [];
    let size = 0, bodyAt = -1, status = 0, length;
    const finish = () => {
      const text = Buffer.concat(chunks).subarray(bodyAt, length === undefined ? undefined : bodyAt + length).toString("utf8");
      settle(resolve, { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text) });
    };
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (bodyAt < 0) {
        const all = Buffer.concat(chunks), end = all.indexOf("\r\n\r\n");
        if (end < 0) return size > 65536 ? fail(new Error("Response headers too large")) : undefined;
        const head = all.subarray(0, end).toString("latin1");
        status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1]);
        if (!status || /^transfer-encoding:/im.test(head)) return fail(new Error("Not a relay response"));
        const declared = /^content-length:[ \t]*(\d+)[ \t]*$/im.exec(head);
        length = declared ? Number(declared[1]) : undefined;
        bodyAt = end + 4;
      }
      if (length !== undefined && size - bodyAt >= length) finish();
    });
    socket.on("end", () => (bodyAt >= 0 && length === undefined ? finish() : fail(new Error("socket hang up"))));
    socket.on("error", fail);
    signal.addEventListener("abort", onAbort, { once: true });
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (payload.length) socket.write(payload);
  });
}
