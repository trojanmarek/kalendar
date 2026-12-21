// Kontrola rezervací: v pracovní den odpoledne upozorní adminy a dispečery na nepotvrzené rezervace
// na další pracovní den. Spouští ji pg_cron v databázi (viz supabase/setup.sql). Vypnutý „Verify JWT“.

// ---------- Web Push (VAPID) – šifrování přes knihovnu web-push, odeslání přes fetch ----------
import webpush from 'npm:web-push@3.6.7';

async function sendPush(sub: { endpoint: string; p256dh: string; auth: string }, payload: string): Promise<number> {
  const k = await vapidKeys();
  const d = webpush.generateRequestDetails({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
    TTL: 3600, vapidDetails: { subject: Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@suptel.cz', publicKey: k.publicKey, privateKey: k.privateKey } });
  const r = await fetch(d.endpoint, { method: d.method, headers: d.headers as Record<string, string>, body: d.body });
  return r.status;
}

// ---------- Přístup k databázi přes REST (servisní klíč – jen na serveru) ----------
const BASE = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers: Record<string, string> = { apikey: KEY, ...(KEY.startsWith('eyJ') ? { Authorization: `Bearer ${KEY}` } : {}) };
const rest = (path: string, init: RequestInit = {}) => fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
const restJson = async (path: string) => { const r = await rest(path); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json(); };

// ---------- Tajné hodnoty uložené v databázi (tabulka app_secrets, přístup jen se servisním klíčem) ----------
let secretsCache: Record<string, string> | null = null;
async function secrets(): Promise<Record<string, string>> {
  if (secretsCache) return secretsCache;
  const rows = await restJson('app_secrets?select=name,value');
  secretsCache = Object.fromEntries(rows.map((r: { name: string; value: string }) => [r.name, r.value]));
  return secretsCache!;
}
async function checkWebhook(req: Request): Promise<boolean> {
  const s = (await secrets()).webhook_secret;
  return !!s && req.headers.get('x-webhook-secret') === s;
}
// VAPID klíče pro push: vygenerují se samy při prvním použití a uloží do databáze
async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const s = await secrets();
  if (s.vapid_public && s.vapid_private) return { publicKey: s.vapid_public, privateKey: s.vapid_private };
  const k = webpush.generateVAPIDKeys();
  await rest('app_secrets', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates' },
    body: JSON.stringify([{ name: 'vapid_public', value: k.publicKey }, { name: 'vapid_private', value: k.privateKey }]) });
  secretsCache = null;
  const s2 = await secrets();
  return { publicKey: s2.vapid_public, privateKey: s2.vapid_private };
}

const TZ = 'Europe/Prague';

Deno.serve(async (req: Request) => {
  if (!(await checkWebhook(req))) return new Response('Unauthorized', { status: 401 });
  const today = pragueToday();
  if (!isWorkingDay(today)) return new Response('Dnes není pracovní den');

  const nwd = nextWorkingDay(today);
  const limit = pragueMidnightUTC(addDays(nwd, 1)); // konec dalšího pracovního dne

  const evRes = await rest(`events?select=id,title,start_at&status=eq.rezervace&start_at=lt.${encodeURIComponent(limit.toISOString())}&end_at=gt.${encodeURIComponent(new Date().toISOString())}`);
  const events = await evRes.json();
  if (!events.length) return new Response('Žádné rezervace k řešení');

  const prof = await restJson(`profiles?select=id&role=in.(admin,dispecer)`);
  if (!prof.length) return new Response('Žádný admin');
  const subs = await restJson(`push_subscriptions?select=*&user_id=in.(${prof.map((p: { id: string }) => p.id).join(',')})`);

  const dayTxt = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' }).format(nwd);
  const n = events.length;
  const payload = JSON.stringify({
    title: `Nepotvrzené rezervace: ${n}`,
    body: `${n} ${n === 1 ? 'akce' : n < 5 ? 'akce' : 'akcí'} do ${dayTxt} ${n >= 2 && n <= 4 ? 'jsou' : 'je'} stále v rezervaci. Potvrďte je nebo přesuňte.`,
    tag: 'rezervace-kontrola',
    url: './'
  });
  let sent = 0;
  await Promise.all(subs.map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
    const status = await sendPush(s, payload).catch(() => 0);
    if (status >= 200 && status < 300) sent++;
    else if (status === 404 || status === 410) await rest(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE' });
  }));
  return new Response(`Rezervací: ${n}, odesláno: ${sent}`);
});

// ---------- data v pražském čase ----------
function pragueToday() {
  const [y, m, d] = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}
function addDays(d: Date, n: number) { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; }
function ymd(d: Date) { return d.toISOString().slice(0, 10); }
function pragueMidnightUTC(d: Date) {
  // půlnoc v Praze pro daný den → UTC (zohlední letní/zimní čas)
  const guess = new Date(`${ymd(d)}T00:00:00Z`);
  const local = new Date(guess.toLocaleString('en-US', { timeZone: TZ }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime()));
}
function czHolidays(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = new Date(Date.UTC(y, month - 1, day, 12));
  const fixed = ['01-01', '05-01', '05-08', '07-05', '07-06', '09-28', '10-28', '11-17', '12-24', '12-25', '12-26'].map(x => `${y}-${x}`);
  return new Set([...fixed, ymd(addDays(easter, -2)), ymd(addDays(easter, 1))]);
}
function isWorkingDay(d: Date) { const wd = d.getUTCDay(); return wd !== 0 && wd !== 6 && !czHolidays(d.getUTCFullYear()).has(ymd(d)); }
function nextWorkingDay(d: Date) { let x = addDays(d, 1); while (!isWorkingDay(x)) x = addDays(x, 1); return x; }
