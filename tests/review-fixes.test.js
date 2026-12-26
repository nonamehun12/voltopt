import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { TARIFF_PROFILES, PAPER_SCENARIO, scalePrices } from "../public/engine/tariffs.js";
import {
  solveOptimalDispatch,
  solveNaiveTouDispatch,
  computeAnalyticalUpperBound
} from "../public/engine/optimizer.js";
import { evaluateBessFinance } from "../public/engine/finance.js";
import { findFlipPoints, computeBreakEvenGrid, runForecastStressTest } from "../public/engine/sensitivity.js";
import { scheduleToCsv } from "../public/engine/export.js";

test("Review #1: findFlipPoints & computeBreakEvenGrid do not double-scale when spreadMultiplier != 1.0", () => {
  const baseProfile = TARIFF_PROFILES.hupx_summer_duck;
  const p1 = {
    ...PAPER_SCENARIO,
    spreadMultiplier: 1.0,
    basePricesMwh: baseProfile.pricesMwh,
    pricesMwh: scalePrices(baseProfile.pricesMwh, 1.0),
    loadKw: baseProfile.loadKw
  };
  const p15 = {
    ...PAPER_SCENARIO,
    spreadMultiplier: 1.5,
    basePricesMwh: baseProfile.pricesMwh,
    pricesMwh: scalePrices(baseProfile.pricesMwh, 1.5),
    loadKw: baseProfile.loadKw
  };
  const p0 = {
    ...PAPER_SCENARIO,
    spreadMultiplier: 0.0,
    basePricesMwh: baseProfile.pricesMwh,
    pricesMwh: scalePrices(baseProfile.pricesMwh, 0.0),
    loadKw: baseProfile.loadKw
  };

  const flips1 = findFlipPoints(p1);
  const flips15 = findFlipPoints(p15);
  const flips0 = findFlipPoints(p0);

  assert.ok(Math.abs(flips1.minBreakevenSpreadMwh - flips15.minBreakevenSpreadMwh) < 0.01);
  assert.ok(Math.abs(flips1.minBreakevenSpreadMwh - flips0.minBreakevenSpreadMwh) < 0.01);

  const grid1 = computeBreakEvenGrid(p1);
  const grid15 = computeBreakEvenGrid(p15);
  const grid0 = computeBreakEvenGrid(p0);

  // Row 0 (160%), Col 2 (EUR 240/kWh) must match identically regardless of active spreadMultiplier
  assert.ok(Math.abs(grid1.cells[0][2].npvEur - grid15.cells[0][2].npvEur) < 1e-6);
  assert.ok(Math.abs(grid1.cells[0][2].npvEur - grid0.cells[0][2].npvEur) < 1e-6);
});

test("Review #2: solveOptimalDispatch sweeps intermediate peak caps above loadMax when gamma is small", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const params = {
    ...PAPER_SCENARIO,
    capacityKwh: 800,
    demandChargeEurPerKwMonth: 2,
    pricesMwh: profile.pricesMwh,
    loadKw: profile.loadKw
  };
  const opt = solveOptimalDispatch(params);
  // Prior bug capped sweep at loadMax and jumped to loadMax+pMax -> €100.41/day; smoothed cap yields > €107/day
  assert.ok(
    opt.dailySavingEur > 107.0,
    `Expected smoothed peak cap > EUR 107/day for 800 kWh @ gamma=2, got ${opt.dailySavingEur.toFixed(2)}`
  );
  assert.ok(opt.peakGridKw < 480, `Expected smoothed peak < 480 kW, got ${opt.peakGridKw.toFixed(1)}`);
});

