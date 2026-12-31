// Панель ведущего. Логика игры унаследована от офлайн-версии (game-v3.template.html),
// добавлены: загрузка пакета вопросов с сервера, WebSocket-баззер с телефонов,
// отдельная страница /screen/ вместо окна-попапа с postMessage.

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const clone = (x) => JSON.parse(JSON.stringify(x));

const params = new URLSearchParams(location.search);
const ROOM_CODE = (params.get('code') || '').toUpperCase();
const HOST_TOKEN = params.get('token') || '';
const KEY = `squiz-host-${ROOM_CODE}`;

let pack = null;
let state = { view: 'home', round: 1, players: ['Игрок 1', 'Игрок 2', 'Игрок 3'].map((name) => ({ name, score: 0 })), played: [], current: null, reveal: false, hostAnswerVisible: false, hint: false, opener: 0, recipient: null, buzz: null, tried: [], resolved: false, effectApplied: false, finalStage: 0, wagers: [], finalCorrect: [], finalApplied: false };
let history = [], selectedEdit = null, mediaCache = {}, timer = null, seconds = 30, roomPlayers = [], stateUpdatedAt = 0, hostJoined = false, lastBuzzAnnouncement = null, buzzAnnouncementIsNew = false;

function toast(s) { $('#toast').textContent = s; $('#toast').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { $('#toast').hidden = true; }, 4200); }
function showHostGate() {
  const botLink = pack?.hostBotDeepLink;
  $('#app').innerHTML = `<section class="panel host-gate"><span class="role-tag host">Ведущий</span><h1>Открой панель через Telegram</h1><p class="muted">Ведущий подключается через бота, чтобы игра привязалась к Telegram ID и сохраняла сессию.</p>${botLink ? `<a class="host-gate-link" href="${esc(botLink)}">Открыть бота ведущим</a>` : '<p class="note">Ссылка ведущего через бота не настроена. Открой приглашение из админки или проверь TELEGRAM_BOT_USERNAME.</p>'}</section>`;
}
function save() { stateUpdatedAt = Date.now(); try { localStorage.setItem(KEY, JSON.stringify({ state, updatedAt: stateUpdatedAt })); } catch {} }
function checkpoint() { history.push(clone(state)); if (history.length > 40) history.shift(); }

