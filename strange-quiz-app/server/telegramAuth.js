const crypto = require('crypto');
const { TELEGRAM_BOT_TOKEN } = require('./config');

// Проверка Telegram.WebApp.initData по алгоритму из документации Telegram.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// Возвращает { id, firstName, lastName, username } при успехе, иначе null.
function verifyInitData(initData) {
  if (!initData || !TELEGRAM_BOT_TOKEN) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');

    const pairs = [];
    for (const [key, value] of params) pairs.push(`${key}=${value}`);
    pairs.sort();
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(TELEGRAM_BOT_TOKEN).digest();
    const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (computedHash !== hash) return null;

    const authDate = Number(params.get('auth_date') || 0);
    if (authDate && Date.now() / 1000 - authDate > 86400) return null; // старше суток — отклоняем

    const userRaw = params.get('user');
    if (!userRaw) return null;
    const user = JSON.parse(userRaw);
    return { id: user.id, firstName: user.first_name || '', lastName: user.last_name || '', username: user.username || '' };
  } catch {
    return null;
  }
}

module.exports = { verifyInitData };
