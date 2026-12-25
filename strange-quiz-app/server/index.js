const path = require('path');
const http = require('http');
const express = require('express');

const { PORT, PUBLIC_BASE_URL, SESSION_TTL_HOURS, DEMO_TTL_HOURS, TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, ADMIN_PASSWORD } = require('./config');
const { createRoom, getRoom, closeRoom, publicPlayers, listRoomsForAdmin } = require('./rooms');
const { getPack, cardForHost, mediaUrl, resolveAsset } = require('./pack');
const { createSession, destroySession, isAuthed, requireAdmin } = require('./adminAuth');
const { getSettings, setSettings } = require('./settings');
const ws = require('./ws');
const bot = require('./bot');

function roomLinks(room) {
  const botUsername = TELEGRAM_BOT_USERNAME.replace(/^@/, '');
  const botBase = botUsername ? `https://t.me/${botUsername}` : null;
  const playerBotDeepLink = botBase ? `${botBase}?start=p${room.code}` : null;
  const playerSeatBotLinks = botBase ? Array.from({ length: 6 }, (_, index) => `${botBase}?start=p${room.code}_${index}`) : null;
  const hostBotDeepLink = botBase ? `${botBase}?start=h${room.code}_${room.hostToken}` : null;
  return {
    code: room.code,
    hostToken: room.hostToken,
    expiresAt: room.expiresAt,
    hostUrl: `${PUBLIC_BASE_URL}/host/?code=${room.code}&token=${room.hostToken}`,
    screenUrl: `${PUBLIC_BASE_URL}/screen/?code=${room.code}`,
    miniAppUrl: `${PUBLIC_BASE_URL}/miniapp/?code=${room.code}`,
    demo: !!room.demo,
    botDeepLink: playerBotDeepLink,
    playerBotDeepLink,
    playerSeatBotLinks,
    hostBotDeepLink,
  };
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// --- медиа (картинки/звуки) из исходной папки strange-quiz ---
app.get('/media/:label', (req, res) => {
  const asset = resolveAsset(req.params.label);
  if (!asset) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.type(asset.mime);
  res.sendFile(asset.path);
});

// --- публичные настройки оформления (праздничный режим и т.п.) ---
app.get('/api/settings', (req, res) => res.json(getSettings()));
app.post('/api/admin/settings', requireAdmin, (req, res) => res.json(setSettings(req.body || {})));

// --- мок-оплата: сразу выдаём доступ на SESSION_TTL_HOURS ---
app.post('/api/purchase', (req, res) => {
  const room = createRoom(SESSION_TTL_HOURS, 'purchase');
  res.json(roomLinks(room));
});

// Открытая демо-комната: полный игровой процесс, но сервер не отдаёт ответы ведущему.
app.post('/api/demo', (req, res) => {
  const room = createRoom(DEMO_TTL_HOURS, 'demo');
  res.json(roomLinks(room));
});

// --- админка: вход по паролю, сессия в httpOnly-cookie ---
app.post('/api/admin/login', (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(400).json({ error: 'not-configured' });
  if (req.body?.password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'wrong-password' });
  createSession(res);
  res.json({ ok: true });
});
app.post('/api/admin/logout', (req, res) => { destroySession(req, res); res.json({ ok: true }); });
app.get('/api/admin/me', (req, res) => res.json({ authed: isAuthed(req) }));
app.get('/api/admin/config', requireAdmin, (req, res) => res.json({
  telegramReady: !!(TELEGRAM_BOT_TOKEN && TELEGRAM_BOT_USERNAME && PUBLIC_BASE_URL.startsWith('https://')),
  hasBotCredentials: !!(TELEGRAM_BOT_TOKEN && TELEGRAM_BOT_USERNAME),
  securePublicUrl: PUBLIC_BASE_URL.startsWith('https://'),
}));

app.get('/api/admin/rooms', requireAdmin, (req, res) => {
  const rooms = listRoomsForAdmin().map((room) => ({ ...room, ...roomLinks(room) }));
  res.json({ rooms });
});

app.post('/api/admin/rooms', requireAdmin, (req, res) => {
  const source = ['purchase', 'demo'].includes(req.body?.source) ? req.body.source : 'admin';
  const hours = source === 'demo' ? DEMO_TTL_HOURS : Number(req.body?.hours) > 0 ? Number(req.body.hours) : SESSION_TTL_HOURS;
  const room = createRoom(hours, source);
  res.json(roomLinks(room));
});

app.post('/api/admin/rooms/:code/close', requireAdmin, (req, res) => {
  closeRoom(req.params.code.toUpperCase());
  res.json({ ok: true });
});

// --- статус комнаты (без секретов) ---
app.get('/api/rooms/:code', (req, res) => {
  const room = getRoom(req.params.code);
  if (!room) return res.status(404).json({ error: 'not-found' });
  res.json({ code: room.code, expiresAt: room.expiresAt, players: publicPlayers(room) });
});

// --- пакет вопросов — только для ведущего по hostToken; в демо ответы удаляются на сервере ---
app.get('/api/rooms/:code/pack', (req, res) => {
  const room = getRoom(req.params.code);
  if (!room) return res.status(404).json({ error: 'not-found' });
  if (req.query.token !== room.hostToken) return res.status(403).json({ error: 'forbidden' });
  const pack = getPack();
  const cards = pack.cards.map((card) => {
    const full = cardForHost(card);
    if (room.demo) {
      delete full.answer; delete full.note; delete full.source; delete full.credit; delete full.assetLabel;
    }
    return full;
  });
  const final = { ...pack.final, mediaUrl: mediaUrl(pack.final.asset) };
  if (room.demo) { delete final.answer; delete final.note; delete final.source; delete final.credit; }
  const links = roomLinks(room);
  res.json({ ...pack, cards, final, demo: !!room.demo, playerBotDeepLink: links.playerBotDeepLink, playerSeatBotLinks: links.playerSeatBotLinks, hostBotDeepLink: links.hostBotDeepLink });
});

const server = http.createServer(app);
ws.attach(server);

server.listen(PORT, () => {
  console.log(`[server] слушает на http://localhost:${PORT}`);
  console.log(`[server] публичный адрес: ${PUBLIC_BASE_URL}`);
  console.log(`[server] панель ведущего: /host/ · экран: /screen/ · баззер: /miniapp/ · покупка доступа: /buy/`);
});

bot.start();
