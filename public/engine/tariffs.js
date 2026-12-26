/**
 * Representative European Day-Ahead Spot Electricity Tariffs (EUR/MWh)
 * & Commercial/University Facility 24h Load Curves (kW).
 *
 * Profiles are stylized public-market archetypes anchored to 2024–2026
 * HUPX (Hungarian Power Exchange) and EPEX Spot hourly auction shapes
 * for deterministic, zero-paywall mathematical reproducibility.
 */

export const HOURS_24 = Object.freeze(Array.from({ length: 24 }, (_, h) => h));

export const TARIFF_PROFILES = Object.freeze({
  hupx_summer_duck: Object.freeze({
    id: "hupx_summer_duck",
    name: "HUPX / EPEX Summer Solar Duck Curve",
    shortName: "HUPX Summer Duck",
    sourceNote:
      "Representative Central European summer day-ahead spot archetype (midday PV trough 22–42 EUR/MWh; evening ramp 185–228 EUR/MWh) paired with a 250 kW campus/commercial load.",
    hours: HOURS_24,
    // 00:00 .. 23:00 (EUR/MWh)
    pricesMwh: Object.freeze([
      88, 76, 68, 64, 66, 78, 108, 146,
      152, 118, 68, 34, 22, 24, 38, 66,
      118, 174, 218, 228, 206, 168, 128, 102
    ]),
    // Commercial / university facility load (kW), peak 250 kW at 19:00
    loadKw: Object.freeze([
      92, 88, 86, 85, 88, 96, 118, 152,
      178, 186, 188, 184, 180, 182, 186, 192,
      206, 228, 246, 250, 232, 188, 142, 110
    ])
  }),
  epex_winter_peak: Object.freeze({
    id: "epex_winter_peak",
    name: "EPEX Winter Wind-Lull Double Peak",
    shortName: "EPEX Winter Peak",
    sourceNote:
      "Representative European winter day-ahead spot archetype (overnight trough 62–72 EUR/MWh; morning heating peak 164 EUR/MWh; evening peak 212 EUR/MWh).",
    hours: HOURS_24,
    pricesMwh: Object.freeze([
      78, 68, 62, 60, 64, 76, 114, 156,
      164, 152, 134, 122, 118, 116, 124, 144,
      178, 204, 212, 198, 172, 138, 108, 88
    ]),
    loadKw: Object.freeze([
      104, 98, 94, 92, 96, 108, 136, 182,
      214, 218, 206, 196, 192, 194, 200, 212,
      232, 248, 252, 236, 204, 168, 134, 114
    ])
  }),
  industrial_low_spread: Object.freeze({
    id: "industrial_low_spread",
    name: "Flat Industrial Low-Spread Tariff (PASS Regime)",
    shortName: "Industrial Low-Spread",
    sourceNote:
      "Representative compressed-spread industrial block tariff (78–114 EUR/MWh, 36 EUR/MWh spread) with steady 24h baseload — demonstrates where investment flips cleanly to PASS.",
    hours: HOURS_24,
    pricesMwh: Object.freeze([
      82, 80, 78, 78, 79, 82, 88, 96,
      102, 104, 102, 100, 99, 100, 102, 105,
      109, 114, 113, 108, 102, 95, 89, 85
    ]),
    loadKw: Object.freeze([
      152, 150, 148, 148, 150, 154, 160, 166,
      170, 172, 172, 170, 170, 172, 172, 174,
      176, 180, 182, 178, 170, 164, 158, 154
    ])
  })
});

export const PAPER_SCENARIO = Object.freeze({
  profileId: "hupx_summer_duck",
  capacityKwh: 400,
  cRate: 0.5,
  efficiency: 0.88,
  degradationEurPerKwh: 0.025,
  demandChargeEurPerKwMonth: 12,
  capexEurPerKwh: 260,
  omRatePct: 1.5,
  discountRatePct: 8.0,
  years: 10,
  annualFadePct: 2.0,
  spreadMultiplier: 1.0,
  forecastErrorPct: 15,
  seed: 20261227
});

/**
 * Scales hourly spot price deviations around the 24-hour mean while keeping
 * the mean energy price anchored and clamping all hourly prices >= 0 EUR/MWh.
 */
export function scalePrices(pricesMwh, spreadMultiplier = 1.0) {
  const mult = Number.isFinite(spreadMultiplier) ? Math.max(0, spreadMultiplier) : 1.0;
  const mean = pricesMwh.reduce((sum, p) => sum + p, 0) / pricesMwh.length;
  return pricesMwh.map((p) => {
    const scaled = mean + (p - mean) * mult;
    return scaled > 0 ? scaled : 0;
  });
}

export function getPriceSpreadMwh(pricesMwh) {
  let min = Infinity;
  let max = -Infinity;
  for (const p of pricesMwh) {
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return max - min;
}
