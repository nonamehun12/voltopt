/**
 * VoltOpt — 10-Year Capital Budgeting (NPV, IRR, Payback, LCOS) &
 * Battery Capacity Sweep Engine.
 */

import { solveOptimalDispatch } from "./optimizer.js";

const EPS = 1e-9;

function computeNpv(cashFlows, rate) {
  let npv = cashFlows[0];
  for (let y = 1; y < cashFlows.length; y++) {
    npv += cashFlows[y] / Math.pow(1 + rate, y);
  }
  return npv;
}

function solveIrrPct(cashFlows) {
  if (!cashFlows.length || cashFlows[0] >= 0) return null;
  const totalInflow = cashFlows.slice(1).reduce((s, v) => s + v, 0);
  if (totalInflow <= EPS) return null;

  // Check lower bound (-0.80) and upper bound (20.0 = 2000%)
  let lo = -0.8;
  let hi = 20.0;
  const fLo = computeNpv(cashFlows, lo);
  const fHi = computeNpv(cashFlows, hi);
  if (fLo < 0 || fHi > 0) return null;

  for (let iter = 0; iter < 64; iter++) {
    const mid = (lo + hi) / 2;
    const fMid = computeNpv(cashFlows, mid);
    if (Math.abs(fMid) < 1e-7) return mid * 100;
    if (fMid > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return ((lo + hi) / 2) * 100;
}

export function evaluateBessFinance(dispatchResult, params) {
  const E = Number.isFinite(params.capacityKwh) && params.capacityKwh > 0 ? params.capacityKwh : 0;
  const capexPerKwh = Number.isFinite(params.capexEurPerKwh) && params.capexEurPerKwh >= 0 ? params.capexEurPerKwh : 260;
  const omRate = (Number.isFinite(params.omRatePct) && params.omRatePct >= 0 ? params.omRatePct : 1.5) / 100;
  const discountRate = (Number.isFinite(params.discountRatePct) && params.discountRatePct >= 0 ? params.discountRatePct : 8.0) / 100;
  const years = Math.max(1, Math.min(25, Math.round(params.years ?? 10)));
  const fadeRate = Math.min(0.15, Math.max(0, (params.annualFadePct ?? 2.0) / 100));

  const capexEur = E * capexPerKwh;
  if (E <= EPS) {
    return {
      capexEur: 0,
      annualOmEur: 0,
      year1GrossSavingsEur: 0,
      year1NetCashFlowEur: 0,
      pvGrossSavingsEur: 0,
      pvOmEur: 0,
      cashFlows: [0],
      npvEur: 0,
      irrPct: null,
      simplePaybackYears: null,
      discountedPaybackYears: null,
      lcosEurPerKwh: null,
      verdict: "PASS",
      verdictReason: "Zero battery capacity selected (baseline grid-only operation)."
    };
  }

  const annualOmEur = capexEur * omRate;
  const year1GrossSavingsEur = dispatchResult.dailySavingEur * 365;
  const cashFlows = [-capexEur];
  let pvGrossSavingsEur = 0;
  let pvOmEur = 0;
  let pvDischargedKwh = 0;
  let pvDegradationEur = 0;

  let cumUndiscounted = -capexEur;
  let cumDiscounted = -capexEur;
  let simplePaybackYears = null;
  let discountedPaybackYears = null;

  for (let y = 1; y <= years; y++) {
    const fadeFactor = Math.pow(1 - fadeRate, y - 1);
    const grossY = year1GrossSavingsEur * fadeFactor;
    const netY = grossY - annualOmEur;
    const disc = Math.pow(1 + discountRate, y);

    cashFlows.push(netY);
    pvGrossSavingsEur += grossY / disc;
    pvOmEur += annualOmEur / disc;
    pvDischargedKwh += (dispatchResult.totalDischargedKwh * 365 * fadeFactor) / disc;
    pvDegradationEur += (dispatchResult.degradationCostEur * 365 * fadeFactor) / disc;

    if (simplePaybackYears === null && netY > EPS && cumUndiscounted + netY >= 0) {
      simplePaybackYears = y - 1 + (-cumUndiscounted / netY);
    }
    cumUndiscounted += netY;

    const discNetY = netY / disc;
    if (discountedPaybackYears === null && discNetY > EPS && cumDiscounted + discNetY >= 0) {
      discountedPaybackYears = y - 1 + (-cumDiscounted / discNetY);
    }
    cumDiscounted += discNetY;
  }

  const npvEur = computeNpv(cashFlows, discountRate);
  const irrPct = solveIrrPct(cashFlows);
  const lcosEurPerKwh =
    pvDischargedKwh > EPS ? (capexEur + pvOmEur + pvDegradationEur) / pvDischargedKwh : null;

  const marginBand = capexEur <= EPS ? 0 : Math.max(1500, capexEur * 0.05);
  let verdict;
  let verdictReason;
  if (npvEur > marginBand) {
    verdict = "BUY";
    verdictReason = `Positive ${years}Y NPV (+€${Math.round(npvEur).toLocaleString("en-US")}) exceeds the +5% CAPEX decision buffer with IRR ${irrPct !== null ? irrPct.toFixed(1) + "%" : "N/A"} vs. ${(discountRate * 100).toFixed(1)}% WACC.`;
  } else if (npvEur >= -marginBand) {
    verdict = "MARGINAL";
    verdictReason = `${years}Y NPV (€${Math.round(npvEur).toLocaleString("en-US")}) sits within ±5% of CAPEX break-even — sensitive to forecast error or CAPEX shifts.`;
  } else {
    verdict = "PASS";
    verdictReason = `Negative ${years}Y NPV (€${Math.round(npvEur).toLocaleString("en-US")}) — projected arbitrage and peak shaving do not recover turnkey CAPEX at ${(discountRate * 100).toFixed(1)}% WACC.`;
  }

  return {
    capexEur,
    annualOmEur,
    year1GrossSavingsEur,
    year1NetCashFlowEur: cashFlows[1],
    pvGrossSavingsEur,
    pvOmEur,
    cashFlows,
    npvEur,
    irrPct,
    simplePaybackYears,
    discountedPaybackYears,
    lcosEurPerKwh,
    verdict,
    verdictReason
  };
}

export function optimizeBatterySize(params, candidateSizes = [0, 100, 200, 300, 400, 500, 600, 800]) {
  const sizes = candidateSizes.map((capacityKwh) => {
    const p = { ...params, capacityKwh };
    const disp = solveOptimalDispatch(p);
    const fin = evaluateBessFinance(disp, p);
    return {
      capacityKwh,
      capexEur: fin.capexEur,
      dailySavingEur: disp.dailySavingEur,
      peakShavedKw: disp.peakShavedKw,
      npvEur: fin.npvEur,
      irrPct: fin.irrPct,
      verdict: fin.verdict
    };
  });

  let bestSize = sizes[0];
  for (const row of sizes) {
    if (row.npvEur > bestSize.npvEur) {
      bestSize = row;
    }
  }

  return { sizes, bestSize };
}
