// @ts-nocheck – volně typovaná data
// Pozvání nového uživatele z aplikace (jen pro administrátora).
// Volá ji aplikace s přihlášením uživatele; funkce ověří, že je admin, pošle pozvánku e-mailem
// (přes nastavené SMTP – Brevo), nastaví jméno a roli a propojí uživatele s podkalendářem.
// Nasadit s vypnutým „Verify JWT“ – přihlášení se ověřuje níže přes Supabase Auth.

const BASE = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const svc: Record<string, string> = { apikey: KEY, ...(KEY.startsWith('eyJ') ? { Authorization: `Bearer ${KEY}` } : {}) };
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const rest = (path: string, init: RequestInit = {}) => fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { ...svc, 'Content-Type': 'application/json', ...(init.headers || {}) } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  // 1) Kdo volá? Ověření přihlášení přes Supabase Auth
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Nejste přihlášený.' }, 401);
  const who = await fetch(`${BASE}/auth/v1/user`, { headers: { apikey: req.headers.get('apikey') || KEY, Authorization: `Bearer ${token}` } });
  if (!who.ok) return json({ error: 'Přihlášení vypršelo, přihlaste se znovu.' }, 401);
  const caller = await who.json();
  const [me] = await (await rest(`profiles?select=role&id=eq.${caller.id}`)).json();
  if (!me || me.role !== 'admin') return json({ error: 'Zvát uživatele může jen administrátor.' }, 403);

  // 2) Vstup
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const fullName = String(body.full_name || '').trim().slice(0, 80);
  const role = ['technik', 'dispecer', 'admin'].includes(body.role) ? body.role : 'technik';
  const calendarId = Number(body.calendar_id) || null;
  const redirectTo = typeof body.redirect_to === 'string' && /^https:\/\//.test(body.redirect_to) ? body.redirect_to : null;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Neplatný e-mail.' }, 400);

  // 3) Pozvánka (Supabase Auth pošle e-mail přes nastavené SMTP)
  const inv = await fetch(`${BASE}/auth/v1/invite${redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : ''}`, {
    method: 'POST',
    headers: { ...svc, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, data: { full_name: fullName || undefined } })
  });
  const invBody = await inv.json().catch(() => ({}));
  if (!inv.ok) {
    const msg = String(invBody.msg || invBody.message || invBody.error_description || invBody.error || inv.status);
    if (/already|registered|exists/i.test(msg)) return json({ error: 'Uživatel s tímto e-mailem už existuje.' }, 409);
    if (/rate limit/i.test(msg)) return json({ error: 'Překročen limit odeslaných e-mailů, zkuste to za chvíli.' }, 429);
    return json({ error: 'Pozvánku se nepodařilo odeslat: ' + msg }, 502);
  }
  const userId = invBody.id || invBody.user?.id;
  if (!userId) return json({ error: 'Pozvánka odešla, ale chybí ID uživatele.' }, 502);

  // 4) Profil (vytvořil ho databázový trigger) – jméno a role
  const upd: Record<string, unknown> = { role };
  if (fullName) upd.full_name = fullName;
  const pr = await rest(`profiles?id=eq.${userId}`, { method: 'PATCH', body: JSON.stringify(upd) });
  if (!pr.ok) return json({ ok: true, warning: 'Pozvánka odeslána, ale nepodařilo se nastavit roli: ' + await pr.text(), id: userId });

  // 5) Propojení s podkalendářem
  if (calendarId) {
    const cr = await rest(`calendars?id=eq.${calendarId}`, { method: 'PATCH', body: JSON.stringify({ owner_id: userId }) });
    if (!cr.ok) return json({ ok: true, warning: 'Pozvánka odeslána, ale nepodařilo se propojit podkalendář.', id: userId });
  }
  return json({ ok: true, id: userId });
});
