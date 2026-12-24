// tests/core.test.js — чистая логика фронтенда без браузера: node tests/core.test.js
"use strict";

const assert = require("assert");
const core = require("../engine-core.js");

const CALC = {
  schema_version: "1.0",
  sys_voltage: 12,
  bus: { peak_current_a: 148.2, avg_current_a: 9.48 },
  battery: { capacity_ah: 400, usable_ah: 320, depth_of_discharge: 0.8, type: "lifepo4" },
  generation_ah_day: { solar: 161.7, wind: 0, generator: 177.1, total: 338.8 },
  demand_ah_day: { dc: 138.0, ac_via_inverter: 89.5, total: 227.5, avg_a: 9.48 },
  autonomy_hours: { essential: 118.8, essential_plus_important: 55.7, comfort: 33.8 },
  scenarios: [
    { id: "with_all", generation_ah: 338.8, consumption_ah: 227.5, balance_ah: 111.3 },
    { id: "solar_only", generation_ah: 161.7, consumption_ah: 227.5, balance_ah: -65.8 },
    { id: "generator_only", generation_ah: 177.1, consumption_ah: 227.5, balance_ah: -50.4 },
  ],
  inverter: { ac_peak_w: 1565, bus_current_a: 148.2, cable_mm2: 50, cable_rating_a: 250, fuse_a: 175, length_m: 2.0 },
  consumers: [
    { name: "Трюмная помпа", current_a: 10, peak_current_a: 30, is_motor: true,
      fuse: { a: 40, rule: "peak_x3" },
      wire: { length_m: 5, standard_mm2: 6, cable_rating_a: 42, voltage_drop_v: 0.29, voltage_drop_pct: 2.43 } },
    { name: "GPS/Плоттер", current_a: 2.08, peak_current_a: 2.08, is_motor: false,
      fuse: { a: 5, rule: "working" },
      wire: { length_m: null, standard_mm2: null, cable_rating_a: null, voltage_drop_v: null, voltage_drop_pct: null } },
    { name: "Плита 220В", current_a: 30, peak_current_a: 30, is_motor: false,
      fuse: { a: 50, rule: "working" },
      wire: { length_m: 8, standard_mm2: 6, cable_rating_a: 42, voltage_drop_v: 1.6, voltage_drop_pct: 13.3 } },
    { name: "Якорная лебёдка", current_a: 80, peak_current_a: 240, is_motor: true,
      fuse: { a: 200, rule: "peak_x3" },
      wire: { length_m: 6, standard_mm2: 35, cable_rating_a: 135, voltage_drop_v: 0.9, voltage_drop_pct: 7.1 } },
  ],
};

const UI = [
  { id: 1, name: "Трюмная помпа", active: true, load: "motor" },
  { id: 2, name: "GPS/Плоттер", active: true, load: "resistive" },
  { id: 3, name: "Плита 220В", active: true, load: "resistive" },
  { id: 4, name: "Якорная лебёдка", active: true, load: "motor" },
  { id: 5, name: "Выключенный", active: false, load: "motor" },
];

function byCode(risks, code) {
  return risks.filter(function (r) { return r.code === code; });
}

function testFmt() {
  assert.strictEqual(core.fmtNum(148.2, 1), "148.2");
  assert.strictEqual(core.fmtNum(40, 0), "40");
  assert.strictEqual(core.fmtNum(null), "—");
  assert.strictEqual(core.fmtNum("abc"), "—");
  assert.strictEqual(core.fmtNum(0, 0), "0");
}

