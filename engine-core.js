/**
 * engine-core.js — чистая логика фронтенда YachtElec (без DOM).
 *
 * Правило проекта: единственный источник чисел — расчётное дерево бэкенда
 * (POST /api/config). Здесь только отображение, сопоставление и клиентские
 * проверки-дубликаты правил B1, чтобы предупреждать до ответа сервера.
 *
 * Работает и в браузере (window.YE_CORE), и в node (module.exports) — поэтому
 * логику можно проверять без браузера: node tests/core.test.js
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.YE_CORE = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };
  var SEVERITY_RANK = { ok: 0, info: 1, warning: 2, critical: 3 };
  var SCENARIO_NAMES = {
    with_all: "Все источники",
    solar_only: "Только солнце",
    generator_only: "Только генератор",
    wind_only: "Только ветер",
  };
  var SCENARIO_ORDER = ["with_all", "solar_only", "generator_only", "wind_only"];
  var FUSE_MARGIN = 1.1;
  var DROP_LIMIT_PCT = 3;
  var NAV_DROP_LIMIT_PCT = 2;

  function fmtNum(v, nd) {
    if (v === null || v === undefined || v === "") return "—";
    var n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return nd === null || nd === undefined ? String(n) : n.toFixed(nd);
  }

  function toNum(v, d) {
    var n = parseFloat(v);
    return Number.isFinite(n) ? n : (d === undefined ? 0 : d);
  }

  function activeConsumers(consumers) {
    return (consumers || []).filter(function (c) { return c && c.active; });
  }

  function sortRisks(risks) {
    return (risks || []).slice().sort(function (a, b) {
      var ra = SEVERITY_ORDER[a && a.severity];
      var rb = SEVERITY_ORDER[b && b.severity];
      return (ra === undefined ? 9 : ra) - (rb === undefined ? 9 : rb);
    });
  }

  function riskCounts(risks) {
    var out = { critical: 0, warning: 0, info: 0 };
    (risks || []).forEach(function (r) {
      if (r && out[r.severity] !== undefined) out[r.severity] += 1;
    });
    return out;
  }

  function generationForScenario(calc, id) {
    var gen = (calc && calc.generation_ah_day) || {};
    if (id === "solar_only") return gen.solar;
    if (id === "generator_only") return gen.generator;
    if (id === "wind_only") return gen.wind;
    return gen.total;
  }

  function scenarioSummary(calc, id) {
    var sc = null;
    ((calc && calc.scenarios) || []).forEach(function (s) {
      if (s && s.id === id) sc = s;
    });
    var auto = (calc && calc.autonomy_hours) || {};
    var generation = sc ? sc.generation_ah : generationForScenario(calc, id);
    var consumption = sc ? sc.consumption_ah : (calc && calc.demand_ah_day && calc.demand_ah_day.total);
    var balance = sc ? sc.balance_ah : (generation != null && consumption != null ? generation - consumption : null);
    return {
      id: id,
      name: SCENARIO_NAMES[id] || id,
      generation_ah: generation,
      consumption_ah: consumption,
      balance_ah: balance,
      autonomy: {
        essential: auto.essential,
        important: auto.essential_plus_important,
        all: auto.comfort,
      },
    };
  }

  function scenarioList(calc) {
    return SCENARIO_ORDER.map(function (id) { return scenarioSummary(calc, id); });
  }

  /** Строки таблицы цепей: i-й активный потребитель ↔ i-я цепь дерева. */
  function tableNumbers(calc, consumers) {
    var active = activeConsumers(consumers);
    var tree = (calc && calc.consumers) || [];
    return active.map(function (ui, i) {
      var t = tree[i];
      if (!t) return { id: ui.id, tree: false };
      var wire = t.wire || {};
      var fuse = t.fuse || {};
      return {
        id: ui.id,
        tree: true,
        name: t.name,
        work_a: t.current_a,
        peak_a: t.peak_current_a,
        is_motor: t.is_motor === true,
        fuse_a: fuse.a,
        rule: fuse.rule,
        mm2: wire.standard_mm2,
        rating_a: wire.cable_rating_a,
        length_m: wire.length_m,
        drop_v: wire.voltage_drop_v,
        drop_pct: wire.voltage_drop_pct,
      };
    });
  }

  function inverterRow(calc) {
    var inv = calc && calc.inverter;
    if (!inv) return null;
    return {
      name: "Инвертор → шина DC",
      peak_w: inv.ac_peak_w,
      bus_a: inv.bus_current_a,
      fuse_a: inv.fuse_a,
      mm2: inv.cable_mm2,
      rating_a: inv.cable_rating_a,
      length_m: inv.length_m,
    };
  }

  function makeRisk(severity, code, subject, message) {
    return { severity: severity, code: code, subject: subject, message: message, source: "client" };
  }

  /** Дубликат правил B1 на клиенте: те же условия, но по дереву и с объяснением. */
  function clientChecks(calc, consumers) {
    if (!calc || !calc.consumers) return [];
    var out = [];
    var active = activeConsumers(consumers);
    calc.consumers.forEach(function (t, i) {
      var ui = active[i] || {};
      var name = t.name || ui.name || "цепь";
      var wire = t.wire || {};
      var fuse = t.fuse || {};

      if (wire.length_m === null || wire.length_m === undefined || Number(wire.length_m) <= 0) {
        out.push(makeRisk("warning", "CABLE_LENGTH_MISSING", name,
          "«" + name + "»: длина кабеля не задана — предохранитель и сечение не рассчитаны. " +
          "Укажите длину на схеме или в таблице."));
      }

      if (fuse.a !== null && fuse.a !== undefined && wire.cable_rating_a !== null && wire.cable_rating_a !== undefined &&
          Number(fuse.a) > Number(wire.cable_rating_a)) {
        out.push(makeRisk("critical", "FUSE_ABOVE_CABLE_RATING", name,
          "«" + name + "»: F " + fmtNum(fuse.a, 0) + " А выше допуска кабеля " + fmtNum(wire.cable_rating_a, 0) +
          " А — кабель остаётся без защиты."));
      }

      if (fuse.a !== null && fuse.a !== undefined && t.peak_current_a !== null && t.peak_current_a !== undefined &&
          Number(fuse.a) + 1e-9 < Number(t.peak_current_a) * FUSE_MARGIN) {
        out.push(makeRisk("critical", "FUSE_BELOW_STARTUP", name,
          "«" + name + "»: F " + fmtNum(fuse.a, 0) + " А меньше 1,1×I_пик (" +
          fmtNum(Number(t.peak_current_a) * FUSE_MARGIN, 1) + " А) — сработает при пуске."));
      }

      if (wire.voltage_drop_pct !== null && wire.voltage_drop_pct !== undefined) {
        var nav = /навиг|gps|плоттер|ais|эхолот|радио|vhf/i.test(name);
        var limit = nav ? NAV_DROP_LIMIT_PCT : DROP_LIMIT_PCT;
        if (Number(wire.voltage_drop_pct) > limit) {
          out.push(makeRisk("warning", "VOLTAGE_DROP_EXCEEDED", name,
            "«" + name + "»: падение " + fmtNum(wire.voltage_drop_pct, 1) + "% больше " + limit + "%" +
            (nav ? " (жёсткий лимит для навигации)" : "") + " — увеличьте сечение."));
        }
      }

      if (ui.load === "motor" && t.is_motor !== true) {
        out.push(makeRisk("warning", "MOTOR_RULE_MISMATCH", name,
          "«" + name + "»: в форме помечен как мотор, но в расчёт пришёл без пускового ×3."));
      }
      if (ui.load !== "motor" && t.is_motor === true && ui.load !== undefined) {
        out.push(makeRisk("warning", "MOTOR_RULE_MISMATCH", name,
          "«" + name + "»: сервер считает цепь моторной (пик ×3), в форме выбран другой тип нагрузки."));
      }
    });
    return out;
  }

  /** Склейка рисков движка и клиентских: без дублей, critical → warning → info. */
  function mergeRisks(backend, client, consumers) {
    var out = [];
    var seen = {};
    function key(r) {
      var cid = consumers ? riskConsumerId(r, consumers) : null;
      if (cid !== null) return String(r.code) + "|c" + cid;
      return String(r.code) + "|s|" + String(r.subject || "");
    }
    (backend || []).forEach(function (r) {
      if (!r) return;
      var k = key(r);
      if (seen[k]) return;
      seen[k] = true;
      out.push(Object.assign({ source: "engine" }, r));
    });
    (client || []).forEach(function (r) {
      if (!r) return;
      var k = key(r);
      if (seen[k]) return;
      seen[k] = true;
      out.push(Object.assign({ source: "client" }, r));
    });
    return sortRisks(out);
  }

  /** К какому потребителю относится риск: subject «cN» или имя в сообщении. */
  function riskConsumerId(risk, consumers) {
    var active = activeConsumers(consumers);
    var m = /^c(\d+)$/.exec(String((risk && risk.subject) || ""));
    if (m) {
      var c = active[Number(m[1])];
      if (c) return c.id;
    }
    var msg = String((risk && risk.message) || "");
    for (var i = 0; i < active.length; i++) {
      if (active[i].name && msg.indexOf(active[i].name) !== -1) return active[i].id;
    }
    return null;
  }

  function riskLevelForConsumer(id, risks, consumers) {
    var level = "ok";
    (risks || []).forEach(function (r) {
      if (riskConsumerId(r, consumers) !== id) return;
      if (r.severity === "critical") level = "critical";
      else if (r.severity === "warning" && SEVERITY_RANK[level] < SEVERITY_RANK.warning) level = "warning";
    });
    return level;
  }

  /**
   * Payload для POST /api/config из состояния формы.
   * state = {sys, series, inputs:{id: value}, consumers:[...], meta:{...}}
   */
  function payloadFromState(state) {
    var s = state || {};
    var inp = s.inputs || {};
    var sys = toNum(s.sys, 12) || 12;
    var series = Math.max(1, toNum(s.series, 1));
    var consumers = activeConsumers(s.consumers).map(function (c) {
      var len = c.len;
      var hasLen = !(len === null || len === undefined || len === "");
      return {
        name: String(c.name || "Потребитель"),
        power: toNum(c.power, 0),
        qty: Math.max(1, toNum(c.qty, 1)),
        hours: toNum(c.hours, 0),
        voltage: toNum(c.v, sys),
        load: c.load || "resistive",
        is_motor: c.load === "motor",
        priority: c.priority || "comfort",
        category: c.cat || "other",
        cable_len_m: hasLen ? toNum(len, 0) : null,
        active: true,
      };
    });
    return {
      sys_voltage: sys * series,
      battery: {
        capacity_ah: toNum(inp["bat-cap"], 0),
        count: Math.max(1, toNum(inp["bat-qty"], 1)),
        type: inp["bat-type"] || "gel",
        series: series,
      },
      solar: {
        watts: toNum(inp["sol-w"], 0),
        count: Math.max(1, toNum(inp["sol-n"], 1)),
        hours: toNum(inp["sol-h"], 0),
        mppt_eff: toNum(inp["sol-mppt"], 0.97),
      },
      wind: { watts: toNum(inp["wind-w"], 0), factor: toNum(inp["wind-sp"], 0.3) },
      generator: { kva: toNum(inp["gen-kva"], 0), hours: toNum(inp["gen-h"], 0), eff: toNum(inp["gen-eff"], 0.85) },
      shore_amps: toNum(inp["shore-a"], 0),
      consumers: consumers,
      meta: s.meta || {},
    };
  }

  /** Длина из положения ноды на схеме: 1 px = 0.02 м, шаг 0.5 м. */
  function lengthFromX(x, busX) {
    var m = (Number(x) - Number(busX)) * 0.02;
    if (!Number.isFinite(m) || m < 0.5) return 0.5;
    return Math.round(m * 2) / 2;
  }

  function xFromLength(len, busX) {
    return Number(busX) + Math.max(0.5, toNum(len, 0.5)) / 0.02;
  }

  /** Риски конкретного сценария — для подсветки чипа. */
  function scenarioHasRisk(id, risks) {
    return (risks || []).some(function (r) {
      return r && r.subject === id && (r.severity === "critical" || r.severity === "warning");
    });
  }

  return {
    SEVERITY_ORDER: SEVERITY_ORDER,
    SCENARIO_NAMES: SCENARIO_NAMES,
    SCENARIO_ORDER: SCENARIO_ORDER,
    FUSE_MARGIN: FUSE_MARGIN,
    DROP_LIMIT_PCT: DROP_LIMIT_PCT,
    NAV_DROP_LIMIT_PCT: NAV_DROP_LIMIT_PCT,
    fmtNum: fmtNum,
    toNum: toNum,
    activeConsumers: activeConsumers,
    sortRisks: sortRisks,
    riskCounts: riskCounts,
    scenarioSummary: scenarioSummary,
    scenarioList: scenarioList,
    scenarioHasRisk: scenarioHasRisk,
    tableNumbers: tableNumbers,
    inverterRow: inverterRow,
    clientChecks: clientChecks,
    mergeRisks: mergeRisks,
    riskConsumerId: riskConsumerId,
    riskLevelForConsumer: riskLevelForConsumer,
    payloadFromState: payloadFromState,
    lengthFromX: lengthFromX,
    xFromLength: xFromLength,
  };
});
