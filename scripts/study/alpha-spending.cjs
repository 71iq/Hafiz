#!/usr/bin/env node
/**
 * Engagement spec v4, 9.4: the pre-registered harm-stop boundaries. One-sided Lan-DeMets
 * O'Brien-Fleming-type alpha spending over equally spaced looks, computed by recursive numerical
 * integration of the sum of independent standard normal increments (Armitage, McPherson and Rowe).
 * The spending function is alpha(t) = 2 - 2 * Phi(z(1 - alpha / 2) / sqrt(t)).
 *
 * Usage: node scripts/study/alpha-spending.cjs [looks=12] [alpha=0.05]
 * Prints one line per look: the look, the information fraction, the cumulative alpha spent and
 * the z boundary. docs/study/pre-registration.md carries the 12-look, 0.05 table.
 */

/** Standard normal density. */
function phi(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Standard normal CDF through erfc: the Taylor series of erf below 2.5, a continued fraction above. */
function Phi(x) {
  const z = Math.abs(x) / Math.SQRT2;
  let erfc;
  if (z < 2.5) {
    let sum = z;
    let term = z;
    for (let n = 1; n < 200; n += 1) {
      term *= (-z * z) / n;
      const add = term / (2 * n + 1);
      sum += add;
      if (Math.abs(add) < 1e-17) break;
    }
    erfc = 1 - (2 / Math.sqrt(Math.PI)) * sum;
  } else {
    // Lentz's continued fraction for erfc.
    let f = z;
    let C = z;
    let D = 0;
    for (let n = 1; n < 300; n += 1) {
      const a = n / 2;
      D = z + a * D;
      D = D === 0 ? 1e-300 : 1 / D;
      C = z + a / C;
      if (C === 0) C = 1e-300;
      const delta = C * D;
      f *= delta;
      if (Math.abs(delta - 1) < 1e-16) break;
    }
    erfc = Math.exp(-z * z) / (f * Math.sqrt(Math.PI));
  }
  return x >= 0 ? 1 - erfc / 2 : erfc / 2;
}

function inversePhi(p) {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (Phi(mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function spent(t, alpha) {
  return 2 - 2 * Phi(inversePhi(1 - alpha / 2) / Math.sqrt(t));
}

/**
 * Upper z boundaries for `looks` equally spaced looks at overall one-sided `alpha`.
 * `step` is the grid spacing on the sum scale.
 */
function boundaries(looks = 12, alpha = 0.05, step = 0.01) {
  const out = [];
  let grid = null; // { start, values } density of S_{k-1} on the continuation region
  let previousSpent = 0;
  // Standard normal density phi(x) < 1e-18 beyond |x| = 9, well below Float64 epsilon.
  const maxKernelSteps = Math.ceil(9 / step);
  for (let k = 1; k <= looks; k += 1) {
    const t = k / looks;
    const target = spent(t, alpha) - previousSpent;
    let cross;
    if (k === 1) {
      cross = (c) => 1 - Phi(c);
    } else {
      const { start, values } = grid;
      const len = values.length;
      cross = (c) => {
        let sum = 0;
        for (let i = 0; i < len; i += 1) {
          const weight = i === 0 || i === len - 1 ? 0.5 : 1;
          sum += weight * values[i] * (1 - Phi(c - (start + i * step)));
        }
        return sum * step;
      };
    }
    let lo = -10 * Math.sqrt(k);
    let hi = 12 * Math.sqrt(k);
    for (let i = 0; i < 100; i += 1) {
      const mid = (lo + hi) / 2;
      if (cross(mid) > target) lo = mid;
      else hi = mid;
    }
    const c = (lo + hi) / 2;
    out.push({ look: k, fraction: t, spent: spent(t, alpha), z: c / Math.sqrt(k) });
    previousSpent = spent(t, alpha);
    // Skip building the continuation density after the final look.
    if (k === looks) break;
    // Density of S_k restricted to S_k < c.
    const start = -8 * Math.sqrt(k + 1) - 1;
    const count = Math.floor((c - start) / step) + 1;
    const values = new Float64Array(count);
    if (k === 1) {
      for (let j = 0; j < count; j += 1) values[j] = phi(start + j * step);
    } else {
      const prev = grid;
      const prevLen = prev.values.length;
      const prevValues = prev.values;
      // Pre-weight the trapezoid endpoints and tabulate phi(offset + d * step) once per look
      // instead of calling Math.exp O(count * prevLen) times.
      const weighted = new Float64Array(prevLen);
      for (let i = 0; i < prevLen; i += 1) {
        weighted[i] = (i === 0 || i === prevLen - 1 ? 0.5 : 1) * prevValues[i];
      }
      const offset = start - prev.start;
      const shift = Math.round(offset / step);
      const minD = -shift - maxKernelSteps;
      const maxD = -shift + maxKernelSteps;
      const kernel = new Float64Array(maxD - minD + 1);
      for (let d = minD; d <= maxD; d += 1) {
        kernel[d - minD] = phi(offset + d * step);
      }
      for (let j = 0; j < count; j += 1) {
        let sum = 0;
        const iStart = Math.max(0, j - maxD);
        const iEnd = Math.min(prevLen - 1, j - minD);
        const base = j - minD;
        for (let i = iStart; i <= iEnd; i += 1) {
          sum += weighted[i] * kernel[base - i];
        }
        values[j] = sum * step;
      }
    }
    grid = { start, values };
  }
  return out;
}

module.exports = { boundaries, spent, Phi, inversePhi };

if (require.main === module) {
  const looks = Number(process.argv[2] ?? 12);
  const alpha = Number(process.argv[3] ?? 0.05);
  for (const row of boundaries(looks, alpha)) {
    console.log(`${row.look}\t${row.fraction.toFixed(3)}\t${row.spent.toFixed(6)}\t${row.z.toFixed(3)}`);
  }
}
