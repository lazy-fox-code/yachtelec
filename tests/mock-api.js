// tests/mock-api.js — локальный мок POST /api/config для DOM-прогона.
// Считает правдоподобное дерево прямо из payload, чтобы проверить обвязку UI
// без сети и без прод-ключа. Не является эталоном методики — эталон в бэкенде.
"use strict";

const http = require("http");

const FUSE_SERIES = [5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 125, 150, 200, 250, 300, 400];
const MM2 = [1, 1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95];
const RHO = 0.0175;
const INVERTER_EFF = 0.88;
const DOD = { lifepo4: 0.8, gel: 0.5, agm: 0.5, wet: 0.5 };

function nextUp(v, series) {
  return series.find((x) => x >= v) || series[series.length - 1];
}

function round(v, n) {
  const k = Math.pow(10, n);
  return Math.round(v * k) / k;
}

function wireFor(current, length, voltage) {
  if (length === null || length === undefined) {
    return { length_m: null, standard_mm2: null, cable_rating_a: null, voltage_drop_v: null, voltage_drop_pct: null, note: "" };
  }
  const peak = current;
  const fuse = nextUp(1.1 * peak, FUSE_SERIES);
  let chosen = null;
  for (const s of MM2) {
    const rating = round(s * 6, 0);
    const drop = (2 * RHO * Number(length) * peak) / s;
    const pct = (drop / Math.max(1, voltage)) * 100;
    if (rating >= fuse && pct <= 3) { chosen = { s, rating, drop, pct }; break; }
  }
  if (!chosen) {
    const s = MM2[MM2.length - 1];
    const drop = (2 * RHO * Number(length) * peak) / s;
    chosen = { s, rating: round(s * 6, 0), drop, pct: (drop / Math.max(1, voltage)) * 100 };
  }
  return {
    length_m: Number(length),
    standard_mm2: chosen.s,
    cable_rating_a: chosen.rating,
    voltage_drop_v: round(chosen.drop, 2),
    voltage_drop_pct: round(chosen.pct, 2),
    note: "",
  };
}

