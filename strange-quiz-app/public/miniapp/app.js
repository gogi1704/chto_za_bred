const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const params = new URLSearchParams(location.search);
const ROOM_CODE = (params.get('code') || '').toUpperCase();
const SEAT = params.get('seat') !== null && Number.isInteger(Number(params.get('seat'))) ? Number(params.get('seat')) : null;

const tg = window.Telegram?.WebApp;
tg?.ready(); tg?.expand();

let myIndex = null, myName = '';
let lastState = null;
let socket = null;

function joinScreen(defaultName, error) {
  $('#app').innerHTML = `
    <span class="role-tag player">Игрок</span>
    <h1>Баззер</h1>
    <p class="muted">Комната <b>${esc(ROOM_CODE)}</b>${SEAT !== null ? ` · место ${SEAT + 1}` : ''}</p>
    ${error ? `<p style="color:var(--coral)">${esc(error)}</p>` : ''}
    <div class="join-form">
      <input id="nameInput" maxlength="36" placeholder="Твоё имя" value="${esc(defaultName)}">
      <button class="primary" id="joinBtn">Присоединиться →</button>
    </div>`;
  $('#joinBtn').onclick = () => {
    const name = $('#nameInput').value.trim();
    if (!name) { $('#nameInput').focus(); return; }
    myName = name;
    socket.send(JSON.stringify({ type: 'join', role: 'player', code: ROOM_CODE, name, seat: SEAT, initData: tg?.initData || '' }));
  };
}

function playScreen() {
  $('#app').innerHTML = `
    <span class="role-tag player">Игрок</span>
    <span class="eyebrow">Место ${myIndex + 1}</span>
    <h1>${esc(myName)}</h1>
    <div class="score-pill" id="scorePill">0</div>
    <button class="buzz-btn" id="buzzBtn" disabled>ЖДИ</button>
    <p class="status-line" id="statusLine">Подключение к игре…</p>`;
  $('#buzzBtn').onclick = () => {
    socket.send(JSON.stringify({ type: 'buzz' }));
    tg?.HapticFeedback?.impactOccurred('heavy');
  };
  renderState();
}

function renderState() {
  const btn = $('#buzzBtn'), status = $('#statusLine'), pill = $('#scorePill');
  if (!btn || !lastState) return;
  const d = lastState;
  const me = d.players?.[myIndex];
  if (pill && me) pill.textContent = me.score.toLocaleString('ru-RU');
  btn.classList.remove('won', 'is-live');

  if (d.view !== 'question') {
    btn.disabled = true; btn.textContent = 'ЖДИ';
    status.textContent = d.view === 'board' ? 'Ведущий выбирает вопрос…' : 'Игра ещё не началась';
    return;
  }
  if (d.waiting || !d.questionOpen) {
    btn.disabled = true; btn.textContent = 'ЖДИ';
    status.textContent = d.waitingModifier ? 'Ведущий открывает сюрприз…' : d.waiting ? 'Сейчас передают ход другому игроку' : 'Ведущий готовит следующий ход…';
    return;
  }
  if (d.buzz === myIndex) {
    btn.disabled = true; btn.textContent = 'ТЫ ПЕРВЫЙ!'; btn.classList.add('won');
    status.textContent = 'Отвечай вслух ведущему';
    return;
  }
  if (d.buzz !== null) {
    btn.disabled = true; btn.textContent = 'ЗАНЯТО';
    status.textContent = `Первым нажал: ${esc(d.players?.[d.buzz]?.name || '?')}`;
    return;
  }
  if (d.tried?.includes(myIndex)) {
    btn.disabled = true; btn.textContent = 'МИМО';
    status.textContent = 'Ты уже пробовал на этом вопросе';
    return;
  }
  if (!d.canBuzz) {
    btn.disabled = true; btn.textContent = 'ЖДИ';
    status.textContent = 'Этот вопрос передан другому игроку.';
    return;
  }
  btn.disabled = false; btn.textContent = 'ЖМИ!'; btn.classList.add('is-live');
  status.textContent = 'Вопрос открыт — жми первым!';
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${proto}://${location.host}/ws`);
  socket.addEventListener('open', () => {
    const defaultName = tg?.initDataUnsafe?.user?.first_name || '';
    joinScreen(defaultName, null);
  });
  socket.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'join-error') {
      const reasons = { full: 'В комнате уже 6 игроков.', 'not-found': 'Комната не найдена или доступ истёк.' };
      joinScreen(myName, reasons[msg.reason] || 'Не удалось подключиться.');
      return;
    }
    if (msg.type === 'joined' && msg.role === 'player') { myIndex = msg.index; myName = msg.name; playScreen(); }
    if (msg.type === 'seat-changed' && Number.isInteger(msg.index)) { myIndex = msg.index; myName = msg.name || myName; playScreen(); }
    if (msg.type === 'state') { lastState = msg.state; renderState(); }
  });
  socket.addEventListener('close', () => setTimeout(connect, 2000));
}

if (!ROOM_CODE) $('#app').innerHTML = '<h1>Нет кода комнаты</h1><p class="muted">Открой ссылку, которую прислал ведущий.</p>';
else connect();
