// Statistical helpers for benchmark reporting: quantiles, mean, 95% CI (Student-t & bootstrap), throughput.

const T_CRITICAL_95 = {
  1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
  6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
  11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
  16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
  25: 2.060, 30: 2.042, 40: 2.021, 60: 2.000, 120: 1.980,
};

function tCrit95(df) {
  if (df <= 0) return 0;
  if (T_CRITICAL_95[df]) return T_CRITICAL_95[df];
  const keys = Object.keys(T_CRITICAL_95).map(Number).sort((a, b) => a - b);
  for (const k of keys) if (df <= k) return T_CRITICAL_95[k];
  return 1.96;
}

export function quantile(values, q) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  if (nums.length === 1) return nums[0];
  const pos = (nums.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return nums[lo];
  return nums[lo] + (nums[hi] - nums[lo]) * (pos - lo);
}

export function round(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function summarize(values, digits = 2) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  const n = nums.length;
  if (!n) {
    return { n: 0, p50: null, p95: null, mean: null, min: null, max: null, ci95: [null, null] };
  }
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const std = Math.sqrt(variance);
  const half = n > 1 ? tCrit95(n - 1) * (std / Math.sqrt(n)) : 0;
  return {
    n,
    p50: round(quantile(nums, 0.5), digits),
    p95: round(quantile(nums, 0.95), digits),
    mean: round(mean, digits),
    std: round(std, digits),
    min: round(nums[0], digits),
    max: round(nums[n - 1], digits),
    ci95: [round(Math.max(0, mean - half), digits), round(mean + half, digits)],
  };
}

export function speedupWithCi(baselineSamples, candidateSamples, digits = 2) {
  const base = baselineSamples.filter((v) => Number.isFinite(v) && v > 0);
  const cand = candidateSamples.filter((v) => Number.isFinite(v) && v > 0);
  if (!base.length || !cand.length) return { ratio: null, ci95: [null, null] };
  const baseMed = quantile(base, 0.5);
  const candMed = quantile(cand, 0.5);
  const ratio = baseMed / candMed;
  // Deterministic LCG bootstrap (1000 resamples) for median ratio 95% CI
  let seed = 424242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const ratios = [];
  for (let i = 0; i < 1000; i++) {
    const sb = Array.from({ length: base.length }, () => base[Math.floor(rand() * base.length)]);
    const sc = Array.from({ length: cand.length }, () => cand[Math.floor(rand() * cand.length)]);
    ratios.push(quantile(sb, 0.5) / quantile(sc, 0.5));
  }
  return {
    ratio: round(ratio, digits),
    ci95: [round(quantile(ratios, 0.025), digits), round(quantile(ratios, 0.975), digits)],
  };
}

export function throughputTasksPerSec(successfulCount, totalWallMs) {
  if (!successfulCount || !Number.isFinite(totalWallMs) || totalWallMs <= 0) return 0;
  return round(successfulCount / (totalWallMs / 1000), 3);
}