function buildCalc(p) {
  const sys = Number(p.sys_voltage) || 12;
  const bat = p.battery || {};
  const capacity = (Number(bat.capacity_ah) || 0) * (Number(bat.count) || 1);
  const dod = DOD[bat.type] || 0.5;
  const usable = capacity * dod;

  const consumers = [];
  const risks = [];
  let dcAh = 0, acWh = 0, essentialAh = 0, plusAh = 0, peakDc = 0;

  (p.consumers || []).forEach((c, i) => {
    const qty = Math.max(1, Number(c.qty) || 1);
    const voltage = Number(c.voltage) || sys;
    const current = voltage > 0 ? (Number(c.power) * qty) / voltage : 0;
    const peak = current * (c.is_motor === true ? 3 : 1);
    const ac = voltage >= 100;
    const wireInput = ac ? current : current;
    const wire = wireFor(peak, c.cable_len_m, voltage);
    const fuse = c.cable_len_m === null || c.cable_len_m === undefined
      ? { a: null, rule: c.is_motor ? "peak_x3" : "working" }
      : { a: nextUp(1.1 * peak, FUSE_SERIES), rule: c.is_motor ? "peak_x3" : "working" };
    const hours = Number(c.hours) || 0;

    const t = {
      name: c.name, power_w: round(Number(c.power) * qty, 1), voltage,
      current_a: round(current, 2), peak_current_a: round(peak, 2),
      hours, is_motor: c.is_motor === true,
      priority: c.priority || "comfort", category: c.category || "other",
      wire, fuse,
    };
    consumers.push(t);

    if (c.cable_len_m === null || c.cable_len_m === undefined) {
      risks.push({
        code: "CABLE_LENGTH_MISSING", severity: "warning", subject: "c" + i,
        message: "Потребитель " + c.name + ": длина кабеля не задана — F и сечение не рассчитаны.",
        expected: "длина трассы", actual: null,
      });
    }
    if (c.cable_len_m != null && fuse.a != null && wire.cable_rating_a != null && fuse.a > wire.cable_rating_a) {
      risks.push({
        code: "FUSE_ABOVE_CABLE_RATING", severity: "critical", subject: "c" + i,
        message: "Потребитель " + c.name + ": F выше допуска кабеля.", expected: "F <= rating", actual: fuse.a,
      });
    }
    if (fuse.a != null && wire.length_m != null && wire.voltage_drop_pct != null && wire.voltage_drop_pct > 3) {
      risks.push({
        code: "VOLTAGE_DROP_EXCEEDED", severity: "warning", subject: "c" + i,
        message: "Потребитель " + c.name + ": падение больше 3% — увеличьте сечение.",
        expected: "<= 3%", actual: wire.voltage_drop_pct,
      });
    }

    if (ac) {
      acWh += Number(c.power) * qty * hours;
      const busAh = (Number(c.power) * qty * hours) / (INVERTER_EFF * sys);
      if (c.priority === "essential") { essentialAh += busAh; plusAh += busAh; }
      else if (c.priority === "important") plusAh += busAh;
      dcAh += busAh;
      peakDc += Number(c.power) * qty / (INVERTER_EFF * sys) * (c.is_motor ? 3 : 1);
    } else {
      const ah = current * hours;
      dcAh += ah;
      if (c.priority === "essential") { essentialAh += ah; plusAh += ah; }
      else if (c.priority === "important") plusAh += ah;
      peakDc += peak;
    }
  });

  const solar = (Number((p.solar || {}).watts) || 0) * (Number((p.solar || {}).count) || 1) *
    (Number((p.solar || {}).hours) || 0) * (Number((p.solar || {}).mppt_eff) || 0.97) / sys;
  const wind = (Number((p.wind || {}).watts) || 0) * (Number((p.wind || {}).factor) || 0.3) * 24 / sys;
  const generator = (Number((p.generator || {}).kva) || 0) * 1000 *
    (Number((p.generator || {}).hours) || 0) * (Number((p.generator || {}).eff) || 0.85) / sys;
  const totalGen = solar + wind + generator;
  const totalDemand = dcAh;
  const avgA = totalDemand / 24;

  const scenarios = [
    ["with_all", totalGen],
    ["solar_only", solar],
    ["generator_only", generator],
    ["wind_only", wind],
  ].map(([id, gen]) => {
    const balance = round(gen - totalDemand, 1);
    if (balance < 0) {
      risks.push({
        code: "NEGATIVE_BALANCE", severity: "warning", subject: id,
        message: "Сценарий '" + id + "': баланс " + balance + " Ач/сут < 0. Генерация не покрывает потребление.",
        expected: "balance >= 0", actual: balance,
      });
    }
    return { id, generation_ah: round(gen, 1), consumption_ah: round(totalDemand, 1), balance_ah: balance };
  });

  const inverterBus = acWh > 0 ? consumerAcPeak(p) / (INVERTER_EFF * sys) : 0;
  const invWire = acWh > 0 ? wireFor(inverterBus, 2.0, sys) : null;
  const invFuse = acWh > 0 ? nextUp(1.1 * inverterBus, FUSE_SERIES) : null;

  return {
    schema_version: "1.0",
    sys_voltage: sys,
    battery: {
      capacity_ah: capacity, usable_ah: round(usable, 1), depth_of_discharge: dod,
      type: bat.type || "gel", bank_v: sys,
    },
    generation_ah_day: {
      solar: round(solar, 1), wind: round(wind, 1), generator: round(generator, 1), total: round(totalGen, 1),
    },
    demand_ah_day: {
      dc: round(dcAh, 1), ac_via_inverter: round(acWh, 1), total: round(totalDemand, 1), avg_a: round(avgA, 2),
    },
    autonomy_hours: {
      essential: essentialAh > 0 ? round(usable / essentialAh, 1) : null,
      essential_plus_important: plusAh > 0 ? round(usable / plusAh, 1) : null,
      comfort: totalDemand > 0 ? round(usable / avgA, 1) : null,
    },
    bus: { peak_current_a: round(peakDc + inverterBus, 1), avg_current_a: round(avgA, 2) },
    scenarios,
    consumers,
    inverter: acWh > 0 ? {
      ac_peak_w: round(consumerAcPeak(p), 0),
      bus_current_a: round(inverterBus, 1),
      cable_mm2: invWire.standard_mm2,
      cable_rating_a: invWire.cable_rating_a,
      fuse_a: invFuse,
      length_m: 2.0,
    } : null,
    risks,
  };
}

