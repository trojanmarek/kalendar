// @ts-nocheck – volně typovaná data z databáze
// Push upozornění technikům při nové / změněné / zrušené akci a novém komentáři.
// Volají ho databázové triggery (pg_net) s hlavičkou x-webhook-secret. Nasadit s vypnutým „Verify JWT“.
// Tajné klíče (webhook, VAPID) si funkce bere z tabulky app_secrets – nic se ručně nenastavuje.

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
const WATCHED = ['title', 'start_at', 'end_at', 'all_day', 'location', 'calendar_ids', 'kind', 'status'];

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' };

Deno.serve(async (req: Request) => {
  // GET = veřejný VAPID klíč pro přihlášení telefonu k odběru upozornění
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method === 'GET') return new Response(JSON.stringify({ publicKey: (await vapidKeys()).publicKey }), { headers: { ...CORS, 'Content-Type': 'application/json' } });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!(await checkWebhook(req))) {
    return new Response('Unauthorized', { status: 401 });
  }

  const payloadIn = await req.json();
  if (payloadIn.table === 'event_comments') return handleComment(payloadIn);
  const { type, record, old_record: old } = payloadIn;
  const rec = record || old;
  if (!rec) return json({ skipped: 'no record' });

  // Úpravy, které technika nezajímají (např. popis), neposíláme
  if (type === 'UPDATE' && !WATCHED.some(f => JSON.stringify(record[f]) !== JSON.stringify(old?.[f]))) {
    return json({ skipped: 'no relevant change' });
  }
  // Akce, které už skončily, neposíláme
  if (new Date(rec.end_at) < new Date()) return json({ skipped: 'past event' });


  const nowIds = record?.calendar_ids || [];
  const oldIds = old?.calendar_ids || [];
  const allIds = [...new Set([...nowIds, ...oldIds])];
  if (!allIds.length) return json({ skipped: 'no calendars' });

  const calRes = await rest(`calendars?select=id,owner_id&id=in.(${allIds.join(',')})`);
  const cals = await calRes.json();
  const ownerOf = new Map(cals.filter(c => c.owner_id).map(c => [c.id, c.owner_id]));

  // Kdo dostane jakou zprávu (autora změny vynecháme)
  const actor = type === 'DELETE' ? null : record.updated_by;
  const msgFor = new Map();
  for (const id of allIds) {
    const uid = ownerOf.get(id);
    if (!uid || uid === actor) continue;
    let kind;
    if (type === 'INSERT') kind = 'new';
    else if (type === 'DELETE') kind = 'cancel';
    else if (nowIds.includes(id) && !oldIds.includes(id)) kind = 'new';
    else if (!nowIds.includes(id) && oldIds.includes(id)) kind = 'removed';
    else if (old?.status === 'rezervace' && record.status === 'potvrzeno') kind = 'confirmed';
    else kind = 'change';
    msgFor.set(uid, kind);
  }
  if (!msgFor.size) return json({ skipped: 'no recipients' });

  const subRes = await rest(`push_subscriptions?select=*&user_id=in.(${[...msgFor.keys()].join(',')})`);
  const subs = (await subRes.json()).filter(s => msgFor.has(s.user_id));
  if (!subs.length) return json({ sent: 0 });


  const TITLES = { new: rec.status === 'rezervace' ? 'Rezervace termínu' : 'Nová akce', change: 'Změna akce', cancel: 'Akce zrušena', removed: 'Akce vám byla odebrána', confirmed: 'Akce potvrzena' };
  const prefix = rec.kind === 'kancelar' ? 'Kancelář: ' : rec.kind === 'volno' ? 'Volno: ' : rec.kind === 'lekar' ? 'Lékař: ' : '';
  const body = [prefix + rec.title, when(rec), rec.kind === 'teren' ? rec.location : null].filter(Boolean).join(' · ');

  let sent = 0;
  await Promise.all(subs.map(async s => {
    const payload = JSON.stringify({ title: TITLES[msgFor.get(s.user_id)], body, tag: `event-${rec.id}`, url: type === 'DELETE' ? './' : `./?event=${rec.id}` });
    const status = await sendPush(s, payload).catch(() => 0);
    if (status >= 200 && status < 300) sent++;
    // Zařízení se odhlásilo nebo odběr vypršel → smazat
    else if (status === 404 || status === 410) await rest(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE' });
    else console.error('push error', status);
  }));
  return json({ sent });
});

// ---------- Nový komentář: upozornit všechny zúčastněné ----------
async function handleComment({ type, record: c }) {
  if (type !== 'INSERT' || !c) return json({ skipped: 'not insert' });
  const [ev] = await restJson(`events?select=id,title,start_at,end_at,all_day,calendar_ids,created_by&id=eq.${c.event_id}`);
  if (!ev) return json({ skipped: 'event gone' });
  const [cals, prev, author] = await Promise.all([
    restJson(`calendars?select=owner_id&id=in.(${ev.calendar_ids.join(',')})`),
    restJson(`event_comments?select=user_id&event_id=eq.${c.event_id}`),
    restJson(`profiles?select=full_name,email&id=eq.${c.user_id}`)
  ]);
  // zúčastnění = technici u akce + kdo akci založil + kdo už komentoval; autor komentáře ne
  const users = new Set([...cals.map(x => x.owner_id), ev.created_by, ...prev.map(x => x.user_id)].filter(Boolean));
  users.delete(c.user_id);
  if (!users.size) return json({ skipped: 'no recipients' });
  const subs = (await restJson(`push_subscriptions?select=*&user_id=in.(${[...users].join(',')})`)).filter(s => users.has(s.user_id));
  if (!subs.length) return json({ sent: 0 });
  const who = author[0]?.full_name || author[0]?.email || 'Někdo';
  const text = c.body.length > 140 ? c.body.slice(0, 137) + '…' : c.body;
  const payload = JSON.stringify({ title: `Komentář: ${ev.title}`, body: `${who}: ${text}`, tag: `comments-${ev.id}`, url: `./?event=${ev.id}` });
  let sent = 0;
  await Promise.all(subs.map(async s => {
    const status = await sendPush(s, payload).catch(() => 0);
    if (status >= 200 && status < 300) sent++;
    else if (status === 404 || status === 410) await rest(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE' });
  }));
  return json({ sent });
}

function json(o: unknown) { return new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } }); }

// deno-lint-ignore no-explicit-any
function when(e: any) {
  const s = new Date(e.start_at), en = new Date(e.end_at);
  const day = (d: Date) => new Intl.DateTimeFormat('cs-CZ', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'numeric' }).format(d);
  const time = (d: Date) => new Intl.DateTimeFormat('cs-CZ', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(d);
  if (e.all_day) {
    const last = new Date(en.getTime() - 86400000);
    return day(s) === day(last) ? day(s) : `${day(s)} – ${day(last)}`;
  }
  return `${day(s)} ${time(s)}–${time(en)}`;
}
