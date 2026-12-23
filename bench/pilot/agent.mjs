// Arm A, today's way: a big-model agent in Claude Code with the relay skill.
// No user settings, rules, hooks or MCP servers (those could reach the live
// relay). Permissions are bypassed, as in daily use (an allowlist blocked the
// skill's grouped-actions heredoc and slowed this arm); a hook refuses any
// command that names a live relay. The hook is a denylist, not a sandbox: every
// command is also recorded so a run can be audited afterwards.
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../opus56/env.mjs";
import { assertIsolated } from "./env.mjs";

export function runAgent({ relayEnv, goal, title, url, model = "claude-sonnet-5-6", timeoutMs = 900000 }) {
  const dir = mkdtempSync(join(tmpdir(), "pilot-agent-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "zsh"));
  cpSync(join(ROOT, "skills/browser-relay"), join(dir, ".claude/skills/browser-relay"), { recursive: true });
  const shim = join(dir, "bin/browser-relay");
  // The bench relay is written into the shim, so clearing or overriding the
  // environment cannot fall back to the default (live) port.
  assertIsolated(relayEnv);
  writeFileSync(shim, `#!/bin/sh\nBROWSER_RELAY_URL='${relayEnv.BROWSER_RELAY_URL}' BROWSER_RELAY_LOG_DIR='${relayEnv.BROWSER_RELAY_LOG_DIR}' exec "${process.execPath}" "${join(ROOT, "server/cli.js")}" "$@"\n`);
  chmodSync(shim, 0o755);
  const claude = execFileSync("/usr/bin/which", ["claude"]).toString().trim();
  const path = `${join(dir, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`;
  writeFileSync(join(dir, "zsh/.zshenv"), `export PATH="${path}"\n`);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|ORCA|BROWSER_RELAY)/.test(k))),
    PATH: path, ZDOTDIR: join(dir, "zsh"), SHELL: "/bin/zsh",
    BROWSER_RELAY_URL: relayEnv.BROWSER_RELAY_URL, BROWSER_RELAY_LOG_DIR: relayEnv.BROWSER_RELAY_LOG_DIR,
  };
  assertIsolated(env);
  const prompt = `Use the browser-relay skill. The browser tab you need is already open (title "${title}", URL ${url}).\n\n${goal}`;
  const guard = join(dir, "guard.mjs");
  writeFileSync(guard, `let s="";process.on("uncaughtException",()=>process.exit(2));process.stdin.on("data",(d)=>s+=d).on("end",()=>{const c=String(JSON.parse(s).tool_input?.command??"");
if(/(^|[\\s;&|(\\/])relay(\\s|$)|1879[5-8]|BROWSER_RELAY|--remote|\\.local\\/bin|\\/opt\\/homebrew|server\\/cli\\.js/.test(c)){console.error("blocked by the pilot bench guard: "+c.slice(0,120));process.exit(2)}});`);
  const settings = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `"${process.execPath}" "${guard}"` }] }] } };
  const child = spawn(claude, [
    "-p", prompt, "--model", model, "--output-format", "stream-json", "--verbose",
    "--setting-sources", "project", "--strict-mcp-config", "--tools", "Bash,Read,Skill",
    "--dangerously-skip-permissions", "--settings", JSON.stringify(settings), "--no-session-persistence",
  ], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  const started = performance.now();
  const events = [];
  let result, stderr = "";
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    const at = Math.round(performance.now() - started);
    if (m.type === "assistant") for (const c of m.message.content) {
      if (c.type === "tool_use") events.push({ at, call: c.name, input: String(c.input.command ?? c.input.skill ?? c.input.file_path ?? "").slice(0, 400) });
      if (c.type === "text") events.push({ at, text: c.text.slice(0, 400) });
    }
    if (m.type === "user" && Array.isArray(m.message.content)) for (const c of m.message.content)
      if (c.type === "tool_result") events.push({ at, result: JSON.stringify(c.content).slice(0, 200), error: !!c.is_error });
    if (m.type === "result") result = m;
  });
  const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
  return new Promise((resolve) => child.on("close", () => {
    clearTimeout(timer);
    const u = result?.usage || {};
    resolve({
      outcome: result ? (result.is_error ? "error" : "done") : "no_result",
      answer: result?.result ?? stderr,
      wallMs: result?.duration_ms ?? performance.now() - started,
      processMs: performance.now() - started,
      apiMs: result?.duration_api_ms, turns: result?.num_turns,
      inTok: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      cachedTok: u.cache_read_input_tokens || 0, outTok: u.output_tokens || 0,
      costUSD: result?.total_cost_usd, models: Object.keys(result?.modelUsage || {}),
      denials: (result?.permission_denials || []).map((d) => String(d.tool_input?.command ?? d.tool_name).slice(0, 200)),
      blocked: events.filter((e) => e.error && /pilot bench guard/.test(e.result)).length,
      events,
    });
  }));
}
