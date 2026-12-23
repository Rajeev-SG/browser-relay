#!/usr/bin/env node
import { createServer } from "node:http";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { WebSocketServer, WebSocket } from "ws";
import { SNAPSHOT_JS } from "./snapshot.js";
import { buildWaitExpression, buildWaitWatch, normalizeWaitOptions } from "../extension/wait.js";
import { createCdpBridge } from "./cdp-bridge.js";
import { shrinkPng, shrinkShot } from "./png.js";
import { createNavigationWatch, NAV_SETTLE_MS } from "./navigation.js";
import { unpackedExtensionId } from "./extension-id.js";
import { FAST_PNG, isAutomationPath, isTaskRequest, PROTOCOL_VERSION } from "../extension/protocol.js";
let executorInfo = null;
// True when the connected extension runs code from another release than this
// relay (older builds don't report `build` at all).
const executorStale = () => !!executorInfo && executorInfo.build !== RELAY_VERSION;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const __pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const RELAY_HOST = process.env.BROWSER_RELAY_HOST || "127.0.0.1";
const RELAY_PORT = parseInt(process.env.BROWSER_RELAY_PORT || "18795", 10);
const RELAY_VERSION = JSON.parse(readFileSync(join(__pkgDir, "package.json"), "utf-8")).version;
const PING_INTERVAL_MS = 5_000;
const COMMAND_TIMEOUT_MS = 30_000;
const EXTENSION_GRACE_MS = 20_000;
const MAX_BODY_SIZE = 64 * 1024; // 64KB
const MAX_BATCH_BODY_SIZE = 512 * 1024; // 512KB for /api/batch
// Experimental client surfaces are off unless named here (comma list:
// "batch" for /api/batch, "ws" for the /ws RPC endpoint, or "all").
const EXPERIMENTAL = new Set((process.env.BROWSER_RELAY_EXPERIMENTAL || "").split(",").map((s) => s.trim()).filter(Boolean));
const experimentalEnabled = (name) => EXPERIMENTAL.has(name) || EXPERIMENTAL.has("all");
const featureDisabled = (name, what) =>
  new ApiError(404, "feature_disabled", `${what} is experimental and off; start the daemon with BROWSER_RELAY_EXPERIMENTAL=${name} to enable it`);
const MAX_CONSOLE_ENTRIES = 1_000;
const MAX_DOWNLOAD_ENTRIES = 1_000;
const MAX_NETWORK_ENTRIES = 1_000;

const serverStartTime = Date.now();

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------
const LOG_DIR = process.env.BROWSER_RELAY_LOG_DIR || join(homedir(), "Library/Logs/browser-relay");
const LOG_MAX_BYTES = (() => {
  const n = Number(process.env.BROWSER_RELAY_LOG_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5 * 1024 * 1024;
})();
const LOG_ROTATIONS = 3;
// Under launchd stdout is the legacy /tmp file; the collector also reads the
// persistent file, so service processes write JSON only to the persistent one.
const SERVICE_LOGS_TO_FILE = process.platform === "darwin" && Boolean(process.env.XPC_SERVICE_NAME);
const LOG_TO_FILE = !process.env.NODE_TEST_CONTEXT || Boolean(process.env.BROWSER_RELAY_LOG_DIR);

function resolveLogProfile() {
  const fromEnv = process.env.BROWSER_RELAY_PROFILE;
  const fromLaunchd = (process.env.XPC_SERVICE_NAME || "").match(/^org\.browser-relay\.(.+)\.service$/)?.[1];
  const raw = (fromEnv || fromLaunchd || "").replace(/[^A-Za-z0-9._-]/g, "");
  return raw && raw !== "default" ? raw : "";
}

let logFilePath = null;
let logFileBytes = 0;
if (LOG_TO_FILE) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    const profile = resolveLogProfile();
    logFilePath = join(LOG_DIR, profile ? `browser-relay-${profile}.log` : "browser-relay.log");
  } catch {
    logFilePath = null;
  }
  if (logFilePath) {
    try { logFileBytes = statSync(logFilePath).size; } catch { logFileBytes = 0; }
  }
}

function rotateLogFile() {
  for (let i = LOG_ROTATIONS - 1; i >= 1; i--) {
    const from = `${logFilePath}.${i}`;
    if (!existsSync(from)) continue;
    try { unlinkSync(`${logFilePath}.${i + 1}`); } catch { /* absent */ }
    renameSync(from, `${logFilePath}.${i + 1}`);
  }
  try { unlinkSync(`${logFilePath}.${LOG_ROTATIONS + 1}`); } catch { /* absent */ }
  renameSync(logFilePath, `${logFilePath}.1`);
  logFileBytes = 0;
}

function appendLogLine(line) {
  if (!logFilePath) return false;
  const data = `${line}\n`;
  const bytes = Buffer.byteLength(data);
  try {
    if (logFileBytes > 0 && logFileBytes + bytes > LOG_MAX_BYTES) rotateLogFile();
  } catch { /* keep appending to the current file if rotation fails */ }
  try {
    appendFileSync(logFilePath, data);
    logFileBytes += bytes;
    return true;
  } catch {
    return false;
  }
}

function log(event, level, data = {}) {
  const timestamp = new Date().toISOString();
  const line = JSON.stringify({ timestamp, event, level, ...data });
  const written = appendLogLine(line);
  if (!SERVICE_LOGS_TO_FILE || !written) console.log(line);
}

const LOG = {
  info: (event, data) => log(event, "info", data),
  warn: (event, data) => log(event, "warn", data),
  error: (event, data) => log(event, "error", data),
};

class ApiError extends Error {
  constructor(status, code, message, { retryable = false, details = undefined } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Extension WebSocket state
// ---------------------------------------------------------------------------
let extensionWs = null;
let extensionConnectedSince = null;
let extensionRemoteAddress = null;
let extensionProtocolError = null;

const PUBLIC_TAB_ID_PATTERN = /^t_[A-Za-z0-9_-]{10}$/;
const connectedTargets = new Map(); // sessionId -> { sessionId, tabId, targetId, targetInfo }
let nextExtensionId = 1;
let commandsSent = 0;
const pendingCommands = new Map();
const cdpBridge = createCdpBridge({targets:()=>connectedTargets,send:sendToExtension,ensure:ensureExtension});
let nextConsoleEntryId = 1;
let consoleEntries = [];
const consoleEnabledSessions = new Set();
let nextNetworkEntryId = 1;
let networkEntries = [];
const networkEnabledSessions = new Set();
let nextDownloadEntryId = 1;
let downloadEntries = [];

let pingTimer = null;
let graceTimer = null;
const reconnectWaiters = new Set();

function extensionConnected() {
  return extensionWs?.readyState === WebSocket.OPEN;
}

function flushReconnectWaiters(connected) {
  for (const waiter of reconnectWaiters) waiter(connected);
  reconnectWaiters.clear();
}

function clearGraceTimer() {
  if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
}

function scheduleGraceCleanup() {
  clearGraceTimer();
  graceTimer = setTimeout(() => {
    graceTimer = null;
    if (!extensionConnected()) { connectedTargets.clear(); flushReconnectWaiters(false); }
  }, EXTENSION_GRACE_MS);
}

function waitForExtension(timeoutMs = 3_000) {
  if (extensionConnected()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const waiter = (connected) => { if (settled) return; settled = true; clearTimeout(timer); reconnectWaiters.delete(waiter); resolve(connected); };
    const timer = setTimeout(() => waiter(false), timeoutMs);
    reconnectWaiters.add(waiter);
  });
}

// ---------------------------------------------------------------------------
// Send CDP command to extension
// ---------------------------------------------------------------------------
// The automation session an HTTP request acts for (its `sessionId` query or
// body field). Legacy tab commands forward it so the extension's lease check
// lets the session that claimed a tab keep using it. Raw CDP clients have none.
const leaseContext = new AsyncLocalStorage();
// Navigations in progress, each following the events of its own tab.
const navigationWatches = new Map();

function sendToExtension(method, params, sessionId) {
  const ws = extensionWs;
  const leaseSessionId = leaseContext.getStore()?.sessionId;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(new ApiError(503, "extension_not_connected", "Extension not connected", { retryable: true }));
  }
  const id = nextExtensionId++;
  commandsSent++;
  const payload = { id, method: "forwardCDPCommand", params: { method, params, ...(sessionId ? { sessionId } : {}), ...(leaseSessionId ? { leaseSessionId } : {}) } };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCommands.delete(id);
      reject(new ApiError(504, "cdp_timeout", `CDP command timeout: ${method}`, { retryable: true, details: { method } }));
    }, COMMAND_TIMEOUT_MS);
    pendingCommands.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
      timer,
    });
    try { ws.send(JSON.stringify(payload)); }
    catch (err) { clearTimeout(timer); pendingCommands.delete(id); reject(err instanceof Error ? err : new Error(String(err))); }
  });
}

