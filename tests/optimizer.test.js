import test from "node:test";
import assert from "node:assert/strict";
import { TARIFF_PROFILES, PAPER_SCENARIO, scalePrices } from "../public/engine/tariffs.js";
import {
  solveBaselineNoBattery,
  solveNaiveTouDispatch,
  solveOptimalDispatch,
  computeAnalyticalUpperBound
} from "../public/engine/optimizer.js";

test("TARIFF_PROFILES provides 3 valid 24-hour European tariff & load curves", () => {
  for (const key of ["hupx_summer_duck", "epex_winter_peak", "industrial_low_spread"]) {
    const p = TARIFF_PROFILES[key];
    assert.ok(p, `Missing profile ${key}`);
    assert.equal(p.pricesMwh.length, 24);
    assert.equal(p.loadKw.length, 24);
    assert.ok(p.loadKw.every((v) => Number.isFinite(v) && v > 0));
    assert.ok(p.pricesMwh.every((v) => Number.isFinite(v) && v >= 0));
  }
  const scaled = scalePrices(TARIFF_PROFILES.hupx_summer_duck.pricesMwh, 0);
  const mean = TARIFF_PROFILES.hupx_summer_duck.pricesMwh.reduce((a, b) => a + b, 0) / 24;
  assert.ok(scaled.every((v) => Math.abs(v - mean) < 1e-6));
});

test("Review Focus #1: Bellman DP & Naive ToU enforce cyclic SoC, bounds, and non-export", () => {
  const profile = TARIFF_PROFILES[PAPER_SCENARIO.profileId];
  const params = { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  for (const res of [solveOptimalDispatch(params), solveNaiveTouDispatch(params)]) {
    const socMin = 0.1 * params.capacityKwh;
    const socMax = 0.9 * params.capacityKwh;
    assert.equal(res.hourly.length, 24);
    assert.ok(Math.abs(res.hourly[0].socStartKwh - socMin) < 1e-6);
    assert.ok(Math.abs(res.hourly[23].socEndKwh - socMin) < 1e-6);
    for (const h of res.hourly) {
      assert.ok(h.socEndKwh >= socMin - 1e-6 && h.socEndKwh <= socMax + 1e-6);
      assert.ok(h.gridImportKw >= -1e-6, `Negative grid import at h=${h.hour}: ${h.gridImportKw}`);
      assert.ok(h.chargeKw === 0 || h.dischargeKw === 0);
    }
  }
});

test("Bellman DP strictly beats Naive ToU and stays within closed-form analytical upper bound", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const params = { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  const naive = solveNaiveTouDispatch(params);
  const opt = solveOptimalDispatch(params);
  const bound = computeAnalyticalUpperBound(params);
  assert.ok(opt.dailySavingEur > naive.dailySavingEur, `DP (${opt.dailySavingEur}) must beat naive (${naive.dailySavingEur})`);
  assert.ok(opt.dailySavingEur <= bound.maxTotalDailySavingEur + 1e-6, `DP (${opt.dailySavingEur}) must be <= bound (${bound.maxTotalDailySavingEur})`);
  assert.ok(opt.peakShavedKw > 0, "DP should shave evening peak demand");
});

test("Review Focus #2: Flat tariff + flat load produces zero battery churn", () => {
  const flatPrices = Array(24).fill(100);
  const flatLoad = Array(24).fill(150);
  const opt = solveOptimalDispatch({ ...PAPER_SCENARIO, pricesMwh: flatPrices, loadKw: flatLoad });
  assert.equal(opt.totalDischargedKwh, 0);
  assert.ok(Math.abs(opt.dailySavingEur) < 1e-6);
});

test("Review Focus #3: Zero capacity (E=0) degrades cleanly to No-Battery baseline", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const base = solveBaselineNoBattery(profile.pricesMwh, profile.loadKw, PAPER_SCENARIO.demandChargeEurPerKwMonth);
  const zero = solveOptimalDispatch({ ...PAPER_SCENARIO, capacityKwh: 0, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw });
  assert.ok(Math.abs(zero.totalDailyCostEur - base.totalDailyCostEur) < 1e-6);
  assert.equal(zero.dailySavingEur, 0);
  assert.equal(zero.totalDischargedKwh, 0);
});
