// p50/p95 with bootstrap 95% intervals. Deterministic seed so a rerun of the
// same samples prints the same interval.
import { quantile, round } from "../lib/stats.mjs";
export { quantile, round };
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const resample = (a, r) => Array.from({ length: a.length }, () => a[Math.floor(r() * a.length)]);
export function summary(values) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return { n: 0 };
  const r = rng(56), meds = [];
  for (let i = 0; i < 1000; i++) meds.push(quantile(resample(v, r), 0.5));
  return { n: v.length, p50: round(quantile(v, 0.5)), p95: round(quantile(v, 0.95)), ci: [round(quantile(meds, 0.025)), round(quantile(meds, 0.975))] };
}
// Median ratio base/candidate (>1 means candidate is faster).
export function speedup(base, cand) {
  const b = base.filter(Number.isFinite), c = cand.filter(Number.isFinite);
  if (!b.length || !c.length) return null;
  const r = rng(56), rs = [];
  for (let i = 0; i < 1000; i++) rs.push(quantile(resample(b, r), 0.5) / quantile(resample(c, r), 0.5));
  return { x: round(quantile(b, 0.5) / quantile(c, 0.5)), ci: [round(quantile(rs, 0.025)), round(quantile(rs, 0.975))] };
}
