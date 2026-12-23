<p align="center">
  <img src="extension/icons/icon128.png" width="80" height="80" alt="">
</p>

<h1 align="center">Browser Relay, tuned for speed</h1>

<p align="center">
  Your AI agent works in the Chrome you are already signed in to, and finishes sooner.
</p>

<p align="center">
  <a href="https://rajeev-sg.github.io/browser-relay/?utm_source=github&utm_medium=referral&utm_campaign=relay-fork-202612&utm_content=readme-top">Results</a> ·
  <a href="#install">Install</a> ·
  <a href="#what-is-different">What is different</a> ·
  <a href="https://github.com/reliefeai/browser-relay#readme">Original README</a> ·
  <a href="https://github.com/reliefeai/browser-relay/blob/main/docs/README.zh-CN.md">中文（上游）</a>
</p>

This is an independent project that began as a fork of
[reliefeai/browser-relay](https://github.com/reliefeai/browser-relay). It has
since become its own thing, built around one goal: agents should finish real
browser work in less time.

## Credit where it is due

**[reliefeai](https://github.com/reliefeai/browser-relay) and its contributors
made Browser Relay**: the relay, the Chrome extension, the command line, the
agent skill and remote mode. It is generous, careful work and it is why this
project exists. Thank you. Their work builds in turn on
[chengyixu/openclaw-browser-relay](https://github.com/chengyixu/openclaw-browser-relay),
with auto-attach ideas from
[blakesabatinelli/openclaw-chrome-relay](https://github.com/blakesabatinelli/openclaw-chrome-relay).

**Thank you to OpenAI** too. 61 commits in the original project's history are
authored as Codex, OpenAI's coding agent, and the original measured itself
against Codex's browser tools.

This project is not made, sponsored or endorsed by reliefeai or OpenAI. It keeps
the original [MIT licence](LICENSE) and copyright lines.

## Proof

**Total gain since the original (upstream 1.5.4 → this project, 1.5.4-rg.8):**
_`[FIGURE PENDING: being measured directly]`_

### The latest step, measured

This compares **our own previous build (1.5.4-rg.6)**, not the original, with
the build that became 1.5.4-rg.8.

| Model driving the browser | Previous build | This step | Faster by | Right answers |
| --- | --- | --- | --- | --- |
| Claude Opus 5.6 | 220.1 s | 158.0 s | **1.39x** | 18 of 18, both builds |
| Claude Sonnet 5.6 | 204.7 s | 142.1 s | **1.44x** | 18 of 18, both builds |

<img src="docs/speed/latest-step.svg" alt="Median seconds per task, previous build against this step, for Claude Opus 5.6 and Claude Sonnet 5.6. Eleven of the twelve pairs got faster; with Sonnet 5.6 the long-page task took 21.4 seconds against 20.9.">

Seconds are the six task medians added together. Six tasks, three runs each, two
models: 72 runs in these two comparisons, on one Apple silicon Mac, in Claude
Code with a long conversation already loaded. The new build was used with its new
agent guide, so the figure covers both.
[Method, raw figures and how to recompute them](docs/speed/README.md).

## What is different

The original already runs grouped actions and scripts. These are the changes on
top of 1.5.4.

**Fewer turns of thinking**
- A dropdown can be picked by the words you see, not its hidden value.
- `repeat` clicks, presses or scrolls until something appears, in one step.
- In grouped actions from the command line, a button or field that is not ready
  is given up to 5 seconds instead of failing at once.
- The agent guide asks for a whole stretch of work in one command.

**Less waiting inside each command**
- Clicks, and waits for something to appear, answer as soon as the page does.
- Screenshots use a faster encoder, and very large ones are still packed to fit.
- The command line talks to the local relay more directly.

**Easier to share your Chrome**
- Each agent session's tabs sit in their own named tab group.
- The older one-off commands respect sessions too.
- The extension reloads itself when its code is older than the relay.
- Stricter checks on who may call the relay.

**Faults fixed**
- Scrolling a background tab no longer reports success without moving.
- A click in a newly added frame no longer lands on the page behind it.
- Scripts (`exec`) work on Node 26.

## Install

You need desktop Chrome and Node.js 18 or newer.

```bash
npm install -g https://github.com/Rajeev-SG/browser-relay/archive/refs/heads/rajeev/main.tar.gz
```

> **Use that address.** `npm install -g @linsoai/browser-relay` and
> `browser-relay update` both fetch the original project's version and replace
> this one. To update, run the command above again.

The install tries to register a background service for your user, as the
original does. Then:

```bash
browser-relay path     # load this folder at chrome://extensions → Developer mode → Load unpacked
browser-relay tabs     # your open tabs
browser-relay skill install --agent claude-code codex
```

If no tabs appear, `browser-relay doctor` says why. Everything else works as in
the [original README](https://github.com/reliefeai/browser-relay#readme).

## Several steps in one command

```bash
browser-relay actions --tab <id> --session invoices --stdin <<'JSON'
[
  {"type":"fill","target":{"role":"textbox","name":"Client"},"text":"Acme"},
  {"type":"select","target":{"role":"combobox","name":"Status"},"value":"Overdue"},
  {"type":"click","target":{"role":"button","name":"Apply"}},
  {"type":"wait","target":{"role":"heading","name":"Results"}},
  {"type":"repeat","action":{"type":"click","target":{"role":"link","name":"Next page"}},"until":{"target":{"role":"link","name":"Invoice 204"}}},
  {"type":"click","target":{"role":"link","name":"Invoice 204"}}
]
JSON
```

The agent sends this once and gets the resulting page back. If a step meets
something unexpected, the group stops there and says how far it got.

## Limits

- The measurements cover six tasks on one Mac. Your sites will differ.
- Not every task got faster: with Sonnet 5.6, one was slightly slower (20.9 s → 21.4 s).
- Most of the remaining time is the model thinking. Faster clicks alone do little
  for a whole task.
- Handing browser work to a second, fresh agent gave no real gain (1.0x to 1.1x).
  Small decision models as pilots failed our accuracy marks.
- In a stress test of rapid page loads, Chromium 153 crashed 3 times in 20,262
  loads with an earlier version of this speed work and never in 26,806 without
  it. The cause is not known.
- On Windows the check on which extension is connecting is not applied; web
  pages are still refused there.
- Builds are not published to npm.

<details>
<summary>Settings this project adds</summary>

| Setting | What it does |
| --- | --- |
| `--session <name>` | Names the agent session that owns a tab, on every tab command |
| `BROWSER_RELAY_SESSION` | The same, for an MCP server |
| `BROWSER_RELAY_EXTENSION_IDS` | Allows an extension loaded from a folder other than the installed package |
| **Group session tabs** (extension options) | Turns the tab groups off |
| `--return-when-quiet` | `navigate` returns once the page has gone quiet. Follow it with a `wait` |
| `BROWSER_RELAY_EXPERIMENTAL` | Opts in to experimental features; all off by default |

On macOS the log is at `~/Library/Logs/browser-relay/browser-relay.log`.

</details>

Outcome contract: [OUTCOME.md](OUTCOME.md). Changes to it need a second reviewer.
