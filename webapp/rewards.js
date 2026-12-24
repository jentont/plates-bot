(() => {
  "use strict";
  const tg = window.Telegram?.WebApp;
  const headers = () => ({ "X-Init-Data": tg?.initData || "" });
  const messages = {
    check_failed: "Не удалось проверить подписку. Попробуй ещё раз.",
    not_subscribed: "Участие пока не подтверждено. Вступи в чат и повтори проверку.",
    task_unavailable: "Задание сняли. Обнови список.",
    bad_init_data: "Открой игру заново через Telegram."
  };

  async function request(id) {
    const options = { headers: headers(), cache: "no-store" };
    if (id !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.method = "POST";
      options.body = JSON.stringify({ id });
    }
    const response = await fetch(id === undefined ? "api/rewards" : "api/rewards/claim", options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  }

  async function avatar(el, task) {
    el.textContent = task.title.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join("").toUpperCase();
    try {
      const response = await fetch("api/rewards/avatar/" + task.id, { headers: headers() });
      if (!response.ok) return;
      const img = new Image();
      img.alt = "";
      img.src = URL.createObjectURL(await response.blob());
      try {
        await img.decode();
        if (el.isConnected) el.replaceChildren(img);
      } finally { URL.revokeObjectURL(img.src); }
    } catch { /* Initials remain visible if Telegram is unavailable. */ }
  }

  window.showRewards = async function showRewards({data, empty, shop} = {}) {
    const sheet = document.getElementById("sheet");
    const back = document.getElementById("sheet-back");
    const root = document.createElement("section");
    root.className = "rw-panel";
    const find = sel => root.querySelector(sel);
    const close = () => { sheet.hidden = back.hidden = true; };
    sheet.replaceChildren(root);
    sheet.hidden = back.hidden = false;
    sheet.scrollTop = 0;

    function layout(title, description) {
      root.innerHTML = `<header><span>НОМЕРА <i></i> БОНУСЫ</span><button class="rw-x" aria-label="Закрыть">×</button></header>
        <h2></h2><p class="rw-desc"></p><div class="rw-content"></div><div class="rw-note" role="status"></div>`;
      find(".rw-x").onclick = close;
      find("h2").textContent = title;
      find(".rw-desc").textContent = description;
    }
    function button(label, fn, primary = false) {
      const btn = document.createElement("button");
      btn.className = "rw-button" + (primary ? " rw-primary" : "");
      btn.textContent = label;
      btn.onclick = fn;
      root.append(btn);
      return btn;
    }
    function prizes(reward) {
      find(".rw-content").innerHTML = `<div class="rw-prizes">
        <div><img src="static/img/3d/bolt.png" alt=""><span><b>+${reward.energy}</b>Энергия</span></div>
        <div><img src="static/img/3d/money.png" alt=""><span><b>+${reward.money.toLocaleString("ru-RU")} ₽</b>Игровые рубли</span></div>
      </div>`;
    }
    function render(result, index = 0) {
      const tasks = result.tasks.filter(task => !task.claimed);
      if (!tasks.length) {
        layout(result.tasks.length ? "Все бонусы получены" : "Пока нет заданий", "Загляни позже за новыми бонусами.");
        button("Готово", close, true);
        return;
      }
      const task = tasks[index];
      layout(empty ? "Прокруты закончились" : "Бонус за подписку", "Подпишись на канал или вступи в группу и забери бонус.");
      prizes(task.reward || result.reward);
      find(".rw-content").insertAdjacentHTML("beforeend", `<div class="rw-channel">
        <div class="rw-avatar"></div><div class="rw-title"><small>Спонсор</small><b></b></div>
        <a target="_blank" rel="noopener noreferrer">Открыть <span>↗</span></a></div>`);
      find(".rw-title b").textContent = task.title;
      avatar(find(".rw-avatar"), task);
      const link = find("a");
      link.href = task.link;
      link.onclick = event => {
        if (tg?.openTelegramLink) {
          event.preventDefault();
          tg.openTelegramLink(task.link);
        }
      };
      const check = button("Проверить и забрать", async () => {
        const buttons = root.querySelectorAll("button:not(.rw-x)");
        buttons.forEach(b=>b.disabled=true);
        check.textContent = "Проверяем…";
        const note = find(".rw-note");
        note.textContent = "";
        try {
          const response = await request(task.id);
          window.dispatchEvent(new CustomEvent("rewards:balance", { detail: response }));
          if (!root.isConnected) return;
          layout(response.paid ? "Бонус получен" : "Бонус уже получен",
            "Энергия и игровые рубли на балансе.");
          prizes(response.reward);
          button(empty ? "К прокрутке" : "Готово", close, true);
          if (response.tasks.some(t=>!t.claimed)) button("Ещё задания",()=>{empty=false;render(response);});
        } catch (error) {
          buttons.forEach(b=>b.disabled=false);
          check.textContent = "Проверить и забрать";
          note.textContent = messages[error.message] || "Нет связи. Повтори проверку.";
          if (error.message === "task_unavailable") {
            check.textContent = "Обновить";
            check.onclick = () => showRewards({empty,shop});
          }
        }
      }, true);
      if (tasks.length > 1) {
        const nav = document.createElement("div");
        nav.className = "rw-nav";
        nav.innerHTML = '<button aria-label="Предыдущее задание">‹</button><span>Задание ' + (index+1) + ' из ' + tasks.length + '</span><button aria-label="Следующее задание">›</button>';
        nav.firstChild.onclick = () => render(result, (index+tasks.length-1)%tasks.length);
        nav.lastChild.onclick = () => render(result, (index+1)%tasks.length);
        root.append(nav);
      }
      if (empty && shop) button("Купить энергию за Stars", shop);
    }
    if (data) return render(data);
    layout("Бонусы", "Загружаем задания…");
    try { render(await request()); }
    catch {
      layout("Нет связи", "Не удалось загрузить задания.");
      button("Повторить",()=>showRewards({empty,shop}),true);
    }
  };
  document.addEventListener("click", e => {
    if (e.target.closest("[data-rewards]")) window.showRewards();
  });
})();
