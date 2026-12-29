// @ts-nocheck – volně typovaná data
// Přechodná jednosměrná synchronizace Teamup → kalendář techniků.
// Čte iCalendar feed celého Teamupu (adresa v app_secrets.teamup_ics_url), technici podle CATEGORIES.
// Teamup je hlavní zdroj: akce s teamup_id se přepisují podle Teamupu, akce založené v aplikaci (bez teamup_id) se nemění.
// Spouští ji pg_cron každých 10 minut (hlavička x-webhook-secret). Nasadit s vypnutým „Verify JWT“.
// ?dry=1 → jen spočítá, co by se změnilo.

const BASE = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers: Record<string, string> = { apikey: KEY, ...(KEY.startsWith('eyJ') ? { Authorization: `Bearer ${KEY}` } : {}) };
const rest = (path: string, init: RequestInit = {}) => fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
const restJson = async (path: string, init: RequestInit = {}) => { const r = await rest(path, init); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.status === 204 ? null : r.json(); };

const TZ = 'Europe/Prague';
const KATA = /(?<!\p{L})k[áa][tť](?:a|u|i|ě|o|ou)(?!\p{L})/iu;

Deno.serve(async (req: Request) => {
  const secrets = Object.fromEntries((await restJson('app_secrets?select=name,value')).map(r => [r.name, r.value]));
  if (!secrets.webhook_secret || req.headers.get('x-webhook-secret') !== secrets.webhook_secret) return new Response('Unauthorized', { status: 401 });
  if (!secrets.teamup_ics_url) return json({ skipped: 'teamup_ics_url není nastavené' });
  const dry = new URL(req.url).searchParams.get('dry') === '1';

  const res = await fetch(secrets.teamup_ics_url);
  if (!res.ok) return json({ error: `Teamup feed: ${res.status}` }, 502);
  const items = parseIcs(await res.text());
  if (items.length < 10) return json({ error: `Podezřele málo akcí ve feedu (${items.length}), nic neměním` }, 502);

  const cals = await restJson('calendars?select=id,name,sort');
  const calId = new Map(cals.map(c => [c.name.toLowerCase(), c.id]));
  const stats = { feed: items.length, inserted: 0, updated: 0, linked: 0, deleted: 0, unchanged: 0, recurringSkipped: 0, unknownCalendar: 0 };

  const feedMin = items.reduce((m, i) => (i.start < m ? i.start : m), items[0].start);
  const existing = await fetchAll(`events?select=id,teamup_id,teamup_hash,title,start_at,calendar_ids&or=(teamup_id.not.is.null,start_at.gte.${encodeURIComponent(feedMin.toISOString())})&order=id`);
  const byTeamup = new Map(existing.filter(e => e.teamup_id).map(e => [e.teamup_id, e]));
  // nepropojené akce (z prvního importu) – párujeme podle názvu, začátku a techniků
  const keyOf = (title, start, ids) => `${title.trim()}|${new Date(start).toISOString()}|${[...ids].sort((a, b) => a - b).join(',')}`;
  const unlinked = new Map();
  for (const e of existing.filter(e => !e.teamup_id)) {
    const k = keyOf(e.title, e.start_at, e.calendar_ids || []);
    unlinked.set(k, [...(unlinked.get(k) || []), e]);
  }

  // Káťa nemá v Teamupu vlastní kalendář, její akce se tam píší pod DISK → v aplikaci patří do kalendáře Káťa.
  // Pozná se podle jména v názvu, nebo podle toho, že akce už byla v aplikaci do kalendáře Káťa přesunutá.
  const kata = calId.get('káťa'), disk = calId.get('disk');
  const toKata = (ids, title, cur) => kata && disk && ids.includes(disk) && !ids.includes(kata)
    && (KATA.test(title) || (cur?.calendar_ids || []).includes(kata)) ? ids.map(id => id === disk ? kata : id) : ids;

  const inserts = [], updates = [], links = [], seen = new Set();
  for (const it of items) {
    if (it.recurring) { stats.recurringSkipped++; continue; }
    const ids = it.categories.map(n => calId.get(n.toLowerCase())).filter(Boolean);
    if (!ids.length) { stats.unknownCalendar++; continue; }
    seen.add(it.uid);
    const row = toRow(it, ids);
    row.teamup_hash = await hash(row); // změnu poznáme podle obsahu (LAST-MODIFIED Teamup neposílá vždy)
    const cur = byTeamup.get(it.uid);
    row.calendar_ids = toKata(ids, row.title, cur); // až po otisku – otisk popisuje stav v Teamupu
    if (cur) {
      if (cur.teamup_hash === row.teamup_hash) { stats.unchanged++; continue; }
      // propojeno, ale ještě bez otisku (první běh po importu) → jen uložit otisk, data nepřepisovat
      if (!cur.teamup_hash) { links.push({ id: cur.id, teamup_id: it.uid, teamup_modified: row.teamup_modified, teamup_hash: row.teamup_hash }); continue; }
      updates.push({ id: cur.id, row });
      continue;
    }
    const match = (unlinked.get(keyOf(row.title, row.start_at, row.calendar_ids)) || []).shift();
    if (match) { links.push({ id: match.id, teamup_id: it.uid, teamup_modified: row.teamup_modified, teamup_hash: row.teamup_hash }); continue; }
    inserts.push(row);
  }
  // Smazané v Teamupu: jen akce s teamup_id, které ve feedu chybí a ještě neskončily před týdnem
  const weekAgo = Date.now() - 7 * 86400000;
  const deletes = existing.filter(e => e.teamup_id && !seen.has(e.teamup_id) && new Date(e.start_at).getTime() >= weekAgo).map(e => e.id);

  // Pojistka: když by mělo zmizet hodně akcí najednou (např. neúplný feed), mazání se neprovede
  if (deletes.length > 30 && deletes.length > items.length * 0.2) { stats.deleteBlocked = deletes.length; deletes.length = 0; }
  stats.inserted = inserts.length; stats.updated = updates.length; stats.linked = links.length; stats.deleted = deletes.length;
  if (dry) return json({ dry: true, ...stats });

  for (const l of links) await restJson(`events?id=eq.${l.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ teamup_id: l.teamup_id, teamup_modified: l.teamup_modified, teamup_hash: l.teamup_hash }) });
  for (let k = 0; k < inserts.length; k += 200) await restJson('events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(inserts.slice(k, k + 200)) });
  for (const u of updates) await restJson(`events?id=eq.${u.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(u.row) });
  for (let k = 0; k < deletes.length; k += 100) await restJson(`events?id=in.(${deletes.slice(k, k + 100).join(',')})`, { method: 'DELETE' });
  return json(stats);
});

