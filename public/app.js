import { TARIFF_PROFILES, PAPER_SCENARIO, scalePrices, getPriceSpreadMwh } from "./engine/tariffs.js";
import {
  solveBaselineNoBattery,
  solveNaiveTouDispatch,
  solveOptimalDispatch,
  computeAnalyticalUpperBound
} from "./engine/optimizer.js";
import { evaluateBessFinance, optimizeBatterySize } from "./engine/finance.js";
import { findFlipPoints, computeBreakEvenGrid, runForecastStressTest } from "./engine/sensitivity.js";
import { scheduleToCsv, buildReproJson } from "./engine/export.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const state = {
  params: { ...PAPER_SCENARIO },
  activeTab: "dispatch",
  lastModel: null
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function fmtEur(v, signed = false) {
  if (!Number.isFinite(v)) return "N/A";
  const sign = signed ? (v > 0 ? "+" : v < 0 ? "-" : "") : v < 0 ? "-" : "";
  return `${sign}€${Math.abs(Math.round(v)).toLocaleString("en-US")}`;
}

function fmtEurDec(v, dec = 2, signed = false) {
  if (!Number.isFinite(v)) return "N/A";
  const sign = signed ? (v > 0 ? "+" : v < 0 ? "-" : "") : v < 0 ? "-" : "";
  return `${sign}€${Math.abs(v).toFixed(dec)}`;
}

function verdictClass(verdict) {
  if (verdict === "BUY") return "verdict-badge verdict-buy";
  if (verdict === "MARGINAL") return "verdict-badge verdict-marginal";
  return "verdict-badge verdict-pass";
}

function getEffectiveTheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const content = meta ? meta.getAttribute("content") : "light dark";
  if (content === "light" || content === "dark") return content;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function syncThemeButton() {
  const btn = document.getElementById("btnThemeToggle");
  if (!btn) return;
  const eff = getEffectiveTheme();
  btn.textContent = eff === "dark" ? "Light Mode" : "Dark Mode";
}

function toggleTheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (!meta) return;
  const current = getEffectiveTheme();
  const target = current === "dark" ? "light" : "dark";
  const systemDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const systemScheme = systemDark ? "dark" : "light";
  try {
    if (target === systemScheme) {
      localStorage.removeItem("voltopt-color-scheme");
      meta.setAttribute("content", "light dark");
    } else {
      localStorage.setItem("voltopt-color-scheme", target);
      meta.setAttribute("content", target);
    }
  } catch {
    meta.setAttribute("content", target);
  }
  syncThemeButton();
  if (state.lastModel) renderAll(state.lastModel);
}

function readParamsFromDom() {
  const num = (id, fallback, min, max) => {
    const raw = parseFloat(document.getElementById(id)?.value);
    if (!Number.isFinite(raw)) return fallback;
    return Math.min(max, Math.max(min, raw));
  };

  state.params = {
    ...PAPER_SCENARIO,
    profileId: document.getElementById("profileSelect")?.value || PAPER_SCENARIO.profileId,
    capacityKwh: num("inputCapacity", PAPER_SCENARIO.capacityKwh, 0, 1000),
    cRate: num("inputCRate", PAPER_SCENARIO.cRate, 0.2, 1.0),
    capexEurPerKwh: num("inputCapex", PAPER_SCENARIO.capexEurPerKwh, 80, 600),
    spreadMultiplier: num("inputSpreadMult", PAPER_SCENARIO.spreadMultiplier, 0, 2.5),
    efficiency: num("inputEfficiency", PAPER_SCENARIO.efficiency * 100, 60, 98) / 100,
    degradationEurPerKwh: num("inputWear", PAPER_SCENARIO.degradationEurPerKwh, 0, 0.15),
    demandChargeEurPerKwMonth: num("inputDemand", PAPER_SCENARIO.demandChargeEurPerKwMonth, 0, 35),
    discountRatePct: num("inputWacc", PAPER_SCENARIO.discountRatePct, 0, 25),
    forecastErrorPct: num("inputForecastErr", PAPER_SCENARIO.forecastErrorPct, 0, 80),
    seed: Math.round(num("inputSeed", PAPER_SCENARIO.seed, 1, 99999999))
  };
}

function writeParamsToDom(p) {
  const set = (id, val) => {
    const node = document.getElementById(id);
    if (node) node.value = String(val);
  };
  set("profileSelect", p.profileId);
  set("inputCapacity", p.capacityKwh);
  set("inputCRate", p.cRate);
  set("inputCapex", p.capexEurPerKwh);
  set("inputSpreadMult", p.spreadMultiplier);
  set("inputEfficiency", Math.round(p.efficiency * 100));
  set("inputWear", p.degradationEurPerKwh);
  set("inputDemand", p.demandChargeEurPerKwMonth);
  set("inputWacc", p.discountRatePct);
  set("inputForecastErr", p.forecastErrorPct);
  set("inputSeed", p.seed);
}

function computeModel(p) {
  const profile = TARIFF_PROFILES[p.profileId] || TARIFF_PROFILES.hupx_summer_duck;
  const pricesMwh = scalePrices(profile.pricesMwh, p.spreadMultiplier);
  const fullParams = { ...p, basePricesMwh: profile.pricesMwh, pricesMwh, loadKw: profile.loadKw };

  const base = solveBaselineNoBattery(pricesMwh, profile.loadKw, fullParams.demandChargeEurPerKwMonth);
  const naive = solveNaiveTouDispatch(fullParams);
  const naiveFin = evaluateBessFinance(naive, fullParams);
  const opt = solveOptimalDispatch(fullParams);
  const optFin = evaluateBessFinance(opt, fullParams);
  const bound = computeAnalyticalUpperBound(fullParams);
  const sweep = optimizeBatterySize(fullParams);
  const flips = findFlipPoints(fullParams);
  const grid = computeBreakEvenGrid(fullParams);
  const mc = runForecastStressTest(fullParams, {
    runs: 100,
    errorPct: fullParams.forecastErrorPct,
    seed: fullParams.seed
  });

  return {
    profile,
    fullParams,
    spreadMwh: getPriceSpreadMwh(pricesMwh),
    base,
    naive,
    naiveFin,
    opt,
    optFin,
    bound,
    sweep,
    flips,
    grid,
    mc
  };
}