function testPayload() {
  const state = {
    sys: 12, series: 2,
    inputs: {
      "bat-cap": "100", "bat-qty": "2", "bat-type": "lifepo4",
      "sol-w": "200", "sol-n": "2", "sol-h": "5", "sol-mppt": "0.97",
      "wind-w": "300", "wind-sp": "0.3",
      "gen-kva": "3.5", "gen-h": "2", "gen-eff": "0.85",
      "shore-a": "16",
    },
    consumers: [
      { id: 1, name: "Помпа", power: 120, qty: 1, hours: 0.5, v: 12, load: "motor", priority: "essential", cat: "bilge", len: 5, active: true },
      { id: 2, name: "Без длины", power: 20, qty: 1, hours: 2, v: 12, load: "resistive", priority: "comfort", cat: "other", len: "", active: true },
      { id: 3, name: "Нет поля", power: 10, qty: 0, hours: 1, v: 12, load: "resistive", priority: "comfort", cat: "other", active: true },
      { id: 4, name: "Выключен", power: 999, qty: 1, hours: 1, v: 12, load: "motor", active: false },
    ],
    meta: { vessel: "Аркона", audience: "captain" },
  };
  const p = core.payloadFromState(state);
  assert.strictEqual(p.sys_voltage, 24, "series умножает напряжение банка");
  assert.strictEqual(p.battery.capacity_ah, 100);
  assert.strictEqual(p.battery.count, 2);
  assert.strictEqual(p.consumers.length, 3, "выключенные не уходят");
  assert.strictEqual(p.consumers[0].is_motor, true);
  assert.strictEqual(p.consumers[0].cable_len_m, 5);
  assert.strictEqual(p.consumers[1].cable_len_m, null, "пустая длина = нет длины");
  assert.strictEqual(p.consumers[2].cable_len_m, null);
  assert.strictEqual(p.consumers[2].qty, 1, "qty не меньше 1");
  assert.strictEqual(p.meta.audience, "captain");
  assert.strictEqual(p.solar.watts, 200);
  assert.strictEqual(p.generator.kva, 3.5);
}

function testScenarios() {
  const all = core.scenarioSummary(CALC, "with_all");
  assert.strictEqual(all.name, "Все источники");
  assert.strictEqual(all.generation_ah, 338.8);
  assert.strictEqual(all.balance_ah, 111.3);
  assert.strictEqual(all.autonomy.important, 55.7);

  const solar = core.scenarioSummary(CALC, "solar_only");
  assert.strictEqual(solar.balance_ah, -65.8);
  assert.strictEqual(solar.name, "Только солнце");

  const list = core.scenarioList(CALC);
  assert.deepStrictEqual(list.map(s => s.id), ["with_all", "solar_only", "generator_only", "wind_only"]);
  assert.strictEqual(list[3].name, "Только ветер");
  assert.strictEqual(list[3].generation_ah, 0, "ветра нет — честный ноль");

  assert.strictEqual(core.scenarioHasRisk("solar_only", [
    { subject: "solar_only", severity: "warning", code: "NEGATIVE_BALANCE" },
  ]), true);
  assert.strictEqual(core.scenarioHasRisk("with_all", [
    { subject: "solar_only", severity: "warning", code: "NEGATIVE_BALANCE" },
  ]), false);
}

function testTableNumbers() {
  const rows = core.tableNumbers(CALC, UI);
  assert.strictEqual(rows.length, 4, "только активные");
  assert.strictEqual(rows[0].id, 1);
  assert.strictEqual(rows[0].fuse_a, 40);
  assert.strictEqual(rows[0].rule, "peak_x3");
  assert.strictEqual(rows[0].drop_pct, 2.43);
  assert.strictEqual(rows[1].length_m, null);
  assert.strictEqual(rows[3].peak_a, 240);

  const truncated = core.tableNumbers({ consumers: [] }, UI);
  assert.strictEqual(truncated[0].tree, false, "без дерева не выдумываем числа");
}

function testInverterRow() {
  const row = core.inverterRow(CALC);
  assert.strictEqual(row.bus_a, 148.2);
  assert.strictEqual(row.fuse_a, 175);
  assert.strictEqual(row.mm2, 50);
  assert.strictEqual(row.length_m, 2);
  assert.strictEqual(core.inverterRow({}), null);
}

function testClientChecks() {
  const risks = core.clientChecks(CALC, UI);

  const missing = byCode(risks, "CABLE_LENGTH_MISSING");
  assert.strictEqual(missing.length, 1);
  assert.strictEqual(missing[0].subject, "GPS/Плоттер");
  assert.strictEqual(missing[0].severity, "warning");
  assert.ok(missing[0].message.indexOf("Укажите длину") !== -1);

  const above = byCode(risks, "FUSE_ABOVE_CABLE_RATING");
  assert.strictEqual(above.length, 2, "плита 50>42 и лебёдка 200>135");
  assert.strictEqual(above[0].severity, "critical");

  const below = byCode(risks, "FUSE_BELOW_STARTUP");
  assert.strictEqual(below.length, 1, "только лебёдка: 200 < 1.1×240");
  assert.strictEqual(below[0].subject, "Якорная лебёдка");

  const drop = byCode(risks, "VOLTAGE_DROP_EXCEEDED");
  assert.strictEqual(drop.length, 2, "плита 13.3% и лебёдка 7.1%");
  assert.ok(drop.some(r => r.message.indexOf("увеличьте сечение") !== -1));

  // помпа в норме — по ней не должно быть замечаний
  assert.ok(!risks.some(r => r.subject === "Трюмная помпа"), risks.map(r => r.code + ":" + r.subject));
}

