/**
 * VoltOpt — Formula-Safe CSV & Reproducible JSON Export Utilities.
 */

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value) {
  const raw = String(value ?? "");
  const safe = FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function scheduleToCsv(dispatchResult, scenarioLabel = "VoltOpt Paper Scenario") {
  const headers = [
    "Scenario",
    "Hour",
    "SpotPrice_EUR_MWh",
    "FacilityLoad_kW",
    "Charge_kW",
    "Discharge_kW",
    "GridImport_kW",
    "SoC_Start_kWh",
    "SoC_End_kWh",
    "SoC_End_Pct"
  ];
  const lines = [headers.join(",")];
  for (const h of dispatchResult.hourly) {
    lines.push(
      [
        sanitizeCsvCell(scenarioLabel),
        `${String(h.hour).padStart(2, "0")}:00`,
        h.priceMwh.toFixed(2),
        h.loadKw.toFixed(2),
        h.chargeKw.toFixed(2),
        h.dischargeKw.toFixed(2),
        h.gridImportKw.toFixed(2),
        h.socStartKwh.toFixed(2),
        h.socEndKwh.toFixed(2),
        h.socEndPct.toFixed(1)
      ].join(",")
    );
  }
  return lines.join("\n") + "\n";
}

export function buildReproJson(summary) {
  return JSON.stringify(
    {
      model: "VoltOpt Commercial BESS Optimization & NPV Decision Model",
      version: "1.0.0",
      reproducibility: {
        engine: "Zero-dependency ES6+ Bellman Dynamic Programming + Mulberry32 PRNG",
        command: "npm run reproduce"
      },
      ...summary
    },
    null,
    2
  );
}