// --- медиа-оверрайды (редактор может подменить картинку/звук локально) ---
let dbPromise;
function db() { if (!dbPromise) dbPromise = new Promise((resolve, reject) => { const req = indexedDB.open(`squiz-media-${ROOM_CODE}`, 1); req.onupgradeneeded = () => req.result.createObjectStore('files'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }); return dbPromise; }
async function mediaPut(id, data) { const d = await db(); await new Promise((ok, no) => { const tx = d.transaction('files', 'readwrite'); if (data) tx.objectStore('files').put(data, id); else tx.objectStore('files').delete(id); tx.oncomplete = ok; tx.onerror = () => no(tx.error); }); if (data) mediaCache[id] = data; else delete mediaCache[id]; }
async function loadMediaOverrides() { try { const d = await db(); const all = await new Promise((ok, no) => { const tx = d.transaction('files', 'readonly'), req = tx.objectStore('files').openCursor(), acc = {}; req.onsuccess = () => { const c = req.result; if (c) { acc[c.key] = c.value; c.continue(); } else ok(acc); }; req.onerror = () => no(req.error); }); mediaCache = all; } catch { /* нет IndexedDB — работаем без оверрайдов */ } }

function mediaSrc(c, revealed = false) {
  if (revealed && c.revealMediaUrl) return c.revealMediaUrl;
  return mediaCache[c.id] || c.mediaUrl;
}
const card = () => pack.cards.find((c) => c.id === state.current);
function secondsAt(t) { return t.split(':').reduce((n, x) => n * 60 + Number(x), 0); }

// Карточки-модификаторы: вместо вопроса — отдельный эффект со счётом.
function lowestPlayerIndex(st, openerIndex) {
  const lowest = Math.min(...st.players.map((p) => p.score));
  const n = st.players.length;
  for (let step = 1; step <= n; step++) {
    const i = (openerIndex + step) % n;
    if (st.players[i].score === lowest) return i;
  }
  return 0;
}

const MODIFIERS = {
  donate: {
    label: 'Тихий донат', setup: 'target',
    desc: (st, oi, ti, c) => `${esc(st.players[oi].name)} отдаёт ${c.value} очков игроку ${esc(st.players[ti].name)}.`,
    apply: (st, oi, ti, c) => { st.players[oi].score -= c.value; st.players[ti].score += c.value; },
  },
  carousel: {
    label: 'Карусель', setup: 'direction',
    desc: (st, oi, ti, c, direction) => direction
      ? `Очки всех игроков прокрутили ${direction === 'right' ? 'по часовой стрелке' : 'против часовой стрелки'}.`
      : 'Открывший выбирает направление: все очки переходят на соседнее место по кругу.',
    apply: (st, oi, ti, c, direction) => {
      const n = st.players.length, previous = st.players.map((p) => p.score), shift = direction === 'right' ? 1 : -1;
      st.players.forEach((p, i) => { p.score = previous[(i - shift + n) % n]; });
    },
  },
  pot: {
    label: 'Общий котёл', setup: 'automatic',
    desc: (st, oi, ti, c) => {
      const contribution = Math.round(c.value * .1), count = st.players.length - 1;
      return `Каждый из ${count} остальных игроков отдаёт ${contribution} очков. ${esc(st.players[oi].name)} получает из общего котла ${contribution * count}.`;
    },
    apply: (st, oi, ti, c) => {
      const contribution = Math.round(c.value * .1);
      st.players.forEach((p, i) => { if (i !== oi) { p.score -= contribution; st.players[oi].score += contribution; } });
    },
  },
  fivehundred: {
    label: 'Подлый пятихат', setup: 'decision',
    desc: (st, oi) => {
      const lowest = st.players[lowestPlayerIndex(st, oi)];
      return `Самый низкий счёт сейчас у ${esc(lowest.name)}. Если ${esc(st.players[oi].name)} согласится отдать ему пятихат, все игроки получат по 500. Если откажется — у него −500, а у ${esc(lowest.name)} всё равно +500.`;
    },
    apply: (st, oi, ti, c, choice) => {
      if (choice === 'accept') st.players.forEach((p) => { p.score += 500; });
      else { const lowest = lowestPlayerIndex(st, oi); st.players[oi].score -= 500; st.players[lowest].score += 500; }
    },
  },
};

function playerOptions(value, exclude = -1) { return state.players.map((p, i) => (i === exclude ? '' : `<option value="${i}" ${Number(value) === i ? 'selected' : ''}>${esc(p.name)}</option>`)).join(''); }
function swapOptions(selected) { return state.players.map((p, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>Место ${i + 1} — ${esc(p.name)}</option>`).join(''); }
function swapStateSeats(st, from, to) {
  if (!Array.isArray(st?.players) || from < 0 || to < 0 || from >= st.players.length || to >= st.players.length || from === to) return;
  [st.players[from], st.players[to]] = [st.players[to], st.players[from]];
  const moved = (index) => index === from ? to : index === to ? from : index;
  for (const key of ['opener', 'recipient', 'buzz']) if (Number.isInteger(st[key])) st[key] = moved(st[key]);
  if (Array.isArray(st.tried)) st.tried = st.tried.map(moved);
  for (const key of ['wagers', 'finalCorrect']) if (Array.isArray(st[key]) && from < st[key].length && to < st[key].length) [st[key][from], st[key][to]] = [st[key][to], st[key][from]];
}
function scores() { return `<div class="players">${state.players.map((p, i) => `<div class="player ${state.buzz === i ? 'active' : ''}"><div class="name">${esc(p.name)} · ${i + 1}</div><div class="score ${p.score < 0 ? 'negative' : ''}">${p.score.toLocaleString('ru-RU')}</div><button class="quiet" data-action="adjust" data-i="${i}">± очки</button></div>`).join('')}</div>`; }

function roomChip() {
  const connected = roomPlayers.filter(Boolean).length;
  const left = Math.max(0, Math.round((roomRoom.expiresAt - Date.now()) / 60000));
  return `<span class="room-chip">Комната <b>${esc(ROOM_CODE)}</b> · 📶 ${connected} с телефонов · доступ ещё ${left} мин</span>`;
}
let roomRoom = { expiresAt: Date.now() };

function header() {
  const inTelegram = !!window.Telegram?.WebApp?.initData;
  return `<header class="top"><a class="brand" href="#" data-action="home">что за <span>бред?!</span><i>панель ведущего</i></a><span class="role-tag host">Ведущий</span>${pack?.demo ? '<span class="role-tag screen">Демо · ответы скрыты</span>' : ''}${roomChip()}<nav class="row"><button class="quiet" data-action="home">Главная</button><button class="quiet" data-action="edit">Редактор</button><button class="quiet" data-action="undo" ${!history.length ? 'disabled' : ''}>↶ Отменить ход</button>${inTelegram ? '<button data-action="openBrowser">Открыть в браузере ↗</button>' : ''}<button data-action="fullscreen">⛶ Во весь экран</button><button data-action="screen" class="projector-btn">Табло ↗</button></nav></header>`;
}
function stats() { return `<div class="stats-strip"><span><strong>${pack.cards.length}</strong> вопросов</span><span><strong>${new Set(pack.cards.map(c=>c.category)).size}</strong> разных рубрик</span><span><strong>3</strong> раунда + финал</span><span><strong>2–6</strong> игроков или команд</span></div>`; }
function roleGuide() {
  return `<section class="panel role-guide"><div class="section-title"><span class="step">Экраны</span><h2>Три экрана игры</h2></div><div class="role-grid">
    <article class="role-card"><span class="role-tag host">Ведущий</span><h3>Эта панель</h3><p>${pack.demo ? 'Здесь вопросы, подсказки, таймер и начисление очков. В демо ответы скрыты.' : 'Здесь вопросы, ответы, подсказки, таймер и начисление очков. Подсказки видит только ведущий.'}</p></article>
    <article class="role-card"><span class="role-tag screen">Табло</span><h3>Общий экран</h3><p>Вопрос, категории, стоимость ячеек и очки. Подсказки ведущего сюда не передаются.</p><div class="row"><button class="primary" data-action="screen">Открыть табло ↗</button><button class="quiet" data-action="copyScreen">Скопировать ссылку</button></div></article>
    <article class="role-card"><span class="role-tag player">Игрок</span><h3>Баззер на телефоне</h3><p>Большая кнопка, статус ответа и личный счёт. Персональные приглашения через Telegram-бот находятся ниже.</p><button class="quiet" data-action="copyMiniapp">${pack.playerBotDeepLink ? 'Скопировать ссылку на бота' : 'Скопировать веб-ссылку баззера'}</button></article>
  </div></section>`;
}

function home() {
  return header() + `<section class="home-hero"><div class="hero-copy"><span class="eyebrow">SaaS-выпуск · ${ROOM_CODE}</span><h1>Что за<br>бред?!</h1><p class="muted">Соберите друзей. Баззер можно нажимать с телефона через Telegram.</p><div class="row"><button class="primary" data-action="play">${state.played.length ? 'Продолжить игру' : 'Погнали играть'} →</button></div></div></section>${stats()}${roleGuide()}
  <div class="columns"><section class="panel roster"><div class="section-title"><span class="step">01</span><h2>Кто в деле?</h2><select id="count">${[2,3,4,5,6].map((n) => `<option value="${n}" ${state.players.length === n ? 'selected' : ''}>${n} игроков</option>`).join('')}</select></div>
  <div class="name-grid">${state.players.map((p, i) => `<label class="name-field"><span class="player-dot dot-${i}">${i + 1}</span><input id="name${i}" data-name="${i}" maxlength="36" value="${esc(p.name)}"></label>`).join('')}</div>
  <div class="seat-swap"><label>Место<select id="swapFrom">${swapOptions(0)}</select></label><span aria-hidden="true">↔</span><label>Поменять с<select id="swapTo">${swapOptions(Math.min(1, state.players.length - 1))}</select></label><button class="quiet" data-action="swapSeats" ${hostJoined ? '' : 'disabled'}>Поменять местами</button></div>
  <p class="note seat-swap-note">Поменяйте места, чтобы порядок игроков совпадал с рассадкой. Подключённые баззеры и очки игроков тоже переместятся.</p>
  <p class="note">Игроки подключаются сами через Telegram-бот баззером — имена подхватятся автоматически. Либо жмите клавиши ${state.players.map((_, i) => `<kbd>${i + 1}</kbd>`).join(' ')} на общей клавиатуре.</p>
  <div class="row"><button class="primary" data-action="play">${state.played.length ? 'Вернуться к табло' : 'Начать первый раунд'} →</button>${state.played.length ? '<button data-action="reset">Новая партия</button>' : ''}</div></section>
  <section class="panel"><div class="section-title"><span class="step">02</span><h2>Пригласить игроков</h2></div>
  <p class="note">Код комнаты: <b>${esc(ROOM_CODE)}</b>. Каждому игроку — свою ссылку, она закрепит за ним место на табло.</p>
  <div class="invite-list">${state.players.map((p, i) => `<div class="invite-row"><span class="player-dot dot-${i}">${i + 1}</span><span>${esc(p.name)}</span><button class="quiet" data-action="copySeat" data-i="${i}">${pack.playerSeatBotLinks?.[i] ? 'Пригласить через бота' : 'Скопировать веб-ссылку'}</button></div>`).join('')}</div>
  <div class="toolbar"><button class="quiet" data-action="copyMiniapp">${pack.playerBotDeepLink ? 'Общая ссылка на бота' : 'Общая веб-ссылка баззера'}</button><button data-action="edit">${pack.demo ? 'Редактор вопросов · без ответов' : 'Редактор · содержит ответы'}</button></div>
  <details><summary>Как это работает</summary><p class="note">Откройте «Экран игроков» — получится ссылка, которую можно открыть на телевизоре или втором мониторе, даже с другого устройства. Нажатия с телефонов прилетают сюда и работают как клавиши 1–6.</p></details></section></div>
  <footer><span>Что за бред?! / SaaS-доступ на 12 часов</span><span>Комната закроется автоматически по истечении срока</span></footer>`;
}

function boardHTML() {
  const cats = [...new Set(pack.cards.filter((c) => c.round === state.round).map((c) => c.category))];
  return `<div class="board" style="--cols:${cats.length}">${cats.map((cat) => `<div class="category"><div class="catname">${esc(cat)}</div>${pack.cards.filter((c) => c.round === state.round && c.category === cat).sort((a, b) => a.value - b.value).map((c) => { const done = state.played.includes(c.id); return `<button class="tile ${done ? 'played' : ''}" data-action="open" data-id="${c.id}" ${done || (c.pendingImage && !mediaCache[c.id]) ? 'disabled' : ''}>${done ? '—' : c.value}</button>`; }).join('')}</div>`).join('')}</div>`;
}
function board() {
  const total = pack.cards.filter((c) => c.round === state.round).length;
  const done = pack.cards.filter((c) => c.round === state.round && state.played.includes(c.id)).length;
  return header() + `<section class="board-top"><div><div class="eyebrow">Выберите категорию и стоимость</div><h2 class="round-title">Раунд 0${state.round}<span>${['Разогреваем извилины', 'Логика покинула чат', 'Ставки растут'][state.round - 1]}</span></h2></div><div class="round-switch">${[1, 2, 3].map((r) => `<button data-action="round" data-r="${r}" class="${state.round === r ? 'selected' : ''}">0${r}</button>`).join('')}<button data-action="final" class="final-btn">Финал ↗</button></div></section>
  <div class="round-progress"><div style="width:${(done / total) * 100}%"></div></div>
  <div class="row spread board-caption"><label>Выбирает <select id="opener">${playerOptions(state.opener)}</select></label><span>${done} / ${total} вопросов</span></div>
  ${boardHTML()}
  ${done === total ? `<div class="round-done"><b>Раунд закрыт.</b><button class="primary" data-action="${state.round < 3 ? 'round' : 'final'}" data-r="${state.round + 1}">${state.round < 3 ? 'Следующий раунд →' : 'К финальной ставке →'}</button></div>` : ''}
  ${scores()}<p class="note" style="text-align:center">Выбирайте вопрос мышью. Клавиши 1–${state.players.length} и телефоны срабатывают после открытия задания.</p>`;
}

function visualHTML(c, src, revealed = false) {
  const crop = !revealed && c.crop ? c.crop : [0, 0, 100, 100], [x, y, w, h] = crop, ar = (revealed ? c.revealAspect || c.aspect : c.aspect) || 1;
  const masks = !revealed ? (c.masks || []) : [];
  const mediaElement = c.media === 'video' && !revealed
    ? `<video autoplay muted loop playsinline preload="auto" src="${esc(src)}" style="width:${10000 / w}%;height:${10000 / h}%;left:${-100 * x / w}%;top:${-100 * y / h}%"></video>`
    : `<img alt="Изображение к заданию" draggable="false" src="${esc(src)}" style="width:${10000 / w}%;height:${10000 / h}%;left:${-100 * x / w}%;top:${-100 * y / h}%">`;
  return `<div class="media"><div class="media-frame" style="--frame-ar:${ar};aspect-ratio:${ar};max-width:${Math.min(1100, ar * 550)}px">${mediaElement}${masks.map((m) => `<div class="cover" style="left:${(m[0] - x) * 100 / w}%;top:${(m[1] - y) * 100 / h}%;width:${m[2] * 100 / w}%;height:${m[3] * 100 / h}%"><span>?</span></div>`).join('')}</div>${revealed && (c.crop || c.masks?.length) ? '<p class="original-caption">Исходное изображение — без кадрирования и плашек</p>' : ''}</div>`;
}
function mediaHTML(c, revealed = state.reveal) {
  const src = mediaSrc(c, revealed); if (!src) return '<div class="hint">Вложение недоступно.</div>';
  if (c.media === 'audio') return `<div class="sound-stage"><div class="sound-glyph">♪</div><div class="sound-bars">${[20,45,70,100,65,35,80,55,25].map((h) => `<i style="height:${h}px"></i>`).join('')}</div><p>Слушаем. Узнаём. Нажимаем.</p><audio controls preload="metadata" src="${esc(src)}"></audio></div>`;
  return visualHTML(c, src, revealed);
}

function question() {
  const c = card(); if (!c) { state.view = 'board'; return board(); }
  if (c.modifier) {
    const mod = MODIFIERS[c.modifier], opener = state.players[state.opener];
    if (mod.setup === 'target' && state.recipient === null) return header() + `<div class="secret-stage modifier-stage"><div class="secret-icon">🎲</div><span class="eyebrow">Модификатор · ${esc(c.category)}</span><h1>Кому отдашь стоимость ячейки?</h1><p>${esc(opener.name)}, выбери игрока для тихого доната.</p><div class="row center-row"><select id="recipient">${playerOptions((state.opener + 1) % state.players.length, state.opener)}</select><button class="primary" data-action="assign">Выбрать →</button></div></div>${scores()}`;
    const description = mod.desc(state, state.opener, state.recipient, c, state.modifierDirection);
    let controls = '';
    if (state.effectApplied) controls = '<button class="primary" data-action="finish">К табло →</button>';
    else if (mod.setup === 'direction') controls = '<button class="primary" data-action="applyModifier" data-choice="left">Против часовой ↶</button><button class="primary" data-action="applyModifier" data-choice="right">По часовой ↷</button>';
    else if (mod.setup === 'decision') controls = '<button class="primary" data-action="applyModifier" data-choice="accept">Согласиться: всем +500</button><button class="danger" data-action="applyModifier" data-choice="decline">Отказаться: мне −500</button>';
    else controls = '<button class="primary" data-action="applyModifier">Раздать очки →</button>';
    return header() + `<div class="secret-stage modifier-stage"><div class="secret-icon">${state.effectApplied ? '✨' : '🎴'}</div><span class="eyebrow">${state.effectApplied ? 'Готово' : 'Модификатор'} · ${esc(mod.label)}</span><h1>${state.effectApplied ? 'Судьба решена.' : mod.setup === 'decision' ? 'Пятихат — согласен?' : 'Вот что сейчас случится.'}</h1><p>${description}</p><div class="row center-row">${controls}</div></div>${scores()}`;
  }
  if (c.secret && state.recipient === null) return header() + `<div class="secret-stage"><div class="secret-icon">↗</div><span class="eyebrow">А вот и поворот</span><h1>Передай другому.</h1><p>${esc(state.players[state.opener].name)}, этот вопрос отвечает соперник.</p><div class="row center-row"><select id="recipient">${playerOptions((state.opener + 1) % state.players.length, state.opener)}</select><button class="primary" data-action="assign">Открыть задание →</button></div></div>${scores()}`;
  const prompt = c.instruction || c.question;
  const isMeme = c.category === 'Мем под замазкой';
  const puzzle = c.media ? `${isMeme ? '' : `<div class="image-question">${esc(prompt)}</div>`}${mediaHTML(c)}${c.media === 'audio' ? '' : `<p class="task-text">${esc(c.question)}</p>`}` : `<div class="case-file"><div class="case-label"><span>ДЕЛО № ${String(pack.cards.indexOf(c) + 1).padStart(3, '0')}</span><span>${esc(prompt)}</span></div><div class="question">«${esc(c.question)}»</div><div class="case-stamp">ОБЪЯСНИТЬ НЕВОЗМОЖНО</div></div>`;
  return header() + `<div class="question-top"><div><span class="eyebrow">Раунд 0${c.round} / ${esc(c.category)}</span><div class="question-value">${c.value}<span>очков</span>${c.secret ? '<span class="badge">Секрет</span>' : ''}</div></div><div class="timer-box"><span class="timer" id="timer">${seconds}</span><button data-action="timer">${timer ? 'Пауза' : '▶ Таймер'}</button></div></div>
  <div class="qa-layout"><section class="puzzle-panel">${puzzle}${c.choices ? `<div class="choice-row">${c.choices.map((t) => `<button data-action="pickChoice" data-choice="${esc(t)}" ${state.resolved ? 'disabled' : ''}>${esc(t)}</button>`).join('')}</div>` : ''}${state.hint && c.hint ? `<div class="hint"><strong class="hint-label">Подсказка ведущему</strong>${esc(c.hint)}</div>` : ''}</section>
  <aside class="control-panel"><span class="eyebrow">${state.resolved ? 'Ответ принят' : state.buzz !== null ? 'Сейчас отвечает' : 'Кто первым нажмёт?'}</span>
  ${state.buzz !== null ? `<div class="buzz-callout ${buzzAnnouncementIsNew ? 'is-new' : ''}" role="status" aria-live="assertive"><span class="buzz-mark">01</span><span class="buzz-copy"><small>Первым нажал</small><strong>${esc(state.players[state.buzz].name)}</strong></span><span class="buzz-now">Отвечает</span></div>` : ''}
  <div class="buzzers">${state.players.map((p, i) => `<button data-action="buzz" data-i="${i}" ${state.tried.includes(i) || (c.secret && state.recipient !== i) || state.resolved ? 'disabled' : ''} class="buzzer ${state.buzz === i ? 'active' : ''}"><kbd>${i + 1}</kbd><span>${esc(p.name)}</span><b>${state.tried.includes(i) ? '✕' : state.buzz === i ? '←' : '↗'}</b></button>`).join('')}</div>
  <div class="judge-actions"><button data-action="correct" class="primary" ${state.buzz === null || state.resolved ? 'disabled' : ''}>✓ Верно <b>+${c.value}</b></button><button data-action="wrong" class="danger" ${state.buzz === null || state.resolved ? 'disabled' : ''}>✕ Мимо <b>−${c.value}</b></button></div>
  ${pack.demo ? '' : `<div class="answer-actions"><button class="reveal-btn" data-action="hostAnswer">${state.hostAnswerVisible ? 'Скрыть ответ ведущему' : 'Подсмотреть ответ · только ведущему'}</button><button class="reveal-btn" data-action="reveal">${state.reveal ? 'Скрыть ответ на табло' : 'Показать ответ на табло'}</button></div>`}${c.hint ? `<button class="reveal-btn" data-action="hint">${state.hint ? 'Скрыть подсказку ведущему' : 'Открыть подсказку ведущему'}</button>` : ''}
  ${state.reveal && !pack.demo ? `<div class="answer"><small>Показано на табло</small>${esc(c.answer)}</div>` : state.hostAnswerVisible && !pack.demo ? `<div class="answer host-answer"><small>Только ведущему</small>${esc(c.answer)}</div>` : ''}
  <div class="question-navigation"><button class="primary" data-action="finish">${state.resolved ? 'К табло →' : 'Закрыть вопрос →'}</button>${!state.resolved && !state.tried.length ? '<button class="quiet" data-action="back">Назад без отметки</button>' : ''}</div>
  ${pack.demo ? '' : `<details><summary>Заметка · только ведущему</summary><p class="note">${esc(c.note || '')}</p><p class="credit-line">${esc(c.credit || '')}</p></details>`}</aside></div>${scores()}`;
}

function finalView() {
  const f = pack.final;
  const media = f.mediaUrl ? mediaHTML(f, false) : '';
  const hostNote = !pack.demo && (f.note || f.answer) ? `<details><summary>Подсказка ведущему · финал</summary>${f.note ? `<p class="note">${esc(f.note)}</p>` : ''}${f.answer ? `<p class="note"><b>Ответ:</b> ${esc(f.answer)}</p>` : ''}</details>` : '';
  return header() + `<div class="eyebrow">Последний вопрос</div><h1>Всё на кону.</h1>${state.finalStage === 0 ? `<div class="panel"><h2>Ставки — до вопроса</h2><p class="muted">Каждый записывает ставку на бумаге и прячет её.</p>${state.players.map((p, i) => `<div class="wager-row"><span>${esc(p.name)} · ${p.score}</span><input id="wager${i}" type="number" min="0" max="${Math.max(0, p.score)}" value="${Math.min(state.wagers[i] || 0, Math.max(0, p.score))}"><small class="muted">0…${Math.max(0, p.score)}</small></div>`).join('')}<button data-action="startFinal" class="primary">Ставки приняты. Открыть вопрос</button></div>` : `<div class="question-stage">${media}${f.question ? `<div class="question">${esc(f.question)}</div>` : ''}</div>${state.finalStage >= 2 ? `${pack.demo ? '<p class="muted">В демо правильный ответ скрыт. Отметьте ответы игроков и подведите итоги.</p>' : `<div class="answer">${esc(f.answer)}</div>`}${state.players.map((p, i) => `<label><input type="checkbox" id="fc${i}" ${state.finalCorrect[i] ? 'checked' : ''} ${state.finalApplied ? 'disabled' : ''}> ${esc(p.name)} ответил верно${state.finalApplied ? ' · ставка ' + state.wagers[i] : ''}</label>`).join('')}<div class="toolbar"><button class="primary" data-action="settle" ${state.finalApplied ? 'disabled' : ''}>Подвести итоги</button></div>${state.finalApplied ? `<div class="panel"><h2>${winnerText()}</h2></div>` : ''}` : `<button class="primary" data-action="finalReveal">${pack.demo ? 'Перейти к оценке ответов' : 'Все написали — показать ответ'}</button>`}${hostNote}<div class="toolbar"><button data-action="back">К табло</button></div>`}${scores()}`;
}
function winnerText() { const best = Math.max(...state.players.map((p) => p.score)), w = state.players.filter((p) => p.score === best); return (w.length === 1 ? 'Победитель: ' : 'Ничья: ') + w.map((p) => esc(p.name)).join(', '); }

function editor() {
  const c = pack.cards.find((c) => c.id === selectedEdit);
  return header() + `<div class="eyebrow">${pack.demo ? 'Демо · ответы и заметки скрыты' : 'Только для ведущего · здесь открыты ответы'}</div><h2>Редактор вопросов</h2>
  <div class="editor-grid"><div><label>Раунд <select id="editRound">${[1, 2, 3].map((r) => `<option ${state.round === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
  <div class="edit-list">${pack.cards.filter((c) => c.round === state.round).map((c) => `<button class="edit-item" data-action="editCard" data-id="${c.id}"><span>${esc(c.category)} · ${c.value}</span><span>${c.media ? '▧' : 'Aa'}</span></button>`).join('')}</div></div>
  <div class="panel editor-form">${c ? `<h3>${esc(c.category)} · ${c.value}</h3><div class="field"><label>Вопрос</label><textarea id="eq">${esc(c.question)}</textarea></div>${pack.demo ? '<p class="muted">Ответы и заметки скрыты в демо-режиме.</p>' : `<div class="field"><label>Ответ</label><textarea id="ea">${esc(c.answer)}</textarea></div><div class="field"><label>Заметка ведущему</label><textarea id="en">${esc(c.note || '')}</textarea></div>`}${c.media ? `${mediaHTML(c, false)}<div class="field"><label>Заменить вложение</label><input type="file" id="mediaFile" accept="${c.media === 'audio' ? 'audio/*' : c.media === 'video' ? 'video/mp4,video/webm' : 'image/*'}"></div><button data-action="removeMedia">Вернуть исходное вложение</button>` : ''}<div class="toolbar"><button class="primary" data-action="saveCard">Сохранить задание</button></div>` : '<h3>Выберите вопрос слева</h3>'}</div></div>`;
}

function stopTimer() { clearInterval(timer); timer = null; }

function publicData() {
  const c = card(), waiting = !!((c?.secret || (c?.modifier && MODIFIERS[c.modifier].setup === 'target')) && state.recipient === null), isQ = state.view === 'question' && !waiting;
  const isFinalQuestion = state.view === 'final' && state.finalStage > 0;
  const isShlakoblockun = c?.category === 'Шлакоблокунь';
  const useRevealMedia = !!(state.reveal && c?.revealMediaUrl);
  const questionOpen = isQ && !!c && !c.modifier;
  return {
    round: state.round, players: state.players, buzz: state.buzz, view: state.view, board: boardHTML(), waiting,
    waitingModifier: !!(waiting && c?.modifier),
    questionOpen: isFinalQuestion || questionOpen, canBuzzSeats: state.players.map((_, i) => !!(!isFinalQuestion && questionOpen && state.buzz === null && !state.resolved && !state.tried.includes(i) && (!c?.secret || state.recipient === i))),
    modifier: isQ ? !!c?.modifier : false, modifierLabel: isQ && c?.modifier ? MODIFIERS[c.modifier].label : null,
    modifierApplied: isQ && c?.modifier ? state.effectApplied : null,
    question: isFinalQuestion ? null : isQ && !c?.modifier && c?.category !== 'Шлакоблокунь' ? c?.question : null,
    answer: isFinalQuestion ? state.finalStage >= 2 ? pack.final.answer : null : isQ && !c?.modifier && state.reveal ? c?.answer : null,
    media: isFinalQuestion ? pack.final.mediaUrl : isQ && !c?.modifier && c?.media ? useRevealMedia ? c.revealMediaUrl : mediaSrc(c) : null,
    mediaType: isFinalQuestion ? pack.final.media : useRevealMedia ? c?.revealMedia || 'image' : c?.media, category: isFinalQuestion ? 'Шлакоблокунь' : c?.category, value: c?.value,
    instruction: isFinalQuestion ? null : isQ && !isShlakoblockun ? c?.instruction : null,
    aspect: isFinalQuestion ? pack.final.aspect : isQ ? useRevealMedia ? c?.revealAspect || c?.aspect : c?.aspect : null, crop: isFinalQuestion ? pack.final.crop : isQ ? c?.crop : null, masks: isFinalQuestion ? pack.final.masks : isQ ? c?.masks : null,
    revealed: isFinalQuestion ? state.finalStage >= 2 : isQ && state.reveal,
    choices: isFinalQuestion ? null : isQ ? c?.choices : null, finalApplied: state.finalApplied, winner: state.finalApplied ? winnerText() : null,
    timerSeconds: timer ? seconds : null, tried: state.tried,
  };
}

function render() {
  const buzzKey = state.view === 'question' && state.current && state.buzz !== null ? `${state.current}:${state.buzz}` : null;
  buzzAnnouncementIsNew = !!buzzKey && buzzKey !== lastBuzzAnnouncement;
  lastBuzzAnnouncement = buzzKey;
  $('#app').innerHTML = state.view === 'home' ? home() : state.view === 'board' ? board() : state.view === 'question' ? question() : state.view === 'final' ? finalView() : editor();
  save();
  wsSendState();
}

function closeQ(mark) { stopTimer(); checkpoint(); mark = mark || state.resolved || state.effectApplied || state.tried.length > 0; if (mark && !state.played.includes(state.current)) state.played.push(state.current); state.view = 'board'; state.current = null; state.buzz = null; render(); }
function buzz(i) { const c = card(); if (state.view !== 'question' || !c || state.resolved || (c.secret && state.recipient !== i) || state.tried.includes(i) || state.buzz !== null) return; state.buzz = i; stopTimer(); render(); }

$('#app').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-action]'); if (!b || b.disabled) return;
  const a = b.dataset.action, i = Number(b.dataset.i), c = card();
  if (a === 'fullscreen') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.(); }
  if (a === 'hint') { state.hint = !state.hint; render(); }
  if (a === 'pickChoice') { if (pack.demo) { toast('В демо отметьте ответ вручную.'); return; } if (state.buzz === null) { toast('Сначала выберите отвечающего игрока.'); return; } const good = c.answer.toLocaleLowerCase('ru').startsWith(b.dataset.choice.toLocaleLowerCase('ru')); document.querySelector('[data-action=' + (good ? 'correct' : 'wrong') + ']')?.click(); return; }
  if (a === 'home') { stopTimer(); state.view = 'home'; render(); }
  if (a === 'swapSeats') {
    const from = Number($('#swapFrom')?.value), to = Number($('#swapTo')?.value);
    if (!hostJoined || !socket || socket.readyState !== WebSocket.OPEN) { toast('Подождите подключения панели к комнате.'); return; }
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) { toast('Выберите два разных места.'); return; }
    socket.send(JSON.stringify({ type: 'swap-seats', from, to }));
  }
  if (a === 'play') { stopTimer(); state.view = 'board'; render(); }
  if (a === 'edit') { stopTimer(); state.view = 'edit'; render(); }
  if (a === 'round') { state.round = Number(b.dataset.r); render(); }
  if (a === 'open') { checkpoint(); state.current = b.dataset.id; state.view = 'question'; state.reveal = false; state.hostAnswerVisible = false; state.hint = !!pack.cards.find((q) => q.id === b.dataset.id)?.hint; state.recipient = null; state.modifierDirection = null; state.buzz = null; state.tried = []; state.resolved = false; state.effectApplied = false; seconds = 30; render(); }
  if (a === 'assign') { checkpoint(); state.recipient = Number($('#recipient').value); render(); }
  if (a === 'applyModifier' && c?.modifier && !state.effectApplied) { checkpoint(); MODIFIERS[c.modifier].apply(state, state.opener, state.recipient, c, b.dataset.choice); if (c.modifier === 'carousel') state.modifierDirection = b.dataset.choice; state.effectApplied = true; render(); }
  if (a === 'buzz') buzz(i);
  if (a === 'correct' && state.buzz !== null && !state.resolved) { const who = state.buzz; checkpoint(); state.players[state.buzz].score += c.value; state.resolved = true; state.reveal = true; stopTimer(); render(); wsSendResult(who, true, c.value); }
  if (a === 'wrong' && state.buzz !== null && !state.resolved) { const who = state.buzz; checkpoint(); state.players[state.buzz].score -= c.value; state.tried.push(state.buzz); state.buzz = null; render(); wsSendResult(who, false, c.value); }
  if (a === 'hostAnswer') { state.hostAnswerVisible = !state.hostAnswerVisible; render(); }
  if (a === 'reveal') { stopTimer(); state.reveal = !state.reveal; render(); }
  if (a === 'finish') closeQ(true);
  if (a === 'back') { if (state.view === 'question') closeQ(false); else { state.view = 'board'; render(); } }
  if (a === 'undo' && history.length) { stopTimer(); state = history.pop(); render(); }
  if (a === 'timer') {
    if (timer) { stopTimer(); b.textContent = '▶ Таймер'; render(); }
    else { if (seconds <= 0) seconds = 30; $('#timer').textContent = seconds; b.textContent = 'Пауза'; timer = setInterval(() => { seconds--; const el = $('#timer'); if (el) el.textContent = seconds; wsSendState(); if (seconds <= 0) { stopTimer(); toast('Время вышло.'); render(); } }, 1000); wsSendState(); }
  }
  if (a === 'adjust') { const amount = prompt('На сколько изменить счёт? Например: 500 или -300', '0'); if (amount !== null && amount.trim() !== '' && Number.isFinite(Number(amount))) { checkpoint(); state.players[i].score += Number(amount); render(); } }
  if (a === 'final') { stopTimer(); state.view = 'final'; render(); }
  if (a === 'startFinal') { const ws = state.players.map((_, i) => Number($('#wager' + i).value)); if (ws.some((w, i) => !Number.isInteger(w) || w < 0 || w > Math.max(0, state.players[i].score))) { toast('Ставка должна быть целым числом от 0 до текущего счёта.'); return; } checkpoint(); state.wagers = ws; state.finalStage = 1; state.finalCorrect = []; render(); }
  if (a === 'finalReveal') { state.finalStage = 2; render(); }
  if (a === 'settle' && !state.finalApplied) { checkpoint(); state.finalCorrect = state.players.map((_, i) => $('#fc' + i).checked); state.players.forEach((p, i) => { p.score += state.wagers[i] * (state.finalCorrect[i] ? 1 : -1); }); state.finalApplied = true; render(); }
  if (a === 'reset' && confirm('Обнулить очки и сыгранные ячейки?')) { checkpoint(); state.players.forEach((p) => { p.score = 0; }); state.played = []; state.current = null; state.round = 1; state.buzz = null; state.opener = 0; state.finalStage = 0; state.finalApplied = false; state.wagers = []; state.finalCorrect = []; render(); }
  if (a === 'editCard') { selectedEdit = b.dataset.id; render(); }
  if (a === 'saveCard') { const q = pack.cards.find((x) => x.id === selectedEdit); if (!$('#eq').value.trim() || (!pack.demo && !$('#ea').value.trim())) { toast('Заполните вопрос и ответ.'); return; } q.question = $('#eq').value.trim(); if (!pack.demo) { q.answer = $('#ea').value.trim(); q.note = $('#en').value.trim(); } render(); toast('Задание сохранено (на время сессии)'); }
  if (a === 'removeMedia') { try { await mediaPut(selectedEdit, null); render(); } catch { toast('Не удалось удалить медиа'); } }
  if (a === 'copyMiniapp') { const url = pack.playerBotDeepLink || `${location.origin}/miniapp/?code=${ROOM_CODE}`; try { await navigator.clipboard.writeText(url); toast(pack.playerBotDeepLink ? 'Ссылка на бота скопирована' : 'Веб-ссылка баззера скопирована'); } catch { prompt('Скопируйте ссылку:', url); } }
  if (a === 'copyScreen') { const url = `${location.origin}/screen/?code=${ROOM_CODE}`; try { await navigator.clipboard.writeText(url); toast('Ссылка на табло скопирована'); } catch { prompt('Скопируйте ссылку:', url); } }
  if (a === 'copySeat') { const url = pack.playerSeatBotLinks?.[i] || `${location.origin}/miniapp/?code=${ROOM_CODE}&seat=${i}`; try { await navigator.clipboard.writeText(url); toast(pack.playerSeatBotLinks?.[i] ? `Приглашение через бота для «${state.players[i].name}» скопировано` : `Веб-ссылка для «${state.players[i].name}» скопирована`); } catch { prompt('Скопируйте ссылку:', url); } }
  if (a === 'openBrowser') { const url = new URL('/host/', location.origin); url.searchParams.set('code', ROOM_CODE); url.searchParams.set('token', HOST_TOKEN); const tg = window.Telegram?.WebApp; if (tg?.openLink) tg.openLink(url.toString()); else window.open(url.toString(), '_blank', 'noopener'); }
  if (a === 'screen') { const w = window.open(`${location.origin}/screen/?code=${ROOM_CODE}`, 'quiz-screen', 'width=1440,height=900'); if (!w) toast('Разрешите всплывающее окно.'); }
});