// Ordered commands for one tab. One round trip when the extension can run the
// list itself, otherwise one awaited command after another as before.
async function sendSequence(steps, sessionId) {
  if (executorInfo?.features.includes("cdp-sequence"))
    return (await sendToExtension("BrowserRelay.sequence", { steps }, sessionId))?.results || [];
  const results = [];
  for (const step of steps) {
    const result = await sendToExtension(step.method, step.params, sessionId);
    results.push(result);
    if (step.gate && !result?.result?.value) break;
  }
  return results;
}
const keyStep = (type, params) => ({ method: "Input.dispatchKeyEvent", params: { type, ...params } });

// ---------------------------------------------------------------------------
// Resolve target
// ---------------------------------------------------------------------------
function resolveSession(tabId) {
  if (extensionProtocolError) {
    throw new ApiError(409, "extension_upgrade_required", extensionProtocolError);
  }
  if (tabId) {
    for (const t of connectedTargets.values()) { if (t.tabId === tabId) return t.sessionId; }
    throw new ApiError(404, "tab_not_found", `No attached tab with id: ${tabId}`, { details: { tabId } });
  }
  let last = null;
  for (const t of connectedTargets.values()) last = t;
  if (!last) throw new ApiError(409, "no_attached_tabs", "No attached tabs. Install the Browser Relay extension and open a tab.", { retryable: true });
  return last.sessionId;
}

function resolveTab(tabId) {
  return resolveSession(tabId);
}

function boundedNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function targetForSession(sessionId) {
  return connectedTargets.get(sessionId) || null;
}

function remoteObjectValue(obj) {
  if (!obj || typeof obj !== "object") return "";
  if ("value" in obj) return obj.value;
  if ("unserializableValue" in obj) return obj.unserializableValue;
  return obj.description || obj.type || "";
}

function stringifyConsoleValue(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  try { return JSON.stringify(value); }
  catch { return String(value); }
}

function appendConsoleEntry(entry) {
  consoleEntries.push({ id: nextConsoleEntryId++, receivedAt: new Date().toISOString(), ...entry });
  if (consoleEntries.length > MAX_CONSOLE_ENTRIES) {
    consoleEntries = consoleEntries.slice(-MAX_CONSOLE_ENTRIES);
  }
}

function appendConsoleEvent(sessionId, method, params = {}, eventTabId = "") {
  const target = targetForSession(sessionId);
  const base = {
    sessionId: sessionId || "",
    tabId: target?.tabId || (PUBLIC_TAB_ID_PATTERN.test(eventTabId) ? eventTabId : ""),
    url: target?.targetInfo?.url || "",
    title: target?.targetInfo?.title || "",
  };

  if (method === "Runtime.consoleAPICalled") {
    const args = (params.args || []).map(remoteObjectValue);
    appendConsoleEntry({
      ...base,
      source: "runtime",
      level: params.type || "log",
      text: args.map(stringifyConsoleValue).join(" "),
      args,
      stackTrace: params.stackTrace || null,
      timestamp: params.timestamp || null,
    });
    return;
  }

  if (method === "Runtime.exceptionThrown") {
    const details = params.exceptionDetails || {};
    appendConsoleEntry({
      ...base,
      source: "runtime",
      level: "error",
      text: details.exception?.description || details.text || "Uncaught exception",
      exceptionDetails: details,
      timestamp: params.timestamp || null,
    });
    return;
  }

  if (method === "Log.entryAdded") {
    const entry = params.entry || {};
    appendConsoleEntry({
      ...base,
      source: entry.source || "log",
      level: entry.level || "info",
      text: entry.text || "",
      lineNumber: entry.lineNumber,
      url: entry.url || base.url,
      networkRequestId: entry.networkRequestId,
      timestamp: entry.timestamp || null,
    });
  }
}

const SENSITIVE_NETWORK_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "set-cookie",
]);

function redactNetworkHeaders(headers = {}) {
  const redacted = {};
  if (!headers || typeof headers !== "object") return redacted;
  for (const [name, value] of Object.entries(headers)) {
    redacted[name] = SENSITIVE_NETWORK_HEADERS.has(String(name).toLowerCase()) ? "[redacted]" : value;
  }
  return redacted;
}

function appendNetworkEntry(entry) {
  networkEntries.push({ id: nextNetworkEntryId++, receivedAt: new Date().toISOString(), ...entry });
  if (networkEntries.length > MAX_NETWORK_ENTRIES) {
    networkEntries = networkEntries.slice(-MAX_NETWORK_ENTRIES);
  }
}

function appendNetworkEvent(sessionId, method, params = {}, eventTabId = "") {
  const target = targetForSession(sessionId);
  const base = {
    sessionId: sessionId || "",
    tabId: target?.tabId || (PUBLIC_TAB_ID_PATTERN.test(eventTabId) ? eventTabId : ""),
    pageUrl: target?.targetInfo?.url || "",
    title: target?.targetInfo?.title || "",
    requestId: params.requestId || "",
    timestamp: params.timestamp ?? null,
  };

  if (method === "Network.requestWillBeSent") {
    const request = params.request || {};
    appendNetworkEntry({
      ...base,
      type: "request",
      url: request.url || params.documentURL || "",
      method: request.method || "",
      documentURL: params.documentURL || "",
      frameId: params.frameId || "",
      resourceType: params.type || "",
      wallTime: params.wallTime ?? null,
      initiator: params.initiator || null,
      request: {
        url: request.url || "",
        method: request.method || "",
        headers: redactNetworkHeaders(request.headers),
      },
    });
    return;
  }

  if (method === "Network.responseReceived") {
    const response = params.response || {};
    appendNetworkEntry({
      ...base,
      type: "response",
      url: response.url || "",
      status: response.status ?? null,
      statusText: response.statusText || "",
      mimeType: response.mimeType || "",
      protocol: response.protocol || "",
      remoteIPAddress: response.remoteIPAddress || "",
      remotePort: response.remotePort ?? null,
      fromDiskCache: !!response.fromDiskCache,
      fromServiceWorker: !!response.fromServiceWorker,
      resourceType: params.type || "",
      response: {
        url: response.url || "",
        status: response.status ?? null,
        statusText: response.statusText || "",
        headers: redactNetworkHeaders(response.headers),
        mimeType: response.mimeType || "",
      },
    });
    return;
  }

  if (method === "Network.loadingFinished") {
    appendNetworkEntry({
      ...base,
      type: "finished",
      encodedDataLength: params.encodedDataLength ?? null,
    });
    return;
  }

  if (method === "Network.loadingFailed") {
    appendNetworkEntry({
      ...base,
      type: "failed",
      resourceType: params.type || "",
      errorText: params.errorText || "",
      canceled: !!params.canceled,
      blockedReason: params.blockedReason || "",
    });
  }
}

async function enableConsoleCapture(sessionId) {
  if (!sessionId || consoleEnabledSessions.has(sessionId)) return;
  consoleEnabledSessions.add(sessionId);
  try { await sendToExtension("Runtime.enable", {}, sessionId); }
  catch (err) {
    consoleEnabledSessions.delete(sessionId);
    throw err;
  }
  await sendToExtension("Log.enable", {}, sessionId).catch(() => {});
}

