// Service worker – uloží kostru aplikace, aby šla rychle otevřít i se slabým signálem.
// Data z databáze se vždy načítají živě (necachují se).
// PŘI KAŽDÉM VYDÁNÍ NOVÉ VERZE ZVEDNOUT ČÍSLO – podle něj aplikace nabídne „Obnovit“.
const VERSION = '1.0.7';
const CACHE = 'kalendar-' + VERSION;
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'update.js', 'config.js', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'img/logo.svg', 'img/logo-negativ.svg', 'img/sup.svg'];

self.addEventListener('install', e => {
  // cache:'reload' = stáhnout opravdu čerstvé soubory, ne kopii z mezipaměti prohlížeče.
  // Nová verze čeká, dokud ji uživatel nepotvrdí v liště „Obnovit“ (první instalace se aktivuje hned).
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('message', e => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
  if (e.data === 'GET_VERSION') e.source?.postMessage({ version: VERSION });
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Síť má přednost (vždy nejnovější verze), cache je záloha offline
  // Soubory aplikace vždy ověřit na serveru (no-cache), aby se po vydání nenačítala stará verze
  const req = e.request.mode === 'navigate' ? e.request : new Request(e.request, { cache: 'no-cache' });
  e.respondWith(
    fetch(req)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});

// ---------- Push upozornění ----------
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Kalendář techniků', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Kalendář techniků', {
    body: d.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: d.tag,
    renotify: !!d.tag,
    data: { url: d.url || './' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope);
  const eventId = url.searchParams.get('event');
  e.waitUntil((async () => {
    const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(self.registration.scope)) {
        await w.focus();
        if (eventId) w.postMessage({ type: 'open-event', id: eventId }); // otevřená aplikace → zobrazit akci
        return;
      }
    }
    await clients.openWindow(url.href); // aplikace zavřená → otevřít rovnou s akcí
  })());
});