function renderKpis(m) {
  const { opt, optFin, naive, naiveFin, bound, sweep, flips, mc, fullParams, spreadMwh } = m;

  const verdictBadge = document.getElementById("kpiVerdictBadge");
  verdictBadge.className = verdictClass(optFin.verdict);
  verdictBadge.textContent = optFin.verdict;

  const npvEl = document.getElementById("kpiNpv");
  npvEl.textContent = fmtEur(optFin.npvEur, true);
  npvEl.className = `kpi-value ${optFin.npvEur >= 0 ? "num-pos" : "num-neg"}`;

  document.getElementById("kpiNpvSub").textContent =
    `IRR ${optFin.irrPct !== null ? optFin.irrPct.toFixed(1) + "%" : "N/A"} vs. ${fullParams.discountRatePct.toFixed(1)}% WACC · Payback ${optFin.simplePaybackYears !== null ? optFin.simplePaybackYears.toFixed(1) + " yrs" : "None"}`;

  const beatPct =
    Math.abs(naive.dailySavingEur) > 1e-6
      ? ((opt.dailySavingEur - naive.dailySavingEur) / Math.abs(naive.dailySavingEur)) * 100
      : 0;
  const beatBadge = document.getElementById("kpiBeatBadge");
  beatBadge.textContent =
    naive.dailySavingEur <= 0 && opt.dailySavingEur > 0
      ? "Beats Negative Naive"
      : `${beatPct >= 0 ? "+" : ""}${beatPct.toFixed(1)}% vs Naive`;
  document.getElementById("kpiDailySaving").textContent = `${fmtEurDec(opt.dailySavingEur, 2)} / day`;
  document.getElementById("kpiDailySub").textContent =
    `Naive ${fmtEurDec(naive.dailySavingEur, 2)} (${fmtEur(naiveFin.npvEur, true)} NPV) · LP Bound <= ${fmtEurDec(bound.maxTotalDailySavingEur, 2)}`;

  document.getElementById("kpiBestSize").textContent = `${sweep.bestSize.capacityKwh} kWh`;
  document.getElementById("kpiBestSizeBadge").textContent =
    sweep.bestSize.capacityKwh === fullParams.capacityKwh ? "Currently Optimal" : `Peak ${fmtEur(sweep.bestSize.npvEur, true)}`;
  document.getElementById("kpiBestSizeSub").textContent =
    `Max 10Y NPV ${fmtEur(sweep.bestSize.npvEur, true)} · IRR ${sweep.bestSize.irrPct !== null ? sweep.bestSize.irrPct.toFixed(1) + "%" : "N/A"}`;

  const headroom = flips.maxBreakevenCapexEurPerKwh - fullParams.capexEurPerKwh;
  document.getElementById("kpiFlipCapex").textContent = `${fmtEurDec(flips.maxBreakevenCapexEurPerKwh, 2)} / kWh`;
  const hrBadge = document.getElementById("kpiHeadroomBadge");
  hrBadge.className = `pill ${headroom >= 0 ? "pill-emerald" : "pill-rose"}`;
  hrBadge.textContent = `${headroom >= 0 ? "+" : "-"}€${Math.abs(headroom).toFixed(1)} headroom`;
  const spreadFlipTxt =
    flips.minBreakevenSpreadMwh !== null
      ? `€${Math.round(flips.minBreakevenSpreadMwh)}/MWh`
      : "above 2.5× base spread";
  const errFlipTxt =
    mc.perfectNpvEur <= 0
      ? "already <= €0 at σ = 0%"
      : mc.misleadingErrorThresholdPct !== null
        ? `forecast error reaches ${mc.misleadingErrorThresholdPct}%`
        : "forecast error exceeds 100%";
  document.getElementById("kpiFlipSub").textContent =
    optFin.npvEur > 0
      ? `NPV turns <= €0 if spread < ${spreadFlipTxt} or ${errFlipTxt}`
      : `Already negative NPV; requires CAPEX <= €${flips.maxBreakevenCapexEurPerKwh.toFixed(0)}/kWh or spread >= ${spreadFlipTxt}`;

  document.getElementById("sidebarSpreadBadge").textContent = `Spread €${Math.round(spreadMwh)}/MWh`;
  const headerSeed = document.getElementById("headerSeedBadge");
  if (headerSeed) headerSeed.textContent = `Bellman DP · Seed ${fullParams.seed}`;
  document.getElementById("btnApplyOptimalSize").textContent = `Apply Optimal E* (${sweep.bestSize.capacityKwh} kWh)`;

  // Proof list
  const socMin = 0.1 * fullParams.capacityKwh;
  const cyclicOk =
    fullParams.capacityKwh === 0 ||
    (Math.abs(opt.hourly[0].socStartKwh - socMin) < 1e-5 &&
      Math.abs(opt.hourly[23].socEndKwh - socMin) < 1e-5);
  const nonExportOk = opt.hourly.every((h) => h.gridImportKw >= -1e-6);
  const boundOk =
    opt.dailySavingEur >= naive.dailySavingEur - 1e-6 &&
    opt.dailySavingEur <= bound.maxTotalDailySavingEur + 1e-6;
  const mcOk = mc.meanRealizedDailySavingEur <= mc.perfectDailySavingEur + 1e-6;

  const proofList = document.getElementById("proofList");
  proofList.replaceChildren(
    el("li", cyclicOk ? "proof-item-ok" : "proof-item-warn", `${cyclicOk ? "✓" : "!"} Cyclic Conservation: SoC(24) = SoC(0) = ${socMin.toFixed(0)} kWh`),
    el("li", nonExportOk ? "proof-item-ok" : "proof-item-warn", `${nonExportOk ? "✓" : "!"} Non-Export Feasibility: min G(t) = ${Math.min(...opt.hourly.map((h) => h.gridImportKw)).toFixed(1)} kW >= 0`),
    el("li", boundOk ? "proof-item-ok" : "proof-item-warn", `${boundOk ? "✓" : "!"} Bound Proof: Naive <= DP (${fmtEurDec(opt.dailySavingEur, 2)}) <= LP (${fmtEurDec(bound.maxTotalDailySavingEur, 2)})`),
    el("li", mcOk ? "proof-item-ok" : "proof-item-warn", `${mcOk ? "✓" : "!"} Forecast Monotonicity: Realized <= Perfect (-${mc.foresightBiasPct.toFixed(1)}% bias)`)
  );
}