test("Review #3 & #11: Finance boundary cases (CAPEX=0, ultra-low CAPEX IRR, dynamic years label) and PASS stress regime", () => {
  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const disp = solveOptimalDispatch({ ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw });

  // Free battery (CAPEX=0) with positive NPV should be BUY, not MARGINAL
  const freeFin = evaluateBessFinance(disp, { ...PAPER_SCENARIO, capexEurPerKwh: 0 });
  assert.equal(freeFin.verdict, "BUY");

  // Ultra-low CAPEX (€10/kWh) should compute finite IRR > 300% instead of returning null
  const lowCapFin = evaluateBessFinance(disp, { ...PAPER_SCENARIO, capexEurPerKwh: 10 });
  assert.ok(lowCapFin.irrPct !== null && lowCapFin.irrPct > 300);

  // Dynamic horizon wording (5Y NPV, not hardcoded 10Y NPV)
  const fiveYrFin = evaluateBessFinance(disp, { ...PAPER_SCENARIO, years: 5 });
  assert.ok(fiveYrFin.verdictReason.includes("5Y NPV"));

  // Zero forecast error yields exactly 0% foresight bias
  const zeroErr = runForecastStressTest(
    { ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw },
    { runs: 20, errorPct: 0, seed: 20261227 }
  );
  assert.equal(zeroErr.foresightBiasPct, 0);
  assert.equal(zeroErr.medianNpvEur, zeroErr.perfectNpvEur);
});

test("Review #10: Expanded RF #1/#5 coverage across all profiles, cRate=1.0, CSV prefixes & strict sinks", () => {
  for (const key of Object.keys(TARIFF_PROFILES)) {
    const p = TARIFF_PROFILES[key];
    const params = { ...PAPER_SCENARIO, profileId: key, cRate: 1.0, pricesMwh: p.pricesMwh, loadKw: p.loadKw };
    const opt = solveOptimalDispatch(params);
    const naive = solveNaiveTouDispatch(params);
    const ub = computeAnalyticalUpperBound(params);
    assert.ok(opt.dailySavingEur >= naive.dailySavingEur - 1e-6);
    assert.ok(opt.dailySavingEur <= ub.maxTotalDailySavingEur + 1e-6);
    assert.ok(opt.hourly.every((h) => h.gridImportKw >= -1e-6));
  }

  const profile = TARIFF_PROFILES.hupx_summer_duck;
  const disp = solveOptimalDispatch({ ...PAPER_SCENARIO, pricesMwh: profile.pricesMwh, loadKw: profile.loadKw });
  for (const dangerous of ["=SUM(A1)", "+cmd", "-1+1", "@SUM", "\t=1"]) {
    const csv = scheduleToCsv(disp, dangerous);
    assert.ok(csv.includes(`'${dangerous}`), `Expected formula prefix neutralized for ${JSON.stringify(dangerous)}`);
  }

  const appJs = fs.readFileSync("public/app.js", "utf8");
  const css = fs.readFileSync("public/styles.css", "utf8");
  const cfg = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
  const hdrs = Object.fromEntries(cfg.headers[0].headers.map((h) => [h.key.toLowerCase(), h.value]));

  assert.ok(!/insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(appJs));
  assert.ok(hdrs["referrer-policy"] && hdrs["permissions-policy"]);
  // Review #5: Light-mode SVG text must use WCAG AA darkened amber (#92400e) & sky (#0369a1)
  assert.ok(appJs.includes("#92400e"), "Expected WCAG AA light-mode amber text #92400e");
  assert.ok(appJs.includes("#0369a1"), "Expected WCAG AA light-mode sky text #0369a1");
  // Review #3: Must not emit double-inequality '>= >100%'
  assert.ok(!appJs.includes("err >= ${errFlipTxt}"));
  // Review #9: Stacked table styling covers tbody th row headers
  assert.ok(css.includes(".data-table tbody th"));
});

test("UX Audit: Top seed badge updates dynamically, numeric inputs bind live input events, and downloads defer revokeObjectURL", () => {
  const html = fs.readFileSync("public/index.html", "utf8");
  const appJs = fs.readFileSync("public/app.js", "utf8");

  assert.ok(html.includes('id="headerSeedBadge"'), "Topbar seed pill must have id=headerSeedBadge");
  assert.ok(html.includes('id="btnNewSeed"'), "Stress tab should expose a 1-click New Seed button");
  assert.ok(appJs.includes('getElementById("headerSeedBadge")'), "app.js must dynamically update #headerSeedBadge");
  assert.ok(appJs.includes('addEventListener("input"'), "Numeric inputs must bind live debounced input listener");
  assert.ok(appJs.includes("setTimeout(() => URL.revokeObjectURL"), "Blob download must defer URL.revokeObjectURL for Safari");
});
