// The three scored tasks. Both arms get exactly this wording. Verification
// reads page state directly (never through the relay).
import { expectedCode } from "./fixtures.mjs";

const session = (page) => (keys) => page.evaluate((k) => k.map((n) => sessionStorage.getItem(n)), keys);

export const TASKS = [
  {
    id: "wizard40",
    path: (run) => `/wizard?run=${run}`,
    goal: "Complete the account setup that is open in the browser tab. Move through it with the Next button. Some pages ask you to do something before you continue; do exactly what they ask and nothing else. When you reach the end, report the completion code shown on the final page.",
    verify: async ({ page, answer, run }) => {
      const shown = await page.evaluate(() => document.getElementById("code")?.textContent ?? null);
      const want = expectedCode(String(run));
      return { ok: shown === want && String(answer).toUpperCase().includes(want), want, shown };
    },
  },
  {
    id: "v2_page_wizard",
    path: () => "/ho-wizard.html?step=1",
    goal: "In the setup wizard that is open, enter the team name “Harbour”, choose the Pro plan, set 12 seats, and continue to the end. Report the heading shown when you are done.",
    verify: async ({ page, answer }) => {
      const s = await page.evaluate(() => ["team", "plan", "seats"].map((k) => sessionStorage.getItem(`wiz-${k}`)).join("/") + "/" + (document.getElementById("out")?.dataset.done));
      return { ok: s === "Harbour/pro/12/1" && /all set/i.test(String(answer)), want: "Harbour/pro/12/1 + All set", shown: s };
    },
  },
  {
    id: "v2_direct_ticket",
    path: () => "/ho-ticket.html?ink=40,60,90",
    goal: "In the support ticket page that is open, set the subject to “Export stalls at 90%”, add the tag “exports” (press Enter in the tag box to add it), then raise the ticket and confirm it. Report the status shown when you are done.",
    verify: async ({ page, answer }) => {
      const [raw] = await session(page)(["ho-ticket"]);
      const s = JSON.parse(raw || "null");
      return { ok: !!s && s.subject.includes("Export stalls at 90%") && s.tags.join() === "exports" && /raised/i.test(String(answer)), want: "subject + tag exports + Raised", shown: raw };
    },
  },
];

export const PRACTICE = {
  id: "practice",
  path: () => "/practice.html",
  goal: "Book a room with the form that is open: organiser Kim, note “projector”. Do what each step asks. Report the booking reference shown at the end.",
  verify: async ({ page, answer }) => {
    const shown = await page.evaluate(() => document.getElementById("out").textContent);
    return { ok: shown.startsWith("Booked") && String(answer).includes(shown.split("ref ")[1]), shown };
  },
};
