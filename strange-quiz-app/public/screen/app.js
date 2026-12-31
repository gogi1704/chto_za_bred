const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const params = new URLSearchParams(location.search);
const ROOM_CODE = (params.get('code') || '').toUpperCase();
let lastBuzzAnnouncement = null;

function visualHTML(d) {
  const crop = !d.revealed && d.crop ? d.crop : [0, 0, 100, 100], [x, y, w, h] = crop, ar = (d.aspect || 1) * w / h;
  const masks = !d.revealed ? (d.masks || []) : [];
  const mediaElement = d.mediaType === 'video' && !d.revealed
    ? `<video autoplay muted loop playsinline preload="auto" src="${esc(d.media)}" style="width:${10000 / w}%;height:${10000 / h}%;left:${-100 * x / w}%;top:${-100 * y / h}%"></video>`
    : `<img alt="" src="${esc(d.media)}" style="width:${10000 / w}%;height:${10000 / h}%;left:${-100 * x / w}%;top:${-100 * y / h}%">`;
  return `<div class="media"><div class="media-frame" style="--frame-ar:${ar};aspect-ratio:${ar}">${mediaElement}${masks.map((m) => `<div class="cover" style="left:${(m[0] - x) * 100 / w}%;top:${(m[1] - y) * 100 / h}%;width:${m[2] * 100 / w}%;height:${m[3] * 100 / h}%"><span>?</span></div>`).join('')}</div></div>`;
}

function render(d) {
  const buzzKey = d.view === 'question' && d.questionOpen && d.buzz !== null ? `${d.round}:${d.category}:${d.value}:${d.buzz}` : null;
  const buzzAnnouncementIsNew = !!buzzKey && buzzKey !== lastBuzzAnnouncement;
  lastBuzzAnnouncement = buzzKey;
  const ps = `<div class="players">${d.players.map((p, i) => `<div class="player ${d.buzz === i ? 'active' : ''}"><div class="name">${esc(p.name)}${d.buzz === i ? ' · отвечает' : ''}</div><div class="score ${p.score < 0 ? 'negative' : ''}">${p.score.toLocaleString('ru-RU')}</div></div>`).join('')}</div>`;
  let body;
  if (d.view === 'board') body = d.board;
  else if (d.waiting && d.waitingModifier) body = '<div class="secret-stage modifier-stage"><div class="secret-icon">🎲</div><h1>Передают судьбу…</h1><p class="muted">Сейчас кто-то получит сюрприз.</p></div>';
  else if (d.waiting) body = '<div class="secret-stage"><div class="secret-icon">↗</div><h1>Передай другому.</h1><p class="muted">Кто будет отвечать?</p></div>';
  else if (d.modifier) {
    body = `<div class="public-question modifier-stage"><div class="eyebrow">Модификатор · ${esc(d.modifierLabel)}</div><div class="secret-icon">${d.modifierApplied ? '✨' : '🎴'}</div>${d.modifierApplied ? '' : '<p class="muted">Ведущий зачитает условия.</p>'}</div>`;
  }
  else if (d.questionOpen || d.question) {
    body = `<div class="public-question"><div class="eyebrow">${d.view === 'final' ? 'Финал' : esc(d.category) + ' / ' + d.value + ' очков'}${d.timerSeconds != null ? `<span id="publicTimer">${d.timerSeconds} c</span>` : ''}</div>`;
    if (d.buzz !== null && d.players?.[d.buzz]) body += `<div class="buzz-callout ${buzzAnnouncementIsNew ? 'is-new' : ''}" role="status" aria-live="assertive"><span class="buzz-mark">01</span><span class="buzz-copy"><small>Первым нажал</small><strong>${esc(d.players[d.buzz].name)}</strong></span><span class="buzz-now">Отвечает</span></div>`;
    if (d.media) {
      if (d.instruction || (d.category !== 'Шлакоблокунь' && d.category !== 'Мем под замазкой')) body += `<p class="image-question">${esc(d.instruction || 'Назовите ответ')}</p>`;
      body += d.mediaType === 'audio'
        ? `<div class="sound-stage public-sound"><div class="sound-glyph">♪</div><div class="sound-bars">${[20,45,70,100,65,35,80,55,25].map((h) => `<i style="height:${h}px"></i>`).join('')}</div><p>Узнаёте? Нажимайте!</p></div>`
        : visualHTML(d);
      if (d.question) body += `<p class="task-text">${esc(d.question)}</p>`;
    } else if (d.question) {
      body += `<div class="case-file"><div class="question">«${esc(d.question)}»</div></div>`;
    }
    if (d.choices) body += `<div class="choice-row public-choices">${d.choices.map((t) => `<span>${esc(t)}</span>`).join('')}</div>`;
    if (d.answer) body += `<div class="answer">${esc(d.answer)}</div>`;
    if (d.finalApplied) body += `<h2>${esc(d.winner)}</h2>`;
    body += '</div>';
  } else {
    body = '<div class="idle-screen"><span class="eyebrow">60 вопросов / 18 рубрик</span><h1>Что за<br>бред?!</h1><p class="muted">Скоро начинаем.</p></div>';
  }
  $('#app').innerHTML = `<div class="public-header"><div class="brand">что за <span>бред?!</span></div><span class="role-tag screen">Табло</span><span class="eyebrow">${d.view === 'board' ? 'Раунд 0' + d.round : d.view === 'final' ? 'Финальная ставка' : 'Игра для своих'}</span><button class="quiet" onclick="document.documentElement.requestFullscreen?.()">⛶</button></div>${body}${ps}`;
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${proto}://${location.host}/ws`);
  socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'join', role: 'screen', code: ROOM_CODE })));
  socket.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'join-error') { $('#app').innerHTML = `<div class="idle-screen"><h1>Комната не найдена</h1><p class="muted">Код: ${esc(ROOM_CODE)}</p></div>`; return; }
    if (msg.type === 'state') render(msg.state);
  });
  socket.addEventListener('close', () => setTimeout(connect, 2000));
}

if (!ROOM_CODE) $('#app').innerHTML = '<div class="idle-screen"><h1>Нет кода комнаты</h1></div>';
else connect();
