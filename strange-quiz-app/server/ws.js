const { WebSocketServer } = require('ws');
const { TELEGRAM_BOT_TOKEN } = require('./config');
const { getRoom, claimSlot, publicPlayers, schedulePersist } = require('./rooms');
const { verifyInitData } = require('./telegramAuth');
const { notify } = require('./bot');

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcastPlayers(room) {
  const msg = { type: 'players', players: publicPlayers(room) };
  send(room.hostWs, msg);
  for (const p of room.players.values()) send(p.ws, msg);
}

const SCREEN_FIELDS = [
  'round', 'players', 'buzz', 'view', 'board', 'waiting', 'waitingModifier',
  'modifier', 'modifierLabel', 'modifierText', 'modifierApplied', 'question', 'answer',
  'media', 'mediaType', 'category', 'value', 'instruction', 'aspect', 'crop', 'masks',
  'revealed', 'choices', 'finalApplied', 'winner', 'timerSeconds',
];

function screenState(state) {
  const result = {};
  for (const key of SCREEN_FIELDS) if (Object.hasOwn(state, key)) result[key] = state[key];
  return result;
}

function playerState(state, index) {
  return {
    view: state.view,
    waiting: !!state.waiting,
    waitingModifier: !!state.waitingModifier,
    questionOpen: !!state.questionOpen,
    canBuzz: !!state.canBuzzSeats?.[index],
    buzz: state.buzz ?? null,
    tried: state.tried?.includes(index) ? [index] : [],
    players: Array.isArray(state.players) ? state.players.map((player, i) => ({ name: player.name, score: i === index ? player.score : null })) : [],
  };
}

function sendState(ws, state, role, index) {
  send(ws, { type: 'state', state: role === 'screen' ? screenState(state) : playerState(state, index) });
}

function attach(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    let joined = null; // { room, role, index }

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      if (msg.type === 'join' && !joined) {
        const room = getRoom(msg.code);
        if (!room) { send(ws, { type: 'join-error', reason: 'not-found' }); return; }

        if (msg.role === 'host') {
          if (msg.hostToken !== room.hostToken) { send(ws, { type: 'join-error', reason: 'bad-token' }); return; }
          const verified = verifyInitData(msg.initData);
          if (TELEGRAM_BOT_TOKEN && !verified) { send(ws, { type: 'join-error', reason: 'telegram-required' }); return; }
          if (verified && room.hostTelegramId && String(verified.id) !== room.hostTelegramId) { send(ws, { type: 'join-error', reason: 'host-id-mismatch' }); return; }
          if (verified && !room.hostTelegramId) { room.hostTelegramId = String(verified.id); schedulePersist(); }
          room.hostWs = ws;
          joined = { room, role: 'host' };
          send(ws, { type: 'joined', role: 'host', code: room.code, players: publicPlayers(room), expiresAt: room.expiresAt, sessionState: room.hostState });
        } else if (msg.role === 'player') {
          const verified = verifyInitData(msg.initData);
          if (TELEGRAM_BOT_TOKEN && !verified) { send(ws, { type: 'join-error', reason: 'telegram-required' }); return; }
          const chatId = verified?.id || null;
          const name = verified?.firstName || msg.name;
          const seat = Number.isInteger(msg.seat) ? msg.seat : null;
          const index = claimSlot(room, name, chatId, seat);
          if (index === null) { send(ws, { type: 'join-error', reason: 'full' }); return; }
          room.players.get(index).ws = ws;
          joined = { room, role: 'player', index };
          send(ws, { type: 'joined', role: 'player', index, name: room.players.get(index).name, expiresAt: room.expiresAt, verified: !!verified });
          if (room.lastPublicState) sendState(ws, room.lastPublicState, 'player', index);
          broadcastPlayers(room);
          if (chatId) notify(chatId, `Ты в игре! Комната ${room.code}, место ${index + 1}. Жди вопрос — кнопка загорится сама, когда можно жать.`);
        } else if (msg.role === 'screen') {
          room.screenSockets.add(ws);
          joined = { room, role: 'screen' };
          send(ws, { type: 'joined', role: 'screen' });
          if (room.lastPublicState) sendState(ws, room.lastPublicState, 'screen');
        } else {
          send(ws, { type: 'join-error', reason: 'bad-role' });
        }
        return;
      }

      if (!joined) return;
      const { room, role, index } = joined;

      if (role === 'player' && msg.type === 'buzz') {
        send(room.hostWs, { type: 'remote-buzz', index });
      }
      if (role === 'player' && msg.type === 'rename' && typeof msg.name === 'string') {
        const p = room.players.get(index);
          if (p) { p.name = msg.name.slice(0, 36) || p.name; schedulePersist(); broadcastPlayers(room); }
      }
      if (role === 'host' && msg.type === 'state') {
        room.lastPublicState = msg.state;
        if (msg.sessionState && typeof msg.sessionState === 'object') room.hostState = msg.sessionState;
        schedulePersist();
        for (const s of room.screenSockets) sendState(s, msg.state, 'screen');
        for (const [playerIndex, p] of room.players) sendState(p.ws, msg.state, 'player', playerIndex);
      }
      if (role === 'host' && msg.type === 'result') {
        const p = room.players.get(msg.index);
        if (p?.chatId) {
          const text = msg.correct ? `✅ Верно! +${msg.value} очков.` : `❌ Мимо. −${msg.value} очков.`;
          notify(p.chatId, text);
        }
      }
    });

    ws.on('close', () => {
      if (!joined) return;
      const { room, role, index } = joined;
      if (role === 'host' && room.hostWs === ws) room.hostWs = null;
      if (role === 'player') { const p = room.players.get(index); if (p && p.ws === ws) p.ws = null; broadcastPlayers(room); }
      if (role === 'screen') room.screenSockets.delete(ws);
    });
  });

  const interval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  wss.on('close', () => clearInterval(interval));

  return wss;
}

module.exports = { attach };