async function enableNetworkCapture(sessionId) {
  if (!sessionId || networkEnabledSessions.has(sessionId)) return;
  networkEnabledSessions.add(sessionId);
  try { await sendToExtension("Network.enable", {}, sessionId); }
  catch (err) {
    networkEnabledSessions.delete(sessionId);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Handle extension messages
// ---------------------------------------------------------------------------
function appendDownloadEvent(type, params = {}) {
  const entry = {
    eventId: nextDownloadEntryId++,
    receivedAt: new Date().toISOString(),
    type,
    ...params,
  };
  if (params.id !== undefined && entry.downloadId === undefined) {
    entry.downloadId = params.id;
  }
  downloadEntries.push(entry);
  if (downloadEntries.length > MAX_DOWNLOAD_ENTRIES) {
    downloadEntries = downloadEntries.slice(-MAX_DOWNLOAD_ENTRIES);
  }
}

function onExtensionMessage(data) {
  let msg;
  try { msg = JSON.parse(typeof data === "string" ? data : data.toString()); } catch { return; }

  if (msg?.method === 'BrowserRelay.hello') {
    const info=msg.params;
    if (Number.isInteger(info?.protocolVersion) && typeof info.extensionVersion==='string' && typeof info.runtimeId==='string' && Array.isArray(info.features))
      executorInfo={protocolVersion:info.protocolVersion,extensionVersion:info.extensionVersion,...(typeof info.build==='string'?{build:info.build}:{}),runtimeId:info.runtimeId,features:info.features};
    for (const done of [...helloWaiters]) done();
    return;
  }
  if (msg?.method === "pong") return;

  if (typeof msg?.id === "number" && (msg.result !== undefined || msg.error !== undefined)) {
    const pending = pendingCommands.get(msg.id);
    if (!pending) return;
    pendingCommands.delete(msg.id);
    if (msg.error) pending.reject(typeof msg.error === "object" ? new ApiError(msg.error.status || 500,msg.error.code || "cdp_error",msg.error.message || "Browser command failed") : new Error(String(msg.error)));
    else pending.resolve(msg.result);
    return;
  }

  if (msg?.method === "forwardCDPEvent") {
    const cdpMethod = msg.params?.method;
    const cdpParams = msg.params?.params;
    const eventSessionId = msg.params?.sessionId;
    const eventTabId = msg.params?.tabId;
    cdpBridge.event(cdpMethod, cdpParams, eventSessionId);
    for (const [watch, session] of navigationWatches) if (session === eventSessionId) watch.event(cdpMethod, cdpParams);

    if (eventSessionId && (
      cdpMethod === "Runtime.consoleAPICalled" ||
      cdpMethod === "Runtime.exceptionThrown" ||
      cdpMethod === "Log.entryAdded"
    )) {
      appendConsoleEvent(eventSessionId, cdpMethod, cdpParams, eventTabId);
    }

    if (eventSessionId && (
      cdpMethod === "Network.requestWillBeSent" ||
      cdpMethod === "Network.responseReceived" ||
      cdpMethod === "Network.loadingFinished" ||
      cdpMethod === "Network.loadingFailed"
    )) {
      appendNetworkEvent(eventSessionId, cdpMethod, cdpParams, eventTabId);
    }

    if (cdpMethod === "BrowserRelay.downloadCreated") {
      appendDownloadEvent("created", cdpParams);
      return;
    }
    if (cdpMethod === "BrowserRelay.downloadChanged") {
      appendDownloadEvent("changed", cdpParams);
      return;
    }
    if (cdpMethod === "BrowserRelay.downloadErased") {
      appendDownloadEvent("erased", cdpParams);
      return;
    }

    if (cdpMethod === "Target.attachedToTarget") {
      const { sessionId, tabId, targetInfo } = cdpParams || {};
      if (sessionId && PUBLIC_TAB_ID_PATTERN.test(tabId) && targetInfo?.targetId && (targetInfo?.type ?? "page") === "page") {
        const duplicate = [...connectedTargets.values()].find((target) => target.tabId === tabId && target.sessionId !== sessionId);
        if (duplicate) {
          LOG.warn("target.attach.duplicate_tab_id", { tabId, sessionId });
          return;
        }
        connectedTargets.set(sessionId, { sessionId, tabId, targetId: targetInfo.targetId, targetInfo });
        void enableConsoleCapture(sessionId).catch((err) => LOG.warn("console.enable.failed", { sessionId, error: err.message || String(err) }));
        void enableNetworkCapture(sessionId).catch((err) => LOG.warn("network.enable.failed", { sessionId, error: err.message || String(err) }));
      } else if (sessionId && targetInfo?.targetId && (targetInfo?.type ?? "page") === "page" && !PUBLIC_TAB_ID_PATTERN.test(eventTabId)) {
        extensionProtocolError = "The Browser Relay extension is too old for short tab IDs. Reload the extension and try again.";
        LOG.warn("target.attach.invalid_tab_id", { sessionId });
      }
    } else if (cdpMethod === "Target.detachedFromTarget") {
      const { sessionId, targetId } = cdpParams || {};
      if (sessionId) { connectedTargets.delete(sessionId); consoleEnabledSessions.delete(sessionId); networkEnabledSessions.delete(sessionId); }
      else if (targetId) { for (const [sid, t] of connectedTargets) { if (t.targetId === targetId) { connectedTargets.delete(sid); consoleEnabledSessions.delete(sid); networkEnabledSessions.delete(sid); } } }
    } else if (cdpMethod === "Target.targetInfoChanged") {
      const info = cdpParams?.targetInfo;
      if (info?.targetId) { for (const [sid, t] of connectedTargets) { if (t.targetId === info.targetId) { connectedTargets.set(sid, { ...t, targetInfo: { ...t.targetInfo, ...info } }); } } }
    } else if (cdpMethod === "Target.targetDestroyed" || cdpMethod === "Target.targetCrashed") {
      const targetId = cdpParams?.targetId;
      if (targetId) { for (const [sid, t] of connectedTargets) { if (t.targetId === targetId) { connectedTargets.delete(sid); consoleEnabledSessions.delete(sid); networkEnabledSessions.delete(sid); } } }
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
  res.end(payload);
}

function defaultErrorCode(status, message) {
  if (status === 400) return "bad_request";
  if (status === 404) return String(message).startsWith("Unknown API endpoint:") ? "endpoint_not_found" : "not_found";
  if (status === 503) return "service_unavailable";
  return "internal_error";
}

function errorResponse(res, status, message, options = {}) {
  const code = options.code || defaultErrorCode(status, message);
  const body = {
    ok: false,
    error: message,
    message,
    code,
    status,
    retryable: options.retryable === true,
  };
  if (options.details !== undefined) body.details = options.details;
  jsonResponse(res, status, body);
}

function writeError(res, err) {
  if (err instanceof ApiError) {
    return errorResponse(res, err.status, err.message, {
      code: err.code,
      retryable: err.retryable,
      details: err.details,
    });
  }
  const message = err instanceof Error ? err.message : String(err);
  return errorResponse(res, 500, message, { code: "internal_error" });
}

function validationError(res, message, field) {
  return errorResponse(res, 400, message, {
    code: "invalid_request",
    details: field ? { field } : undefined,
  });
}

function elementNotFound(selector) {
  return {
    ok: false,
    error: `Element not found: ${selector}`,
    message: `Element not found: ${selector}`,
    code: "element_not_found",
    status: 200,
    retryable: false,
    details: { selector },
  };
}

async function readBody(req, maxSize = MAX_BODY_SIZE) {
  const chunks = []; let totalSize = 0;
  for await (const chunk of req) {
    totalSize += chunk.length;
    if (totalSize > maxSize) throw new ApiError(413, "request_body_too_large", `Request body too large (max ${Math.round(maxSize / 1024)}KB)`);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (!raw.trim()) return {};
  let body;
  try { body = JSON.parse(raw); } catch { throw new ApiError(400, "invalid_json", "Invalid JSON in request body"); }
  const lease = leaseContext.getStore();
  if (lease && typeof body?.sessionId === "string" && body.sessionId) lease.sessionId = body.sessionId;
  return body;
}

// Automation requests need the executor's hello (protocol, runtime id,
// features), which arrives just after the socket opens.
const helloWaiters = new Set();
async function ensureExecutor(timeoutMs = 3_000) {
  await ensureExtension();
  if (executorInfo) return;
  await new Promise((resolve) => {
    const done = () => { clearTimeout(timer); helloWaiters.delete(done); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    helloWaiters.add(done);
  });
}

async function ensureExtension() {
  if (extensionConnected()) return;
  const reconnected = await waitForExtension(3_000);
  if (!reconnected || !extensionConnected()) {
    throw new ApiError(503, "extension_not_connected", "Extension not connected. Is the browser running with the extension?", { retryable: true });
  }
}

const NAMED_KEYS = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  del: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
};

function modifierMaskFrom(body, comboParts = []) {
  let modifiers = Number.isInteger(body.modifiers) ? body.modifiers : 0;
  const names = new Set(comboParts.map((part) => part.toLowerCase()));
  if (body.alt === true || names.has("alt") || names.has("option")) modifiers |= 1;
  if (body.ctrl === true || body.control === true || names.has("ctrl") || names.has("control")) modifiers |= 2;
  if (body.meta === true || body.cmd === true || body.command === true || names.has("meta") || names.has("cmd") || names.has("command")) modifiers |= 4;
  if (body.shift === true || names.has("shift")) modifiers |= 8;
  return modifiers;
}

function keyDefinition(rawKey, modifiers, explicitText) {
  const raw = String(rawKey || "").trim();
  if (!raw) return null;
  const named = NAMED_KEYS[raw.toLowerCase()];
  if (named) {
    // Without its character, Enter reaches the page as a key but submits no form.
    const text = named.key === "Enter" && !modifiers ? "\r" : named.text;
    return { ...named, text: explicitText ?? text ?? "" };
  }

  if (raw.length === 1) {
    const upper = raw.toUpperCase();
    const hasCommandModifier = (modifiers & 1) || (modifiers & 2) || (modifiers & 4);
    if (/^[A-Z]$/i.test(raw)) {
      const key = hasCommandModifier && !(modifiers & 8) ? raw.toLowerCase() : raw;
      return {
        key,
        code: `Key${upper}`,
        windowsVirtualKeyCode: upper.charCodeAt(0),
        text: explicitText ?? (hasCommandModifier ? "" : raw),
      };
    }
    if (/^\d$/.test(raw)) {
      return {
        key: raw,
        code: `Digit${raw}`,
        windowsVirtualKeyCode: raw.charCodeAt(0),
        text: explicitText ?? (hasCommandModifier ? "" : raw),
      };
    }
    return {
      key: raw,
      code: raw === " " ? "Space" : "",
      windowsVirtualKeyCode: raw.charCodeAt(0),
      text: explicitText ?? (hasCommandModifier ? "" : raw),
    };
  }

  return { key: raw, code: raw, windowsVirtualKeyCode: 0, text: explicitText ?? "" };
}

function normalizeKeyInput(body) {
  let rawCombo = "";
  if (typeof body.combo === "string" && body.combo.trim()) rawCombo = body.combo;
  else if (typeof body.key === "string" && body.key.trim()) rawCombo = body.key;
  if (!rawCombo) return null;
  const parts = rawCombo.split("+").map((part) => part.trim()).filter(Boolean);
  const keyPart = parts.length ? parts[parts.length - 1] : rawCombo;
  const modifiers = modifierMaskFrom(body, parts.slice(0, -1));
  const explicitText = typeof body.text === "string" ? body.text : undefined;
  const definition = keyDefinition(keyPart, modifiers, explicitText);
  if (!definition) return null;
  return {
    key: definition.key,
    code: body.code || definition.code || definition.key,
    windowsVirtualKeyCode: body.windowsVirtualKeyCode || definition.windowsVirtualKeyCode || 0,
    nativeVirtualKeyCode: body.nativeVirtualKeyCode || body.windowsVirtualKeyCode || definition.windowsVirtualKeyCode || 0,
    text: definition.text || "",
    modifiers,
  };
}

async function dispatchKeyPress(sessionId, input) {
  const base = {
    key: input.key,
    code: input.code,
    windowsVirtualKeyCode: input.windowsVirtualKeyCode,
    nativeVirtualKeyCode: input.nativeVirtualKeyCode,
    modifiers: input.modifiers,
  };
  const down = input.text ? { ...base, text: input.text, unmodifiedText: input.text } : base;
  await sendSequence([keyStep("keyDown", down), keyStep("keyUp", base)], sessionId);
}

// ---------------------------------------------------------------------------
// API route handlers
// ---------------------------------------------------------------------------

async function handleTabs(_req, res) {
  if (extensionProtocolError) {
    throw new ApiError(409, "extension_upgrade_required", extensionProtocolError);
  }
  const tabs = [];
  for (const t of connectedTargets.values()) {
    tabs.push({ id: t.tabId, title: t.targetInfo?.title || "", url: t.targetInfo?.url || "" });
  }
  jsonResponse(res, 200, { ok: true, tabs });
}

async function handleConsole(req, res) {
  await ensureExtension();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const tabId = url.searchParams.get("tabId") || undefined;
  const level = url.searchParams.get("level") || undefined;
  const clear = url.searchParams.get("clear") === "true";
  const limit = boundedNumber(url.searchParams.get("limit"), 100, 0, 1_000);

  if (tabId) {
    await enableConsoleCapture(resolveTab(tabId)).catch(() => {});
  } else {
    await Promise.all([...connectedTargets.keys()].map((sessionId) => enableConsoleCapture(sessionId).catch(() => {})));
  }

  let entries = consoleEntries;
  if (tabId) entries = entries.filter((entry) => entry.tabId === tabId);
  if (level) entries = entries.filter((entry) => entry.level === level);
  const matchedTotal = entries.length;
  const selected = limit === 0 ? [] : entries.slice(-limit);

  if (clear) {
    const ids = new Set(selected.map((entry) => entry.id));
    consoleEntries = consoleEntries.filter((entry) => !ids.has(entry.id));
  }

  jsonResponse(res, 200, { ok: true, entries: selected, count: selected.length, total: matchedTotal, storedTotal: consoleEntries.length });
}

async function handleConsoleClear(req, res) {
  await ensureExtension();
  const body = await readBody(req);
  const tabId = body.tabId;
  const level = body.level;
  const before = consoleEntries.length;
  consoleEntries = consoleEntries.filter((entry) => {
    if (tabId && entry.tabId !== tabId) return true;
    if (level && entry.level !== level) return true;
    return false;
  });
  jsonResponse(res, 200, { ok: true, cleared: before - consoleEntries.length, total: consoleEntries.length });
}

function filteredNetworkEntries(filters) {
  let entries = networkEntries;
  if (filters.tabId) entries = entries.filter((entry) => entry.tabId === filters.tabId);
  if (filters.type) entries = entries.filter((entry) => entry.type === filters.type);
  if (filters.method) entries = entries.filter((entry) => String(entry.method || entry.request?.method || "").toUpperCase() === String(filters.method).toUpperCase());
  if (filters.status) entries = entries.filter((entry) => Number(entry.status ?? entry.response?.status) === Number(filters.status));
  if (filters.requestId) entries = entries.filter((entry) => entry.requestId === filters.requestId);
  if (filters.url) entries = entries.filter((entry) => String(entry.url || entry.request?.url || entry.response?.url || "").includes(filters.url));
  return entries;
}

async function handleNetwork(req, res) {
  await ensureExtension();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  await Promise.all([...connectedTargets.keys()].map((sessionId) => enableNetworkCapture(sessionId).catch(() => {})));

  const filters = {
    tabId: url.searchParams.get("tabId") || undefined,
    type: url.searchParams.get("type") || undefined,
    method: url.searchParams.get("method") || undefined,
    status: url.searchParams.get("status") || undefined,
    requestId: url.searchParams.get("requestId") || undefined,
    url: url.searchParams.get("url") || undefined,
  };
  const clear = url.searchParams.get("clear") === "true";
  const limit = boundedNumber(url.searchParams.get("limit"), 100, 0, MAX_NETWORK_ENTRIES);
  const matched = filteredNetworkEntries(filters);
  const selected = limit === 0 ? [] : matched.slice(-limit);

  if (clear) {
    const ids = new Set(selected.map((entry) => entry.id));
    networkEntries = networkEntries.filter((entry) => !ids.has(entry.id));
  }

  jsonResponse(res, 200, { ok: true, entries: selected, count: selected.length, total: matched.length, storedTotal: networkEntries.length });
}

async function handleNetworkClear(req, res) {
  await ensureExtension();
  const body = await readBody(req);
  const filters = {
    tabId: body.tabId,
    type: body.type,
    method: body.method,
    status: body.status,
    requestId: body.requestId,
    url: body.url,
  };
  const before = networkEntries.length;
  if (Object.values(filters).some((value) => value !== undefined && value !== null && value !== "")) {
    const ids = new Set(filteredNetworkEntries(filters).map((entry) => entry.id));
    networkEntries = networkEntries.filter((entry) => !ids.has(entry.id));
  } else {
    networkEntries = [];
  }
  jsonResponse(res, 200, { ok: true, cleared: before - networkEntries.length, total: networkEntries.length });
}

async function handleNavigate(req, res) {
  const body = await readBody(req);
  const url = body.url;
  if (!url || typeof url !== "string") return validationError(res, "url is required", "url");
  await ensureExtension();
  let sessionId;
  try {
    sessionId = resolveTab(body.tabId);
  } catch (err) {
    // Cold start: nothing is attached to navigate. When the caller didn't target
    // a specific tab, open a fresh blank tab and navigate that instead of failing.
    if (err instanceof ApiError && err.code === "no_attached_tabs" && !body.tabId) {
      const created = await sendToExtension("Target.createTarget", { url: "about:blank" });
      sessionId = resolveSession(created?.tabId);
    } else {
      throw err;
    }
  }
  let result;
  if (body.returnWhenQuiet === true) {
    const watch = createNavigationWatch();
    navigationWatches.set(watch, sessionId);
    let page;
    try {
      result = await sendToExtension("Page.navigate", { url }, sessionId);
      page = await watch.settled((method, params) => sendToExtension(method, params, sessionId), result);
    } finally { navigationWatches.delete(watch); }
    if (page) return jsonResponse(res, 200, { ok: true, url: page.url || url, title: page.title, ...result });
  } else {
    result = await sendToExtension("Page.navigate", { url }, sessionId);
    await new Promise((r) => setTimeout(r, NAV_SETTLE_MS));
  }
  let title = "", finalUrl = url;
  try {
    const titleResult = await sendToExtension("Runtime.evaluate", { expression: "document.title", returnByValue: true }, sessionId);
    title = titleResult?.result?.value || "";
    const urlResult = await sendToExtension("Runtime.evaluate", { expression: "location.href", returnByValue: true }, sessionId);
    finalUrl = urlResult?.result?.value || url;
  } catch { /* non-critical */ }
  jsonResponse(res, 200, { ok: true, url: finalUrl, title, ...result });
}

async function handleEval(req, res) {
  const body = await readBody(req);
  const expression = body.expression;
  if (!expression || typeof expression !== "string") return validationError(res, "expression is required", "expression");
  await ensureExtension();
  const sessionId = resolveTab(body.tabId);
  const returnByValue = body.returnByValue !== false;
  const result = await sendToExtension("Runtime.evaluate", { expression, returnByValue, awaitPromise: true }, sessionId);
  jsonResponse(res, 200, { ok: true, result: result?.result || null, exceptionDetails: result?.exceptionDetails || null });
}

async function handleSnapshot(req, res) {
  await ensureExtension();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const tabId = url.searchParams.get("tabId") || undefined;
  const format = url.searchParams.get("format") || "text";
  const maxLength = parseInt(url.searchParams.get("maxLength") || "100000", 10);
  const sessionId = resolveTab(tabId);

  const page = `title: document.title, url: location.href`;
  if (format === "html") {
    const result = await sendToExtension("Runtime.evaluate", { expression: `({ html: document.documentElement.outerHTML, ${page} })`, returnByValue: true }, sessionId);
    const { html: whole = "", title = "", url: href = "" } = result?.result?.value || {};
    const truncated = whole.length > maxLength;
    return jsonResponse(res, 200, { ok: true, url: href, title, html: truncated ? whole.slice(0, maxLength) : whole, truncated });
  }

  const result = await sendToExtension("Runtime.evaluate", {
    expression: `(() => { var __maxLength = ${maxLength}; const text = ${SNAPSHOT_JS.trim().replace(/;$/, "")}; return { text, ${page} }; })()`,
    returnByValue: true, awaitPromise: false,
  }, sessionId);
  const { text = "", title = "", url: href = "" } = result?.result?.value || {};
  let snapshot = "", truncated = false;
  try {
    const parsed = JSON.parse(text || "{}");
    snapshot = parsed.snapshot || ""; truncated = parsed.truncated || false;
  } catch { snapshot = text; }
  jsonResponse(res, 200, { ok: true, url: href, title, snapshot, truncated });
}

async function handleWait(req, res) {
  const body = await readBody(req);
  const options = normalizeWaitOptions(body);
  if (!options.ok) {
    throw new ApiError(400, "invalid_request", options.message, {
      details: { field: options.field },
    });
  }

  await ensureExtension();
  const sessionId = resolveTab(options.tabId);
  const expression = buildWaitExpression(options.selector, options.state);
  const startedAt = Date.now();
  let attempts = 0;
  let watch = null;

  while (true) {
    if (!connectedTargets.has(sessionId)) {
      throw new ApiError(404, "tab_not_found", "The target tab was detached while waiting", {
        details: { tabId: options.tabId ?? null },
      });
    }

    attempts += 1;
    let result;
    try {
      result = await sendToExtension("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: false,
      }, sessionId);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(409, "wait_evaluation_failed", error instanceof Error ? error.message : String(error), {
        retryable: true,
        details: { selector: options.selector, state: options.state },
      });
    }

    if (result?.exceptionDetails) {
      throw new ApiError(409, "wait_evaluation_failed", "The page could not evaluate the wait condition", {
        retryable: true,
        details: { selector: options.selector, state: options.state },
      });
    }

    const evaluation = result?.result?.value;
    if (!evaluation || typeof evaluation !== "object") {
      throw new ApiError(409, "wait_evaluation_failed", "The page returned an invalid wait result", {
        retryable: true,
        details: { selector: options.selector, state: options.state },
      });
    }
    if (evaluation.invalidSelector) {
      throw new ApiError(400, "invalid_selector", `Invalid CSS selector: ${options.selector}`, {
        details: { selector: options.selector },
      });
    }

    const elapsedMs = Date.now() - startedAt;
    if (evaluation.matched === true) {
      return jsonResponse(res, 200, {
        ok: true,
        matched: true,
        selector: options.selector,
        state: options.state,
        elapsedMs,
        attempts,
        matchCount: evaluation.matchCount ?? null,
        visibleCount: evaluation.visibleCount ?? null,
      });
    }

    if (elapsedMs >= options.timeoutMs) {
      throw new ApiError(408, "wait_timeout", `Timed out waiting for selector: ${options.selector}`, {
        retryable: true,
        details: {
          selector: options.selector,
          state: options.state,
          timeoutMs: options.timeoutMs,
          elapsedMs,
          attempts,
        },
      });
    }

    // Between polls the page reports the moment its DOM satisfies the condition.
    // A watcher lost to a navigation is replaced after the next poll.
    watch ||= sendToExtension("Runtime.evaluate", {
      expression: buildWaitWatch(options.selector, options.state, options.timeoutMs - elapsedMs),
      returnByValue: true, awaitPromise: true,
    }, sessionId).then((r) => { watch = null; return r?.result?.value === true || new Promise(() => {}); }, () => { watch = null; return new Promise(() => {}); });
    let timer;
    await Promise.race([
      watch,
      new Promise((resolve) => { timer = setTimeout(resolve, Math.min(options.pollMs, options.timeoutMs - elapsedMs)); }),
    ]);
    clearTimeout(timer);
  }
}

async function handleClick(req, res) {
  const body = await readBody(req);
  const selector = body.selector;
  if (!selector || typeof selector !== "string") return validationError(res, "selector is required", "selector");
  await ensureExtension();
  const sessionId = resolveTab(body.tabId);

  const button = body.button || "left";
  const clickCount = body.doubleClick ? 2 : 1;
  // Chrome ignores CDP mouse input for background tabs. A normal DOM click
  // preserves the shared-browser workflow without forcing the tab forward.
  // Foreground tabs still receive trusted mouse events below.
  const prepareJs = `(function() {
    var el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { found: false };
    try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
    var rect = el.getBoundingClientRect(), text = (el.innerText || el.textContent || '').trim().slice(0, 100);
    if (${button === "left" && clickCount === 1} && document.visibilityState === 'hidden' && typeof el.click === 'function') { el.click(); return { found: true, clicked: true, text: text }; }
    return { found: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, text: text };
  })()`;
  const prepared = await sendToExtension("Runtime.evaluate", { expression: prepareJs, returnByValue: true }, sessionId);
  const el = prepared?.result?.value;
  if (!el?.found) return jsonResponse(res, 200, elementNotFound(selector));
  if (el.clicked) return jsonResponse(res, 200, { ok: true, clicked: true, strategy: "dom", elementText: el.text, selector });

  // Like /api/actions: the press follows the move at once and flushes it, so the
  // page still sees move, press, release in order without a frame of waiting.
  const at = { x: Math.round(el.x), y: Math.round(el.y) };
  await sendSequence([
    { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", ...at }, sent: true },
    { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", ...at, button, clickCount } },
    { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", ...at, button, clickCount } },
  ], sessionId);

  jsonResponse(res, 200, { ok: true, clicked: true, strategy: "mouse", elementText: el.text, selector });
}

async function handleType(req, res) {
  const body = await readBody(req);
  const text = body.text;
  if (typeof text !== "string") return validationError(res, "text is required", "text");
  await ensureExtension();
  const sessionId = resolveTab(body.tabId);
  const selector = body.selector;
  const submit = body.submit || false;
  const clear = body.clear || false;

  const steps = [];
  if (selector) steps.push({ method: "Runtime.evaluate", gate: true, params: { returnByValue: true, expression: `(function() { var el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); return true; })()` } });
  if (clear) {
    // The named command selects on every platform; Ctrl+A alone does nothing on macOS.
    const selectAll = { key: "a", code: "KeyA", modifiers: 2 }, erase = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 };
    steps.push(keyStep("keyDown", { ...selectAll, commands: ["selectAll"] }), keyStep("keyUp", selectAll), keyStep("keyDown", erase), keyStep("keyUp", erase));
  }
  steps.push({ method: "Input.insertText", params: { text } });
  if (submit) {
    const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    steps.push(keyStep("keyDown", { ...enter, text: "\r", unmodifiedText: "\r" }), keyStep("keyUp", enter));
  }
  const results = await sendSequence(steps, sessionId);
  if (selector && !results[0]?.result?.value) return jsonResponse(res, 200, elementNotFound(selector));

  jsonResponse(res, 200, { ok: true, typed: true });
}

async function handleKey(req, res) {
  const body = await readBody(req);
  const input = normalizeKeyInput(body);
  if (!input) return validationError(res, "key or combo is required", "key");
  await ensureExtension();
  const sessionId = resolveTab(body.tabId);
  await dispatchKeyPress(sessionId, input);
  jsonResponse(res, 200, { ok: true, pressed: true, ...input });
}

async function handleScreenshot(req, res) {
  await ensureExtension();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const body = req.method === "POST" ? await readBody(req) : {};
  const tabId = body.tabId || url.searchParams.get("tabId") || undefined;
  const fullPage = body.fullPage === true || url.searchParams.get("fullPage") === "true";
  const sessionId = resolveTab(tabId);
  const capture = async (params) => {
    const data = await shrinkPng((await sendToExtension("Page.captureScreenshot", { ...FAST_PNG, ...params }, sessionId))?.data || "");
    return { data, bytes: Buffer.byteLength(data, "base64") };
  };
  let fallbackError = null;

  if (fullPage) {
    let width = null;
    let height = null;
    try {
      const metrics = await sendToExtension("Page.getLayoutMetrics", {}, sessionId);
      const size = metrics?.cssContentSize || metrics?.contentSize || metrics?.cssLayoutViewport || metrics?.layoutViewport;
      const rawWidth = Number(size?.width);
      const rawHeight = Number(size?.height);
      if (Number.isFinite(rawWidth) && Number.isFinite(rawHeight) && rawWidth > 0 && rawHeight > 0) {
        width = Math.ceil(rawWidth);
        height = Math.ceil(rawHeight);
        const { data, bytes } = await capture({ captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
        return jsonResponse(res, 200, { ok: true, data, format: "png", fullPage: true, strategy: "fullPageClip", width, height, bytes });
      }
    } catch (err) {
      fallbackError = err instanceof Error ? err.message : String(err);
    }

    const { data, bytes } = await capture({ captureBeyondViewport: true });
    return jsonResponse(res, 200, { ok: true, data, format: "png", fullPage: true, strategy: "captureBeyondViewport", width, height, bytes, fallbackError });
  }

  const { data, bytes } = await capture({ captureBeyondViewport: false });
  jsonResponse(res, 200, { ok: true, data, format: "png", fullPage: false, strategy: "viewport", bytes });
}

async function handleScroll(req, res) {
  await ensureExtension();
  const body = await readBody(req);
  const sessionId = resolveTab(body.tabId);
  const direction = body.direction || "down";
  const amount = Number(body.amount || 800);
  if (!Number.isFinite(amount)) return validationError(res, "amount must be a number", "amount");
  const js = direction === "bottom"
    ? "window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })"
    : direction === "top"
    ? "window.scrollTo({ top: 0, behavior: 'instant' })"
    : `window.scrollBy({ top: ${direction === "down" ? amount : -amount}, behavior: 'instant' })`;
  await sendToExtension("Runtime.evaluate", { expression: js, returnByValue: true }, sessionId);
  jsonResponse(res, 200, { ok: true, scrolled: true, direction });
}

async function handleDownload(req, res) {
  const body = await readBody(req);
  const selector = body.selector;
  if (!selector || typeof selector !== "string") return validationError(res, "selector is required (e.g. 'img[src=...]' or 'a[href=...]')", "selector");
  await ensureExtension();
  const sessionId = resolveTab(body.tabId);
  const result = await sendToExtension("Runtime.evaluate", {
    expression: `(function() { var el = document.querySelector(${JSON.stringify(selector)}); if (!el) return { found: false }; var url = el.src || el.href || ''; var tag = el.tagName; return { found: true, url, tag }; })()`,
    returnByValue: true,
  }, sessionId);
  const data = result?.result?.value || { found: false };
  if (!data.found) return jsonResponse(res, 200, elementNotFound(selector));
  jsonResponse(res, 200, { ok: true, ...data });
}

async function handleDownloadStart(req, res) {
  const body = await readBody(req);
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!url) return validationError(res, "url is required", "url");
  await ensureExtension();

  const options = { url };
  if (typeof body.filename === "string" && body.filename.trim()) options.filename = body.filename;
  if (body.saveAs === true) options.saveAs = true;
  if (typeof body.conflictAction === "string" && body.conflictAction.trim()) options.conflictAction = body.conflictAction;

  const result = await sendToExtension("BrowserRelay.download", options);
  jsonResponse(res, 200, { ok: true, downloadId: result?.id, ...result });
}

function downloadEventId(entry) {
  return entry.downloadId ?? entry.item?.id ?? entry.delta?.id ?? entry.id;
}

async function handleDownloads(req, res) {
  await ensureExtension();
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const limit = boundedNumber(url.searchParams.get("limit"), 100, 1, 1000);
  const query = { limit };
  for (const name of ["id", "state", "url", "filename", "query"]) {
    const value = url.searchParams.get(name);
    if (value) query[name] = value;
  }

  const result = await sendToExtension("BrowserRelay.searchDownloads", query);
  let events = downloadEntries.slice(-limit);
  if (query.id) {
    const id = Number(query.id);
    events = events.filter((entry) => Number(downloadEventId(entry)) === id);
  }

  jsonResponse(res, 200, { ok: true, downloads: result?.downloads || [], events });
}

async function handleDownloadsClear(_req, res) {
  const cleared = downloadEntries.length;
  downloadEntries = [];
  jsonResponse(res, 200, { ok: true, cleared });
}


// Web pages must not reach the relay at all. DNS rebinding points a hostile name
// at this machine, so the Host header must name loopback and this port. A page
// can also open a WebSocket here, so only the Browser Relay extension may be the
// executor: the copy shipped beside this server, plus any ids named in
// BROWSER_RELAY_EXTENSION_IDS (comma list) for one loaded from somewhere else.
const isLoopbackAddress = (addr) => /^(127\.|::1$|::ffff:127\.)/.test(String(addr || ""));
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", ...(isLoopbackAddress(RELAY_HOST) && !RELAY_HOST.includes(":") ? [RELAY_HOST] : [])]);
function loopbackHost(req) {
  const match = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d+))?$/.exec(String(req.headers.host || "").toLowerCase());
  return Boolean(match) && LOOPBACK_HOSTS.has(match[1]) && Number(match[2] || 80) === req.socket.localPort;
}
const EXTENSION_IDS = new Set([
  unpackedExtensionId(join(__pkgDir, "extension")),
  ...(process.env.BROWSER_RELAY_EXTENSION_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
]);
// Windows ids cannot be derived from the path here, so any extension passes there.
const knownExtensionOrigin = (origin) => String(origin || "").startsWith("chrome-extension://") &&
  (process.platform === "win32" || EXTENSION_IDS.has(origin.slice("chrome-extension://".length)));

// Browser pages can send "simple" cross-origin requests that CORS hides from
// the page but the relay would still execute. Only originless local clients
// (CLI, SDK, MCP) and the connected Browser Relay extension may reach /api/*,
// and every POST must declare a JSON body so forms cannot forge one.
// An extension Origin is trusted only when it is a known Browser Relay id and
// the connected executor's runtime. While no executor is known (startup,
// reconnect) only reads are allowed, so the extension can still probe status; automation is re-checked
// against the executor once it has said hello.
function trustedExtensionOrigin(origin, method = "GET") {
  if (!knownExtensionOrigin(origin)) return false;
  const runtimeId = executorInfo?.runtimeId;
  if (!runtimeId) return method === "GET" || method === "HEAD" || method === "OPTIONS";
  return origin === `chrome-extension://${runtimeId}`;
}
function untrustedApiRequest(req) {
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin !== "" && !trustedExtensionOrigin(origin, req.method))
    return new ApiError(403, "untrusted_origin", "Browser pages may not call the Browser Relay API", { details: { origin } });
  const site = req.headers["sec-fetch-site"];
  if (!origin && (site === "cross-site" || site === "same-site"))
    return new ApiError(403, "untrusted_origin", "Cross-site browser requests may not call the Browser Relay API");
  if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE") {
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json")
      return new ApiError(415, "unsupported_media_type", "Browser Relay API writes require Content-Type: application/json");
  }
  return null;
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------
// Log a plain path only: request paths that look like URLs or encoded data
// collapse to "/" so no URL or payload reaches a log line.
function loggablePath(path) {
  return /^(\/[A-Za-z0-9_-]+)*\/?$/.test(path) ? path : "/";
}

async function handleRequest(req, res) {
  const startNs = process.hrtime.bigint();
  if (!loopbackHost(req)) {
    LOG.warn("http.rejected", { method: req.method, code: "untrusted_host" });
    return errorResponse(res, 403, "Browser Relay answers only loopback Host names", { code: "untrusted_host" });
  }
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const path = url.pathname;
  const loggedPath = loggablePath(path);

  // Chrome sends no Origin on an extension's GET, but every browser request has
  // Sec-Fetch-Site. Our extension reads only the health probe and /api/debug.
  if (req.headers["sec-fetch-site"] && path !== "/" && path !== "/api/debug") {
    LOG.warn("http.rejected", { method: req.method, path: loggedPath, code: "untrusted_origin" });
    return errorResponse(res, 403, "Browser requests may not call the Browser Relay API", { code: "untrusted_origin" });
  }

  if (path !== "/extension/status") {
    const remote = req.socket.remoteAddress || "unknown";
    let logged = false;
    const logRequest = () => {
      if (logged) return;
      logged = true;
      LOG.info("http.request", {
        method: req.method,
        path: loggedPath,
        remote,
        status: res.headersSent ? res.statusCode : 499,
        durationMs: Math.round(Number(process.hrtime.bigint() - startNs) / 1e3) / 1e3,
      });
    };
    res.once("finish", logRequest);
    res.once("close", logRequest);
  }

  // Health probe
  if (req.method === "HEAD" && path === "/") { res.writeHead(200); res.end(); return; }
  if (req.method === "GET" && path === "/") { res.writeHead(200, { "Content-Type": "text/plain" }); res.end("OK"); return; }

  // CORS: only the connected Browser Relay extension may make browser requests.
  const origin = req.headers.origin;
  const isTrustedExtensionOrigin = typeof origin === "string" && trustedExtensionOrigin(origin);
  if (isTrustedExtensionOrigin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    if (origin && !isTrustedExtensionOrigin) {
      return errorResponse(res, 403, "Untrusted browser Origin", { code: "untrusted_origin" });
    }
    res.writeHead(204, {
      ...(isTrustedExtensionOrigin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
      "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "86400",
    });
    res.end(); return;
  }

  // /extension/status
  if (path === "/extension/status") { jsonResponse(res, 200, { connected: extensionConnected() }); return; }

  // /json/version and /json/list
  if (path === "/json/version" || path === "/json/version/") {
    const payload = { Browser: "BrowserRelay/custom", "Protocol-Version": "1.3" };
    if (extensionConnected() || connectedTargets.size > 0) {
      payload.webSocketDebuggerUrl = `ws://${RELAY_HOST}:${RELAY_PORT}/cdp`;
    }
    return jsonResponse(res, 200, payload);
  }
  if (path === "/json" || path === "/json/" || path === "/json/list" || path === "/json/list/") {
    const list = [];
    for (const t of connectedTargets.values()) {
      list.push({ id: t.targetId, type: t.targetInfo?.type || "page", title: t.targetInfo?.title || "", url: t.targetInfo?.url || "" });
    }
    return jsonResponse(res, 200, list);
  }

  // All /api/* routes
  if (path.startsWith("/api/")) {
    const rejection = untrustedApiRequest(req);
    if (rejection) {
      LOG.warn("http.rejected", { method: req.method, path: loggedPath, code: rejection.code });
      return writeError(res, rejection);
    }
    if (isAutomationPath(path)) {
      try {
        if (path === "/api/batch" && !experimentalEnabled("batch")) throw featureDisabled("batch", "/api/batch");
        // Pin a browser-originated request to the executor that is connected
        // now, not whichever extension was trusted while none was known.
        const checkExecutor = () => {
          if (typeof origin === "string" && origin !== "" && origin !== `chrome-extension://${executorInfo?.runtimeId}`)
            throw new ApiError(403, "untrusted_origin", "Only the connected Browser Relay extension may call the automation API", { details: { origin } });
          if (executorInfo?.protocolVersion !== PROTOCOL_VERSION)
            throw new ApiError(409,'protocol_mismatch','The running Chrome extension does not advertise protocol 2. Reload the matching Browser Relay extension; restarting the daemon alone is insufficient.',{details:{requiredProtocol:PROTOCOL_VERSION,executor:executorInfo}});
        };
        await ensureExecutor();
        if (req.aborted || res.destroyed) return;
        checkExecutor();
        const checkedExecutor = executorInfo;
        const body = req.method === "POST" ? await readBody(req, path === "/api/batch" ? MAX_BATCH_BODY_SIZE : MAX_BODY_SIZE) : {};
        // The executor can reconnect (possibly as another extension) while the
        // body is read: check its identity again immediately before dispatch.
        if (executorInfo !== checkedExecutor) {
          await ensureExecutor();
          if (req.aborted || res.destroyed) return;
          checkExecutor();
        }
        requireExecutorFeatures(path, body);
        const taskRequest = isTaskRequest(req.method, path);
        const taskId = taskRequest ? (req.method === "GET" ? url.searchParams.get("taskId") : body.taskId) || `job_${randomUUID()}` : null;
        const sessionId = req.method === "GET" ? url.searchParams.get("sessionId") : body.sessionId;
        if (taskId) {
          if (req.method === "GET") url.searchParams.set("taskId", taskId);
          else body.taskId = taskId;
        }
        if (req.aborted || res.destroyed) return;
        const cancel = () => {
          if (taskId && !res.writableFinished)
            void sendToExtension("BrowserRelay.automation", { method: "POST", path: `/api/tasks/${encodeURIComponent(taskId)}/cancel`, body: { sessionId } }).catch(() => {});
        };
        res.once("close", cancel);
        try {
          const result = await shrinkShot(await sendToExtension("BrowserRelay.automation", {method:req.method,path:url.pathname + url.search,body}));
          if (!res.destroyed) return jsonResponse(res, result.ok === false ? result.status || 400 : 200, result);
        } catch (error) {
          cancel();
          if (taskId) { error.retryable = false; error.details = { ...error.details, taskId, sessionId }; }
          throw error;
        } finally { res.removeListener("close", cancel); }
      } catch(error) { return writeError(res,error); }
    }
    if (req.method === "GET" && path === "/api/debug") {
      const tabCount = connectedTargets.size;
      const uptimeSeconds = Math.floor((Date.now() - serverStartTime) / 1000);
      return jsonResponse(res, 200, { ok: true, version: RELAY_VERSION, host: RELAY_HOST, port: RELAY_PORT, connected: extensionConnected(), tabCount, uptimeSeconds, commandsSent, executor:executorInfo, stale:executorStale() });
    }

    const routeMap = {
      "GET /api/tabs": handleTabs,
      "GET /api/console": handleConsole,
      "POST /api/console/clear": handleConsoleClear,
      "GET /api/network": handleNetwork,
      "POST /api/network/clear": handleNetworkClear,
      "POST /api/navigate": handleNavigate,
      "POST /api/eval": handleEval,
      "POST /api/wait": handleWait,
      "GET /api/snapshot": handleSnapshot,
      "POST /api/click": handleClick,
      "POST /api/type": handleType,
      "POST /api/key": handleKey,
      "GET /api/screenshot": handleScreenshot,
      "POST /api/screenshot": handleScreenshot,
      "POST /api/scroll": handleScroll,
      "POST /api/download": handleDownload,
      "POST /api/download/start": handleDownloadStart,
      "GET /api/downloads": handleDownloads,
      "POST /api/downloads/clear": handleDownloadsClear,
    };

    const routeKey = `${req.method} ${path}`;
    let handler = routeMap[routeKey];
    if (!handler) {
      handler = routeMap[`${req.method} ${path.replace(/\/$/, "")}`];
    }

    if (handler) {
      const querySession = new URL(req.url, "http://localhost").searchParams.get("sessionId") || undefined;
      try { await leaseContext.run({ sessionId: querySession }, () => handler(req, res)); }
      catch (err) {
        const status = err instanceof ApiError ? err.status : 500;
        LOG.error("api.error", { path: loggedPath, status });
        writeError(res, err);
      }
      return;
    }

    return errorResponse(res, 404, `Unknown API endpoint: ${path}`);
  }

  errorResponse(res, 404, "Not found");
}

// A request that cannot be handled gets an error; it must not end the process.
const server = createServer((req, res) => {
  handleRequest(req, res).catch(() => {
    LOG.warn("http.rejected", { method: req.method, code: "invalid_request" });
    if (res.headersSent) res.destroy();
    else errorResponse(res, 400, "Invalid request", { code: "invalid_request" });
  });
});

// ---------------------------------------------------------------------------
// WebSocket upgrade
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ noServer: true });
const cdpWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
const clientWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
cdpWss.on("connection", (ws) => cdpBridge.connect(ws));

// Refuse fields the connected executor would silently ignore.
function requireExecutorFeatures(path, body) {
  const wantsUrl = (path === "/api/actions" && body?.expectUrl !== undefined) ||
    (path === "/api/batch" && Array.isArray(body?.requests) && body.requests.some((r) => r?.body?.expectUrl !== undefined));
  if (wantsUrl && !executorInfo?.features?.includes("expect-url"))
    throw new ApiError(409, "executor_upgrade_required", "The connected extension does not enforce expectUrl; reload the matching Browser Relay extension", { details: { feature: "expect-url" } });
}

function cancelExtensionTask(taskId, sessionId) {
  void sendToExtension("BrowserRelay.automation", {
    method: "POST",
    path: `/api/tasks/${encodeURIComponent(taskId)}/cancel`,
    body: { sessionId },
  }).catch(() => {});
}

const MAX_WS_PENDING = 64;
clientWss.on("connection", (ws) => {
  const inflight = new Map();
  const pending = new Set();
  const reply = (msg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
  ws.on("message", async (raw) => {
    let req;
    try { req = JSON.parse(typeof raw === "string" ? raw : raw.toString()); }
    catch { return reply({ id: null, ok: false, status: 400, code: "invalid_request", message: "WS RPC frames must be JSON" }); }
    // Validate the envelope before touching any field.
    const id = req?.id;
    if (!req || typeof req !== "object" || !((typeof id === "string" && id.length <= 128) || Number.isSafeInteger(id))
        || (req.method !== undefined && typeof req.method !== "string") || typeof req.path !== "string"
        || (req.body !== undefined && req.body !== null && (typeof req.body !== "object" || Array.isArray(req.body)))) {
      return reply({ id: typeof id === "string" || Number.isSafeInteger(id) ? id : null, ok: false, status: 400, code: "invalid_request", message: "WS RPC needs {id: string|integer, method?: string, path: string, body?: object}" });
    }
    const method = (req.method || "GET").toUpperCase();
    const rawPath = req.path;
    const body = req.body ? { ...req.body } : {};
    if (!rawPath.startsWith("/api/") || !["GET", "POST"].includes(method))
      return reply({ id, ok: false, status: 400, code: "invalid_request", message: "Invalid WS RPC request" });
    if (pending.has(id))
      return reply({ id, ok: false, status: 409, code: "duplicate_request_id", message: "A request with this id is still pending on this connection" });
    if (pending.size >= MAX_WS_PENDING)
      return reply({ id, ok: false, status: 429, code: "too_many_pending", message: `At most ${MAX_WS_PENDING} pending requests per connection` });
    pending.add(id);
    let url;
    try { url = new URL(rawPath, "http://relay.local"); }
    catch { pending.delete(id); return reply({ id, ok: false, status: 400, code: "invalid_request", message: "Invalid path" }); }
    const path = url.pathname;
    try {
      if (method === "GET" && path === "/api/debug") {
        const result = { ok: true, version: RELAY_VERSION, host: RELAY_HOST, port: RELAY_PORT, connected: extensionConnected(), tabCount: connectedTargets.size, uptimeSeconds: Math.floor((Date.now() - serverStartTime) / 1000), commandsSent, executor: executorInfo, stale: executorStale() };
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, ok: true, status: 200, result }));
        return;
      }
      if (method === "GET" && path === "/api/tabs") {
        const tabs = [];
        for (const t of connectedTargets.values()) tabs.push({ id: t.tabId, title: t.targetInfo?.title || "", url: t.targetInfo?.url || "" });
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, ok: true, status: 200, result: { ok: true, tabs } }));
        return;
      }
      if (path === "/api/batch" && !experimentalEnabled("batch")) throw featureDisabled("batch", "/api/batch");
      if (!isAutomationPath(path)) {
        throw new ApiError(404, "endpoint_not_found", `WS RPC supports /api/tabs, /api/debug, and automation paths; got ${path}`);
      }
      await ensureExecutor();
      // The client may have gone while we waited for the executor; never
      // start work nobody can see or cancel.
      if (ws.readyState !== WebSocket.OPEN) return;
      if (executorInfo?.protocolVersion !== PROTOCOL_VERSION)
        throw new ApiError(409, "protocol_mismatch", "The running Chrome extension does not advertise protocol 2.");
      requireExecutorFeatures(path, body);
      const taskRequest = isTaskRequest(method, path);
      const taskId = taskRequest ? (method === "GET" ? url.searchParams.get("taskId") : body.taskId) || `job_${randomUUID()}` : null;
      const sessionId = method === "GET" ? url.searchParams.get("sessionId") : body.sessionId;
      if (taskId) {
        if (method === "GET") url.searchParams.set("taskId", taskId);
        else body.taskId = taskId;
        inflight.set(id, { taskId, sessionId });
      }
      const result = await shrinkShot(await sendToExtension("BrowserRelay.automation", { method, path: url.pathname + url.search, body }));
      inflight.delete(id);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id, ok: result?.ok !== false, status: result?.ok === false ? result.status || 400 : 200, ...(taskId ? { taskId } : {}), result }));
      }
    } catch (err) {
      const entry = inflight.get(id);
      inflight.delete(id);
      // Same contract as HTTP: a relay-side failure or timeout must not leave
      // the browser task running behind the caller's back.
      if (entry) cancelExtensionTask(entry.taskId, entry.sessionId);
      if (ws.readyState === WebSocket.OPEN) {
        const status = err instanceof ApiError ? err.status : 500;
        const code = err instanceof ApiError ? err.code : "internal_error";
        ws.send(JSON.stringify({ id, ok: false, status, code, message: err instanceof Error ? err.message : String(err), ...(entry ? { taskId: entry.taskId, cancellationRequested: true } : {}) }));
      }
    } finally {
      pending.delete(id);
    }
  });
  ws.on("close", () => {
    for (const { taskId, sessionId } of inflight.values()) cancelExtensionTask(taskId, sessionId);
    inflight.clear();
  });
  ws.on("error", () => {});
});

