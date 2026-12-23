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

## Proof

**Browser commands run 3.7x faster on average than the original Browser Relay
1.5.4.** The typical (median) command is about 2x faster, and **whole AI jobs
finish 1.75x sooner**: 274 s to 156 s for six jobs, all answers right.

The average is a geometric mean over 49 everyday operations, 9 of them timed on
a fresh tab for both builds; the largest gains are on tabs you are not looking
at, where the original takes 1 to 2 seconds.

<img src="docs/speed/commands.svg" alt="Median milliseconds per command, original 1.5.4 against this version: click 13.0 and 1.6, read 32.1 and 4.2, observe 31.1 and 4.1, screenshot 69.3 and 51.4, command-line read 122 and 76, grouped click in a background tab 991 and 6.3, navigate 509 and 510.">

Whole jobs, with Claude Sonnet 5.6, three runs each:

<img src="docs/speed/total.svg" alt="Median seconds per job, original 1.5.4 against this version: five-step form 67.5 and 33.0, search and paging 20.5 and 18.2, comparing books 43.8 and 15.8, dashboard filtering 60.9 and 34.5, slow and covered buttons 48.8 and 29.8, dialog and long page 32.8 and 25.1.">

The likely range for the whole-job gain is 1.6x to 2.0x.
[Method, raw results and how to recompute them](docs/speed/README.md).

<details>
<summary>The latest step on its own</summary>

A separate measurement: **our own previous build (1.5.4-rg.6)**, not the
original, against the build that became 1.5.4-rg.8. It is part of the total
above, so do not add or multiply the two.

| Model driving the browser | Previous build | This step | Faster by | Right answers |
| --- | --- | --- | --- | --- |
| Claude Opus 5.6 | 220.1 s | 158.0 s | 1.39x | 18 of 18, both builds |
| Claude Sonnet 5.6 | 204.7 s | 142.1 s | 1.44x | 18 of 18, both builds |

Not every job gained: with Sonnet 5.6 the long-page job was slightly slower
(20.9 s to 21.4 s).

</details>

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
- The one-off `type --submit` and `key Enter` commands now submit the form. The
  original pressed the key without submitting.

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

- One model (Claude Sonnet 5.6) and one Mac, six jobs, three runs each. Your
  sites will differ.
- This version's final choices were made after seeing results on these jobs, so
  they are not unseen tests for it.
- Clicking inside a frame from another site is slightly slower: 64 ms against 50.
- Model thinking is most of a whole job. That is why the 3.7x average for
  commands does not carry over to whole jobs.
- Handing browser work to a second, fresh agent gave no real gain (1.0x to 1.1x).
  Small decision models as pilots failed our accuracy marks.
- In a stress test of very rapid page loads, Chromium itself crashed a few
  times with an earlier version of this speed work and never without it. The
  cause is not known.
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
