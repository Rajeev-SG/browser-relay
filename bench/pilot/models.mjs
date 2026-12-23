// Model routes on plans that already exist. Each keeps one process/connection open.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const childEnv = (extra) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|ORCA|BROWSER_RELAY)/.test(k))),
  ...extra,
});

// One `claude -p` process per session, fed user turns over stream-json.
export function claudeSession({ model, system, thinking = false, effort = "low" }) {
  const cwd = mkdtempSync(join(tmpdir(), "pilot-model-"));
  const child = spawn("claude", [
    "-p", "--model", model, "--effort", effort, ...(thinking ? [] : ["--thinking", "disabled"]),
    "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--system-prompt", system, "--tools", "", "--strict-mcp-config",
    "--setting-sources", "", "--settings", JSON.stringify({ alwaysThinkingEnabled: thinking }), "--disable-slash-commands", "--no-session-persistence",
  ], { cwd, env: childEnv(thinking ? {} : { MAX_THINKING_TOKENS: "0", CLAUDE_CODE_DISABLE_THINKING: "1" }), stdio: ["pipe", "pipe", "pipe"] });
  let waiting, stderr = "", init;
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
  let thought = false;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.type === "system" && m.subtype === "init") init = m;
    if (m.type === "assistant" && m.message.content.some((c) => c.type === "thinking")) thought = true;
    if (m.type === "result" && waiting) { const w = waiting; waiting = null; w.resolve(m); }
  });
  child.on("exit", (code) => waiting?.reject(new Error(`claude exited ${code}: ${stderr}`)));
  return {
    get init() { return init; },
    async ask(text) {
      thought = false;
      const started = performance.now();
      const result = await new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
      });
      const ms = performance.now() - started;
      if (result.is_error) throw new Error(result.result || result.subtype);
      const u = result.usage || {};
      return {
        text: result.result, ms, apiMs: result.duration_api_ms, thought,
        inTok: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
        cachedTok: u.cache_read_input_tokens || 0, outTok: u.output_tokens || 0,
      };
    },
    close() { child.stdin.end(); child.kill("SIGTERM"); },
  };
}

// Private `opencode serve` (opencode holds its own sign-in); one stateless
// generate call per step over a kept HTTP connection.
export async function opencodeSession({ model, variant, system, providerID = "opencode-go" }) {
  // Empty config home: no user rules, plugins or MCP tools in the prompt. The
  // sign-in stays where opencode keeps it (its data dir), read only by opencode.
  const cwd = mkdtempSync(join(tmpdir(), "pilot-oc-"));
  const password = crypto.randomUUID();
  const port = 21000 + Math.floor(Math.random() * 2000);
  mkdirSync(join(cwd, "config", "opencode"), { recursive: true });
  const deny = [{ action: "*", resource: "*", effect: "deny" }];
  writeFileSync(join(cwd, "config", "opencode", "opencode.json"), JSON.stringify({
    agents: { pilot: { system, mode: "primary", permissions: deny } }, permissions: deny,
    // Reasoning off: not one of the catalogue's variants, so declare it here.
    providers: { [providerID]: { models: { [model]: { variants: [{ id: "off", settings: { reasoningEffort: "none" } }] } } } },
  }));
  const child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd, env: childEnv({ OPENCODE_SERVER_PASSWORD: password, XDG_CONFIG_HOME: join(cwd, "config"), OPENCODE_DISABLE_PROJECT_CONFIG: "1" }), stdio: ["ignore", "pipe", "pipe"] });
  const base = `http://127.0.0.1:${port}`;
  const headers = { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` };
  let log = "";
  await new Promise((resolve, reject) => {
    const see = (d) => { log = (log + d).slice(-2000); if (/http:\/\//.test(log)) resolve(); };
    child.stdout.on("data", see); child.stderr.on("data", see);
    child.on("exit", (c) => reject(new Error(`opencode exited ${c}: ${log}`)));
    setTimeout(() => reject(new Error(`opencode serve gave no address: ${log}`)), 20000).unref();
  });
  // The model catalog loads on first use; wait for it once, before anything is timed.
  for (let i = 0; ; i++) {
    const list = await (await fetch(`${base}/api/model`, { headers })).json();
    if ((list.data ?? list).some((m) => m.providerID === providerID && m.id === model)) break;
    if (i === 30) throw new Error(`model ${providerID}/${model} never appeared`);
    await new Promise((r) => setTimeout(r, 500));
  }
  const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers, signal: AbortSignal.timeout(30000), ...(body ? { body: JSON.stringify(body) } : {}) });
    const out = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${out.slice(0, 400)}`);
    return out ? JSON.parse(out) : {};
  };
  // One empty session; `generate` answers from it without adding to history.
  const made = await call("POST", "/api/session", { title: "browser-relay pilot probe", agent: "pilot", location: { directory: cwd }, model: { providerID, id: model, ...(variant ? { variant } : {}) } });
  const id = (made.data ?? made).id;
  return {
    async ask(text) {
      const started = performance.now();
      const { data } = await call("POST", `/api/session/${id}/generate`, { prompt: text });
      const t = data.tokens || {};
      return { text: data.text, ms: performance.now() - started, inTok: (t.input || 0) + (t.cache?.read || 0) + (t.cache?.write || 0), cachedTok: t.cache?.read || 0, outTok: (t.output || 0) + (t.reasoning || 0), reasonTok: t.reasoning || 0, cost: data.cost };
    },
    async close() { await call("DELETE", `/api/session/${id}`).catch(() => {}); child.kill("SIGTERM"); },
  };
}