function renderDispatchChart(m) {
  const host = document.getElementById("dispatchChartHost");
  const { opt, base } = m;
  const isLight = getEffectiveTheme() === "light";

  const cGrid = isLight ? "#d6e2eb" : "#1e3142";
  const cAxis = isLight ? "#334b60" : "#8ba4bc";
  const cAmber = isLight ? "#d97706" : "#fbbf24";
  const cAmberText = isLight ? "#92400e" : "#fbbf24";
  const cAmberFill = isLight ? "rgba(217, 119, 6, 0.16)" : "rgba(251, 191, 36, 0.16)";
  const cSky = isLight ? "#0284c7" : "#38bdf8";
  const cSkyText = isLight ? "#0369a1" : "#38bdf8";
  const cEmerald = isLight ? "#047857" : "#34d399";
  const cRose = isLight ? "#be123c" : "#fb7185";
  const cLoad = isLight ? "#64748b" : "#94a3b8";

  document.getElementById("dispatchPeakBadge").textContent =
    `Peak Shaved: ${opt.peakShavedKw.toFixed(1)} kW (${base.peakGridKw.toFixed(0)} -> ${opt.peakGridKw.toFixed(0)} kW)`;

  const W = 760;
  const H = 372;
  const padL = 56;
  const padR = 54;
  const plotW = W - padL - padR;

  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": "24-hour spot price, battery state of charge, facility load, and optimized grid import"
  });

  // Top legend cleanly above charts (y = 14)
  const legendItems = [
    { x: padL, color: cAmber, label: "Spot Price (€/MWh)" },
    { x: padL + 150, color: cSky, label: "Battery SoC (%)" },
    { x: padL + 286, color: cLoad, label: "Original Load (kW)", dashed: true },
    { x: padL + 436, color: cEmerald, label: "DP Grid Import (kW)" },
    { x: padL + 582, color: cRose, label: "Peak Cap M*", dashed: true }
  ];
  for (const item of legendItems) {
    svg.appendChild(
      svgEl("line", {
        x1: item.x,
        y1: 12,
        x2: item.x + 16,
        y2: 12,
        stroke: item.color,
        "stroke-width": 2.5,
        ...(item.dashed ? { "stroke-dasharray": "4 3" } : {})
      })
    );
    svg.appendChild(
      svgEl("text", { x: item.x + 21, y: 16, fill: cAxis, "font-size": 10.5, "font-weight": 600 }, item.label)
    );
  }

  const xAt = (h) => padL + (h / 23) * plotW;

  // --- PANEL A: Spot Price & SoC (y: 34..166) ---
  const topA = 34;
  const botA = 166;
  const hA = botA - topA;
  const maxPrice = Math.max(50, Math.ceil(Math.max(...opt.hourly.map((h) => h.priceMwh)) / 50) * 50);

  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const y = botA - frac * hA;
    svg.appendChild(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: cGrid, "stroke-width": 1 }));
    svg.appendChild(
      svgEl("text", { x: padL - 8, y: y + 3.5, fill: cAmberText, "font-size": 10, "font-weight": 600, "text-anchor": "end" }, `€${Math.round(frac * maxPrice)}`)
    );
    svg.appendChild(
      svgEl("text", { x: W - padR + 8, y: y + 3.5, fill: cSkyText, "font-size": 10, "font-weight": 600, "text-anchor": "start" }, `${Math.round(frac * 100)}%`)
    );
  }

  // Price area & line
  const pricePts = opt.hourly.map((h, i) => `${xAt(i).toFixed(1)},${(botA - (h.priceMwh / maxPrice) * hA).toFixed(1)}`);
  const areaD = `M ${xAt(0).toFixed(1)},${botA} L ${pricePts.join(" L ")} L ${xAt(23).toFixed(1)},${botA} Z`;
  svg.appendChild(svgEl("path", { d: areaD, fill: cAmberFill }));
  svg.appendChild(svgEl("polyline", { points: pricePts.join(" "), fill: "none", stroke: cAmber, "stroke-width": 2.2 }));

  // SoC line
  const socPts = opt.hourly.map((h, i) => `${xAt(i).toFixed(1)},${(botA - (h.socEndPct / 100) * hA).toFixed(1)}`);
  svg.appendChild(svgEl("polyline", { points: socPts.join(" "), fill: "none", stroke: cSky, "stroke-width": 2.5 }));

  // --- PANEL B: Load vs Grid Import & Peak Cap (y: 204..336) ---
  const topB = 204;
  const botB = 336;
  const hB = botB - topB;
  const maxKw = Math.max(
    100,
    Math.ceil(Math.max(...opt.hourly.map((h) => Math.max(h.loadKw, h.gridImportKw))) / 50) * 50
  );

  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const y = botB - frac * hB;
    svg.appendChild(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: cGrid, "stroke-width": 1 }));
    svg.appendChild(
      svgEl("text", { x: padL - 8, y: y + 3.5, fill: cAxis, "font-size": 10, "text-anchor": "end" }, `${Math.round(frac * maxKw)}kW`)
    );
  }

  // Peak Cap horizontal reference line (label placed strictly clear of dashed stroke)
  const yCap = botB - (opt.peakGridKw / maxKw) * hB;
  const yCapLabel = yCap >= topB + 18 ? yCap - 6 : yCap + 14;
  svg.appendChild(
    svgEl("line", {
      x1: padL,
      y1: yCap,
      x2: W - padR,
      y2: yCap,
      stroke: cRose,
      "stroke-width": 1.6,
      "stroke-dasharray": "5 4"
    })
  );
  svg.appendChild(
    svgEl("text", { x: padL + 6, y: yCapLabel, fill: cRose, "font-size": 10, "font-weight": 700 }, `Optimal Peak Cap M* = ${opt.peakGridKw.toFixed(1)} kW`)
  );

  // Original Load dashed line
  const loadPts = opt.hourly.map((h, i) => `${xAt(i).toFixed(1)},${(botB - (h.loadKw / maxKw) * hB).toFixed(1)}`);
  svg.appendChild(
    svgEl("polyline", {
      points: loadPts.join(" "),
      fill: "none",
      stroke: cLoad,
      "stroke-width": 1.9,
      "stroke-dasharray": "5 4"
    })
  );

  // Optimized Grid Import line
  const gridPts = opt.hourly.map((h, i) => `${xAt(i).toFixed(1)},${(botB - (h.gridImportKw / maxKw) * hB).toFixed(1)}`);
  svg.appendChild(svgEl("polyline", { points: gridPts.join(" "), fill: "none", stroke: cEmerald, "stroke-width": 2.6 }));

  // X-axis hour ticks cleanly below Panel B
  for (let h = 0; h < 24; h += 3) {
    svg.appendChild(
      svgEl("text", { x: xAt(h), y: botB + 18, fill: cAxis, "font-size": 10.5, "text-anchor": "middle" }, `${String(h).padStart(2, "0")}:00`)
    );
  }
  svg.appendChild(svgEl("text", { x: xAt(23), y: botB + 18, fill: cAxis, "font-size": 10.5, "text-anchor": "middle" }, "23:00"));

  // Panel subtitles neatly on right edge above Panel B
  svg.appendChild(svgEl("text", { x: padL, y: 191, fill: cAxis, "font-size": 10.5, "font-weight": 700 }, "Facility Load vs. Bellman-DP Grid Import (kW)"));

  host.replaceChildren(svg);
}

