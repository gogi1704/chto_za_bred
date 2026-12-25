// Настройки бизнеса, которые меняются в рантайме из админки (не из .env).
// Пока только праздничный дизайн; хранится в памяти процесса.

const state = {
  festiveMode: true, // по умолчанию включено в декабре-январе — ненавязчивый новогодний акцент
};

function getSettings() {
  return { ...state };
}

function setSettings(patch) {
  if (typeof patch.festiveMode === 'boolean') state.festiveMode = patch.festiveMode;
  return getSettings();
}

module.exports = { getSettings, setSettings };
