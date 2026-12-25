const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Код комнаты: без похожих друг на друга символов (0/O, 1/I/L и т.п.)
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 6;
const STORE_PATH = path.join(__dirname, '..', 'data', 'rooms.json');

const rooms = new Map(); // code -> room
let persistTimer = null;

function safeState(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function persistRooms() {
  clearTimeout(persistTimer);
  persistTimer = null;
  const saved = Array.from(rooms.values()).map((room) => ({
    code: room.code,
    hostToken: room.hostToken,
    hostTelegramId: room.hostTelegramId || null,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    source: room.source,
    demo: !!room.demo,
    players: Array.from(room.players.entries()).map(([index, p]) => ({ index, name: p.name, chatId: p.chatId || null })),
    lastPublicState: room.lastPublicState,
    hostState: room.hostState,
  }));
  try {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    const tempPath = `${STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(saved), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tempPath, STORE_PATH);
  } catch (err) {
    console.error('[rooms] не удалось сохранить комнаты:', err.message);
  }
}

function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistRooms, 250);
  persistTimer.unref?.();
}

function restoreRooms() {
  if (!fs.existsSync(STORE_PATH)) return;
  try {
    const saved = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    if (!Array.isArray(saved)) return;
    for (const item of saved) {
      if (!item || typeof item.code !== 'string' || typeof item.hostToken !== 'string' || Number(item.expiresAt) <= Date.now()) continue;
      const players = new Map();
      for (const p of Array.isArray(item.players) ? item.players : []) {
        const index = Number(p.index);
        if (Number.isInteger(index) && index >= 0 && index < MAX_PLAYERS) {
          players.set(index, { name: String(p.name || `Игрок ${index + 1}`).slice(0, 36), ws: null, chatId: p.chatId == null ? null : String(p.chatId) });
        }
      }
      rooms.set(item.code.toUpperCase(), {
        code: item.code.toUpperCase(),
        hostToken: item.hostToken,
        hostTelegramId: item.hostTelegramId == null ? null : String(item.hostTelegramId),
        createdAt: Number(item.createdAt) || Date.now(),
        expiresAt: Number(item.expiresAt),
        source: item.source || 'admin',
        demo: !!item.demo,
        players,
        hostWs: null,
        screenSockets: new Set(),
        lastPublicState: safeState(item.lastPublicState),
        hostState: safeState(item.hostState),
        closed: false,
      });
    }
    console.log(`[rooms] восстановлено комнат: ${rooms.size}`);
  } catch (err) {
    console.error('[rooms] не удалось прочитать сохранённые комнаты:', err.message);
  }
}

restoreRooms();

function generateCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function createRoom(ttlHours, source = 'purchase') {
  const code = generateCode();
  const room = {
    code,
    hostToken: crypto.randomBytes(16).toString('hex'),
    hostTelegramId: null,
    createdAt: Date.now(),
    expiresAt: Date.now() + ttlHours * 3600 * 1000,
    source,
    demo: source === 'demo',
    players: new Map(), // index -> { name, ws, chatId }
    hostWs: null,
    screenSockets: new Set(),
    lastPublicState: null,
    hostState: null,
    closed: false,
  };
  rooms.set(code, room);
  persistRooms();
  return room;
}

function getRoom(code) {
  const room = rooms.get((code || '').toUpperCase());
  if (!room) return null;
  if (Date.now() > room.expiresAt) {
    closeRoom(room.code);
    return null;
  }
  return room;
}

function closeRoom(code) {
  const room = rooms.get((code || '').toUpperCase());
  if (!room) return;
  try { room.hostWs?.close(4000, 'room-closed'); } catch {}
  for (const p of room.players.values()) { try { p.ws?.close(4000, 'room-closed'); } catch {} }
  for (const s of room.screenSockets) { try { s.close(4000, 'room-closed'); } catch {} }
  rooms.delete(room.code);
  persistRooms();
}

function claimSlot(room, name, chatId = null, seat = null) {
  const telegramId = chatId == null ? null : String(chatId);
  if (telegramId) {
    for (const [index, player] of room.players) {
      if (player.chatId === telegramId) {
        player.name = (name || player.name || `Игрок ${index + 1}`).slice(0, 36);
        schedulePersist();
        return index;
      }
    }
  }
  const take = (i) => {
    room.players.set(i, { name: (name || `Игрок ${i + 1}`).slice(0, 36), ws: null, chatId: telegramId });
    schedulePersist();
    return i;
  };
  if (Number.isInteger(seat) && seat >= 0 && seat < MAX_PLAYERS && !room.players.has(seat)) return take(seat);
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (!room.players.has(i)) return take(i);
  }
  return null;
}

function publicPlayers(room) {
  return Array.from({ length: MAX_PLAYERS }, (_, i) => room.players.get(i)?.name || null);
}

function listRoomsForAdmin() {
  return Array.from(rooms.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((room) => ({
      code: room.code,
      hostToken: room.hostToken,
      source: room.source,
      createdAt: room.createdAt,
      expiresAt: room.expiresAt,
      hostConnected: !!room.hostWs,
      players: Array.from(room.players.values()).map((p) => ({ name: p.name, connected: !!p.ws, hasTelegram: !!p.chatId })),
    }));
}

function purgeExpired() {
  const now = Date.now();
  for (const room of rooms.values()) if (now > room.expiresAt) closeRoom(room.code);
}

setInterval(purgeExpired, 60 * 1000).unref();

module.exports = { createRoom, getRoom, closeRoom, claimSlot, publicPlayers, listRoomsForAdmin, schedulePersist, MAX_PLAYERS, rooms };