function consumerAcPeak(p) {
  return (p.consumers || []).reduce((sum, c) => {
    return Number(c.voltage) >= 100 ? sum + Number(c.power) * (Number(c.qty) || 1) : sum;
  }, 0);
}

function start(port) {
  const state = {
    orders: {},
    createPayloads: [],
    pdfRequests: [],
    seq: 0,
    failCreate: false,
  };

  function sendJson(res, cors, status, data) {
    res.writeHead(status, Object.assign({ "Content-Type": "application/json" }, cors));
    res.end(JSON.stringify(data));
  }

  const server = http.createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "600",
    };
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    if (req.method === "GET" && pathname === "/__state") {
      sendJson(res, cors, 200, {
        createPayloads: state.createPayloads,
        pdfRequests: state.pdfRequests,
        orders: Object.keys(state.orders),
      });
      return;
    }

    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let payload = {};
      if (body) {
        try { payload = JSON.parse(body); }
        catch (e) { sendJson(res, cors, 400, { detail: "некорректный JSON" }); return; }
      }

      const orderMatch = /^\/api\/report\/([^/]+)\/(status|pdf)$/.exec(pathname);

      if (req.method === "GET" && orderMatch && orderMatch[2] === "status") {
        const id = orderMatch[1];
        if (!state.orders[id]) { sendJson(res, cors, 404, { detail: "отчёт не найден" }); return; }
        sendJson(res, cors, 200, {
          status: "done",
          report_url: "/report/" + id + "?token=" + encodeURIComponent(state.orders[id]),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/report/create") {
        if (state.failCreate === "json502") {
          sendJson(res, cors, 502, { detail: "ЮKassa: invalid_credentials" });
          return;
        }
        if (state.failCreate) {
          res.writeHead(500, Object.assign({ "Content-Type": "text/plain; charset=utf-8" }, cors));
          res.end("Internal Server Error");
          return;
        }
        state.seq += 1;
        const id = "smoke-" + state.seq;
        state.orders[id] = "smoke-token";
        state.createPayloads.push(payload);
        sendJson(res, cors, 200, {
          order_id: id, report_token: "smoke-token",
          payment_url: null, price: 149, dev: true,
        });
        return;
      }

      if (req.method === "POST" && orderMatch && orderMatch[2] === "pdf") {
        const id = orderMatch[1];
        const token = url.searchParams.get("token") || "";
        if (!state.orders[id] || token !== state.orders[id]) {
          sendJson(res, cors, 404, { detail: "отчёт не найден" });
          return;
        }
        const audience = String((payload && payload.audience) || "owner");
        if (["owner", "captain", "electrician", "expert"].indexOf(audience) === -1) {
          sendJson(res, cors, 400, { detail: "неизвестная аудитория: " + audience });
          return;
        }
        state.pdfRequests.push({ orderId: id, audience: audience, token: token });
        res.writeHead(200, Object.assign({
          "Content-Type": "application/pdf",
          "Content-Disposition": 'inline; filename="yachtelec-' + id + "-" + audience + '.pdf"',
        }, cors));
        res.end(Buffer.from("%PDF-1.4\n% YachtElec smoke " + audience + "\n%%EOF\n", "utf8"));
        return;
      }

      if (req.method === "GET" && /^\/report\/[^/]+$/.test(pathname)) {
        res.writeHead(200, Object.assign({ "Content-Type": "application/pdf" }, cors));
        res.end(Buffer.from("%PDF-1.4\n% YachtElec smoke report\n%%EOF\n", "utf8"));
        return;
      }

      if (req.method === "POST" && pathname === "/api/config") {
        try {
          const calc = buildCalc(payload);
          sendJson(res, cors, 200, { schema_version: calc.schema_version, calc: calc, risks: calc.risks });
        } catch (e) {
          sendJson(res, cors, 400, { detail: String(e && e.message || e) });
        }
        return;
      }

      sendJson(res, cors, 404, { detail: "not found" });
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, port: server.address().port, state }));
  });
}

module.exports = { start, buildCalc };

if (require.main === module) {
  start(0).then(({ port }) => console.log("mock api on http://127.0.0.1:" + port));
}