$('#app').addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'count') { const n = Number(t.value); if (state.played.length && !confirm('Изменение числа игроков сбросит текущую партию. Продолжить?')) { render(); return; } state.players = Array.from({ length: n }, (_, i) => ({ name: state.players[i]?.name || 'Игрок ' + (i + 1), score: 0 })); state.played = []; state.opener = 0; state.finalStage = 0; state.finalApplied = false; state.wagers = []; state.finalCorrect = []; history = []; render(); }
  if (t.dataset.name !== undefined) { state.players[Number(t.dataset.name)].name = t.value.trim() || 'Игрок ' + (Number(t.dataset.name) + 1); save(); wsSendState(); }
  if (t.id === 'opener') { state.opener = Number(t.value); save(); }
  if (t.id === 'editRound') { state.round = Number(t.value); selectedEdit = null; render(); }
  if (t.id === 'mediaFile' && t.files[0]) {
    const f = t.files[0], q = pack.cards.find((x) => x.id === selectedEdit);
    if (f.size > 15 * 1024 * 1024) { toast('Максимальный размер — 15 МБ.'); return; }
    try { const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); }); await mediaPut(q.id, data); render(); toast('Вложение заменено на время сессии'); } catch { toast('Не удалось сохранить файл.'); }
  }
});
document.addEventListener('keydown', (e) => { if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.ctrlKey || e.altKey || e.metaKey) return; const i = Number(e.key) - 1; if (i >= 0 && i < state.players.length) { e.preventDefault(); buzz(i); } });

