const fs = require('fs');
const path = require('path');

// Маленький загрузчик .env без внешней зависимости.
function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile();

const QUIZ_DATA_DIR = path.resolve(__dirname, '..', '..', 'strange-quiz');

module.exports = {
  PORT: Number(process.env.PORT) || 8787,
  PUBLIC_BASE_URL: (process.env.PUBLIC_BASE_URL || 'http://localhost:8787').replace(/\/+$/, ''),
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
  TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME || '',
  SESSION_TTL_HOURS: Number(process.env.SESSION_TTL_HOURS) || 12,
  DEMO_TTL_HOURS: Number(process.env.DEMO_TTL_HOURS) || 2,
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
  QUIZ_DATA_DIR,
};