server.on("upgrade", (req, socket, head) => {
  if (!loopbackHost(req)) {
    LOG.warn("ws.rejected", { code: "untrusted_host" });
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return;
  }
  let pathname;
  try { ({ pathname } = new URL(req.url || "/", `http://${req.headers.host}`)); }
  catch { socket.write("HTTP/1.1 400 Bad Request\r\n\r\n"); socket.destroy(); return; }

  if (pathname === "/cdp") {
    // Browser pages cannot open an unrestricted debugger WebSocket via Origin.
    if (req.headers.origin) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return; }
    cdpWss.handleUpgrade(req,socket,head,(ws)=>cdpWss.emit("connection",ws,req));
    return;
  }

  if (pathname === "/ws") {
    if (!experimentalEnabled("ws")) { socket.write("HTTP/1.1 404 Not Found\r\n\r\n"); socket.destroy(); return; }
    // Unauthenticated automation endpoint: loopback peers only, whatever the
    // bind host, and never from a browser page.
    if (req.headers.origin || !isLoopbackAddress(req.socket.remoteAddress)) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return; }
    clientWss.handleUpgrade(req, socket, head, (ws) => clientWss.emit("connection", ws, req));
    return;
  }

  if (pathname !== "/extension") {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy(); return;
  }

  if (!knownExtensionOrigin(req.headers.origin)) {
    LOG.warn("extension.rejected", { code: "untrusted_origin", extensionId: /^chrome-extension:\/\/([a-p]{32})$/.exec(req.headers.origin || "")?.[1] });
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return;
  }

  // Reject if extension already connected
  if (extensionWs && extensionWs.readyState === WebSocket.OPEN) {
    socket.write("HTTP/1.1 409 Conflict\r\n\r\nExtension already connected");
    socket.destroy(); return;
  }

  if (extensionWs && extensionWs.readyState !== WebSocket.OPEN) {
    try { extensionWs.terminate(); } catch { /* ignore */ }
    extensionWs = null;
    executorInfo = null;
    cdpBridge.disconnect();
  }

  wss.handleUpgrade(req, socket, head, (ws) => { wss.emit("connection", ws, req); });
});

