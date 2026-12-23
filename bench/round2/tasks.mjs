// Five read-only tasks on five public sites with no sign-in. The request text is
// given to both sides word for word. Expected values come from a second source
// (an API, the source repository or a package index), never from the page the
// agents drive.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const get = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "user-agent": "bench-checker" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
};
export const norm = (s) => String(s ?? "").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();
const has = (answer, value) => norm(answer).includes(norm(value));
// A number range as one token: "6-21", "6 - 21 V", "6 to 21".
const range = (s) => norm(s).replace(/(\d)\s*(v\s*)?(-|to)\s*(\d)/g, "$1-$4");

export const TASKS = [
  {
    id: "govuk-search",
    url: "https://www.gov.uk/search/news-and-communications",
    request: `On this GOV.UK news and communications search, search for "otter", keep only items from the organisation "Environment Agency" updated after 1 April 2023 and before 31 December 2023, and sort by "Updated (oldest)". Report the title of the first result.`,
    source: "GOV.UK search API (www.gov.uk/api/search.json) with the same filters",
    expected: async () => {
      const d = await (await get("https://www.gov.uk/api/search.json?q=otter&filter_organisations=environment-agency&filter_content_purpose_supergroup=news_and_communications&filter_public_timestamp=from:2023-04-01,to:2023-12-31&order=public_timestamp&count=1&fields=title")).json();
      return d.results[0].title;
    },
    matches: (answer, title) => has(answer, title),
  },
  {
    id: "datagov-paging",
    url: "https://www.data.gov.uk/search?q=otter",
    request: `In these data.gov.uk search results for "otter", page through until you find the dataset titled "Northern North Sea saithe, cod and haddock 2003/04 - Fisheries Science Partnership". Open it and report how many saithe otoliths were collected.`,
    source: "data.gov.uk CKAN API (package_show) description of that dataset",
    expected: async () => {
      const d = await (await get("https://ckan.publishing.service.gov.uk/api/3/action/package_show?id=5da583b0-331f-4aff-bcb0-0a9a538fb198")).json();
      return d.result.notes.match(/collected\s+from\s+(\d+)\s+saithe/i)[1];
    },
    matches: (answer, n) => new RegExp(`\\b${n}\\b`).test(norm(answer)),
  },
  {
    id: "python-docs",
    url: "https://docs.python.org/3/",
    request: `From this Python documentation home page, go through the Library Reference to the logging.handlers module and report the default value of the timeout parameter of SMTPHandler.`,
    source: "CPython documentation source on GitHub (Doc/library/logging.handlers.rst, branch 3.14)",
    expected: async () => {
      const t = await (await get("https://raw.githubusercontent.com/python/cpython/3.14/Doc/library/logging.handlers.rst")).text();
      return t.match(/class:: SMTPHandler\([^)]*timeout=([\d.]+)/)[1];
    },
    matches: (answer, n) => new RegExp(`(^|[^\\d.])${n.replace(".", "\\.")}($|[^\\d]|\\.(?!\\d))`).test(norm(answer)),
  },
  {
    id: "arduino-compare",
    url: "https://docs.arduino.cc/hardware/",
    request: `Using these Arduino hardware pages, compare the Nano ESP32 and the Nano 33 IoT: report the nominal input voltage range in the Tech Specs of each, as "Nano ESP32: ...; Nano 33 IoT: ...".`,
    source: "tech-specs.yml of both boards in the arduino/docs-content repository",
    expected: async () => {
      const spec = async (board) => (await (await get(`https://raw.githubusercontent.com/arduino/docs-content/main/content/hardware/nano/boards/${board}/tech-specs.yml`)).text()).match(/Input voltage \(nominal\):\s*([\d.]+\s*-\s*[\d.]+)/)[1];
      return { esp32: (await spec("nano-esp32")).replace(/\s/g, ""), iot: (await spec("nano-33-iot")).replace(/\s/g, "") };
    },
    // Each range must follow its own board's name.
    matches: (answer, want) => {
      const a = range(answer);
      // The last place a range directly follows the name (checker corrected after scoring).
      const after = (name) => [...a.matchAll(new RegExp(`${name}[^\\d]{0,15}(\\d+(?:\\.\\d+)?-\\d+(?:\\.\\d+)?)`, "g"))].at(-1)?.[1];
      return after("esp32") === want.esp32 && after("33 iot") === want.iot;
    },
  },
  {
    id: "alpine-filter",
    url: "https://pkgs.alpinelinux.org/packages",
    request: `In this Alpine Linux package search, filter to branch v3.20, repository main and architecture aarch64, search for the package "nginx-mod-http-geoip2", open it and report its version and licence.`,
    source: "the v3.20/main/aarch64 APKINDEX file on dl-cdn.alpinelinux.org",
    expected: async () => {
      const file = join(mkdtempSync(join(tmpdir(), "apk-")), "i.tgz");
      writeFileSync(file, Buffer.from(await (await get("https://dl-cdn.alpinelinux.org/alpine/v3.20/main/aarch64/APKINDEX.tar.gz")).arrayBuffer()));
      const index = execFileSync("tar", ["-xzOf", file, "APKINDEX"], { maxBuffer: 1e8 }).toString();
      const block = index.split("\n\n").find((b) => b.includes("\nP:nginx-mod-http-geoip2\n"));
      return { version: block.match(/^V:(.*)$/m)[1], licence: block.match(/^L:(.*)$/m)[1] };
    },
    matches: (answer, want) => has(answer, want.version) && has(answer, want.licence),
  },
];
