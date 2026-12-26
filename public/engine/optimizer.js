/**
 * VoltOpt — Exact Parametric Peak-Cap + Backward Bellman Dynamic Programming
 * Dispatch Engine, Baselines & Closed-Form Analytical Upper Bound.
 *
 * Units:
 *   - Power (L, P_ch, P_dis, G, P_max, M): kW (hourly average == kWh per 1h slot)
 *   - Energy (E, SoC): kWh
 *   - Tariff c(t): EUR/kWh (= pricesMwh[t] / 1000)
 *   - Degradation d: EUR/kWh discharged
 *   - Demand Charge gamma: EUR/(kW * month), prorated daily as (12 * gamma) / 365
 */

const SOC_MIN_FRAC = 0.1;
const SOC_MAX_FRAC = 0.9;
const DEMAND_DAILY_FACTOR = 12 / 365;
const EPS = 1e-9;

function sanitizePositive(val, fallback) {
  return Number.isFinite(val) && val >= 0 ? val : fallback;
}

export function solveBaselineNoBattery(pricesMwh, loadKw, demandChargeEurPerKwMonth = 12) {
  const gamma = sanitizePositive(demandChargeEurPerKwMonth, 12);
  let energyCostEur = 0;
  let peakGridKw = 0;
  const gridImportKw = new Array(24);
  for (let t = 0; t < 24; t++) {
    const load = Math.max(0, loadKw[t]);
    gridImportKw[t] = load;
    energyCostEur += (pricesMwh[t] / 1000) * load;
    if (load > peakGridKw) peakGridKw = load;
  }
  const demandCostDailyEur = DEMAND_DAILY_FACTOR * gamma * peakGridKw;
  return {
    energyCostEur,
    demandCostDailyEur,
    totalDailyCostEur: energyCostEur + demandCostDailyEur,
    peakGridKw,
    gridImportKw
  };
}

function buildZeroCapacityResult(pricesMwh, loadKw, gamma) {
  const base = solveBaselineNoBattery(pricesMwh, loadKw, gamma);
  const hourly = [];
  for (let t = 0; t < 24; t++) {
    hourly.push({
      hour: t,
      priceMwh: pricesMwh[t],
      loadKw: loadKw[t],
      chargeKw: 0,
      dischargeKw: 0,
      gridImportKw: loadKw[t],
      socStartKwh: 0,
      socEndKwh: 0,
      socEndPct: 0
    });
  }
  return {
    energyCostEur: base.energyCostEur,
    degradationCostEur: 0,
    demandCostDailyEur: base.demandCostDailyEur,
    totalDailyCostEur: base.totalDailyCostEur,
    dailySavingEur: 0,
    energySavingEur: 0,
    demandSavingEur: 0,
    peakGridKw: base.peakGridKw,
    peakShavedKw: 0,
    totalChargedKwh: 0,
    totalDischargedKwh: 0,
    cyclesPerDay: 0,
    hourly
  };
}

/**
 * Evaluate a fixed 24-hour action schedule (chargeKw[], dischargeKw[]) under
 * arbitrary realized pricesMwh (used by both Naive ToU and Monte Carlo forecast
 * stress testing where planned actions face true realized prices).
 */
