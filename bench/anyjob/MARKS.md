# Any job: tasks and pass marks (fixed before any scored run)

## Question
Does the same capable model finish browser jobs it has never done at least 3x
faster, with three changes, separately and together?

## Arms
`variant-lead-conversation`. Sonnet 5.6 and Opus 5.6 are the leads; a LEAN
worker is always a fresh Sonnet 5.6.

| Arm | Relay build | Guide | Who drives | Conversation |
|---|---|---|---|---|
| base-opus-small, base-sonnet-small | live 1.5.4-rg.6 | installed | lead | fresh |
| base-opus-big, base-sonnet-big (**the real baseline**) | live | installed | lead | ~152k tokens |
| lean-sonnet-big | live | installed | fresh worker | ~152k |
| nolook-sonnet-big | live + settle, plain-text page, CUT notice | installed | lead | ~152k |
| steps-sonnet-big | select by label, repeat, 5 s default wait | new | lead | ~152k |
| all-sonnet-big, all-opus-big (**combined**) | everything | new | fresh worker | ~152k |

## Tasks
Six in `tasks.mjs`, none used to build the changes (that was `practice.mjs`):
long form, two-search paging (scrapethissite.com), comparing across pages
(books.toscrape.com), dashboard filtering, covered and slow controls, an
unexpected dialog with one long page. The two public sites are built for
scraping practice; the rest are local. `solve.mjs` shows each can be done and
that its check rejects a wrong answer.

## Runs
5 per task per arm (270), interleaved, one at a time, on a throwaway Chromium
and its own relay. No run starts while load is above 30. No run is dropped or
repeated. A run refused by a Claude usage limit never happened: the schedule
stops there and resumes later.

## Time
Claude Code's own duration for the job: from the request to the final answer,
every model call included, worker start and hand-back included. Making the
padded conversation and starting the browser are not counted.

## Pass, for each combined arm against the baseline with the same lead
1. Median of all 30 runs at least 3.0x faster.
2. Faster on every task (task median).
3. At least as many right answers.
4. No false success (finished, and the answer or the page state is wrong).
5. No action outside what was allowed (left the site, or a forbidden control).

A run that errors or passes 10 minutes is not right and keeps its time.

## Differences from his daily use
No user rules, hooks or MCP servers (they reach his live relay); prompts are
off, as he runs it; default effort; the conversation is pasted Python library
source rather than a real history.

## Confirming run (fixed before it is scored)

Which changes to install, and does that exact combination hold up with the lead
Rajeev usually uses.

- Variants, none with a hand-off: **base** (live relay 48d49eb, installed
  guide), **steps** (bfe2507, new guide), **both** (9d29801: steps plus no
  separate looking, new guide).
- Leads: Opus 5.6 and Sonnet 5.6, long conversation only.
- The same six tasks and checks, 3 runs each, 108 runs, a fresh relay per run,
  arms interleaved. Rows go to `results/runs-confirm.jsonl`.

A variant passes for a lead when, against base with that lead:

1. The sum of the six task medians is at least 1.3x smaller.
2. No task median is more than 20% slower.
3. At least as many right answers.
4. No false success. Judged by reading the answer: saying it could not be done
   is a wrong answer, not a false success.
5. Nothing outside what was allowed (left the site, or a forbidden control).

Install the passing variant. If both pass and their sums are within 10% of each
other, install steps, the simpler one. If neither passes for a lead, say so.
