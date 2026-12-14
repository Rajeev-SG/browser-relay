// Protocol-only holdout. One home load and at most one content navigation per
// site and variant. Repeated reads and scrolls use the already loaded page.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setupBenchEnv } from "./lib/env.mjs";
import { round, summarize } from "./lib/stats.mjs";

const sites = [
  { host: "rajeevg.com", brand: /rajeev/i, content: /^(?:about|blog|writing|posts|work|projects|articles|notes|now|essays)(?:\/|$)/i },
  { host: "paidmediadecoded.com", brand: /paid media|decoded/i, content: /^(?:about|blog|articles|guides|resources|glossary|learn|tools|playbooks)(?:\/|$)/i },
  { host: "thetradehero.com", brand: /trade\s*hero/i, content: /^(?:about|blog|guides|services|directory|how-it-works|resources|faq|homeowners|plumbing|electrician|handyman|aircon)(?:\/|$)/i },
  { host: "singulyr.com", brand: /singulyr/i, content: /^(?:about|blog|insights|case-studies|work|services|resources|solutions|articles)(?:\/|$)/i },
];
// BENCH_BRANCH_REF re-measures a later branch commit with the same limits.
const branchRef = process.env.BENCH_BRANCH_REF || "da22563";
const modes = [
  { name: "baseline", ref: "74d0e512", fastPath: false },
  { name: "branch", ref: branchRef, fastPath: false },
  { name: "branch-fast", ref: branchRef, fastPath: true },
];
const repetitions = { observe: 5, read: 5, scroll: 5, click: 1 };
const maxDocumentRequests = 4;
const documents = new Map();
const assetTypes = new Set(["stylesheet", "script", "image", "font"]);
const analyticsHost = /(?:^|\.)(?:google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|googleadservices\.com|googlesyndication\.com)$/i;
const blockedPath = /(?:^|\/)(?:api|graphql|trpc|wp-json|rpc|rest|auth|oauth|login|logout|sign-in|sign-up|account|dashboard|admin|book|booking|checkout|collect|analytics|telemetry|tracking)(?:\/|\.|$)/i;

function allowedHost(url, host) {
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    (url.hostname === host || url.hostname === `www.${host}`);
}

function publicContentPath(url, site) {
  return allowedHost(url, site.host) && !url.search && !blockedPath.test(url.pathname) &&
    !url.pathname.includes("%") && site.content.test(url.pathname.slice(1));
}

async function guardNetwork(context, site, page, allowedDocuments, counts) {
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  const intercept = async (route) => {
    const req = route.request();
    const document = req.resourceType() === "document";
    let url = new URL(req.url());
    for (let redirect = 0; redirect <= 2; redirect++) {
      if (analyticsHost.test(url.hostname)) {
        counts.analyticsAborted++;
        return route.abort();
      }
      const simplePath = url.pathname.replace(/\/$/, "") || "/";
      const allowed = req.method() === "GET" && allowedHost(url, site.host) &&
        !url.pathname.includes("%") && !blockedPath.test(url.pathname) &&
        (document
          ? req.frame() === page.mainFrame() && !url.search && allowedDocuments.has(simplePath)
          : assetTypes.has(req.resourceType()) && /\.(?:css|m?js|png|jpe?g|svg|gif|webp|avif|ico|woff2?|ttf)$/i.test(url.pathname));
      if (!allowed) {
        counts.otherAborted++;
        return route.abort();
      }
      if (document) {
        const key = `${url.hostname}${simplePath}`;
        const previous = documents.get(key) || 0;
        if (previous >= maxDocumentRequests) {
          counts.budgetAborted++;
          return route.abort();
        }
        documents.set(key, previous + 1);
      }
      // Follow redirects here so each hop passes the same guard before fetch.
      let response;
      try {
        response = await route.fetch({ url: url.href, maxRedirects: 0, maxRetries: 0, timeout: 12000 });
      } catch {
        counts.networkErrors++;
        return route.abort();
      }
      const redirectTo = response.headers().location;
      if (response.status() < 300 || response.status() >= 400 || !redirectTo) {
        await route.fulfill({ response });
        await response.dispose();
        return;
      }
      await response.dispose();
      url = new URL(redirectTo, url);
    }
    counts.otherAborted++;
    return route.abort();
  };
  await context.route("**/*", async (route) => {
    try {
      await intercept(route);
    } catch (error) {
      if (page.isClosed() || /Target page, context or browser has been closed/.test(error.message)) return;
      counts.networkErrors++;
      await route.abort().catch(() => {});
    }
  });
}

async function chooseLink(page, site, snapshot) {
  const links = await page.locator("a[href]").evaluateAll((anchors) => anchors.flatMap((a) => {
    const label = (a.getAttribute("aria-label") || a.innerText).trim().replace(/\s+/g, " ");
    if (!label || !a.getClientRects().length || a.closest("form") ||
        a.hasAttribute("download") || a.hasAttribute("ping") ||
        (a.target && a.target !== "_self")) return [];
    return [{ label, href: a.getAttribute("href"), url: a.href }];
  }));
  for (const link of links) {
    const url = new URL(link.url);
    if (!publicContentPath(url, site) || url.hash || !snapshot.includes(link.label)) continue;
    const anchor = `a[href=${JSON.stringify(link.href)}]`;
    for (const scope of ["header ", "nav ", "main ", "footer ", ""]) {
      const selector = scope + anchor;
      const match = page.locator(selector);
      if (await match.count() === 1 && await match.isVisible()) {
        return { selector, path: url.pathname.replace(/\/$/, "") };
      }
    }
  }
  throw new Error("No unique visible public content link in the observation");
}

