/**
 * engine-client.js — живой расчёт YachtElec: связывает форму с бэкендом.
 *
 * F1: интерактивная схема цепей (drag ноды → длина трассы, карточка цепи).
 * F2: калькулятор «что если»: сценарии источников, правка потребителей с debounce,
 *     пусковой ×3 для моторов, блок инвертора, строка инвертора в таблице.
 * F3: мастер ввода, клиентские проверки-дубликаты B1, черновик в localStorage.
 * F4: превью отчёта с рисками до генерации PDF.
 *
 * Числа берутся только из POST /api/config (расчётное дерево). Если сервер
 * недоступен, страница остаётся на локальном расчёте и честно об этом пишет.
 */
(function () {
  "use strict";

  var CORE = window.YE_CORE;
  if (!CORE) { console.error("YachtElec: engine-core.js не загружен"); return; }

  var API_BASE = (function () {
    try {
      var q = new URLSearchParams(location.search).get("api");
      if (q && /^https?:\/\//i.test(q)) return q.replace(/\/+$/, "");
    } catch (e) { /* старый браузер */ }
    return "https://yachtelec-api.rumb.top";
  })();
  var DRAFT_KEY = "yachtelec_draft_v1";
  var META_KEY = "yachtelec_title";
  var CALC_DEBOUNCE = 400;
  var SAVE_DEBOUNCE = 300;
  var BUS_X = 170;
  var NODE_W = 210;
  var NODE_H = 34;
  var DEFAULT_LEN = 4;

  var state = {
    calc: null,
    risks: [],
    scenario: "with_all",
    source: "local",
    error: null,
    seq: 0,
    calcTimer: null,
    saveTimer: null,
    nodes: {},
    refs: {},
    cardId: null,
    drag: null,
    schemeOpen: false,
    previewOpen: false,
    lastBody: null,
  };

  window.YE = window.YE || {};
  window.YE.state = state;

  // ── helpers ────────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  function val(id) { var e = $(id); return e ? e.value : ""; }
  function num(id, d) { return CORE.toNum(val(id), d === undefined ? 0 : d); }
  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function setText(id, text) { var e = $(id); if (e) e.textContent = text; }
  function setClass(id, cls) { var e = $(id); if (e) e.className = cls; }
  function consumers() { return window.consumers || []; }
  function findConsumer(id) {
    var list = consumers();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function titleData() {
    try { return JSON.parse(localStorage.getItem(META_KEY) || "{}"); }
    catch (e) { return {}; }
  }

  function collectState() {
    var ids = ["bat-cap", "bat-qty", "bat-series", "bat-type", "sol-w", "sol-n", "sol-h",
      "sol-mppt", "wind-w", "wind-sp", "gen-kva", "gen-h", "gen-eff", "shore-a"];
    var inputs = {};
    ids.forEach(function (id) { inputs[id] = val(id); });
    return {
      sys: window.SYS || 12,
      series: num("bat-series", 1),
      inputs: inputs,
      consumers: consumers(),
      meta: titleData(),
    };
  }

  function payload() { return CORE.payloadFromState(collectState()); }
  window.YE.payload = payload;
  window.YE.collectState = collectState;

  // ── расчёт ─────────────────────────────────────────────────────────
  function scheduleCalc() {
    clearTimeout(state.calcTimer);
    state.calcTimer = setTimeout(fetchCalc, CALC_DEBOUNCE);
  }
  window.YE.refresh = scheduleCalc;

  function fetchCalc() {
    var p;
    try { p = payload(); } catch (e) { return; }
    if (!p.consumers.length) {
      state.calc = null; state.risks = []; state.source = "local"; state.error = null;
      paint();
      return;
    }
    var body = JSON.stringify(p);
    if (body === state.lastBody && state.calc) { paint(); return; }
    var seq = ++state.seq;
    fetch(API_BASE + "/api/config", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: body,
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (seq !== state.seq) return;
        if (res.ok && res.d && res.d.calc) {
          state.calc = res.d.calc;
          state.source = "backend";
          state.error = null;
          state.lastBody = body;
        } else {
          state.calc = null;
          state.source = "local";
          state.error = (res.d && (res.d.detail || res.d.message)) || "сервер отклонил расчёт";
        }
      })
      .catch(function () {
        if (seq !== state.seq) return;
        state.calc = null; state.source = "local"; state.error = "нет связи с сервером";
      })
      .then(function () { paint(); });
  }

  // ── отрисовка ──────────────────────────────────────────────────────
  function paint() {
    var calc = state.calc;
    var client = calc ? CORE.clientChecks(calc, consumers()) : [];
    state.risks = CORE.mergeRisks(calc ? (calc.risks || []) : [], client, consumers());
    try {
      decorateTable();
      paintStatus(calc);
      paintHeader(calc);
      paintBalance(calc);
      paintAutonomy(calc);
      paintInverter(calc);
      paintScenarioCard(calc);
      paintRisks();
      paintWizard();
    } catch (e) {
      console.error("YachtElec: paint failed", e);
    }
    if (state.previewOpen) renderPreview();
    if (state.schemeOpen) renderScheme();
  }

  function decorateTable() {
    var table = $("main-table");
    if (!table) return;
    var head = table.querySelector("thead tr");
    if (head && !head.querySelector('th[data-ye="len"]')) {
      var th = document.createElement("th");
      th.setAttribute("data-ye", "len");
      th.textContent = "L, м";
      var fTh = null;
      Array.prototype.forEach.call(head.querySelectorAll("th"), function (x) {
        if (/Предохр/.test(x.textContent)) fTh = x;
      });
      head.insertBefore(th, fTh || head.lastElementChild);
    }

    var tbody = $("tbody");
    if (!tbody) return;
    var numbers = state.calc ? CORE.tableNumbers(state.calc, consumers()) : [];
    var byId = {};
    numbers.forEach(function (n) { byId[n.id] = n; });

    Array.prototype.forEach.call(tbody.querySelectorAll("tr[data-id]"), function (tr) {
      var id = Number(tr.getAttribute("data-id"));
      var c = findConsumer(id);
      if (!c) return;
      if (!tr.querySelector('td[data-ye="len"]')) {
        var td = document.createElement("td");
        td.setAttribute("data-ye", "len");
        td.innerHTML = '<input class="ci" type="number" min="0" step="0.5" style="width:50px" ' +
          'title="Длина трассы, м" onchange="YE.setLen(' + id + ', this.value)" value="' +
          (c.len === null || c.len === undefined ? "" : esc(c.len)) + '">';
        var cells = tr.querySelectorAll("td");
        tr.insertBefore(td, cells[9] || null);
      }
      var n = byId[id];
      if (n && n.tree) {
        var tds = tr.querySelectorAll("td");
        if (tds[6]) tds[6].textContent = CORE.fmtNum(n.peak_a, 1) + "А";
        if (tds[10]) {
          tds[10].innerHTML = '<span class="fbadge">' + CORE.fmtNum(n.fuse_a, 0) + 'А</span>' +
            (n.drop_pct !== null && n.drop_pct !== undefined
              ? '<div class="ye-du">' + CORE.fmtNum(n.drop_pct, 1) + '%</div>' : '') +
            '<div class="ye-du">' + (n.rule === "peak_x3" ? "пик ×3" : "раб. ток") + '</div>';
          tds[10].title = "Основание: " + (n.rule === "peak_x3" ? "пусковой ток ×3" : "рабочий ток") +
            (n.rating_a !== null && n.rating_a !== undefined ? ", допуск кабеля " + CORE.fmtNum(n.rating_a, 0) + " А" : "");
        }
        var lenTd = tr.querySelector('td[data-ye="len"] input');
        if (lenTd && document.activeElement !== lenTd) {
          lenTd.value = n.length_m === null || n.length_m === undefined ? "" : n.length_m;
        }
      }
      tr.style.opacity = c.active ? 1 : 0.45;
    });

    var old = tbody.querySelector("tr.ye-inv-row");
    if (old) old.parentNode.removeChild(old);
    var inv = state.calc ? CORE.inverterRow(state.calc) : null;
    var hasAc = consumers().some(function (c) { return c.active && Number(c.v) >= 100; });
    if (inv && hasAc) {
      var row = document.createElement("tr");
      row.className = "ye-inv-row";
      row.innerHTML =
        "<td></td><td><b>" + esc(inv.name) + "</b></td>" +
        '<td class="mono">' + CORE.fmtNum(inv.peak_w, 0) + "</td>" +
        '<td><span class="acb">AC</span></td><td>1</td><td>—</td>' +
        '<td class="mono">' + CORE.fmtNum(inv.bus_a, 1) + "А</td><td>—</td><td>—</td>" +
        '<td><input class="ci" type="number" value="' + CORE.fmtNum(inv.length_m, 1) +
        '" disabled style="width:50px" title="Длина цепи инвертора — константа движка"></td>' +
        '<td><span class="fbadge">' + CORE.fmtNum(inv.fuse_a, 0) + 'А</span><div class="ye-du">шина</div></td>' +
        "<td>—</td><td></td>";
      tbody.appendChild(row);
    }
  }

  function paintStatus(calc) {
    var el = $("ye-status");
    if (!el) return;
    if (state.source === "backend" && calc) {
      el.textContent = "● онлайн-расчёт";
      el.className = "ye-status ok";
      el.title = "Числа приходят из расчётного дерева бэкенда";
    } else if (state.error) {
      el.textContent = "● локальный расчёт";
      el.className = "ye-status bad";
      el.title = state.error + " — числа предварительные";
    } else {
      el.textContent = "● локальный расчёт";
      el.className = "ye-status";
      el.title = "Сервер ещё не ответил — числа предварительные";
    }
  }

  function paintHeader(calc) {
    if (!calc) return;
    setText("h-dc", CORE.fmtNum(calc.bus.avg_current_a, 1) + " А");
    setClass("h-dc", "vl " + (calc.bus.avg_current_a > 20 ? "warn" : "c"));
    setText("h-ac", CORE.fmtNum(calc.ac_peak_w, 0) + " Вт");
    setClass("h-ac", "vl " + (calc.ac_peak_w > 1500 ? "warn" : "c"));
    var all = calc.autonomy_hours.comfort;
    setText("h-auto", all === null || all === undefined ? "—" : CORE.fmtNum(all, 1) + " ч");
    setClass("h-auto", all === null || all === undefined ? "vl"
      : all < 24 ? "vl bad" : all < 48 ? "vl warn" : "vl ok");
  }

  function paintBalance(calc) {
    if (!calc) return;
    var sc = CORE.scenarioSummary(calc, state.scenario);
    setText("r-dc", CORE.fmtNum(calc.demand_ah_day.total, 1) + " Ач");
    setText("r-ch", CORE.fmtNum(sc.generation_ah, 1) + " Ач");
    var bal = sc.balance_ah;
    var balEl = $("r-bal");
    if (balEl) {
      balEl.textContent = bal === null || bal === undefined ? "—"
        : (bal >= 0 ? "+" : "") + CORE.fmtNum(bal, 1) + " Ач/день";
      balEl.className = "rv " + (bal === null || bal === undefined ? "" : bal >= 0 ? "g" : "r");
    }
    setText("fs-solar", CORE.fmtNum(calc.generation_ah_day.solar, 0) + " Ач");
    setText("fs-wind", CORE.fmtNum(calc.generation_ah_day.wind, 0) + " Ач");
    setText("fs-gen", CORE.fmtNum(calc.generation_ah_day.generator, 0) + " Ач");
    var fsBal = $("fs-bal");
    if (fsBal) {
      fsBal.textContent = bal === null || bal === undefined ? "—"
        : (bal >= 0 ? "+" : "") + CORE.fmtNum(bal, 0) + " Ач";
      fsBal.setAttribute("fill", bal === null || bal === undefined ? "#94b8d0" : bal >= 0 ? "#22c55e" : "#ef4444");
    }
    setText("fs-load-a", CORE.fmtNum(calc.bus.avg_current_a, 1) + " А");
    setText("fs-load-w", CORE.fmtNum(calc.bus.avg_current_a * calc.sys_voltage, 0) + " Вт");
  }

  function paintAutonomy(calc) {
    if (!calc) return;
    var a = calc.autonomy_hours;
    [["av-e", "bar-e", a.essential], ["av-i", "bar-i", a.essential_plus_important], ["av-c", "bar-c", a.comfort]]
      .forEach(function (p) {
        var text = p[2] === null || p[2] === undefined ? "—" : CORE.fmtNum(p[2], 1) + " ч";
        setText(p[0], text);
        var bar = $(p[1]);
        if (bar) bar.style.width = (window.barP ? barP(p[2]) : 0) + "%";
      });
  }

  function paintInverter(calc) {
    var invEl = $("r-inv");
    if (!invEl) return;
    var card = invEl.closest ? invEl.closest(".r-card") : null;
    if (!card) return;
    var box = $("ye-inv-rows");
    if (!box) {
      box = document.createElement("div");
      box.id = "ye-inv-rows";
      card.querySelector(".r-bd").appendChild(box);
    }
    var inv = calc ? CORE.inverterRow(calc) : null;
    if (!inv) {
      box.innerHTML = '<div class="rrow"><span class="rk">Цепь инвертора</span><span class="rv">—</span></div>';
      return;
    }
    box.innerHTML =
      '<div class="rrow"><span class="rk">Ток шины</span><span class="rv c">' + CORE.fmtNum(inv.bus_a, 1) + " А</span></div>" +
      '<div class="rrow"><span class="rk">Кабель инвертора</span><span class="rv c">' + CORE.fmtNum(inv.mm2, 0) +
      " мм² <small>(допуск " + CORE.fmtNum(inv.rating_a, 0) + ' А)</small></span></div>' +
      '<div class="rrow"><span class="rk">Главный F</span><span class="fbadge">' + CORE.fmtNum(inv.fuse_a, 0) + " А</span></div>" +
      '<div class="rrow"><span class="rk">Длина</span><span class="rv">' + CORE.fmtNum(inv.length_m, 1) + " м</span></div>";
  }

  // ── сценарии ───────────────────────────────────────────────────────
  function buildScenarioCard() {
    var right = document.querySelector(".panel.right");
    if (!right || $("ye-scen-card")) return;
    var card = document.createElement("div");
    card.className = "r-card";
    card.id = "ye-scen-card";
    card.innerHTML = '<div class="r-hd">🧭 Сценарии источников</div>' +
      '<div class="ye-scen" id="ye-scen-chips"></div><div class="r-bd" id="ye-scen-nums"></div>';
    right.insertBefore(card, right.firstChild);
  }

  function paintScenarioCard(calc) {
    var chips = $("ye-scen-chips");
    var nums = $("ye-scen-nums");
    if (!chips || !nums) return;
    chips.innerHTML = CORE.SCENARIO_ORDER.map(function (id) {
      var sc = CORE.scenarioSummary(calc, id);
      var risk = calc && CORE.scenarioHasRisk(id, calc.risks || []);
      var cls = "ye-chip" + (state.scenario === id ? " on" : "") + (risk ? " risk" : "");
      return '<button class="' + cls + '" onclick="YE.setScenario(\'' + id + '\')" title="' +
        (calc ? CORE.fmtNum(sc.balance_ah, 1) + " Ач/сутки" : "нужен расчёт") + '">' +
        esc(sc.name) + "</button>";
    }).join("");

    var sc = CORE.scenarioSummary(calc, state.scenario);
    var row = function (k, v, cls) {
      return '<div class="rrow"><span class="rk">' + esc(k) + '</span><span class="rv ' + (cls || "") + '">' + esc(v) + "</span></div>";
    };
    var balText = calc && sc.balance_ah !== null && sc.balance_ah !== undefined
      ? (sc.balance_ah >= 0 ? "+" : "") + CORE.fmtNum(sc.balance_ah, 1) + " Ач" : "—";
    var balCls = calc && sc.balance_ah !== null && sc.balance_ah !== undefined
      ? (sc.balance_ah < 0 ? "r" : "g") : "";
    nums.innerHTML =
      row("Выработка", calc ? CORE.fmtNum(sc.generation_ah, 1) + " Ач" : "—", "s") +
      row("Расход", calc ? CORE.fmtNum(sc.consumption_ah, 1) + " Ач" : "—") +
      row("Баланс", balText, balCls) +
      row("Автономия (всё)", calc && sc.autonomy.all != null ? CORE.fmtNum(sc.autonomy.all, 1) + " ч" : "—") +
      row("Автономия (крит.)", calc && sc.autonomy.essential != null ? CORE.fmtNum(sc.autonomy.essential, 1) + " ч" : "—");
  }

  window.YE.setScenario = function (id) {
    state.scenario = id;
    paintScenarioCard(state.calc);
    paintBalance(state.calc);
  };

  // ── риски ──────────────────────────────────────────────────────────
  function buildRiskCard() {
    var warns = $("warns-card");
    if (!warns || $("ye-risk-card")) return;
    var card = document.createElement("div");
    card.className = "r-card";
    card.id = "ye-risk-card";
    card.innerHTML = '<div class="r-hd">🛡 Найденные риски <span class="ye-badge" id="ye-risk-cnt">0</span></div>' +
      '<div id="ye-risk-list"></div>';
    warns.parentNode.insertBefore(card, warns);
  }

  function paintRisks() {
    var list = $("ye-risk-list");
    var cnt = $("ye-risk-cnt");
    if (!list || !cnt) return;
    var risks = state.risks;
    var counts = CORE.riskCounts(risks);
    cnt.textContent = risks.length ? risks.length : "0";
    cnt.className = "ye-badge" + (counts.critical ? " cr" : counts.warning ? " wr" : "");
    if (!risks.length) {
      list.innerHTML = '<div class="warn-item info"><span class="wt">Замечаний нет — конфигурация проходит проверки.</span></div>';
      return;
    }
    list.innerHTML = risks.map(function (r) {
      var cls = r.severity === "critical" ? "error" : r.severity === "warning" ? "warn" : "info";
      return '<div class="warn-item ' + cls + '"><span class="wt">' +
        '<b class="ye-code">' + esc(r.code) + "</b> " + esc(r.message) +
        '<span class="ye-src">' + (r.source === "client" ? "проверка в браузере" : "расчёт") + "</span>" +
        "</span></div>";
    }).join("");
  }

  // ── мастер ввода ───────────────────────────────────────────────────
  function buildWizard() {
    var left = document.querySelector(".panel.left");
    if (!left || $("ye-wizard")) return;
    var w = document.createElement("div");
    w.className = "ye-wizard";
    w.id = "ye-wizard";
    w.innerHTML = [
      ["1. Судно", 1], ["2. АКБ", 2], ["3. Источники", 3], ["4. Потребители", 4],
      ["5. Сценарии", 5], ["6. Отчёт", 6],
    ].map(function (s) {
      return '<button class="ye-wstep" data-step="' + s[1] + '" onclick="YE.step(' + s[1] + ')">' + s[0] + "</button>";
    }).join("");
    left.insertBefore(w, left.firstChild);
  }

  function paintWizard() {
    var meta = titleData();
    var done = [
      !!meta.vessel,
      num("bat-cap") > 0 && num("bat-qty") > 0,
      num("sol-w") * num("sol-n") > 0 || num("wind-w") > 0 || num("gen-kva") > 0,
      consumers().length > 0,
      !!state.calc,
      !!state.calc && !!meta.vessel,
    ];
    var firstUndone = done.indexOf(false);
    var steps = document.querySelectorAll("#ye-wizard .ye-wstep");
    Array.prototype.forEach.call(steps, function (el, i) {
      el.classList.toggle("done", !!done[i]);
      el.classList.toggle("cur", i === firstUndone);
      el.title = done[i] ? "заполнено" : "не заполнено";
    });
  }

  window.YE.step = function (n) {
    if (n === 1) {
      if (typeof window.YE_titleForm === "function") {
        window.YE_titleForm(function () { paintWizard(); });
      }
      return;
    }
    if (n === 5) {
      var scen = $("ye-scen-card");
      if (scen && scen.scrollIntoView) scen.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    if (n === 6) {
      var btn = $("reportBtn");
      if (btn) btn.click();
      return;
    }
    var target = n === 2 ? $("bat-cap") : n === 3 ? $("sol-w") : $("con-cnt");
    if (target && target.scrollIntoView) target.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  // ── схема ──────────────────────────────────────────────────────────
  function svgEl(tag, attrs, text) {
    var e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function nodePos(id) {
    var stored = state.nodes[id];
    if (stored && Number.isFinite(stored.x) && Number.isFinite(stored.y)) return stored;
    var c = findConsumer(id);
    var active = consumers().filter(function (x) { return x.active; });
    var idx = active.indexOf(c);
    return { x: CORE.xFromLength(c && c.len ? c.len : DEFAULT_LEN, BUS_X), y: 40 + Math.max(0, idx) * 46 };
  }

  function svgPoint(evt) {
    var svg = $("ye-svg");
    if (!svg) return { x: 0, y: 0 };
    var r = svg.getBoundingClientRect();
    return { x: (evt.clientX - r.left) / r.width * 800, y: (evt.clientY - r.top) / r.height * 470 };
  }

  function buildScheme() {
    if ($("ye-scheme")) return;
    var ov = document.createElement("div");
    ov.id = "ye-scheme";
    ov.className = "ye-overlay";
    ov.innerHTML =
      '<div class="ye-box"><div class="ye-hd"><h3>Схема энергосистемы</h3>' +
      '<span class="sub">Тяните потребитель по горизонтали — длина трассы пересчитается, F и сечение придут с сервера</span>' +
      '<button class="ye-x" onclick="YE.closeScheme()">✕</button></div>' +
      '<div class="ye-body"><svg id="ye-svg" viewBox="0 0 800 470" preserveAspectRatio="none"></svg>' +
      '<div class="ye-card" id="ye-card">Кликните по ноде, чтобы увидеть карточку цепи.</div></div>' +
      '<div class="ye-ft"><span>1 клетка = 2 м</span><span id="ye-scheme-status"></span>' +
      '<button class="ye-btn" onclick="YE.autoLayout()">Авто-раскладка</button>' +
      '<button class="ye-btn" onclick="YE.closeScheme();YE.openPreview()">Превью отчёта</button></div></div>';
    ov.addEventListener("click", function (e) { if (e.target === ov) window.YE.closeScheme(); });
    document.body.appendChild(ov);
  }

  function renderScheme() {
    var svg = $("ye-svg");
    if (!svg) return;
    var calc = state.calc;
    svg.innerHTML = "";
    state.refs = {};

    for (var gx = 0; gx <= 800; gx += 40) {
      svg.appendChild(svgEl("line", { x1: gx, y1: 0, x2: gx, y2: 470, stroke: "rgba(45,212,191,.06)" }));
    }
    for (var gy = 0; gy <= 470; gy += 40) {
      svg.appendChild(svgEl("line", { x1: 0, y1: gy, x2: 800, y2: gy, stroke: "rgba(45,212,191,.06)" }));
    }

    // Источники и АКБ
    var bat = calc ? calc.battery : null;
    svg.appendChild(svgEl("rect", { x: 16, y: 24, width: 134, height: 44, rx: 8, fill: "rgba(34,197,94,.08)", stroke: "rgba(34,197,94,.45)" }));
    svg.appendChild(svgEl("text", { x: 26, y: 42, fill: "#22c55e", "font-size": 10 }, "🔋 АКБ"));
    svg.appendChild(svgEl("text", { x: 26, y: 58, fill: "#94b8d0", "font-size": 9 },
      bat ? CORE.fmtNum(bat.capacity_ah, 0) + " Ач · " + CORE.fmtNum(calc.sys_voltage, 0) + " В" : "—"));

    var gen = calc ? calc.generation_ah_day : {};
    [["☀ Солнце", gen.solar], ["🌬 Ветер", gen.wind], ["⚙ Генератор", gen.generator]].forEach(function (s, i) {
      var y = 90 + i * 38;
      svg.appendChild(svgEl("rect", { x: 16, y: y, width: 134, height: 30, rx: 7, fill: "rgba(11,21,37,.9)", stroke: "rgba(45,212,191,.2)" }));
      svg.appendChild(svgEl("text", { x: 26, y: y + 19, fill: "#94b8d0", "font-size": 9 }, s[0]));
      svg.appendChild(svgEl("text", { x: 142, y: y + 19, fill: "#f59e0b", "font-size": 9, "text-anchor": "end" },
        calc ? CORE.fmtNum(s[1], 0) + " Ач" : "—"));
      svg.appendChild(svgEl("line", { x1: 150, y1: y + 15, x2: BUS_X, y2: 200, stroke: "rgba(245,158,11,.25)", "stroke-dasharray": "3,3" }));
    });

    // Шина
    svg.appendChild(svgEl("line", { x1: BUS_X, y1: 24, x2: BUS_X, y2: 450, stroke: "rgba(45,212,191,.7)", "stroke-width": 3 }));
    svg.appendChild(svgEl("text", { x: BUS_X, y: 14, fill: "#2dd4bf", "font-size": 10, "text-anchor": "middle" }, "шина DC"));
    if (calc) {
      svg.appendChild(svgEl("text", { x: BUS_X + 8, y: 444, fill: "#4a6a80", "font-size": 8 },
        "пик " + CORE.fmtNum(calc.bus.peak_current_a, 0) + " А"));
    }

    var active = consumers().filter(function (c) { return c.active; });
    var ordered = active.map(function (c) { return { c: c, pos: nodePos(c.id) }; });

    // Рёбра
    ordered.forEach(function (item) {
      var level = CORE.riskLevelForConsumer(item.c.id, state.risks, consumers());
      var color = level === "critical" ? "rgba(239,68,68,.65)" : level === "warning" ? "rgba(245,158,11,.6)" : "rgba(45,212,191,.35)";
      item.edge = svgEl("line", {
        x1: BUS_X + 4, y1: item.pos.y + NODE_H / 2, x2: item.pos.x, y2: item.pos.y + NODE_H / 2,
        stroke: color, "stroke-width": 1.3, "stroke-dasharray": "4,3",
      });
      svg.appendChild(item.edge);
    });

    // Ноды потребителей
    ordered.forEach(function (item, i) {
      var c = item.c;
      var level = CORE.riskLevelForConsumer(c.id, state.risks, consumers());
      var stroke = level === "critical" ? "#ef4444" : level === "warning" ? "#f59e0b" : "rgba(45,212,191,.55)";
      var tree = calc && calc.consumers ? calc.consumers[i] : null;
      var g = svgEl("g", { "class": "ye-node" });
      g.appendChild(svgEl("rect", {
        x: item.pos.x, y: item.pos.y, width: NODE_W, height: NODE_H, rx: 8,
        fill: "rgba(11,21,37,.95)", stroke: stroke, "stroke-width": 1.4,
      }));
      g.appendChild(svgEl("text", { x: item.pos.x + 9, y: item.pos.y + 13, fill: "#e8f4f8", "font-size": 9.5 },
        String(c.name).slice(0, 25)));
      var sub = tree
        ? "F " + CORE.fmtNum(tree.fuse ? tree.fuse.a : null, 0) + " А · " +
          CORE.fmtNum(tree.wire ? tree.wire.standard_mm2 : null, 0) + " мм² · " +
          CORE.fmtNum(tree.wire ? tree.wire.voltage_drop_pct : null, 1) + "%"
        : "нет расчёта цепи";
      g.appendChild(svgEl("text", { x: item.pos.x + 9, y: item.pos.y + 26, fill: "#94b8d0", "font-size": 8 }, sub));
      g.appendChild(svgEl("text", { x: item.pos.x + NODE_W - 9, y: item.pos.y + 26, fill: "#2dd4bf", "font-size": 8, "text-anchor": "end" },
        CORE.fmtNum(c.len, 1) + " м"));
      g.addEventListener("pointerdown", function (e) { startDrag(e, c.id); });
      svg.appendChild(g);
      state.refs[c.id] = { g: g, edge: item.edge, pos: item.pos };
    });

    var status = $("ye-scheme-status");
    if (status) {
      status.textContent = calc
        ? (state.risks.length ? "риски: " + state.risks.length : "проверки пройдены")
        : (state.error || "нет данных расчёта");
      status.className = "ye-scheme-status" + (state.risks.length ? " warn" : "");
    }
  }

  function startDrag(evt, id) {
    evt.preventDefault();
    evt.stopPropagation();
    var p0 = svgPoint(evt);
    var pos = nodePos(id);
    state.drag = { id: id, p0: p0, ox: pos.x, oy: pos.y, nx: pos.x, ny: pos.y, moved: false };
    window.addEventListener("pointermove", onDrag);
    window.addEventListener("pointerup", endDrag, { once: true });
  }

  function onDrag(evt) {
    var d = state.drag;
    if (!d) return;
    var p = svgPoint(evt);
    var dx = p.x - d.p0.x;
    var dy = p.y - d.p0.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
    d.nx = Math.min(800 - NODE_W - 8, Math.max(190, d.ox + dx));
    d.ny = Math.min(470 - NODE_H - 8, Math.max(24, d.oy + dy));
    var ref = state.refs[d.id];
    if (ref) {
      ref.g.setAttribute("transform", "translate(" + (d.nx - d.ox) + "," + (d.ny - d.oy) + ")");
      ref.edge.setAttribute("x2", d.nx);
      ref.edge.setAttribute("y1", d.ny + NODE_H / 2);
      ref.edge.setAttribute("y2", d.ny + NODE_H / 2);
    }
  }

  function endDrag() {
    var d = state.drag;
    window.removeEventListener("pointermove", onDrag);
    if (!d) return;
    state.drag = null;
    var id = d.id;
    if (d.moved) {
      state.nodes[id] = { x: d.nx, y: d.ny };
      var c = findConsumer(id);
      if (c) c.len = CORE.lengthFromX(d.nx, BUS_X);
      saveDraftNow();
      if (window.renderTable) window.renderTable();
      if (window.recalc) window.recalc();
    } else {
      showNodeCard(id);
    }
    renderScheme();
  }

  function kv(k, v) {
    return '<div class="ye-kv"><span>' + esc(k) + "</span><b>" + esc(v) + "</b></div>";
  }

  function showNodeCard(id) {
    var card = $("ye-card");
    if (!card) return;
    var c = findConsumer(id);
    if (!c) return;
    state.cardId = id;
    var active = consumers().filter(function (x) { return x.active; });
    var idx = active.indexOf(c);
    var t = state.calc && state.calc.consumers ? state.calc.consumers[idx] : null;
    var level = CORE.riskLevelForConsumer(id, state.risks, consumers());
    var rule = t && t.fuse && t.fuse.rule === "peak_x3" ? "пусковой ток ×3" : "рабочий ток";
    var html = '<h4>' + esc(c.name) + ' <span class="ye-ring ' + level + '"></span></h4>';
    html += kv("Рабочий ток", t ? CORE.fmtNum(t.current_a, 2) + " А" : "—");
    html += kv("Пиковый ток", t ? CORE.fmtNum(t.peak_current_a, 2) + " А" : "—");
    html += kv("Предохранитель", t ? CORE.fmtNum(t.fuse.a, 0) + " А" : "—");
    html += kv("Сечение", t ? CORE.fmtNum(t.wire.standard_mm2, 0) + " мм²" : "—");
    html += kv("Допуск кабеля", t ? CORE.fmtNum(t.wire.cable_rating_a, 0) + " А" : "—");
    html += kv("ΔU", t && t.wire.voltage_drop_pct !== null && t.wire.voltage_drop_pct !== undefined
      ? CORE.fmtNum(t.wire.voltage_drop_pct, 1) + "% (" + CORE.fmtNum(t.wire.voltage_drop_v, 2) + " В)" : "—");
    html += '<div class="ye-len"><label>Длина трассы, м</label>' +
      '<input type="number" min="0" step="0.5" value="' + (c.len === null || c.len === undefined ? "" : esc(c.len)) +
      '" onchange="YE.setLen(' + id + ', this.value);YE.nodeCard(' + id + ')"></div>';
    html += '<div class="ye-hint">Основание F: ' + rule + ". " +
      (level === "critical" ? "Есть критичный риск по этой цепи." :
        level === "warning" ? "Есть предупреждение по этой цепи." : "Проверки цепи пройдены.") + "</div>";
    card.innerHTML = html;
  }

  window.YE.nodeCard = showNodeCard;

  window.YE.setLen = function (id, value) {
    var c = findConsumer(id);
    if (!c) return;
    c.len = value === "" || value === null || value === undefined ? null : Math.max(0, CORE.toNum(value, 0));
    if (window.renderTable) window.renderTable();
    if (window.recalc) window.recalc();
    saveDraftNow();
  };

  window.YE.openScheme = function () {
    buildScheme();
    state.schemeOpen = true;
    $("ye-scheme").classList.add("open");
    renderScheme();
  };
  window.YE.closeScheme = function () {
    state.schemeOpen = false;
    var ov = $("ye-scheme");
    if (ov) ov.classList.remove("open");
  };
  window.YE.autoLayout = function () {
    consumers().filter(function (c) { return c.active; }).forEach(function (c, i) {
      state.nodes[c.id] = { x: CORE.xFromLength(c.len || DEFAULT_LEN, BUS_X), y: 40 + i * 46 };
    });
    saveDraftNow();
    renderScheme();
  };

  // ── превью отчёта ──────────────────────────────────────────────────
  function buildPreview() {
    if ($("ye-preview")) return;
    var ov = document.createElement("div");
    ov.id = "ye-preview";
    ov.className = "ye-overlay";
    ov.innerHTML =
      '<div class="ye-box ye-preview"><div class="ye-hd"><h3>Превью отчёта</h3>' +
      '<span class="sub">Разделы собраны из того же расчётного дерева, что и PDF</span>' +
      '<button class="ye-x" onclick="YE.closePreview()">✕</button></div>' +
      '<div class="ye-pv" id="ye-pv-body"></div>' +
      '<div class="ye-ft"><span id="ye-pv-note"></span><button class="ye-btn" onclick="YE.closePreview();var b=document.getElementById(\'reportBtn\');if(b)b.click();">Сгенерировать PDF</button></div></div>';
    ov.addEventListener("click", function (e) { if (e.target === ov) window.YE.closePreview(); });
    document.body.appendChild(ov);
  }

  function renderPreview() {
    var body = $("ye-pv-body");
    var note = $("ye-pv-note");
    if (!body) return;
    var calc = state.calc;
    if (!calc) {
      body.innerHTML = "<p>Расчёт ещё не получен." +
        (state.error ? " " + esc(state.error) + "." : "") +
        " Проверьте соединение с сервером — превью появится автоматически.</p>";
      return;
    }
    var meta = titleData();
    var b = calc.battery;
    var html = "";
    html += "<h4>Титул</h4><div>Судно: <b>" + esc(meta.vessel || "—") + "</b> · Владелец: " +
      esc(meta.owner || "—") + " · Порт: " + esc(meta.port || "—") + "</div>";
    html += "<div>Система " + CORE.fmtNum(calc.sys_voltage, 0) + " В · АКБ " +
      CORE.fmtNum(b.capacity_ah, 0) + " Ач (" + esc(b.type) + ") · пик шины " +
      CORE.fmtNum(calc.bus.peak_current_a, 1) + " А</div>";

    html += "<h4>Баланс по сценариям</h4><table><tr><th>Сценарий</th><th>Выработка, Ач</th><th>Расход, Ач</th><th>Баланс, Ач</th></tr>";
    CORE.scenarioList(calc).forEach(function (sc) {
      html += "<tr><td>" + esc(sc.name) + "</td><td>" + CORE.fmtNum(sc.generation_ah, 1) + "</td><td>" +
        CORE.fmtNum(sc.consumption_ah, 1) + "</td><td>" +
        (sc.balance_ah !== null && sc.balance_ah !== undefined
          ? (sc.balance_ah >= 0 ? "+" : "") + CORE.fmtNum(sc.balance_ah, 1) : "—") + "</td></tr>";
    });
    html += "</table>";

    html += "<h4>Цепи</h4><table><tr><th>Цепь</th><th>I раб.</th><th>I пик</th><th>F</th><th>S</th><th>L, м</th><th>ΔU</th></tr>";
    calc.consumers.forEach(function (t) {
      html += "<tr><td>" + esc(t.name) + "</td><td>" + CORE.fmtNum(t.current_a, 1) + "</td><td>" +
        CORE.fmtNum(t.peak_current_a, 1) + "</td><td>" + CORE.fmtNum(t.fuse.a, 0) + "</td><td>" +
        CORE.fmtNum(t.wire.standard_mm2, 0) + "</td><td>" + CORE.fmtNum(t.wire.length_m, 1) + "</td><td>" +
        CORE.fmtNum(t.wire.voltage_drop_pct, 1) + "%</td></tr>";
    });
    var inv = CORE.inverterRow(calc);
    if (inv) {
      html += "<tr><td><b>" + esc(inv.name) + "</b></td><td>" + CORE.fmtNum(inv.bus_a, 1) + "</td><td>—</td><td>" +
        CORE.fmtNum(inv.fuse_a, 0) + "</td><td>" + CORE.fmtNum(inv.mm2, 0) + "</td><td>" +
        CORE.fmtNum(inv.length_m, 1) + "</td><td>—</td></tr>";
    }
    html += "</table>";

    html += "<h4>Найденные риски (" + state.risks.length + ")</h4>";
    if (!state.risks.length) {
      html += "<div>Замечаний нет.</div>";
    } else {
      html += "<ul>";
      state.risks.forEach(function (r) {
        html += "<li><b>" + esc(r.code) + "</b> — " + esc(r.message) + "</li>";
      });
      html += "</ul>";
    }
    body.innerHTML = html;
    if (note) {
      note.textContent = state.risks.length
        ? "Риски показаны до генерации PDF — они же попадут в отчёт."
        : "Риски показаны до генерации PDF.";
    }
  }

  window.YE.openPreview = function () {
    buildPreview();
    state.previewOpen = true;
    $("ye-preview").classList.add("open");
    renderPreview();
  };
  window.YE.closePreview = function () {
    state.previewOpen = false;
    var ov = $("ye-preview");
    if (ov) ov.classList.remove("open");
  };

  // ── черновик ───────────────────────────────────────────────────────
  function snapshot() {
    var inputs = {};
    Array.prototype.forEach.call(document.querySelectorAll(".panel.left input[id], .panel.left select[id]"),
      function (el) { inputs[el.id] = el.value; });
    return {
      v: 1,
      sys: window.SYS || 12,
      inputs: inputs,
      consumers: consumers().map(function (c) { return Object.assign({}, c); }),
      scenario: state.scenario,
      nodes: state.nodes,
      saved: Date.now(),
    };
  }

  function saveDraftNow() {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(snapshot())); } catch (e) { /* переполнение — не критично */ }
  }
  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(saveDraftNow, SAVE_DEBOUNCE);
  }

  function setSysSilent(v) {
    window.SYS = v;
    Array.prototype.forEach.call(document.querySelectorAll(".sysb"), function (b) {
      b.classList.toggle("on", String(b.textContent).trim().indexOf(v + "В") === 0);
    });
    var mv = $("m-voltage");
    if (mv) {
      mv.innerHTML = '<option value="' + v + '">' + v + 'В DC</option><option value="220">220В AC</option>';
    }
  }

  function restoreDraft() {
    var d;
    try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch (e) { return false; }
    if (!d || !Array.isArray(d.consumers) || !d.consumers.length) return false;
    if (d.inputs) {
      Object.keys(d.inputs).forEach(function (id) {
        var el = $(id);
        if (el) el.value = d.inputs[id];
      });
    }
    consumers().length = 0;
    var maxId = 0;
    d.consumers.forEach(function (c) {
      consumers().push(c);
      if (Number(c.id) > maxId) maxId = Number(c.id);
    });
    window.idCnt = Math.max(Number(window.idCnt) || 0, maxId);
    if (d.sys) setSysSilent(d.sys);
    state.scenario = d.scenario || "with_all";
    state.nodes = d.nodes || {};
    return true;
  }

  // ── обвязка ────────────────────────────────────────────────────────
  function addHeaderButtons() {
    var header = document.querySelector(".tbl-header");
    if (!header) return;
    var holder = header.querySelector("div[style]") || header;
    if ($("ye-btn-scheme")) return;
    var mk = function (id, label, handler) {
      var b = document.createElement("button");
      b.className = "add-btn";
      b.id = id;
      b.textContent = label;
      b.style.marginLeft = "4px";
      b.onclick = handler;
      return b;
    };
    holder.appendChild(mk("ye-btn-scheme", "🕸 Схема", function () { window.YE.openScheme(); }));
    holder.appendChild(mk("ye-btn-preview", "👁 Превью", function () { window.YE.openPreview(); }));
  }

  function addStatusBadge() {
    var stats = document.querySelector(".hstats");
    if (!stats || $("ye-status")) return;
    var el = document.createElement("span");
    el.id = "ye-status";
    el.className = "ye-status";
    el.textContent = "● локальный расчёт";
    var printBtn = null;
    Array.prototype.forEach.call(stats.querySelectorAll("button"), function (b) {
      if (/Отчёт/.test(b.textContent)) printBtn = b;
    });
    stats.insertBefore(el, printBtn || null);
  }

  function injectStyles() {
    if ($("ye-styles")) return;
    var st = document.createElement("style");
    st.id = "ye-styles";
    st.textContent = [
      ".ye-wizard{display:flex;gap:4px;flex-wrap:wrap;padding:7px 9px;border:1px solid var(--border);border-radius:10px;margin-bottom:10px;background:rgba(8,15,30,.55)}",
      ".ye-wstep{font-family:'JetBrains Mono',monospace;font-size:9px;padding:3px 8px;border:1px solid var(--border);border-radius:12px;color:var(--t3);cursor:pointer;background:transparent}",
      ".ye-wstep:hover{color:var(--t2)}",
      ".ye-wstep.done{color:var(--teal);border-color:var(--borderB)}",
      ".ye-wstep.cur{color:var(--sun);border-color:rgba(245,158,11,.5)}",
      ".ye-status{font-family:'JetBrains Mono',monospace;font-size:9px;color:var(--t3);align-self:center;white-space:nowrap}",
      ".ye-status.ok{color:var(--green)}.ye-status.bad{color:var(--red)}",
      ".ye-scen{display:flex;flex-wrap:wrap;gap:4px;padding:8px 10px 4px}",
      ".ye-chip{font-family:'JetBrains Mono',monospace;font-size:9px;padding:4px 8px;border:1px solid var(--border);border-radius:12px;background:transparent;color:var(--t2);cursor:pointer}",
      ".ye-chip:hover{color:var(--t1)}",
      ".ye-chip.on{background:rgba(45,212,191,.12);border-color:var(--borderB);color:var(--teal)}",
      ".ye-chip.risk{border-color:rgba(239,68,68,.45)}",
      ".ye-badge{font-family:'JetBrains Mono',monospace;font-size:9px;padding:1px 6px;border-radius:8px;border:1px solid var(--border);color:var(--t3)}",
      ".ye-badge.cr{color:var(--red);border-color:rgba(239,68,68,.5)}",
      ".ye-badge.wr{color:var(--orange);border-color:rgba(249,115,22,.5)}",
      ".ye-code{font-family:'JetBrains Mono',monospace;font-size:8.5px;color:var(--sun);font-weight:500}",
      ".ye-src{display:block;margin-top:2px;font-size:8px;color:var(--t3);font-family:'JetBrains Mono',monospace}",
      ".ye-du{font-size:8px;color:var(--t3);font-family:'JetBrains Mono',monospace;line-height:1.3}",
      ".ye-inv-row td{background:rgba(45,212,191,.05)}",
      ".ye-overlay{position:fixed;inset:0;background:rgba(4,10,20,.88);z-index:1000;display:none;align-items:center;justify-content:center;padding:18px}",
      ".ye-overlay.open{display:flex}",
      ".ye-box{background:var(--bg2);border:1px solid var(--borderB);border-radius:14px;width:min(1080px,97vw);max-height:93vh;display:flex;flex-direction:column;box-shadow:0 20px 80px rgba(0,0,0,.6)}",
      ".ye-hd{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--border)}",
      ".ye-hd h3{font-size:14px;color:var(--t1)}",
      ".ye-hd .sub{font-size:10px;color:var(--t3)}",
      ".ye-x{margin-left:auto;background:transparent;border:none;color:var(--t2);font-size:18px;cursor:pointer}",
      ".ye-body{display:flex;gap:12px;padding:12px;overflow:auto;min-height:0}",
      "#ye-svg{flex:1;min-width:0;height:min(64vh,520px);background:rgba(8,15,30,.5);border:1px solid var(--border);border-radius:10px;touch-action:none}",
      ".ye-card{width:255px;flex:none;font-size:11px;color:var(--t2);border:1px solid var(--border);border-radius:10px;padding:10px;background:rgba(11,21,37,.6);overflow:auto}",
      ".ye-card h4{color:var(--t1);font-size:12px;margin-bottom:8px;display:flex;align-items:center;gap:6px}",
      ".ye-kv{display:flex;justify-content:space-between;gap:8px;padding:2px 0}",
      ".ye-kv b{color:var(--teal);font-family:'JetBrains Mono',monospace;font-weight:500;white-space:nowrap}",
      ".ye-len{margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px}",
      ".ye-len input{width:80px;background:var(--bg3);border:1px solid var(--border);border-radius:6px;color:var(--t1);padding:4px 6px;font-family:'JetBrains Mono',monospace}",
      ".ye-hint{margin-top:8px;font-size:9.5px;color:var(--t3);line-height:1.5}",
      ".ye-ring{width:9px;height:9px;border-radius:50%;display:inline-block;background:var(--teal)}",
      ".ye-ring.warning{background:var(--orange)}.ye-ring.critical{background:var(--red)}",
      ".ye-node{cursor:grab}.ye-node:active{cursor:grabbing}",
      ".ye-node text{pointer-events:none;font-family:'JetBrains Mono',monospace}",
      ".ye-ft{display:flex;align-items:center;gap:10px;padding:10px 16px;border-top:1px solid var(--border);font-size:10px;color:var(--t3)}",
      ".ye-ft .ye-btn:last-child{margin-left:auto}",
      ".ye-btn{background:rgba(45,212,191,.1);border:1px solid var(--borderB);color:var(--teal);border-radius:8px;padding:6px 12px;font-family:'Syne',sans-serif;font-size:11px;cursor:pointer}",
      ".ye-btn:hover{background:rgba(45,212,191,.18)}",
      ".ye-scheme-status.warn{color:var(--orange)}",
      ".ye-preview .ye-box{width:min(880px,97vw)}",
      ".ye-pv{padding:4px 16px 12px;overflow:auto;font-size:12px;color:var(--t2);line-height:1.5}",
      ".ye-pv h4{color:var(--t1);margin:12px 0 6px;font-size:12px}",
      ".ye-pv table{width:100%;border-collapse:collapse;font-size:10.5px;font-family:'JetBrains Mono',monospace}",
      ".ye-pv th,.ye-pv td{border-bottom:1px solid var(--border);padding:3px 6px;text-align:left}",
      ".ye-pv th{color:var(--t3);font-weight:400}",
      ".ye-pv ul{margin:0 0 0 16px}",
      ".ye-pv li{margin:2px 0}",
      "th[data-ye=len]{color:var(--teal)}",
      ".table-area{overflow-x:auto}",
      "#main-table{min-width:720px}",
    ].join("");
    document.head.appendChild(st);
  }

  function init() {
    injectStyles();
    Array.prototype.forEach.call(consumers(), function (c) {
      if (c.len === undefined || c.len === null) c.len = DEFAULT_LEN;
    });
    addStatusBadge();
    buildWizard();
    buildScenarioCard();
    buildRiskCard();
    addHeaderButtons();

    var left = document.querySelector(".panel.left");
    if (left) {
      left.addEventListener("input", scheduleSave);
      left.addEventListener("change", scheduleSave);
    }

    var origRecalc = window.recalc;
    if (typeof origRecalc === "function") {
      window.recalc = function () {
        var r = origRecalc.apply(this, arguments);
        scheduleCalc();
        scheduleSave();
        return r;
      };
    }
    var origRender = window.renderTable;
    if (typeof origRender === "function") {
      window.renderTable = function () {
        var r = origRender.apply(this, arguments);
        decorateTable();
        return r;
      };
    }
    var origAdd = window.addCon;
    if (typeof origAdd === "function") {
      window.addCon = function (p) {
        if (p && (p.len === undefined || p.len === null)) p.len = DEFAULT_LEN;
        return origAdd.apply(this, arguments);
      };
    }

    restoreDraft();
    if (window.renderTable) window.renderTable();
    if (window.recalc) window.recalc();
    else scheduleCalc();

    window.addEventListener("ye:title", function () {
      paintWizard();
      scheduleCalc();
    });

    window.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      window.YE.closeScheme();
      window.YE.closePreview();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
