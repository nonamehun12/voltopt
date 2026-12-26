import test from "node:test";
import assert from "node:assert/strict";
import { TARIFF_PROFILES, PAPER_SCENARIO, scalePrices } from "../public/engine/tariffs.js";
import { solveOptimalDispatch, solveNaiveTouDispatch } from "../public/engine/optimizer.js";
import { evaluateBessFinance, optimizeBatterySize } from "../public/engine/finance.js";
import { findFlipPoints, computeBreakEvenGrid, runForecastStressTest } from "../public/engine/sensitivity.js";
import { scheduleToCsv, buildReproJson } from "../public/engine/export.js";

test("Default PAPER_SCENARIO (HUPX Summer Duck) recommends BUY while industrial_low_spread recommends PASS", () => {
  const buyProfile = TARIFF_PROFILES.hupx_summer_duck;
  const buyParams = { ...PAPER_SCENARIO, pricesMwh: buyProfile.pricesMwh, loadKw: buyProfile.loadKw };
  const buyDisp = solveOptimalDispatch(buyParams);
  const buyFin = evaluateBessFinance(buyDisp, buyParams);
  assert.equal(buyFin.verdict, "BUY");
  assert.ok(buyFin.npvEur > 0);
  assert.ok(buyFin.irrPct !== null && buyFin.irrPct > PAPER_SCENARIO.discountRatePct);

  const naiveDisp = solveNaiveTouDispatch(buyParams);
  const naiveFin = evaluateBessFinance(naiveDisp, buyParams);
  assert.ok(buyFin.npvEur > naiveFin.npvEur + 15000, "Bellman DP must add major NPV value over Naive ToU");

  const passProfile = TARIFF_PROFILES.industrial_low_spread;
  const passParams = {
    ...PAPER_SCENARIO,
    profileId: "industrial_low_spread",
    pricesMwh: passProfile.pricesMwh,
    loadKw: passProfile.loadKw
  };
  const passDisp = solveOptimalDispatch(passParams);
  const passFin = evaluateBessFinance(passDisp, passParams);
  assert.equal(passFin.verdict, "PASS");
  assert.ok(passFin.npvEur < 0);
});

test("Review Focus #3: Degenerate finance inputs (E=0, r=0%, negative cash flows) stay finite", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const zeroParams = { ...PAPER_SCENARIO, capacityKwh: 0, discountRatePct: 0, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  const zeroDisp = solveOptimalDispatch(zeroParams);
  const zeroFin = evaluateBessFinance(zeroDisp, zeroParams);
  assert.equal(zeroFin.npvEur, 0);
  assert.equal(zeroFin.irrPct, null);
  assert.equal(zeroFin.verdict, "PASS");
  assert.ok(Number.isFinite(zeroFin.capexEur));

  const flatDisp = solveOptimalDispatch({ ...PAPER_SCENARIO, pricesMwh: Array(24).fill(100), loadKw: Array(24).fill(150) });
  const flatFin = evaluateBessFinance(flatDisp, PAPER_SCENARIO);
  assert.equal(flatFin.verdict, "PASS");
  assert.equal(flatFin.irrPct, null);
  assert.equal(flatFin.simplePaybackYears, null);
  assert.ok(flatFin.npvEur < 0);
});

test("optimizeBatterySize identifies the NPV-maximizing battery capacity E*", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const params = { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  const sweep = optimizeBatterySize(params);
  assert.ok(sweep.sizes.length >= 6);
  assert.ok(sweep.bestSize.capacityKwh > 0);
  for (const row of sweep.sizes) {
    assert.ok(sweep.bestSize.npvEur >= row.npvEur - 1e-6);
  }
});

test("findFlipPoints pinpoints exact CAPEX, Spread & Discount Rate where NPV crosses zero", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const params = { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  const baseDisp = solveOptimalDispatch(params);
  const baseFin = evaluateBessFinance(baseDisp, params);
  const flips = findFlipPoints(params);

  assert.ok(flips.maxBreakevenCapexEurPerKwh > PAPER_SCENARIO.capexEurPerKwh);
  const atCapexFlip = evaluateBessFinance(baseDisp, { ...params, capexEurPerKwh: flips.maxBreakevenCapexEurPerKwh });
  assert.ok(Math.abs(atCapexFlip.npvEur) < 250, `Expected ~0 NPV at flip CAPEX, got ${atCapexFlip.npvEur}`);

  assert.ok(flips.minBreakevenSpreadRatio > 0 && flips.minBreakevenSpreadRatio < 1.0);
  const atSpreadPrices = scalePrices(profile.pricesMwh, flips.minBreakevenSpreadRatio);
  const atSpreadDisp = solveOptimalDispatch({ ...params, pricesMwh: atSpreadPrices });
  const atSpreadFin = evaluateBessFinance(atSpreadDisp, params);
  assert.ok(Math.abs(atSpreadFin.npvEur) < 1500, `Expected near-0 NPV at flip spread, got ${atSpreadFin.npvEur}`);

  assert.ok(Math.abs(flips.maxBreakevenDiscountRatePct - baseFin.irrPct) < 0.15);
});

test("computeBreakEvenGrid builds a 7x7 2D BUY/PASS matrix covering both regimes", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const params = { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  const grid = computeBreakEvenGrid(params);
  assert.equal(grid.capexValues.length, 7);
  assert.equal(grid.spreadRatios.length, 7);
  const flatCells = grid.cells.flat();
  assert.ok(flatCells.some((c) => c.verdict === "BUY"));
  assert.ok(flatCells.some((c) => c.verdict === "PASS"));
});

test("Review Focus #4: Forecast-error Monte Carlo is deterministic by seed and never exceeds perfect foresight", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const params = { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw };
  const a = runForecastStressTest(params, { runs: 60, errorPct: 15, seed: 20261227 });
  const b = runForecastStressTest(params, { runs: 60, errorPct: 15, seed: 20261227 });
  const c = runForecastStressTest(params, { runs: 60, errorPct: 15, seed: 999999 });
  assert.deepEqual(a, b);
  assert.notEqual(a.medianNpvEur, c.medianNpvEur);
  assert.ok(a.meanRealizedDailySavingEur <= a.perfectDailySavingEur + 1e-6);
  assert.ok(a.foresightBiasPct >= 0);
  assert.ok(a.p5NpvEur <= a.medianNpvEur && a.medianNpvEur <= a.p95NpvEur);
});

test("Review Focus #5: scheduleToCsv neutralizes spreadsheet formula injection and buildReproJson is valid JSON", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const disp = solveOptimalDispatch({ ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw });
  const csv = scheduleToCsv(disp, '=HYPERLINK("http://evil")');
  assert.ok(csv.includes("'=HYPERLINK"), "Formula prefix must be neutralized");
  const json = buildReproJson({ scenario: PAPER_SCENARIO, dailySavingEur: disp.dailySavingEur });
  const parsed = JSON.parse(json);
  assert.equal(parsed.scenario.seed, 20261227);
});
