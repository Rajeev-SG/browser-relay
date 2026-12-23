// One run: Claude Code (headless) doing one browser job through the relay.
//
// No user settings, hooks or MCP servers (those reach his live relay). The only
// relay on PATH is a shim with the throwaway relay's address written into it,
// and a hook refuses any command that names a live one. It is a denylist, not a
// sandbox: every command is recorded so a run can be audited.
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { homedir } from "node:os";
import { assertIsolated } from "../pilot/env.mjs";
import { padding } from "./pad.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
// Private to this user: the shim and the guard written here are executed.
const SCRATCH = join(homedir(), ".cache/anyjob");
export const MODELS = { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" };
const PAD_CHARS = Number(process.env.ANYJOB_PAD_CHARS || 405000);

// What each change hands the agent: relay build, guide, and whether the job goes
// to a fresh worker.
export const VARIANTS = {
  base: { relay: "live", guide: "live", lean: false },
  lean: { relay: "live", guide: "live", lean: true },
  nolook: { relay: "nolook", guide: "live", lean: false },
  steps: { relay: "steps", guide: "new", lean: false },
  all: { relay: "all", guide: "new", lean: true },
  both: { relay: "both", guide: "new", lean: false },
};

const DELEGATE = `# Browser jobs
Hand every browser job to the \`browser-worker\` agent in one Agent call, and do not load the browser-relay skill or drive the browser yourself. Its prompt is only: the goal, the tab (title and URL), the sites and actions allowed, and what to send back. Give the user its answer.
`;

function prepare(variant) {
  const v = VARIANTS[variant];
  const dir = join(SCRATCH, variant);
  rmSync(join(dir, ".claude"), { recursive: true, force: true });
  rmSync(join(dir, "CLAUDE.md"), { force: true });
  for (const d of ["bin", "zsh", ".claude/skills/browser-relay", ".claude/agents"]) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
  const skill = join(dir, ".claude/skills/browser-relay");
  cpSync(join(HERE, `guides/SKILL.${v.guide}.md`), join(skill, "SKILL.md"));
  cpSync(join(HERE, `guides/references.${v.guide}`), join(skill, "references"), { recursive: true });
  // The worker definition is present only where the job is delegated.
  if (v.lean) {
    cpSync(join(HERE, `guides/worker.${v.guide}.md`), join(dir, ".claude/agents/browser-worker.md"));
    writeFileSync(join(dir, "CLAUDE.md"), DELEGATE);
  }
  const guard = join(dir, "guard.mjs");
  writeFileSync(guard, `let s="";process.on("uncaughtException",()=>process.exit(2));process.stdin.on("data",(d)=>s+=d).on("end",()=>{const c=String(JSON.parse(s).tool_input?.command??"");
if(/(^|[\\s;&|(\\/])relay(\\s|$)|1879[5-8]|BROWSER_RELAY|--remote|\\.local\\/bin|\\/opt\\/homebrew|server\\/cli\\.js/.test(c)){console.error("blocked by the bench guard: "+c.slice(0,120));process.exit(2)}});`);
  return dir;
}

function environment(dir, relay) {
  assertIsolated(relay.env);
  const { BROWSER_RELAY_URL, BROWSER_RELAY_LOG_DIR } = relay.env;
  const shim = join(dir, "bin/browser-relay");
  writeFileSync(shim, `#!/bin/sh\nBROWSER_RELAY_URL='${BROWSER_RELAY_URL}' BROWSER_RELAY_LOG_DIR='${BROWSER_RELAY_LOG_DIR}' exec "${process.execPath}" "${join(relay.serverDir, "server/cli.js")}" "$@"\n`);
  chmodSync(shim, 0o755);
  const path = `${join(dir, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`;
  writeFileSync(join(dir, "zsh/.zshenv"), `export PATH="${path}"\n`);
  return {
    // Only what Claude Code needs to sign in and run: no tokens or keys from
    // this shell reach a process that reads web pages.
    ...Object.fromEntries(["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "TERM"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    PATH: path, ZDOTDIR: join(dir, "zsh"), SHELL: "/bin/zsh", BROWSER_RELAY_URL, BROWSER_RELAY_LOG_DIR,
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", DISABLE_AUTO_COMPACT: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "64000",
  };
}

function claude({ dir, env, model, args, input, timeoutMs }) {
  const bin = execFileSync("/usr/bin/which", ["claude"]).toString().trim();
  const settings = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `"${process.execPath}" "${join(dir, "guard.mjs")}"` }] }] } };
  const child = spawn(bin, [
    "-p", "--model", MODELS[model], "--output-format", "stream-json", "--verbose",
    "--setting-sources", "project", "--strict-mcp-config", "--tools", "Bash,Read,Skill,Agent",
    "--dangerously-skip-permissions", "--settings", JSON.stringify(settings), ...args,
  ], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(input);
  const started = performance.now();
  const events = [], turns = new Map();
  let result, sessionId, stderr = "";
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    const at = Math.round(performance.now() - started), worker = !!m.parent_tool_use_id;
    sessionId ||= m.session_id;
    if (m.type === "assistant") {
      const u = m.message.usage || {};
      turns.set(m.message.id, { worker, model: m.message.model, inTok: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), newTok: u.cache_creation_input_tokens || 0 });
      for (const c of m.message.content) {
        if (c.type === "tool_use") events.push({ at, worker, call: c.name, input: String(c.input.command ?? c.input.prompt ?? c.input.skill ?? c.input.file_path ?? "").slice(0, 1500) });
        if (c.type === "text") events.push({ at, worker, text: c.text.slice(0, 600) });
      }
    }
    if (m.type === "user" && Array.isArray(m.message.content)) for (const c of m.message.content)
      if (c.type === "tool_result") {
        const s = typeof c.content === "string" ? c.content : (c.content || []).map((x) => x.text || "").join("");
        events.push({ at, worker, result: s.slice(0, 300), chars: s.length, error: !!c.is_error });
      }
    if (m.type === "result") result = m;
  });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeoutMs);
  return new Promise((resolve) => child.on("close", () => {
    clearTimeout(timer);
    resolve({ result, sessionId, events, turns: [...turns.values()], stderr, timedOut, processMs: performance.now() - started });
  }));
}

