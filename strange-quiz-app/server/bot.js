const { Bot, InlineKeyboard, InputFile } = require('grammy');
const { TELEGRAM_BOT_TOKEN, PUBLIC_BASE_URL } = require('./config');
const { getRoom } = require('./rooms');
const { resolveAsset } = require('./pack');

let botInstance = null;

function miniAppUrl(code, seat = null) {
  const u = new URL('/miniapp/', PUBLIC_BASE_URL);
  if (code) u.searchParams.set('code', code);
  if (Number.isInteger(seat) && seat >= 0 && seat < 6) u.searchParams.set('seat', String(seat));
  return u.toString();
}

function hostAppUrl(room) {
  const u = new URL('/host/', PUBLIC_BASE_URL);
  u.searchParams.set('code', room.code);
  u.searchParams.set('token', room.hostToken);
  return u.toString();
}

const WELCOME_ASSET = 'hybrid-01'; // котелевизор — сразу задаёт тон игры

async function greetRoom(ctx, code, role = 'player', token = '', seat = null) {
  const room = getRoom(code);
  if (!room) { await ctx.reply(`Комната ${code} не найдена или доступ уже истёк. Уточни код у ведущего — он виден у него на экране.`); return; }

  if (role === 'host' && token !== room.hostToken) { await ctx.reply('Ссылка ведущего недействительна. Попроси администратора выдать новую.'); return; }
  const isHost = role === 'host';
  const kb = new InlineKeyboard().webApp(isHost ? '🎙 Открыть панель ведущего' : '🔴 Открыть баззер', isHost ? hostAppUrl(room) : miniAppUrl(code, seat));
  const caption = isHost
    ? `Комната ${code} готова.\n\nЭта ссылка привязывает панель ведущего к твоему Telegram ID. При следующем входе состояние игры и места игроков восстановятся.`
    : `Комната ${code} на месте.\n\nЭто твой персональный баззер. Как только ведущий откроет вопрос — жми кнопку первым. Твоё место сохранится за Telegram ID.`;
  const asset = resolveAsset(WELCOME_ASSET);
  if (asset) {
    await ctx.replyWithPhoto(new InputFile(asset.path), { caption, reply_markup: kb });
  } else {
    await ctx.reply(caption, { reply_markup: kb });
  }
}

function start() {
  if (!TELEGRAM_BOT_TOKEN) {
    console.log('[bot] TELEGRAM_BOT_TOKEN не задан — бот не запущен (веб-панель и API работают без него).');
    return null;
  }
  if (!PUBLIC_BASE_URL.startsWith('https://')) {
    console.warn('[bot] PUBLIC_BASE_URL не https — Telegram Mini App в реальном приложении не откроется. Нужен туннель (ngrok) или домен с TLS.');
  }

  const bot = new Bot(TELEGRAM_BOT_TOKEN);

  bot.command('start', async (ctx) => {
    const payload = (ctx.match || '').toString().trim();
    if (!payload) {
      await ctx.reply(
        '🎙 Привет! Я баззер для вечеринки «Что за бред?!».\n\n' +
        'Перейди по персональной ссылке от администратора или ведущего. Игрокам бот откроет баззер, ведущему — панель управления.'
      );
      return;
    }
    const hostMatch = payload.match(/^h([A-Z0-9]{6})_([a-f0-9]{32})$/i);
    const playerMatch = payload.match(/^(?:p)?([A-Z0-9]{6})(?:_([0-5]))?$/i);
    if (hostMatch) return greetRoom(ctx, hostMatch[1].toUpperCase(), 'host', hostMatch[2].toLowerCase());
    if (playerMatch) return greetRoom(ctx, playerMatch[1].toUpperCase(), 'player', '', playerMatch[2] === undefined ? null : Number(playerMatch[2]));
    await ctx.reply('Ссылка приглашения повреждена. Попроси администратора прислать её ещё раз.');
  });

  // Код, присланный просто текстом (без /start).
  bot.on('message:text', async (ctx) => {
    const code = ctx.message.text.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code)) {
      await ctx.reply('Не похоже на код комнаты. Спроси у ведущего шестизначный код и пришли его сюда.');
      return;
    }
    await greetRoom(ctx, code, 'player');
  });

  bot.catch((err) => console.error('[bot] ошибка', err));
  bot.start();
  botInstance = bot;
  console.log('[bot] запущен (long polling)');
  return bot;
}

// Пуш-уведомление конкретному игроку в личку. Молча ничего не делает,
// если бот не запущен или у игрока нет сохранённого chatId (не заходил через Telegram).
async function notify(chatId, text) {
  if (!botInstance || !chatId) return;
  try { await botInstance.api.sendMessage(chatId, text); } catch (err) { console.warn('[bot] не удалось отправить уведомление', err.description || err.message); }
}

module.exports = { start, miniAppUrl, notify };