export function evaluateDispatchSchedule(hourlyActions, pricesMwh, loadKw, params) {
  const E = sanitizePositive(params.capacityKwh, 0);
  const gamma = sanitizePositive(params.demandChargeEurPerKwMonth, 12);
  const d = sanitizePositive(params.degradationEurPerKwh, 0.025);
  const base = solveBaselineNoBattery(pricesMwh, loadKw, gamma);

  if (E <= EPS) {
    return buildZeroCapacityResult(pricesMwh, loadKw, gamma);
  }

  let energyCostEur = 0;
  let degradationCostEur = 0;
  let peakGridKw = 0;
  let totalChargedKwh = 0;
  let totalDischargedKwh = 0;

  const hourly = hourlyActions.map((a, t) => {
    const load = Math.max(0, loadKw[t]);
    const ch = Math.max(0, a.chargeKw);
    const dis = Math.max(0, a.dischargeKw);
    const grid = Math.max(0, load + ch - dis);
    energyCostEur += (pricesMwh[t] / 1000) * grid;
    degradationCostEur += d * dis;
    totalChargedKwh += ch;
    totalDischargedKwh += dis;
    if (grid > peakGridKw) peakGridKw = grid;
    return {
      hour: t,
      priceMwh: pricesMwh[t],
      loadKw: load,
      chargeKw: ch,
      dischargeKw: dis,
      gridImportKw: grid,
      socStartKwh: a.socStartKwh,
      socEndKwh: a.socEndKwh,
      socEndPct: E > EPS ? (a.socEndKwh / E) * 100 : 0
    };
  });

  const demandCostDailyEur = DEMAND_DAILY_FACTOR * gamma * peakGridKw;
  const totalDailyCostEur = energyCostEur + degradationCostEur + demandCostDailyEur;
  const energySavingEur = base.energyCostEur - (energyCostEur + degradationCostEur);
  const demandSavingEur = base.demandCostDailyEur - demandCostDailyEur;
  const dailySavingEur = base.totalDailyCostEur - totalDailyCostEur;
  const usableKwh = (SOC_MAX_FRAC - SOC_MIN_FRAC) * E;

  return {
    energyCostEur,
    degradationCostEur,
    demandCostDailyEur,
    totalDailyCostEur,
    dailySavingEur,
    energySavingEur,
    demandSavingEur,
    peakGridKw,
    peakShavedKw: Math.max(0, base.peakGridKw - peakGridKw),
    totalChargedKwh,
    totalDischargedKwh,
    cyclesPerDay: usableKwh > EPS ? totalDischargedKwh / usableKwh : 0,
    hourly
  };
}

/**
 * Baseline 1 — Naive Fixed Time-of-Use (ToU) Rule:
 * Charges evenly during overnight off-peak hours (01:00–04:00) up to SoC_max,
 * then discharges evenly during evening peak hours (17:00–20:00) back down to
 * SoC_min (respecting P_max, efficiency, and non-export G(t) >= 0).
 */
export function solveNaiveTouDispatch(params) {
  const { pricesMwh, loadKw } = params;
  const E = sanitizePositive(params.capacityKwh, 0);
  const gamma = sanitizePositive(params.demandChargeEurPerKwMonth, 12);
  if (E <= EPS) {
    return buildZeroCapacityResult(pricesMwh, loadKw, gamma);
  }

  const cRate = Math.max(0.05, sanitizePositive(params.cRate, 0.5));
  const etaRt = Math.min(1.0, Math.max(0.5, params.efficiency ?? 0.88));
  const etaC = Math.sqrt(etaRt);
  const etaD = Math.sqrt(etaRt);
  const pMax = E * cRate;
  const socMin = SOC_MIN_FRAC * E;
  const socMax = SOC_MAX_FRAC * E;

  const chargeHours = new Set([1, 2, 3, 4]);
  const dischargeHours = new Set([17, 18, 19, 20]);

  // Pre-compute max feasible evening discharge so cyclic SoC(24) == SoC(0) is guaranteed
  let maxEveningDischargeStored = 0;
  for (const h of dischargeHours) {
    const maxAcDis = Math.min(pMax, Math.max(0, loadKw[h]));
    maxEveningDischargeStored += maxAcDis / etaD;
  }
  const targetStoredDelta = Math.min(socMax - socMin, maxEveningDischargeStored);
  const targetPeakSoc = socMin + targetStoredDelta;

  let soc = socMin;
  const actions = [];

  for (let t = 0; t < 24; t++) {
    const socStart = soc;
    let ch = 0;
    let dis = 0;

    if (chargeHours.has(t) && soc < targetPeakSoc - EPS) {
      const remHours = [1, 2, 3, 4].filter((h) => h >= t).length;
      const desiredStored = (targetPeakSoc - soc) / remHours;
      const maxStoredByPower = pMax * etaC;
      const actualStored = Math.min(desiredStored, maxStoredByPower, targetPeakSoc - soc);
      ch = actualStored / etaC;
      soc += actualStored;
    } else if (dischargeHours.has(t) && soc > socMin + EPS) {
      const remHours = [17, 18, 19, 20].filter((h) => h >= t).length;
      const desiredStoredOut = (soc - socMin) / remHours;
      const maxAcDis = Math.min(pMax, Math.max(0, loadKw[t]));
      const maxStoredOut = maxAcDis / etaD;
      const actualStoredOut = Math.min(desiredStoredOut, maxStoredOut, soc - socMin);
      // Last discharge hour drains any remaining stored surplus to preserve cyclic SoC
      const finalStoredOut =
        t === 20 ? Math.min(soc - socMin, maxStoredOut) : actualStoredOut;
      dis = finalStoredOut * etaD;
      soc -= finalStoredOut;
    }

    if (Math.abs(soc - socMin) < 1e-7) soc = socMin;
    actions.push({
      chargeKw: ch,
      dischargeKw: dis,
      socStartKwh: socStart,
      socEndKwh: soc
    });
  }

  return evaluateDispatchSchedule(actions, pricesMwh, loadKw, params);
}