async function hash(row) {
  const { teamup_modified, teamup_hash, ...data } = row;
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(data)));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function fetchAll(path: string) {
  const all = [];
  for (let off = 0; ; off += 1000) {
    const page = await restJson(`${path}&limit=1000&offset=${off}`);
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

function toRow(it, ids) {
  const title = it.summary.trim() || '(bez názvu)';
  const s = title.toLowerCase();
  const kind = /dovol|\bdovo\b|volno|\bnv\b|náhradní volno/.test(s) ? 'volno'
    : /lékař|lekar|nemoc|\bpn\b|doktor|zubař/.test(s) ? 'lekar'
    : /kancl|kancel/.test(s) ? 'kancelar' : 'teren';
  const ticket = (title.match(/TT\d{6,}/i) || (it.description || '').match(/TT\d{6,}/i) || [])[0];
  return {
    teamup_id: it.uid,
    teamup_modified: it.modified ? it.modified.toISOString() : new Date().toISOString(),
    calendar_ids: ids,
    kind,
    status: /^\s*rezervace/i.test(title) ? 'rezervace' : 'potvrzeno',
    title,
    start_at: it.start.toISOString(),
    end_at: (it.end || it.start).toISOString(),
    all_day: it.allDay,
    location: (it.location || '').trim() || null,
    description: (it.description || '').replace(/\*\*/g, '').trim() || null,
    ticket_ref: ticket ? ticket.toUpperCase() : null
  };
}

// ---------- iCalendar ----------
function parseIcs(text: string) {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const unesc = v => v.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = { categories: [] }; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.uid && cur.start) {
        if (!cur.end) cur.end = cur.allDay ? new Date(cur.start.getTime() + 86400000) : cur.start;
        out.push(cur);
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [name, ...p] = line.slice(0, i).split(';');
    const params = p.join(';'), value = line.slice(i + 1);
    switch (name.toUpperCase()) {
      case 'UID': cur.uid = value.trim(); break;
      case 'SUMMARY': cur.summary = unesc(value); break;
      case 'DESCRIPTION': cur.description = unesc(value); break;
      case 'LOCATION': cur.location = unesc(value); break;
      case 'CATEGORIES': cur.categories.push(...value.split(/(?<!\\),/).map(x => unesc(x).trim()).filter(Boolean)); break;
      case 'RRULE': cur.recurring = true; break;
      case 'LAST-MODIFIED': cur.modified = parseDt('', value).date; break;
      case 'DTSTART': { const d = parseDt(params, value); cur.start = d.date; cur.allDay = d.allDay; break; }
      case 'DTEND': cur.end = parseDt(params, value).date; break;
    }
  }
  out.forEach(o => { o.summary = o.summary || ''; });
  return out;
}

function parseDt(params: string, value: string) {
  if (/VALUE=DATE(;|$)/i.test(params) || /^\d{8}$/.test(value)) {
    return { date: pragueLocal(+value.slice(0, 4), +value.slice(4, 6), +value.slice(6, 8), 0, 0, 0), allDay: true };
  }
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return { date: null, allDay: false };
  const n = m.slice(1, 7).map(Number);
  if (m[7] === 'Z') return { date: new Date(Date.UTC(n[0], n[1] - 1, n[2], n[3], n[4], n[5])), allDay: false };
  return { date: pragueLocal(n[0], n[1], n[2], n[3], n[4], n[5]), allDay: false }; // TZID=Europe/Prague nebo bez zóny
}

// místní pražský čas → okamžik (zohlední letní/zimní čas)
function pragueLocal(y, mo, d, h, mi, s) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = (t: number) => {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(t)).reduce((a, x) => (a[x.type] = x.value, a), {});
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  let t = guess - off(guess);
  t = guess - off(t);
  return new Date(t);
}

function json(o: unknown, status = 200) { return new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } }); }