wss.on("connection", (ws, req) => {
  const remote = req?.socket?.remoteAddress || "unknown";
  extensionRemoteAddress = remote;
  extensionConnectedSince = new Date().toISOString();
  LOG.info("extension.connect", { remote, since: extensionConnectedSince });
  extensionWs = ws;
  extensionProtocolError = null;
  executorInfo = null;
  connectedTargets.clear();
  clearGraceTimer();
  flushReconnectWaiters(true);

  if (pingTimer) clearInterval(pingTimer);
  pingTimer = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ method: "ping" })); }, PING_INTERVAL_MS);

  ws.on("message", (data) => { if (extensionWs !== ws) return; onExtensionMessage(data); });

  ws.on("close", (code, reason) => {
    LOG.info("extension.disconnect", { code, reason: reason ? String(reason) : "none" });
    extensionConnectedSince = null; extensionRemoteAddress = null;
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (extensionWs !== ws) return;
    extensionWs = null;
    executorInfo = null;
    cdpBridge.disconnect();
    for (const [id, pending] of pendingCommands) {
      clearTimeout(pending.timer);
      pending.reject(new ApiError(503, "extension_disconnected", "Extension disconnected", { retryable: true }));
      pendingCommands.delete(id);
    }
    scheduleGraceCleanup();
  });

  ws.on("error", () => {});
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
server.listen(RELAY_PORT, RELAY_HOST, () => {
  LOG.info("server.start", { version: RELAY_VERSION, host: RELAY_HOST, port: RELAY_PORT, wsPath: "/extension", httpApiPath: "/api/", healthPath: "/" });
  console.log(`\n========================================`);
  console.log(`Browser Relay v${RELAY_VERSION}`);
  console.log(`========================================`);
  console.log(`Listening:     ${RELAY_HOST}:${RELAY_PORT}`);
  console.log(`Extension WS:  ws://${RELAY_HOST}:${RELAY_PORT}/extension`);
  console.log(`HTTP API:      http://${RELAY_HOST}:${RELAY_PORT}/api/`);
  console.log(`Health probe:  http://${RELAY_HOST}:${RELAY_PORT}/ (HEAD or GET)`);
  console.log(`========================================`);
  console.log(`\nInstall the Browser Relay extension and point it at:`);
  console.log(`  ws://127.0.0.1:${RELAY_PORT}/extension`);
  console.log(`\nWaiting for extension connection...\n`);
});
