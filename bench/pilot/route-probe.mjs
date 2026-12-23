// Times ~10 short calls per route: ~3k-token prompt, one-line JSON answer.
import { claudeSession } from "./models.mjs";

const system = "You drive a web page. Reply with one line of JSON only, no prose, no code fence: {\"action\":\"click\",\"ref\":\"<ref>\"}.";
const page = (n) => Array.from({ length: 90 }, (_, i) =>
  `[e${n}_${i}] ${i % 3 ? "link" : "button"} "Record ${n}-${i} archive entry for region ${(i * 7) % 13}" — row ${i}, updated ${1 + (i % 28)} May`).join("\n");
export const probePrompt = (n) => `Goal: press the button for record ${n}-${(n * 9) % 90}.\nPage:\n${page(n)}`;

const median = (a) => { const s = [...a].sort((x, y) => x - y); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };

export async function probe(name, session, n = 10) {
  const rows = [];
  try {
    for (let i = 1; i <= n; i++) {
      const r = await session.ask(probePrompt(i));
      const ok = r.text.includes(`e${i}_${(i * 9) % 90}"`);
      rows.push({ ...r, ok });
      console.log(`${name} #${i} ${r.ms.toFixed(0)}ms api=${r.apiMs ?? "-"} in=${r.inTok} cached=${r.cachedTok} out=${r.outTok} think=${r.thought ?? r.reasonTok} ok=${ok} ${r.text.slice(0, 90).replace(/\n/g, " ")}`);
    }
    console.log(`${name} MEDIAN ${median(rows.map((r) => r.ms)).toFixed(0)}ms correct ${rows.filter((r) => r.ok).length}/${rows.length}`);
  } catch (e) {
    console.log(`${name} FAILED: ${e.message.slice(0, 600)}`);
  } finally { await session.close?.(); }
  return rows;
}

if (process.argv[2] === "claude") await probe("haiku-5-5", claudeSession({ model: "claude-haiku-5-5", system }), Number(process.argv[3] || 10));

if (process.argv[2] === "opencode") {
  const [model, n, variant] = process.argv.slice(3);
  const { opencodeSession } = await import("./models.mjs");
  await probe(`${model}${variant ? "#" + variant : ""}`, await opencodeSession({ model, variant, system }), Number(n || 10));
}
