const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

let pollTimer = null;

function loginView(error) {
  $('#app').innerHTML = `
    <div class="login-wrap">
      <h1>что за <span style="color:var(--acid)">бред?!</span></h1>
      <p class="eyebrow">Админ-панель</p>
      ${error ? `<p style="color:var(--coral)">${esc(error)}</p>` : ''}
      <input id="pw" type="password" placeholder="Пароль">
      <button class="primary" id="loginBtn" style="width:100%">Войти</button>
    </div>`;
  const submit = async () => {
    const password = $('#pw').value;
    const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    if (res.ok) dashboard();
    else loginView(res.status === 400 ? 'ADMIN_PASSWORD не задан на сервере (.env)' : 'Неверный пароль');
  };
  $('#loginBtn').onclick = submit;
  $('#pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  $('#pw').focus();
}

function fmtTime(ts) { return new Date(ts).toLocaleString('ru-RU'); }
function timeLeft(ts) { const min = Math.round((ts - Date.now()) / 60000); if (min <= 0) return 'истёк'; if (min < 60) return `${min} мин`; return `${Math.floor(min / 60)} ч ${min % 60} мин`; }

function roomRow(room) {
  const expired = Date.now() > room.expiresAt;
  const players = room.players.filter(Boolean);
  return `<tr>
    <td data-th="Комната"><b>${esc(room.code)}</b><div class="link-row">
      <a href="${esc(room.hostUrl)}" target="_blank">ведущий</a>
      <a href="${esc(room.screenUrl)}" target="_blank">экран</a>
      <a href="${esc(room.miniAppUrl)}" target="_blank">баззер</a>
      ${room.playerBotDeepLink ? `<a href="${esc(room.playerBotDeepLink)}" target="_blank">бот · игрок</a>` : ''}
      ${room.hostBotDeepLink ? `<a href="${esc(room.hostBotDeepLink)}" target="_blank">бот · ведущий</a>` : ''}
    </div></td>
    <td data-th="Источник"><span class="tag ${expired ? 'expired' : room.source}">${expired ? 'истёк' : room.source === 'admin' ? 'админ' : room.source === 'demo' ? 'демо · без ответов' : 'оплата'}</span></td>
    <td data-th="Создана">${fmtTime(room.createdAt)}</td>
    <td data-th="Осталось">${expired ? '—' : timeLeft(room.expiresAt)}</td>
    <td data-th="Ведущий">${room.hostConnected ? '🟢 онлайн' : '⚪ офлайн'}</td>
    <td data-th="Игроки" class="mini-players">${players.length ? players.map((p) => `<b>${esc(p.name)}</b>${p.connected ? '🟢' : '⚪'}${p.hasTelegram ? '✈️' : ''}`).join('<br>') : '—'}</td>
    <td><button class="quiet" data-close="${esc(room.code)}" ${expired ? 'disabled' : ''}>Закрыть</button></td>
  </tr>`;
}

async function refreshRooms() {
  const res = await fetch('/api/admin/rooms');
  if (res.status === 401) { clearInterval(pollTimer); loginView(); return; }
  const { rooms } = await res.json();
  const tbody = $('#roomsBody');
  if (!tbody) return;
  tbody.innerHTML = rooms.length ? rooms.map(roomRow).join('') : '<tr><td colspan="7" class="muted">Комнат пока нет</td></tr>';
  tbody.querySelectorAll('[data-close]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm(`Закрыть комнату ${btn.dataset.close} прямо сейчас?`)) return;
      await fetch(`/api/admin/rooms/${btn.dataset.close}/close`, { method: 'POST' });
      refreshRooms();
    };
  });
}

function dashboard() {
  $('#app').innerHTML = `
    <header class="top"><a class="brand" href="#">что за <span>бред?!</span><i>бизнес-панель</i></a><span class="role-tag admin">Admin</span>
      <nav class="row"><button class="quiet" id="logoutBtn">Выйти</button></nav>
    </header>
    <div class="row spread" style="margin-bottom:8px">
      <h1 style="margin:0">Комнаты</h1>
      <label class="festive-toggle row" style="margin:0;color:var(--text)">
        <input type="checkbox" id="festiveToggle" style="width:auto"> 🎄 Праздничный дизайн
      </label>
    </div>
    <div id="integrationStatus"></div>
    <div class="row create-row">
      <div><label>Часов доступа</label><input id="hours" type="number" value="12" min="1" max="72"></div>
      <button class="primary" id="createBtn">+ Создать стол</button>
      <button id="createDemoBtn">Создать демо · ответы скрыты</button>
    </div>
    <div class="panel table-panel"><div class="table-scroll">
      <table class="admin-table">
        <thead><tr><th>Комната</th><th>Источник</th><th>Создана</th><th>Осталось</th><th>Ведущий</th><th>Игроки</th><th></th></tr></thead>
        <tbody id="roomsBody"><tr><td colspan="7" class="muted">Загрузка…</td></tr></tbody>
      </table>
    </div></div>`;
  $('#logoutBtn').onclick = async () => { await fetch('/api/admin/logout', { method: 'POST' }); clearInterval(pollTimer); loginView(); };
  fetch('/api/admin/config').then((r) => r.json()).then((cfg) => {
    const box = $('#integrationStatus');
    if (!box) return;
    if (cfg.telegramReady) box.innerHTML = '<p class="note">🟢 Бот готов. Приглашения открываются внутри Telegram.</p>';
    else {
      const missing = [!cfg.hasBotCredentials ? 'TELEGRAM_BOT_TOKEN и TELEGRAM_BOT_USERNAME' : '', !cfg.securePublicUrl ? 'PUBLIC_BASE_URL с HTTPS адресом' : ''].filter(Boolean).join(' и ');
      box.innerHTML = `<p class="note">🟡 Веб-комнаты работают. Для ссылок через Telegram-бота настройте ${esc(missing)} в .env и перезапустите сервер.</p>`;
    }
  });
  fetch('/api/settings').then((r) => r.json()).then(({ festiveMode }) => { $('#festiveToggle').checked = festiveMode; });
  $('#festiveToggle').onchange = async (e) => {
    await fetch('/api/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ festiveMode: e.target.checked }) });
  };
  const createRoom = async (source) => {
    const hours = Number($('#hours').value) || 12;
    const res = await fetch('/api/admin/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours, source }) });
    const room = await res.json();
    const hostInvite = room.hostBotDeepLink || room.hostUrl;
    await navigator.clipboard?.writeText(hostInvite).catch(() => {});
    const label = source === 'demo' ? 'демо без ответов' : 'полная игра';
    alert(`Стол ${room.code} создан (${label}). Ссылка ведущего скопирована в буфер.\n\nВедущий: ${hostInvite}\nИгроки: ${room.playerBotDeepLink || room.miniAppUrl}\nТабло: ${room.screenUrl}\n\nЕсли Telegram не настроен, используйте прямые веб-ссылки из списка комнат.`);
    refreshRooms();
  };
  $('#createBtn').onclick = () => createRoom('admin');
  $('#createDemoBtn').onclick = () => createRoom('demo');
  refreshRooms();
  pollTimer = setInterval(refreshRooms, 10000);
}

(async () => {
  const res = await fetch('/api/admin/me');
  const { authed } = await res.json();
  if (authed) dashboard(); else loginView();
})();
