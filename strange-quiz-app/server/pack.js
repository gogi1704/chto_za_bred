const fs = require('fs');
const path = require('path');
const { QUIZ_DATA_DIR } = require('./config');

// Пакет вопросов и карта "assetLabel -> файл на диске".
// Источник данных остаётся один — questions.json из исходной папки strange-quiz,
// это НЕ копия: при пересборке игры (build_v3.py) здесь подхватится новая версия.

let pack = null;
let assetMap = null; // Map<label, {file, dir, mime}>

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
};

function scanAssetDir(dir, map) {
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir)) {
    const ext = path.extname(file).toLowerCase();
    const mime = MIME[ext];
    if (!mime) continue;
    const label = path.basename(file, ext);
    map.set(label, { dir, file, mime });
  }
}

// Несколько обычных вопросов превращаем в карточки-модификаторы (вместо вопроса — сюрприз
// со счётом). Это надстройка в SaaS-версии, сам questions.json (общий с офлайн-игрой) не трогаем.
// Вопросы q18, q27 и q45 оставлены в пользовательских рубриках;
// модификаторы не подменяют выбранные пользователем задания.
const MODIFIER_CARDS = { q8: 'donate', q33: 'fivehundred', q50: 'carousel' };

function load() {
  const file = path.join(QUIZ_DATA_DIR, 'questions.json');
  pack = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const c of pack.cards) { if (MODIFIER_CARDS[c.id]) c.modifier = MODIFIER_CARDS[c.id]; }

  assetMap = new Map();
  scanAssetDir(path.join(QUIZ_DATA_DIR, 'assets-v3'), assetMap);
  scanAssetDir(path.join(QUIZ_DATA_DIR, 'assets'), assetMap);

  let missing = 0;
  for (const card of pack.cards) {
    for (const asset of [card.asset, card.revealAsset].filter(Boolean)) {
      if (!assetMap.has(asset)) {
        missing++;
        console.warn(`[pack] нет файла для asset "${asset}" (вопрос ${card.id})`);
      }
    }
  }
  console.log(`[pack] загружено ${pack.cards.length} вопросов, ${assetMap.size} медиафайлов найдено` + (missing ? `, ${missing} не найдено` : ''));
}

function getPack() {
  if (!pack) load();
  return pack;
}

function mediaUrl(assetLabel) {
  if (!assetLabel) return null;
  return `/media/${assetLabel}`;
}

// Полная версия карточки для ведущего: с ответом, заметкой и ссылкой на медиа.
function cardForHost(card) {
  return { ...card, mediaUrl: mediaUrl(card.asset), revealMediaUrl: mediaUrl(card.revealAsset) };
}

function resolveAsset(label) {
  if (!assetMap) load();
  const entry = assetMap.get(label);
  if (!entry) return null;
  return { path: path.join(entry.dir, entry.file), mime: entry.mime };
}

module.exports = { getPack, cardForHost, mediaUrl, resolveAsset, reload: load };
