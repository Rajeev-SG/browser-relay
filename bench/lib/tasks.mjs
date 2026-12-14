// Frozen Dev and Held-Out task suites with independent Playwright page-state verifiers.
// Held-out tasks MUST NOT be tuned on; they are evaluated strictly at baseline and post-optimization.

export const DEV_TASKS = [
  {
    id: "dev_invoice_form",
    split: "dev",
    title: "Invoice Search Form (120ms async delay)",
    urlPath: "/invoice-form.html?delay=120",
    fastUrlPath: "/invoice-form.html?delay=0",
    params: { query: "invoice", owner: "alice", active: true },
    instruction:
      'Fill Search with "invoice", select Owner "alice", check "Active only", click "Search records", wait until #status has data-ready="true" showing "Found: invoice / alice / active".',
    reset: async (page, url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => {
        localStorage.removeItem("invoice-last-search");
        sessionStorage.removeItem("invoice-last-search");
      });
    },
    verify: async (page, params = { query: "invoice", owner: "alice", active: true }, { tabIsolated = false } = {}) => {
      const expected = `Found: ${params.query} / ${params.owner} / ${params.active ? "active" : "all"}`;
      const state = await page.evaluate(() => ({
        statusText: document.querySelector("#status")?.textContent?.trim() || "",
        ready: document.querySelector("#status")?.dataset?.ready || "",
        saved: localStorage.getItem("invoice-last-search") || "",
        tabSaved: sessionStorage.getItem("invoice-last-search") || "",
      }));
      const persistedOk = tabIsolated ? state.tabSaved === expected : (state.saved === expected && state.tabSaved === expected);
      return {
        pass: state.statusText === expected && state.ready === "true" && persistedOk,
        expected,
        observed: state,
      };
    },
    legacyRun: async ({ request, tabId, params = { query: "invoice", owner: "alice", active: true } }) => {
      await request("GET", `/api/snapshot?tabId=${tabId}&maxLength=20000`);
      await request("POST", "/api/type", { tabId, selector: "#query", text: params.query, clear: true });
      await request("POST", "/api/eval", {
        tabId,
        expression: `(()=>{const e=document.querySelector('#owner');e.value=${JSON.stringify(params.owner)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
      });
      await request("POST", "/api/click", { tabId, selector: "#active" });
      await request("POST", "/api/click", { tabId, selector: "#submit-btn" });
      await request("POST", "/api/wait", { tabId, selector: "#status[data-ready]", timeoutMs: 5000 });
      await request("GET", `/api/snapshot?tabId=${tabId}&maxLength=20000`);
    },
    actionsRun: async ({ request, tabId, sessionId, params = { query: "invoice", owner: "alice", active: true } }) => {
      const state = await request("POST", "/api/observe", { tabId, sessionId });
      const refOf = (role, name) => {
        const line = state.snapshot.split("\n").find((l) => l.includes(`] ${role} ${JSON.stringify(name)}`));
        return line ? { ref: line.match(/^\s*\[([^\]]+)\]/)[1] } : null;
      };
      await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "fill", target: refOf("textbox", "Search"), text: params.query },
          { type: "select", target: refOf("combobox", "Owner"), value: params.owner },
          { type: "check", target: refOf("checkbox", "Active only"), checked: params.active },
          { type: "click", target: refOf("button", "Search records") },
          { type: "wait", target: { selector: "#status[data-ready]" } },
        ],
      });
    },
    playwrightDirectRun: async (page, params = { query: "invoice", owner: "alice", active: true }) => {
      await page.locator("body").ariaSnapshot();
      await page.locator("#query").fill(params.query);
      await page.locator("#owner").selectOption(params.owner);
      await page.locator("#active").check();
      await page.locator("#submit-btn").click();
      await page.locator("#status[data-ready]").waitFor();
      await page.locator("body").ariaSnapshot();
    },
  },
  {
    id: "dev_todomvc_local",
    split: "dev",
    title: "TodoMVC Local (microbench semantics)",
    urlPath: "/todomvc.html",
    fastUrlPath: "/todomvc.html",
    params: { first: "Email supplier", second: "Review invoice" },
    instruction:
      'Add exactly two todos: "Email supplier" then "Review invoice" (type into .new-todo and press Enter for each). Mark ONLY "Email supplier" complete. Click the "Active" filter link (#/active). Verify only "Review invoice" is shown and "1 item left".',
    reset: async (page, url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => {
        localStorage.removeItem("react-todos");
        location.hash = "#/";
      });
      await page.reload({ waitUntil: "domcontentloaded" });
    },
    verify: async (page, params = { first: "Email supplier", second: "Review invoice" }) => {
      const state = await page.evaluate(() => ({
        url: location.href,
        items: Array.from(document.querySelectorAll(".todo-list li")).map((e) => ({
          text: e.innerText.trim(),
          completed: e.classList.contains("completed"),
        })),
        saved: JSON.parse(localStorage.getItem("react-todos") || "[]").map((x) => ({
          title: x.title,
          completed: !!x.completed,
        })),
      }));
      const savedSorted = state.saved
        .map((x) => `${x.title}:${x.completed}`)
        .sort();
      const expectedSorted = [`${params.first}:true`, `${params.second}:false`].sort();
      const pass =
        state.url.includes("#/active") &&
        state.items.length === 1 &&
        state.items[0].text.includes(params.second) &&
        !state.items[0].completed &&
        JSON.stringify(savedSorted) === JSON.stringify(expectedSorted);
      return { pass, expected: expectedSorted, observed: state };
    },
    legacyRun: async ({ request, tabId, params = { first: "Email supplier", second: "Review invoice" } }) => {
      await request("GET", `/api/snapshot?tabId=${tabId}&maxLength=20000`);
      await request("POST", "/api/type", { tabId, selector: ".new-todo", text: params.first, submit: true });
      await request("POST", "/api/type", { tabId, selector: ".new-todo", text: params.second, submit: true });
      await request("POST", "/api/click", { tabId, selector: ".todo-list li:first-child .toggle" });
      await request("POST", "/api/click", { tabId, selector: '.filters a[href="#/active"]' });
      await request("POST", "/api/wait", { tabId, selector: '.filters a[href="#/active"].selected', timeoutMs: 3000 });
      await request("GET", `/api/snapshot?tabId=${tabId}&maxLength=20000`);
    },
    actionsRun: async ({ request, tabId, sessionId, params = { first: "Email supplier", second: "Review invoice" } }) => {
      await request("POST", "/api/observe", { tabId, sessionId });
      await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "fill", target: { selector: ".new-todo" }, text: params.first, submit: true },
          { type: "fill", target: { selector: ".new-todo" }, text: params.second, submit: true },
          { type: "click", target: { selector: ".todo-list li:first-child .toggle" } },
          { type: "click", target: { selector: '.filters a[href="#/active"]' } },
          { type: "wait", target: { selector: '.filters a[href="#/active"].selected' } },
        ],
      });
    },
    playwrightDirectRun: async (page, params = { first: "Email supplier", second: "Review invoice" }) => {
      await page.locator(".new-todo").fill(params.first);
      await page.locator(".new-todo").press("Enter");
      await page.locator(".new-todo").fill(params.second);
      await page.locator(".new-todo").press("Enter");
      await page.locator(".todo-list li:first-child .toggle").click();
      await page.locator('.filters a[href="#/active"]').click();
      await page.locator('.filters a[href="#/active"].selected').waitFor();
    },
  },
  {
    id: "dev_table_queue",
    split: "dev",
    title: "Operations Queue Add + Filter (40ms async commit)",
    urlPath: "/table-workflow.html?delay=40",
    fastUrlPath: "/table-workflow.html?delay=0",
    params: { title: "Verify US pixel", priority: "high", filter: "pixel" },
    instruction:
      'Click "New Entry", fill Title with "Verify US pixel", select Priority "high", click "Confirm Entry", wait for #queue-status[data-saved], then filter by "pixel" and priority "high".',
    reset: async (page, url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => localStorage.removeItem("ops-queue-rows"));
      await page.reload({ waitUntil: "domcontentloaded" });
    },
    verify: async (page, params = { title: "Verify US pixel", priority: "high", filter: "pixel" }) => {
      const state = await page.evaluate(() => ({
        rows: Array.from(document.querySelectorAll("#tbody tr")).map((tr) =>
          Array.from(tr.querySelectorAll("td")).map((td) => td.textContent.trim()),
        ),
        savedAttr: document.querySelector("#queue-status")?.dataset?.saved || "",
        stored: JSON.parse(localStorage.getItem("ops-queue-rows") || "[]"),
      }));
      const pass =
        state.savedAttr === params.title &&
        state.rows.length === 1 &&
        state.rows[0][0] === params.title &&
        state.rows[0][1] === params.priority &&
        state.stored.some((r) => r.title === params.title && r.priority === params.priority);
      return { pass, expected: params, observed: state };
    },
    legacyRun: async ({ request, tabId, params = { title: "Verify US pixel", priority: "high", filter: "pixel" } }) => {
      await request("GET", `/api/snapshot?tabId=${tabId}&maxLength=20000`);
      await request("POST", "/api/click", { tabId, selector: "#open-add" });
      await request("POST", "/api/type", { tabId, selector: "#entry-title", text: params.title, clear: true });
      await request("POST", "/api/eval", {
        tabId,
        expression: `(()=>{const e=document.querySelector('#entry-priority');e.value=${JSON.stringify(params.priority)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
      });
      await request("POST", "/api/click", { tabId, selector: "#confirm-add" });
      await request("POST", "/api/wait", { tabId, selector: "#queue-status[data-saved]", timeoutMs: 5000 });
      await request("POST", "/api/type", { tabId, selector: "#filter-input", text: params.filter, clear: true });
      await request("POST", "/api/eval", {
        tabId,
        expression: `(()=>{const e=document.querySelector('#priority-filter');e.value=${JSON.stringify(params.priority)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
      });
      await request("GET", `/api/snapshot?tabId=${tabId}&maxLength=20000`);
    },
    actionsRun: async ({ request, tabId, sessionId, params = { title: "Verify US pixel", priority: "high", filter: "pixel" } }) => {
      await request("POST", "/api/observe", { tabId, sessionId });
      await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "click", target: { selector: "#open-add" } },
          { type: "fill", target: { selector: "#entry-title" }, text: params.title },
          { type: "select", target: { selector: "#entry-priority" }, value: params.priority },
          { type: "click", target: { selector: "#confirm-add" } },
          { type: "wait", target: { selector: "#queue-status[data-saved]" } },
          { type: "fill", target: { selector: "#filter-input" }, text: params.filter },
          { type: "select", target: { selector: "#priority-filter" }, value: params.priority },
        ],
      });
    },
    playwrightDirectRun: async (page, params = { title: "Verify US pixel", priority: "high", filter: "pixel" }) => {
      await page.locator("#open-add").click();
      await page.locator("#entry-title").fill(params.title);
      await page.locator("#entry-priority").selectOption(params.priority);
      await page.locator("#confirm-add").click();
      await page.locator("#queue-status[data-saved]").waitFor();
      await page.locator("#filter-input").fill(params.filter);
      await page.locator("#priority-filter").selectOption(params.priority);
    },
  },
];

export const HELDOUT_TASKS = [
  {
    id: "heldout_checkout",
    split: "heldout",
    title: "Held-Out Checkout Wizard (80ms coupon validation)",
    urlPath: "/heldout-checkout.html?delay=80",
    fastUrlPath: "/heldout-checkout.html?delay=0",
    params: { name: "Ada Lovelace", email: "ada@example.com", shipping: "express", coupon: "SAVE20" },
    instruction:
      'Complete checkout: Full name "Ada Lovelace", Work email "ada@example.com", Shipping speed "express", Coupon code "SAVE20", click "Apply coupon" and wait for coupon applied (20% off), check "I accept the order terms", click "Place order", and confirm the order receipt is shown.',
    reset: async (page, url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => localStorage.removeItem("heldout-checkout-order"));
    },
    verify: async (page, params = { name: "Ada Lovelace", email: "ada@example.com", shipping: "express" }) => {
      const state = await page.evaluate(() => ({
        receipt: document.querySelector("#receipt")?.textContent?.trim() || "",
        confirmed: document.querySelector("#receipt")?.dataset?.confirmed || "",
        order: JSON.parse(localStorage.getItem("heldout-checkout-order") || "null"),
      }));
      const pass =
        state.confirmed === "true" &&
        state.order?.name === params.name &&
        state.order?.email === params.email &&
        state.order?.shipping === params.shipping &&
        state.order?.discount === 20 &&
        state.order?.terms === true;
      return { pass, expected: params, observed: state };
    },
    actionsRun: async ({ request, tabId, sessionId, params = { name: "Ada Lovelace", email: "ada@example.com", shipping: "express", coupon: "SAVE20" } }) => {
      await request("POST", "/api/observe", { tabId, sessionId });
      await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "fill", target: { selector: "#customer-name" }, text: params.name },
          { type: "fill", target: { selector: "#customer-email" }, text: params.email },
          { type: "select", target: { selector: "#shipping" }, value: params.shipping },
          { type: "fill", target: { selector: "#coupon" }, text: params.coupon },
          { type: "click", target: { selector: "#apply-coupon" } },
          { type: "wait", target: { selector: '#coupon-status[data-applied="SAVE20"]' } },
          { type: "check", target: { selector: "#accept-terms" }, checked: true },
          { type: "click", target: { selector: "#place-order" } },
          { type: "wait", target: { selector: '#receipt[data-confirmed="true"]' } },
        ],
      });
    },
    playwrightDirectRun: async (page, params = { name: "Ada Lovelace", email: "ada@example.com", shipping: "express", coupon: "SAVE20" }) => {
      await page.locator("#customer-name").fill(params.name);
      await page.locator("#customer-email").fill(params.email);
      await page.locator("#shipping").selectOption(params.shipping);
      await page.locator("#coupon").fill(params.coupon);
      await page.locator("#apply-coupon").click();
      await page.locator('#coupon-status[data-applied="SAVE20"]').waitFor();
      await page.locator("#accept-terms").check();
      await page.locator("#place-order").click();
      await page.locator('#receipt[data-confirmed="true"]').waitFor();
    },
  },
  {
    id: "heldout_shadow_iframe",
    split: "heldout",
    title: "Held-Out Shadow DOM + Iframe Audit",
    urlPath: "/heldout-shadow-iframe.html",
    fastUrlPath: "/heldout-shadow-iframe.html",
    params: {},
    instruction:
      'Click "Approve Shadow" inside the shadow DOM AND click "Approve Frame" inside the embedded Audit Frame iframe so #audit-status reads "Audit Complete".',
    reset: async (page, url) => {
      await page.goto(url, { waitUntil: "load" });
    },
    verify: async (page) => {
      const state = await page.evaluate(() => ({
        status: document.querySelector("#audit-status")?.textContent?.trim() || "",
        shadow: document.querySelector("#audit-status")?.dataset?.shadow || "",
        frame: document.querySelector("#audit-status")?.dataset?.frame || "",
      }));
      return {
        pass: state.status === "Audit Complete" && state.shadow === "true" && state.frame === "true",
        expected: "Audit Complete",
        observed: state,
      };
    },
    actionsRun: async ({ request, tabId, sessionId }) => {
      const obs = await request("POST", "/api/observe", { tabId, sessionId });
      const refOf = (name) => {
        const line = obs.snapshot.split("\n").find((l) => l.includes(`button ${JSON.stringify(name)}`));
        return line ? { ref: line.match(/^\s*\[([^\]]+)\]/)[1] } : null;
      };
      await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "click", target: refOf("Approve Shadow") },
          { type: "click", target: refOf("Approve Frame") },
        ],
      });
    },
    playwrightDirectRun: async (page) => {
      await page.getByRole("button", { name: "Approve Shadow" }).click();
      await page.frameLocator("#child-frame").getByRole("button", { name: "Approve Frame" }).click();
      await page.locator('#audit-status[data-frame="true"]').waitFor();
    },
  },
  {
    id: "heldout_dashboard",
    split: "heldout",
    title: "Held-Out Dynamic Dashboard (cover + delayed enable + scoped Save + ARIA switch)",
    urlPath: "/heldout-dashboard.html?delay=120",
    fastUrlPath: "/heldout-dashboard.html?delay=0",
    params: {},
    instruction:
      'Click "Unlock Controls", wait for the Syncing cover to clear and "Publish Region" to enable then click "Publish Region", click "Save" inside the South fieldset (NOT North), and toggle the "Enable live alerts" switch ON.',
    reset: async (page, url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => localStorage.removeItem("heldout-dash-state"));
    },
    verify: async (page) => {
      const state = await page.evaluate(() => ({
        status: document.querySelector("#dash-status")?.textContent?.trim() || "",
        stored: JSON.parse(localStorage.getItem("heldout-dash-state") || "null"),
      }));
      const pass =
        state.stored?.published === true &&
        state.stored?.saved === "South" &&
        state.stored?.alerts === true;
      return { pass, expected: { published: true, saved: "South", alerts: true }, observed: state };
    },
    actionsRun: async ({ request, tabId, sessionId }) => {
      await request("POST", "/api/observe", { tabId, sessionId });
      await request("POST", "/api/actions", {
        tabId,
        sessionId,
        actions: [
          { type: "click", target: { selector: "#unlock-btn" } },
          { type: "click", target: { selector: "#deploy-btn" }, timeoutMs: 3000 },
          { type: "click", target: { role: "button", name: "Save", scope: { role: "group", name: "South" } } },
          { type: "check", target: { selector: "#alerts-switch" }, checked: true },
        ],
      });
    },
    playwrightDirectRun: async (page) => {
      await page.locator("#unlock-btn").click();
      await page.locator("#deploy-btn").click();
      await page.getByRole("group", { name: "South" }).getByRole("button", { name: "Save" }).click();
      await page.locator("#alerts-switch").click();
    },
  },
];

export const ALL_TASKS = [...DEV_TASKS, ...HELDOUT_TASKS];