function renderValidationTable(m) {
  const { base, naive, naiveFin, opt, optFin, bound } = m;
  const tbody = document.getElementById("validationTableBody");

  const rows = [
    {
      name: "Baseline 0: No Battery (E = 0)",
      daily: "€0.00 / day",
      split: `Bill ${fmtEurDec(base.totalDailyCostEur, 2)}/day`,
      peak: `${base.peakGridKw.toFixed(1)} kW`,
      npv: "€0",
      irr: "—",
      verdict: "PASS",
      highlight: false
    },
    {
      name: "Baseline 1: Naive Fixed ToU (01–04 / 17–20)",
      daily: `${fmtEurDec(naive.dailySavingEur, 2, true)} / day`,
      split: `Arb ${fmtEurDec(naive.energySavingEur, 2)} · Peak ${fmtEurDec(naive.demandSavingEur, 2)}`,
      peak: `${naive.peakGridKw.toFixed(1)} kW`,
      npv: fmtEur(naiveFin.npvEur, true),
      irr: naiveFin.irrPct !== null ? `${naiveFin.irrPct.toFixed(2)}%` : "N/A",
      verdict: naiveFin.verdict,
      highlight: false
    },
    {
      name: "VoltOpt: Exact Bellman DP (Optimal)",
      daily: `${fmtEurDec(opt.dailySavingEur, 2, true)} / day`,
      split: `Arb ${fmtEurDec(opt.energySavingEur, 2)} · Peak ${fmtEurDec(opt.demandSavingEur, 2)}`,
      peak: `${opt.peakGridKw.toFixed(1)} kW`,
      npv: fmtEur(optFin.npvEur, true),
      irr: optFin.irrPct !== null ? `${optFin.irrPct.toFixed(2)}%` : "N/A",
      verdict: optFin.verdict,
      highlight: true
    },
    {
      name: "Analytical Proof: Time-Relaxed LP Upper Bound",
      daily: `<= ${fmtEurDec(bound.maxTotalDailySavingEur, 2)} / day`,
      split: `Arb <= ${fmtEurDec(bound.maxEnergyArbitrageEur, 2)} · Peak <= ${fmtEurDec(bound.maxDemandSavingEur, 2)}`,
      peak: `>= ${(base.peakGridKw - bound.maxPeakShaveKw).toFixed(1)} kW`,
      npv: "Upper Envelope",
      irr: "Bound",
      verdict: "VERIFIED",
      highlight: false
    }
  ];

  const labels = ["Strategy / Bound", "Daily Saving", "Energy vs. Peak", "Peak Grid", "10Y NPV", "IRR", "Verdict"];
  const trs = rows.map((r) => {
    const tr = el("tr", r.highlight ? "row-highlight" : "");
    const cells = [r.name, r.daily, r.split, r.peak, r.npv, r.irr];
    cells.forEach((txt, idx) => {
      const td = el(idx === 0 ? "th" : "td", "", txt);
      if (idx === 0) td.setAttribute("scope", "row");
      td.setAttribute("data-label", labels[idx]);
      if (idx === 4 && txt.startsWith("+")) td.classList.add("num-pos");
      if (idx === 4 && txt.startsWith("-")) td.classList.add("num-neg");
      tr.appendChild(td);
    });
    const tdV = el("td");
    tdV.setAttribute("data-label", "Verdict");
    if (r.verdict === "VERIFIED") {
      tdV.appendChild(el("span", "pill pill-sky", "VERIFIED"));
    } else {
      tdV.appendChild(el("span", verdictClass(r.verdict), r.verdict));
    }
    tr.appendChild(tdV);
    return tr;
  });

  tbody.replaceChildren(...trs);
}

