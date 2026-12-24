// tests/dom-smoke.js — интеграционный прогон страницы в headless Edge через CDP.
// Запуск: node tests/dom-smoke.js
// Поднимает python -m http.server, открывает index.html, проверяет F1-F4 маркеры.
"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const mockApi = require("./mock-api");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8765 + Math.floor(Math.random() * 200);
const CDP_PORT = 9300 + Math.floor(Math.random() * 400);
const BROWSERS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

const browser = BROWSERS.find((p) => fs.existsSync(p));
if (!browser) {
  console.log("  [SKIP] Edge/Chrome не найден — DOM-прогон пропущен");
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitHttp(url, attempts = 60) {
  return (async () => {
    for (let i = 0; i < attempts; i++) {
      try {
        const r = await fetch(url);
        if (r.ok) return r;
      } catch (e) { /* ещё не поднялся */ }
      await sleep(150);
    }
    throw new Error("не дождались " + url);
  })();
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ye-edge-"));
  const mock = await mockApi.start(0);
  const server = spawn("python", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1"], {
    cwd: ROOT, stdio: "ignore",
  });
  const edge = spawn(browser, [
    "--headless=new",
    "--remote-debugging-port=" + CDP_PORT,
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-dev-shm-usage",
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });

  const cleanup = () => {
    try { edge.kill(); } catch (e) {}
    try { server.kill(); } catch (e) {}
    try { mock.server.close(); } catch (e) {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  };

  try {
    await waitHttp("http://127.0.0.1:" + CDP_PORT + "/json/version");
    const appUrl = "http://127.0.0.1:" + PORT + "/index.html?api=" +
      encodeURIComponent("http://127.0.0.1:" + mock.port);
    await waitHttp("http://127.0.0.1:" + PORT + "/index.html");
    const target = await (await fetch(
      "http://127.0.0.1:" + CDP_PORT + "/json/new?" + encodeURIComponent(appUrl),
      { method: "PUT" },
    )).json();

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let seq = 0;
    const pending = new Map();
    const errors = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails || {};
        const text = (d.exception && d.exception.description) || d.text || "unknown";
        errors.push("exception: " + text.split("\n")[0]);
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        const text = (msg.params.args || []).map((a) => a.value || a.description || "").join(" ");
        if (text) errors.push("console.error: " + text.slice(0, 200));
      }
    };
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", {
        expression, returnByValue: true, awaitPromise: true,
      });
      if (r.exceptionDetails) {
        throw new Error("eval: " + (r.exceptionDetails.exception || {}).description);
      }
      return r.result.value;
    };

    await send("Runtime.enable");
    await send("Page.enable");
    await sleep(6000);

    const results = [];
    const check = (name, ok, extra) => {
      results.push({ name, ok, extra });
      console.log("  " + (ok ? "[OK]  " : "[FAIL]") + " " + name + (extra ? " — " + extra : ""));
    };

    const markers = await evaluate(`(() => {
      const $ = (id) => document.getElementById(id);
      const state = window.YE && window.YE.state;
      return {
        core: !!window.YE_CORE,
        ye: !!window.YE,
        wizard: !!$('ye-wizard'),
        scenarios: !!$('ye-scen-card'),
        risks: !!$('ye-risk-card'),
        riskItems: document.querySelectorAll('#ye-risk-list .warn-item').length,
        lenHeader: !!document.querySelector('th[data-ye=len]'),
        lenInputs: document.querySelectorAll('td[data-ye=len] input').length,
        rows: document.querySelectorAll('#tbody tr[data-id]').length,
        invRow: !!document.querySelector('#tbody tr.ye-inv-row'),
        schemeBtn: !!$('ye-btn-scheme'),
        previewBtn: !!$('ye-btn-preview'),
        status: ($('ye-status') || {}).textContent || '',
        source: state ? state.source : null,
        error: state ? state.error : null,
        calcConsumers: state && state.calc ? state.calc.consumers.length : null,
        payloadConsumers: window.YE ? window.YE.payload().consumers.length : null,
        firstLen: window.YE ? window.YE.payload().consumers[0].cable_len_m : null,
        href: location.href,
        title: document.title,
        bodyText: (document.body ? document.body.innerText : '').slice(0, 160),
      };
    })()`);
    check("engine-core и engine-client загружены", markers.core && markers.ye,
      "href=" + markers.href + ", title=" + JSON.stringify(markers.title) + ", text=" + JSON.stringify(markers.bodyText));
    check("мастер ввода", markers.wizard);
    check("карточка сценариев", markers.scenarios);
    check("карточка рисков", markers.risks, "пунктов: " + markers.riskItems);
    check("колонка L, м в таблице", markers.lenHeader && markers.lenInputs === markers.rows,
      "строк: " + markers.rows + ", полей: " + markers.lenInputs);

    const layout = await evaluate(`(() => {
      const area = document.querySelector('.table-area');
      const table = document.getElementById('main-table');
      return {
        vw: window.innerWidth, vh: window.innerHeight,
        areaW: area ? area.clientWidth : 0,
        areaScroll: area ? area.scrollWidth : 0,
        tableW: table ? table.scrollWidth : 0,
        pageW: document.documentElement.scrollWidth,
      };
    })()`);
    check("таблица цепей помещается в центральную панель",
      layout.tableW > 0 && layout.tableW <= layout.areaW + 4,
      "таблица=" + layout.tableW + "px, панель=" + layout.areaW + "px, окно=" + layout.vw + "px");

    await send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const narrow = await evaluate(`(() => {
      const a = document.querySelector('.table-area');
      return { overflowX: getComputedStyle(a).overflowX, scrollable: a.scrollWidth > a.clientWidth };
    })()`);
    await send("Emulation.clearDeviceMetricsOverride");
    check("на узком окне таблица доступна через прокрутку", narrow.overflowX === "auto",
      "overflow-x=" + narrow.overflowX + ", scrollable=" + narrow.scrollable);
    check("кнопки «Схема» и «Превью»", markers.schemeBtn && markers.previewBtn);
    check("payload содержит длины", markers.payloadConsumers !== null && markers.firstLen !== null,
      "первая длина: " + markers.firstLen);
    check("расчёт пришёл с сервера (мок /api/config)", markers.source === "backend",
      "source=" + markers.source + (markers.error ? ", error=" + markers.error : "") +
      (markers.calcConsumers !== null ? ", цепей в дереве: " + markers.calcConsumers : ""));

    const scenario = await evaluate(`(() => {
      window.YE.setScenario('solar_only');
      return { nums: (document.getElementById('ye-scen-nums') || {}).textContent || '',
               bal: (document.getElementById('r-bal') || {}).textContent || '' };
    })()`);
    check("переключение сценария пересчитывает баланс",
      scenario.nums.indexOf("Баланс") !== -1 && scenario.bal.length > 0,
      "r-bal: " + scenario.bal.trim());
    await evaluate("window.YE.setScenario('with_all')");

    const scheme = await evaluate(`(() => {
      window.YE.openScheme();
      const svg = document.getElementById('ye-svg');
      const nodes = svg ? svg.querySelectorAll('.ye-node').length : 0;
      const children = svg ? svg.childNodes.length : 0;
      window.YE.closeScheme();
      return { open: !!document.getElementById('ye-scheme'), nodes, children };
    })()`);
    check("схема строится: ноды потребителей", scheme.open && scheme.nodes > 0,
      "нод: " + scheme.nodes);

    const preview = await evaluate(`(() => {
      window.YE.openPreview();
      const body = document.getElementById('ye-pv-body');
      const text = body ? body.textContent : '';
      const tables = body ? body.querySelectorAll('table').length : 0;
      window.YE.closePreview();
      return { open: !!document.getElementById('ye-preview'), text, tables,
               calc: !!window.YE.state.calc, source: window.YE.state.source, error: window.YE.state.error };
    })()`);
    check("превью отчёта: баланс, цепи, риски",
      preview.open && preview.tables >= 2 && preview.text.indexOf("Найденные риски") !== -1,
      "таблиц: " + preview.tables + ", calc=" + preview.calc + ", src=" + preview.source +
      ", err=" + preview.error + ", text=" + JSON.stringify(preview.text.slice(0, 120)));

    const added = await evaluate(`(() => {
      window.addCon({name:'Смоук-лебёдка', cat:'anchor', priority:'essential', power:800, v:12, qty:1, hours:0.2, load:'motor', len:6});
      const c = window.consumers[window.consumers.length - 1];
      const p = window.YE.payload().consumers.slice(-1)[0];
      const tr = document.querySelector('#tbody tr[data-id="' + c.id + '"]');
      const lenInput = tr ? tr.querySelector('td[data-ye=len] input') : null;
      return { id: c.id, isMotor: p.is_motor, len: p.cable_len_m,
               inputLen: lenInput ? lenInput.value : null, rows: document.querySelectorAll('#tbody tr[data-id]').length };
    })()`);
    check("мотор уходит с ×3 флагом и длиной", added.isMotor === true && added.len === 6,
      "len=" + added.len + ", строк=" + added.rows);

    const changed = await evaluate(`(() => {
      const id = ${JSON.stringify(added.id)};
      window.YE.setLen(id, 9);
      const p = window.YE.payload().consumers.slice(-1)[0];
      const draft = JSON.parse(localStorage.getItem('yachtelec_draft_v1') || '{}');
      const saved = (draft.consumers || []).filter((c) => c.id === id)[0];
      return { len: p.cable_len_m, savedLen: saved ? saved.len : null };
    })()`);
    check("правка длины в таблице меняет payload и черновик",
      changed.len === 9 && changed.savedLen === 9, "payload=" + changed.len + ", draft=" + changed.savedLen);

    const ac = await evaluate(`(() => {
      window.addCon({name:'Смоук-чайник', cat:'ac', priority:'comfort', power:1500, v:220, qty:1, hours:0.5, load:'resistive', len:3});
      const c = window.consumers[window.consumers.length - 1];
      return { id: c.id, p: window.YE.payload().consumers.slice(-1)[0] };
    })()`);
    await sleep(2000);
    const inverter = await evaluate(`(() => {
      const row = document.querySelector('#tbody tr.ye-inv-row');
      const cards = Array.prototype.slice.call(document.querySelectorAll('.panel.right .r-card'));
      const acCard = cards.filter(function (c) { return /AC 220/.test(c.textContent); })[0];
      return {
        row: !!row,
        text: row ? row.textContent.replace(/\\s+/g, ' ').trim() : '',
        acText: acCard ? acCard.textContent.replace(/\\s+/g, ' ').trim() : '',
      };
    })()`);
    check("AC-потребитель уходит как 220 В", ac.p.voltage === 220);
    check("строка инвертора появляется в таблице автоматически",
      inverter.row && /Инвертор/.test(inverter.text), inverter.text.slice(0, 80));
    check("блок инвертора показывает ток шины, кабель и F",
      /Ток шины/.test(inverter.acText) && /Главный F/.test(inverter.acText) &&
      /Кабель инвертора/.test(inverter.acText), inverter.acText.slice(-120));

    const card = await evaluate(`(() => {
      window.YE.openScheme();
      const svg = document.getElementById('ye-svg');
      const g = svg.querySelector('.ye-node');
      const r = g.querySelector('rect');
      const box = svg.getBoundingClientRect();
      const clientX = box.left + (+r.getAttribute('x') + 30) / 800 * box.width;
      const clientY = box.top + (+r.getAttribute('y') + 15) / 470 * box.height;
      g.dispatchEvent(new PointerEvent('pointerdown', {clientX, clientY, bubbles: true}));
      window.dispatchEvent(new PointerEvent('pointerup', {clientX, clientY, bubbles: true}));
      const h4 = document.querySelector('#ye-card h4');
      const kv = document.querySelectorAll('#ye-card .ye-kv').length;
      return { title: h4 ? h4.textContent.trim() : '', rows: kv };
    })()`);
    check("клик по ноде открывает карточку цепи", card.title.length > 0 && card.rows >= 5,
      card.title + ", полей: " + card.rows);

    const drag = await evaluate(`(() => {
      const svg = document.getElementById('ye-svg');
      const g = svg.querySelector('.ye-node');
      const r = g.querySelector('rect');
      const box = svg.getBoundingClientRect();
      const px = (x, y) => ({
        clientX: box.left + x / 800 * box.width,
        clientY: box.top + y / 470 * box.height,
      });
      const before = window.consumers[0].len;
      const a = px(+r.getAttribute('x') + 30, +r.getAttribute('y') + 15);
      const b = px(+r.getAttribute('x') + 130, +r.getAttribute('y') + 15);
      g.dispatchEvent(new PointerEvent('pointerdown', Object.assign({bubbles: true}, a)));
      window.dispatchEvent(new PointerEvent('pointermove', Object.assign({bubbles: true}, b)));
      window.dispatchEvent(new PointerEvent('pointerup', Object.assign({bubbles: true}, b)));
      return { before: before, after: window.consumers[0].len };
    })()`);
    check("перенос ноды пересчитывает длину трассы",
      Math.abs(Number(drag.after) - Number(drag.before) - 2) < 0.01,
      drag.before + " м → " + drag.after + " м");

    const live = await evaluate(`(() => {
      window.YE.openPreview();
      const body = () => (document.getElementById('ye-pv-body') || {}).textContent || '';
      const hasAc = body().indexOf('Смоук-чайник') !== -1;
      window.addCon({name:'Превью-тест', cat:'comfort', priority:'comfort', power:20, v:12, qty:1, hours:1, load:'resistive', len:2});
      return { hasAc: hasAc, id: window.consumers[window.consumers.length - 1].id };
    })()`);
    await sleep(2200);
    const liveText = await evaluate("(document.getElementById('ye-pv-body') || {}).textContent || ''");
    check("превью обновляется без закрытия", live.hasAc && liveText.indexOf("Превью-тест") !== -1);
    await evaluate(`(() => { window.YE.closeScheme(); window.YE.closePreview(); window.delCon(${JSON.stringify(live.id)}); })()`);

    const wizard = await evaluate(`(() => {
      window.YE_titleForm(function () {});
      const formOpen = !!document.getElementById('t-vessel');
      document.getElementById('t-vessel').value = 'Аркона';
      document.getElementById('t-owner').value = 'Тест';
      document.getElementById('t-ok').click();
      const step = document.querySelector('#ye-wizard .ye-wstep[data-step="1"]');
      let meta = {};
      try { meta = JSON.parse(localStorage.getItem('yachtelec_title') || '{}'); } catch (e) {}
      const payload = window.YE.payload();
      const riskline = (document.querySelector('#reportOverlay .riskline') || {}).textContent || '';
      const ov = document.getElementById('reportOverlay');
      if (ov) ov.style.display = 'none';
      return { formOpen, done: step ? step.classList.contains('done') : false,
               vessel: meta.vessel, payloadVessel: payload.meta.vessel, riskline };
    })()`);
    check("мастер: шаг «Судно» открывает титул и сохраняет его",
      wizard.formOpen && wizard.done && wizard.vessel === "Аркона" && wizard.payloadVessel === "Аркона",
      "vessel=" + wizard.vessel + ", payload=" + wizard.payloadVessel);
    check("в форме отчёта показаны риски до генерации",
      /замечан|Проверки/.test(wizard.riskline), wizard.riskline.slice(0, 100));

    const titled = await evaluate(`(() => {
      window.YE.openPreview();
      const text = (document.getElementById('ye-pv-body') || {}).textContent || '';
      window.YE.closePreview();
      return text;
    })()`);
    check("превью показывает сохранённый титул", titled.indexOf("Аркона") !== -1);

    await evaluate(`(() => { const ids = [${JSON.stringify(added.id)}, ${JSON.stringify(ac.id)}]; ids.forEach(function (id) { window.delCon(id); }); })()`);
    await sleep(800);

    const persist = await evaluate(`(() => {
      const el = document.getElementById('sol-h');
      el.value = '7';
      el.dispatchEvent(new Event('input', {bubbles: true}));
      return el.value;
    })()`);
    await sleep(900);
    await send("Runtime.evaluate", { expression: "location.reload()" });
    await sleep(7000);
    const restored = await evaluate(`(() => {
      const el = document.getElementById('sol-h');
      const rows = document.querySelectorAll('#tbody tr[data-id]').length;
      const lens = document.querySelectorAll('td[data-ye=len] input').length;
      const st = window.YE && window.YE.state;
      return { hours: el ? el.value : null, rows, lens,
               source: st ? st.source : null, consumers: st && st.calc ? st.calc.consumers.length : null };
    })()`);
    check("черновик переживает перезагрузку (поля и потребители)",
      persist === "7" && restored.hours === "7" && restored.rows > 0 && restored.rows === restored.lens,
      "sol-h=" + restored.hours + ", строк=" + restored.rows + ", полей=" + restored.lens);
    check("после перезагрузки расчёт снова с сервера", restored.source === "backend",
      "source=" + restored.source + ", цепей: " + restored.consumers);

    // ── платный сценарий на моке: форма → заказ → статус → PDF по аудитории ──
    const reportStart = await evaluate(`(() => {
      window.open = function (u) { window.__opened = String(u); return null; };
      const btn = document.getElementById('reportBtn');
      if (btn) btn.click();
      const formOpen = !!document.getElementById('t-vessel');
      if (formOpen) {
        document.getElementById('t-vessel').value = 'Аркона';
        document.getElementById('t-audience').value = 'captain';
        document.getElementById('t-ok').click();
      }
      return { formOpen };
    })()`);
    await sleep(8000);
    const ready = await evaluate(`(() => {
      const box = document.getElementById('reportBox');
      return { text: box ? box.textContent : '',
               auds: document.querySelectorAll('#reportBox button[data-aud]').length };
    })()`);
    const created = mock.state.createPayloads.slice(-1)[0] || null;
    check("форма отчёта создаёт заказ с титулом и аудиторией",
      reportStart.formOpen && !!created && created.consumers.length > 0 &&
      created.meta && created.meta.audience === "captain" && created.meta.vessel === "Аркона",
      "потребителей: " + (created ? created.consumers.length : 0) +
      ", audience=" + (created && created.meta ? created.meta.audience : null));
    check("статус done → четыре версии PDF", /Отчёт готов/.test(ready.text) && ready.auds === 4,
      "кнопок: " + ready.auds);

    await evaluate(`(() => {
      const b = document.querySelector('#reportBox button[data-aud="expert"]');
      if (b) b.click();
    })()`);
    await sleep(2000);
    const pdf = await evaluate("({ opened: window.__opened || '', " +
      "text: (document.getElementById('reportBox') || {}).textContent || '' })");
    const lastPdf = mock.state.pdfRequests.slice(-1)[0] || null;
    check("PDF по аудитории запрашивается и открывается",
      pdf.opened.indexOf("blob:") === 0 && !!lastPdf && lastPdf.audience === "expert" &&
      /Отчёт готов/.test(pdf.text),
      "audience=" + (lastPdf && lastPdf.audience) + ", url=" + pdf.opened.slice(0, 24));

    // ошибки бэкенда: голый текст 500 и JSON 502 не должны превращаться в "Unexpected token"
    mock.state.failCreate = true;
    await evaluate(`(() => {
      window.open = function (u) { window.__opened = String(u); return null; };
      document.getElementById('reportBtn').click();
      const ok = document.getElementById('t-ok');
      if (ok) ok.click();
    })()`);
    await sleep(1500);
    const failText = await evaluate("(document.getElementById('reportBox') || {}).textContent || ''");
    check("ошибка 500 без JSON показывается понятно",
      /HTTP 500/.test(failText) && /Internal Server Error/.test(failText) &&
      !/Unexpected token/.test(failText),
      JSON.stringify(failText.slice(0, 120)));

    mock.state.failCreate = "json502";
    await evaluate(`(() => {
      document.getElementById('reportBtn').click();
      const ok = document.getElementById('t-ok');
      if (ok) ok.click();
    })()`);
    await sleep(1500);
    const fail502 = await evaluate("(document.getElementById('reportBox') || {}).textContent || ''");
    check("ошибка 502 с detail показывается как есть",
      /HTTP 502/.test(fail502) && /ЮKassa/.test(fail502) && !/Unexpected token/.test(fail502),
      JSON.stringify(fail502.slice(0, 120)));
    mock.state.failCreate = false;

    check("нет JS-исключений", errors.length === 0, errors.slice(0, 4).join(" | "));

    const failed = results.filter((r) => !r.ok).length;
    console.log("\n=== " + (results.length - failed) + " passed, " + failed + " failed ===");
    ws.close();
    cleanup();
    process.exit(failed ? 1 : 0);
  } catch (e) {
    console.error("  [FAIL] " + (e && e.message ? e.message : e));
    cleanup();
    process.exit(1);
  }
}

main();