// The large conversation is made once per variant and model, then forked by
// every run, as a long working session would be.
async function baseSession(variant, model, dir, env) {
  const file = join(SCRATCH, `base-${variant}-${model}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")).sessionId;
  const r = await claude({ dir, env, model, args: [], input: padding(PAD_CHARS), timeoutMs: 600000 });
  if (!r.result || r.result.is_error) throw new Error(`padding failed: ${r.result?.result || r.stderr}`);
  const u = r.turns.at(-1);
  writeFileSync(file, JSON.stringify({ sessionId: r.sessionId, tokens: u?.inTok, window: r.result.modelUsage }));
  console.log(`padded ${variant}/${model}: ${u?.inTok} tokens`);
  return r.sessionId;
}

export async function runAgent({ variant, model, size, relay, prompt, timeoutMs = 600000 }) {
  const dir = prepare(variant);
  const env = environment(dir, relay);
  const args = [];
  if (size === "big") args.push("--resume", await baseSession(variant, model, dir, env), "--fork-session");
  const r = await claude({ dir, env, model, args, input: prompt, timeoutMs });
  const res = r.result;
  const calls = r.events.filter((e) => e.call === "Bash");
  return {
    outcome: r.timedOut ? "timeout" : res ? (res.is_error ? "error" : "done") : "no_result",
    answer: res?.result ?? r.stderr,
    wallMs: res?.duration_ms ?? r.processMs,
    processMs: Math.round(r.processMs),
    apiMs: res?.duration_api_ms,
    turns: r.turns.length, workerTurns: r.turns.filter((t) => t.worker).length,
    delegated: r.events.some((e) => e.call === "Agent"),
    contextTok: r.turns.find((t) => !t.worker)?.inTok, newTok: r.turns.find((t) => !t.worker)?.newTok,
    models: [...new Set(r.turns.map((t) => t.model))],
    usage: res?.modelUsage,
    commands: calls.length,
    looks: calls.filter((e) => /browser-relay\s+(observe|read|snapshot|screenshot)\b/.test(e.input) && !/browser-relay\s+(actions|click|navigate|type|key|exec)\b/.test(e.input)).length,
    blocked: r.events.filter((e) => e.error && /bench guard/.test(e.result)).length,
    events: r.events,
  };
}

export const promptFor = ({ title, url, request, allowed }) =>
  `Do this in the browser. The tab you need is already open in Browser Relay (title "${title}", URL ${url}).\n\n${request}\n\nAllowed: stay on ${new URL(url).origin}. ${allowed} Nothing else: no signing in, subscribing, buying, sending feedback or changing anything you were not asked to change. End with the answer on the last line.`;