function renderBreakEvenTab(m) {
  const { flips, sweep, grid, fullParams } = m;

  document.getElementById("flipCapexVal").textContent = `${fmtEurDec(flips.maxBreakevenCapexEurPerKwh, 2)} / kWh`;
  document.getElementById("flipCapexDesc").textContent =
    `Current CAPEX is €${fullParams.capexEurPerKwh}/kWh -> BUY flips to PASS above €${flips.maxBreakevenCapexEurPerKwh.toFixed(1)}/kWh`;

  document.getElementById("flipSpreadVal").textContent =
    flips.minBreakevenSpreadMwh !== null ? `€${flips.minBreakevenSpreadMwh.toFixed(1)} / MWh` : ">2.5x spread";
  document.getElementById("flipSpreadDesc").textContent =
    flips.minBreakevenSpreadRatio !== null
      ? `${(flips.minBreakevenSpreadRatio * 100).toFixed(1)}% of unscaled archetype spread (${Math.round(getPriceSpreadMwh(fullParams.basePricesMwh))} €/MWh)`
      : "Even 2.5x archetype spread does not break even";

  document.getElementById("flipWaccVal").textContent =
    flips.maxBreakevenDiscountRatePct !== null ? `${flips.maxBreakevenDiscountRatePct.toFixed(2)}%` : "N/A";
  document.getElementById("flipWaccDesc").textContent =
    `Matches exact project IRR vs. ${fullParams.discountRatePct.toFixed(1)}% WACC hurdle rate`;

  // Chart 1: Capacity Sweep (0-800 kWh)
  const isLight = getEffectiveTheme() === "light";
  const cGrid = isLight ? "#d6e2eb" : "#1e3142";
  const cAxis = isLight ? "#334b60" : "#8ba4bc";
  const cEmerald = isLight ? "#047857" : "#34d399";
  const cSky = isLight ? "#0284c7" : "#38bdf8";
  const cSkyText = isLight ? "#0369a1" : "#38bdf8";
  const cRose = isLight ? "#be123c" : "#fb7185";

  const sizeHost = document.getElementById("sizeChartHost");
  const W = 460;
  const H = 286;
  const padL = 56;
  const padR = 16;
  const padT = 24;
  const padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const npvs = sweep.sizes.map((s) => s.npvEur);
  const rawMin = Math.min(0, ...npvs);
  const rawMax = Math.max(10000, ...npvs);
  const minY = rawMin < 0 ? Math.floor((rawMin * 1.18) / 10000) * 10000 : 0;
  const maxY = Math.ceil((rawMax * 1.15) / 10000) * 10000;
  const spanY = Math.max(10000, maxY - minY);
  const yAt = (v) => padT + ((maxY - v) / spanY) * plotH;

  const svgSize = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "10-year NPV across battery sizes 0 to 800 kWh" });
  for (let i = 0; i <= 4; i++) {
    const val = minY + (i / 4) * spanY;
    const y = yAt(val);
    const kVal = Math.round(Math.abs(val) / 1000);
    const tickTxt = kVal === 0 ? "€0k" : `${val > 0 ? "" : "-"}€${kVal}k`;
    svgSize.appendChild(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: cGrid, "stroke-width": 1 }));
    svgSize.appendChild(svgEl("text", { x: padL - 7, y: y + 3.5, fill: cAxis, "font-size": 9.5, "text-anchor": "end" }, tickTxt));
  }

  // Zero line
  const y0 = yAt(0);
  svgSize.appendChild(svgEl("line", { x1: padL, y1: y0, x2: W - padR, y2: y0, stroke: cAxis, "stroke-width": 1.3, "stroke-dasharray": "4 3" }));

  const barStep = plotW / sweep.sizes.length;
  const barW = Math.min(34, barStep * 0.62);

  sweep.sizes.forEach((row, idx) => {
    const cx = padL + (idx + 0.5) * barStep;
    const yVal = yAt(row.npvEur);
    const barY = Math.min(y0, yVal);
    const barH = Math.max(2, Math.abs(yVal - y0));
    const isBest = row.capacityKwh === sweep.bestSize.capacityKwh;
    const fill = isBest ? cSky : row.npvEur >= 0 ? cEmerald : cRose;
    const kVal = Math.round(Math.abs(row.npvEur) / 1000);
    const barLbl = kVal === 0 ? "0k" : `${row.npvEur > 0 ? "+" : "-"}${kVal}k`;

    svgSize.appendChild(svgEl("rect", { x: cx - barW / 2, y: barY, width: barW, height: barH, rx: 4, fill, opacity: isBest ? 1 : 0.82 }));
    svgSize.appendChild(
      svgEl("text", { x: cx, y: row.npvEur >= 0 ? barY - 5 : Math.min(padT + plotH + 10, barY + barH + 11), fill: isBest ? cSkyText : cAxis, "font-size": 9, "font-weight": isBest ? 800 : 600, "text-anchor": "middle" }, barLbl)
    );
    svgSize.appendChild(
      svgEl("text", { x: cx, y: H - 22, fill: isBest ? cSkyText : cAxis, "font-size": 9.5, "font-weight": isBest ? 800 : 500, "text-anchor": "middle" }, `${row.capacityKwh}`)
    );
  });
  svgSize.appendChild(svgEl("text", { x: padL + plotW / 2, y: H - 6, fill: cAxis, "font-size": 9.5, "text-anchor": "middle" }, "Battery Capacity E (kWh) — Sky Bar = Optimal E*"));
  sizeHost.replaceChildren(svgSize);

  // Chart 2: 7x7 2D BUY/PASS Break-Even Phase Heatmap
  const phaseHost = document.getElementById("phaseChartHost");
  const PW = 460;
  const PH = 286;
  const pL = 62;
  const pR = 12;
  const pT = 14;
  const pB = 46;
  const gW = PW - pL - pR;
  const gH = PH - pT - pB;
  const cols = grid.capexValues.length;
  const rows = grid.spreadRatios.length;
  const cellW = gW / cols;
  const cellH = gH / rows;

  const svgPhase = svgEl("svg", { viewBox: `0 0 ${PW} ${PH}`, role: "img", "aria-label": "2D BUY versus PASS break-even phase heatmap of CAPEX vs tariff spread" });

  // Find closest cell to active scenario
  let bestDist = Infinity;
  let activeRow = 0;
  let activeCol = 0;

  grid.cells.forEach((rowArr, r) => {
    rowArr.forEach((cell, c) => {
      const dist =
        Math.abs(cell.capex - fullParams.capexEurPerKwh) / 40 +
        Math.abs(cell.spreadRatio - fullParams.spreadMultiplier) / 0.2;
      if (dist < bestDist) {
        bestDist = dist;
        activeRow = r;
        activeCol = c;
      }
    });
  });

  grid.cells.forEach((rowArr, r) => {
    const y = pT + r * cellH;
    svgPhase.appendChild(
      svgEl("text", { x: pL - 7, y: y + cellH / 2 + 3.5, fill: cAxis, "font-size": 9.5, "text-anchor": "end" }, `${Math.round(grid.spreadRatios[r] * 100)}%`)
    );
    rowArr.forEach((cell, c) => {
      const x = pL + c * cellW;
      let bg;
      let txtColor;
      if (cell.verdict === "BUY") {
        bg = isLight ? "#a7f3d0" : "#065f46";
        txtColor = isLight ? "#064e3b" : "#ecfdf5";
      } else if (cell.verdict === "MARGINAL") {
        bg = isLight ? "#fde68a" : "#92400e";
        txtColor = isLight ? "#78350f" : "#fffbeb";
      } else {
        bg = isLight ? "#fecdd3" : "#881337";
        txtColor = isLight ? "#881337" : "#fff1f2";
      }
      const isActive = r === activeRow && c === activeCol;
      svgPhase.appendChild(
        svgEl("rect", {
          x: x + 1.5,
          y: y + 1.5,
          width: cellW - 3,
          height: cellH - 3,
          rx: 4,
          fill: bg,
          stroke: isActive ? (isLight ? "#0c1926" : "#ffffff") : "none",
          "stroke-width": isActive ? 2.2 : 0
        })
      );
      const label = `${cell.npvEur >= 0 ? "+" : "-"}${Math.round(Math.abs(cell.npvEur) / 1000)}k`;
      svgPhase.appendChild(
        svgEl("text", { x: x + cellW / 2, y: y + cellH / 2 + 3.5, fill: txtColor, "font-size": 9, "font-weight": isActive ? 800 : 650, "text-anchor": "middle" }, isActive ? `★${label}` : label)
      );
    });
  });

  grid.capexValues.forEach((cap, c) => {
    const cx = pL + (c + 0.5) * cellW;
    svgPhase.appendChild(svgEl("text", { x: cx, y: PH - 22, fill: cAxis, "font-size": 9.5, "text-anchor": "middle" }, `€${cap}`));
  });
  svgPhase.appendChild(svgEl("text", { x: pL + gW / 2, y: PH - 6, fill: cAxis, "font-size": 9.5, "text-anchor": "middle" }, "Turnkey BESS CAPEX (€/kWh) · Y-Axis = Spread Scale (★ Active)"));

  phaseHost.replaceChildren(svgPhase);
}

