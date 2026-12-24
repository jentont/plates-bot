window.collectGarage = ({framed, tierName, pref, tg, api, state, esc, sleep, renderGarage, haptic, toast, closeSheet, openPlate, syncActions}) => {
  const ui = document.createElement("div");
  ui.id = "forgeUI";
  ui.hidden = true;
  ui.setAttribute("role", "dialog");
  ui.setAttribute("aria-modal", "true");
  document.body.append(ui);
  const get = id => document.getElementById(id);
  const money = n => Number(n).toLocaleString("ru-RU") + " ₽";
  const symbols = ["⠿","✦","◇","⫽"];
  const colors = ["#717882", "#609bb7", "#a67d56", "#393941"];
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
    get("toast").hidden = true;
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
  const icons = {
    close:"M5 5l14 14M5 19L19 5", pin:"M8 3h8v2l-1 1v5l3 3v1H6v-1l3-3V6L8 5zM12 15v7",
    share:"M12 15V3m-4 4 4-4 4 4M5 11v9h14v-9",
    wear:"M3 6l5 5 4-7 4 7 5-5-2 11H5zM5 20h14",
    paint:"M20 11a8 8 0 1 0-1 6M20 4v7h-7",
    more:"M5 12h.1M12 12h.1M19 12h.1"
  };
  const icon = k => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(k==="more"?4:2)+'" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+icons[k]+'"/></svg>';
  const paints = [
    ["Закат","#ffb36f","#ed4b64","#781739"], ["Полночь","#68759c","#343756","#151623"],
    ["Лагуна","#66daca","#167d82","#093440"], ["Аметист","#d495ef","#8844bc","#391c59"]
  ];
  function card(r) {
    if (!r) throw Error("Номер уже недоступен");
    const it = r.item, id = r.id, key = "paint:"+id;
    const wear = pref("wear")===id, pin = pref("pin")===id;
    const owner = state.user?.name || "Вы", photo = tg?.initDataUnsafe?.user?.photo_url;
    const attr = ([name,p]) => esc(name)+(it.crafted?"":" <i>"+p+"%</i>");
    const rows = [
      ["Владелец",'<span class="pc-avatar">'+esc(Array.from(owner)[0])+'</span><strong>'+esc(owner)+'</strong>'],
      ["Оформление",'<span id="pcPaint"></span>'],
      ...(it ? [["Фон",attr(d.backs[it.backdrop])],["Узор",attr(d.patterns[it.pattern])],["Модель",attr(d.models[it.model])]] :
        [["Рамка","«Не твой уровень»"],["Страна",esc(r.plate.country)]]),
      ["Оценка", money(r.eval.price_rub)],
      ["Сила", r.eval.score+' <small>Топ '+(r.eval.percentile||"&lt; 0,1")+'%</small>']
    ];
    const label = it?.lot?"К торгам":it?.crafted?"На аукцион":it?"Слияние":"Улучшить";
    const title = r.plate.style==="ru" ? r.plate.text.replace(" ","|") : r.plate.text;
    show(`<section class="pc-card">
      <div class="pc-hero">
        <div class="pc-tools">
          <button id="cnClose" aria-label="Закрыть">${icon("close")}</button>
          <button id="pcPin" aria-label="Закрепить в гараже" aria-pressed="${pin}">${icon("pin")}</button>
          <button id="pcShare" aria-label="Отправить карточку в чат с ботом">${icon("share")}</button>
        </div>
        <button id="pcPlate" aria-label="Открыть 3D"><span class="pw">${framed(r.plate,"НЕ ТВОЙ УРОВЕНЬ","#fff")}</span></button>
        <h2>${esc(title)} ${it?'<small>#'+it.serial+'</small>':""}</h2>
        <p>${esc(tierName(r.eval))} · ${it?.lot?"На торгах":it?.crafted?"Из слияния":it?"Коллекционный":"В гараже"}</p>
        <div class="pc-actions">
          <button id="pcWear" aria-pressed="${wear}">${icon("wear")}${wear?"Снять":"Носить"}</button>
          <button id="pcColor">${icon("paint")}Перекрасить</button>
          <button id="cnMore">${icon("more")}Подробнее</button>
        </div>
        <div class="cn-menu" id="cnMenu" hidden>
          ${it?action("cnSell",it.lot?"К торгам":"Выставить на аукцион"):""}
          ${it?.lot?"":action("original","Действия с номером")}
          ${action("pcView","Открыть 3D")}
          ${it?"<small>Выпущено · "+d.issued.toLocaleString("ru-RU")+"</small>":""}
        </div>
      </div>
      <div class="pc-data">${rows.map(([k,v])=>'<div><span>'+k+'</span><b>'+v+'</b></div>').join("")}</div>
      <footer>${action(it?"cnForge":"cnUpgrade",label,true)}</footer>
    </section>`);
    if (photo && photo.startsWith("https://")) {
      const img = new Image(), slot = ui.querySelector(".pc-avatar");
      img.onload = ()=>slot.replaceChildren(img);
      img.alt = ""; img.src = photo;
    }
    let index = pref(key) % paints.length;
    function color() {
      const [name,...colors] = paints[index];
      get("pcPaint").textContent = name;
      ui.querySelector(".pc-hero").style.setProperty("--paint",colors.join(","));
    }
    color();
    get("pcColor").onclick = ()=>{
      index=(index+1)%paints.length; pref(key,index); color(); haptic.tap();
    };
    function toggle(k, active, text) {
      pref(k,active?0:id); renderGarage(); card(r); haptic.tap();
      toast(active?"Снято":text);
    }
    get("pcPin").onclick=()=>toggle("pin",pin,"Закреплено в гараже");
    get("pcWear").onclick=()=>toggle("wear",wear,"Номер выбран для машины в гараже");
    get("pcShare").onclick=async e=>{
      const btn=e.currentTarget;
      btn.disabled=true;
      try {await api("share",{roll_id:id}); toast("Карточка отправлена в чат с ботом");}
      catch(err){toast(err.message);}
      finally{btn.disabled=false;}
    };
    get("pcPlate").onclick=get("pcView").onclick=guard(async()=>{
      const v=await library();
      if (!get("pcPlate")) return;
      page("Номер в 3D",'<canvas class="cn-display"></canvas>'+action("pcBack","К номеру",true));
      get("pcBack").onclick=()=>card(r);
      clean=v.plate(ui.querySelector("canvas"),r.plate.text,it?.model??3);
    });
    get("cnMore").onclick=()=>{get("cnMenu").hidden=!get("cnMenu").hidden;};
    ui.querySelector(".pc-card").onclick=e=>{
      if(!e.target.closest("#cnMore,#cnMenu")) get("cnMenu")?.setAttribute("hidden","");
    };
    if(get("cnSell")) get("cnSell").onclick = ()=>it.lot?market():list(r);
    if(get("original")) get("original").onclick=()=>{close();openPlate(r);};
    if(it) get("cnForge").onclick=()=>it.lot?market():it.crafted?list(r):forge([r]);
    else get("cnUpgrade").onclick=()=>offer(id);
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
    open:id=>guard(async()=>{await load();card(d.garage.find(r=>r.id===id));})(),
    upgrade:id=>guard(async()=>{await load();offer(id);})(),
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
