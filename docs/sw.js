// Service worker – uloží aplikaci i knihovny, aby šla otevřít rychle i úplně bez signálu.
// Data z databáze ukládá samotná aplikace (IndexedDB, offline.js) – tady se neukládají.
// PŘI KAŽDÉM VYDÁNÍ NOVÉ VERZE ZVEDNOUT ČÍSLO – podle něj aplikace nabídne „Obnovit“.
const VERSION = '1.0.10';
const CACHE = 'kalendar-' + VERSION;
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'update.js', 'config.js', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'img/logo.svg', 'img/logo-negativ.svg', 'img/sup.svg', 'offline.js'];
// Knihovny a písmo z CDN – adresy mají pevnou verzi, takže se stačí stáhnout jednou
const EXT = 'kalendar-ext-1';
const EXT_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const EXT_URLS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js',
  'https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.js',
  'https://cdn.jsdelivr.net/npm/@fullcalendar/core@6.1.15/locales/cs.global.min.js',
  'https://fonts.googleapis.com/css2?family=Carlito:ital,wght@0,400;0,700;1,400&display=swap'
];
// Při slabém signálu nečekat déle než pár sekund – raději otevřít uloženou verzi
const NET_WAIT = 3000;

self.addEventListener('install', e => {
  // cache:'reload' = stáhnout opravdu čerstvé soubory, ne kopii z mezipaměti prohlížeče.
  // Nová verze čeká, dokud ji uživatel nepotvrdí v liště „Obnovit“ (první instalace se aktivuje hned).
  e.waitUntil(Promise.all([
    caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))),
    // knihovny: chyba CDN nesmí zablokovat instalaci, doplní se při dalším načtení
    caches.open(EXT).then(c => Promise.all(EXT_URLS.map(u =>
      c.match(u).then(hit => hit || fetch(u, { mode: 'cors' }).then(r => r.ok ? c.put(u, r) : null)).catch(() => null))))
  ]));
});

self.addEventListener('message', e => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
  if (e.data === 'GET_VERSION') e.source?.postMessage({ version: VERSION });
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== EXT).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Knihovny a písmo: nejdřív z telefonu, jinak stáhnout a uložit
  if (EXT_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(EXT).then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  // Síť má přednost (vždy nejnovější verze), uložená kopie je záloha offline.
  // Soubory aplikace vždy ověřit na serveru (no-cache), aby se po vydání nenačítala stará verze.
  const req = e.request.mode === 'navigate' ? e.request : new Request(e.request, { cache: 'no-cache' });
  const fallback = () => caches.match(e.request, { ignoreSearch: e.request.mode === 'navigate' })
    .then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined));
  const net = fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  });
  e.respondWith(new Promise(resolve => {
    let done = false;
    const finish = r => { if (!done && r) { done = true; resolve(r); } };
    // slabý signál: po NET_WAIT použít uloženou kopii (síť ji mezitím na pozadí obnoví)
    const timer = setTimeout(() => fallback().then(finish), NET_WAIT);
    net.then(res => { clearTimeout(timer); finish(res); })
      .catch(() => { clearTimeout(timer); fallback().then(r => { finish(r); if (!done) { done = true; resolve(Response.error()); } }); });
  }));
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