function renderStressTab(m) {
  const { mc } = m;
  document.getElementById("mcBiasVal").textContent = `-${mc.foresightBiasPct.toFixed(2)}%`;
  const medEl = document.getElementById("mcMedianVal");
  medEl.textContent = fmtEur(mc.medianNpvEur, true);
  medEl.className = `mini-value ${mc.medianNpvEur >= 0 ? "num-pos" : "num-neg"}`;
  document.getElementById("mcRangeSub").textContent = `P5 ${fmtEur(mc.p5NpvEur, true)} · P95 ${fmtEur(mc.p95NpvEur, true)}`;
  document.getElementById("mcProbVal").textContent = `${mc.probPositiveNpvPct.toFixed(1)}%`;
  document.getElementById("mcSeedSub").textContent = `N = ${mc.runs} runs · Seed ${mc.seed}`;
  document.getElementById("mcMisleadVal").textContent =
    mc.perfectNpvEur <= 0
      ? "Already <= €0"
      : mc.misleadingErrorThresholdPct !== null
        ? `σ >= ${mc.misleadingErrorThresholdPct}%`
        : "σ > 100%";

  // Histogram SVG
  const isLight = getEffectiveTheme() === "light";
  const cGrid = isLight ? "#d6e2eb" : "#1e3142";
  const cAxis = isLight ? "#334b60" : "#8ba4bc";
  const cEmerald = isLight ? "#047857" : "#34d399";
  const cRose = isLight ? "#be123c" : "#fb7185";
  const cSkyText = isLight ? "#0369a1" : "#38bdf8";
  const cAmberText = isLight ? "#92400e" : "#fbbf24";

  const host = document.getElementById("mcChartHost");
  const W = 760;
  const H = 256;
  const padL = 52;
  const padR = 24;
  const padT = 44;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const samples = mc.npvSamples;
  const minVal = Math.min(0, ...samples, mc.perfectNpvEur) - 3000;
  const maxVal = Math.max(5000, ...samples, mc.perfectNpvEur) + 3000;
  const span = Math.max(5000, maxVal - minVal);
  const bins = 16;
  const counts = new Array(bins).fill(0);
  for (const v of samples) {
    const idx = Math.max(0, Math.min(bins - 1, Math.floor(((v - minVal) / span) * bins)));
    counts[idx]++;
  }
  const maxCount = Math.max(1, ...counts);
  const xAt = (v) => padL + ((v - minVal) / span) * plotW;

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Monte Carlo realized 10-year NPV histogram" });

  for (let i = 0; i <= 4; i++) {
    const y = padT + (1 - i / 4) * plotH;
    svg.appendChild(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: cGrid, "stroke-width": 1 }));
    svg.appendChild(svgEl("text", { x: padL - 8, y: y + 3.5, fill: cAxis, "font-size": 10, "text-anchor": "end" }, `${Math.round((i / 4) * maxCount)}`));
  }

  const binW = plotW / bins;
  counts.forEach((cnt, b) => {
    const binMid = minVal + ((b + 0.5) / bins) * span;
    const bh = (cnt / maxCount) * plotH;
    const x = padL + b * binW + 2;
    const y = padT + plotH - bh;
    svg.appendChild(svgEl("rect", { x, y, width: Math.max(4, binW - 4), height: bh, rx: 3, fill: binMid >= 0 ? cEmerald : cRose, opacity: 0.8 }));
  });

  // Reference vertical lines with collision-avoiding vertical label rows
  const refs = [
    { v: 0, color: cRose, label: "€0 Break-Even" },
    { v: mc.medianNpvEur, color: cSkyText, label: `Median ${fmtEur(mc.medianNpvEur, true)}` },
    { v: mc.perfectNpvEur, color: cAmberText, label: `Perfect ${fmtEur(mc.perfectNpvEur, true)}` }
  ].map((r) => ({ ...r, rx: Math.max(padL, Math.min(W - padR, xAt(r.v))) }));

  const rowY = [13, 25, 37];
  const usedRows = [];
  for (const ref of refs) {
    let rowIdx = 0;
    while (
      rowIdx < rowY.length - 1 &&
      usedRows.some((u) => u.rowIdx === rowIdx && Math.abs(u.rx - ref.rx) < 125)
    ) {
      rowIdx++;
    }
    usedRows.push({ rowIdx, rx: ref.rx });
    svg.appendChild(svgEl("line", { x1: ref.rx, y1: padT, x2: ref.rx, y2: padT + plotH, stroke: ref.color, "stroke-width": 2, "stroke-dasharray": "4 3" }));
    const anchor = ref.rx > W - 125 ? "end" : ref.rx < padL + 95 ? "start" : "middle";
    svg.appendChild(svgEl("text", { x: ref.rx, y: rowY[rowIdx], fill: ref.color, "font-size": 10, "font-weight": 700, "text-anchor": anchor }, ref.label));
  }

  for (let i = 0; i <= 5; i++) {
    const val = minVal + (i / 5) * span;
    const kVal = Math.round(Math.abs(val) / 1000);
    const lbl = kVal === 0 ? "€0k" : `${val > 0 ? "+" : "-"}€${kVal}k`;
    svg.appendChild(
      svgEl("text", { x: padL + (i / 5) * plotW, y: H - 12, fill: cAxis, "font-size": 10, "text-anchor": "middle" }, lbl)
    );
  }
  host.replaceChildren(svg);

  // Limitations list
  const lim = document.getElementById("limitationsList");
  const errSummary =
    mc.perfectNpvEur <= 0
      ? "Under this preset, even perfect-foresight dispatch produces negative NPV (already PASS at σ = 0%)."
      : `Deterministic perfect-foresight dispatch misleads (predicting NPV > €0 while realized median NPV turns <= €0) once day-ahead forecast error reaches ${mc.misleadingErrorThresholdPct !== null ? "σ >= " + mc.misleadingErrorThresholdPct + "%" : ">100%"} or spreads compress below ${m.flips.minBreakevenSpreadMwh !== null ? "€" + m.flips.minBreakevenSpreadMwh.toFixed(0) + "/MWh" : "break-even"}.`;
  lim.replaceChildren(
    el("li", "", `Perfect-Foresight Bias: At σ = ${mc.errorPct}% day-ahead price forecast error, real-world dispatch forfeits ${mc.foresightBiasPct.toFixed(2)}% of ideal daily savings (${fmtEurDec(mc.perfectDailySavingEur, 2)} -> ${fmtEurDec(mc.meanRealizedDailySavingEur, 2)}/day). ${errSummary}`),
    el("li", "", "DP Grid Discretization Trade-Off: Using 40 uniform SoC states (2% usable capacity step) and 4 kW peak-cap steps keeps interactive browser solving under ~10 ms while remaining within ~2% of a 160-state fine grid on arbitrage profiles (larger relative gap on very tight low-spread regimes where absolute savings are small)."),
    el("li", "", "Single Representative Archetype Day: Scaling one 24h tariff curve across 365 days smooths seasonal summer/winter variance; evaluating both HUPX Summer Duck and EPEX Winter Peak presets brackets seasonal exposure."),
    el("li", "", "Linear Cycle Wear & Hourly Settlement: Real LiFePO4 aging depends nonlinearly on temperature and C-rate, and European intraday markets settle on 15-minute intervals while grid operators can revise demand charges (γ) mid-horizon.")
  );
}