/**
 * Inner Exact 24-Hour Backward Bellman Dynamic Program for a fixed peak grid-import cap M.
 * Enforces cyclic conservation SoC(0) = SoC(24) = SoC_min, power limits, symmetric losses,
 * non-export G(t) >= 0, and G(t) <= M for all t in 0..23.
 */
function solveBellmanForPeakCap(pricesMwh, loadKw, E, pMax, etaC, etaD, d, peakCapM, socSteps) {
  const socMin = SOC_MIN_FRAC * E;
  const socMax = SOC_MAX_FRAC * E;
  const usable = socMax - socMin;
  const nStates = socSteps + 1;
  const stepKwh = usable / socSteps;

  // Quick infeasibility screen before running DP
  const maxStepDisAc = Math.min(pMax, usable * etaD);
  for (let t = 0; t < 24; t++) {
    if (loadKw[t] - maxStepDisAc > peakCapM + EPS) {
      return null;
    }
  }

  const INF = 1e18;
  // dpNext[s] = min energy+degradation cost from hour t+1..23 starting at state s
  let dpNext = new Float64Array(nStates).fill(INF);
  dpNext[0] = 0; // Terminal constraint: SoC(24) == SoC_min (state 0)

  // policy[t * nStates + s] = chosen next state sNext
  const policy = new Int16Array(24 * nStates);

  // Max integer state jump per hour for charge and discharge
  const maxChargeSteps = Math.min(socSteps, Math.floor((pMax * etaC + EPS) / stepKwh));
  const maxDisSteps = Math.min(socSteps, Math.floor((pMax / etaD + EPS) / stepKwh));

  for (let t = 23; t >= 0; t--) {
    const dpCurr = new Float64Array(nStates).fill(INF);
    const priceKwh = pricesMwh[t] / 1000;
    const load = Math.max(0, loadKw[t]);
    const rowOffset = t * nStates;

    // Peak-cap and non-export bounds on integer state transitions (deltaSteps = sNext - s)
    // Charging (deltaSteps > 0): P_ch = deltaSteps * stepKwh / etaC <= min(pMax, peakCapM - load)
    const maxGridHeadroom = peakCapM - load;
    const maxChKwhGrid = maxGridHeadroom >= -EPS ? Math.max(0, maxGridHeadroom) : -1;
    const allowedChSteps =
      maxChKwhGrid < 0
        ? -1
        : Math.min(maxChargeSteps, Math.floor((maxChKwhGrid * etaC + EPS) / stepKwh));

    // Discharging (deltaSteps < 0, k = -deltaSteps > 0):
    // P_dis = k * stepKwh * etaD must satisfy:
    //   P_dis <= min(pMax, load)  AND  load - P_dis <= peakCapM => P_dis >= load - peakCapM
    const minDisAc = Math.max(0, load - peakCapM);
    const maxDisAc = Math.min(pMax, load);
    if (minDisAc > maxDisAc + EPS) {
      return null; // Strictly infeasible at hour t for this peakCapM
    }
    const minDisSteps = minDisAc <= EPS ? 0 : Math.ceil((minDisAc - EPS) / (stepKwh * etaD));
    const allowedDisSteps = Math.min(
      maxDisSteps,
      Math.floor((maxDisAc + EPS) / (stepKwh * etaD))
    );
    if (minDisSteps > allowedDisSteps) {
      return null;
    }

    for (let s = 0; s < nStates; s++) {
      let bestCost = INF;
      let bestNext = -1;

      const sLow = Math.max(0, s - allowedDisSteps);
      const sHigh =
        minDisSteps > 0
          ? s - minDisSteps
          : allowedChSteps >= 0
            ? Math.min(nStates - 1, s + allowedChSteps)
            : s;

      for (let sNext = sLow; sNext <= sHigh; sNext++) {
        const fut = dpNext[sNext];
        if (fut >= INF * 0.5) continue;

        const diff = sNext - s;
        let stepCost;
        if (diff > 0) {
          const ch = (diff * stepKwh) / etaC;
          stepCost = priceKwh * (load + ch);
        } else if (diff < 0) {
          const dis = (-diff * stepKwh) * etaD;
          stepCost = priceKwh * (load - dis) + d * dis;
        } else {
          stepCost = priceKwh * load;
        }

        const total = stepCost + fut;
        // Strict tie-break favoring zero churn (diff === 0) on equal cost
        if (total < bestCost - 1e-11 || (Math.abs(total - bestCost) <= 1e-11 && diff === 0)) {
          bestCost = total;
          bestNext = sNext;
        }
      }

      dpCurr[s] = bestCost;
      policy[rowOffset + s] = bestNext;
    }

    dpNext = dpCurr;
  }

  if (dpNext[0] >= INF * 0.5) {
    return null;
  }

  // Reconstruct optimal 24h trajectory starting from state 0 (SoC_min)
  const actions = new Array(24);
  let s = 0;
  for (let t = 0; t < 24; t++) {
    const sNext = policy[t * nStates + s];
    const diff = sNext - s;
    const ch = diff > 0 ? (diff * stepKwh) / etaC : 0;
    const dis = diff < 0 ? (-diff * stepKwh) * etaD : 0;
    actions[t] = {
      chargeKw: ch,
      dischargeKw: dis,
      socStartKwh: socMin + s * stepKwh,
      socEndKwh: socMin + sNext * stepKwh
    };
    s = sNext;
  }

  return actions;
}

