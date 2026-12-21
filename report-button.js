/**
 * YachtElec — кнопка «AI-отчёт».
 * Подключение в index.html перед </body>:
 *   <script src="report-button.js"><\/script>
 * В файле ниже замените API_BASE на адрес бэкенда (yachtelec-api.rumb.top).
 */
(function () {
  "use strict";
  var API_BASE = "https://yachtelec-api.rumb.top";

  if (document.getElementById("reportBtn")) return;

  var style = document.createElement("style");
  style.textContent = [
    "#reportBtn{position:fixed;right:16px;bottom:16px;z-index:999;padding:12px 18px;",
    "background:linear-gradient(135deg,#14b8a6,#2dd4bf);color:#04241f;font-weight:700;",
    "border:none;border-radius:12px;cursor:pointer;box-shadow:0 6px 24px rgba(45,212,191,.35);font-size:14px}",
    "#reportBtn:hover{filter:brightness(1.1)}",
    "#reportOverlay{position:fixed;inset:0;background:rgba(4,10,20,.85);z-index:998;display:none;",
    "align-items:center;justify-content:center;color:#e8f4f8;font-family:Segoe UI,Roboto,sans-serif}",
    "#reportOverlay .box{background:#0b1525;border:1px solid rgba(45,212,191,.35);border-radius:16px;",
    "padding:24px;max-width:340px;text-align:center}",
  ].join("");
  document.head.appendChild(style);

  function I(id) { return document.getElementById(id); }
  function num(id) { return +((I(id) || {}).value) || 0; }
  function txt(id) { return ((I(id) || {}).value) || ""; }
  function flt(id, d) { var v = parseFloat(txt(id)); return isNaN(v) ? d : v; }

  function buildPayload() {
    var consumers = (window.consumers || []).filter(function (c) { return c.active; }).map(function (c) {
      return { name: c.name, power: +c.power, qty: c.qty, hours: c.hours,
               voltage: c.v, load: c.load, priority: c.priority, category: c.cat, active: true };
    });
    return {
      sys_voltage: window.SYS || 12,
      battery: { capacity_ah: num("bat-cap"), count: num("bat-qty") || 1,
                 type: txt("bat-type"), series: num("bat-series") || 1 },
      solar: { watts: num("sol-w"), count: num("sol-n") || 1,
               hours: num("sol-h"), mppt_eff: flt("sol-mppt", 0.97) },
      wind: { watts: num("wind-w"), factor: flt("wind-sp", 0.3) },
      generator: { kva: num("gen-kva"), hours: num("gen-h"), eff: flt("gen-eff", 0.85) },
      shore_amps: num("shore-a"),
      consumers: consumers,
      meta: titleData()
    };
  }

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

  function titleData() {
    try { return JSON.parse(localStorage.getItem("yachtelec_title") || "{}"); }
    catch (e) { return {}; }
  }
  function saveTitle(t) { localStorage.setItem("yachtelec_title", JSON.stringify(t)); }

  function titleForm(then) {
    var t = titleData();
    overlay("<h3>Титул отчёта</h3>" +
      "<div style='text-align:left;margin:12px 0;font-size:13px'>" +
      "<label>Судно<br><input id='t-vessel' value='" + (t.vessel || "") + "' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'></label>" +
      "<label style='display:block;margin-top:8px'>Владелец<br><input id='t-owner' value='" + (t.owner || "") + "' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'></label>" +
      "<label style='display:block;margin-top:8px'>Порт приписки<br><input id='t-port' value='" + (t.port || "") + "' style='width:100%;padding:7px;border-radius:8px;border:1px solid #2dd4bf55;background:#0e1b2e;color:#e8f4f8'></label>" +
      "</div>" +
      "<button id='t-ok' style='background:#2dd4bf;border:none;padding:10px 22px;border-radius:10px;font-weight:700;cursor:pointer;color:#04241f'>Продолжить</button>");
    I("t-ok").onclick = function () {
      var t2 = { vessel: (I("t-vessel").value || "").trim() || "Судно",
                 owner: (I("t-owner").value || "").trim(),
                 port: (I("t-port").value || "").trim() };
      saveTitle(t2);
      then();
    };
  }

  function orders() {
    try { return JSON.parse(localStorage.getItem("yachtelec_orders") || "{}"); }
    catch (e) { return {}; }
  }
  function saveOrders(o) { localStorage.setItem("yachtelec_orders", JSON.stringify(o)); }

  function poll(orderId) {
    var t = setInterval(function () {
      fetch(API_BASE + "/api/report/" + orderId + "/status?token=" + orders()[orderId].token)
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.status === "done") {
            clearInterval(t);
            overlay("<h3>Отчёт готов</h3><p style='margin:12px 0'><a href='" + API_BASE + d.report_url +
                    "' target='_blank' style='color:#2dd4bf'>Открыть отчёт</a></p>" +
                    "<button onclick='document.getElementById(&quot;reportOverlay&quot;).style.display=&quot;none&quot;' " +
                    "style='background:#2dd4bf;border:none;padding:8px 20px;border-radius:10px;font-weight:700;cursor:pointer'>Готово</button>");
          } else if (d.status === "generating") {
            overlay("<h3>Формируем отчёт…</h3><p>Это займёт до минуты.</p>");
          }
        })
        .catch(function () {});
    }, 5000);
  }

  function start(orderId) {
    overlay("<h3>Открываем оплату…</h3><p>После оплаты вернитесь в приложение — отчёт соберётся автоматически.</p>");
    poll(orderId);
  }

  function sendOrder() {
    var payload;
    try { payload = buildPayload(); } catch (e) { alert("Не удалось собрать данные расчёта"); return; }
    if (!payload.consumers.length) { alert("Добавьте хотя бы одного потребителя"); return; }
    overlay("<h3>Создаём заказ…</h3>");
    fetch(API_BASE + "/api/report/create", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); }).then(function (d) {
      var o = orders(); o[d.order_id] = { token: d.report_token, ts: Date.now() }; saveOrders(o);
      if (d.dev) { start(d.order_id); return; }   // dev-режим: сразу генерация
      if (!d.payment_url) { throw new Error(d.detail || "Ошибка создания платежа"); }
      window.open(d.payment_url, "_blank");
      start(d.order_id);
    }).catch(function (e) { overlay("<h3>Ошибка</h3><p>" + (e.message || e) + "</p>"); });
  }

  function onBuy() {
    titleForm(sendOrder);
  }

  var btn = document.createElement("button");
  btn.id = "reportBtn"; btn.textContent = "📄 AI-отчёт"; btn.onclick = onBuy;
  document.body.appendChild(btn);

  // восстановление незавершённых заказов
  var stored = orders();
  Object.keys(stored).forEach(function (id) {
    if (Date.now() - stored[id].ts < 86400000) poll(id);
  });
})();
