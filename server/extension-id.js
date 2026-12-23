import { createHash } from "node:crypto";

// Chrome's id for an unpacked extension whose manifest has no "key": the folder
// path, hashed, with each hex digit spelled a-p. (macOS and Linux; Windows
// hashes the path differently.)
export function unpackedExtensionId(dir) {
  return createHash("sha256").update(dir).digest("hex").slice(0, 32)
    .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}
