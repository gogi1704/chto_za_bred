// Ненавязчивый новогодний режим: лёгкий снег + тёплый акцент, если включено в админке.
// Ничего не делает, если выключено — обычный стиль без следов этого файла.
(async () => {
  let on = false;
  try {
    const res = await fetch('/api/settings');
    on = (await res.json()).festiveMode === true;
  } catch { /* настройки недоступны — оставляем обычный дизайн */ }
  if (!on) return;

  document.documentElement.classList.add('festive');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const snow = document.createElement('div');
  snow.className = 'festive-snow';
  snow.setAttribute('aria-hidden', 'true');
  const isSmallScreen = window.matchMedia('(max-width: 700px)').matches;
  const FLAKES = isSmallScreen ? 12 : 20;
  for (let i = 0; i < FLAKES; i++) {
    const flake = document.createElement('span');
    const isDust = Math.random() < .38;
    flake.className = `flake ${isDust ? 'dust' : 'crystal'}`;
    flake.textContent = isDust ? '·' : (Math.random() < .82 ? '❄' : '✦');
    flake.style.left = `${3 + Math.random() * 94}vw`;
    flake.style.setProperty('--drift', `${(Math.random() * 90 - 45).toFixed(0)}px`);
    flake.style.setProperty('--spin', `${(Math.random() * 300 - 150).toFixed(0)}deg`);
    flake.style.setProperty('--flake-alpha', `${(isDust ? .2 : .44) + Math.random() * (isDust ? .16 : .26)}`);
    flake.style.fontSize = isDust ? `${5 + Math.random() * 5}px` : `${12 + Math.random() * (isSmallScreen ? 8 : 13)}px`;
    flake.style.animationDuration = `${20 + Math.random() * 18}s`;
    flake.style.animationDelay = `${-Math.random() * 36}s`;
    snow.appendChild(flake);
  }
  document.body.appendChild(snow);
})();