/**
 * Exact Joint Optimizer: Sweeps candidate peak-demand caps M and invokes
 * exact Backward Bellman DP for each M to minimize total daily cost
 * (spot energy + degradation + prorated monthly demand charge).
 */
export function solveOptimalDispatch(params, options = {}) {
  const { pricesMwh, loadKw } = params;
  const E = sanitizePositive(params.capacityKwh, 0);
  const gamma = sanitizePositive(params.demandChargeEurPerKwMonth, 12);

  if (E <= EPS) {
    return buildZeroCapacityResult(pricesMwh, loadKw, gamma);
  }

  const cRate = Math.max(0.05, sanitizePositive(params.cRate, 0.5));
  const etaRt = Math.min(1.0, Math.max(0.5, params.efficiency ?? 0.88));
  const etaC = Math.sqrt(etaRt);
  const etaD = Math.sqrt(etaRt);
  const d = sanitizePositive(params.degradationEurPerKwh, 0.025);
  const pMax = E * cRate;
  const socSteps = options.socSteps ?? 40;
  const capStepKw = options.capStepKw ?? 4;

  let loadMax = 0;
  let loadSum = 0;
  for (let t = 0; t < 24; t++) {
    const l = Math.max(0, loadKw[t]);
    loadSum += l;
    if (l > loadMax) loadMax = l;
  }
  const avgLoad = loadSum / 24;
  const usable = (SOC_MAX_FRAC - SOC_MIN_FRAC) * E;
  const minFeasibleCap = Math.max(avgLoad, loadMax - Math.min(pMax, usable * etaD));

  // Build candidate peak caps across [minFeasibleCap, loadMax + pMax] so both
  // evening peak shaving (M <= loadMax) and smoothed charging caps (M > loadMax)
  // are jointly optimized whenever gamma > 0.
  const caps = new Set([loadMax, loadMax + pMax]);
  if (gamma > EPS) {
    for (let m = Math.ceil(minFeasibleCap); m < loadMax; m += capStepKw) {
      caps.add(m);
    }
    caps.add(minFeasibleCap);
    const aboveStep = Math.max(capStepKw, Math.ceil(pMax / 16));
    for (let m = loadMax + aboveStep; m < loadMax + pMax; m += aboveStep) {
      caps.add(m);
    }
  }

  let bestResult = null;
  const sortedCaps = Array.from(caps).sort((a, b) => a - b);

  for (const capM of sortedCaps) {
    const actions = solveBellmanForPeakCap(
      pricesMwh,
      loadKw,
      E,
      pMax,
      etaC,
      etaD,
      d,
      capM,
      socSteps
    );
    if (!actions) continue;
    const candidate = evaluateDispatchSchedule(actions, pricesMwh, loadKw, params);
    if (
      !bestResult ||
      candidate.totalDailyCostEur < bestResult.totalDailyCostEur - 1e-9 ||
      (Math.abs(candidate.totalDailyCostEur - bestResult.totalDailyCostEur) <= 1e-9 &&
        candidate.totalDischargedKwh < bestResult.totalDischargedKwh)
    ) {
      bestResult = candidate;
    }
  }

  // Fallback to zero-action schedule if numerical edge case leaves no feasible cap
  if (!bestResult) {
    return buildZeroCapacityResult(pricesMwh, loadKw, gamma);
  }

  return bestResult;
}

