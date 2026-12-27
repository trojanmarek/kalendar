// Registrace service workeru a lišta „Je k dispozici nová verze“.
// Samostatný soubor: funguje, i kdyby se zbytek aplikace nenačetl (např. výpadek CDN).
function showUpdateBar(reg) {
  if (document.getElementById('update-bar')) return;
  const bar = document.createElement('div');
  bar.id = 'update-bar';
  bar.className = 'update-bar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span>Je k dispozici nová verze aplikace.</span><button type="button" class="upd-go">Obnovit</button><button type="button" class="update-later" aria-label="Později">✕</button>';
  bar.querySelector(".upd-go").onclick = () => {
    bar.querySelector(".upd-go").disabled = true;
    bar.querySelector(".upd-go").textContent = 'Načítám…';
    if (reg.waiting) reg.waiting.postMessage('SKIP_WAITING'); else location.reload();
  };
  bar.querySelector('.update-later').onclick = () => bar.remove();
  document.body.appendChild(bar);
}

function watchForUpdates(reg) {
  const track = sw => sw && sw.addEventListener('statechange', () => {
    if (sw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(reg);
  });
  if (reg.waiting && navigator.serviceWorker.controller) showUpdateBar(reg);
  track(reg.installing);
  reg.addEventListener('updatefound', () => track(reg.installing));
  // Kontrola nové verze: při návratu do aplikace a každých 30 minut
  const check = () => reg.update().catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  setInterval(check, 30 * 60 * 1000);
}

if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(watchForUpdates).catch(() => {}));
}
// Nabídka instalace: Chrome pošle událost, když jde aplikaci nainstalovat.
// Vlastní lištu ukáže app.js (až po přihlášení), tady se událost jen zachytí co nejdřív.
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  window.__installPrompt = e;
  document.dispatchEvent(new Event('install-available'));
});
window.addEventListener('appinstalled', () => {
  window.__installPrompt = null;
  document.dispatchEvent(new Event('install-done'));
});
