/**
 * YachtElec — кнопка «AI-отчёт».
 *
 * Подключение в index.html перед </body>:
 *   <script src="engine-core.js"><\/script>
 *   <script src="engine-client.js"><\/script>
 *   <script src="report-button.js"><\/script>
 *
 * Данные берутся из window.YE.payload() (engine-client.js): длина кабеля,
 * пусковой ×3 для моторов, титул и аудитория. После оплаты доступны четыре
 * версии PDF через B4 POST /api/report/{id}/pdf (owner/captain/electrician/expert).
 */
(function () {
  "use strict";
  var API_BASE = (function () {
    try {
      var q = new URLSearchParams(location.search).get("api");
      if (q && /^https?:\/\//i.test(q)) return q.replace(/\/+$/, "");
      return "https://yachtelec-api.rumb.top";
    } catch (e) { return "https://yachtelec-api.rumb.top"; }
  })();
  var META_KEY = "yachtelec_title";
  var ORDERS_KEY = "yachtelec_orders";

  var AUDIENCES = [
    ["owner", "Владельцу", "простыми словами"],
    ["captain", "Капитану", "действия в море"],
    ["electrician", "Электрику", "формулы и номиналы"],
    ["expert", "Эксперту", "нормативы"],
  ];
  var AUDIENCE_LABEL = {};
  AUDIENCES.forEach(function (a) { AUDIENCE_LABEL[a[0]] = a[1]; });

  if (document.getElementById("reportBtn")) return;

  var style = document.createElement("style");
  style.textContent = [
    "#reportBtn{position:fixed;right:16px;bottom:16px;z-index:999;padding:12px 18px;",
    "background:linear-gradient(135deg,#14b8a6,#2dd4bf);color:#04241f;font-weight:700;",
    "border:none;border-radius:12px;cursor:pointer;box-shadow:0 6px 24px rgba(45,212,191,.35);font-size:14px}",
    "#reportBtn:hover{filter:brightness(1.1)}",
    "#reportOverlay{position:fixed;inset:0;background:rgba(4,10,20,.85);z-index:998;display:none;",
    "align-items:center;justify-content:center;color:#e8f4f8;font-family:Segoe UI,Roboto,sans-serif;padding:16px}",
    "#reportOverlay .box{background:#0b1525;border:1px solid rgba(45,212,191,.35);border-radius:16px;",
    "padding:24px;max-width:420px;width:100%;text-align:center;max-height:92vh;overflow:auto}",
    "#reportOverlay h3{font-size:16px;margin:0 0 6px}",
    "#reportOverlay .riskline{text-align:left;margin:12px 0 4px;font-size:12px;padding:8px 10px;",
    "border:1px solid rgba(249,115,22,.4);background:rgba(249,115,22,.08);border-radius:10px;line-height:1.5}",
    "#reportOverlay .riskline.ok{border-color:rgba(45,212,191,.4);background:rgba(45,212,191,.06)}",
    "#reportOverlay .riskline b{color:#f59e0b}",
    "#reportOverlay .aud{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}",
    "#reportOverlay .aud button{background:rgba(45,212,191,.08);border:1px solid rgba(45,212,191,.4);",
    "color:#e8f4f8;border-radius:10px;padding:8px 10px;cursor:pointer;text-align:left;font-size:12px}",
    "#reportOverlay .aud button:hover{background:rgba(45,212,191,.16)}",
    "#reportOverlay .aud small{display:block;color:#94b8d0;font-size:10px;margin-top:2px}",
    "#reportOverlay .linkbtn{background:transparent;border:none;color:#2dd4bf;cursor:pointer;font-size:12px;text-decoration:underline;padding:4px}",
    "#reportOverlay .ghost{background:#14243a;border:1px solid #2dd4bf55;color:#e8f4f8;padding:9px 18px;",
    "border-radius:10px;font-weight:600;cursor:pointer;font-size:13px}",
  ].join("");
  document.head.appendChild(style);

  function I(id) { return document.getElementById(id); }
  function num(id) { return +((I(id) || {}).value) || 0; }
  function txt(id) { return ((I(id) || {}).value) || ""; }
  function flt(id, d) { var v = parseFloat(txt(id)); return isNaN(v) ? d : v; }
  function escAttr(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function describeHttp(status, text) {
    var detail = "";
    try { detail = (JSON.parse(text) || {}).detail || ""; } catch (e) { /* не JSON */ }
    if (!detail) detail = String(text || "").replace(/\s+/g, " ").trim().slice(0, 200);
    return "HTTP " + status + (detail ? ": " + detail : "");
  }
  function readJson(r) {
    return r.text().then(function (t) {
      var data = null;
      try { data = t ? JSON.parse(t) : {}; } catch (e) { data = null; }
      if (!r.ok) throw new Error(describeHttp(r.status, t));
      if (data === null) throw new Error("Сервер вернул не JSON (HTTP " + r.status + ")");
      return data;
    });
  }
  function showError(e) {
    var msg = String((e && e.message) || e || "неизвестная ошибка");
    var hint = /HTTP 5\d\d/.test(msg)
      ? "<p style='color:#94b8d0;font-size:12px;margin-top:8px'>Ошибка бэкенда. Проверьте журнал контейнера: обычно это ключи ЮKassa (502) или доступ к хранилищу/Lockbox (503).</p>"
      : "";
    overlay("<h3>Ошибка</h3><p style='font-size:13px;word-break:break-word'>" + escAttr(msg) + "</p>" + hint +
      "<button class='ghost' onclick='document.getElementById(\"reportOverlay\").style.display=\"none\"'>Закрыть</button>");
  }

  function titleData() {
    try { return JSON.parse(localStorage.getItem(META_KEY) || "{}"); }
    catch (e) { return {}; }
  }
  function saveTitle(t) {
    localStorage.setItem(META_KEY, JSON.stringify(t));
    try { window.dispatchEvent(new CustomEvent("ye:title")); } catch (e) { /* старый браузер */ }
  }

  // ── payload: единый источник — engine-client ───────────────────────
  function fallbackPayload() {
    var consumers = (window.consumers || []).filter(function (c) { return c.active; }).map(function (c) {
      var len = c.len;
      return {
        name: c.name, power: +c.power, qty: c.qty || 1, hours: c.hours,
        voltage: c.v, load: c.load, is_motor: c.load === "motor",
        priority: c.priority, category: c.cat, active: true,
        cable_len_m: len === "" || len === null || len === undefined ? null : +len,
      };
    });
    var series = num("bat-series") || 1;
    return {
      sys_voltage: (window.SYS || 12) * series,
      battery: { capacity_ah: num("bat-cap"), count: num("bat-qty") || 1,
                 type: txt("bat-type"), series: series },
      solar: { watts: num("sol-w"), count: num("sol-n") || 1,
               hours: num("sol-h"), mppt_eff: flt("sol-mppt", 0.97) },
      wind: { watts: num("wind-w"), factor: flt("wind-sp", 0.3) },
      generator: { kva: num("gen-kva"), hours: num("gen-h"), eff: flt("gen-eff", 0.85) },
      shore_amps: num("shore-a"),
      consumers: consumers,
      meta: titleData(),
    };
  }

  function buildPayload() {
    if (window.YE && typeof window.YE.payload === "function") return window.YE.payload();
    return fallbackPayload();
  }
  window.YE_buildPayload = buildPayload;

  // ── overlay ────────────────────────────────────────────────────────
  function overlay(msg) {
    var ov = I("reportOverlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "reportOverlay";
      ov.innerHTML = '<div class="box" id="reportBox"></div>';
      document.body.appendChild(ov);
    }
    I("reportBox").innerHTML = msg;
    ov.style.display = "flex";
  }
  function closeOverlay() { var ov = I("reportOverlay"); if (ov) ov.style.display = "none"; }

  function riskLine() {
    var st = window.YE && window.YE.state;
    var risks = (st && st.risks) || [];
    if (!st || !st.calc) {
      return "<div class='riskline'>Расчёт не получен: проверки рисков появятся, когда сервер ответит.</div>";
    }
    if (!risks.length) {
      return "<div class='riskline ok'>Проверки: замечаний нет — конфигурация проходит правила.</div>";
    }
    var crit = 0, warn = 0;
    risks.forEach(function (r) {
      if (r.severity === "critical") crit += 1;
      else if (r.severity === "warning") warn += 1;
    });
    return "<div class='riskline'>Найдено <b>" + risks.length + "</b> замечаний" +
      (crit ? " · критичных: " + crit : "") +
      (warn ? " · предупреждений: " + warn : "") +
      " — они войдут в отчёт.<br><button class='linkbtn' id='t-show-risks'>Показать риски</button></div>";
  }

  function titleForm(then) {
    var t = titleData();
    var current = t.audience || "owner";
    overlay("<h3>Титул отчёта</h3>" +
      "<div style='text-align:left;margin-top:12px;font-size:13px'>" +
      "<label>Судно<br><input id='t-vessel' value='" + escAttr(t.vessel) + "' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'></label>" +
      "<label style='display:block;margin-top:8px'>Владелец<br><input id='t-owner' value='" + escAttr(t.owner) + "' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'></label>" +
      "<label style='display:block;margin-top:8px'>Порт приписки<br><input id='t-port' value='" + escAttr(t.port) + "' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'></label>" +
      "<label style='display:block;margin-top:8px'>Версия PDF<br><select id='t-audience' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'>" +
      AUDIENCES.map(function (a) {
        return "<option value='" + a[0] + "'" + (a[0] === current ? " selected" : "") + ">" + a[1] + "</option>";
      }).join("") + "</select></label>" +
      "</div>" +
      riskLine() +
      "<button id='t-ok' style='margin-top:12px;background:#2dd4bf;border:none;padding:10px 22px;border-radius:10px;font-weight:700;cursor:pointer;color:#04241f'>Продолжить</button>");

    var show = I("t-show-risks");
    if (show) {
      show.onclick = function () {
        closeOverlay();
        var card = I("ye-risk-card");
        if (card && card.scrollIntoView) card.scrollIntoView({ block: "center", behavior: "smooth" });
      };
    }

    I("t-ok").onclick = function () {
      var t2 = {
        vessel: (I("t-vessel").value || "").trim() || "Судно",
        owner: (I("t-owner").value || "").trim(),
        port: (I("t-port").value || "").trim(),
        audience: I("t-audience").value || "owner",
      };
      saveTitle(t2);
      then();
    };
  }
  window.YE_titleForm = titleForm;

  // ── заказы ─────────────────────────────────────────────────────────
  function orders() {
    try { return JSON.parse(localStorage.getItem(ORDERS_KEY) || "{}"); }
    catch (e) { return {}; }
  }
  function saveOrders(o) { localStorage.setItem(ORDERS_KEY, JSON.stringify(o)); }

  function readyBox(orderId) {
    var token = (orders()[orderId] || {}).token || "";
    var aud = AUDIENCES.map(function (a) {
      return "<button data-aud='" + a[0] + "'>" + a[1] + "<small>" + a[2] + "</small></button>";
    }).join("");
    return "<h3>Отчёт готов</h3><p style='color:#94b8d0;font-size:12px;margin:4px 0'>" +
      "Выберите, для кого собрать PDF — числа одинаковые, меняется подача.</p>" +
      "<div class='aud'>" + aud + "</div>" +
      "<p><a href='" + API_BASE + "/report/" + orderId + "?token=" + encodeURIComponent(token) +
      "' target='_blank' style='color:#2dd4bf'>Открыть общий отчёт</a></p>" +
      "<button class='ghost' onclick='document.getElementById(\"reportOverlay\").style.display=\"none\"'>Готово</button>";
  }

  function wireReadyBox(orderId) {
    var box = I("reportBox");
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll("button[data-aud]"), function (btn) {
      btn.onclick = function () { openAudiencePdf(orderId, btn.getAttribute("data-aud")); };
    });
  }

  function openAudiencePdf(orderId, audience) {
    var o = orders()[orderId];
    if (!o) { overlay("<h3>Заказ не найден</h3><p>Попробуйте открыть отчёт по ссылке из письма.</p>"); return; }
    overlay("<h3>Собираем PDF…</h3><p style='color:#94b8d0;font-size:12px'>Версия: " +
      (AUDIENCE_LABEL[audience] || audience) + ". Это может занять до минуты.</p>");
    fetch(API_BASE + "/api/report/" + orderId + "/pdf?token=" + encodeURIComponent(o.token), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audience: audience }),
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) { throw new Error(describeHttp(r.status, t)); });
      }
      return r.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      overlay(readyBox(orderId));
      wireReadyBox(orderId);
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    }).catch(showError);
  }

  function poll(orderId) {
    var reported = false;
    var timer = setInterval(function () {
      var o = orders()[orderId];
      if (!o) { clearInterval(timer); return; }
      fetch(API_BASE + "/api/report/" + orderId + "/status?token=" + encodeURIComponent(o.token))
        .then(readJson)
        .then(function (d) {
          if (d.status === "done") {
            clearInterval(timer);
            overlay(readyBox(orderId));
            wireReadyBox(orderId);
          } else if (d.status === "generating") {
            overlay("<h3>Формируем отчёт…</h3><p style='color:#94b8d0;font-size:12px'>Это займёт до минуты.</p>");
          } else if (d.status === "awaiting_payment") {
            overlay("<h3>Ждём оплату…</h3><p style='color:#94b8d0;font-size:12px'>Оплатите заказ в открывшемся окне — отчёт соберётся автоматически.</p>");
          } else if (d.status === "payment_error" || d.status === "payment_failed") {
            clearInterval(timer);
            overlay("<h3>Оплата не прошла</h3><p style='font-size:12px'>Заказ не оплачен. Попробуйте создать отчёт ещё раз.</p>" +
              "<button class='ghost' onclick='document.getElementById(\"reportOverlay\").style.display=\"none\"'>Закрыть</button>");
          }
        })
        .catch(function (e) {
          if (reported) return;
          reported = true;
          showError(e);
        });
    }, 5000);
  }

  function start(orderId) {
    overlay("<h3>Открываем оплату…</h3><p style='color:#94b8d0;font-size:12px'>После оплаты вернитесь в приложение — отчёт соберётся автоматически.</p>");
    poll(orderId);
  }

  function sendOrder() {
    var payload;
    try { payload = buildPayload(); } catch (e) { alert("Не удалось собрать данные расчёта"); return; }
    if (!payload.consumers.length) { alert("Добавьте хотя бы одного потребителя"); return; }
    overlay("<h3>Создаём заказ…</h3>");
    fetch(API_BASE + "/api/report/create", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then(readJson).then(function (d) {
      if (!d.order_id) throw new Error(d.detail || "Ошибка создания заказа");
      var o = orders(); o[d.order_id] = { token: d.report_token, ts: Date.now() }; saveOrders(o);
      if (d.dev) { start(d.order_id); return; }
      if (!d.payment_url) { throw new Error(d.detail || "Ошибка создания платежа"); }
      window.open(d.payment_url, "_blank");
      start(d.order_id);
    }).catch(showError);
  }

  function onBuy() { titleForm(sendOrder); }

  var btn = document.createElement("button");
  btn.id = "reportBtn"; btn.textContent = "📄 AI-отчёт"; btn.onclick = onBuy;
  document.body.appendChild(btn);

  // восстановление незавершённых заказов
  var stored = orders();
  Object.keys(stored).forEach(function (id) {
    if (Date.now() - stored[id].ts < 86400000) poll(id);
  });
})();
