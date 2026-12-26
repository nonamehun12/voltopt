/**
 * VoltOpt — Exact Break-Even Flip-Point Solvers, 2D BUY/PASS Phase Grid,
 * and Deterministic Seeded Monte Carlo Forecast-Error Stress Testing.
 */

import { scalePrices, getPriceSpreadMwh } from "./tariffs.js";
import { solveOptimalDispatch, evaluateDispatchSchedule } from "./optimizer.js";
import { evaluateBessFinance } from "./finance.js";

const EPS = 1e-9;

/**
 * Deterministic 32-bit PRNG (Mulberry32) for bit-for-bit reproducible simulations.
 */
export function createMulberry32(seed = 20261227) {
  let state = (Math.floor(seed) >>> 0) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextGaussian(rng) {
  let u1 = rng();
  let u2 = rng();
  while (u1 <= 1e-12) u1 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function annuityFactor(rate, years) {
  if (Math.abs(rate) < EPS) return years;
  let sum = 0;
  for (let y = 1; y <= years; y++) {
    sum += 1 / Math.pow(1 + rate, y);
  }
  return sum;
}

/**
 * Computes exact numerical thresholds where NPV crosses EUR 0 (BUY <-> PASS):
 *   1. maxBreakevenCapexEurPerKwh (closed-form exact solution)
 *   2. minBreakevenSpreadRatio (monotonic bisection over [0, 2.5])
 *   3. maxBreakevenDiscountRatePct (equals exact project IRR)
 */
export function findFlipPoints(params) {
  const E = Number.isFinite(params.capacityKwh) && params.capacityKwh > 0 ? params.capacityKwh : 0;
  const baseDisp = solveOptimalDispatch(params);
  const baseFin = evaluateBessFinance(baseDisp, params);

  if (E <= EPS) {
    return {
      baseVerdict: baseFin.verdict,
      maxBreakevenCapexEurPerKwh: 0,
      minBreakevenSpreadRatio: null,
      minBreakevenSpreadMwh: null,
      maxBreakevenDiscountRatePct: null
    };
  }

  // 1. Exact analytical break-even CAPEX: PV(GrossSavings) = K* * E * (1 + omRate * annuity(r, T))
  const r = (params.discountRatePct ?? 8.0) / 100;
  const omRate = (params.omRatePct ?? 1.5) / 100;
  const years = Math.max(1, Math.min(25, Math.round(params.years ?? 10)));
  const capexMultiplier = E * (1 + omRate * annuityFactor(r, years));
  const maxBreakevenCapexEurPerKwh =
    capexMultiplier > EPS && baseFin.pvGrossSavingsEur > 0
      ? baseFin.pvGrossSavingsEur / capexMultiplier
      : 0;

  // 2. Exact break-even spread ratio via bisection over [0, 2.5] against unscaled base tariff
  const rawPrices = params.basePricesMwh ?? params.pricesMwh;
  const evalNpvAtSpread = (ratio) => {
    const scaled = scalePrices(rawPrices, ratio);
    const disp = solveOptimalDispatch({ ...params, pricesMwh: scaled });
    return evaluateBessFinance(disp, params).npvEur;
  };

  let minBreakevenSpreadRatio = null;
  const npvLow = evalNpvAtSpread(0);
  const npvHigh = evalNpvAtSpread(2.5);
  if (npvLow >= 0) {
    minBreakevenSpreadRatio = 0;
  } else if (npvHigh >= 0) {
    let lo = 0;
    let hi = 2.5;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (evalNpvAtSpread(mid) >= 0) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    minBreakevenSpreadRatio = (lo + hi) / 2;
  }

  const baseSpreadMwh = getPriceSpreadMwh(rawPrices);
  const minBreakevenSpreadMwh =
    minBreakevenSpreadRatio !== null ? baseSpreadMwh * minBreakevenSpreadRatio : null;

  return {
    baseVerdict: baseFin.verdict,
    maxBreakevenCapexEurPerKwh,
    minBreakevenSpreadRatio,
    minBreakevenSpreadMwh,
    maxBreakevenDiscountRatePct: baseFin.irrPct
  };
}

/**
 * Generates a 7x7 2D Break-Even Phase Matrix (Spread Ratio rows x CAPEX columns).
 * Solves Bellman DP once per Spread row (7 solves total) for fast interactive rendering.
 */
export function computeBreakEvenGrid(
  params,
  capexValues = [160, 200, 240, 280, 320, 360, 420],
  spreadRatios = [1.6, 1.4, 1.2, 1.0, 0.8, 0.6, 0.4]
) {
  const rawPrices = params.basePricesMwh ?? params.pricesMwh;
  const cells = spreadRatios.map((spreadRatio) => {
    const scaledPrices = scalePrices(rawPrices, spreadRatio);
    const spreadMwh = getPriceSpreadMwh(scaledPrices);
    const disp = solveOptimalDispatch({ ...params, pricesMwh: scaledPrices });

    return capexValues.map((capex) => {
      const fin = evaluateBessFinance(disp, { ...params, capexEurPerKwh: capex });
      return {
        capex,
        spreadRatio,
        spreadMwh,
        npvEur: fin.npvEur,
        irrPct: fin.irrPct,
        verdict: fin.verdict
      };
    });
  });

  return { capexValues, spreadRatios, cells };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

function simulateForecastErrorRuns(params, runs, errorPct, seed, dpOptions) {
  const rng = createMulberry32(seed);
  const sigma = Math.max(0, errorPct) / 100;
  const truePrices = params.pricesMwh;
  const loadKw = params.loadKw;

  const perfectDisp = solveOptimalDispatch(params, dpOptions);
  const perfectFin = evaluateBessFinance(perfectDisp, params);

  const npvSamples = [];
  let sumRealizedDaily = 0;
  let positiveCount = 0;

  for (let k = 0; k < runs; k++) {
    let realizedDisp;
    if (sigma <= EPS) {
      realizedDisp = perfectDisp;
    } else {
      const noisyPrices = truePrices.map((p) => {
        const z = nextGaussian(rng);
        const factor = Math.max(0.05, 1 + sigma * z);
        return Math.max(0, p * factor);
      });
      // Controller plans dispatch using noisy day-ahead forecast
      const planned = solveOptimalDispatch(
        { ...params, pricesMwh: noisyPrices },
        dpOptions
      );
      // Settle the planned physical actions against TRUE realized market prices
      realizedDisp = evaluateDispatchSchedule(planned.hourly, truePrices, loadKw, params);
    }

    const fin = evaluateBessFinance(realizedDisp, params);
    sumRealizedDaily += realizedDisp.dailySavingEur;
    npvSamples.push(fin.npvEur);
    if (fin.npvEur > 0) positiveCount++;
  }

  const sortedNpv = [...npvSamples].sort((a, b) => a - b);
  const meanRealizedDailySavingEur = sigma <= EPS ? perfectDisp.dailySavingEur : sumRealizedDaily / runs;
  const rawBiasPct =
    perfectDisp.dailySavingEur > EPS
      ? ((perfectDisp.dailySavingEur - meanRealizedDailySavingEur) / perfectDisp.dailySavingEur) * 100
      : 0;
  const foresightBiasPct = rawBiasPct < 1e-9 ? 0 : rawBiasPct;

  return {
    perfectDailySavingEur: perfectDisp.dailySavingEur,
    perfectNpvEur: perfectFin.npvEur,
    meanRealizedDailySavingEur,
    foresightBiasPct,
    probPositiveNpvPct: (positiveCount / runs) * 100,
    p5NpvEur: percentile(sortedNpv, 5),
    medianNpvEur: percentile(sortedNpv, 50),
    p95NpvEur: percentile(sortedNpv, 95),
    npvSamples
  };
}

/**
 * Seeded Monte Carlo Day-Ahead Price Forecast-Error Stress Test.
 * Explicitly quantifies "Perfect-Foresight Bias" and scans for the exact forecast-error
 * threshold where perfect-foresight BUY flips to realized PASS ("When the Model Misleads").
 */
export function runForecastStressTest(
  params,
  { runs = 100, errorPct = 15, seed = 20261227 } = {}
) {
  const safeRuns = Math.max(20, Math.min(400, Math.round(runs)));
  const safeError = Math.max(0, Math.min(100, Number.isFinite(errorPct) ? errorPct : 15));
  const safeSeed = Number.isFinite(seed) ? Math.floor(seed) : 20261227;
  const dpOptions = { socSteps: 40, capStepKw: 4 };

  const primary = simulateForecastErrorRuns(params, safeRuns, safeError, safeSeed, dpOptions);

  // Scan forecast-error curve to locate where median realized NPV turns negative
  let misleadingErrorThresholdPct = null;
  if (primary.perfectNpvEur > 0) {
    for (const testErr of [5, 10, 15, 20, 25, 35, 50, 65, 80, 100]) {
      const probe = simulateForecastErrorRuns(params, 24, testErr, safeSeed + 7919, dpOptions);
      if (probe.medianNpvEur <= 0) {
        misleadingErrorThresholdPct = testErr;
        break;
      }
    }
  }

  return {
    seed: safeSeed,
    runs: safeRuns,
    errorPct: safeError,
    ...primary,
    misleadingErrorThresholdPct
  };
}