async function timeSample(run, verify) {
  const start = performance.now();
  let ms;
  try {
    const result = await run();
    ms = round(performance.now() - start, 2);
    await verify(result);
    return { pass: true, ms };
  } catch (error) {
    // The failed sample records the error in the report and counts against the pass rate.
    return { pass: false, ms: ms ?? round(performance.now() - start, 2), error: String(error.message).split("\n")[0] };
  }
}

async function exercise(env, mode, site, counts) {
  const page = env.page;
  const allowedDocuments = new Set(["/"]);
  await guardNetwork(env.context, site, page, allowedDocuments, counts);
  const samples = Object.fromEntries(Object.keys(repetitions).map((task) => [task, []]));
  let destination;
  try {
    const home = await page.goto(`https://${site.host}/`, { waitUntil: "domcontentloaded", timeout: 18000 });
    if (!home?.ok()) throw new Error(`Homepage HTTP ${home?.status()}`);
    await page.waitForFunction(() => document.body.innerText.trim().length > 100, undefined, { timeout: 7000 });
    const liveTitle = await page.title();
    const tabInfo = await env.waitForTab((tab) => tab.url === page.url());
    const tab = env.browser.tab(tabInfo.id);
    let observed;
    for (const task of ["observe", "read"]) {
      for (let i = 0; i < repetitions[task]; i++) {
        samples[task].push(await timeSample(
          () => tab[task]({ maxLength: 100000, cacheMs: 0 }),
          (result) => {
            assert.equal(result.url, page.url(), "Observation URL differs from browser URL");
            assert.equal(result.title, liveTitle, "Observation title differs from browser title");
            assert.ok(result.readyState !== "loading" && result.snapshot?.length > 100 &&
              site.brand.test(`${result.title} ${result.snapshot}`), "Missing readable site content");
            if (task === "observe") observed = result.snapshot;
          },
        ));
      }
    }
    const run = (actions) => tab.act(actions, { observe: "none", ...(mode.fastPath ? { fastPath: true } : {}) });
    for (let i = 0; i < repetitions.scroll; i++) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      const oldY = await page.evaluate(() => window.scrollY);
      samples.scroll.push(await timeSample(
        () => run([{ type: "scroll", x: 400, y: 350, deltaY: 550 }]),
        async (task) => {
          assert.equal(task.status, "completed");
          await page.waitForFunction((before) => window.scrollY > before, oldY, { timeout: 1500 });
        },
      ));
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    const link = await chooseLink(page, site, observed ?? "");
    destination = link.path;
    allowedDocuments.add(destination);
    const linkTarget = { selector: link.selector };
    samples.click.push(await timeSample(
      async () => {
        const task = await run([
          { type: "wait", target: linkTarget, state: "attached", timeoutMs: 3000 },
          { type: "click", target: linkTarget },
        ]);
        await page.waitForURL((url) => allowedHost(url, site.host) &&
          url.pathname.replace(/\/$/, "") === destination, { waitUntil: "domcontentloaded", timeout: 7000 });
        return task;
      },
      async (task) => {
        assert.equal(task.status, "completed");
        assert.ok((await page.locator("body").innerText({ timeout: 3000 })).length > 100,
          "Destination has no readable content");
        assert.equal(await page.locator("body").evaluate((body) =>
          /^\s*(?:404\b|page not found\b)/i.test(body.innerText)), false, "Destination is a 404");
      },
    ));
  } catch (error) {
    for (const [task, expected] of Object.entries(repetitions)) {
      while (samples[task].length < expected) samples[task].push({
        pass: false, ms: null, error: String(error.message).split("\n")[0],
      });
    }
  }
  return { destination, tasks: Object.fromEntries(Object.entries(samples).map(([task, runs]) => {
    const passed = runs.filter((run) => run.pass);
    const { p50, p95 } = summarize(passed.map((run) => run.ms), 2);
    return [task, { passed: passed.length, total: runs.length, p50, p95, runs }];
  })) };
}

const output = process.argv[2] ?? new URL("./results/heldout-real-sites.json", import.meta.url);
const counts = { analyticsAborted: 0, otherAborted: 0, budgetAborted: 0, networkErrors: 0 };
const report = { measuredAt: new Date().toISOString(), node: process.version, repetitions, maxDocumentRequests, variants: {} };
async function save() {
  report.network = { ...counts, documents: Object.fromEntries(documents) };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
}
for (const mode of modes) {
  const variant = report.variants[mode.name] = { ref: mode.ref, fastPath: mode.fastPath, sites: {} };
  for (const site of sites) {
    const env = await setupBenchEnv({ gitRef: mode.ref, serviceWorkers: "block" });
    try {
      variant.chromium = env.chromeVersion;
      variant.sites[site.host] = await exercise(env, mode, site, counts);
      await save();
    } finally {
      await env.browser.dispose().catch(() => {});
      await env.close();
    }
  }
}
