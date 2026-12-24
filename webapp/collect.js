window.collectGarage = ({api, state, esc, sleep, renderGarage, haptic, toast, closeSheet, openPlate, syncActions}) => {
  const ui = document.createElement("div");
  ui.id = "forgeUI";
  ui.hidden = true;
  ui.setAttribute("role", "dialog");
  ui.setAttribute("aria-modal", "true");
  document.body.append(ui);
  const get = id => document.getElementById(id);
  const money = n => Number(n).toLocaleString("ru-RU") + " ₽";
  const colors = ["#717882", "#609bb7", "#a67d56", "#393941"];
  const symbols = ["⠿","✦","◇","⫽"];
  let d, clean, timer, busy = false, lib, version = 0, serverDelta = 0;
  const guard = fn => async () => {
    if (busy) return;
    busy = true;
    try { await fn(); }
    catch (e) {
      haptic.warn();
      page("Не получилось", '<p>'+esc(e.message)+'</p>'+action("retry","Вернуться в гараж"));
      get("retry").onclick = close;
      load().catch(()=>{});
    } finally { busy = false; }
  };
  function library() {
    if (!lib) lib = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "static/three/view.js?v=32";
      script.onload = () => resolve(window.Nomera3D);
      script.onerror = () => { lib = null; reject(new Error("3D недоступно")); };
      document.head.append(script);
    });
    return lib;
  }
  function clear() {
    version++;
    clearInterval(timer);
    clean?.(); clean = null;
    ui.replaceChildren();
  }
  function close() { clear(); ui.hidden = true; }
  function show(html) {
    clear(); closeSheet(); ui.hidden = false; ui.innerHTML = html; ui.scrollTop = 0;
    if (get("cnClose")) get("cnClose").onclick = close;
  }
  ui.onclick = e => { if (!busy && e.target === ui) close(); };
  document.addEventListener("keydown", e => { if (!ui.hidden && e.key==="Escape" && !busy) close(); });
  const action = (id,label,primary=false) => '<button class="'+(primary?"ok":"cn-action")+'" id="'+id+'">'+label+'</button>';
  function page(title, html) {
    show('<div class="cn-sheet"><div class="cn-top">'+esc(title)+'<button aria-label="Закрыть" id="cnClose">×</button></div><div class="cn-body">'+html+'</div></div>');
  }
  async function load() {
    const data = await api("collect");
    d = data; serverDelta = data.now * 1000 - Date.now();
    state.garage = d.garage; state.wallet = d.wallet;
    if (state.current?.saved) {
      const found = state.garage.find(r => r.id === state.current.id);
      if (found) state.current = found;
      else {state.current.sold = true; state.current.saved = false;}
      syncActions();
    }
    renderGarage();
  }
  async function send(action, fields) {
    const result = await api("collect", {action,...fields});
    await load();
    return result.id;
  }
  const mini = (text,model) => '<span class="cn-mini '+(model===0?"cn-dark":"")+'">'+esc(text.replace(/[АВЕКМНОРСТУХ]/g,c=>"ABEKMHOPCTYX"["АВЕКМНОРСТУХ".indexOf(c)]))+'</span>';
  const pic = (text,it) => '<span class="cn-pic" style="background:radial-gradient('+colors[it.backdrop]+',#16181e)">'+mini(text,it.model)+'</span>';
  function bonus() { close(); window.showRewards(); }
  function offer(id) {
    const r = d.garage.find(v=>v.id===id);
    if (!r) throw Error("Номер уже недоступен");
    if (r.item) return card(r);
    const can = d.wallet.money >= d.cost;
    page("Улучшить номер", '<p>'+esc(r.plate.text)+'</p><p>Буквы, цифры и регион сохранятся. Номер останется в гараже навсегда и получит серийный номер, модель, узор и фон. Его можно будет выставить на аукцион или использовать в крафте.</p><p>Баланс · '+money(d.wallet.money)+'</p>'+action("pay",can?"Улучшить за "+money(d.cost):"Получить бонус",true));
    get("pay").onclick = can ? guard(async()=>{await send("upgrade",{id}); haptic.ok(); offer(id);}) : bonus;
  }
  function card(r) {
    const it = r.item;
    const tile = document.createElement("canvas"); tile.width = tile.height = 92;
    const q = tile.getContext("2d"); q.font = "25px Arial"; q.fillText(symbols[it.pattern],2,25); q.fillText(symbols[it.pattern],48,71);
    const rows = [["Владелец","<em>Вы</em>"],["Модель",d.models[it.model][0]],["Узор",d.patterns[it.pattern][0]],["Фон",d.backs[it.backdrop][0]],["Выпущено",d.issued.toLocaleString("ru-RU")],["Оценка",money(r.eval.price_rub)]];
    if (!it.crafted) [d.models[it.model], d.patterns[it.pattern], d.backs[it.backdrop]].forEach((v,i)=>rows[i+1][1]+=' <em>'+v[1]+'%</em>');
    show('<div class="cn-sheet"><div class="tools"><button id="cnMore" aria-label="Меню">⋮</button><button id="cnClose" aria-label="Закрыть">×</button></div>'+
      '<div class="cn-menu" id="cnMenu" hidden>'+action("cnSell",it.lot?"К торгам":"Выставить на аукцион")+
      (it.lot?"":(it.crafted?"":action("cnForge","Изготовить"))+action("original","Обычные действия"))+'</div>'+
      '<div class="cn-hero" style="--shade:radial-gradient('+colors[it.backdrop]+',#202126);--tile:url('+tile.toDataURL()+')"><canvas class="cn-display"></canvas><h2>'+esc(r.plate.text)+' #'+it.serial+'</h2><b>'+d.models[it.model][0]+'</b></div>'+
      '<div class="tbody"><div class="ttable">'+rows.map(([k,v])=>'<div class="tline"><div>'+k+'</div><div>'+v+'</div></div>').join("")+'</div><div class="cn-note">'+(it.lot?"На аукционе":it.crafted?"Изготовлено в крафте":"Коллекционный номер · сохранён навсегда")+'</div>'+action("cnDone","ОК",true)+'</div></div>');
    const canvas = ui.querySelector("canvas");
    library().then(v=>{if(canvas.isConnected) clean=v.plate(canvas,r.plate.text,it.model);}).catch(()=>{canvas.style.height="48px";});
    get("cnDone").onclick = close;
    get("cnMore").onclick = ()=>{get("cnMenu").hidden=!get("cnMenu").hidden;};
    get("cnSell").onclick = ()=>it.lot?market():list(r);
    if(get("original")) get("original").onclick=()=>{close();openPlate(r);};
    if(get("cnForge")) get("cnForge").onclick=()=>forge([r]);
  }
  function list(r) {
    page("Новый лот",'<p>'+esc(r.plate.text)+' #'+r.item.serial+'</p><label>Стартовая цена, игровые ₽<input id="cnPrice" inputmode="numeric" type="number" min="10000" max="10000000000" value="'+Math.max(d.step,r.eval.price_rub)+'"></label><label>Срок<select id="cnHours"><option value="1">1 час</option><option value="6">6 часов</option><option value="12">12 часов</option><option value="24">24 часа</option></select></label><p>После первой ставки снять лот нельзя. Победитель получит номер, а ты — сумму последней ставки.</p>'+action("cnList","Выставить",true));
    get("cnList").onclick=guard(async()=>{await send("list",{id:r.id,price:+get("cnPrice").value,hours:+get("cnHours").value});market();});
  }
  function market() {
    page("Аукцион",'<p>Игровой баланс · '+money(d.wallet.money)+'</p>'+action("choose","Выставить свой номер")+
      (d.lots.map(l=>'<button class="cn-lot" data-lot="'+l.id+'">'+pic(l.text,l)+'<span>'+money(l.price)+'<small>'+esc(l.text)+' #'+l.serial+'</small><small>'+(l.mine?"Ваш лот · ":l.leading?"Вы лидируете · ":"")+'<time data-end="'+l.ends+'"></time></small></span></button>').join("")||'<p>Торги пока пусты. Выстави первый коллекционный номер.</p>'));
    get("choose").onclick=()=>picker(d.garage.filter(r=>!r.item?.lot),r=>r.item?list(r):offer(r.id));
    ui.querySelectorAll("[data-lot]").forEach(b=>b.onclick=()=>lot(d.lots.find(l=>l.id===+b.dataset.lot)));
    const tick=()=>ui.querySelectorAll("[data-end]").forEach(el=>{
      const t=Math.max(0,Math.ceil((el.dataset.end*1000-Date.now()-serverDelta)/1000));
      el.textContent=t?[Math.floor(t/3600),Math.floor(t/60)%60,t%60].map(v=>String(v).padStart(2,"0")).join(":"):"Завершён";
    });
    tick();const current=version;let elapsed=0;
    timer=setInterval(async()=>{
      tick();
      if (++elapsed%10===0 && !busy && !document.hidden) {
        const y=ui.scrollTop;
        try {await load();if(version===current){market();ui.scrollTop=y;}} catch {}
      }
    },1000);
  }
  function lot(l) {
    const price=l.price+(l.has_bid?d.step:0);
    const cancel=l.mine&&!l.has_bid, bid=!l.mine&&!l.leading;
    page(l.text+" #"+l.serial,'<p>'+[d.models[l.model][0],d.patterns[l.pattern][0],d.backs[l.backdrop][0]].join(" · ")+'</p><h2>'+money(l.price)+'</h2><p>'+(l.mine?(cancel?"Ставок пока нет":"Ставка принята. Ждём окончания торгов."):l.leading?"Ваша ставка лидирует":"Сумма резервируется до окончания торгов. При более высокой ставке деньги сразу вернутся.")+'</p>'+
      (cancel||bid?action("cnBid",cancel?"Снять с торгов":price>d.wallet.money?"Получить бонус":"Поставить "+money(price),true):"")+action("backMarket","Все лоты"));
    get("backMarket").onclick=guard(async()=>{await load();market();});
    if(get("cnBid"))get("cnBid").onclick=bid&&price>d.wallet.money?bonus:guard(async()=>{await send(cancel?"cancel":"bid",{id:l.id,price});haptic.ok();market();});
  }
  function picker(rows,select) {
    page("Выбери номер",rows.map((r,i)=>'<button class="cn-lot" data-choice="'+i+'">'+pic(r.plate.text,r.item||{model:3,backdrop:0})+'<span>'+esc(r.plate.text)+'<small>'+(r.item?d.models[r.item.model][0]+' #'+r.item.serial+(r.item.chance?' · +'+r.item.chance/10+'%':''):'Улучшить за '+money(d.cost))+'</small></span></button>').join("")||'<p>Нет подходящих номеров. Сохрани номер в гараже и улучши его.</p>');
    ui.querySelectorAll("[data-choice]").forEach(b=>b.onclick=()=>select(rows[+b.dataset.choice]));
  }
  function forge(chosen=[]) {
    const n=chosen.length, rate=chosen.reduce((a,r)=>a+r.item.chance,0)/10;
    const available=d.garage.filter(r=>!r.item?.lot&&!r.item?.crafted&&!chosen.includes(r)&&(!n||r.plate.country===chosen[0].plate.country));
    function circles(key,names) {
      const attrs=chosen.map(r=>r.item[key]);
      return '<div class="probs">'+[...new Set(attrs)].map(j=>'<b><i style="background:'+(key==="pattern"?"#ffffff18":colors[j])+'">'+(key==="pattern"?symbols[j]:"")+'</i>'+names[j][0]+'<span>'+d.inherit[n-1][attrs.filter(a=>a===j).length-1]/10+'%</span></b>').join("")+'</div>';
    }
    show('<div class="cn-sheet forge"><div class="ctop"><button id="cnClose">×</button><b>Изготовление номера</b><button id="cnHelp">?</button></div><div class="cross"><div class="meter" style="--arc:'+rate+'%"><div><span>'+rate+'%</span></div></div>'+
      Array.from({length:4},(_,i)=>'<button class="cell" style="--x:'+(i%2?-158:158)+'%;--y:'+(i<2?55:-55)+'%;background:'+(chosen[i]?'radial-gradient('+colors[chosen[i].item.backdrop]+',#ffffff19)':'#ffffff0b')+'">'+(chosen[i]?'<small>'+chosen[i].item.chance/10+'%</small>'+mini(chosen[i].plate.text,chosen[i].item.model):'<strong>⊕</strong>')+'</button>').join("")+
      '</div><div id="cnMsg"><p>Добавь до четырёх улучшенных номеров одной страны.</p><p>Все выбранные номера сгорят даже при неудаче.</p></div>'+
      circles("backdrop",d.backs)+circles("pattern",d.patterns)+action("cnMake","Изготовить номер<small>Шанс успеха "+rate+"%</small>"));
    get("cnMake").className="do";get("cnMake").disabled=!n;
    const cells=[...ui.querySelectorAll(".cell")];
    cells.forEach((b,i)=>b.onclick=()=>chosen[i]?forge(chosen.filter(r=>r!==chosen[i])):picker(available,r=>r.item?forge([...chosen,r]):offer(r.id)));
    get("cnHelp").onclick=()=>{get("cnMsg").innerHTML="<p>Шансы складываются. Одинаковые фоны и узоры наследуются чаще. При успехе выпадет лучший из восьми новых номеров этой страны. Повторный крафт результата недоступен.</p>";};
    get("cnMake").onclick=()=>{
      get("cnMsg").innerHTML="<p>Сгорит номеров — "+n+". Отменить это действие нельзя. Продолжить?</p>";
      get("cnMake").textContent="Подтвердить · "+rate+"%";
      get("cnMake").onclick=guard(async()=>{
        ui.querySelectorAll("button").forEach(b=>b.disabled=true);
        const result=await api("collect",{action:"craft",ids:chosen.map(r=>r.id)});
        ui.querySelector(".forge").classList.add("cn-working");
        cells.forEach((el,i)=>{if(i>=n)el.style.visibility="hidden";el.style.animationDelay=(i*.11)+"s";});
        get("cnMsg").innerHTML="<h2>Изготовление</h2>";
        await Promise.all([load(),sleep(matchMedia("(prefers-reduced-motion: reduce)").matches?100:3100)]);
        if(result.id){haptic.ok();offer(result.id);}
        else {haptic.warn();page("Крафт не удался","<p>Выбранные номера сгорели. Остальные номера остались в гараже.</p>");}
      });
    };
  }
  get("forge-open").onclick=guard(async()=>{await load();forge();});
  get("market-open").onclick=guard(async()=>{await load();market();});
  get("bonus-open").onclick=bonus;
  return {
    open:id=>guard(async()=>{await load();offer(id);})(),
    async reveal() {
      try {
        const view=await Promise.race([library(),sleep(1100)]);
        if(!view)return;
        show('<canvas class="cn-case"></canvas>');
        const box=view.case(ui.querySelector("canvas"));clean=box.dispose;
        await sleep(350);box.open();await sleep(1150);
      } catch {} finally {close();}
    }
  };
};
