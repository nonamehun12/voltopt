# VoltOpt — Commercial Battery Storage (BESS) Optimization & NPV Decision Model

**Competition:** Global Mathematical Modeling & Innovation Challenge (Global Innovation League)  
**Track:** `Optimization & Decision Science`  
**Deadline:** Sunday, Dec 27, 2026 @ 18:00 CET (`9:00 AM PT`)  
**Author:** Péter László (BSc International Business Economics, Corvinus University of Budapest)

---

## 1. Executive Decision, Objective & Constraints

- **Specific Real-World Decision:** Given a European commercial/university facility's 24-hour load curve `L(t)` (`kW`) and dynamic hourly day-ahead spot electricity prices `c(t)` (`€/kWh`, derived from representative EPEX Spot / HUPX hourly profiles), should management **BUY** or **PASS** on a Behind-the-Meter Commercial Battery Energy Storage System (BESS) — and what exact battery capacity `E^*` (`kWh`) and hourly dispatch schedule `(P_ch^*(t), P_dis^*(t))` maximizes 10-year Net Present Value (`NPV`)?
- **Objective:** Maximize 10-year discounted `NPV` (`€`) by jointly optimizing hourly spot-price arbitrage and monthly peak-demand shaving net of round-trip conversion losses, cycle degradation, O&M, and capital outlay.
- **Physical & Financial Constraints:**
  - State-of-charge bounds: `0.10 E <= SoC(t) <= 0.90 E` (`80%` usable Depth of Discharge for LiFePO4 longevity).
  - Cyclic energy conservation: `SoC(24) = SoC(0) = 0.10 E` (prevents phantom initial-charge arbitrage).
  - Inverter C-rate limits: `0 <= P_ch(t) <= P_max`, `0 <= P_dis(t) <= P_max`, where `P_max = cRate * E`, and mutually exclusive charging/discharging per hour.
  - Non-export behind-the-meter self-consumption: `G(t) = L(t) + P_ch(t) - P_dis(t) >= 0`.
  - Symmetric conversion losses: `SoC(t+1) = SoC(t) + sqrt(eta) * P_ch(t) - P_dis(t) / sqrt(eta)`.
  - Cycle degradation wear cost `d` (`€/kWh` discharged) and annual capacity fade `delta = 2.0%/yr`.
  - Monthly peak-demand charge `gamma` (`€/kW·month`) billed on `M = max_t G(t)`.

---

## 2. Approaches Considered

1. **Approach A — `VoltOpt` (Chosen — *Optimization & Decision Science*):** Parametric Peak-Cap + Backward Bellman Dynamic Programming BESS dispatch optimizer with 10-year NPV/IRR/LCOS capital budgeting, Naive Time-of-Use baseline comparison, closed-form upper-bound proof, 2D BUY/PASS Break-Even Phase Map, and seeded Monte Carlo forecast-error stress testing.
   - *Why chosen:* Distinct domain from `PositionPulse` (same two judges: Ivan Ly & Gian De Gruccio), aligns with International Business Economics, directly answers *"What would change your recommendation?"* with exact flip thresholds, and outperforms spreadsheets with verifiable exact DP optimization.
2. **Approach B — `QueueLab` (*Mathematical Systems & Simulation*):** Erlang-C + Discrete-Event Simulation for pooled vs. split express lanes. Strong analytical validation, but more textbook and less economically concrete than a capital-budgeting BUY/PASS frontier.
3. **Approach C — `TransitPulse` (*Simulation*):** Bike-share dock vs. rebalancing van Markov model. Overlaps too closely with the bike-share example already printed in the official challenge prompt.

---

## 3. Core Architecture & Deliverables