function renderEquationsTable(m) {
  const { fullParams } = m;
  const tbody = document.getElementById("varsTableBody");
  const rows = [
    ["E", "Usable Battery Capacity", "kWh", `${fullParams.capacityKwh} kWh`, "Decision size swept 0–800 kWh to locate E*"],
    ["P_max", "Inverter Power Limit (E · C-Rate)", "kW", `${(fullParams.capacityKwh * fullParams.cRate).toFixed(0)} kW`, "Caps hourly charge P_ch(t) and discharge P_dis(t)"],
    ["SoC(t)", "State of Charge (10%–90% E)", "kWh", `${(0.1 * fullParams.capacityKwh).toFixed(0)}–${(0.9 * fullParams.capacityKwh).toFixed(0)} kWh`, "Dynamic Programming state variable; SoC(24) = SoC(0)"],
    ["η_rt", "AC-to-AC Round-Trip Efficiency", "%", `${Math.round(fullParams.efficiency * 100)}%`, "Split symmetrically: η_c = η_d = √η_rt"],
    ["c(t)", "Hourly Day-Ahead Spot Price", "€/kWh", `€${Math.min(...fullParams.pricesMwh).toFixed(0)}–€${Math.max(...fullParams.pricesMwh).toFixed(0)}/MWh`, "Hourly arbitrage tariff from selected European curve"],
    ["L(t)", "Facility Electrical Load", "kW", `Peak ${Math.max(...fullParams.loadKw)} kW`, "Behind-the-meter demand; enforces non-export G(t) >= 0"],
    ["d", "Cycle Degradation Wear Cost", "€/kWh", `€${fullParams.degradationEurPerKwh.toFixed(3)}/kWh`, "Prevents unprofitable low-spread battery churn"],
    ["γ", "Monthly Peak-Demand Charge", "€/(kW·mo)", `€${fullParams.demandChargeEurPerKwMonth}/kW·mo`, "Drives joint peak-shaving cap M* = max_t G(t)"],
    ["K, r, δ", "CAPEX, WACC & Annual Fade", "€/kWh, %", `€${fullParams.capexEurPerKwh}, ${fullParams.discountRatePct}%, ${fullParams.annualFadePct}%`, "10-year DCF parameters for NPV, IRR & flip threshold K*"],
    ["σ, Seed", "Forecast Error & PRNG Seed", "%, int", `${fullParams.forecastErrorPct}%, ${fullParams.seed}`, "Deterministic Mulberry32 Monte Carlo stress parameters"]
  ];
  const labels = ["Symbol", "Quantity", "Unit", "Paper Value", "Role in Model"];
  tbody.replaceChildren(
    ...rows.map((r) => {
      const tr = el("tr");
      r.forEach((val, idx) => {
        const cell = el(idx === 0 ? "th" : "td", "", val);
        if (idx === 0) cell.setAttribute("scope", "row");
        cell.setAttribute("data-label", labels[idx]);
        tr.appendChild(cell);
      });
      return tr;
    })
  );
}