function testMotorMismatch() {
  const calc = {
    consumers: [{ name: "Помпа", is_motor: false, fuse: {}, wire: {} }],
  };
  const ui = [{ id: 7, name: "Помпа", active: true, load: "motor" }];
  const risks = core.clientChecks(calc, ui);
  assert.ok(risks.some(r => r.code === "MOTOR_RULE_MISMATCH"));
}

function testMergeAndSort() {
  const backend = [
    { code: "NEGATIVE_BALANCE", severity: "warning", subject: "solar_only", message: "..." },
    { code: "CABLE_LENGTH_MISSING", severity: "info", subject: "x", message: "..." },
  ];
  const client = [
    { code: "FUSE_ABOVE_CABLE_RATING", severity: "critical", subject: "Плита", message: "..." },
    { code: "NEGATIVE_BALANCE", severity: "warning", subject: "solar_only", message: "..." },
  ];
  const merged = core.mergeRisks(backend, client);
  assert.strictEqual(merged.length, 3, "дубль NEGATIVE_BALANCE выброшен");
  assert.strictEqual(merged[0].code, "FUSE_ABOVE_CABLE_RATING", "critical первым");
  assert.strictEqual(merged[0].source, "client");
  assert.strictEqual(merged[1].source, "engine");

  const counts = core.riskCounts(merged);
  assert.deepStrictEqual(counts, { critical: 1, warning: 1, info: 1 });
}

function testMergeByConsumer() {
  const backend = [{
    code: "CABLE_LENGTH_MISSING", severity: "warning", subject: "c1",
    message: "Потребитель GPS/Плоттер: длина кабеля не задана",
  }];
  const client = [{
    code: "CABLE_LENGTH_MISSING", severity: "warning", subject: "GPS/Плоттер",
    message: "«GPS/Плоттер»: длина кабеля не задана — укажите длину",
  }];
  const merged = core.mergeRisks(backend, client, UI);
  assert.strictEqual(merged.length, 1, "риск движка и клиента — один и тот же");
  assert.strictEqual(merged[0].source, "engine", "показываем версию движка");
}

function testRiskSubject() {
  assert.strictEqual(core.riskConsumerId({ subject: "c1", message: "" }, UI), 2);
  assert.strictEqual(core.riskConsumerId({ subject: "solar_only", message: "" }, UI), null);
  assert.strictEqual(core.riskConsumerId({ subject: "", message: "Потребитель Трюмная помпа (120 Вт)" }, UI), 1);

  assert.strictEqual(core.riskLevelForConsumer(1, [
    { subject: "c0", severity: "warning", message: "" },
  ], UI), "warning");
  assert.strictEqual(core.riskLevelForConsumer(1, [
    { subject: "c0", severity: "warning", message: "" },
    { subject: "c0", severity: "critical", message: "" },
  ], UI), "critical");
  assert.strictEqual(core.riskLevelForConsumer(2, [
    { subject: "c0", severity: "critical", message: "" },
  ], UI), "ok");
}

function testSchemeLength() {
  assert.strictEqual(core.lengthFromX(270, 170), 2);
  assert.strictEqual(core.lengthFromX(170, 170), 0.5, "минимум 0.5 м");
  assert.strictEqual(core.lengthFromX(180.5, 170), 0.5);
  assert.strictEqual(core.xFromLength(5, 170), 420);
  assert.strictEqual(core.xFromLength(0.1, 170), 195, "минимум длины");
}

const TESTS = [
  ["fmtNum", testFmt],
  ["payloadFromState", testPayload],
  ["scenarios", testScenarios],
  ["tableNumbers", testTableNumbers],
  ["inverterRow", testInverterRow],
  ["clientChecks", testClientChecks],
  ["motor mismatch", testMotorMismatch],
  ["merge & sort risks", testMergeAndSort],
  ["merge risks by consumer", testMergeByConsumer],
  ["risk subject mapping", testRiskSubject],
  ["scheme length", testSchemeLength],
];

let passed = 0;
let failed = 0;
for (const [name, fn] of TESTS) {
  try {
    fn();
    console.log("  [OK]   " + name);
    passed++;
  } catch (e) {
    console.log("  [FAIL] " + name + ": " + e.message);
    failed++;
  }
}
console.log("\n=== " + passed + " passed, " + failed + " failed ===");
process.exit(failed ? 1 : 0);