- **Zero-Dependency Pure ES6+ Mathematical Engine (`public/engine/`):**
  - `tariffs.js`: 3 representative 24h European hourly spot-tariff + commercial load profiles (`hupx_summer_duck`, `epex_winter_peak`, `industrial_low_spread`) and exact default paper-scenario parameters (`PAPER_SCENARIO`, `seed = 20261227`).
  - `optimizer.js`: Exact Backward Bellman Dynamic Programming solver jointly optimizing hourly arbitrage + peak-demand cap `M`, plus Baseline 0 (No Battery), Baseline 1 (Naive Fixed-Hours ToU), and Closed-Form Analytical Upper Bound proof.
  - `finance.js`: 10-year discounted cash-flow engine (`NPV`, `IRR`, simple/discounted payback, `LCOS`, `BUY / MARGINAL / PASS` decision rule) + multi-size capacity sweep (`0–800 kWh`) to identify `E^*`.
  - `sensitivity.js`: Exact bisection flip-point solvers (`maxBreakevenCapex`, `minBreakevenSpreadRatio`, `maxBreakevenDiscountRate`), `7 × 7` 2D BUY/PASS Break-Even Phase Matrix, deterministic Mulberry32 PRNG (`seed = 20261227`), and seeded Monte Carlo forecast-error stress test quantifying perfect-foresight bias and when the model misleads.
  - `export.js`: Formula-injection-safe CSV & reproducible JSON report exporters.
- **Zero-Install Interactive Vercel Web App (`public/`):**
  - Hardened static site (`index.html`, `styles.css`, `app.js`, `logo.svg`, `robots.txt`, `sitemap.xml`, `vercel.json`) built to Modern Web Guidance (roving-`tabindex` ARIA tabs, `@container` responsive tables, WCAG Light/Dark `color-scheme`, custom vector SVG charts, strict CSP without `'unsafe-inline'`, zero `innerHTML`).
  - **4 Focused Views:**
    1. `Dispatch & Validation`: 24h Hourly Price + Load vs. Grid Import + Battery `SoC(t)` SVG chart, Baseline vs. Bellman DP vs. Upper-Bound proof table, and 1-click `"Load Exact Paper Scenario (Seed 20261227)"`.
    2. `Size & 2D Break-Even`: Capacity Sweep (`0–800 kWh`) NPV curve locating `E^*`, plus interactive `7 × 7` 2D BUY/PASS Break-Even Phase Map (`CAPEX` vs. `Spread`) with live scenario star marker and exact flip-point cards.
    3. `Forecast Stress Test`: Seeded Monte Carlo (`N = 200`, `seed = 20261227`) histogram/percentile breakdown showing Perfect-Foresight Bias, `P(NPV > 0)`, and exact forecast-error failure threshold (`When the Model Misleads`).
    4. `Equations & Reproducibility`: Complete Variables & Units table, Bellman + NPV equations, step-by-step reproduction guide (`npm run reproduce`), limitations, data citations, and transparent AI assistance disclosure.
- **CLI Deterministic Reproducer (`scripts/reproduce.mjs`):** Runs `npm run reproduce` with `seed = 20261227` and prints every reported headline number, baseline comparison, upper bound, optimal size `E^*`, exact flip points, and forecast-error Monte Carlo percentiles to 4 decimal places.

---

## 4. Global Constraints

- Zero third-party runtime npm dependencies (`package.json` `"type": "module"`, Node `>= 20` built-in `node:test`).
- Publicly deployed on Vercel (`https://voltopt*.vercel.app`) with zero login/paywall, strict CSP (`script-src 'self'`, `style-src 'self'`), HSTS, `X-Frame-Options: DENY`, `nosniff`, `robots.txt`, `sitemap.xml`, Open Graph, and canonical link.
- Zero `innerHTML` / `outerHTML` / inline scripts or styles anywhere in `public/`.
- Bit-for-bit reproducible outputs for default `PAPER_SCENARIO` (`seed = 20261227`) across both browser UI and Node CLI.
- All variables, units, formulas, limitations, and AI tool disclosures explicitly visible in both the live app and Devpost story.