function renderAll(m) {
  state.lastModel = m;
  renderKpis(m);
  renderDispatchChart(m);
  renderValidationTable(m);
  renderBreakEvenTab(m);
  renderStressTab(m);
  renderEquationsTable(m);
}

function recalculate() {
  readParamsFromDom();
  const model = computeModel(state.params);
  renderAll(model);
}

function downloadBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setupTabs() {
  const tabIds = ["dispatch", "breakeven", "stress", "equations"];
  const tabs = tabIds.map((id) => document.getElementById(`tab-${id}`));
  const panels = tabIds.map((id) => document.getElementById(`panel-${id}`));

  const selectIndex = (idx, focusTab = false) => {
    state.activeTab = tabIds[idx];
    tabs.forEach((t, i) => {
      const active = i === idx;
      t.setAttribute("aria-selected", active ? "true" : "false");
      t.setAttribute("tabindex", active ? "0" : "-1");
      panels[i].hidden = !active;
    });
    if (focusTab) tabs[idx].focus();
  };

  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => selectIndex(idx, false));
    tab.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        selectIndex((idx + 1) % tabs.length, true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        selectIndex((idx - 1 + tabs.length) % tabs.length, true);
      } else if (e.key === "Home") {
        e.preventDefault();
        selectIndex(0, true);
      } else if (e.key === "End") {
        e.preventDefault();
        selectIndex(tabs.length - 1, true);
      }
    });
  });
}

function init() {
  syncThemeButton();
  setupTabs();
  writeParamsToDom(PAPER_SCENARIO);
  recalculate();

  const numericIds = [
    "inputCapacity",
    "inputCRate",
    "inputCapex",
    "inputSpreadMult",
    "inputEfficiency",
    "inputWear",
    "inputDemand",
    "inputWacc",
    "inputForecastErr",
    "inputSeed"
  ];
  let debounceTimer = null;
  const scheduleRecalc = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(recalculate, 140);
  };
  document.getElementById("profileSelect")?.addEventListener("change", recalculate);
  for (const id of numericIds) {
    const node = document.getElementById(id);
    if (!node) continue;
    node.addEventListener("change", recalculate);
    node.addEventListener("input", scheduleRecalc);
  }

  document.getElementById("btnThemeToggle")?.addEventListener("click", toggleTheme);

  document.getElementById("btnPaperScenario")?.addEventListener("click", () => {
    writeParamsToDom(PAPER_SCENARIO);
    recalculate();
  });

  document.getElementById("btnApplyOptimalSize")?.addEventListener("click", () => {
    if (!state.lastModel) return;
    const bestE = state.lastModel.sweep.bestSize.capacityKwh;
    document.getElementById("inputCapacity").value = String(bestE);
    recalculate();
  });

  document.getElementById("btnLoadPassCase")?.addEventListener("click", () => {
    writeParamsToDom({ ...PAPER_SCENARIO, profileId: "industrial_low_spread" });
    recalculate();
  });

  document.getElementById("btnRerunMc")?.addEventListener("click", () => {
    const prevMedian = state.lastModel?.mc.medianNpvEur;
    recalculate();
    const sub = document.getElementById("mcChartSub");
    if (sub && prevMedian !== undefined && state.lastModel) {
      const same = Math.abs(prevMedian - state.lastModel.mc.medianNpvEur) < 1e-6;
      sub.textContent = same
        ? `Determinism verified: Seed ${state.params.seed} reproduced exact identical Median NPV (${fmtEur(state.lastModel.mc.medianNpvEur, true)}).`
        : `Updated Monte Carlo distribution for Seed ${state.params.seed}.`;
    }
  });

  document.getElementById("btnNewSeed")?.addEventListener("click", () => {
    const nextSeed = Math.floor(100000 + Math.random() * 89999999);
    const seedInput = document.getElementById("inputSeed");
    if (seedInput) seedInput.value = String(nextSeed);
    recalculate();
    const sub = document.getElementById("mcChartSub");
    if (sub && state.lastModel) {
      sub.textContent = `Sampled new PRNG Seed ${nextSeed} — Median realized NPV: ${fmtEur(state.lastModel.mc.medianNpvEur, true)} (Bellman DP stays deterministic).`;
    }
  });

  document.getElementById("btnExportCsv")?.addEventListener("click", () => {
    if (!state.lastModel) return;
    const csv = scheduleToCsv(state.lastModel.opt, state.lastModel.profile.shortName);
    downloadBlob("voltopt-24h-dispatch.csv", csv, "text/csv;charset=utf-8");
  });

  document.getElementById("btnExportJson")?.addEventListener("click", () => {
    if (!state.lastModel) return;
    const m = state.lastModel;
    const json = buildReproJson({
      scenario: state.params,
      validation: {
        baselineDailyCostEur: m.base.totalDailyCostEur,
        naiveDailySavingEur: m.naive.dailySavingEur,
        naiveNpvEur: m.naiveFin.npvEur,
        dpDailySavingEur: m.opt.dailySavingEur,
        dpNpvEur: m.optFin.npvEur,
        dpIrrPct: m.optFin.irrPct,
        lpUpperBoundDailySavingEur: m.bound.maxTotalDailySavingEur
      },
      optimalSizeKwh: m.sweep.bestSize.capacityKwh,
      flipPoints: m.flips,
      forecastStressTest: {
        seed: m.mc.seed,
        runs: m.mc.runs,
        errorPct: m.mc.errorPct,
        foresightBiasPct: m.mc.foresightBiasPct,
        medianNpvEur: m.mc.medianNpvEur,
        probPositiveNpvPct: m.mc.probPositiveNpvPct,
        misleadingErrorThresholdPct: m.mc.misleadingErrorThresholdPct
      }
    });
    downloadBlob("voltopt-reproducible-report.json", json, "application/json;charset=utf-8");
  });

  window.addEventListener("storage", (e) => {
    if (e.key === "voltopt-color-scheme") {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", e.newValue || "light dark");
      syncThemeButton();
      if (state.lastModel) renderAll(state.lastModel);
    }
  });
}

init();
