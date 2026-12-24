/* Мини-апа «Номера». Vanilla JS, без сборки. */
(() => {
  "use strict";

  const tg = window.Telegram && window.Telegram.WebApp;
  const I = window.I18N;
  const t = s => I.t(s);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const RU_LETTERS = "АВЕКМНОРСТУХ";
  const LAT = "ABEKMHOPCTYX";            // те же начертания латиницей: шрифт номера без кириллицы
  const LATIN = "ABCDEFGHJKLMNPRSTUVWXYZ";
  const DIGITS = "0123456789";

  const state = {
    user: null, ai: false, energy: { current: 0, max: 30, next_in: 0 }, packs: [],
    settings: { mode: "ru", countries: [] }, countries: [], garage: [], stats: {},
    current: null, rolling: false, tab: "spin",
    feed: { count: 0, rare: 0, best: null, es: null },
  };

  /* ------------------------------------------------------------ Telegram */
  if (tg) {
    tg.ready(); tg.expand();
    try { tg.setHeaderColor("#0A0A0C"); tg.setBackgroundColor("#0A0A0C"); tg.setBottomBarColor("#0A0A0C"); } catch (e) { /* старый клиент */ }
    try { tg.disableVerticalSwipes(); } catch (e) { /* старый клиент */ }
  }
  const hf = (kind, arg) => { try { tg.HapticFeedback[kind](arg); } catch (e) { /* нет вибро */ } };
  const haptic = { tap: () => hf("impactOccurred", "light"), hit: () => hf("impactOccurred", "medium"), heavy: () => hf("impactOccurred", "heavy"), ok: () => hf("notificationOccurred", "success"), warn: () => hf("notificationOccurred", "warning"), tick: () => hf("selectionChanged") };

  /* ------------------------------------------------------------ API */
  async function api(path, body) {
    const headers = { "X-Init-Data": (tg && tg.initData) || "" };
    const opt = body ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers };
    const r = await fetch("api/" + path, opt);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || t("Нет связи с сервером")), { code: data.error, data });
    return data;
  }

  /* ------------------------------------------------------------ TGS-иконки */
  const iconCache = new Map();
  const loadIcon = name => {
    if (!iconCache.has(name)) iconCache.set(name, fetch("static/icons/" + name + ".tgs?v=5").then(r => r.arrayBuffer()).then(b => JSON.parse(window.pako.ungzip(new Uint8Array(b), { to: "string" }))));
    return iconCache.get(name);
  };
  function mountIcons(root = document) {
    if (!window.lottie || !window.pako) return;
    $$(".ico[data-icon]", root).forEach(async el => {
      if (el.dataset.mounted) return;
      el.dataset.mounted = "1";
      try {
        const anim = window.lottie.loadAnimation({ container: el, renderer: "svg", loop: false, autoplay: false, animationData: await loadIcon(el.dataset.icon) });
        el._anim = anim;
        anim.addEventListener("DOMLoaded", () => anim.goToAndStop(anim.totalFrames - 1, true));
      } catch (e) { /* иконка необязательна */ }
    });
  }
  const playIcon = el => { if (el && el._anim) el._anim.goToAndPlay(0, true); };

  /* ------------------------------------------------------------ Формат */
  const group = n => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const fmtMoney = (n, cur) => cur === "RUB" ? group(n || 0) + " ₽" : "$" + group(n || 0);
  const priceOf = (plate, ev) => plate.country === "RU" ? [ev.price_rub, "RUB"] : [ev.price_usd, "USD"];
  const priceText = (plate, ev) => fmtMoney(...priceOf(plate, ev));
  const pad = n => (n < 10 ? "0" : "") + n;
  const clock = () => { const d = new Date(); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); };
  const fmtTimer = sec => { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ":" + pad(sec % 60); };
  const countryName = code => I.country(code, (state.countries.find(c => c.code === code) || { name: code }).name);
  const tierName = ev => I.tier(ev.tier, ev.tier_name);
  const flagSrc = code => `static/img/flags/${code.toLowerCase()}.svg`;
  const ball = (code, cls = "") => `<i class="ball ${cls}"><img src="${flagSrc(code)}" alt=""></i>`;
  const place = plate => countryName(plate.country) + (plate.region_name && plate.region_name !== countryName(plate.country) && I.lang === "ru" ? " · " + plate.region_name : "");

  /* ------------------------------------------------------------ Номер */
  const glyph = ch => { const i = RU_LETTERS.indexOf(ch); return i >= 0 ? LAT[i] : ch; };
  const kind = ch => DIGITS.includes(ch) ? "d" : (RU_LETTERS.includes(ch) || /[A-Z]/.test(ch)) ? "l" : "x";
  const alphabet = ch => DIGITS.includes(ch) ? DIGITS : RU_LETTERS.includes(ch) ? LAT : /[A-Z]/.test(ch) ? LATIN : "";
  const slot = (ch, cls = "") => `<span class="slot ${kind(ch)} ${cls}" data-final="${esc(glyph(ch))}" data-alpha="${alphabet(ch)}">${esc(glyph(ch))}</span>`;
  const slots = (str, cls) => Array.from(str).map(c => c === " " ? '<span class="gap"></span>' : slot(c, cls)).join("");
  const unitsOf = str => Array.from(str).reduce((a, c) => a + (c === " " ? .16 : DIGITS.includes(c) ? .56 : /[A-ZА-Я]/.test(c) ? .64 : c.charCodeAt(0) > 0x2E80 ? 1.02 : .5), 0);
  const fit = (str, room, max = 18.6) => Math.min(max, room / unitsOf(str)).toFixed(2);

  function plateHTML(p) {
    const st = p.style, x = p.parts, cc = p.country;
    if (st === "ru") {
      return `<div class="plate plate-ru"><div class="plate-main"><div class="chars">${slot(x.l1, "sm")}<span class="gap"></span>${slots(x.digits)}<span class="gap"></span>${slot(x.l2, "sm")}${slot(x.l3, "sm")}</div></div>
        <div class="plate-region"><div class="chars">${slots(x.region)}</div><div class="region-foot"><span>RUS</span><i class="tricolor"></i></div></div></div>`;
    }
    if (st === "us") return `<div class="plate plate-us"><div class="plate-state">${esc((p.region_name || "").toUpperCase())}</div><div class="plate-main"><div class="chars" style="font-size:${fit(p.text, 88, 14)}cqw">${slots(p.text)}</div></div></div>`;
    if (st === "ae") { const s = x.code + " " + x.num; return `<div class="plate plate-ae"><div class="plate-strip">${esc(x.emirate.toUpperCase())}</div><div class="plate-main"><div class="chars" style="font-size:${fit(s, 66)}cqw">${slots(s)}</div></div></div>`; }
    if (st === "jp" || st === "kr" || st === "cn" || st === "gb") return `<div class="plate plate-${st}"><div class="plate-main"><div class="chars" style="font-size:${fit(p.text, 88, 16)}cqw">${slots(p.text)}</div></div></div>`;
    return `<div class="plate plate-${st}"><div class="plate-strip"><img src="${flagSrc(cc)}" alt=""><span>${cc}</span></div><div class="plate-main"><div class="chars" style="font-size:${fit(p.text, 78, 16.5)}cqw">${slots(p.text)}</div></div></div>`;
  }
  const framed = (p, lip = "НОМЕРА", color = "") => `<div class="pf" ${color ? `style="--tier:${color}"` : ""}>${plateHTML(p)}<div class="pf-lip"><span>${esc(lip)}</span></div><div class="pf-glare"></div></div>`;
  const mini = (p, cls = "mini") => `<span class="pw ${cls}">${plateHTML(p)}</span>`;
  const ruPlate = (l1, digits, l2, l3, region) => ({ style: "ru", country: "RU", region_name: "", parts: { l1, digits, l2, l3, region }, text: `${l1}${digits}${l2}${l3} ${region}` });

  function startRolling(root) {
    const list = $$(".slot", root).filter(s => s.dataset.alpha);
    list.forEach(s => s.classList.add("is-rolling"));
    const tick = () => list.forEach(s => { const a = s.dataset.alpha; s.textContent = a[Math.floor(Math.random() * a.length)]; });
    tick();
    const timer = setInterval(tick, 55);
    return () => clearInterval(timer);
  }
  function settle(root, step = 85) {
    const list = $$(".slot", root);
    return new Promise(resolve => {
      if (!list.length) return resolve();
      list.forEach((s, i) => setTimeout(() => {
        s.textContent = s.dataset.final; s.classList.remove("is-rolling"); s.classList.add("is-stamp");
        haptic.tick();
        if (i === list.length - 1) setTimeout(resolve, 260);
      }, i * step));
    });
  }
  function countUp(el, to, cur, ms = 900) {
    if (!to) { el.textContent = fmtMoney(0, cur); return; }
    const t0 = performance.now();
    const step = now => { const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 4); el.textContent = fmtMoney(to * e, cur); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }

  /* ------------------------------------------------------------ Параллакс */
  const plx = { tx: 0, ty: 0, x: 0, y: 0, last: 0 };
  const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
  function onTilt(beta, gamma) { plx.tx = clamp(gamma / 28); plx.ty = clamp((beta - 42) / 28); plx.last = performance.now(); }
  window.addEventListener("deviceorientation", e => { if (e.gamma != null && e.beta != null) onTilt(e.beta, e.gamma); });
  try {
    if (tg && tg.DeviceOrientation && tg.DeviceOrientation.start) {
      tg.DeviceOrientation.start({ refresh_rate: 60 });
      tg.onEvent("deviceOrientationChanged", () => onTilt(tg.DeviceOrientation.beta * 57.3, tg.DeviceOrientation.gamma * 57.3));
    }
  } catch (e) { /* датчик недоступен */ }
  window.addEventListener("pointermove", e => { plx.tx = clamp((e.clientX / innerWidth - .5) * 2); plx.ty = clamp((e.clientY / innerHeight - .5) * 2); plx.last = performance.now(); });
  $$(".plx").forEach(el => el.style.setProperty("--d", el.dataset.depth));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  requestAnimationFrame(function loop(now) {
    if (!document.hidden) {
      if (now - plx.last > 1800 && !reduced) { plx.tx = Math.sin(now / 1900) * .42; plx.ty = Math.cos(now / 2600) * .3; }   // без наклона сцена слегка дышит
      plx.x += (plx.tx - plx.x) * .08; plx.y += (plx.ty - plx.y) * .08;
      document.documentElement.style.setProperty("--px", plx.x.toFixed(3));
      document.documentElement.style.setProperty("--py", plx.y.toFixed(3));
      fxStep();
    }
    requestAnimationFrame(loop);
  });

  /* ------------------------------------------------------------ Искры при приземлении */
  const fx = $("#fx"), fxc = fx.getContext("2d");
  let sparks = [];
  function fxResize() { const r = fx.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); fx.width = r.width * d; fx.height = r.height * d; fxc.setTransform(d, 0, 0, d, 0, 0); }
  function burst(color, power) {
    if (reduced) return;
    fxResize();
    const r = fx.getBoundingClientRect(), cx = r.width / 2, cy = r.height * .5, n = Math.round(10 + power * 70);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * (4 + power * 9);
      sparks.push({ x: cx + Math.cos(a) * r.width * .3, y: cy + Math.sin(a) * 18, vx: Math.cos(a) * v, vy: Math.sin(a) * v * .7 - 2.5, life: 1, s: 1 + Math.random() * 2.4, c: Math.random() < .45 ? "#FFFFFF" : color });
    }
  }
  function fxStep() {
    if (!sparks.length) return;
    const r = fx.getBoundingClientRect();
    fxc.clearRect(0, 0, r.width, r.height);
    sparks = sparks.filter(p => p.life > 0);
    for (const p of sparks) {
      p.x += p.vx; p.y += p.vy; p.vy += .22; p.vx *= .985; p.life -= .018;
      fxc.globalAlpha = Math.max(0, p.life); fxc.strokeStyle = p.c; fxc.lineWidth = p.s; fxc.lineCap = "round";
      fxc.beginPath(); fxc.moveTo(p.x, p.y); fxc.lineTo(p.x - p.vx * 2.2, p.y - p.vy * 2.2); fxc.stroke();
    }
    fxc.globalAlpha = 1;
  }

  /* ------------------------------------------------------------ Экран: крутить */
  const scene = $("#scene"), rig = $("#rig"), result = $("#result"), btnSpin = $("#btn-spin");
  const demoPlate = () => Object.assign(ruPlate("А", "777", "А", "А", "777"), { region_name: "Москва" });
  const speedBtn = $("#spin-speed");
  const prefKey = key => "plates:" + state.user?.id + ":" + key;
  function pref(key, value) {
    try {
      if (value !== undefined) localStorage.setItem(prefKey(key), String(value));
      return Number(localStorage.getItem(prefKey(key)) || 0);
    } catch { return 0; }
  }
  function speed(mode) {
    state.speed = [1, 1.5, 0][mode] ?? 1;
    scene.dataset.speed = state.speed;
    speedBtn.textContent = state.speed ? String(state.speed).replace(".",",")+"×" : "Миг";
    speedBtn.setAttribute("aria-label", "Скорость прокрутки · " + (state.speed ? speedBtn.textContent : "Без анимации"));
  }
  speed(0);
  speedBtn.onclick = () => {
    if (state.rolling) return;
    const mode = state.speed === 1 ? 1 : state.speed ? 2 : 0;
    pref("speed", mode);
    speed(mode);
    haptic.tap();
    toast(state.speed ? "Скорость · " + speedBtn.textContent : "Мгновенно · без анимации");
  };
  const setSpinLabel = key => { $("#btn-spin-label").textContent = t(key); };

  const tilt = (plate, lip, color) => `<div class="rig-tilt">${framed(plate, lip, color)}</div>`;
  function mountPlate(plate, lip, color, cls = "") {
    const el = document.createElement("div");
    el.className = "rig-item " + cls;
    el.innerHTML = tilt(plate, lip, color);
    rig.appendChild(el);
    return el;
  }
  function dropOld() {
    $$(".rig-item", rig).forEach(el => { el.className = "rig-item rig-out"; setTimeout(() => el.remove(), 380); });
  }
  function setTier(color) { $("#app").style.setProperty("--tier", color); }

  function renderResult(plate, ev, box = result, animate = true) {
    box.style.setProperty("--tier", ev.tier_color);
    $(".tier span", box).textContent = tierName(ev);
    $(".rank", box).textContent = ev.percentile <= 50 ? `${t("топ")} ${ev.percentile || "0.01"}%` : "";
    const [val, cur] = priceOf(plate, ev), priceEl = $(".price", box);
    if (box === result) { priceAnim++; livePrice = val; }      // живой счётчик открытия больше не трогает цену
    if (animate) countUp(priceEl, val, cur); else priceEl.textContent = fmtMoney(val, cur);
    $(".reasons", box).innerHTML = ev.reasons.map(r => `<li class="${r.points ? "" : "zero"}"><span>${esc(r.title)}</span><b>${r.points ? "+" + r.points : ""}</b></li>`).join("");
    const fact = $(".fact", box);
    if (fact) { fact.textContent = ev.fact || ""; fact.hidden = !ev.fact; }
    box.hidden = false;
  }
  function syncActions() {
    const roll = state.current, save = $("#btn-save");
    save.classList.toggle("is-done", !!(roll && roll.saved));
    $("span:last-child", save).textContent = t(roll && roll.saved ? "В гараже" : "В гараж");
    $("#btn-share").classList.remove("is-done");
    $("#btn-ai").hidden = !state.ai; $("#ai-box").hidden = true;
    const sell = $("#btn-sell"), price = roll && !roll.sold ? (roll.sell || 0) : 0;
    sell.hidden = !price && !(roll && roll.sold);
    sell.disabled = !!(roll && roll.sold);
    $("#btn-sell-label").textContent = roll && roll.sold ? t("Продано") : `${t("Продать за")} ${price} ${t("энергии")}`;
    const sm = $("#btn-sellm"), mp = roll && !roll.sold ? (roll.money || 0) : 0;
    sm.hidden = !mp;
    $("#btn-sellm-label").textContent = `${t("Продать за")} ${fmtMoney(mp, "RUB")}`;
    save.disabled = !!(roll && roll.sold);
    if (roll?.item?.lot) sell.hidden = sm.hidden = true;
  }

  async function sellRoll(roll, after, money) {
    if (!roll || roll.sold || !(money ? roll.money : roll.sell)) return;
    haptic.tap();
    try {
      const r = await api("sell", { roll_id: roll.id, money: !!money });
      roll.sold = true; roll.saved = false; roll.sell = 0; roll.money = 0;
      state.garage = r.garage;
      if (r.wallet) state.wallet = r.wallet;
      if (!money) setEnergy(r.energy, true);
      haptic.ok();
      toast(money ? `+${fmtMoney(r.gain, "RUB")}` : `+${r.gain} ${t("прокрутов")}`);
      if (after) after();
    } catch (e) { toast(e.message); haptic.warn(); }
  }
  async function deleteRoll(roll) {
    haptic.warn();
    try {
      const r = await api("garage/delete", { roll_id: roll.id });
      state.garage = r.garage;
      if (state.current && state.current.id === roll.id) { state.current.saved = false; syncActions(); }
      renderGarage(); haptic.ok(); toast(t("Удалено"));
    } catch (e) { toast(e.message); haptic.warn(); }
  }
  function showCurrent(animate) {
    const roll = state.current;
    rig.innerHTML = "";
    if (!roll) { mountPlate(demoPlate(), "НОМЕРА"); setTier("#8E97A8"); result.hidden = true; $("#spin-hint").hidden = false; $("#scene-caption").textContent = ""; return; }
    mountPlate(roll.plate, tierName(roll.eval), roll.eval.tier_color);
    setTier(roll.eval.tier_color);
    $("#scene-caption").textContent = place(roll.plate);
    renderResult(roll.plate, roll.eval, result, animate);
    $("#spin-hint").hidden = true;
    setSpinLabel("Крутить ещё");
    syncActions();
  }

  const LADDER = [["common", "#8E97A8", 0, "0 ₽"], ["uncommon", "#5FB2FF", 12, "10 000 ₽"], ["rare", "#7C6CFF", 28, "50 000 ₽"], ["epic", "#E85CFF", 45, "270 000 ₽"], ["legendary", "#FFB020", 62, "1 500 000 ₽"], ["mythic", "#FF3B3B", 80, "9 000 000 ₽"]];
  const history = [];
  function renderExtras() {
    const ev = state.current && state.current.eval, pos = ev ? LADDER.findIndex(l => l[0] === ev.tier) : -1, next = LADDER[pos + 1];
    $("#ladder").innerHTML = ev ? `<div class="scale-bar">${LADDER.map((l, i) => `<i class="${i <= pos ? "is-on" : ""}" style="--c:${l[1]}"></i>`).join("")}</div>
      <div class="scale-foot"><span>${ev.score} ${t("очков")}</span>${next ? `<span><b style="color:${next[1]}">${esc(I.tier(next[0]))}</b> ${t("от")} ${next[2]}</span>` : ""}</div>` : "";
    $("#recent-head").hidden = !history.length;
    $("#recent").innerHTML = history.map(r => `<div class="recent-item" style="--tier:${r.eval.tier_color}">${mini(r.plate, "")}<b>${priceText(r.plate, r.eval)}</b><small>${esc(tierName(r.eval))}</small></div>`).join("");
  }

  /* Открытие номера по одному символу. Цена и редкость меняются по ходу (шаги считает сервер:
     цена растёт только тогда, когда закономерность уже видна). Если номер набирает редкость,
     открытие замедляется. Тап по сцене — открыть сразу. */
  const TIER_COLOR = Object.fromEntries(LADDER.map(l => [l[0], l[1]]));
  const TIER_RANK = Object.fromEntries(LADDER.map((l, i) => [l[0], i]));
  let livePrice = 0, priceAnim = 0;
  function tweenPrice(to, cur, ms = 260) {
    const el = $("#r-price"), from = livePrice, t0 = performance.now(), id = ++priceAnim;
    livePrice = to;
    if (to === from) { el.textContent = fmtMoney(to, cur); return; }
    const step = now => { if (id !== priceAnim) return; const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3); el.textContent = fmtMoney(from + (to - from) * e, cur); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function liveTier(key, item) {
    const color = TIER_COLOR[key] || TIER_COLOR.common, pos = TIER_RANK[key] || 0;
    setTier(color);
    result.style.setProperty("--tier", color);
    $(".tier span", result).textContent = I.tier(key);
    $(".pf", item).style.setProperty("--tier", color);
    $(".pf-lip span", item).textContent = pos ? I.tier(key) : "· · ·";
    $("#ladder").innerHTML = `<div class="scale-bar">${LADDER.map((l, i) => `<i class="${i <= pos ? "is-on" : ""}" style="--c:${l[1]}"></i>`).join("")}</div>`;
  }
  async function reveal(item, roll) {
    const ev = roll.eval, list = $$(".slot", item), [final, cur] = priceOf(roll.plate, ev);
    const steps = ev.steps && ev.steps.length ? ev.steps : null, rub = cur === "RUB";
    list.forEach(s => s.classList.add("is-rolling"));
    const spinner = setInterval(() => list.forEach(s => { if (s.classList.contains("is-rolling") && s.dataset.alpha) { const a = s.dataset.alpha; s.textContent = a[Math.floor(Math.random() * a.length)]; } }), 55);
    result.hidden = false; $(".reasons", result).innerHTML = ""; $(".rank", result).textContent = ""; $("#r-fact").hidden = true;
    $(".result-actions", result).hidden = true; ["#btn-sell", "#btn-sellm", "#btn-ai"].forEach(s => { $(s).hidden = true; });
    livePrice = 0; priceAnim++; $("#r-price").textContent = fmtMoney(0, cur);
    let shown = "";
    liveTier("common", item); shown = "common";
    state.skip = false;
    $("#scene-skip").hidden = !!state.auto;
    for (let i = 0; i < list.length; i++) {
      const s = list[i], last = i === list.length - 1;
      s.textContent = s.dataset.final; s.classList.remove("is-rolling"); s.classList.remove("is-stamp"); void s.offsetWidth; s.classList.add("is-stamp");
      const st = last ? [ev.price_rub, ev.tier] : steps ? steps[Math.min(steps.length - 1, Math.round(i * (steps.length - 1) / Math.max(1, list.length - 1)))] : [0, "common"];
      const val = last ? final : rub ? st[0] : Math.round(st[0] / 90);
      if (st[1] !== shown) {
        const up = (TIER_RANK[st[1]] || 0) > (TIER_RANK[shown] || 0);
        shown = st[1]; liveTier(shown, item);
        if (up && !state.skip) { burst(TIER_COLOR[shown], .25); haptic.hit(); }
      } else haptic.tick();
      tweenPrice(val, cur, state.skip ? 0 : 260 / state.speed);
      if (!last && !state.skip) {
        const hot = TIER_RANK[shown] >= 2, fast = state.auto ? 40 : 170;
        await sleep((hot && !state.auto ? 480 : fast) / state.speed);
      }
    }
    clearInterval(spinner);
    $("#scene-skip").hidden = true;
    $(".result-actions", result).hidden = false;
  }
  scene.addEventListener("click", e => { if (state.rolling && !e.target.closest("button")) state.skip = true; });

  async function playRoll(roll, blank, prev) {
    state.current = roll;
    if (roll.energy) setEnergy(roll.energy);
    if (roll.wallet) state.wallet = roll.wallet;
    if (!state.speed) {
      showCurrent(false);
      renderExtras();
      if (roll.auto_sold) {
        $(".pf-lip span", rig).textContent = t("Продано");
        toast("+" + fmtMoney(roll.auto_sold, "RUB") + " · " + t("автопродажа"));
      }
      return;
    }
    // настоящий номер: если формат тот же, символы встают на место в той же заготовке
    let item = blank;
    if (!blank || roll.plate.style !== "ru" || prev.style !== "ru") {
      if (blank) blank.remove();
      item = mountPlate(roll.plate, "· · ·", "#8E97A8", "rig-hold");
    } else {
      blank.className = "rig-item rig-hold";
      blank.innerHTML = tilt(roll.plate, "· · ·", "#8E97A8");
    }
    await reveal(item, roll);

    // удар: рамка получает цвет редкости, сцена вздрагивает, летят искры
    const ev = roll.eval, power = Math.min(1, ev.score / 80);
    scene.classList.remove("is-fast");
    item.className = "rig-item rig-slam";
    $(".pf", item).style.setProperty("--tier", ev.tier_color);
    $(".pf-lip span", item).textContent = roll.auto_sold ? t("Продано") : tierName(ev);
    setTier(ev.tier_color);
    scene.classList.remove("is-shake"); void scene.offsetWidth; scene.classList.add("is-shake");
    burst(ev.tier_color, power);
    if (ev.score >= 45) { haptic.heavy(); setTimeout(haptic.heavy, 140); } else if (ev.score >= 12) haptic.ok(); else if (!state.auto) haptic.hit();

    $("#scene-caption").textContent = place(roll.plate);
    renderResult(roll.plate, ev, result, false);
    syncActions(); renderExtras();
    if (roll.auto_sold) toast(`+${fmtMoney(roll.auto_sold, "RUB")} · ${t("автопродажа")}`);
  }

  async function spin(recheck) {
    if (state.rolling) return false;
    if (state.energy.current <= 0) { haptic.warn(); setAuto(false); offerEnergy(); return false; }
    state.rolling = true;
    btnSpin.classList.add("is-rolling"); if (!state.auto) setSpinLabel("Крутим…");
    result.hidden = true; $("#spin-hint").hidden = true; $("#scene-caption").textContent = "";
    if (!state.auto) window.scrollTo({ top: 0, behavior: "smooth" });
    haptic.hit();

    // старый номер падает вниз, пустая заготовка влетает сверху и крутит символы
    const prev = state.current ? state.current.plate : demoPlate();
    if (state.current) { history.unshift(state.current); history.length = Math.min(history.length, 10); }
    if (state.speed) { dropOld(); scene.classList.add("is-fast"); }
    const blank = state.speed && mountPlate(prev.style === "ru" ? prev : demoPlate(), "· · ·", "#8E97A8", "rig-drop");
    const stop = blank ? startRolling(blank) : () => {};
    const t0 = performance.now();
    let roll, err;
    try { roll = (await api("spin", recheck === true ? { recheck: true } : {})).roll; } catch (e) { err = e; }
    if (state.speed) await sleep(Math.max(0, (state.auto ? 450 : 750) / state.speed - (performance.now() - t0)));
    stop();

    if (err) {
      scene.classList.remove("is-fast"); state.rolling = false; btnSpin.classList.remove("is-rolling");
      setAuto(false);
      showCurrent(false); if (!state.current) setSpinLabel("Крутить");
      if (err.code === "no_energy") { if (err.data.energy) setEnergy(err.data.energy); offerEnergy(); }
      else if (err.code === "subscribe") openSponsors(err.data.sponsors || []);
      else toast(err.message);
      haptic.warn();
      return false;
    }
    await playRoll(roll, blank, prev);
    state.rolling = false; btnSpin.classList.remove("is-rolling");
    if (state.energy.current <= 0) {
      setAuto(false);
      clearTimeout(rewardTimer);
      rewardTimer = setTimeout(() => offerEnergy(true), 1400);
      return false;
    }
    setSpinLabel(state.auto ? "Стоп" : "Крутить ещё");
    return true;
  }

  /* Автопрокрутка: крутит сама, пока есть энергия. Покупается в «Улучшениях». */
  function setAuto(on) {
    state.auto = !!on;
    $("#scene-auto").classList.toggle("is-on", state.auto);
    btnSpin.classList.toggle("is-auto", state.auto);
    setSpinLabel(state.auto ? "Стоп" : state.rolling ? "Крутим…" : state.current ? "Крутить ещё" : "Крутить");
  }
  async function autoLoop() {
    while (state.auto && state.tab === "spin") {
      if (!(await spin())) break;
      await sleep(state.current && state.current.eval.score >= 28 ? 1600 : 420);   // на редком даём рассмотреть
    }
    setAuto(false);
  }
  $("#scene-auto").addEventListener("click", () => {
    haptic.tap();
    if (!(state.upgrades && state.upgrades.auto.owned)) { toast(t("Автопрокрутка покупается в «Улучшениях»")); openTab("upgrades"); return; }
    if (state.auto) { setAuto(false); return; }
    setAuto(true); if (!state.rolling) autoLoop();
  });

  /* Номер из кейса: та же сцена, но без энергии */
  async function showCaseRoll(roll) {
    openTab("spin");
    if (state.speed) await sleep(120);
    state.rolling = true; btnSpin.classList.add("is-rolling");
    result.hidden = true; $("#spin-hint").hidden = true; $("#scene-caption").textContent = "";
    const prev = state.current ? state.current.plate : demoPlate();
    if (state.current) { history.unshift(state.current); history.length = Math.min(history.length, 10); }
    if (state.speed) { dropOld(); scene.classList.add("is-fast"); }
    const blank = state.speed && mountPlate(prev.style === "ru" ? prev : demoPlate(), "· · ·", "#8E97A8", "rig-drop");
    const stop = blank ? startRolling(blank) : () => {};
    if (state.speed) await sleep(800 / state.speed);
    stop();
    await playRoll(roll, blank, prev);
    state.rolling = false; btnSpin.classList.remove("is-rolling"); setSpinLabel("Крутить ещё");
  }

  async function saveCurrent() {
    const roll = state.current;
    if (!roll || roll.saved) return;
    try {
      const r = await api("save", { roll_id: roll.id });
      roll.saved = true; state.garage = r.garage;
      syncActions(); playIcon($(".ico", $("#btn-save"))); haptic.ok();
      toast(t(r.forever ? "Сохранено навсегда" : "Сохранено в гараж"));
    } catch (e) {
      haptic.warn();
      if (e.code === "garage_full" && e.data.invoice_url && tg) tg.openInvoice(e.data.invoice_url, s => { if (s === "paid") { roll.saved = true; syncActions(); refresh(); toast(t("Сохранено навсегда")); } });
      else toast(e.code === "garage_full" ? t("Гараж полон. Освободи место или сохрани навсегда в боте") : e.message);
    }
  }
  async function shareCurrent() {
    if (!state.current) return;
    try { await api("share", { roll_id: state.current.id }); $("#btn-share").classList.add("is-done"); playIcon($(".ico", $("#btn-share"))); haptic.ok(); toast(t("Карточка отправлена в чат с ботом")); }
    catch (e) { toast(e.message); haptic.warn(); }
  }
  async function aiCurrent() {
    const roll = state.current; if (!roll) return;
    const b = $("#btn-ai"), box = $("#ai-box");
    b.disabled = true;
    try {
      const d = await api("ai", { roll_id: roll.id });
      box.innerHTML = `<b>${fmtMoney(d.price, roll.plate.country === "RU" ? "RUB" : "USD")}</b>${esc(d.comment)}<small>${t("Нейросеть")}</small>`;
      box.hidden = false; haptic.ok();
    } catch (e) { toast(e.message); haptic.warn(); }
    b.disabled = false;
  }

  /* ------------------------------------------------------------ Энергия */
  let energyTimer = null, rewardTimer, offerPending = false, offerShown = false;
  async function offerEnergy(automatic = false) {
    clearTimeout(rewardTimer);
    const eligible = () => !state.rolling && state.tab === "spin" && state.energy.current <= 0 &&
      $("#sheet").hidden && $("#forgeUI").hidden && !document.hidden;
    if (offerPending || !eligible()) return;
    if (offerShown) {
      if (!automatic) openEnergy(true);
      return;
    }
    offerPending = true;
    try {
      const data = await api("rewards");
      if (!eligible()) return;
      if (data.tasks.some(t => !t.claimed)) {
        offerShown = true;
        window.showRewards({ data, empty: true, shop: () => openEnergy(true) });
      } else if (!automatic) openEnergy(true);
    } catch {
      if (!automatic && eligible()) openEnergy(true);
    } finally { offerPending = false; }
  }
  function setEnergy(en, bump) {
    const grew = en.current > state.energy.current;
    if (en.current > 0) { clearTimeout(rewardTimer); offerShown = false; }
    state.energy = en;
    $("#energy-val").textContent = en.current;
    if (bump || grew) { const el = $("#energy"); el.classList.remove("is-bump"); void el.offsetWidth; el.classList.add("is-bump"); }
    clearInterval(energyTimer);
    const tick = () => {
      if (en.current >= en.max) { $("#energy-timer").textContent = ""; return; }
      $("#energy-timer").textContent = fmtTimer(en.next_in);
      if (--en.next_in < 0) { clearInterval(energyTimer); api("energy").then(setEnergy).catch(() => {}); }
    };
    tick(); energyTimer = setInterval(tick, 1000);
  }
  function openEnergy(empty) {
    const en = state.energy;
    openSheet(`<h2>${t(empty ? "Энергия кончилась" : "Энергия")}</h2>
      <p>${t("Один бросок тратит одну энергию. Она восстанавливается сама, а можно пополнить сразу")}${en.current < en.max ? ` · +1 ${fmtTimer(en.next_in)}` : ""}</p>
      <button class="rw-entry" data-rewards>Получить энергию и рубли за подписку</button>
      <div class="packs">${state.packs.map((p, i) => `<button class="pack" type="button" data-pack="${esc(p.id)}">
        <span class="pack-art">${'<img src="static/img/3d/bolt.png?w=1" alt="">'.repeat(i + 1)}</span>
        <span class="pack-name"><b>+${p.amount}</b><small>${p.amount} ${t("бросков")}</small></span>
        <span class="pack-price"><img src="static/img/3d/star.png?w=1" alt="">${p.stars}</span></button>`).join("")}</div>`);
    $$(".pack", $("#sheet")).forEach(b => b.addEventListener("click", () => buyEnergy(b.dataset.pack)));
  }
  async function buyEnergy(pack) {
    haptic.tap();
    try {
      const r = await api("energy/buy", { pack });
      if (r.energy) { closeSheet(); setEnergy(r.energy, true); haptic.ok(); toast(t("Энергия пополнена")); return; }
      if (r.invoice_url && tg) tg.openInvoice(r.invoice_url, async status => {
        if (status !== "paid") return;
        closeSheet();
        const before = state.energy.current;
        for (let i = 0; i < 8; i++) { await sleep(700); try { const en = await api("energy"); if (en.current > before) { setEnergy(en, true); haptic.ok(); toast(t("Энергия пополнена")); return; } } catch (e) { /* повторим */ } }
      });
    } catch (e) { toast(e.message); haptic.warn(); }
  }

  /* ------------------------------------------------------------ Обязательная подписка */
  function openSponsors(list) {
    openSheet(`<h2>${t("Подпишись на спонсоров")}</h2><p>${t("Чтобы крутить номера, подпишись на каналы ниже и нажми «Проверить подписку»")}</p>
      <div class="packs">${list.map(s => `<button class="pack" type="button" data-link="${esc(s.link)}">
        <span class="pack-art"><img src="static/img/3d/key.png?w=1" alt=""></span>
        <span class="pack-name"><b>${esc(s.title)}</b><small>${t("Подписаться")}</small></span></button>`).join("")}</div>
      <button class="btn btn-primary btn-wide" id="sp-check" type="button">${t("Проверить подписку")}</button>`);
    $$(".pack[data-link]", $("#sheet")).forEach(b => b.addEventListener("click", () => {
      haptic.tap();
      const link = b.dataset.link;
      if (!link) return;
      if (tg && link.startsWith("https://t.me/")) tg.openTelegramLink(link);
      else if (tg) tg.openLink(link);
      else window.open(link, "_blank");
    }));
    $("#sp-check").addEventListener("click", () => { closeSheet(); spin(true); });
  }

  /* ------------------------------------------------------------ Шторка */
  function openSheet(html) { const s = $("#sheet"); s.innerHTML = html; s.hidden = false; $("#sheet-back").hidden = false; }
  function closeSheet() { $("#sheet").hidden = true; $("#sheet-back").hidden = true; }
  $("#sheet-back").addEventListener("click", closeSheet);
  const langsHTML = () => `<div class="langs">${I.LANGS.map(([code, name, flag]) => `<button class="lang ${code === I.lang ? "is-on" : ""}" type="button" data-lang="${code}">${ball(flag)}<span>${name}</span></button>`).join("")}</div>`;
  function openLang() {
    openSheet(`<h2>${t("Язык")}</h2><p></p>${langsHTML()}`);
    $$(".lang", $("#sheet")).forEach(b => b.addEventListener("click", () => { haptic.tap(); I.set(b.dataset.lang); applyLang(); closeSheet(); }));
  }

  /* ------------------------------------------------------------ Лента */
  function startFeed() {
    if (state.feed.es) return;
    const es = new EventSource("api/feed"), box = $("#feed");
    state.feed.es = es;
    es.onmessage = msg => {
      const { plate, eval: e } = JSON.parse(msg.data), f = state.feed, rare = e.score >= 28, [val] = priceOf(plate, e);
      f.count += 1; if (rare) f.rare += 1;
      const rub = plate.country === "RU" ? val : val * 90;
      if (!f.best || rub > f.best) { f.best = rub; $("#feed-best").textContent = priceText(plate, e); }
      $("#feed-count").textContent = f.count; $("#feed-rare").textContent = f.rare;
      const row = document.createElement("div");
      row.className = "feed-row" + (rare ? " is-rare" : "");
      row.style.setProperty("--tier", e.tier_color);
      row.innerHTML = `${mini(plate)}<div class="feed-info"><b class="${e.score >= 12 ? "t" : ""}">${esc(tierName(e))}</b><small>${esc(countryName(plate.country))} · ${clock()}</small></div><div class="feed-price ${val ? "" : "zero"}">${val ? priceText(plate, e) : "—"}</div>`;
      box.prepend(row);
      while (box.children.length > 30) box.lastChild.remove();
    };
    es.onerror = () => { es.close(); state.feed.es = null; setTimeout(() => { if (state.tab === "feed") startFeed(); }, 3000); };
  }
  function stopFeed() { if (state.feed.es) { state.feed.es.close(); state.feed.es = null; } }

  /* ------------------------------------------------------------ Гараж и топ */
  function fmtTtl(expires) { const s = Math.max(0, Math.round(expires - Date.now() / 1000)); return s > 3600 ? Math.floor(s / 3600) + " " + t("ч") : Math.max(1, Math.floor(s / 60)) + " " + t("мин"); }
  // гараж из трёх частей вместо одной длинной ленты
  const GPARTS = ["plates", "shop", "top"];
  function openGaragePart(part) {
    state.gpart = part;
    $("#garage-seg").style.setProperty("--seg", GPARTS.indexOf(part));
    $$("#garage-seg button").forEach(b => b.classList.toggle("is-on", b.dataset.part === part));
    $$(".gpart").forEach(p => { p.hidden = p.dataset.part !== part; });
    if (part === "shop") renderCars(true);
    if (part === "top") loadTop();
  }
  $("#garage-seg").addEventListener("click", e => { const b = e.target.closest("[data-part]"); if (b && b.dataset.part !== state.gpart) { haptic.tap(); openGaragePart(b.dataset.part); } });

  // автосалон: витрина, одна машина на экран
  function renderCars(jump) {
    const w = state.wallet || { money: 0, owned: [] }, best = state.garage.find(r => r.id === pref("wear")) || state.garage[0] || state.current;
    $("#garage-wallet").innerHTML = `<img src="static/img/3d/money.png?w=1" alt="">${fmtMoney(w.money, "RUB")}`;
    const shop = $("#car-shop"), keep = shop.scrollLeft;
    shop.innerHTML = state.cars.map((c, i) => {
      const owned = w.owned.includes(c.id), cur = w.car === c.id, can = w.money >= c.price;
      const tag = cur ? t("За рулём") : owned ? t("В гараже") : `${i + 1} / ${state.cars.length}`;
      const act = cur ? `<button type="button" class="btn btn-soft btn-wide" disabled>${t("Ты за рулём")}</button>`
        : owned ? `<button type="button" class="btn btn-primary btn-wide" data-use="${c.id}">${t("Сесть за руль")}</button>`
        : `<button type="button" class="btn ${can ? "btn-primary" : "btn-soft"} btn-wide" data-buy="${c.id}" ${can ? "" : "disabled"}>${can ? `${t("Купить за")} ${fmtMoney(c.price, "RUB")}` : `${t("Не хватает")} ${fmtMoney(c.price - w.money, "RUB")}`}</button>`;
      const pct = owned ? 100 : Math.min(100, Math.floor(100 * w.money / c.price));
      return `<div class="deal ${owned ? "is-owned" : ""} ${cur ? "is-cur" : ""}">
        <div class="deal-photo"><img src="static/img/cars/${c.id}.jpg" alt="" loading="${i < 2 ? "eager" : "lazy"}"><span class="deal-tag">${tag}</span>
          ${cur && best ? `<div class="deal-plate">${framed(best.plate, tierName(best.eval), best.eval.tier_color)}</div>` : ""}</div>
        <div class="deal-body"><b class="deal-name">${esc(c.name)}</b><span class="deal-price">${fmtMoney(c.price, "RUB")}</span>
          ${owned ? `<small class="deal-note">${t("Машина появится на карточках твоих номеров")}</small>` : `<div class="goal-bar"><i style="width:${pct}%"></i></div><small class="deal-note">${t("Накоплено")} ${pct}%</small>`}
          ${act}</div></div>`;
    }).join("");
    $("#car-dots").innerHTML = state.cars.map(() => "<i></i>").join("");
    if (jump) {
      // открываем на своей машине, иначе на первой, которую ещё не купил
      let i = state.cars.findIndex(c => c.id === w.car);
      if (i < 0) i = Math.max(0, state.cars.findIndex(c => !w.owned.includes(c.id)));
      requestAnimationFrame(() => { shop.scrollLeft = shop.children[i] ? shop.children[i].offsetLeft - shop.offsetLeft - 14 : 0; dealDots(); });
    } else { shop.scrollLeft = keep; dealDots(); }
  }
  function dealDots() {
    const shop = $("#car-shop"), w = shop.children[0] ? shop.children[0].offsetWidth + 10 : 1, i = Math.round(shop.scrollLeft / w);
    $$("#car-dots i").forEach((d, k) => d.classList.toggle("is-on", k === i));
  }
  $("#car-shop").addEventListener("scroll", dealDots, { passive: true });
  async function carAction(body) {
    haptic.tap();
    try { state.wallet = (await api("car", body)).wallet; haptic.ok(); toast(t(body.buy ? "Машина куплена" : "Ты за рулём")); renderCars(false); }
    catch (e) { toast(e.message); haptic.warn(); }
  }

  // номер в гараже: по нажатию — шторка с действиями
  function openPlate(roll) {
    haptic.tap();
    openSheet(`<div class="ps-plate">${framed(roll.plate, tierName(roll.eval), roll.eval.tier_color)}</div>
      <div class="ps-head" style="--tier:${roll.eval.tier_color}"><span class="tier"><i></i><span>${esc(tierName(roll.eval))}</span></span><span class="rank">${roll.eval.score} ${t("очков")}</span></div>
      <h2 class="ps-price">${priceText(roll.plate, roll.eval)}</h2>
      <p>${roll.forever ? t("Сохранён навсегда") : `${t("сгорит через")} ${fmtTtl(roll.expires)}`}</p>
      <div class="ps-acts">
        ${!roll.item ? '<button class="btn btn-primary btn-wide" data-upplate="'+roll.id+'">Улучшить номер</button>' : ''}
        ${roll.money ? `<button type="button" class="btn btn-primary btn-wide" data-sellm="${roll.id}"><img src="static/img/3d/money.png?w=1" alt="" width="22" height="22">${t("Продать за")} ${fmtMoney(roll.money, "RUB")}</button>` : ""}
        ${roll.sell ? `<button type="button" class="btn btn-soft btn-wide" data-sell="${roll.id}"><img src="static/img/3d/bolt.png?w=1" alt="" width="22" height="22">${t("Продать за")} ${roll.sell} ${t("энергии")}</button>` : ""}
        <button type="button" class="btn btn-soft btn-wide is-danger" data-del="${roll.id}">${t("Удалить")}</button>
      </div>`);
  }
  $("#sheet").addEventListener("click", e => {
    const sb = e.target.closest("[data-sell],[data-sellm]"), db = e.target.closest("[data-del]");
    if (sb) {
      const money = "sellm" in sb.dataset, roll = state.garage.find(r => r.id === +(money ? sb.dataset.sellm : sb.dataset.sell));
      closeSheet();
      sellRoll(roll, () => { if (state.current && state.current.id === roll.id) { state.current.sold = true; syncActions(); } renderGarage(); }, money);
    } else if (db) {
      if (db.dataset.confirm) { closeSheet(); deleteRoll(state.garage.find(r => r.id === +db.dataset.del)); return; }
      haptic.tap(); db.dataset.confirm = "1"; db.textContent = t("Точно удалить?");
    }
  });

  const SORTS = { price: (a, b) => (b.money || 0) - (a.money || 0) || b.id - a.id, new: (a, b) => b.id - a.id, tier: (a, b) => b.eval.score - a.eval.score || b.id - a.id };
  $("#garage-sort").addEventListener("click", e => {
    const b = e.target.closest("[data-sort]"); if (!b) return;
    haptic.tap(); state.sort = b.dataset.sort;
    $$("#garage-sort button").forEach(x => x.classList.toggle("is-on", x === b));
    renderGarage();
  });
  function renderGarage() {
    renderCars();
    const pin = pref("pin"), wear = pref("wear");
    const g = state.garage.slice().sort(SORTS[state.sort || "price"]).sort((a,b) => (b.id === pin) - (a.id === pin));
    $("#garage-sort").hidden = g.length < 2;
    const total = g.reduce((a, r) => a + (r.money || 0), 0), free = Math.max(0, (state.stats.slots || 0) - g.length);
    $("#garage-stats").innerHTML = `<div><b>${g.length}/${state.stats.slots || 0}</b><span>${t("мест занято")}</span></div><div><b>${fmtMoney(total, "RUB")}</b><span>${t("стоит гараж")}</span></div>`;
    $("#garage-list").innerHTML = g.length ? g.map((r, i) => `<button type="button" class="grow" data-open="${r.id}" style="--tier:${r.eval.tier_color};animation-delay:${Math.min(i, 8) * 40}ms">${mini(r.plate, "")}
      <span class="grow-info"><b>${priceText(r.plate, r.eval)}</b><small>${r.id === pin ? "Закреплён · " : ""}${r.id === wear ? "Надет · " : ""}${r.item ? (r.item.lot ? "На торгах" : "Коллекционный") + " #" + r.item.serial : esc(tierName(r.eval))}</small></span></button>`).join("")
      : `<div class="empty"><img src="static/img/3d/car.png?w=1" alt="" width="72" height="72"><p>${t("Пока пусто. Крути номера и сохраняй лучшие")}</p></div>`;
    $("#garage-note").textContent = `${free ? `${t("Свободно мест")}: ${free}. ` : ""}${t("Несохранённые номера сгорают через 24 часа")}`;
  }
  async function loadTop() {
    try {
      const top = await api("top");
      const initial = n => esc((n || "?").trim().charAt(0).toUpperCase());
      const pod = top.slice(0, 3), rest = top.slice(3);
      $("#top-list").innerHTML = top.length
        ? `<div class="podium">${[1, 0, 2].filter(i => pod[i]).map(i => `<div class="pod pod-${i + 1}"><span class="pod-ava">${initial(pod[i].name)}<img src="static/img/3d/medal${i + 1}.png?w=1" alt=""></span><b>${esc(pod[i].name)}</b><small>${esc(pod[i].plate_text)}</small><span class="pod-step"><b>${pod[i].score}</b><i>${t("очков")}</i></span></div>`).join("")}</div>`
          + (rest.length ? `<div class="board">${rest.map((p, i) => `<div class="board-row"><span class="board-place">${i + 4}</span><span class="board-ava">${initial(p.name)}</span><span class="board-name"><b>${esc(p.name)}</b><small>${esc(p.plate_text)}</small></span><span class="board-score">${p.score}</span></div>`).join("")}</div>` : "")
        : `<div class="board"><div class="board-row"><span class="board-name"><b>${t("Пока никого. Стань первым")}</b></span></div></div>`;
    } catch (e) { /* топ необязателен */ }
  }

  /* ------------------------------------------------------------ Страны */
  function renderWorld() {
    const { mode, countries } = state.settings, modes = ["ru", "world", "custom"];
    $("#mode-seg").style.setProperty("--seg", modes.indexOf(mode));
    $$("#mode-seg button").forEach(b => b.classList.toggle("is-on", b.dataset.mode === mode));
    const grid = $("#country-grid");
    grid.classList.toggle("is-locked", mode !== "custom");
    const on = c => mode === "world" || (mode === "ru" ? c === "RU" : countries.includes(c));
    grid.innerHTML = state.countries.map(c => `<button type="button" class="globe ${on(c.code) ? "is-on" : ""}" data-code="${c.code}">${ball(c.code)}<span>${esc(countryName(c.code))}</span></button>`).join("");
    const label = mode === "ru" ? t("Россия") : mode === "world" ? t("Весь мир") : `${countries.length} ${t("стран")}`;
    $("#scene-mode").innerHTML = (mode === "ru" ? ball("RU", "sm") : `<img src="static/img/3d/globe.png?w=1" alt="">`) + `<span>${esc(label)}</span>`;
    $("#row-lang-val").textContent = (I.LANGS.find(l => l[0] === I.lang) || [])[1] || "";
  }
  async function saveSettings(patch) {
    state.settings = { ...state.settings, ...patch };
    renderWorld();
    try { state.settings = await api("settings", state.settings); } catch (e) { toast(e.message); }
  }
  $("#mode-seg").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    haptic.tap();
    const patch = { mode: b.dataset.mode };
    if (b.dataset.mode === "custom" && !state.settings.countries.length) patch.countries = ["RU", "DE", "US", "AE"];
    saveSettings(patch);
  });
  $("#country-grid").addEventListener("click", e => {
    const b = e.target.closest(".globe"); if (!b) return;
    haptic.tap();
    const set = new Set(state.settings.mode === "custom" ? state.settings.countries : state.settings.mode === "world" ? state.countries.map(c => c.code) : ["RU"]);
    set.has(b.dataset.code) ? set.delete(b.dataset.code) : set.add(b.dataset.code);
    if (!set.size) return toast(t("Оставь хотя бы одну страну"));
    saveSettings({ mode: "custom", countries: Array.from(set) });   // нажатие на шар сразу включает «свой набор»
  });
  $("#scene-mode").addEventListener("click", () => openTab("world"));
  $("#estimate-form").addEventListener("submit", async e => {
    e.preventDefault();
    const text = $("#estimate-input").value.trim(); if (!text) return;
    haptic.tap(); $("#estimate-input").blur();
    try {
      const { plate, eval: ev } = await api("estimate", { text }), box = $("#estimate-result");
      box.innerHTML = `${framed(plate, tierName(ev), ev.tier_color)}<div class="result"><div class="result-head"><span class="tier"><i></i><span></span></span><span class="rank"></span></div><div class="price"></div><ul class="reasons"></ul></div>`;
      $$(".slot", box).forEach((s, i) => { s.style.animationDelay = i * 50 + "ms"; s.classList.add("is-stamp"); });
      renderResult(plate, ev, $(".result", box));
      haptic.ok();
      box.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (err) { toast(err.message); haptic.warn(); }
  });
  $("#row-lang").addEventListener("click", () => { haptic.tap(); openLang(); });
  $("#row-tour").addEventListener("click", () => { haptic.tap(); runTour(false); });

  /* ------------------------------------------------------------ Меню */
  const money = n => fmtMoney(n, "RUB");
  const moneyImg = '<img src="static/img/3d/money.png?w=1" alt="">';
  const boltImg = '<img src="static/img/3d/bolt.png?w=1" alt="">';
  const purseHTML = () => `<span class="wallet">${moneyImg}${money((state.wallet || {}).money || 0)}</span><span class="wallet">${boltImg}${state.energy.current}</span>`;
  function setBadge(n) { state.badge = n || 0; $("#menu-dot").hidden = !state.badge; }
  function plateFromText(text) {             // «В123ОР 50» → номер для отрисовки
    const [main, region] = text.split(" ");
    return ruPlate(main[0], main.slice(1, 4), main[4], main[5], region);
  }
  const TILES = [
    ["tasks", "Задания", "trophy"], ["cases", "Кейсы", "key"], ["upgrades", "Улучшения", "fire"], ["collection", "Коллекция", "gem"],
    ["ach", "Достижения", "medal1"], ["stats", "Статистика", "glowstar"], ["world", "Страны", "globe"], ["energy", "Энергия", "bolt"],
  ];
  async function renderMenu() {
    $("#purse").innerHTML = purseHTML();
    const sub = {}, draw = () => {
      $("#tiles").innerHTML = TILES.map(([id, title, img], i) => `<button class="tile" type="button" data-open="${id}" style="--i:${i}">
        <img src="static/img/3d/${img}.png?w=1" alt=""><b>${t(title)}</b><small>${sub[id] || "&nbsp;"}</small>${sub[id + "_dot"] ? '<i class="dot"></i>' : ""}</button>`).join("");
    };
    sub.world = esc($("#scene-mode span") ? $("#scene-mode span").textContent : "");
    sub.energy = `${state.energy.current} / ${state.energy.max}`;
    sub.cases = `${t("от")} ${money(80000)}`;
    sub.upgrades = state.upgrades && state.upgrades.auto.owned ? t("Автопрокрутка есть") : t("Автопрокрутка, гараж");
    draw();
    try {
      const s = await api("menu/summary");
      setBadge(s.badge);
      sub.tasks = s.tasks_claim ? `${s.tasks_claim} ${t("награды ждут")}` : `${s.tasks_done} ${t("из")} ${s.tasks_total}`;
      sub.tasks_dot = s.tasks_claim; sub.ach_dot = s.ach_claim;
      sub.ach = s.ach_claim ? `${s.ach_claim} ${t("награды ждут")}` : `${s.ach_done} ${t("из")} ${s.ach_total}`;
      sub.collection = `${s.found} ${t("из")} ${s.total}`;
      sub.stats = `${group(s.spins)} ${t("прокруток")}`;
      draw();
    } catch (e) { /* подписи необязательны */ }
  }
  $("#tiles").addEventListener("click", e => {
    const b = e.target.closest("[data-open]"); if (!b) return;
    if (b.dataset.open === "energy") { haptic.tap(); openEnergy(false); return; }
    openTab(b.dataset.open);
  });
  $$(".page .back").forEach(b => b.addEventListener("click", () => openTab("menu")));

  // задания и достижения: одна строка — цель, прогресс, награда
  const rewardHTML = (kind, amount) => kind === "energy" ? `${boltImg}+${amount}` : `${moneyImg}+${money(amount)}`;
  function goalRow(it, kind) {
    const pct = Math.round(100 * Math.min(1, it.progress / it.goal));
    const prog = it.metric === "best" ? (it.done ? t("Готово") : t("Пока нет")) : `${group(it.progress)} / ${group(it.goal)}`;
    const act = it.claimed ? `<span class="goal-got">${t("Получено")}</span>`
      : it.done ? `<button type="button" class="is-buy" data-claim="${it.id}" data-kind="${kind}">${t("Забрать")}</button>`
      : `<span class="goal-reward">${kind === "task" ? rewardHTML(it.reward[0], it.reward[1]) : rewardHTML("money", it.reward)}</span>`;
    return `<div class="goal ${it.done ? "is-done" : ""} ${it.claimed ? "is-claimed" : ""}">
      <div class="goal-main"><b>${esc(t(it.title))}</b>${it.text ? `<small>${esc(t(it.text))}</small>` : ""}
        <div class="goal-bar"><i style="width:${pct}%"></i></div><small class="goal-prog">${prog}</small></div>${act}</div>`;
  }
  async function renderTasks() {
    try {
      const d = await api("menu/tasks");
      setBadge(d.badge);
      const h = Math.floor(d.resets_in / 3600), m = Math.floor(d.resets_in % 3600 / 60);
      $("#tasks-reset").textContent = `${t("Новые задания через")} ${h} ${t("ч")} ${m} ${t("мин")}`;
      $("#tasks-list").innerHTML = d.items.map(it => goalRow(it, "task")).join("");
      $("#ach-list").innerHTML = d.achievements.map(it => goalRow(it, "ach")).join("");
    } catch (e) { toast(e.message); }
  }
  async function claim(b) {
    haptic.tap(); b.disabled = true;
    try {
      const r = await api("claim", { kind: b.dataset.kind, id: b.dataset.claim });
      state.wallet = r.wallet; setEnergy(r.energy, r.reward.kind === "energy"); setBadge(r.badge);
      haptic.ok(); toast(r.reward.kind === "energy" ? `+${r.reward.amount} ${t("энергии")}` : `+${money(r.reward.amount)}`);
      renderTasks();
    } catch (e) { toast(e.message); haptic.warn(); b.disabled = false; }
  }
  ["#tasks-list", "#ach-list"].forEach(s => $(s).addEventListener("click", e => { const b = e.target.closest("[data-claim]"); if (b) claim(b); }));

  // кейсы: номер с гарантией редкости, открывается на главной сцене
  const MYSTERY = ruPlate("?", "???", "?", "?", "??");
  async function renderCases() {
    $("#cases-purse").innerHTML = purseHTML();
    try {
      const d = await api("menu/shop");
      state.wallet = d.wallet; state.upgrades = d.upgrades; setBadge(d.badge);
      $("#cases-purse").innerHTML = purseHTML();
      $("#cases-list").innerHTML = d.cases.map(c => {
        const tier = LADDER.find(l => l[2] <= c.min && (LADDER[LADDER.indexOf(l) + 1] || [0, 0, 999])[2] > c.min) || LADDER[1];
        const can = d.wallet.money >= c.price;
        return `<div class="case" style="--tier:${tier[1]}"><div class="case-art">${framed(MYSTERY, `${I.tier(tier[0])} +`, tier[1])}</div>
          <div class="case-foot"><div class="case-info"><b>${esc(t(c.title))}</b><small>${esc(t(c.text))}</small></div>
          <button type="button" class="${can ? "is-buy" : ""}" data-case="${c.id}" ${can ? "" : "disabled"}>${money(c.price)}</button></div></div>`;
      }).join("");
    } catch (e) { toast(e.message); }
  }
  $("#cases-list").addEventListener("click", async e => {
    const b = e.target.closest("[data-case]"); if (!b || state.rolling) return;
    haptic.hit(); b.disabled = true;
    state.rolling = true;
    try {
      const r = await api("case/open", { id: b.dataset.case });
      state.wallet = r.wallet; setBadge(r.badge);
      if (state.speed) await collectibles.reveal();
      await showCaseRoll(r.roll);
    } catch (err) { toast(err.message); haptic.warn(); b.disabled = false; }
    finally { state.rolling = false; }
  });

  // улучшения
  const AUTOSELL = [["", "Выключена"], ["uncommon", "Обычные"], ["rare", "До редких"], ["epic", "До эпических"]];
  async function renderUpgrades() {
    $("#up-purse").innerHTML = purseHTML();
    try {
      const d = await api("menu/shop");
      state.wallet = d.wallet; state.upgrades = d.upgrades; setBadge(d.badge);
      drawUpgrades();
    } catch (e) { toast(e.message); }
  }
  function drawUpgrades() {
    const u = state.upgrades, w = state.wallet, buy = (id, price) => `<button type="button" class="${w.money >= price ? "is-buy" : ""}" data-up="${id}" ${w.money >= price ? "" : "disabled"}>${money(price)}</button>`;
    const owned = `<span class="goal-got">${t("Куплено")}</span>`;
    $("#up-purse").innerHTML = purseHTML();
    $("#up-list").innerHTML = `
      <div class="goal"><img class="goal-art" src="static/img/3d/racecar.png?w=1" alt=""><div class="goal-main"><b>${t("Автопрокрутка")}</b><small>${t("Кнопка «Авто» на сцене: номера крутятся сами, пока есть энергия")}</small></div>${u.auto.owned ? owned : buy("auto", u.auto.price)}</div>
      <div class="goal"><img class="goal-art" src="static/img/3d/money.png?w=1" alt=""><div class="goal-main"><b>${t("Автопродажа")}</b><small>${t("Дешёвые номера сразу продаются за деньги, пока ты крутишь")}</small></div>${u.autosell.owned ? owned : buy("autosell", u.autosell.price)}</div>
      ${u.autosell.owned ? `<div class="chips chips-wide" id="autosell-seg">${AUTOSELL.map(([k, l]) => `<button type="button" data-below="${k}" class="${u.autosell.below === k ? "is-on" : ""}">${t(l)}</button>`).join("")}</div>` : ""}
      <div class="goal"><img class="goal-art" src="static/img/3d/car.png?w=1" alt=""><div class="goal-main"><b>${t("Гараж")} +${u.slots.step} ${t("мест")}</b><small>${t("Сейчас мест")}: ${u.slots.total} · ${t("уровень")} ${u.slots.level} / ${u.slots.max}</small>
        <div class="goal-bar"><i style="width:${Math.round(100 * u.slots.level / u.slots.max)}%"></i></div></div>${u.slots.level >= u.slots.max ? `<span class="goal-got">${t("Максимум")}</span>` : buy("slots", u.slots.price)}</div>`;
  }
  $("#up-list").addEventListener("click", async e => {
    const b = e.target.closest("[data-up],[data-below]"); if (!b) return;
    haptic.tap(); b.disabled = true;
    try {
      const r = await api("upgrade", "up" in b.dataset ? { buy: b.dataset.up } : { autosell: b.dataset.below });
      state.upgrades = r.upgrades; state.wallet = r.wallet; state.stats = { ...state.stats, ...r.stats };
      haptic.ok(); if ("up" in b.dataset) toast(t("Куплено"));
      drawUpgrades();
    } catch (err) { toast(err.message); haptic.warn(); b.disabled = false; }
  });

  // коллекция: каталог редкостей, найденное подсвечено
  async function renderCollection() {
    try {
      const d = await api("menu/collection");
      const groups = [];
      d.items.forEach(it => { let g = groups.find(x => x[0] === it.group); if (!g) groups.push(g = [it.group, []]); g[1].push(it); });
      $("#coll-body").innerHTML = `<div class="figures"><div><b>${d.found} / ${d.total}</b><span>${t("собрано")}</span></div><div><b>${Math.round(100 * d.found / d.total)}%</b><span>${t("коллекции")}</span></div></div>
        <div class="goal-bar goal-bar-big"><i style="width:${Math.round(100 * d.found / d.total)}%"></i></div>`
        + groups.map(([name, items]) => `<div class="head head-sub"><h2>${esc(t(name))}</h2><p>${items.filter(i => i.count).length} ${t("из")} ${items.length}</p></div>
          <div class="coll">${items.map(it => `<div class="coll-row ${it.count ? "" : "is-locked"}">${mini(plateFromText(it.example))}<div class="coll-info"><b>${esc(it.title)}</b><small>+${it.points} ${t("очков")}${it.count ? ` · ${t("выпадал")} ${it.count}` : ""}</small></div></div>`).join("")}</div>`).join("");
    } catch (e) { toast(e.message); }
  }

  // статистика
  async function renderStats() {
    try {
      const d = await api("menu/stats"), total = d.tiers.reduce((a, x) => a + x.count, 0) || 1;
      const best = LADDER.slice().reverse().find(l => d.best >= l[2]) || LADDER[0];
      $("#stats-body").innerHTML = `<div class="figures"><div><b>${group(d.spins)}</b><span>${t("прокруток")}</span></div><div><b>${d.days}</b><span>${t("дней в игре")}</span></div></div>
        <div class="figures"><div><b>${money(d.money)}</b><span>${t("на счёте")}</span></div><div><b>${money(d.earned)}</b><span>${t("заработано")}</span></div></div>
        <div class="figures"><div><b>${group(d.sold)}</b><span>${t("продано")}</span></div><div><b>${d.cars}</b><span>${t("машин")}</span></div><div><b>${d.finds}/${d.catalog_total}</b><span>${t("редкостей")}</span></div></div>
        <div class="head head-sub"><h2>${t("Что выпадало")}</h2><p>${t("Лучший номер")}: <b style="color:${best[1]}">${esc(I.tier(best[0]))}</b>, ${d.best} ${t("очков")}</p></div>
        <div class="bars">${d.tiers.map(x => `<div class="bars-row" style="--tier:${x.color}"><span>${esc(I.tier(x.tier, x.name))}</span><div class="bars-track"><i style="width:${x.count ? Math.max(2, Math.round(100 * x.count / total)) : 0}%"></i></div><b>${group(x.count)}</b></div>`).join("")}</div>`;
    } catch (e) { toast(e.message); }
  }

  /* ------------------------------------------------------------ Вкладки */
  const TABS = ["spin", "feed", "garage", "menu"];
  const PAGES = { tasks: renderTasks, ach: renderTasks, cases: renderCases, upgrades: renderUpgrades, collection: renderCollection, stats: renderStats, world: renderWorld };
  $("#tabs").addEventListener("click", e => { const b = e.target.closest("button"); if (b) openTab(b.dataset.tab); });
  function openTab(name) {
    if (name === state.tab) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    haptic.tap();
    if (state.auto && name !== "spin") setAuto(false);
    const tab = name in PAGES ? "menu" : name, was = name in PAGES || state.tab in PAGES ? "menu" : state.tab;
    state.tab = name;
    $("#tabs").style.setProperty("--tab", TABS.indexOf(tab));
    $$("#tabs button").forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle("is-on", on); if (on && was !== tab) playIcon($(".ico", b)); });
    $$(".screen").forEach(s => s.classList.toggle("is-active", s.dataset.screen === name));
    $(".dock").classList.toggle("no-spin", name !== "spin");
    if (name === "feed") startFeed(); else stopFeed();
    if (name === "garage") { renderGarage(); openGaragePart(state.gpart || "plates"); }
    if (name === "menu") renderMenu();
    if (PAGES[name]) PAGES[name]();
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------ Toast */
  let toastTimer;
  function toast(text) { const el = $("#toast"); el.hidden = true; void el.offsetWidth; el.textContent = text; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2600); }

  /* ------------------------------------------------------------ Язык */
  function applyLang() {
    $$("[data-i18n]").forEach(el => { if (!el.dataset.ru) el.dataset.ru = el.textContent.trim(); el.textContent = t(el.dataset.ru); });
    renderWorld();
    if (state.tab === "garage") { renderGarage(); if (state.gpart === "top") loadTop(); }
    if (!state.rolling) showCurrent(false);
    if (!state.current) setSpinLabel("Крутить");
    renderExtras();
  }

  /* ------------------------------------------------------------ Знакомство */
  const SLIDES = [
    { h: "Крути номера", p: "Каждый бросок — случайный номер. Российский или любой из 19 стран мира", build: stage => {
      stage.innerHTML = `<div class="slide">${tourPlate(ruPlate("А", "777", "А", "А", "777"), "Мифический", "#FF3B3B", 44, "translate(-50%,-320%) rotateX(60deg) rotateZ(-8deg)", "translate(calc(-50% + var(--px) * 14px),-50%) rotateX(calc(var(--py) * -10deg)) rotateY(calc(var(--px) * 14deg))", 0)}</div>`;
      const stop = startRolling(stage); setTimeout(() => { stop(); settle(stage, 70); }, 900);
    } },
    { h: "У каждого своя цена", p: "Три семёрки, зеркала, блатные серии. Чем реже сочетание, тем дороже номер", build: stage => {
      const rows = [[ruPlate("О", "000", "О", "О", "77"), "legendary", "#FFB020", "12 000 000 ₽", 20], [ruPlate("Е", "001", "К", "Х", "777"), "mythic", "#FF3B3B", "45 000 000 ₽", 46], [ruPlate("Х", "666", "Х", "Х", "95"), "epic", "#E85CFF", "2 400 000 ₽", 72]];
      stage.innerHTML = `<div class="slide">${rows.map(([p, tier, color, price, top], i) => tourPlate(p, I.tier(tier), color, top, `translate(${i % 2 ? 60 : -160}%,-50%) rotateY(${i % 2 ? -50 : 50}deg) scale(.8)`, `translate(calc(-50% + var(--px) * ${(i - 1) * 16 + 8}px),-50%) rotateY(calc(var(--px) * 12deg)) rotateZ(${(i - 1) * 2.5}deg) scale(.86)`, i) + `<span class="slide-tag" style="top:calc(${top}% + 11vw + 14px);--tier:${color};--i:${i}"><i></i>${price}</span>`).join("")}</div>`;
    } },
    { h: "Собери гараж", p: "Сохраняй лучшие номера, кидай их в чаты и поднимайся в топе игроков", build: stage => {
      const fan = [[ruPlate("В", "001", "О", "Р", "78"), -9, 34], [ruPlate("К", "100", "К", "К", "77"), 5, 50], [ruPlate("М", "777", "М", "М", "99"), -3, 66]];
      stage.innerHTML = `<div class="slide">${fan.map(([p, rot, top], i) => tourPlate(p, "НОМЕРА", "", top, "translate(-50%,260%) rotateX(-50deg)", `translate(calc(-50% + var(--px) * ${10 + i * 8}px),-50%) rotateZ(${rot}deg) rotateY(calc(var(--px) * 10deg)) scale(.84)`, i)).join("")}
        <img class="slide-art" src="static/img/3d/trophy.png?w=1" alt="" style="right:6%;top:9%;--from:translateY(-140px) rotate(30deg);--to:translate(calc(var(--px) * -22px),calc(var(--py) * -14px)) rotate(10deg);--i:1">
        <img class="slide-art" src="static/img/3d/bolt.png?w=1" alt="" style="left:7%;bottom:8%;--from:translateY(140px) rotate(-30deg);--to:translate(calc(var(--px) * 26px),calc(var(--py) * 16px)) rotate(-12deg);--i:2"></div>`;
    } },
  ];
  const tourPlate = (p, lip, color, top, from, to, i) => `<div class="pf fly" style="top:${top}%;--from:${from};--to:${to};--i:${i};${color ? `--tier:${color}` : ""}">${plateHTML(p)}<div class="pf-lip"><span>${esc(lip)}</span></div><div class="pf-glare"></div></div>`;

  function runTour(withLang) {
    const tour = $("#tour"), stage = $("#tour-stage"), text = $("#tour-text"), next = $("#tour-next"), dots = $("#tour-dots");
    let step = withLang ? -1 : 0;
    const total = SLIDES.length + (withLang ? 1 : 0);
    const show = () => {
      const pos = step + (withLang ? 1 : 0);
      dots.innerHTML = Array.from({ length: total }, (_, i) => `<i class="${i === pos ? "is-on" : ""}"></i>`).join("");
      text.classList.remove("is-in"); void text.offsetWidth; text.classList.add("is-in");
      if (step < 0) {
        stage.innerHTML = `<div class="tour-langs"><span class="logo-plate"><b>НОМЕРА</b><i>777</i></span>${langsHTML()}</div>`;
        $$(".lang", stage).forEach(b => b.addEventListener("click", () => { haptic.tap(); I.set(b.dataset.lang); $$(".lang", stage).forEach(x => x.classList.toggle("is-on", x === b)); paint(); }));
      } else SLIDES[step].build(stage);
      paint();
    };
    const paint = () => {
      text.innerHTML = step < 0 ? `<h1>${t("Выбери язык")}</h1><p>${t("Язык можно поменять позже в разделе «Страны»")}</p>` : `<h1>${t(SLIDES[step].h)}</h1><p>${t(SLIDES[step].p)}</p>`;
      next.textContent = t(step === SLIDES.length - 1 ? "Начать" : "Дальше");
    };
    next.onclick = () => {
      haptic.tap();
      if (step === SLIDES.length - 1) { try { localStorage.setItem("plates_tour", "1"); } catch (e) { /* хранилище недоступно */ } tour.hidden = true; stage.innerHTML = ""; applyLang(); return; }
      step += 1; show();
    };
    tour.hidden = false;
    show();
  }

  /* ------------------------------------------------------------ Старт */
  async function refresh() {
    const b = await api("bootstrap");
    state.user = b.user; speed(pref("speed"));
    Object.assign(state, { user: b.user, ai: !!b.ai, countries: b.countries, settings: b.settings, garage: b.garage, stats: b.stats, packs: b.energy_packs || [], wallet: b.wallet || { money: 0, car: null, owned: [] }, cars: b.cars || [] });
    state.upgrades = b.upgrades || null; setBadge(b.badge);
    setEnergy(b.energy);
    if (b.last && !state.current) state.current = b.last;
    renderWorld();
    if (!state.rolling) showCurrent(false);
    renderExtras();
    if (state.tab === "garage") renderGarage();
  }

  btnSpin.addEventListener("click", () => { if (state.auto) { haptic.tap(); setAuto(false); } else spin(); });
  $("#btn-save").addEventListener("click", saveCurrent);
  $("#btn-share").addEventListener("click", shareCurrent);
  $("#btn-ai").addEventListener("click", aiCurrent);
  $("#btn-sellm").addEventListener("click", () => sellRoll(state.current, () => { syncActions(); $(".pf-lip span", rig) && ($(".pf-lip span", rig).textContent = t("Продано")); }, true));
  $("#car-shop").addEventListener("click", e => {
    const b = e.target.closest("[data-buy],[data-use]"); if (!b) return;
    carAction("buy" in b.dataset ? { buy: b.dataset.buy } : { use: b.dataset.use });
  });
  $("#btn-sell").addEventListener("click", () => sellRoll(state.current, () => { syncActions(); $(".pf-lip span", rig) && ($(".pf-lip span", rig).textContent = t("Продано")); }));
  const collectibles = window.collectGarage({framed, tierName, pref, tg, api, state, esc, sleep, renderGarage, haptic, toast, closeSheet, openPlate, syncActions});
  $("#sheet").addEventListener("click", e => {
    const b = e.target.closest("[data-upplate]");
    if (b) collectibles.upgrade(+b.dataset.upplate);
  });
  window.addEventListener("rewards:balance", ({detail}) => {
    state.wallet = detail.wallet;
    setEnergy(detail.energy, true);
    $("#purse").innerHTML = purseHTML();
    if (state.tab === "garage") renderGarage();
    if (state.tab === "cases") renderCases();
    if (detail.paid) haptic.ok();
  });
  $("#garage-list").addEventListener("click", e => {
    const b = e.target.closest("[data-open]"), roll = b && state.garage.find(r => r.id === +b.dataset.open);
    if (roll) collectibles.open(roll.id);
  });
  $("#energy").addEventListener("click", () => { haptic.tap(); openEnergy(false); });

  I.set(I.saved() || I.guess(tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code));
  $("#boot-plate").innerHTML = framed(demoPlate(), "НОМЕРА");
  $("#ghosts").innerHTML = [[ruPlate("О", "000", "О", "О", "77"), 8, 14, 34, -8], [ruPlate("Х", "999", "Х", "Х", "99"), 62, 20, 30, 7], [ruPlate("В", "001", "О", "Р", "78"), 70, 70, 26, -5], [ruPlate("М", "555", "М", "М", "50"), 4, 74, 24, 6]]
    .map(([p, x, y, w, r]) => `<span class="pw" style="left:${x}%;top:${y}%;width:${w}%;rotate:${r}deg">${plateHTML(p)}</span>`).join("");
  mountIcons();
  showCurrent(false);

  const bootAt = performance.now();
  let seenTour = false;
  try { seenTour = !!localStorage.getItem("plates_tour"); } catch (e) { /* хранилище недоступно */ }
  refresh().catch(e => toast(t("Нет связи с сервером") + ": " + e.message)).finally(async () => {
    await sleep(Math.max(0, 1100 - (performance.now() - bootAt)));
    applyLang();
    $("#app").hidden = false;
    if (!seenTour) runTour(true);
    $("#boot").classList.add("is-done");
    if (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param === "feed") openTab("feed");
  });
})();
