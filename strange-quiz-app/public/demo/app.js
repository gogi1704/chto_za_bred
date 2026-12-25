const button = document.querySelector('#startDemo');
const status = document.querySelector('#demoStatus');

button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = 'Готовим комнату…';
  try {
    const response = await fetch('/api/demo', { method: 'POST' });
    const room = await response.json();
    if (!response.ok || !room.hostUrl) throw new Error(room.error || 'Не удалось создать демо-комнату.');
    location.assign(room.hostUrl);
  } catch (error) {
    button.disabled = false;
    status.textContent = error.message || 'Не удалось создать демо-комнату.';
  }
});
