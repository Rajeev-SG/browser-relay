export const PROTOCOL_VERSION = 2;
// Chromium's fast PNG encoder: identical pixels, far less compression time on
// photographic pages, larger files. Chrome versions without it ignore the flag.
// Only for replies through the local relay, which packs oversized images again
// (server/png.js); a remote client gets the image exactly as captured.
export const FAST_PNG = { format: "png", optimizeForSpeed: true };
export const isTaskRequest = (method, path) =>
  ["/api/read", "/api/observe"].includes(path) ||
  (method === "POST" && ["/api/actions", "/api/evaluate", "/api/tabs/focus", "/api/batch"].includes(path));
export const FEATURES = [
  "observe",
  "read",
  "ax",
  "refs",
  "frames",
  "shadow-dom",
  "diff",
  "actions",
  "tasks",
  "coordinates",
  "drag",
  "hover",
  "screenshot-mapping",
  "scoped-targets",
  "action-readiness-wait",
  "aria-check",
  "tabs",
  "observation-pages",
  "full-links",
  "sessions",
  "handoff",
  "focus",
  "assert",
  "compact-observe",
  "fast-path-batch",
  "batch",
  "observe-cache",
  "ws-rpc",
  // /api/actions honours expectUrl (a page precondition checked before any step).
  "expect-url",
  // Several CDP commands for one tab, run in order from a single message.
  "cdp-sequence",
  "select-label",
  "repeat-until",
];
export const isAutomationPath = (path) =>
  [
    "/api/observe",
    "/api/read",
    "/api/actions",
    "/api/batch",
    "/api/capabilities",
    "/api/sessions",
    "/api/session/check",
    "/api/evaluate",
    "/api/tabs/create",
    "/api/tabs/close",
    "/api/tabs/focus",
    "/api/tabs/claim",
    "/api/tabs/release",
    "/api/tabs/handoff",
  ].includes(path) || path.startsWith("/api/tasks/");

// Workflow URL preconditions. A pattern is an absolute http(s) URL in which
// `*` matches any run of characters. Everything up to the first `*` must
// spell out the full origin and the "/" after it, so a pattern can never
// match a different site (e.g. "https://a.test*" would match a.test.evil).
export function urlPatternError(pattern) {
  if (typeof pattern !== "string" || !pattern || pattern.length > 2048) return "urlPattern must be a non-empty string";
  const prefix = pattern.split("*")[0];
  let origin;
  try { origin = new URL(prefix).origin; } catch { return "urlPattern must start with an absolute URL"; }
  if (!/^https?:/.test(prefix)) return "urlPattern must be http(s)";
  if (!prefix.startsWith(origin + "/")) return "urlPattern must spell out the origin and path start before any *";
  return null;
}
export function matchesUrlPattern(pattern, href) {
  if (urlPatternError(pattern)) return false;
  const source = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`).test(String(href));
}
