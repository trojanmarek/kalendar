// @ts-nocheck – volně typovaná data z databáze
// ICS feed pro odběr v Google / Outlook / iPhone kalendáři
// URL: https://<projekt>.supabase.co/functions/v1/ics?token=OSOBNI-TOKEN[&cal=1,2][&days=60]
// Nasadit s vypnutým „Verify JWT“ (přístup chrání osobní token).

// ---------- Přístup k databázi přes REST (servisní klíč – jen na serveru) ----------
const BASE = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers: Record<string, string> = { apikey: KEY, ...(KEY.startsWith('eyJ') ? { Authorization: `Bearer ${KEY}` } : {}) };
const rest = (path: string, init: RequestInit = {}) => fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
const restJson = async (path: string) => { const r = await rest(path); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json(); };

const TZ = 'Europe/Prague';

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const token = url.searchParams.get('token') || '';
  if (!/^[0-9a-f-]{36}$/i.test(token)) return new Response('Neplatný odkaz', { status: 400 });


  // Ověření tokenu
  const pr = await rest(`profiles?ics_token=eq.${token}&select=id`);
  const prof = await pr.json();
  if (!Array.isArray(prof) || prof.length === 0) return new Response('Odkaz není platný', { status: 404 });

  // Rozsah: 60 dní zpět, 365 dní dopředu
  const back = Math.min(Math.max(parseInt(url.searchParams.get('days') || '60', 10) || 60, 0), 730);
  const from = new Date(Date.now() - back * 86400000).toISOString();
  const to = new Date(Date.now() + 365 * 86400000).toISOString();

  const cal = (url.searchParams.get('cal') || '').split(',').map(s => parseInt(s, 10)).filter(Number.isFinite);
  let q = `events?select=*&start_at=lt.${encodeURIComponent(to)}&end_at=gt.${encodeURIComponent(from)}&order=start_at`;
  if (cal.length) q += `&calendar_ids=ov.{${cal.join(',')}}`;
  const fromDate = from.slice(0, 10), toDate = to.slice(0, 10);
  const [er, cr, or] = await Promise.all([
    rest(q),
    rest(`calendars?select=id,name,active`),
    rest(`oncall?select=*&week_start=gte.${fromDate}&week_start=lt.${toDate}`)
  ]);
  if (!er.ok || !cr.ok || !or.ok) return new Response('Chyba načítání dat', { status: 502 });
  const calendars = await cr.json();
  const calMap = new Map(calendars.map(c => [c.id, c]));
  const active = id => calMap.get(id)?.active;
  const events = (await er.json()).filter(e => e.calendar_ids.some(active));
  let oncall = await or.json();
  if (cal.length) oncall = oncall.filter(o => o.cal_ids.some(id => cal.includes(id)));
  const names = ids => ids.map(id => calMap.get(id)?.name).filter(Boolean).join(' + ');
  const KIND = { teren: 'Terén', kancelar: 'Kancelář', volno: 'Volno', lekar: 'Lékař / nemoc' };

  const host = url.host;
  const now = utcStamp(new Date());
  const out = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SUPTel//Kalendar techniku//CS',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Kalendář techniků',
    `X-WR-TIMEZONE:${TZ}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M'
  ];

  for (const e of events) {
    const desc = [
      `Technici: ${names(e.calendar_ids)}`,
      `Typ: ${KIND[e.kind] || e.kind}`,
      (e.contact_name || e.contact_phone) && `Kontakt: ${[e.contact_name, e.contact_phone].filter(Boolean).join(', ')}`,
      e.ticket_ref && `Tiket: ${e.ticket_ref}`,
      e.ticket_url && `Tiket odkaz: ${e.ticket_url}`,
      e.folder_url && `Soubory: ${e.folder_url}`,
      e.description
    ].filter(Boolean).join('\n');

    out.push('BEGIN:VEVENT');
    out.push(`UID:event-${e.id}@${host}`);
    out.push(`DTSTAMP:${now}`);
    out.push(`LAST-MODIFIED:${utcStamp(new Date(e.updated_at))}`);
    if (e.all_day) {
      out.push(`DTSTART;VALUE=DATE:${pragueDate(new Date(e.start_at))}`);
      out.push(`DTEND;VALUE=DATE:${pragueDate(new Date(e.end_at))}`);
    } else {
      out.push(`DTSTART:${utcStamp(new Date(e.start_at))}`);
      out.push(`DTEND:${utcStamp(new Date(e.end_at))}`);
    }
    const prefix = (e.status === 'rezervace' ? '[Rezervace] ' : '') + (e.kind === 'kancelar' ? '[Kancelář] ' : e.kind === 'volno' ? '[Volno] ' : e.kind === 'lekar' ? '[Lékař] ' : '');
    out.push(`SUMMARY:${icsText(prefix + e.title)}`);
    if (e.location) out.push(`LOCATION:${icsText(e.location)}`);
    if (desc) out.push(`DESCRIPTION:${icsText((e.status === 'rezervace' ? 'REZERVACE – akce zatím není domluvená.\n' : '') + desc)}`);
    if (e.status === 'rezervace') out.push('STATUS:TENTATIVE');
    out.push(`CATEGORIES:${icsText(names(e.calendar_ids))}`);
    out.push('END:VEVENT');
  }
  for (const o of oncall) {
    const d = o.week_start.replace(/-/g, '');
    const endD = new Date(o.week_start + 'T12:00:00Z'); endD.setUTCDate(endD.getUTCDate() + 7);
    out.push('BEGIN:VEVENT');
    out.push(`UID:oncall-${o.week_start}@${host}`);
    out.push(`DTSTAMP:${now}`);
    out.push(`DTSTART;VALUE=DATE:${d}`);
    out.push(`DTEND;VALUE=DATE:${endD.toISOString().slice(0, 10).replace(/-/g, '')}`);
    out.push(`SUMMARY:${icsText('Pohotovost: ' + names(o.cal_ids))}`);
    out.push('TRANSP:TRANSPARENT');
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR');

  return new Response(out.map(fold).join('\r\n') + '\r\n', {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="kalendar.ics"',
      'Cache-Control': 'private, max-age=300'
    }
  });
});

function utcStamp(d: Date) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function pragueDate(d: Date) {
  // "sv-SE" dává formát RRRR-MM-DD
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(d).replace(/-/g, '');
}

function icsText(s: unknown) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Zalomení řádků na max. 75 bajtů (RFC 5545), bez rozdělení vícebajtových znaků
function fold(line: string) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts = [];
  let cur = '', len = 0;
  for (const ch of line) {
    const l = enc.encode(ch).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (len + l > limit) { parts.push(cur); cur = ''; len = 0; }
    cur += ch; len += l;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}