// --- WebSocket: приём баззов с телефонов, трансляция состояния на /screen/ ---
let socket = null;
function wsSendState() { if (socket && socket.readyState === WebSocket.OPEN && pack) socket.send(JSON.stringify({ type: 'state', state: publicData(), sessionState: { state, updatedAt: stateUpdatedAt } })); }
function wsSendResult(index, correct, value) { if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'result', index, correct, value })); }
function syncRoomPlayers(names) {
  roomPlayers = Array.isArray(names) ? names : [];
  let lastOccupied = -1;
  roomPlayers.forEach((name, i) => { if (name) lastOccupied = i; });
  while (state.players.length <= lastOccupied && state.players.length < 6) {
    const i = state.players.length;
    state.players.push({ name: `Игрок ${i + 1}`, score: 0 });
  }
  for (let i = 0; i < state.players.length && i < roomPlayers.length; i++) {
    if (roomPlayers[i]) state.players[i].name = roomPlayers[i];
  }
}
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${proto}://${location.host}/ws`);
  const tg = window.Telegram?.WebApp;
  tg?.ready?.();
  socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'join', role: 'host', code: ROOM_CODE, hostToken: HOST_TOKEN, initData: tg?.initData || '' })));
  socket.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'join-error') {
      const reasons = { 'telegram-required': 'Откройте панель из Telegram-бота.', 'host-id-mismatch': 'Эта комната привязана к Telegram ведущего, который создал сессию.', 'bad-token': 'Неверная ссылка ведущего.', 'not-found': 'Комната не найдена или срок доступа истёк.' };
      if (msg.reason === 'telegram-required') { showHostGate(); return; }
      toast('Не удалось подключить: ' + (reasons[msg.reason] || msg.reason)); return;
    }
    if (msg.type === 'joined') {
      hostJoined = true;
      roomRoom.expiresAt = msg.expiresAt;
      syncRoomPlayers(msg.players);
      if (msg.sessionState?.state && Number(msg.sessionState.updatedAt) > stateUpdatedAt) {
        state = { ...state, ...msg.sessionState.state };
        stateUpdatedAt = Number(msg.sessionState.updatedAt) || 0;
      }
      syncRoomPlayers(roomPlayers);
      render();
    }
    if (msg.type === 'seats-swapped') {
      swapStateSeats(state, msg.from, msg.to);
      history.forEach((snapshot) => swapStateSeats(snapshot, msg.from, msg.to));
      render();
      toast(`Игроки поменялись местами: ${msg.from + 1} ↔ ${msg.to + 1}`);
    }
    if (msg.type === 'swap-error') toast('Не удалось поменять места. Обновите панель и попробуйте ещё раз.');
    if (msg.type === 'players') { syncRoomPlayers(msg.players); render(); }
    if (msg.type === 'remote-buzz') buzz(msg.index);
  });
  socket.addEventListener('close', () => { hostJoined = false; if (pack) render(); setTimeout(connectWS, 2000); });
}

(async () => {
  if (!ROOM_CODE || !HOST_TOKEN) { $('#app').innerHTML = '<main><p>Нет кода комнаты или токена ведущего. Откройте ссылку, выданную после покупки доступа на странице <a href="/buy/">/buy/</a>.</p></main>'; return; }
  try {
    const res = await fetch(`/api/rooms/${ROOM_CODE}/pack?token=${encodeURIComponent(HOST_TOKEN)}`);
    if (!res.ok) throw new Error(res.status === 403 ? 'Неверный токен ведущего.' : 'Комната не найдена или доступ истёк.');
    pack = await res.json();
  } catch (e) { $('#app').innerHTML = `<main><p>${esc(e.message)}</p></main>`; return; }
  try { const saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved?.state) { state = { ...state, ...saved.state }; stateUpdatedAt = Number(saved.updatedAt) || 0; } } catch {}
  await loadMediaOverrides();
  connectWS();
  render();
})();