/**
 * Closed-Form / Time-Relaxed LP Analytical Upper Bound on Total Daily Savings (EUR/day).
 *
 * Theorem (Exact Relaxation Bound):
 *   1. Dropping chronological SoC trajectory constraints while preserving power limits
 *      (0 <= P_ch(t) <= P_max, 0 <= P_dis(t) <= min(P_max, L(t))) and cyclic conservation
 *      (sum eta_c * P_ch(t) == sum P_dis(t) / eta_d) yields a 1D transportation LP whose
 *      exact global maximum matches the lowest-price charge hours to the highest-price
 *      discharge hours until marginal arbitrage profit (c_high - c_low / eta_rt - d) <= 0.
 *   2. Since total grid import sum(G_t) >= sum(L_t), peak import M >= avg(L) and
 *      M >= L_max - min(P_max, 0.80 * E * sqrt(eta_rt)), bounding peak-demand savings.
 *   3. Sum of both relaxed optima is a provable upper bound on any feasible cyclic schedule.
 */
export function computeAnalyticalUpperBound(params) {
  const { pricesMwh, loadKw } = params;
  const E = sanitizePositive(params.capacityKwh, 0);
  const gamma = sanitizePositive(params.demandChargeEurPerKwMonth, 12);
  if (E <= EPS) {
    return {
      maxEnergyArbitrageEur: 0,
      maxDemandSavingEur: 0,
      maxTotalDailySavingEur: 0,
      maxPeakShaveKw: 0,
      maxThroughputKwh: 0
    };
  }

  const cRate = Math.max(0.05, sanitizePositive(params.cRate, 0.5));
  const etaRt = Math.min(1.0, Math.max(0.5, params.efficiency ?? 0.88));
  const etaC = Math.sqrt(etaRt);
  const etaD = Math.sqrt(etaRt);
  const d = sanitizePositive(params.degradationEurPerKwh, 0.025);
  const pMax = E * cRate;
  const usable = (SOC_MAX_FRAC - SOC_MIN_FRAC) * E;

  let loadMax = 0;
  let loadSum = 0;
  const chargeSlots = [];
  const dischargeSlots = [];

  for (let t = 0; t < 24; t++) {
    const c = pricesMwh[t] / 1000;
    const l = Math.max(0, loadKw[t]);
    if (l > loadMax) loadMax = l;
    loadSum += l;
    chargeSlots.push({ c, remStored: pMax * etaC });
    dischargeSlots.push({ c, remStored: Math.min(pMax, l) / etaD });
  }

  chargeSlots.sort((a, b) => a.c - b.c);
  dischargeSlots.sort((a, b) => b.c - a.c);

  let i = 0;
  let j = 0;
  let maxEnergyArbitrageEur = 0;
  let maxThroughputKwh = 0;

  while (i < chargeSlots.length && j < dischargeSlots.length) {
    const unitMarginPerAcDis = dischargeSlots[j].c - chargeSlots[i].c / etaRt - d;
    if (unitMarginPerAcDis <= 0) break;
    const matchedStored = Math.min(chargeSlots[i].remStored, dischargeSlots[j].remStored);
    const acDis = matchedStored * etaD;
    maxEnergyArbitrageEur += acDis * unitMarginPerAcDis;
    maxThroughputKwh += acDis;
    chargeSlots[i].remStored -= matchedStored;
    dischargeSlots[j].remStored -= matchedStored;
    if (chargeSlots[i].remStored <= EPS) i++;
    if (dischargeSlots[j].remStored <= EPS) j++;
  }

  const avgLoad = loadSum / 24;
  const maxPeakShaveKw = Math.max(0, Math.min(pMax, usable * etaD, loadMax - avgLoad));
  const maxDemandSavingEur = DEMAND_DAILY_FACTOR * gamma * maxPeakShaveKw;

  return {
    maxEnergyArbitrageEur,
    maxDemandSavingEur,
    maxTotalDailySavingEur: maxEnergyArbitrageEur + maxDemandSavingEur,
    maxPeakShaveKw,
    maxThroughputKwh
  };
}
