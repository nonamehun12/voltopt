# VoltOpt — Commercial BESS Optimization & 10-Year NPV Decision Model

**Competition:** Global Mathematical Modeling & Innovation Challenge (Global Innovation League)  
**Track:** `Optimization & Decision Science`  
**Live App:** `https://voltopt.vercel.app`  
**Author:** Péter László (BSc International Business Economics, Corvinus University of Budapest)

---

## Executive Decision & Headline Result

**Decision:** Should a `250 kW` European commercial/university facility facing dynamic hourly day-ahead spot electricity tariffs (`HUPX / EPEX Spot`) **BUY** or **PASS** on a Behind-the-Meter Commercial Battery Energy Storage System (BESS) — and what battery size `E*` (`kWh`) and hourly dispatch schedule maximizes 10-year Net Present Value (`NPV`)?

**Key Reproducible Findings (`PAPER_SCENARIO`, `Seed = 20261227`, `E = 400 kWh`, `CAPEX = €260/kWh`, `WACC = 8%`):**
1. **Control Algorithm Flips Investment Viability:** Under a Naive Fixed Time-of-Use rule (`01:00–05:00` charge, `17:00–21:00` discharge), the `400 kWh` battery saves `€48.48/day` and produces negative 10-year NPV (`-€4,494.61`, `MARGINAL` band). Exact **Parametric Peak-Cap + Bellman Dynamic Programming** discovers the midday solar-duck second cycle and coordinates evening peak shaving, unlocking **`€62.81/day` (`+29.57%` vs. Naive)** and flipping the exact same hardware into a strong **`BUY` (`10Y NPV = +€28,028.79`, `IRR = 13.89%`, Payback `5.09 yrs`)** — strictly inside the **Time-Relaxed LP Upper Bound (`<= €185.58/day`)**.
2. **Right-Sizing Dominates Overbuilding:** Sweeping `0–800 kWh` reveals a concave NPV curve peaking at **`E* = 200 kWh` (`10Y NPV = +€41,317.96`, `IRR = 24.20%`)**, while oversizing to `800 kWh` flips back to **`PASS` (`-€17,262.72`)**.
3. **Exact Recommendation Flip Thresholds (`NPV = €0` for `400 kWh`):**
   - **CAPEX Flip (`K*`):** BUY flips to PASS above **`€323.66/kWh`** (`+€63.66/kWh` headroom)
   - **Tariff Spread Flip (`s*`):** BUY flips to PASS below **`82.27%`** of baseline spread (**`€169.48/MWh`**)
   - **WACC Flip (`r*`):** BUY flips to PASS above **`13.89%`** (= exact project IRR)
4. **When the Model Misleads (Seeded Monte Carlo Forecast-Error Stress Test, `N = 100`, `Seed = 20261227`):**
   - At `σ = 15%` day-ahead spot forecast error, real-world dispatch loses **`-7.25%`** of ideal daily savings (`Perfect-Foresight Bias`), dropping median realized 10Y NPV from `€28,028.79` to **`€18,554.30`** (`P5 = +€186.46`, `P95 = +€26,377.35`, `96.0%` probability `NPV > 0`).
   - Deterministic perfect-foresight dispatch **misleads** (predicting positive NPV / BUY while median realized NPV turns `<= €0`) once day-ahead forecast error reaches **`σ >= 35%`**.

---

## 1-Command Deterministic Reproduction

Requires **Node.js >= 20** (zero third-party runtime dependencies):

```bash
git clone https://github.com/nonamehun12/voltopt.git
cd voltopt
npm test        # Runs all 14 automated mathematical, boundary, determinism & security tests
npm run reproduce   # Reproduces every paper figure & validation table to 4 decimals (Seed = 20261227)
```

---

## Architecture

- `public/engine/tariffs.js` — 3 representative 24h European tariff & load curves (`hupx_summer_duck`, `epex_winter_peak`, `industrial_low_spread`) + `PAPER_SCENARIO`.
- `public/engine/optimizer.js` — Baseline 0 (`No Battery`), Baseline 1 (`Naive ToU`), Exact Parametric Peak-Cap + Backward Bellman DP solver (`40` SoC states), and Closed-Form Time-Relaxed LP Upper Bound.
- `public/engine/finance.js` — 10-year DCF (`NPV`, bisection `IRR`, simple/discounted payback, `LCOS`, `BUY / MARGINAL / PASS` decision rule) + multi-size capacity sweep (`0–800 kWh`).
- `public/engine/sensitivity.js` — Closed-form CAPEX flip point, bisection spread flip point, `7 × 7` 2D BUY/PASS Break-Even Phase Grid, deterministic Mulberry32 PRNG, and seeded Monte Carlo forecast-error stress test.
- `public/engine/export.js` — Formula-injection-safe CSV & reproducible JSON report generator.
- `public/{index.html,styles.css,app.js,theme-init.js,logo.svg}` + `vercel.json` — Zero-install, zero-`innerHTML`, WCAG-accessible Light/Dark interactive workbench with strict CSP/HSTS/XFO security headers.
- `scripts/reproduce.mjs` — CLI judge reproducer (`npm run reproduce`).

---

## Data Sources & AI Disclosure

- **Data Attribution:** Stylized representative 24-hour Central/Western European spot price profiles anchored to public 2024–2026 HUPX / EPEX Spot auction archetypes and typical 250 kW campus/commercial load curves. No proprietary or private user data.
- **AI Assistance Disclosure:** AI coding assistance (Antigravity / Gemini) was used to scaffold the UI layout, CSS styling, SVG chart rendering, and initial test structure. All mathematical equations (Bellman DP transitions, symmetric efficiency losses, cyclic SoC conservation, Time-Relaxed LP Upper Bound theorem, DCF/IRR, exact closed-form CAPEX flip, and Mulberry32 Monte Carlo forecast stress testing) were independently audited and verified through automated unit tests (`npm test`) and deterministic CLI reproduction (`npm run reproduce`).
