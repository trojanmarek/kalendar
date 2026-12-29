/* =====================================================================
   Kalendář techniků – hlavní aplikace (admin web + mobilní PWA)
   ===================================================================== */
'use strict';

const CFG = window.APP_CONFIG;
// Typ odkazu z e-mailu (pozvánka / obnova hesla) – přečíst dřív, než ho Supabase smaže z URL
const INITIAL_HASH = new URLSearchParams(location.hash.slice(1));
const INITIAL_LINK_TYPE = INITIAL_HASH.get('type');
// Chyba z odkazu v e-mailu (např. vypršel nebo ho už „otevřel“ firemní antivir při kontrole pošty)
const INITIAL_LINK_ERROR = INITIAL_HASH.get('error_code') || new URLSearchParams(location.search).get('error_code');
// Časový limit požadavků: při slabém signálu nečekat donekonečna, raději ukázat uložená data
function timedFetch(input, init = {}) {
  if (init.signal || !window.AbortSignal?.timeout) return fetch(input, init);
  return fetch(input, { ...init, signal: AbortSignal.timeout(12000) });
}
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  global: { fetch: timedFetch },
  db: { retry: false } // bez signálu hned přepnout na uložená data (místo opakování ~7 s)
});
// Klíč, pod kterým Supabase drží přihlášení v telefonu
const AUTH_KEY = `sb-${new URL(CFG.SUPABASE_URL).hostname.split('.')[0]}-auth-token`;

const state = {
  user: null,
  profile: null,
  profiles: [],
  calendars: [],
  hidden: new Set(storeGet('hiddenCalendars', [])),
  search: '',
  view: 'calendar',
  tlStart: startOfWeek(new Date()),
  selDay: startOfDay(new Date()),
  calDate: startOfDay(new Date()),
  cview: storeGet('cview', 'week'),
  showWeekend: storeGet('showWeekend', false),
  agendaMode: storeGet('agendaMode', 'day'),
  onlyMine: storeGet('onlyMine', false),
  fc: null,
  channel: null,
  needsPassword: INITIAL_LINK_TYPE === 'invite' || INITIAL_LINK_TYPE === 'recovery',
  cacheMode: false,   // aplikace běží z uložených dat (přihlášení ještě neověřeno online)
  baseStale: false,   // základní data (technici, podkalendáře) jsou z úložiště, po připojení obnovit
  snap: null          // uložený výřez akcí a pohotovostí pro offline
};
const OFF = { on: false, savedAt: null };

/* ---------------- Pomocné funkce ---------------- */
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function storeGet(key, def) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : def; } catch { return def; }
}
function storeSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignorovat */ }
}
function toast(text, ms = 3000) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function pad(n) { return String(n).padStart(2, '0'); }
function toDateInput(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function toLocalInput(d) { return `${toDateInput(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function startOfWeek(d) { const x = startOfDay(d); const wd = (x.getDay() + 6) % 7; return addDays(x, -wd); }
function sameDay(a, b) { return toDateInput(a) === toDateInput(b); }
function fmtTime(d) { return `${d.getHours()}:${pad(d.getMinutes())}`; }
function fmtDate(d) { return d.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }); }
function isUrl(v) { return /^https?:\/\//i.test(v || ''); }
// Text s klikacími odkazy a telefonními čísly (CZ/SK: 9 číslic, volitelně +420/00420/+421)
const PHONE_RE = /(?<![\w+\/.:-])((?:\+|00)42[01][ \u00a0-]?)?([1-9]\d{2})[ \u00a0-]?(\d{3})[ \u00a0-]?(\d{3})(?![\w\/]|[.,:]\d)/g;
function phoneHref(prefix, a, b, c) {
  const cc = prefix ? '+' + prefix.replace(/\D/g, '').replace(/^00/, '') : '+420';
  return `tel:${cc}${a}${b}${c}`;
}
function richText(v) {
  const parts = String(v ?? '').split(/(https?:\/\/[^\s<>"]+)/i);
  return parts.map((part, i) => {
    if (i % 2 === 1) {
      const url = part.replace(/[.,;:)\]]+$/, ''), tail = part.slice(url.length);
      return `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>${esc(tail)}`;
    }
    return esc(part).replace(PHONE_RE, (m, pre, a, b, c) => `<a class="tel-link" href="${phoneHref(pre, a, b, c)}">${m}</a>`);
  }).join('');
}
function telHref(v) { return 'tel:' + String(v).replace(/[^\d+]/g, ''); }

function calById(id) { return state.calendars.find(c => c.id === id); }
const KINDS = {
  teren: { label: 'Terén' },
  kancelar: { label: 'Kancelář' },
  volno: { label: 'Volno / dovolená' },
  lekar: { label: 'Lékař / nemoc' }
};
const VOLNO_COLOR = '#8A97A8';
const ABSENCE = { volno: { color: VOLNO_COLOR, prefix: 'Volno: ', upper: 'VOLNO / DOVOLENÁ' }, lekar: { color: '#C2577A', prefix: 'Lékař: ', upper: 'LÉKAŘ / NEMOC' } };
function isAbsent(kind) { return !!ABSENCE[kind]; }
function absColor(kind) { return ABSENCE[kind]?.color; }
function kindPrefix(kind) { return kind === 'kancelar' ? 'Kancl: ' : (ABSENCE[kind]?.prefix || ''); }
const ONCALL_COLOR = '#FFD500';
// Čitelný text na barvě kalendáře (světlé barvy jako žlutá → tmavý text)
function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '#fff';
  const n = parseInt(m[1], 16), r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#3a3000' : '#fff';
}
function evCals(row) { return (row.calendar_ids || []).map(calById).filter(Boolean); }
function evNames(row) { return evCals(row).map(c => c.name).join(' + '); }
function evColor(row) {
  if (isAbsent(row.kind)) return absColor(row.kind);
  const vis = evCals(row).find(c => !state.hidden.has(c.id)) || evCals(row)[0];
  return vis?.color || '#004288';
}
function canEditEvent(row) {
  if (isVacation(row)) return isEditor(); // rozpis dovolených upravuje jen admin nebo dispečer
  return isEditor() || evCals(row).some(c => c.owner_id === state.user?.id);
}

/* ---- Dovolená = celodenní volno (i vícedenní). Kratší volno zůstává běžnou akcí. ---- */
const VAC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21V11"/><path d="M12 11C9 6 4 6 3 8c3-1 6 0 9 3zM12 11c3-5 8-5 9-3-3-1-6 0-9 3zM12 11c-1-5 1-8 3-8-1 2-2 5-3 8z"/><path d="M6 21h12"/></svg>';
function isVacation(e) { return !!e && e.kind === 'volno' && !!e.all_day; }
function vacLast(e) { return addDays(startOfDay(new Date(e.end_at)), new Date(e.end_at).getHours() || new Date(e.end_at).getMinutes() ? 0 : -1); } // poslední den (konec v DB je exkluzivní)
function vacCovers(e, d) { return isVacation(e) && new Date(e.start_at) < addDays(d, 1) && new Date(e.end_at) > d; }
function dm(d) { return `${d.getDate()}. ${d.getMonth() + 1}.`; }
function vacRange(e) { const a = new Date(e.start_at), b = vacLast(e); return sameDay(a, b) ? dm(a) : `${dm(a)} – ${dm(b)}`; }
function workDays(a, b) { let n = 0; for (let d = startOfDay(a); d <= b; d = addDays(d, 1)) if (isWorkingDay(d)) n++; return n; }
function calSortKey(c) { return (c?.sort ?? 0) * 1000 + (c?.id ?? 0); }
// Kdo má v daném rozsahu dovolenou (jména podle pořadí podkalendářů)
function vacCalIds(vacs) { return [...new Set(vacs.flatMap(e => e.calendar_ids))].filter(id => calById(id)?.active).sort((a, b) => calSortKey(calById(a)) - calSortKey(calById(b))); }
function vacChip(vacs, label) {
  const ids = vacCalIds(vacs);
  if (!ids.length) return '';
  const me = ids.some(id => calById(id)?.owner_id === state.user?.id);
  return `<button class="vac-chip${me ? ' me' : ''}" data-vac aria-label="${esc(label)}: ${esc(namesOf(ids))} – zobrazit rozpis dovolených">${VAC_ICON}${esc(label)}: ${esc(namesOf(ids))}<span class="oc-more">›</span></button>`;
}
function myCalendars() { return state.calendars.filter(c => c.active && c.owner_id === state.user?.id); }
function isRez(row) { return row.status === 'rezervace'; }

// Státní a ostatní svátky ČR = dny pracovního klidu (zákon 245/2000 Sb.)
// Pevné + Velký pátek a Velikonoční pondělí (počítané z data Velikonoc).
const HOL_CACHE = new Map();
function czHolidayMap(y) {
  if (HOL_CACHE.has(y)) return HOL_CACHE.get(y);
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = new Date(y, month - 1, day);
  const map = new Map([
    [`${y}-01-01`, 'Nový rok, Den obnovy samostatného českého státu'],
    [toDateInput(addDays(easter, -2)), 'Velký pátek'],
    [toDateInput(addDays(easter, 1)), 'Velikonoční pondělí'],
    [`${y}-05-01`, 'Svátek práce'],
    [`${y}-05-08`, 'Den vítězství'],
    [`${y}-07-05`, 'Den slovanských věrozvěstů Cyrila a Metoděje'],
    [`${y}-07-06`, 'Den upálení mistra Jana Husa'],
    [`${y}-09-28`, 'Den české státnosti'],
    [`${y}-10-28`, 'Den vzniku samostatného československého státu'],
    [`${y}-11-17`, 'Den boje za svobodu a demokracii'],
    [`${y}-12-24`, 'Štědrý den'],
    [`${y}-12-25`, '1. svátek vánoční'],
    [`${y}-12-26`, '2. svátek vánoční']
  ]);
  HOL_CACHE.set(y, map);
  return map;
}
function czHolidays(y) { return new Set(czHolidayMap(y).keys()); }
function holidayName(d) { return czHolidayMap(d.getFullYear()).get(toDateInput(d)) || null; }
// Krátký název do úzkých míst (hlavičky sloupců, pruh dnů)
function holidayShort(d) {
  const n = holidayName(d);
  if (!n) return null;
  return { 'Nový rok, Den obnovy samostatného českého státu': 'Nový rok', 'Den slovanských věrozvěstů Cyrila a Metoděje': 'Cyril a Metoděj', 'Den upálení mistra Jana Husa': 'Jan Hus', 'Den vzniku samostatného československého státu': 'Vznik ČSR', 'Den boje za svobodu a demokracii': '17. listopad' }[n] || n;
}
const HOL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h11l-2 4 2 4H5"/></svg>';
function isWorkingDay(d) { const wd = d.getDay(); return wd !== 0 && wd !== 6 && !czHolidays(d.getFullYear()).has(toDateInput(d)); }
function nextWorkingDay(from = new Date()) { let d = addDays(startOfDay(from), 1); while (!isWorkingDay(d)) d = addDays(d, 1); return d; }

function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 86400000 + 1) / 7);
}
function profileName(id) { const p = state.profiles.find(x => x.id === id); return p ? (p.full_name || p.email) : ''; }
function isEditor() { return ['admin', 'dispecer'].includes(state.profile?.role); }
function isAdmin() { return state.profile?.role === 'admin'; }
function canEditCalendar(cal) { return !!cal && (isEditor() || cal.owner_id === state.user?.id); }
function editableCalendars() { return state.calendars.filter(c => c.active && canEditCalendar(c)); }
function canCreateEvents() { return isEditor() || myCalendars().length > 0; }
function visibleCalendarIds() { return state.calendars.filter(c => c.active && !state.hidden.has(c.id)).map(c => c.id); }

function matchesSearch(ev) {
  if (!state.search) return true;
  const hay = [ev.title, ev.location, evNames(ev), ev.ticket_ref, ev.contact_name, ev.description].join(' ').toLowerCase();
  return hay.includes(state.search);
}

/* ---------------- Přihlášení ---------------- */
function showScreen(name) {
  $('#login-screen').classList.toggle('hidden', name !== 'login');
  $('#app-screen').classList.toggle('hidden', name !== 'app');
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#login-msg');
  msg.textContent = '';
  const { error } = await sb.auth.signInWithPassword({
    email: $('#login-email').value.trim(),
    password: $('#login-password').value
  });
  if (error) msg.textContent = 'Přihlášení se nezdařilo: ' + error.message;
});

$('#forgot-btn').addEventListener('click', async () => {
  const email = $('#login-email').value.trim();
  const msg = $('#login-msg');
  if (!email) { msg.textContent = 'Nejdřív vyplňte e-mail.'; return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  msg.textContent = error ? error.message : 'Odkaz pro nastavení hesla byl odeslán na e-mail.';
});

sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') state.needsPassword = true;
  // Zpracování mimo callback (doporučení Supabase – nevolat API uvnitř)
  setTimeout(() => handleSession(session), 0);
});

// Přihlášení odkazem z e-mailu (pozvánka / obnova hesla) – uživatel ještě nemusí mít heslo
function signedInByLink(session) {
  try {
    const claims = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    const methods = (claims.amr || []).map(a => a.method);
    return methods.length > 0 && !methods.includes('password');
  } catch { return false; }
}

async function handleSession(session) {
  await bootReady;
  const user = session?.user || null;
  if (user && !user.user_metadata?.password_set && signedInByLink(session)) state.needsPassword = true;
  if (!user && state.user && localStorage.getItem(AUTH_KEY)) {
    // Přihlášení se nepodařilo obnovit, ale uživatel se neodhlásil → nejspíš není signál
    setOffline(true);
    return;
  }
  if (!user) {
    state.user = null;
    state.cacheMode = false;
    state.snap = null;
    teardown();
    showScreen('login');
    if (INITIAL_LINK_ERROR && !handleSession._linkErrShown) {
      handleSession._linkErrShown = true;
      $('#login-msg').textContent = INITIAL_LINK_ERROR === 'otp_expired'
        ? 'Odkaz z e-mailu už není platný (vypršel nebo už byl použit). Zadejte svůj e-mail a klikněte na „Zapomenuté heslo“ – přijde nový odkaz.'
        : 'Odkaz z e-mailu se nepodařilo použít. Zadejte svůj e-mail a klikněte na „Zapomenuté heslo“.';
      history.replaceState(null, '', location.pathname);
    }
    return;
  }
  if (state.user?.id === user.id) {
    if (state.cacheMode) { state.cacheMode = false; state.user = user; await goOnline(); openStartEvent(); }
    if (state.needsPassword) showSetPassword();
    return;
  }
  state.user = user;
  state.cacheMode = false;
  try {
    await loadBaseData();
  } catch (err) {
    console.error(err);
    if (!(isNetErr(err) && await useCachedBase(user.id))) {
      toast('Nepodařilo se načíst data: ' + err.message, 6000);
      return;
    }
    state.baseStale = true;
    setOffline(true);
  }
  enterApp();
  if (!state.baseStale) { subscribeRealtime(); scheduleSnapshot(true); }
  if (state.needsPassword) showSetPassword();
  else openStartEvent();
}

// Akce z push upozornění (?event=…) – otevřít jednou po startu
function openStartEvent() {
  if (!START_EVENT_ID || handleSession._openedStart || state.needsPassword) return;
  if (state.cacheMode && !snapOk()?.events.some(e => e.id === Number(START_EVENT_ID))) return;
  handleSession._openedStart = true;
  trackUsage('push_click');
  setTimeout(() => openEventById(START_EVENT_ID), 300);
}

// Vykreslení aplikace po přihlášení (online i z uložených dat)
function enterApp() {
  const user = state.user;
  document.body.classList.toggle('is-editor', isEditor());
  document.body.classList.toggle('is-admin', isAdmin());
  $('#user-btn').textContent = initials(state.profile?.full_name || user.email);
  $('#nav-avatar').textContent = initials(state.profile?.full_name || user.email);
  $('#new-event-btn').classList.toggle('hidden', !canCreateEvents());
  updateReadOnly();
  showScreen('app');
  renderCalendarList();
  state.view = storeGet('view', 'calendar');
  applyLayout();
  trackUsage('open');
  setTimeout(maybeShowInstall, 1500);
}

/* ---------------- Offline režim (jen ke čtení) ---------------- */
const SNAP_BACK = 7, SNAP_AHEAD = 45; // dny uložené do telefonu: týden zpět, ~6 týdnů dopředu

function isNetErr(err) {
  return !navigator.onLine || /fetch|network|load failed|abort|timed? ?out|timeout/i.test(String(err?.message || err || ''));
}
function isReadOnly() { return state.cacheMode || state.baseStale || OFF.on; }
function updateReadOnly() { document.body.classList.toggle('read-only', isReadOnly()); }
function fmtSaved(ts) {
  const d = new Date(ts);
  return sameDay(d, new Date()) ? fmtTime(d) : `${d.getDate()}. ${d.getMonth() + 1}. ${fmtTime(d)}`;
}
function renderOfflineBar() {
  const bar = $('#offline-bar');
  if (!bar) return;
  bar.classList.toggle('hidden', !OFF.on);
  bar.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 2l20 20M8.5 8.6A6 6 0 0 0 6.1 13H6a4 4 0 0 0 0 8h11m3.2-1.6A3.5 3.5 0 0 0 18 13h-.3a6 6 0 0 0-7.4-5.8"/></svg>`
    + `<span><b>Offline</b> · ${OFF.savedAt ? 'data z ' + esc(fmtSaved(OFF.savedAt)) : 'uložená data nejsou k dispozici'} · jen ke čtení</span>`;
}
let offlineProbe = null;
function setOffline(on) {
  if (OFF.on !== on) {
    OFF.on = on;
    if (on) closeEditForms();
    // Dokud je offline, každých 20 s zkusit, jestli už je signál
    clearInterval(offlineProbe);
    offlineProbe = on ? setInterval(() => { if (document.visibilityState === 'visible') reconnect(); }, 20000) : null;
  }
  updateReadOnly();
  renderOfflineBar();
}
// Otevřený formulář úprav nejde offline uložit → zavřít s vysvětlením
function closeEditForms() {
  if ($('#modal #ev-form')) { closeModal(); toast('Bez signálu nejde akci upravovat.'); }
}
function netOk() {
  if (OFF.on && !state.cacheMode) setOffline(false);
  if (state.baseStale && !state.cacheMode) goOnline();
}

// Načtení čerstvých dat po obnovení spojení / přihlášení
let goingOnline = null;
function goOnline() {
  if (goingOnline) return goingOnline;
  goingOnline = (async () => {
    try {
      await loadBaseData();
    } catch (err) {
      if (!isNetErr(err)) console.error(err);
      state.baseStale = true;
      setOffline(true);
      return;
    }
    state.cacheMode = false;
    state.baseStale = false;
    setOffline(false);
    document.body.classList.toggle('is-editor', isEditor());
    document.body.classList.toggle('is-admin', isAdmin());
    $('#new-event-btn').classList.toggle('hidden', !canCreateEvents());
    renderCalendarList();
    subscribeRealtime();
    refreshEvents();
    scheduleSnapshot(true);
    flushUsage();
  })().finally(() => { goingOnline = null; });
  return goingOnline;
}

async function useCachedBase(userId) {
  const base = await OfflineDB.get('base');
  if (!base || base.userId !== userId) return false;
  state.profile = base.profile;
  state.calendars = base.calendars;
  state.profiles = base.profiles;
  return true;
}

// Uložení výřezu akcí a pohotovostí do telefonu
let snapTimer = null, snapLast = 0;
function scheduleSnapshot(force) {
  if (!state.user || state.cacheMode) return;
  if (!force && Date.now() - snapLast < 120000) return;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(saveSnapshot, force ? 1500 : 0);
}
async function saveSnapshot() {
  if (!state.user || state.cacheMode) return;
  snapLast = Date.now();
  const today = startOfDay(new Date());
  const from = addDays(today, -SNAP_BACK), to = addDays(today, SNAP_AHEAD + 1);
  const [ev, oc, sw] = await Promise.all([
    sb.from('events').select('*').lt('start_at', to.toISOString()).gt('end_at', from.toISOString()).order('start_at').limit(3000),
    sb.from('oncall').select('*').gte('week_start', toDateInput(startOfWeek(from))).lt('week_start', toDateInput(to)),
    sb.from('oncall_swaps').select('*').gte('day', toDateInput(from)).lt('day', toDateInput(to))
  ]);
  if (ev.error || oc.error || sw.error) return;
  const counts = {};
  const ids = ev.data.map(e => e.id);
  for (let i = 0; i < ids.length; i += 200) {
    const r = await sb.from('event_comments').select('event_id').in('event_id', ids.slice(i, i + 200));
    if (r.error) break;
    r.data.forEach(c => { counts[c.event_id] = (counts[c.event_id] || 0) + 1; });
  }
  const snap = { userId: state.user.id, savedAt: Date.now(), from: from.toISOString(), to: to.toISOString(), events: ev.data, oncall: oc.data, swaps: sw.data, counts };
  state.snap = snap;
  OFF.savedAt = snap.savedAt;
  await OfflineDB.set('snap', snap);
  if (OFF.on) renderOfflineBar();
}
function snapOk() { return state.snap && state.snap.userId === state.user?.id ? state.snap : null; }
function cachedEvents(from, to) {
  const s = snapOk();
  if (!s) return [];
  return s.events.filter(e => new Date(e.start_at) < to && new Date(e.end_at) > from);
}

// Rychlý start: hned ukázat poslední uložená data, přihlášení a čerstvá data dorazí na pozadí
function storedAuthUserId() {
  try {
    const s = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
    if (!s) return null;
    if (s.user?.id) return s.user.id;
    return JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || null;
  } catch { return null; }
}
async function bootFromCache() {
  const uid = storedAuthUserId();
  const snap = await OfflineDB.get('snap');
  if (snap && snap.userId === uid) { state.snap = snap; OFF.savedAt = snap.savedAt; }
  if (!uid || INITIAL_LINK_TYPE || INITIAL_HASH.get('access_token') || state.user) return;
  const base = await OfflineDB.get('base');
  if (!base || base.userId !== uid) return;
  state.user = { id: uid, email: base.email };
  state.profile = base.profile;
  state.calendars = base.calendars;
  state.profiles = base.profiles;
  state.cacheMode = true;
  enterApp();
  openStartEvent();
  if (!navigator.onLine) setOffline(true);
  // Když se ani po chvíli nepodaří spojit, ukázat proužek „Offline“
  else setTimeout(() => { if (state.cacheMode || goingOnline) setOffline(true); }, 4000);
}
const bootReady = bootFromCache().catch(err => console.error(err));

window.addEventListener('offline', () => { if (state.user) setOffline(true); });
function reconnect() {
  if (!state.user || !navigator.onLine) return;
  if (state.cacheMode) { sb.auth.getSession(); return; } // obnoví přihlášení → handleSession
  if (state.baseStale) { goOnline(); return; }
  if (OFF.on) refreshEvents();
  scheduleSnapshot(false);
}
window.addEventListener('online', reconnect);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconnect(); });

function initials(name) {
  return String(name).split(/[\s@.]+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('');
}

function teardown() {
  if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
  if (state.fc) { state.fc.destroy(); state.fc = null; }
}

async function loadBaseData() {
  const [prof, cals, profs] = await Promise.all([
    sb.from('profiles').select('*').eq('id', state.user.id).single(),
    sb.from('calendars').select('*').order('sort').order('name'),
    sb.from('profiles').select('id, email, full_name, phone, role').order('full_name')
  ]);
  if (prof.error) throw prof.error;
  if (cals.error) throw cals.error;
  if (profs.error) throw profs.error;
  state.profile = prof.data;
  state.calendars = cals.data;
  state.profiles = profs.data;
  OfflineDB.set('base', { userId: state.user.id, email: state.user.email, profile: prof.data, calendars: cals.data, profiles: profs.data });
}

async function reloadCalendars() {
  const { data, error } = await sb.from('calendars').select('*').order('sort').order('name');
  if (error) { toast(error.message); return; }
  state.calendars = data;
  $('#new-event-btn').classList.toggle('hidden', !canCreateEvents());
  renderCalendarList();
  refreshEvents();
}

function subscribeRealtime() {
  if (state.channel) sb.removeChannel(state.channel);
  let timer;
  const debounced = fn => () => { clearTimeout(timer); timer = setTimeout(fn, 300); };
  state.channel = sb.channel('zmeny')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, debounced(() => { refreshEvents(); scheduleSnapshot(true); }))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'calendars' }, () => reloadCalendars())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'oncall' }, debounced(() => { refreshEvents(); scheduleSnapshot(true); }))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'comment_reactions' }, () => {
      if (state.openEventId) loadComments(state.openEventId);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'event_comments' }, payload => {
      const id = payload.new?.event_id ?? payload.old?.event_id;
      if (id && id === state.openEventId) loadComments(id);
      refreshCommentCounts();
    })
    .subscribe();
}

/* ---------------- Načítání akcí ---------------- */
async function fetchEvents(from, to) {
  const ids = visibleCalendarIds();
  if (ids.length === 0) return [];
  if (!state.cacheMode) {
    const { data, error } = await sb.from('events')
      .select('*')
      .overlaps('calendar_ids', ids)
      .lt('start_at', to.toISOString())
      .gt('end_at', from.toISOString())
      .order('start_at');
    if (!error) { netOk(); return data.filter(matchesSearch); }
    if (!isNetErr(error)) throw error;
    setOffline(true);
  }
  return cachedEvents(from, to)
    .filter(e => (e.calendar_ids || []).some(id => ids.includes(id)))
    .sort((a, b) => a.start_at.localeCompare(b.start_at))
    .filter(matchesSearch);
}

/* ---------------- Pohotovosti ---------------- */
async function fetchOncall(from, to) {
  const a = toDateInput(startOfWeek(from)), b = toDateInput(to);
  if (!state.cacheMode) {
    const { data, error } = await sb.from('oncall')
      .select('*')
      .gte('week_start', a)
      .lt('week_start', b)
      .order('week_start');
    if (!error) return data;
    if (!isNetErr(error)) { console.error(error); return []; }
  }
  return (snapOk()?.oncall || []).filter(o => o.week_start >= a && o.week_start < b);
}
function oncallFor(list, d) { const k = toDateInput(startOfWeek(d)); return list.find(o => o.week_start === k); }
async function fetchSwaps(from, to) {
  const a = toDateInput(from), b = toDateInput(to);
  if (!state.cacheMode) {
    const { data, error } = await sb.from('oncall_swaps').select('*')
      .gte('day', a).lt('day', b).order('day');
    if (!error) return data;
    if (!isNetErr(error)) { console.error(error); return []; }
  }
  return (snapOk()?.swaps || []).filter(s => s.day >= a && s.day < b);
}
async function fetchOncallData(from, to) {
  const [weeks, swaps] = await Promise.all([fetchOncall(from, to), fetchSwaps(from, to)]);
  return { weeks, swaps };
}
// Kdo skutečně drží pohotovost v daný den (týdenní dvojice + záskoky)
function effectiveOncall(data, d) {
  const w = oncallFor(data.weeks, d);
  if (!w) return null;
  const key = toDateInput(d);
  const swaps = data.swaps.filter(s => s.day === key && w.cal_ids.includes(s.out_cal));
  const ids = w.cal_ids.map(id => swaps.find(s => s.out_cal === id)?.in_cal ?? id);
  return { week: w, ids, swaps };
}
function namesOf(ids) { return ids.map(id => calById(id)?.name || '?').join(' + '); }
function swapText(sw) { return `${calById(sw.in_cal)?.name || '?'} za ${calById(sw.out_cal)?.name || '?'}`; }
function oncallNames(o) { return o ? o.cal_ids.map(id => calById(id)?.name || '?').join(' + ') : ''; }
function swapFc(sw) {
  const [y, m, d] = sw.day.split('-').map(Number);
  return {
    id: 'swap-' + sw.id, title: 'Záskok pohotovosti: ' + swapText(sw),
    start: new Date(y, m - 1, d), end: new Date(y, m - 1, d + 1), allDay: true,
    backgroundColor: '#FFF3B0', borderColor: ONCALL_COLOR, textColor: '#004288',
    editable: false, classNames: ['oncall-ev', 'swap-ev'], extendedProps: { oncall: sw }
  };
}
function oncallFc(o) {
  const [y, m, d] = o.week_start.split('-').map(Number);
  return {
    id: 'oncall-' + o.week_start, title: 'Pohotovost: ' + oncallNames(o),
    start: new Date(y, m - 1, d), end: new Date(y, m - 1, d + 7), allDay: true,
    backgroundColor: ONCALL_COLOR, borderColor: ONCALL_COLOR, textColor: '#004288',
    editable: false, classNames: ['oncall-ev'], extendedProps: { oncall: o }
  };
}

// Jako v Teamupu: akce pro víc techniků = samostatný rámeček pro každého (v jeho barvě).
// Rámečky jedné akce sdílí groupId, takže se při přetažení posunou všechny najednou.
function toFcEvents(row) {
  const pre = (isRez(row) ? 'REZERVACE · ' : '') + kindPrefix(row.kind);
  const cals = evCals(row).filter(c => c.active && !state.hidden.has(c.id));
  if (isVacation(row)) return cals.map(cal => ({
    id: `${row.id}-${cal.id}`, groupId: String(row.id),
    title: `Dovolená: ${cal.name}${row.title && !/^dovolená$/i.test(row.title.trim()) ? ' (' + row.title + ')' : ''}`,
    start: row.start_at, end: row.end_at, allDay: true,
    backgroundColor: '#E6E9EE', borderColor: cal.color, textColor: '#4A5361',
    editable: isEditor(), classNames: ['vac-ev'],
    extendedProps: { row, vac: true, calSort: calSortKey(cal), tech: cal.name }
  }));
  return cals.map(cal => {
    const color = absColor(row.kind) || cal.color;
    return {
      id: `${row.id}-${cal.id}`,
      groupId: String(row.id),
      title: pre + row.title + (row.location && row.kind === 'teren' ? ' · ' + row.location : ''),
      start: row.start_at,
      end: row.end_at,
      allDay: row.all_day,
      backgroundColor: color,
      borderColor: color,
      textColor: textOn(color),
      editable: canEditEvent(row),
      classNames: [isAbsent(row.kind) ? 'volno-ev' : '', isVacation(row) ? 'vac-ev' : '', isRez(row) ? 'rez-ev' : ''].filter(Boolean),
      extendedProps: { row, calSort: (cal.sort ?? 0) * 1000 + cal.id, tech: cal.name }
    };
  });
}

function refreshEvents() {
  updateRezBadge();
  if (isMobile()) { state.view === 'calendar' ? renderAgenda() : renderTimelineMobile(); return; }
  if (state.view === 'calendar') { state.cview === 'day' ? renderScheduler() : state.fc?.refetchEvents(); }
  if (state.view === 'timeline') renderTimeline();
}

/* ---------------- Postranní panel ---------------- */
function renderCalendarList() {
  const ul = $('#calendar-list');
  const active = state.calendars.filter(c => c.active);
  ul.innerHTML = active.map(c => `
    <li><label style="--c:${esc(c.color)};--fg:${textOn(c.color)}" title="${state.hidden.has(c.id) ? 'Zobrazit' : 'Skrýt'} ${esc(c.name)}">
      <input type="checkbox" data-id="${c.id}" ${state.hidden.has(c.id) ? '' : 'checked'}>
      <span class="swatch" style="background:${esc(c.color)}"></span>
      <span class="cal-name">${esc(c.name)}</span>
    </label></li>`).join('') || '<li class="hint">Zatím žádné podkalendáře.</li>';
  $$('input[type=checkbox]', ul).forEach(cb => cb.addEventListener('change', () => {
    const id = Number(cb.dataset.id);
    cb.checked ? state.hidden.delete(id) : state.hidden.add(id);
    storeSet('hiddenCalendars', [...state.hidden]);
    refreshEvents();
  }));
}

$('#toggle-all-btn').addEventListener('click', () => {
  const active = state.calendars.filter(c => c.active);
  const allVisible = active.every(c => !state.hidden.has(c.id));
  state.hidden = allVisible ? new Set(active.map(c => c.id)) : new Set();
  storeSet('hiddenCalendars', [...state.hidden]);
  renderCalendarList();
  refreshEvents();
});

let searchTimer;
$('#search-input').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value.trim().toLowerCase(); refreshEvents(); }, 250);
});

$('#menu-btn').addEventListener('click', e => { e.stopPropagation(); $('#sidebar').classList.toggle('open'); });
document.addEventListener('click', e => {
  if (!e.target.closest('#sidebar') && !e.target.closest('#menu-btn') && !e.target.closest('[data-nav]')) $('#sidebar').classList.remove('open');
  if (!e.target.closest('.user-menu') && !e.target.closest('[data-nav]')) closeUserMenu();
  syncBackdrop();
});
function syncBackdrop() {
  const open = $('#sidebar').classList.contains('open') || (isMobile() && !$('#user-dropdown').classList.contains('hidden'));
  $('#sheet-backdrop').classList.toggle('hidden', !open);
}
function closeSheets() { $('#sidebar').classList.remove('open'); closeUserMenu(); syncBackdrop(); }

/* ---------------- Uživatelské menu ---------------- */
function closeUserMenu() { $('#user-dropdown').classList.add('hidden'); $('#user-btn').setAttribute('aria-expanded', 'false'); }
$('#user-btn').addEventListener('click', () => {
  const dd = $('#user-dropdown');
  dd.classList.toggle('hidden');
  $('#user-btn').setAttribute('aria-expanded', String(!dd.classList.contains('hidden')));
});
$('#user-dropdown').addEventListener('click', async e => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (!action) return;
  closeUserMenu();
  syncBackdrop();
  if (action === 'logout') {
    await OfflineDB.clear(); // data zákazníků nenechávat v telefonu
    state.snap = null;
    const { error } = await sb.auth.signOut();
    if (error || !navigator.onLine) { localStorage.removeItem(AUTH_KEY); location.reload(); }
  }
  if (action === 'profile') showProfile();
  if (action === 'calendars') showCalendarsAdmin();
  if (action === 'users') showUsersAdmin();
  if (action === 'import') showImport();
  if (action === 'oncall') showOncallAdmin();
  if (action === 'usage') showUsageAdmin();
  if (action === 'vacation') showVacationView();
});

/* ---------------- Přepínání pohledů ---------------- */
$$('.view-switch button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));

function setView(view) {
  state.view = view;
  storeSet('view', view);
  $$('.view-switch button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $$('#bottom-nav [data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === view));
  $('#calendar-view').classList.toggle('hidden', view !== 'calendar');
  $('#timeline-view').classList.toggle('hidden', view !== 'timeline');
  if (isMobile()) { refreshEvents(); window.scrollTo(0, 0); return; }
  if (view === 'calendar') setCalView(state.cview);
  if (view === 'timeline') renderTimeline();
}

/* ---------------- Mobil vs. desktop ---------------- */
const mq = window.matchMedia('(max-width: 760px)');
function isMobile() { return mq.matches; }
mq.addEventListener('change', () => { if (state.user) applyLayout(); });

function applyLayout() {
  if (!isMobile() && !state.fc) initFullCalendar();
  if (isMobile() && state.fc) { state.fc.destroy(); state.fc = null; }
  closeSheets();
  setView(state.view);
  updateRezBadge();
}

/* ---------------- Kalendář na webu: Den (sloupce techniků) / Týden / Měsíc ---------------- */
function initFullCalendar() {
  if (state.fc) state.fc.destroy();
  state.fc = new FullCalendar.Calendar($('#calendar'), {
    locale: 'cs',
    timeZone: 'local',
    firstDay: 1,
    height: 'auto',
    nowIndicator: true,
    initialView: 'timeGridWeek',
    initialDate: state.calDate,
    headerToolbar: false,                 // vlastní lišta nahoře (Den / Týden / Měsíc)
    slotMinTime: '06:00:00',
    slotMaxTime: '21:00:00',
    slotDuration: '00:30:00',
    expandRows: true,
    weekNumbers: false,
    selectable: canCreateEvents(),
    selectMirror: true,
    slotEventOverlap: false,              // akce ve stejný čas vedle sebe, ne přes sebe
    eventOrder: 'start,-duration,calSort,title',
    dayMaxEvents: false,                  // v měsíci všechny akce, žádné „+další“
    eventDisplay: 'block',
    eventMinHeight: 22,
    displayEventEnd: false,
    eventTimeFormat: { hour: 'numeric', minute: '2-digit', hour12: false },
    dayHeaderFormat: { weekday: 'short', day: 'numeric', month: 'numeric' },
    views: { dayGridMonth: { dayHeaderFormat: { weekday: 'long' } } },
    weekends: state.cview === 'week' ? state.showWeekend : true,   // víkend v týdnu defaultně skrytý
    // státní svátky: podbarvený den + název v hlavičce (týden) / v buňce (měsíc)
    dayCellClassNames: arg => holidayName(arg.date) ? ['hol-day'] : [],
    dayHeaderClassNames: arg => holidayName(arg.date) ? ['hol-day'] : [],
    dayHeaderDidMount: arg => {
      const n = holidayName(arg.date);
      if (!n || arg.view.type === 'dayGridMonth') return;
      arg.el.title = 'Státní svátek: ' + n;
      arg.el.querySelector('.fc-col-header-cell-cushion')?.insertAdjacentHTML('beforeend', `<small class="hol-th">${esc(holidayShort(arg.date))}</small>`);
    },
    dayCellDidMount: arg => {
      const n = holidayName(arg.date);
      if (!n || arg.view.type !== 'dayGridMonth') return;
      arg.el.title = 'Státní svátek: ' + n;
      arg.el.querySelector('.fc-daygrid-day-top')?.insertAdjacentHTML('afterbegin', `<span class="hol-month">${esc(holidayShort(arg.date))}</span>`);
    },
    events: async (info, success, failure) => {
      try {
        const [evs, oc] = await Promise.all([fetchEvents(info.start, info.end), fetchOncallData(info.start, info.end)]);
        await loadCommentCounts(evs.map(e => e.id));
        success([...oc.weeks.map(oncallFc), ...oc.swaps.map(swapFc), ...evs.flatMap(toFcEvents)]);
      }
      catch (err) { console.error(err); failure(err); toast('Chyba načítání: ' + err.message); }
    },
    eventDidMount: info => {
      const r = info.event.extendedProps.row;
      if (r && state.commentCounts.get(r.id)) info.el.querySelector('.fc-event-title')?.insertAdjacentHTML('beforeend', ' ' + cmBadge(r.id));
      if (r) info.el.title = `${info.event.extendedProps.tech}: ${r.title}${r.location ? ' – ' + r.location : ''}${r.calendar_ids.length > 1 ? '\n(společně: ' + evNames(r) + ')' : ''}`;
    },
    eventClick: info => {
      info.jsEvent.preventDefault();
      if (info.event.extendedProps.oncall) { openOncall(); return; }
      if (info.event.extendedProps.vac) { showVacationView(); return; }
      showEventDetail(info.event.extendedProps.row);
    },
    navLinks: true,
    navLinkDayClick: date => { state.calDate = date; setCalView('day'); },
    select: info => {
      state.fc.unselect();
      openEventForm(null, { start: info.start, end: info.end, allDay: info.allDay });
    },
    eventDrop: info => saveMove(info),
    eventResize: info => saveMove(info),
    datesSet: () => updateCalTitle()
  });
  state.fc.render();
}

function setCalView(v) {
  state.cview = v;
  storeSet('cview', v);
  $$('#cal-toolbar [data-cview]').forEach(b => b.classList.toggle('active', b.dataset.cview === v));
  const day = v === 'day';
  $('#wk-toggle').classList.toggle('hidden', v !== 'week');
  $('#calendar').classList.toggle('hidden', day);
  $('#scheduler').classList.toggle('hidden', !day);
  if (day) { renderScheduler(); updateCalTitle(); return; }
  if (!state.fc) return;
  state.fc.setOption('weekends', v === 'week' ? state.showWeekend : true);
  state.fc.changeView(v === 'month' ? 'dayGridMonth' : 'timeGridWeek', state.calDate);
  state.fc.updateSize();
  state.fc.refetchEvents();
}

// ---- Malý měsíční kalendář v postranním panelu (jako v Teamupu) ----
function renderMiniCal() {
  const el = $('#mini-cal');
  if (!el || isMobile()) return;
  const sel = state.calDate || new Date();
  const m = state.miniMonth || new Date(sel.getFullYear(), sel.getMonth(), 1);
  state.miniMonth = m;
  const start = startOfWeek(m), today = new Date();
  // zvýraznit rozsah aktuálního pohledu
  let from = startOfDay(sel), to = addDays(from, 1);
  if (state.view === 'calendar' && state.cview === 'week') { from = startOfWeek(sel); to = addDays(from, 7); }
  if (state.view === 'calendar' && state.cview === 'month') { from = new Date(sel.getFullYear(), sel.getMonth(), 1); to = new Date(sel.getFullYear(), sel.getMonth() + 1, 1); }
  if (state.view === 'timeline') { from = state.tlStart; to = addDays(from, 7); }
  const days = [...Array(42)].map((_, i) => addDays(start, i));
  el.innerHTML = `
    <div class="mc-head">
      <button data-mc="-1" aria-label="Předchozí měsíc">‹</button>
      <span>${esc(m.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' }))}</span>
      <button data-mc="1" aria-label="Další měsíc">›</button>
    </div>
    <div class="mc-grid">
      ${['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'].map(d => `<span class="mc-dw">${d}</span>`).join('')}
      ${days.map(d => `<button class="mc-d${d.getMonth() !== m.getMonth() ? ' out' : ''}${sameDay(d, today) ? ' today' : ''}${d >= from && d < to ? ' inrange' : ''}" data-day="${toDateInput(d)}">${d.getDate()}</button>`).join('')}
    </div>`;
}
$('#mini-cal').addEventListener('click', e => {
  const nav = e.target.closest('[data-mc]');
  if (nav) { const m = state.miniMonth; state.miniMonth = new Date(m.getFullYear(), m.getMonth() + Number(nav.dataset.mc), 1); renderMiniCal(); return; }
  const b = e.target.closest('[data-day]');
  if (!b) return;
  const [y, mo, d] = b.dataset.day.split('-').map(Number);
  const date = new Date(y, mo - 1, d);
  state.calDate = date; state.tlStart = startOfWeek(date);
  state.miniMonth = new Date(y, mo - 1, 1);
  if (state.view === 'timeline') { renderTimeline(); renderMiniCal(); return; }
  if (state.cview === 'day') { renderScheduler(); updateCalTitle(); } else state.fc?.gotoDate(date);
});

function updateCalTitle() {
  renderMiniCal();
  if (state.cview === 'day') {
    const hol = holidayName(state.calDate);
    $('#cal-title').innerHTML = esc(state.calDate.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })) + (hol ? ` <span class="hol-title">${HOL_ICON}${esc(hol)}</span>` : '');
  } else if (state.fc) {
    const v = state.fc.view;
    $('#cal-title').textContent = state.cview === 'month'
      ? v.currentStart.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' })
      : `${isoWeek(v.currentStart)}. týden · ${v.title}`;
  }
}

function shiftCal(dir) {
  if (dir === 0) state.calDate = startOfDay(new Date());
  else if (state.cview === 'day') state.calDate = addDays(state.calDate, dir);
  else if (state.cview === 'week') state.calDate = addDays(state.calDate, 7 * dir);
  else { const d = new Date(state.calDate); d.setDate(1); d.setMonth(d.getMonth() + dir); state.calDate = d; }
  if (state.cview === 'day') { renderScheduler(); updateCalTitle(); }
  else state.fc?.gotoDate(state.calDate);
}
$('#wk-cb').checked = state.showWeekend;
$('#wk-cb').addEventListener('change', e => {
  state.showWeekend = e.target.checked;
  storeSet('showWeekend', state.showWeekend);
  state.fc?.setOption('weekends', state.showWeekend);
  updateCalTitle();
});
$('#cal-toolbar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.cview) setCalView(b.dataset.cview);
  if (b.dataset.shiftcal !== undefined) shiftCal(Number(b.dataset.shiftcal));
});

// ---- Den: sloupec pro každého technika (jako Teamup Scheduler) ----
const SCH = { from: 6, to: 21, hour: 52 };
async function renderScheduler() {
  const el = $('#scheduler');
  const day = startOfDay(state.calDate), next = addDays(day, 1);
  let events = [];
  try { events = await fetchEvents(day, next); } catch (err) { toast('Chyba načítání: ' + err.message); }
  const vacs = events.filter(isVacation);
  events = events.filter(e => !isVacation(e));
  await loadCommentCounts(events.map(e => e.id));
  const oc = effectiveOncall(await fetchOncallData(day, next), day);
  const cals = state.calendars.filter(c => c.active && !state.hidden.has(c.id));
  const H = SCH.hour, total = (SCH.to - SCH.from) * H;
  const toY = d => {
    const h = Math.max(SCH.from, Math.min(SCH.to, d.getHours() + d.getMinutes() / 60 + (d >= next ? 24 : 0) - (d < day ? 24 : 0)));
    return (h - SCH.from) * H;
  };

  const cols = cals.map(cal => {
    const evs = events.filter(e => e.calendar_ids.includes(cal.id));
    // akce mimo zobrazené hodiny (noc) jdou do horního řádku s časem
    const winStart = new Date(day); winStart.setHours(SCH.from, 0, 0, 0);
    const winEnd = new Date(day); winEnd.setHours(SCH.to, 0, 0, 0);
    const outside = e => !e.all_day && (new Date(e.end_at) <= winStart || new Date(e.start_at) >= winEnd);
    const allDay = evs.filter(e => e.all_day || outside(e));
    const timed = evs.filter(e => !e.all_day && !outside(e)).sort((a, b) => a.start_at.localeCompare(b.start_at) || b.end_at.localeCompare(a.end_at));
    // rozložení do pruhů: překrývající se akce vedle sebe
    const lanes = [], clusters = [];
    let cluster = null, clusterEnd = 0;
    for (const e of timed) {
      const s = new Date(e.start_at).getTime(), en = new Date(e.end_at).getTime();
      if (!cluster || s >= clusterEnd) { cluster = { items: [], lanes: 0 }; clusters.push(cluster); clusterEnd = 0; lanes.length = 0; }
      let lane = lanes.findIndex(end => end <= s);
      if (lane < 0) { lane = lanes.length; lanes.push(en); } else lanes[lane] = en;
      cluster.items.push({ e, lane }); cluster.lanes = Math.max(cluster.lanes, lanes.length);
      clusterEnd = Math.max(clusterEnd, en);
    }
    const blocks = clusters.flatMap(c => c.items.map(({ e, lane }) => {
      const s = new Date(e.start_at), en = new Date(e.end_at);
      const top = toY(s), h = Math.max(22, toY(en) - top - 2);
      const w = 100 / c.lanes;
      const col = absColor(e.kind) || cal.color;
      const cls = ['sch-ev', isAbsent(e.kind) ? 'volno' : '', isRez(e) ? 'rez' : '', e.kind === 'kancelar' ? 'kancl' : ''].join(' ');
      const team = e.calendar_ids.length > 1 ? `<span class="team">+ ${esc(evCals(e).filter(k => k.id !== cal.id).map(k => k.name).join(', '))}</span>` : '';
      return `<div class="${cls}" style="top:${top}px;height:${h}px;left:calc(${lane * w}% + 2px);width:calc(${w}% - 4px);--c:${esc(col)};color:${textOn(col)}" data-ev="${e.id}" role="button" tabindex="0" title="${esc(e.title + (e.location ? ' – ' + e.location : ''))}">
        <b>${esc(fmtTime(s))}${isRez(e) ? ' · REZERVACE' : ''}${e.kind === 'kancelar' ? ' · kancl' : ''}${isAbsent(e.kind) ? ' · ' + esc(ABSENCE[e.kind].prefix.replace(': ', '')) : ''}</b>
        <span class="t">${esc(e.title)} ${cmBadge(e.id)}</span>${e.location && e.kind === 'teren' ? `<span class="l">${esc(e.location)}</span>` : ''}${team}
      </div>`;
    })).join('');
    const isOc = oc && oc.ids.includes(cal.id);
    const v = vacs.find(e => e.calendar_ids.includes(cal.id) && vacCovers(e, day));
    const vacAd = v ? `<div class="sch-vac" data-vac role="button" tabindex="0" title="Rozpis dovolených">${VAC_ICON}Dovolená<small>${esc(vacRange(v))}</small></div>` : '';
    const ad = allDay.map(e => `<div class="sch-ad${isAbsent(e.kind) ? ' volno' : ''}${isRez(e) ? ' rez' : ''}" style="--c:${esc(absColor(e.kind) || cal.color)};color:${textOn(absColor(e.kind) || cal.color)}" data-ev="${e.id}" role="button" tabindex="0">${e.all_day ? '' : esc(`${fmtTime(new Date(e.start_at))}–${fmtTime(new Date(e.end_at))} `)}${esc((ABSENCE[e.kind]?.prefix || '') + e.title)}</div>`).join('');
    return { cal, blocks, vac: !!v, ad: (isOc ? `<div class="sch-oc" data-oncall role="button" tabindex="0">Pohotovost${oc.swaps.some(x => x.in_cal === cal.id) ? ' (záskok)' : ''}</div>` : '') + vacAd + ad };
  });

  const hours = [...Array(SCH.to - SCH.from)].map((_, i) => `<div class="sch-h" style="top:${i * H}px">${SCH.from + i}:00</div>`).join('');
  const lines = [...Array((SCH.to - SCH.from) * 2)].map((_, i) => `<div class="sch-line${i % 2 ? ' half' : ''}" style="top:${i * H / 2}px"></div>`).join('');
  const now = new Date();
  const nowLine = sameDay(now, day) && now.getHours() >= SCH.from && now.getHours() < SCH.to ? `<div class="sch-now" style="top:${toY(now)}px"></div>` : '';

  el.innerHTML = `
    <div class="sch-grid" style="--n:${cols.length}">
      <div class="sch-corner"></div>
      ${cols.map(c => `<div class="sch-head${c.vac ? ' vac' : ''}" style="--c:${esc(c.cal.color)}">${esc(c.cal.name)}</div>`).join('')}
      <div class="sch-gut-ad">celý den</div>
      ${cols.map(c => `<div class="sch-adcell${c.vac ? ' vac' : ''}">${c.ad}</div>`).join('')}
      <div class="sch-gut" style="height:${total}px">${hours}</div>
      ${cols.map(c => `<div class="sch-col${canEditCalendar(c.cal) ? ' can-add' : ''}${c.vac ? ' vac' : ''}${holidayName(day) ? ' hol' : ''}" data-cal="${c.cal.id}" style="height:${total}px">${lines}${nowLine}${c.blocks}</div>`).join('')}
    </div>` + (cols.length ? '' : '<p class="hint">Žádné viditelné podkalendáře.</p>');

  el.onclick = e => {
    if (e.target.closest('[data-oncall]')) { openOncall(); return; }
    if (e.target.closest('[data-vac]')) { showVacationView(); return; }
    const ev = e.target.closest('[data-ev]');
    if (ev) { const r = events.find(x => x.id === Number(ev.dataset.ev)); if (r) showEventDetail(r); return; }
    const col = e.target.closest('.sch-col.can-add');
    if (col) {
      const y = e.clientY - col.getBoundingClientRect().top;
      const h = SCH.from + Math.floor(y / (H / 2)) / 2;
      const start = new Date(day); start.setHours(Math.floor(h), (h % 1) * 60);
      openEventForm(null, { start, end: new Date(start.getTime() + 2 * 3600000), allDay: false, calendarId: Number(col.dataset.cal) });
    }
  };
  el.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-ev], [data-vac], [data-oncall]')) { e.preventDefault(); e.target.click(); } };
}

async function saveMove(info) {
  if (isReadOnly()) { info.revert(); toast('Bez signálu nejde akce přesouvat.'); return; }
  const ev = info.event;
  const end = ev.end || (ev.allDay ? addDays(ev.start, 1) : new Date(ev.start.getTime() + 3600000));
  const { error } = await sb.from('events').update({
    start_at: ev.start.toISOString(),
    end_at: end.toISOString(),
    all_day: ev.allDay
  }).eq('id', info.event.extendedProps.row.id);
  if (error) { info.revert(); toast('Nelze uložit: ' + error.message); return; }
  const row = info.event.extendedProps.row;
  const c = await findConflicts(row.calendar_ids, ev.start, end, row.id);
  if (c.length) toast('Pozor, kolize: ' + c.join('; '), 6000);
}

// Výchozí začátek nové akce: příští celá hodina, večer už až další den v 8:00
function defaultStart(day) {
  const now = new Date();
  if (!sameDay(day, now)) return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 8);
  const h = now.getHours() + 1;
  return h <= 18 ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), h) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8);
}

$('#new-event-btn').addEventListener('click', () => {
  const start = defaultStart(new Date());
  openEventForm(null, { start, end: new Date(start.getTime() + 2 * 3600000), allDay: false });
});

/* ---------------- Pohled Technici (týden × podkalendáře) ---------------- */
$('#tl-prev').addEventListener('click', () => { state.tlStart = addDays(state.tlStart, -7); renderTimeline(); });
$('#tl-next').addEventListener('click', () => { state.tlStart = addDays(state.tlStart, 7); renderTimeline(); });
$('#tl-today').addEventListener('click', () => { state.tlStart = startOfWeek(new Date()); renderTimeline(); });

async function renderTimeline() {
  const from = state.tlStart;
  const to = addDays(from, 7);
  const days = [...Array(7)].map((_, i) => addDays(from, i));
  const today = new Date();
  $('#tl-title').textContent = `${isoWeek(from)}. týden · ${from.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' })} – ${addDays(to, -1).toLocaleDateString('cs-CZ')}`;
  renderMiniCal();

  let events = [];
  try { events = await fetchEvents(from, to); }
  catch (err) { toast('Chyba načítání: ' + err.message); }
  const vacs = events.filter(isVacation);
  events = events.filter(e => !isVacation(e));
  const ocData = await fetchOncallData(from, to);
  const oc = oncallFor(ocData.weeks, from);

  const cals = state.calendars.filter(c => c.active && !state.hidden.has(c.id));
  const head = `<tr><th style="width:150px"></th>${days.map(d =>
    `<th class="${sameDay(d, today) ? 'today' : ''}${holidayName(d) ? ' hol' : ''}" ${holidayName(d) ? `title="Státní svátek: ${esc(holidayName(d))}"` : ''}>${esc(d.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }))}${holidayName(d) ? `<small class="hol-th">${esc(holidayShort(d))}</small>` : ''}</th>`).join('')}</tr>`;

  const rows = cals.map(cal => {
    const canAdd = canEditCalendar(cal);
    const cells = days.map(day => {
      const dayStart = day, dayEnd = addDays(day, 1);
      const evs = events.filter(e => e.calendar_ids.includes(cal.id) && new Date(e.start_at) < dayEnd && new Date(e.end_at) > dayStart);
      const items = evs.map(e => {
        const s = new Date(e.start_at);
        const pre = kindPrefix(e.kind);
        const label = e.all_day ? pre + e.title : `${sameDay(s, day) ? fmtTime(s) : '…'} ${pre}${e.title}`;
        const col = absColor(e.kind) || cal.color;
        const team = e.calendar_ids.length > 1 ? ' (' + evNames(e) + ')' : '';
        return `<button class="tl-ev${e.calendar_ids.length > 1 ? ' multi' : ''}${isAbsent(e.kind) ? ' volno' : ''}${isRez(e) ? ' rez' : ''}" style="--c:${esc(col)};background:${esc(col)};color:${textOn(col)}" data-ev="${e.id}" title="${esc(e.title + team + (e.location ? ' – ' + e.location : ''))}">${esc(label)}</button>`;
      }).join('');
      const v = vacs.find(e => e.calendar_ids.includes(cal.id) && vacCovers(e, day));
      const vb = v ? `<button class="tl-vac" data-vac title="Dovolená ${esc(vacRange(v))} – rozpis dovolených">${VAC_ICON}dovolená</button>` : '';
      return `<td class="cell ${canAdd ? 'can-add' : ''} ${sameDay(day, today) ? 'today' : ''}${v ? ' vac' : ''}${holidayName(day) ? ' hol' : ''}" data-cal="${cal.id}" data-day="${toDateInput(day)}">${vb}${items}</td>`;
    }).join('');
    const onc = oc && oc.cal_ids.includes(cal.id) ? '<span class="oc-badge" title="Tento týden má pohotovost">P</span>' : '';
    return `<tr><td class="row-head"><span class="swatch" style="background:${esc(cal.color)}"></span> ${esc(cal.name)} ${onc}</td>${cells}</tr>`;
  }).join('');
  const ocCells = days.map(d => {
    const e = effectiveOncall(ocData, d);
    if (!e) return `<td class="oc-edit"><span class="hint">neurčeno</span></td>`;
    return `<td class="${e.swaps.length ? 'swap' : ''} oc-edit" title="${esc(e.swaps.map(swapText).join(', '))}">${esc(namesOf(e.ids))}${e.swaps.length ? '<small>záskok</small>' : ''}</td>`;
  }).join('');
  const ocRow = `<tr class="oc-row"><td class="row-head oc-edit">Pohotovost <span class="hint">· ${isAdmin() ? 'upravit' : 'rozpis'}</span></td>${ocCells}</tr>`;

  const table = $('#timeline');
  table.innerHTML = head + ocRow + (rows || `<tr><td colspan="8" class="hint">Žádné viditelné podkalendáře.</td></tr>`);
  $$('.oc-edit', table).forEach(td => td.addEventListener('click', openOncall));
  $$('.tl-vac', table).forEach(b => b.addEventListener('click', e => { e.stopPropagation(); showVacationView(); }));

  $$('.tl-ev', table).forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const row = events.find(x => x.id === Number(b.dataset.ev));
    if (row) showEventDetail(row);
  }));
  $$('td.cell.can-add', table).forEach(td => td.addEventListener('click', () => {
    const [y, m, d] = td.dataset.day.split('-').map(Number);
    const start = new Date(y, m - 1, d, 8, 0);
    openEventForm(null, { start, end: new Date(y, m - 1, d, 10, 0), allDay: false, calendarId: Number(td.dataset.cal) });
  }));
}


/* =====================================================================
   MOBILNÍ ROZHRANÍ – agenda, technici, spodní navigace
   ===================================================================== */
const ICON = {
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  nav: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l18-8-8 18-2-8-8-2z"/></svg>',
  phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"/></svg>',
  ticket: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>',
  office: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M10 21v-4h4v4"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-3-6z"/></svg>',
  med: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/></svg>'
};

function plural(n, one, few, many) { return n === 1 ? one : (n >= 2 && n <= 4 ? few : many); }
function akci(n) { return `${n} ${plural(n, 'akce', 'akce', 'akcí')}`; }
function firstName() { return (state.profile?.full_name || state.profile?.email || '').split(/[\s@]/)[0]; }
function greet() { const h = new Date().getHours(); return h < 10 ? 'Dobré ráno' : h < 18 ? 'Dobrý den' : 'Dobrý večer'; }
function isMine(e) { return evCals(e).some(c => c.owner_id === state.user.id); }
function eventsOnDay(events, d) { const n = addDays(d, 1); return events.filter(e => new Date(e.start_at) < n && new Date(e.end_at) > d); }
function sortEvents(evs) { return [...evs].sort((a, b) => (b.all_day - a.all_day) || a.start_at.localeCompare(b.start_at)); }

async function loadWeek() {
  const wk = startOfWeek(state.selDay);
  let events = [];
  try { events = await fetchEvents(wk, addDays(wk, 7)); }
  catch (err) { toast('Chyba načítání: ' + err.message); }
  const vac = events.filter(isVacation);          // dovolené se ukazují nahoře, ne v seznamu akcí
  events = events.filter(e => !isVacation(e));
  if (state.onlyMine) events = events.filter(isMine);
  await loadCommentCounts(events.map(e => e.id));
  const ocData = await fetchOncallData(wk, addDays(wk, 7));
  const oncall = effectiveOncall(ocData, state.selDay);
  return { wk, days: [...Array(7)].map((_, i) => addDays(wk, i)), events, oncall, vac };
}

function headerHtml(days, events, title, sub, oncall, vacHtml = '') {
  const today = new Date();
  const strip = days.map(d => {
    const n = eventsOnDay(events, d).length;
    const hol = holidayName(d);
    return `<button class="day-chip${sameDay(d, state.selDay) ? ' sel' : ''}${sameDay(d, today) ? ' today' : ''}${hol ? ' hol' : ''}" data-day="${toDateInput(d)}" aria-label="${esc(d.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' }))}${hol ? ', svátek: ' + esc(hol) : ''}, ${akci(n)}">
      <span class="dw">${esc(d.toLocaleDateString('cs-CZ', { weekday: 'short' }))}</span>
      <span class="dn">${d.getDate()}</span>
      <span class="dots">${'<i></i>'.repeat(Math.min(n, 3))}</span>
    </button>`;
  }).join('');
  const month = state.selDay.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
  return `
    <section class="hello">
      <p class="hello-small">${esc(greet())}, ${esc(firstName())}</p>
      <h2>${esc(title)}</h2>
      <p class="hello-sub">${esc(sub)}</p>
      ${holHtml(days)}
      ${oncall ? `<button class="oc-chip${oncall.ids.some(id => calById(id)?.owner_id === state.user.id) ? ' me' : ''}" data-oncall aria-label="Pohotovost: ${esc(namesOf(oncall.ids))} – zobrazit rozpis">${ICON.bell}Pohotovost: ${esc(namesOf(oncall.ids))}${oncall.swaps.length ? ' · záskok' : ''}<span class="oc-more">›</span></button>` : ''}
      ${vacHtml}
    </section>
    <section class="week-card">
      <div class="week-nav">
        <button class="round" data-shift="-7" aria-label="Předchozí týden">‹</button>
        <span class="month">${esc(month)}</span>
        <button class="pill" data-today>Dnes</button>
        <button class="round" data-shift="7" aria-label="Další týden">›</button>
      </div>
      <div class="day-strip">${strip}</div>
    </section>`;
}

// Štítek svátku nahoře: v režimu Den pro vybraný den, v režimu Týden všechny svátky týdne
function holHtml(days) {
  const list = (state.view === 'calendar' && state.agendaMode === 'week') ? days : [state.selDay];
  const hs = list.map(d => [d, holidayName(d)]).filter(x => x[1]);
  if (!hs.length) return '';
  const txt = hs.map(([d, n]) => list.length > 1 ? `${d.toLocaleDateString('cs-CZ', { weekday: 'short' })} ${dm(d)} ${n}` : n).join(' · ');
  return `<p class="hol-chip">${HOL_ICON}<span>Státní svátek: ${esc(txt)}</span></p>`;
}

function bindHeader(el, rerender) {
  $$('.day-chip', el).forEach(b => b.addEventListener('click', () => {
    const [y, m, d] = b.dataset.day.split('-').map(Number);
    state.selDay = new Date(y, m - 1, d);
    if (state.agendaMode === 'week' && state.view === 'calendar') {
      rerender().then(() => document.getElementById('day-' + b.dataset.day)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } else rerender();
  }));
  $$('[data-shift]', el).forEach(b => b.addEventListener('click', () => { state.selDay = addDays(state.selDay, Number(b.dataset.shift)); rerender(); }));
  $('[data-today]', el)?.addEventListener('click', () => { state.selDay = startOfDay(new Date()); rerender(); });
  el._rerender = rerender;
  if (el._bound) return; // posluchače na kontejneru jen jednou (obsah se překresluje)
  el._bound = true;
  // Otevření detailu akce / rozpisu pohotovostí
  el.addEventListener('click', e => {
    if (e.target.closest('[data-oncall]')) { e.stopPropagation(); showOncallView(); return; }
    if (e.target.closest('[data-vac]')) { e.stopPropagation(); showVacationView(); return; }
    if (e.target.closest('a')) return;
    const card = e.target.closest('[data-ev]');
    if (card) { const row = el._events.find(x => x.id === Number(card.dataset.ev)); if (row) showEventDetail(row); }
  });
  el.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-ev]')) { e.preventDefault(); e.target.click(); }
  });
}

// Swipe vlevo/vpravo = další/předchozí den (na pruhu dnů = týden). Reaguje i na krátké rychlé švihnutí.
// Swipe do stran = předchozí / další den (týden) – kdekoliv na obrazovce mobilu,
// mimo otevřené okno, panely, pole formulářů a prvky, které se samy posouvají do stran.
function swipeTarget(t) {
  if (!isMobile() || !state.user || $('#app-screen').classList.contains('hidden')) return null;
  if (!$('#modal-backdrop').classList.contains('hidden') || $('#sidebar').classList.contains('open') || !$('#user-dropdown').classList.contains('hidden')) return null;
  if (t.closest('input, textarea, select, #bottom-nav, .update-bar, .modal')) return null;
  for (let n = t; n && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return null;
  }
  const el = state.view === 'timeline' ? $('#tl-mobile') : $('#agenda');
  return el?._rerender ? el : null;
}
(function bindGlobalSwipe() {
  let x0 = null, y0 = null, t0 = 0, dir = null, week = false, el = null;
  document.addEventListener('touchstart', e => {
    x0 = null;
    if (e.touches.length !== 1) return;
    el = swipeTarget(e.target);
    if (!el) return;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now(); dir = null;
    week = !!e.target.closest('.week-card');
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (x0 === null) return;
    const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
    if (!dir && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0, dt = Math.max(Date.now() - t0, 1);
    x0 = null;
    const horizontal = dir === 'h' && Math.abs(dx) > Math.abs(dy) * 1.2;
    const fast = Math.abs(dx) / dt > 0.35 && Math.abs(dx) > 25;
    if (!horizontal || !(Math.abs(dx) > 45 || fast)) return;
    const step = (week || (state.view === 'calendar' && state.agendaMode === 'week')) ? 7 : 1;
    state.selDay = addDays(state.selDay, dx < 0 ? step : -step);
    el._rerender();
  }, { passive: true });
  document.addEventListener('touchcancel', () => { x0 = null; }, { passive: true });
})();

function evCard(e, day) {
  const cals = evCals(e);
  const c = evColor(e);
  const s = new Date(e.start_at), en = new Date(e.end_at), now = new Date();
  const live = !e.all_day && now >= s && now < en;
  const past = en < now;
  const time = e.all_day
    ? '<b>Celý</b><span>den</span>'
    : `<b>${sameDay(s, day) ? fmtTime(s) : '…'}</b><span>${sameDay(en, day) ? fmtTime(en) : '…'}</span>`;
  const q = encodeURIComponent(e.location || '');
  const acts = [
    e.location && e.kind === 'teren' && navLink(e, `<a class="qa" %ATTR% aria-label="Navigovat na ${esc(e.location)}">${ICON.nav}</a>`),
    e.contact_phone && `<a class="qa" href="${esc(telHref(e.contact_phone))}" aria-label="Volat ${esc(e.contact_phone)}">${ICON.phone}</a>`
  ].filter(Boolean).join('');
  const kindTag = e.kind === 'kancelar' ? `<span class="tag kind">${ICON.office}Kancelář</span>`
    : e.kind === 'volno' ? `<span class="tag kind">${ICON.sun}Volno</span>`
    : e.kind === 'lekar' ? `<span class="tag kind lekar">${ICON.med}Lékař / nemoc</span>` : '';
  const rezTag = isRez(e) ? '<span class="tag rez">Rezervace · zatím nedomluveno</span>' : '';
  return `<div class="ev-card${past ? ' past' : ''}${live ? ' live' : ''}${isRez(e) ? ' rez' : ''} k-${esc(e.kind || 'teren')}" style="--c:${esc(c)}" role="button" tabindex="0" data-ev="${e.id}">
    <div class="ev-time">${time}</div>
    <div class="ev-body">
      ${live ? '<span class="live-badge"><i></i>Právě probíhá</span>' : ''}
      <div class="ev-title">${esc(e.title)} ${cmBadge(e.id)}</div>
      ${e.location ? `<div class="ev-meta">${ICON.pin}<span>${esc(e.location)}</span></div>` : ''}
      <div class="ev-tags">${rezTag}${kindTag}${cals.map(k => `<span class="tag cal" style="--c:${esc(k.color)}">${esc(k.name)}</span>`).join('')}${e.ticket_ref ? `<span class="tag">${ICON.ticket}${esc(e.ticket_ref)}</span>` : ''}</div>
    </div>
    ${acts ? `<div class="ev-acts">${acts}</div>` : ''}
  </div>`;
}

function emptyState(text) {
  return `<div class="empty"><img src="${$('#login-screen .watermark')?.getAttribute('src') || 'img/sup.svg'}" alt=""><p>${esc(text)}</p></div>`;
}

async function renderAgenda() {
  const el = $('#agenda');
  const { days, events, oncall, vac } = await loadWeek();
  el._events = events;
  const sel = state.selDay, today = new Date();
  const vacHtml = state.agendaMode === 'day' ? vacChip(vac.filter(e => vacCovers(e, sel)), 'Dovolená') : vacChip(vac, 'Dovolená v týdnu');
  const dayEvs = sortEvents(eventsOnDay(events, sel));
  let title, sub;
  if (state.agendaMode === 'day') {
    title = sameDay(sel, today) ? 'Dnes' : sameDay(sel, addDays(today, 1)) ? 'Zítra' : sel.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' });
    const first = dayEvs.find(e => !e.all_day && new Date(e.start_at) >= startOfDay(sel));
    sub = dayEvs.length ? akci(dayEvs.length) + (first ? ` · první v ${fmtTime(new Date(first.start_at))}` : '') : 'Nic v plánu';
  } else {
    title = 'Týden ' + days[0].toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' }) + ' – ' + days[6].toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' });
    sub = akci(events.length) + ' v týdnu';
  }
  const list = state.agendaMode === 'day'
    ? (dayEvs.length ? dayEvs.map(e => evCard(e, sel)).join('') : emptyState(holidayName(sel) ? `Státní svátek – ${holidayName(sel)}.` : sameDay(sel, today) ? 'Dnes nic. Užij si klid!' : 'Volný den, nic naplánováno.'))
    : days.map(d => {
        const evs = sortEvents(eventsOnDay(events, d));
        const hol = holidayName(d);
        return `<h3 class="day-head${sameDay(d, today) ? ' today' : ''}${hol ? ' hol' : ''}" id="day-${toDateInput(d)}">${esc(d.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' }))}${hol ? `<span class="hol-tag">${esc(holidayShort(d))}</span>` : ''}<small>${evs.length ? akci(evs.length) : 'volno'}</small></h3>`
          + evs.map(e => evCard(e, d)).join('');
      }).join('');

  el.innerHTML = headerHtml(days, events, title, sub, oncall, vacHtml) + `
    <div class="seg-row">
      <div class="seg" role="group" aria-label="Rozsah">
        <button data-mode="day" class="${state.agendaMode === 'day' ? 'on' : ''}" aria-pressed="${state.agendaMode === 'day'}">Den</button>
        <button data-mode="week" class="${state.agendaMode === 'week' ? 'on' : ''}" aria-pressed="${state.agendaMode === 'week'}">Týden</button>
      </div>
      <button class="chip-toggle${state.onlyMine ? ' on' : ''}" data-mine aria-pressed="${state.onlyMine}">Jen moje</button>
    </div>
    <div id="push-hint"></div>
    <div class="ev-list swipe">${list}</div>`;
  bindHeader(el, renderAgenda);
  updateTodayFab();
  showPushHint();
  $$('[data-mode]', el).forEach(b => b.addEventListener('click', () => { state.agendaMode = b.dataset.mode; storeSet('agendaMode', state.agendaMode); renderAgenda(); }));
  $('[data-mine]', el).addEventListener('click', () => { state.onlyMine = !state.onlyMine; storeSet('onlyMine', state.onlyMine); renderAgenda(); });
}

// Jednorázová výzva k zapnutí upozornění (jen v nainstalované aplikaci, kde to jde)
async function showPushHint() {
  const box = $('#push-hint');
  if (!box || storeGet('pushHintDismissed', false) || await pushStatus() !== 'off') return;
  box.innerHTML = `<div class="push-card">${ICON.bell}<div><b>Chcete vědět o nových akcích?</b><small>Pošleme upozornění, když vám někdo akci přidá nebo změní.</small></div>
    <button class="pill-btn" data-push-on>Zapnout</button><button class="x" data-push-x aria-label="Zavřít">×</button></div>`;
  $('[data-push-on]', box).addEventListener('click', async () => {
    try { await enablePush(); toast('Upozornění zapnuta'); box.innerHTML = ''; } catch (err) { toast(err.message, 5000); }
  });
  $('[data-push-x]', box).addEventListener('click', () => { storeSet('pushHintDismissed', true); box.innerHTML = ''; });
}

async function renderTimelineMobile() {
  const el = $('#tl-mobile');
  const { days, events, oncall, vac } = await loadWeek();
  el._events = events;
  const sel = state.selDay;
  const dayEvs = eventsOnDay(events, sel);
  const dayVac = vac.filter(e => vacCovers(e, sel));
  const cals = state.calendars.filter(c => c.active && !state.hidden.has(c.id));
  const busy = cals.filter(c => dayEvs.some(e => e.kind === 'teren' && e.calendar_ids.includes(c.id))).length;
  const office = cals.filter(c => dayEvs.some(e => e.kind === 'kancelar' && e.calendar_ids.includes(c.id))).length;
  const title = sel.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' });
  const cards = cals.map(cal => {
    const evs = sortEvents(dayEvs.filter(e => e.calendar_ids.includes(cal.id)));
    const owner = state.profiles.find(p => p.id === cal.owner_id);
    const isOc = oncall && oncall.ids.includes(cal.id);
    const off = evs.find(e => isAbsent(e.kind) && e.all_day);
    const v = dayVac.find(e => e.calendar_ids.includes(cal.id));
    const status = v ? `Dovolená${sameDay(vacLast(v), sel) ? ' – poslední den' : ' do ' + dm(vacLast(v))}` : off ? KINDS[off.kind].label : evs.length ? akci(evs.length) : 'Nic naplánováno';
    return `<div class="tech-card${v ? ' vac' : ''}" style="--c:${esc(cal.color)}">
      <div class="tech-head">
        <span class="avatar" style="color:${textOn(cal.color)}">${esc(initials(cal.name))}</span>
        <div class="tech-name"><b>${esc(cal.name)}${isOc ? ` <button class="oc-mini" data-oncall>${ICON.bell}pohotovost</button>` : ''}${v ? ` <button class="vac-mini" data-vac>${VAC_ICON}dovolená</button>` : ''}</b><small>${esc(status)}</small></div>
        ${owner?.phone ? `<a class="qa" href="${esc(telHref(owner.phone))}" aria-label="Volat ${esc(cal.name)}">${ICON.phone}</a>` : ''}
        ${canEditCalendar(cal) ? `<button class="qa add" data-add-cal="${cal.id}" aria-label="Přidat akci pro ${esc(cal.name)}">${ICON.plus}</button>` : ''}
      </div>
      ${evs.map(e => {
        const s = new Date(e.start_at);
        const t = e.all_day ? 'celý den' : (sameDay(s, sel) ? fmtTime(s) : '…');
        const team = e.calendar_ids.length > 1 ? ` <small>· s ${esc(evCals(e).filter(k => k.id !== cal.id).map(k => k.name).join(', '))}</small>` : '';
        const kind = (isRez(e) ? '<b class="k rz">rezervace</b> ' : '') + (e.kind === 'kancelar' ? '<b class="k">kancl</b> ' : e.kind === 'lekar' ? '<b class="k">lékař</b> ' : e.kind === 'volno' ? '<b class="k">volno</b> ' : '');
        return `<div class="mini-ev k-${esc(e.kind || 'teren')}${isRez(e) ? ' rez' : ''}" role="button" tabindex="0" data-ev="${e.id}"><span class="t">${esc(t)}</span><span class="n">${kind}${esc(e.title)}${e.location && e.kind === 'teren' ? ` <small>· ${esc(e.location)}</small>` : ''}${team}</span></div>`;
      }).join('')}
    </div>`;
  }).join('') || emptyState('Žádné viditelné podkalendáře.');
  const nVac = cals.filter(c => dayVac.some(e => e.calendar_ids.includes(c.id))).length;
  el.innerHTML = headerHtml(days, events, title, `V terénu ${busy} · v kanclu ${office}${nVac ? ` · na dovolené ${nVac}` : ''} · z ${cals.length}`, oncall, vacChip(dayVac, 'Dovolená')) + `<div class="tech-list swipe">${cards}</div>`;
  bindHeader(el, renderTimelineMobile);
  updateTodayFab();
  $$('[data-add-cal]', el).forEach(b => b.addEventListener('click', ev => {
    ev.stopPropagation();
    const d = state.selDay;
    openEventForm(null, { start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8), end: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10), allDay: false, calendarId: Number(b.dataset.addCal) });
  }));
}

// Spodní navigace
$('#bottom-nav').addEventListener('click', e => {
  const b = e.target.closest('[data-nav]');
  if (!b) return;
  const nav = b.dataset.nav;
  if (nav === 'calendar' || nav === 'timeline') { closeSheets(); setView(nav); return; }
  if (nav === 'add') {
    closeSheets();
    if (!canCreateEvents()) { toast('Nemáte oprávnění přidávat akce.'); return; }
    const start = defaultStart(state.selDay);
    openEventForm(null, { start, end: new Date(start.getTime() + 2 * 3600000), allDay: false });
    return;
  }
  if (nav === 'filter') { closeUserMenu(); $('#sidebar').classList.toggle('open'); syncBackdrop(); return; }
  if (nav === 'more') {
    $('#sidebar').classList.remove('open');
    const dd = $('#user-dropdown');
    dd.classList.toggle('hidden');
    syncBackdrop();
  }
});

/* ---------------- Modální okno ---------------- */
function openModal(html) {
  $('#modal').innerHTML = html;
  $('#modal-backdrop').classList.remove('hidden');
  // Na telefonu nic neoznačovat (jinak vyskočí klávesnice), na počítači první pole – nikdy ne komentář
  const modal = $('#modal');
  if (matchMedia('(pointer: coarse)').matches) { modal.setAttribute('tabindex', '-1'); modal.focus({ preventScroll: true }); return; }
  const first = $('#modal input, #modal select, #modal textarea:not(#cm-text), #modal button');
  if (first) first.focus();
}
function closeModal(force) { if (state.modalLocked && force !== true) return; state.modalLocked = false; $('#modal-backdrop').classList.add('hidden'); $('#modal').innerHTML = ''; $('#modal').classList.remove('wide'); state.openEventId = null; }
$('#modal-backdrop').addEventListener('click', e => { if (e.target.id === 'modal-backdrop') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

/* ---------------- Navigace: každý technik si jednou zvolí svou aplikaci ---------------- */
const isApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
const NAV_APPS = {
  google: { label: 'Google Mapy', url: (q, c) => `https://www.google.com/maps/dir/?api=1&destination=${c ? `${c.lat},${c.lon}` : q}` },
  waze: { label: 'Waze', url: (q, c) => c ? `https://waze.com/ul?ll=${c.lat},${c.lon}&navigate=yes` : `https://waze.com/ul?q=${q}&navigate=yes` },
  mapy: { label: 'Mapy.com', url: (q, c) => c ? `https://mapy.com/fnc/v1/route?mapset=traffic&end=${c.lon},${c.lat}&routeType=car_fast_traffic` : `https://mapy.com/fnc/v1/search?query=${q}` },
  apple: { label: 'Apple Mapy', url: (q, c) => `https://maps.apple.com/?daddr=${c ? `${c.lat},${c.lon}` : q}&dirflg=d`, appleOnly: true }
};
function navOptions() { return Object.entries(NAV_APPS).filter(([, a]) => !a.appleOnly || isApple); }

// Úprava adresy pro navigace: „Hlinsko, Poličská 1545 okr. Chrudim“ → „Poličská 1545, Hlinsko“
function normalizeAddress(a) {
  let s = String(a || '')
    .replace(/\([^)]*\)/g, ' ')                                    // poznámky v závorkách
    .replace(/,?\s*\b(okr\.|okres)\s*[^,]*/gi, ' ')                 // okr. Chrudim / okres Chrudim
    .replace(/\bPSČ\b:?/gi, ' ')
    .replace(/\bč\.\s?p\.\s?/gi, '')
    .replace(/\bn\.\s?L\./g, 'nad Labem').replace(/\bn\.\s?Orl\./g, 'nad Orlicí').replace(/\bn\.\s?Metují\b/g, 'nad Metují')
    .replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/,+/g, ',').trim().replace(/^,|,$/g, '').trim();
  const parts = s.split(',').map(x => x.trim()).filter(Boolean);
  // „Obec, Ulice číslo“ → „Ulice číslo, Obec“ (navigace hledají lépe ulici napřed)
  const isTown = x => !/\d/.test(x) || /^\D+ \d{1,2}$/.test(x);          // „Hlinsko“, „Praha 4“
  if (parts.length === 2 && isTown(parts[0]) && /\d/.test(parts[1]) && !isTown(parts[1])) s = `${parts[1]}, ${parts[0]}`;
  else s = parts.join(', ');
  return s;
}
function evCoords(row) { return row && row.lat != null && row.lon != null ? { lat: row.lat, lon: row.lon } : null; }
function navUrl(appKey, row) { return NAV_APPS[appKey].url(encodeURIComponent(normalizeAddress(row.location)), evCoords(row)); }

// Vytvoří odkaz: když má technik aplikaci vybranou, vede rovnou do ní; jinak se poprvé zeptá
function navLink(row, html) {
  const app = state.profile?.nav_app;
  const attr = `href="${esc(NAV_APPS[app] ? navUrl(app, row) : '#')}" target="_blank" rel="noopener" data-navq="${row.id ?? ''}"`;
  navRows.set(String(row.id ?? ''), row);
  return html.replace('%ATTR%', attr);
}
const navRows = new Map();

// ---- Geokódování adresy (Mapy.com) – volitelné, pokud je v config.js MAPY_API_KEY ----
async function geocode(address) {
  if (!CFG.MAPY_API_KEY || !address) return null;
  const q = normalizeAddress(address);
  try {
    const r = await fetch(`https://api.mapy.com/v1/geocode?lang=cs&limit=1&type=regional.address&type=regional.street&type=regional.municipality&type=poi&query=${encodeURIComponent(q)}&apikey=${encodeURIComponent(CFG.MAPY_API_KEY)}`);
    if (!r.ok) return null;
    const it = (await r.json()).items?.[0];
    return it ? { lat: it.position.lat, lon: it.position.lon, label: [it.name, it.location].filter(Boolean).join(', ') } : null;
  } catch { return null; }
}

document.addEventListener('click', e => {
  const a = e.target.closest('a[data-navq]');
  if (!a || NAV_APPS[state.profile?.nav_app]) return;
  e.preventDefault(); e.stopPropagation();
  const row = navRows.get(a.dataset.navq);
  if (row) chooseNavApp(row);
}, true);

async function saveNavApp(key) {
  const { error } = await sb.from('profiles').update({ nav_app: key }).eq('id', state.user.id);
  if (error) { toast('Nepodařilo se uložit: ' + error.message); return false; }
  state.profile.nav_app = key;
  return true;
}
function chooseNavApp(row) {
  openModal(`
    <h2>${ICON.nav} Čím navigujete?</h2>
    <p class="hint">Vyberte aplikaci jednou – příště se otevře rovnou. Změnit ji jde kdykoli v Profilu.</p>
    <div class="nav-choose">${navOptions().map(([k, a]) => `<button data-app="${k}"><span class="nav-ic nav-${k}"></span>${esc(a.label)}</button>`).join('')}</div>
    <div class="actions"><button id="nav-cancel">Zrušit</button></div>`);
  $('#nav-cancel').addEventListener('click', closeModal);
  $$('.nav-choose [data-app]').forEach(b => b.addEventListener('click', async () => {
    const k = b.dataset.app;
    const url = navUrl(k, row);
    closeModal();
    window.open(url, '_blank', 'noopener');   // otevřít hned (v rámci kliknutí), uložit na pozadí
    if (await saveNavApp(k)) { toast(`Navigace: ${NAV_APPS[k].label}`); refreshEvents(); }
  }));
}

/* ---------------- Komentáře k akcím ---------------- */
const REACTIONS = ['😂', '💙', '😢', '🤬', '💎'];
function reactionsHtml(cid, rx) {
  const mine = rx.filter(r => r.comment_id === cid);
  const pills = REACTIONS.map(em => {
    const who = mine.filter(r => r.emoji === em);
    if (!who.length) return '';
    const me = who.some(r => r.user_id === state.user.id);
    const names = who.map(r => r.user_id === state.user.id ? 'Vy' : (profileName(r.user_id) || '?')).join(', ');
    return `<button type="button" class="rx${me ? ' me' : ''}" data-rx="${em}" title="${esc(names)}" aria-label="${em} ${who.length}: ${esc(names)}" aria-pressed="${me}">${em}<span>${who.length}</span></button>`;
  }).join('');
  return `<div class="rx-row" data-cid="${cid}">${pills}<span class="rx-pick"><button type="button" class="rx-add" data-rx-open aria-label="Přidat reakci">☺<small>+</small></button><span class="rx-menu">${REACTIONS.map(em => { const sel = mine.some(r => r.user_id === state.user.id && r.emoji === em); return `<button type="button" data-rx="${em}" class="${sel ? 'sel' : ''}" aria-pressed="${sel}" aria-label="${sel ? 'Zrušit reakci' : 'Reagovat'} ${em}">${em}</button>`; }).join('')}</span></span></div>`;
}
function fmtAgo(d) {
  const diff = (Date.now() - d.getTime()) / 60000;
  if (diff < 1) return 'právě teď';
  if (diff < 60) return `před ${Math.floor(diff)} min`;
  if (sameDay(d, new Date())) return `dnes ${fmtTime(d)}`;
  if (sameDay(d, addDays(new Date(), -1))) return `včera ${fmtTime(d)}`;
  return `${d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' })} ${fmtTime(d)}`;
}
async function loadComments(eventId) {
  const list = $('#cm-list');
  if (!list) return;
  const offlineMsg = () => { list.innerHTML = '<p class="hint">Komentáře jsou k dispozici jen se signálem.</p>'; };
  if (state.cacheMode || !navigator.onLine) { offlineMsg(); return; }
  const { data, error } = await sb.from('event_comments').select('*').eq('event_id', eventId).order('created_at');
  if (state.openEventId !== eventId || !$('#cm-list')) return;
  if (error && isNetErr(error)) { setOffline(true); offlineMsg(); return; }
  if (error) { list.innerHTML = `<p class="msg">${esc(error.message)}</p>`; return; }
  const rx = data.length ? ((await sb.from('comment_reactions').select('*').in('comment_id', data.map(c => c.id))).data || []) : [];
  if (state.openEventId !== eventId || !$('#cm-list')) return;
  $('#cm-count').textContent = data.length ? `(${data.length})` : '';
  list.innerHTML = data.length ? data.map(c => {
    const mine = c.user_id === state.user.id;
    const name = profileName(c.user_id) || 'Neznámý';
    return `<div class="cm${mine ? ' mine' : ''}">
      <span class="cm-av" aria-hidden="true">${esc(initials(name))}</span>
      <div class="cm-bubble">
        <div class="cm-meta"><b>${esc(name)}</b> · ${esc(fmtAgo(new Date(c.created_at)))}${mine || isAdmin() ? ` <button class="cm-del" data-del="${c.id}" aria-label="Smazat komentář">smazat</button>` : ''}</div>
        <div class="cm-body">${esc(c.body)}</div>
        ${reactionsHtml(c.id, rx)}
      </div>
    </div>`;
  }).join('') : '<p class="hint">Zatím žádné komentáře.</p>';
  // Reakce: klepnutí na emoji přidá / odebere moji reakci, ☺+ otevře výběr
  list.onclick = async e => {
    const pick = e.target.closest('[data-rx-open]');
    if (pick) { pick.parentElement.classList.toggle('open'); return; }
    const b = e.target.closest('[data-rx]');
    if (!b) return;
    const cid = Number(b.closest('[data-cid]').dataset.cid), emoji = b.dataset.rx;
    // jeden člověk = jedna reakce: stejné emoji ji zruší, jiné ji vymění
    const mineNow = rx.find(r => r.comment_id === cid && r.user_id === state.user.id);
    if (mineNow) {
      const del = await sb.from('comment_reactions').delete().eq('comment_id', cid).eq('user_id', state.user.id);
      if (del.error) { toast(del.error.message); return; }
    }
    if (!mineNow || mineNow.emoji !== emoji) {
      const ins = await sb.from('comment_reactions').insert({ comment_id: cid, emoji });
      if (ins.error) { toast(ins.error.message); return; }
    }
    loadComments(eventId);
  };
  $$('.cm-del', list).forEach(b => b.addEventListener('click', async () => {
    const { error } = await sb.from('event_comments').delete().eq('id', Number(b.dataset.del));
    if (error) { toast(error.message); return; }
    loadComments(eventId); refreshCommentCounts();
  }));
  list.scrollTop = list.scrollHeight;
}
// Počty komentářů pro zobrazené akce (ikonka u karet)
state.commentCounts = new Map();
async function loadCommentCounts(ids) {
  if (!ids.length) return;
  const fromSnap = () => { const c = snapOk()?.counts || {}; ids.forEach(id => state.commentCounts.set(id, c[id] || 0)); };
  if (state.cacheMode) { fromSnap(); return; }
  const { data, error } = await sb.from('event_comments').select('event_id').in('event_id', ids);
  if (error) { if (isNetErr(error)) fromSnap(); return; }
  ids.forEach(id => state.commentCounts.set(id, 0));
  data.forEach(r => state.commentCounts.set(r.event_id, (state.commentCounts.get(r.event_id) || 0) + 1));
}
function cmBadge(id) { const n = state.commentCounts.get(id); return n ? `<span class="cm-badge" title="${n} ${plural(n, 'komentář', 'komentáře', 'komentářů')}">${ICON.chat}${n}</span>` : ''; }
let cmTimer;
function refreshCommentCounts() { clearTimeout(cmTimer); cmTimer = setTimeout(refreshEvents, 200); }

/* ---------------- Detail akce ---------------- */
// Otevření akce podle ID (z push upozornění)
async function openEventById(id) {
  id = Number(id);
  if (!id || !state.user) return;
  let data = null, error = null;
  if (!state.cacheMode) ({ data, error } = await sb.from('events').select('*').eq('id', id).maybeSingle());
  if (state.cacheMode || (error && isNetErr(error))) { data = snapOk()?.events.find(e => e.id === id) || null; error = null; }
  if (error || !data) { toast(isReadOnly() ? 'Tahle akce není uložená pro offline.' : 'Akce už neexistuje nebo byla smazána.'); return; }
  closeSheets?.();
  const start = new Date(data.start_at);
  if (isMobile() && !sameDay(start, state.selDay)) {
    state.selDay = startOfDay(start);
    const el = state.view === 'timeline' ? $('#tl-mobile') : $('#agenda');
    if (el?._rerender) await el._rerender();
  }
  showEventDetail(data);
}
const START_EVENT_ID = new URLSearchParams(location.search).get('event');
if (START_EVENT_ID) history.replaceState(null, '', location.pathname + location.hash);
navigator.serviceWorker?.addEventListener('message', e => {
  if (e.data?.type === 'open-event') openEventById(e.data.id);
});

function showEventDetail(row) {
  const color = evColor(row);
  const s = new Date(row.start_at), en = new Date(row.end_at);
  let when;
  if (row.all_day) {
    const last = addDays(en, -1);
    when = sameDay(s, last) ? fmtDate(s) + ' (celý den)' : `${fmtDate(s)} – ${fmtDate(last)} (celý den)`;
  } else {
    when = sameDay(s, en) ? `${fmtDate(s)} ${fmtTime(s)}–${fmtTime(en)}` : `${fmtDate(s)} ${fmtTime(s)} – ${fmtDate(en)} ${fmtTime(en)}`;
  }

  const q = encodeURIComponent(row.location || '');
  const quick = [];
  if (row.location && row.kind === 'teren') {
    const app = NAV_APPS[state.profile?.nav_app];
    quick.push(navLink(row, `<a class="nav-main" %ATTR%>${ICON.nav} Navigovat${app ? ' (' + esc(app.label) + ')' : ''}</a>`));
  }
  if (row.contact_phone) quick.push(`<a href="${esc(telHref(row.contact_phone))}">Volat kontakt</a>`);
  const ticketLink = isUrl(row.ticket_url) ? row.ticket_url
    : (row.ticket_ref && CFG.TICKET_URL_TEMPLATE ? CFG.TICKET_URL_TEMPLATE.replace('{id}', encodeURIComponent(row.ticket_ref)) : '');
  if (ticketLink) quick.push(`<a href="${esc(ticketLink)}" target="_blank" rel="noopener" title="Vyžaduje firemní síť nebo VPN">Otevřít tiket (VPN)</a>`);
  if (isUrl(row.folder_url)) quick.push(`<a href="${esc(row.folder_url)}" target="_blank" rel="noopener">Složka se soubory</a>`);

  const line = (k, v, rich) => v ? `<div class="detail-row"><span class="k">${k}</span><span class="v">${rich ? richText(v) : esc(v)}</span></div>` : '';
  openModal(`
    <h2><span class="swatch" style="background:${esc(color)}"></span>${esc(row.title)}</h2>
    ${line('Kdy', when)}
    ${isRez(row) ? '<div class="rez-note"><b>Rezervace termínu</b> – akce ještě není domluvená, termín je jen blokovaný.</div>' : ''}
    ${row.teamup_id ? '<div class="teamup-note">Akce se přebírá z Teamupu – změny zatím dělejte v Teamupu, úprava zde se při další změně v Teamupu přepíše.</div>' : ''}
    ${line('Typ', KINDS[row.kind]?.label)}
    ${line(evCals(row).length > 1 ? 'Technici' : 'Technik', evNames(row))}
    ${line('Místo', row.location)}
    ${line('Kontakt', [row.contact_name, row.contact_phone].filter(Boolean).join(', '))}
    ${line('Tiket', row.ticket_ref)}
    ${line('Popis', row.description, true)}
    ${line('Vytvořil', profileName(row.created_by))}
    ${quick.length ? `<div class="quick">${quick.join('')}</div>` : ''}
    <section class="comments" aria-label="Komentáře">
      <h3>${ICON.chat} Komentáře <span id="cm-count"></span></h3>
      <div id="cm-list" class="cm-list"><p class="hint">Načítám…</p></div>
      <form id="cm-form" class="cm-form">
        <textarea id="cm-text" rows="2" maxlength="2000" placeholder="Napište komentář… (uvidí ho všichni, upozornění dostanou technici u akce)" aria-label="Nový komentář"></textarea>
        <button type="submit" class="primary" aria-label="Odeslat komentář">${ICON.send}</button>
      </form>
    </section>
    <div class="actions">
 ${canEditEvent(row) ? `<button id="d-copy" class="left">Duplikovat</button><button id="d-edit">Upravit</button>` : ''}
      ${isRez(row) && isEditor() ? `<button id="d-confirm" class="confirm-btn">Potvrdit akci</button>` : ''}
      <button id="d-close" class="primary">Zavřít</button>
    </div>`);
  $('#d-close').addEventListener('click', closeModal);
  state.openEventId = row.id;
  loadComments(row.id);
  $('#cm-form').addEventListener('submit', async e => {
    e.preventDefault();
    const ta = $('#cm-text'), body = ta.value.trim();
    if (isReadOnly()) { toast('Bez signálu nejde komentovat.'); return; }
    if (!body) { ta.focus(); return; }
    const btn = $('#cm-form button'); btn.disabled = true;
    const { error } = await sb.from('event_comments').insert({ event_id: row.id, body });
    btn.disabled = false;
    if (error) { toast('Komentář se neuložil: ' + error.message); return; }
    ta.value = '';
    await loadComments(row.id);
    refreshCommentCounts();
  });
  $('#cm-text').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#cm-form').requestSubmit(); });
  $('#d-edit')?.addEventListener('click', () => openEventForm(row));
  $('#d-confirm')?.addEventListener('click', async () => {
    if (await confirmRez(row.id)) closeModal();
  });
  $('#d-copy')?.addEventListener('click', () => {
    const copy = { ...row, id: null };
    openEventForm(copy);
  });
}

/* ---------------- Rezervace termínů (admin / dispečer) ---------------- */
async function fetchRez() {
  if (!state.cacheMode) {
    const { data, error } = await sb.from('events').select('*').eq('status', 'rezervace').order('start_at');
    if (!error) return data;
    if (!isNetErr(error)) { console.error(error); return []; }
  }
  return (snapOk()?.events || []).filter(isRez);
}
function rezBuckets(list) {
  const now = new Date(), nwd = nextWorkingDay(now), limit = addDays(nwd, 1);
  return {
    nwd,
    past: list.filter(e => new Date(e.end_at) < now),
    urgent: list.filter(e => new Date(e.end_at) >= now && new Date(e.start_at) < limit),
    later: list.filter(e => new Date(e.start_at) >= limit)
  };
}
let rezTimer;
function updateRezBadge() {
  clearTimeout(rezTimer);
  rezTimer = setTimeout(async () => {
    const btn = $('#rez-btn'), banner = $('#rez-banner');
    if (!isEditor() || isMobile()) { btn.classList.add('hidden'); banner.classList.add('hidden'); return; }
    const list = await fetchRez();
    const b = rezBuckets(list);
    const hot = b.urgent.length, open = hot + b.later.length; // minulé nepotvrzené nehlásíme, jsou jen v seznamu
    btn.classList.remove('hidden');
    btn.classList.toggle('urgent', hot > 0);
    btn.innerHTML = `Rezervace <b>${open}</b>${hot ? '<i></i>' : ''}`;
    btn.title = `${akci(open)} čeká v rezervaci` + (hot ? `, ${hot} z nich do dalšího pracovního dne` : '');
    if (hot) {
      const nwdTxt = b.nwd.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' });
      banner.innerHTML = `<b>Pozor:</b> ${akci(hot)} do dalšího pracovního dne (${esc(nwdTxt)}) ${hot >= 2 && hot <= 4 ? 'jsou' : 'je'} stále v rezervaci. <button class="link" id="rez-banner-open">Vyřešit</button>`;
      banner.classList.remove('hidden');
      $('#rez-banner-open').addEventListener('click', showRezList);
    } else banner.classList.add('hidden');
  }, 150);
}
async function confirmRez(id) {
  const { error } = await sb.from('events').update({ status: 'potvrzeno' }).eq('id', id);
  if (error) { toast('Chyba: ' + error.message); return false; }
  toast('Akce potvrzena'); refreshEvents(); return true;
}
async function showRezList() {
  const list = await fetchRez();
  const b = rezBuckets(list);
  const row = (e, cls) => {
    const s = new Date(e.start_at), en = new Date(e.end_at);
    const when = e.all_day ? fmtDate(s) : `${fmtDate(s)} ${fmtTime(s)}–${fmtTime(en)}`;
    return `<tr class="${cls}" data-id="${e.id}">
      <td><b>${esc(when)}</b></td>
      <td>${esc(evNames(e))}</td>
      <td>${esc(e.title)}${e.location ? `<br><small>${esc(e.location)}</small>` : ''}</td>
      <td class="nowrap"><button class="small confirm-btn" data-ok>Potvrdit</button> <button class="small" data-open>Otevřít</button></td>
    </tr>`;
  };
  const group = (title, items, cls) => items.length ? `<tr class="grp ${cls}"><td colspan="4">${title} (${items.length})</td></tr>${items.map(e => row(e, cls)).join('')}` : '';
  const nwdTxt = b.nwd.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' });
  openModal(`
    <h2>Rezervace termínů</h2>
    <p class="hint">Termín je u technika blokovaný, ale akce ještě není domluvená. Do konce pracovního dne by neměla zůstat žádná rezervace na další pracovní den (${esc(nwdTxt)}).</p>
    ${list.length ? `<div style="overflow-x:auto"><table class="table-list rez-table"><tbody>
      ${group('Do dalšího pracovního dne', b.urgent, 'urgent')}
      ${group('Později', b.later, 'later')}
      ${group('Minulé – nepotvrzené', b.past, 'past')}
    </tbody></table></div>` : '<p class="rez-empty">Žádná akce nečeká v rezervaci.</p>'}
    <div class="actions"><button id="rez-new" class="left">+ Nová rezervace</button><button id="rez-close" class="primary">Zavřít</button></div>`);
  $('#modal').classList.add('wide');
  $('#rez-close').addEventListener('click', closeModal);
  $('#rez-new').addEventListener('click', () => {
    const start = new Date(nextWorkingDay().getTime()); start.setHours(8);
    openEventForm(null, { start, end: new Date(start.getTime() + 2 * 3600000), allDay: false, status: 'rezervace' });
  });
  $$('.rez-table [data-ok]').forEach(btn => btn.addEventListener('click', async () => {
    if (await confirmRez(Number(btn.closest('tr').dataset.id))) showRezList();
  }));
  $$('.rez-table [data-open]').forEach(btn => btn.addEventListener('click', () => {
    const e = list.find(x => x.id === Number(btn.closest('tr').dataset.id));
    if (e) openEventForm(e);
  }));
}
$('#rez-btn').addEventListener('click', showRezList);

/* ---------------- Kolize ---------------- */
async function findConflicts(ids, s, e, exceptId) {
  const { data, error } = await sb.from('events').select('*')
    .overlaps('calendar_ids', ids).lt('start_at', e.toISOString()).gt('end_at', s.toISOString());
  if (error) return [];
  return data.filter(x => x.id !== exceptId).flatMap(x => {
    const who = x.calendar_ids.filter(id => ids.includes(id)).map(id => calById(id)?.name).filter(Boolean).join(', ');
    const xs = new Date(x.start_at), xe = new Date(x.end_at);
    const when = x.all_day
      ? (sameDay(xs, addDays(xe, -1)) ? fmtDate(xs) : `${fmtDate(xs)} – ${fmtDate(addDays(xe, -1))}`)
      : `${fmtDate(xs)} ${fmtTime(xs)}–${fmtTime(xe)}`;
    return [`${who}: ${isAbsent(x.kind) ? ABSENCE[x.kind].upper : x.title} (${when})`];
  });
}

/* ---------------- Formulář akce ---------------- */
function openEventForm(row, defaults = {}) {
  if (isReadOnly()) { toast('Bez signálu nejde akce přidávat ani upravovat.'); return; }
  if (!canCreateEvents()) { toast('Nemáte oprávnění přidávat akce.'); return; }
  const isNew = !row || !row.id;
  const r = row || {};
  const kind = r.kind || defaults.kind || 'teren';
  const allDay = row ? row.all_day : !!defaults.allDay;
  const start = row ? new Date(row.start_at) : defaults.start;
  let end = row ? new Date(row.end_at) : defaults.end;
  if (allDay) end = addDays(end, -1); // v DB je konec exkluzivní
  const mine = myCalendars().map(c => c.id);
  const selIds = r.calendar_ids
    || (defaults.calendarId ? [defaults.calendarId] : null)
    || (!isEditor() && mine.length ? [mine[0]] : storeGet('lastCalendars', []));
  const techs = state.calendars.filter(c => c.active);
  const chips = techs.map(c => `<label class="tech-chip" style="--c:${esc(c.color)}"><input type="checkbox" name="cal" value="${c.id}" ${selIds.includes(c.id) ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('');
  const kinds = Object.entries(KINDS).map(([k, v]) => `<label class="kind-opt"><input type="radio" name="kind" value="${k}" ${k === kind ? 'checked' : ''}><span>${esc(v.label)}</span></label>`).join('');

  openModal(`
    <h2>${isNew ? 'Nová akce' : 'Upravit akci'}</h2>
    ${!isNew && row.teamup_id ? '<div class="teamup-note">Tahle akce je z Teamupu. Úpravu zde přepíše další změna v Teamupu – zatím ji raději upravte v Teamupu.</div>' : ''}
    <form id="ev-form" class="grid k-${esc(kind)}">
      <div class="full kind-row" role="radiogroup" aria-label="Typ akce">${kinds}</div>
      <label class="full">Název *<input name="title" required value="${esc(r.title)}" placeholder="např. Výměna routeru, Příprava konfigurací…"></label>
      <fieldset class="full techs"><legend>Technici * <small>(může jet víc lidí společně)</small></legend><div class="chips">${chips}</div></fieldset>
      ${isEditor() ? `<label class="check full rez-check"><input type="checkbox" name="rez" ${(r.status || defaults.status) === 'rezervace' ? 'checked' : ''}> <span><b>Rezervace termínu</b> – akce ještě není připravená / domluvená (technik ji uvidí světleji)</span></label>` : ''}
      <label class="check full"><input type="checkbox" name="all_day" ${allDay ? 'checked' : ''}> Celodenní</label>
      <label>Začátek<input name="start" type="${allDay ? 'date' : 'datetime-local'}" required value="${allDay ? toDateInput(start) : toLocalInput(start)}"></label>
      <label>Konec<input name="end" type="${allDay ? 'date' : 'datetime-local'}" required value="${allDay ? toDateInput(end) : toLocalInput(end)}"></label>
      <label class="full f-place">Místo / adresa<input name="location" value="${esc(r.location)}" placeholder="ulice číslo, obec" autocomplete="off">
        <span id="geo-info" class="geo-info" aria-live="polite">${evCoords(r) ? 'Poloha uložena' : ''}</span></label>
      <label class="f-work">Kontaktní osoba<input name="contact_name" value="${esc(r.contact_name)}"></label>
      <label class="f-work">Telefon<input name="contact_phone" type="tel" value="${esc(r.contact_phone)}"></label>
      <label class="f-work">Číslo tiketu<input name="ticket_ref" value="${esc(r.ticket_ref)}"></label>
      <label class="f-work">Odkaz na tiket<input name="ticket_url" type="url" value="${esc(r.ticket_url)}" placeholder="https://…"></label>
      <label class="full f-work">Složka se soubory<input name="folder_url" type="url" value="${esc(r.folder_url)}" placeholder="https://… (SharePoint, Drive, NAS…)"></label>
      <label class="full">Popis / poznámka<textarea name="description">${esc(r.description)}</textarea></label>
      <p id="ev-msg" class="msg full" aria-live="polite"></p>
    </form>
    <div class="actions">
      ${!isNew ? '<button id="ev-delete" class="danger left">Smazat</button>' : ''}
      <button id="ev-cancel">Zrušit</button>
      <button id="ev-save" class="primary">Uložit</button>
    </div>`);

  const form = $('#ev-form');
  // Na počítači nabízí výběr času minuty po 10. Jiný čas (např. 8:15) jde dál napsat ručně, proto se krok
  // nastavuje bez atributu value (ten by posunul násobky) a při kontrole formuláře se vypíná (checkForm).
  const setStep = inp => {
    if (isMobile() || inp.type !== 'datetime-local') { inp.removeAttribute('step'); return; }
    const v = inp.value;
    inp.removeAttribute('value'); inp.step = 600; inp.value = v;
  };
  const steps = () => [form.start, form.end].forEach(setStep);
  const checkForm = () => {
    [form.start, form.end].forEach(i => { if (i.type === 'datetime-local') i.step = 'any'; });
    const ok = form.reportValidity();
    steps();
    return ok;
  };
  steps();
  // Ověření adresy: najde souřadnice, aby navigace trefila přesně
  let geo = evCoords(r) ? { ...evCoords(r) } : null;
  let geoFor = r.location || '';
  const geoInfo = $('#geo-info');
  const checkAddress = async () => {
    const v = form.location.value.trim();
    if (v === geoFor) return;
    geoFor = v; geo = null;
    if (!v || v === 'Kancelář') { geoInfo.textContent = ''; return; }
    if (!CFG.MAPY_API_KEY) { const n = normalizeAddress(v); geoInfo.textContent = n !== v ? `Navigace použije: ${n}` : ''; return; }
    geoInfo.textContent = 'Hledám adresu…';
    const g = await geocode(v);
    if (form.location.value.trim() !== v) return;
    geo = g;
    geoInfo.className = 'geo-info ' + (g ? 'ok' : 'bad');
    geoInfo.textContent = g ? `Nalezeno: ${g.label}` : 'Adresu se nepodařilo najít – navigace použije text. Zkuste „ulice číslo, obec“.';
  };
  form.location.addEventListener('change', checkAddress);
  form.location.addEventListener('blur', checkAddress);
  $$('input[name=kind]', form).forEach(rb => rb.addEventListener('change', () => {
    form.className = 'grid k-' + rb.value;
    if (isAbsent(rb.value) && !form.title.value) form.title.value = rb.value === 'volno' ? 'Dovolená' : 'Lékař';
    if (rb.value === 'kancelar' && !form.location.value) form.location.value = 'Kancelář';
    if (rb.value !== 'kancelar' && form.location.value === 'Kancelář') form.location.value = '';
  }));
  // Při změně techniků nebo času se kontrola kolizí spustí znovu
  form.addEventListener('change', ev => {
    if (['cal', 'start', 'end', 'all_day'].includes(ev.target.name) && form.dataset.confirmed === '1') {
      form.dataset.confirmed = ''; $('#ev-save').textContent = 'Uložit'; $('#ev-msg').textContent = '';
    }
  });
  form.all_day.addEventListener('change', () => {
    const ad = form.all_day.checked;
    for (const name of ['start', 'end']) {
      const inp = form[name];
      const v = inp.value;
      inp.removeAttribute('step');
      inp.type = ad ? 'date' : 'datetime-local';
      inp.value = ad ? v.slice(0, 10) : (v.length === 10 ? v + (name === 'start' ? 'T08:00' : 'T16:00') : v);
    }
    steps();
  });
  form.start.addEventListener('change', () => { if (form.end.value < form.start.value) form.end.value = form.start.value; });

  $('#ev-cancel').addEventListener('click', closeModal);
  $('#ev-save').addEventListener('click', async () => {
    const msg = $('#ev-msg');
    if (!checkForm()) return;
    const ad = form.all_day.checked;
    let s, e;
    if (ad) {
      const [y1, m1, d1] = form.start.value.split('-').map(Number);
      const [y2, m2, d2] = form.end.value.split('-').map(Number);
      s = new Date(y1, m1 - 1, d1);
      e = new Date(y2, m2 - 1, d2 + 1);
    } else {
      s = new Date(form.start.value);
      e = new Date(form.end.value);
    }
    if (!(e > s)) { msg.textContent = 'Konec musí být po začátku.'; return; }
    const ids = $$('input[name=cal]:checked', form).map(x => Number(x.value));
    if (ids.length === 0) { msg.textContent = 'Vyberte aspoň jednoho technika.'; return; }
    if (!isEditor() && !ids.some(id => mine.includes(id))) { msg.textContent = 'Akce musí zahrnovat i vás.'; return; }
    const kindVal = $('input[name=kind]:checked', form).value;
    if (!isEditor() && kindVal === 'volno' && ad) { msg.textContent = 'Celodenní volno a dovolenou zapisuje dispečer nebo admin (Rozpis dovolených).'; return; }
    await checkAddress();
    if (form.dataset.confirmed !== '1') {
      const conflicts = await findConflicts(ids, s, e, r.id);
      if (conflicts.length) {
        msg.innerHTML = `<span class="warn"><b>Pozor, kolize:</b><br>${conflicts.map(esc).join('<br>')}</span>`;
        form.dataset.confirmed = '1';
        $('#ev-save').textContent = 'Uložit i tak';
        return;
      }
    }
    const payload = {
      title: form.title.value.trim(),
      calendar_ids: ids,
      kind: kindVal,
      ...(isEditor() ? { status: form.rez.checked && !isAbsent(kindVal) ? 'rezervace' : 'potvrzeno' } : {}),
      all_day: ad,
      start_at: s.toISOString(),
      end_at: e.toISOString(),
      location: form.location.value.trim() || null,
      lat: geo?.lat ?? null,
      lon: geo?.lon ?? null,
      contact_name: form.contact_name.value.trim() || null,
      contact_phone: form.contact_phone.value.trim() || null,
      ticket_ref: form.ticket_ref.value.trim() || null,
      ticket_url: form.ticket_url.value.trim() || null,
      folder_url: form.folder_url.value.trim() || null,
      description: form.description.value.trim() || null
    };
    storeSet('lastCalendars', ids);
    const res = isNew
      ? await sb.from('events').insert(payload)
      : await sb.from('events').update(payload).eq('id', r.id);
    if (res.error) { msg.textContent = 'Chyba: ' + res.error.message; return; }
    closeModal();
    toast('Uloženo');
    refreshEvents();
  });
  $('#ev-delete')?.addEventListener('click', async () => {
    if (!confirm('Opravdu smazat tuto akci?')) return;
    const { error } = await sb.from('events').delete().eq('id', r.id);
    if (error) { $('#ev-msg').textContent = 'Chyba: ' + error.message; return; }
    closeModal();
    toast('Smazáno');
    refreshEvents();
  });
}

/* ---------------- Push notifikace ---------------- */
function b64ToBytes(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function pushRegistration() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return null;
  try { return await navigator.serviceWorker.getRegistration(); } catch { return null; }
}
async function pushStatus() {
  const reg = await pushRegistration();
  if (!reg) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return (await reg.pushManager.getSubscription()) ? 'on' : 'off';
}
async function enablePush() {
  const reg = await pushRegistration();
  if (!reg) throw new Error('Tento prohlížeč upozornění nepodporuje. Na iPhonu nejdřív přidejte aplikaci na plochu a otevřete ji odtud.');
  if (await Notification.requestPermission() !== 'granted') throw new Error('Upozornění nejsou v prohlížeči povolená.');
  // veřejný klíč pro push si aplikace vyžádá ze serveru (vygeneruje se sám)
  let key = CFG.VAPID_PUBLIC_KEY;
  if (!key) {
    const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/notify`);
    if (!r.ok) throw new Error('Server upozornění neodpovídá.');
    key = (await r.json()).publicKey;
  }
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  const j = sub.toJSON();
  const { error } = await sb.from('push_subscriptions').upsert(
    { user_id: state.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' });
  if (error) throw error;
}
async function disablePush() {
  const reg = await pushRegistration();
  const sub = reg && await reg.pushManager.getSubscription();
  if (!sub) return;
  await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe();
}

/* ---------------- Profil + ICS ---------------- */
function icsUrl(token) { return `${CFG.SUPABASE_URL}/functions/v1/ics?token=${token}`; }

function showProfile() {
  const p = state.profile;
  openModal(`
    <h2>Můj profil</h2>
    <form id="pf-form" class="grid">
      <label class="full">Jméno<input name="full_name" value="${esc(p.full_name)}"></label>
      <label>E-mail<input value="${esc(p.email)}" disabled></label>
      <label>Telefon<input name="phone" type="tel" value="${esc(p.phone)}"></label>
      <label>Role<input value="${esc({ admin: 'Administrátor', dispecer: 'Dispečer', technik: 'Technik' }[p.role])}" disabled></label>
    </form>
    <h2 style="margin-top:18px">Odběr v jiném kalendáři (ICS)</h2>
    <p class="hint">Vložte odkaz do Google Kalendáře (Jiné kalendáře → Přihlásit se k odběru), Outlooku nebo iPhonu. Odkaz je osobní, nikomu ho neposílejte.</p>
    <div class="copy-box"><input id="ics-link" readonly value="${esc(icsUrl(p.ics_token))}"><button id="ics-copy">Kopírovat</button></div>
    <p class="hint">Jen vybrané podkalendáře: na konec přidejte <code>&amp;cal=1,2</code> (čísla podkalendářů najde admin ve správě).</p>
    <button id="ics-reset" class="link small">Vygenerovat nový odkaz (starý přestane fungovat)</button>
    <h2 style="margin-top:18px">Navigace</h2>
    <label>Aplikace pro navigaci na adresu akce
      <select id="pf-nav"><option value="">Zeptat se při prvním použití</option>${navOptions().map(([k, a]) => `<option value="${k}" ${p.nav_app === k ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</select>
    </label>
    <h2 style="margin-top:18px">Upozornění v mobilu</h2>
    <p class="hint">Dostanete upozornění, když vám někdo přidá, změní nebo zruší akci.</p>
    <div class="copy-box"><span id="push-state" class="push-state">Zjišťuji…</span><button id="push-btn" class="hidden"></button></div>
    <h2 style="margin-top:18px">Změna hesla</h2>
    <div class="copy-box"><input id="pf-pass" type="password" placeholder="nové heslo (min. 8 znaků)" autocomplete="new-password"><button id="pf-pass-btn">Změnit</button></div>
    <p id="pf-msg" class="msg" aria-live="polite"></p>
    <div class="actions"><button id="pf-cancel">Zavřít</button><button id="pf-save" class="primary">Uložit profil</button></div>`);

  $('#pf-cancel').addEventListener('click', closeModal);
  $('#pf-nav').addEventListener('change', async e => {
    if (await saveNavApp(e.target.value || null)) { toast(e.target.value ? `Navigace: ${NAV_APPS[e.target.value].label}` : 'Navigace: zeptat se'); refreshEvents(); }
  });
  const paintPush = async () => {
    const st = await pushStatus();
    const label = { on: 'Zapnuto na tomto zařízení', off: 'Vypnuto', denied: 'Zablokováno v nastavení prohlížeče', unsupported: 'Na tomto zařízení nejde (na iPhonu nejdřív přidejte aplikaci na plochu)' }[st];
    $('#push-state').textContent = label;
    const btn = $('#push-btn');
    btn.classList.toggle('hidden', !(st === 'on' || st === 'off'));
    btn.textContent = st === 'on' ? 'Vypnout' : 'Zapnout';
    btn.className = st === 'off' ? 'primary' : '';
    btn.onclick = async () => {
      try { st === 'on' ? await disablePush() : await enablePush(); toast(st === 'on' ? 'Upozornění vypnuta' : 'Upozornění zapnuta'); }
      catch (err) { $('#pf-msg').textContent = err.message; }
      paintPush();
    };
  };
  paintPush();
  $('#ics-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#ics-link').value); toast('Odkaz zkopírován'); }
    catch { $('#ics-link').select(); }
  });
  $('#ics-reset').addEventListener('click', async () => {
    if (!confirm('Vytvořit nový odkaz? Starý odkaz přestane fungovat.')) return;
    const token = crypto.randomUUID();
    const { error } = await sb.from('profiles').update({ ics_token: token }).eq('id', p.id);
    if (error) { $('#pf-msg').textContent = error.message; return; }
    p.ics_token = token;
    $('#ics-link').value = icsUrl(token);
    toast('Nový odkaz vytvořen');
  });
  $('#pf-pass-btn').addEventListener('click', async () => {
    const pw = $('#pf-pass').value;
    if (pw.length < 8) { $('#pf-msg').textContent = 'Heslo musí mít aspoň 8 znaků.'; return; }
    const { error } = await sb.auth.updateUser({ password: pw, data: { password_set: true } });
    $('#pf-msg').textContent = error ? error.message : '';
    if (!error) { $('#pf-pass').value = ''; toast('Heslo změněno'); }
  });
  $('#pf-save').addEventListener('click', async () => {
    const f = $('#pf-form');
    const upd = { full_name: f.full_name.value.trim(), phone: f.phone.value.trim() || null };
    const { error } = await sb.from('profiles').update(upd).eq('id', p.id);
    if (error) { $('#pf-msg').textContent = error.message; return; }
    Object.assign(p, upd);
    $('#user-btn').textContent = initials(p.full_name || p.email);
    closeModal();
    toast('Profil uložen');
  });
}

function showSetPassword() {
  state.needsPassword = false;
  if ($('#sp-pass')) return; // už je otevřené
  openModal(`
    <h2>Nastavte si heslo</h2>
    <p class="hint">Heslo budete používat pro přihlášení do aplikace (aspoň 8 znaků).</p>
    <input type="email" autocomplete="username" value="${esc(state.user?.email || '')}" hidden>
    <label>Nové heslo<input id="sp-pass" type="password" autocomplete="new-password" minlength="8"></label>
    <p id="sp-msg" class="msg" aria-live="polite"></p>
    <div class="actions"><button id="sp-skip" type="button">Heslo už mám</button><button id="sp-save" class="primary">Uložit heslo</button></div>`);
  state.modalLocked = true;
  $('#sp-skip').addEventListener('click', async () => {
    await sb.auth.updateUser({ data: { password_set: true } });
    history.replaceState(null, '', location.pathname);
    closeModal(true);
  });
  $('#sp-save').addEventListener('click', async () => {
    const pw = $('#sp-pass').value;
    if (pw.length < 8) { $('#sp-msg').textContent = 'Heslo musí mít aspoň 8 znaků.'; return; }
    $('#sp-save').disabled = true;
    const { error } = await sb.auth.updateUser({ password: pw, data: { password_set: true } });
    $('#sp-save').disabled = false;
    if (error) { $('#sp-msg').textContent = /different from the old/i.test(error.message) ? 'Toto heslo už máte nastavené – můžete pokračovat.' : error.message; if (!/different from the old/i.test(error.message)) return; }
    history.replaceState(null, '', location.pathname);
    closeModal(true);
    toast('Heslo nastaveno');
  });
}

/* ---------------- Správa podkalendářů (admin, dispečer) ---------------- */
function showCalendarsAdmin() {
  const ownerOpts = sel => `<option value="">— nikdo —</option>` + state.profiles.map(p =>
    `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.full_name || p.email)}</option>`).join('');
  const rows = state.calendars.map(c => `
    <tr data-id="${c.id}">
      <td>${c.id}</td>
      <td><input name="name" value="${esc(c.name)}"></td>
      <td><input name="color" type="color" value="${esc(c.color)}"></td>
      <td><select name="owner_id">${ownerOpts(c.owner_id)}</select></td>
      <td><input name="sort" type="number" value="${c.sort}" style="width:60px"></td>
      <td><input name="active" type="checkbox" ${c.active ? 'checked' : ''}></td>
      <td><button class="small cal-save">Uložit</button> <button class="small danger cal-del">Smazat</button></td>
    </tr>`).join('');
  openModal(`
    <h2>Podkalendáře</h2>
    <p class="hint">„Vlastník“ = technik, který může v tomto podkalendáři sám přidávat a upravovat akce. Admin a dispečer mohou všude.</p>
    <div style="overflow-x:auto"><table class="table-list">
      <thead><tr><th>#</th><th>Název</th><th>Barva</th><th>Vlastník</th><th>Pořadí</th><th>Aktivní</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr data-id="new">
        <td>+</td><td><input name="name" placeholder="nový podkalendář"></td>
        <td><input name="color" type="color" value="#004288"></td>
        <td><select name="owner_id">${ownerOpts(null)}</select></td>
        <td><input name="sort" type="number" value="0" style="width:60px"></td>
        <td><input name="active" type="checkbox" checked></td>
        <td><button class="small primary cal-save">Přidat</button></td>
      </tr></tfoot>
    </table></div>
    <p id="cal-msg" class="msg" aria-live="polite"></p>
    <div class="actions"><button id="cal-close">Zavřít</button></div>`);

  $('#cal-close').addEventListener('click', closeModal);
  $$('.cal-save', $('#modal')).forEach(btn => btn.addEventListener('click', async () => {
    const tr = btn.closest('tr');
    const get = n => tr.querySelector(`[name=${n}]`);
    const payload = {
      name: get('name').value.trim(),
      color: get('color').value,
      owner_id: get('owner_id').value || null,
      sort: Number(get('sort').value) || 0,
      active: get('active').checked
    };
    if (!payload.name) { $('#cal-msg').textContent = 'Vyplňte název.'; return; }
    const res = tr.dataset.id === 'new'
      ? await sb.from('calendars').insert(payload)
      : await sb.from('calendars').update(payload).eq('id', Number(tr.dataset.id));
    if (res.error) { $('#cal-msg').textContent = res.error.message; return; }
    await reloadCalendars();
    showCalendarsAdmin();
    toast('Uloženo');
  }));
  $$('.cal-del', $('#modal')).forEach(btn => btn.addEventListener('click', async () => {
    const tr = btn.closest('tr');
    if (!confirm('Smazat podkalendář VČETNĚ všech jeho akcí? Raději ho jen deaktivujte.')) return;
    const { error } = await sb.from('calendars').delete().eq('id', Number(tr.dataset.id));
    if (error) { $('#cal-msg').textContent = error.message; return; }
    await reloadCalendars();
    showCalendarsAdmin();
  }));
}

/* ---------------- Rozpis pohotovostí – náhled pro všechny ---------------- */
function openOncall() { isAdmin() && !isMobile() ? showOncallAdmin() : showOncallView(); }

async function showOncallView() {
  const first = addDays(startOfWeek(new Date()), -7);
  const n = 14;
  const data = await fetchOncallData(first, addDays(first, n * 7));
  const thisWeek = toDateInput(startOfWeek(new Date()));
  const mine = id => calById(id)?.owner_id === state.user.id;
  const chip = id => { const c = calById(id); return `<span class="ocv-tech${mine(id) ? ' me' : ''}" style="--c:${esc(c?.color || '#888')}">${esc(c?.name || '?')}</span>`; };
  const dayLabel = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }); };
  // prázdné týdny na konci nezobrazovat (aspoň 4 týdny dopředu ale ano)
  const lastSet = Math.max(...data.weeks.map(o => Math.round((new Date(o.week_start + 'T00:00') - first) / 6048e5)), 0);
  const shown = Math.min(n, Math.max(lastSet + 2, 6));
  const rows = [...Array(shown)].map((_, i) => {
    const w = addDays(first, i * 7), k = toDateInput(w), end = toDateInput(addDays(w, 7));
    const o = data.weeks.find(x => x.week_start === k);
    const sw = data.swaps.filter(x => x.day >= k && x.day < end);
    const meIn = (o && o.cal_ids.some(mine)) || sw.some(x => mine(x.in_cal));
    const range = `${w.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' })} – ${addDays(w, 6).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' })}`;
    return `<div class="ocv-row${k === thisWeek ? ' cur' : ''}${w < startOfWeek(new Date()) ? ' past' : ''}${meIn ? ' mine' : ''}">
      <div class="ocv-week"><b>${isoWeek(w)}. týden</b><small>${range}</small>${k === thisWeek ? '<span class="ocv-now">teď</span>' : ''}</div>
      <div class="ocv-body">
        <div class="ocv-pair">${o ? o.cal_ids.map(chip).join('<span class="plus">+</span>') : '<span class="hint">zatím neurčeno</span>'}</div>
        ${sw.map(x => `<div class="ocv-swap">${esc(dayLabel(x.day))}: <b>${esc(calById(x.in_cal)?.name || '?')}</b> zaskakuje za ${esc(calById(x.out_cal)?.name || '?')}</div>`).join('')}
      </div>
    </div>`;
  }).join('');
  const myNext = data.weeks.find(o => o.week_start >= thisWeek && o.cal_ids.some(mine));
  openModal(`
    <h2>${ICON.bell} Rozpis pohotovostí</h2>
    ${myNext ? `<p class="ocv-mynext">${myNext.week_start === thisWeek ? '<b>Tento týden máte pohotovost.</b>' : `Vaše nejbližší pohotovost: <b>${isoWeek(new Date(myNext.week_start + 'T00:00'))}. týden</b> (od pondělí ${esc(new Date(myNext.week_start + 'T00:00').toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' }))})`}</p>` : ''}
    <div class="ocv-list">${rows}</div>
    <div class="actions">${isAdmin() && !isMobile() ? '<button id="ocv-edit" class="left">Upravit rozpis</button>' : ''}<button id="ocv-close" class="primary">Zavřít</button></div>`);
  $('#modal').classList.add('wide');
  $('#ocv-close').addEventListener('click', closeModal);
  $('#ocv-edit')?.addEventListener('click', showOncallAdmin);
}

/* ---------------- Rozpis pohotovostí (jen admin, web) ---------------- */
async function showOncallAdmin() {
  if (!isAdmin()) return;
  if (isMobile()) { showOncallView(); return; }
  const first = addDays(startOfWeek(new Date()), -14);
  const weeks = [...Array(20)].map((_, i) => addDays(first, i * 7));
  const list = await fetchOncall(first, addDays(first, 20 * 7));
  let swaps = await fetchSwaps(first, addDays(first, 20 * 7));
  const techs = state.calendars.filter(c => c.active);
  const opts = sel => '<option value="">—</option>' + techs.map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const thisWeek = toDateInput(startOfWeek(new Date()));
  const rows = weeks.map(w => {
    const k = toDateInput(w); const o = list.find(x => x.week_start === k);
    const label = `${isoWeek(w)}. týden`;
    const range = `${w.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' })} – ${addDays(w, 6).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' })}`;
    return `<tr data-week="${k}" class="${k === thisWeek ? 'cur' : ''}${w < startOfWeek(new Date()) ? ' past' : ''}">
      <td><b>${label}</b><br><small>${range}</small></td>
      <td><select name="a">${opts(o?.cal_ids[0])}</select></td>
      <td><select name="b">${opts(o?.cal_ids[1])}</select></td>
      <td class="sw-cell"><div class="sw-list"></div><button type="button" class="link small sw-add">+ záskok</button></td>
    </tr>`;
  }).join('');
  openModal(`
    <h2>Rozpis pohotovostí</h2>
    <p class="hint">Pohotovost vždy drží 2 technici celý týden (pondělí–neděle). Záskok platí na jednotlivé dny – technik B drží pohotovost místo technika A. Upravovat může jen administrátor.</p>
    <div style="overflow-x:auto"><table class="table-list oc-table">
      <thead><tr><th>Týden</th><th>Technik 1</th><th>Technik 2</th><th>Záskoky</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p id="oc-msg" class="msg" aria-live="polite"></p>
    <div class="actions"><button id="oc-close">Zavřít</button><button id="oc-save" class="primary">Uložit rozpis</button></div>`);
  $('#modal').classList.add('wide');
  $('#oc-close').addEventListener('click', closeModal);
  const dayLabel = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }); };
  const renderSwaps = tr => {
    const wk = tr.dataset.week, end = toDateInput(addDays(new Date(wk + 'T00:00'), 7));
    tr.querySelector('.sw-list').innerHTML = swaps.filter(x => x.day >= wk && x.day < end).map(x =>
      `<span class="sw-chip">${esc(dayLabel(x.day))}: ${esc(swapText(x))}<button type="button" data-del-swap="${x.id}" aria-label="Zrušit záskok">×</button></span>`).join('');
  };
  $$('.oc-table tbody tr').forEach(renderSwaps);
  $('.oc-table').addEventListener('click', async e => {
    const msg = $('#oc-msg'); msg.style.color = '';
    const del = e.target.closest('[data-del-swap]');
    if (del) {
      const { error } = await sb.from('oncall_swaps').delete().eq('id', Number(del.dataset.delSwap));
      if (error) { msg.textContent = 'Chyba: ' + error.message; return; }
      swaps = swaps.filter(x => x.id !== Number(del.dataset.delSwap));
      renderSwaps(del.closest('tr')); refreshEvents(); return;
    }
    const add = e.target.closest('.sw-add');
    if (!add) return;
    const tr = add.closest('tr');
    const saved = list.find(x => x.week_start === tr.dataset.week);
    if (!saved) { msg.textContent = 'Záskok jde přidat jen k uloženému týdnu – nejdřív uložte rozpis.'; return; }
    if (tr.querySelector('.sw-form')) return;
    const wk = new Date(tr.dataset.week + 'T00:00');
    const dayOpts = [...Array(7)].map((_, i) => { const d = addDays(wk, i); return `<option value="${toDateInput(d)}">${esc(d.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }))}</option>`; }).join('');
    const outOpts = saved.cal_ids.map(id => `<option value="${id}">${esc(calById(id)?.name || '?')}</option>`).join('');
    const inOpts = techs.filter(c => !saved.cal_ids.includes(c.id)).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    add.insertAdjacentHTML('beforebegin', `<div class="sw-form">
      <select name="sd" aria-label="Den">${dayOpts}</select>
      <select name="so" aria-label="Kdo nemůže">${outOpts}</select>
      <span>→</span>
      <select name="si" aria-label="Kdo zaskočí">${inOpts}</select>
      <button type="button" class="small primary sw-ok">Přidat</button>
    </div>`);
    tr.querySelector('.sw-ok').addEventListener('click', async () => {
      const f = tr.querySelector('.sw-form');
      const row = { day: f.querySelector('[name=sd]').value, out_cal: Number(f.querySelector('[name=so]').value), in_cal: Number(f.querySelector('[name=si]').value) };
      if (swaps.some(x => x.day === row.day && x.out_cal === row.out_cal)) { msg.textContent = 'Na tento den už záskok za tohoto technika existuje.'; return; }
      const { error } = await sb.from('oncall_swaps').insert(row);
      if (error) { msg.textContent = 'Chyba: ' + error.message; return; }
      swaps = await fetchSwaps(first, addDays(first, 20 * 7));
      f.remove(); renderSwaps(tr); refreshEvents();
      msg.style.color = 'var(--muted)'; msg.textContent = 'Záskok uložen.';
    });
  });
  $('#oc-save').addEventListener('click', async () => {
    const msg = $('#oc-msg'); msg.style.color = '';
    const up = [], del = [];
    for (const tr of $$('.oc-table tbody tr')) {
      const a = tr.querySelector('[name=a]').value, b = tr.querySelector('[name=b]').value;
      const label = tr.querySelector('b').textContent;
      if (!a && !b) { if (list.some(x => x.week_start === tr.dataset.week)) del.push(tr.dataset.week); continue; }
      if (!a || !b) { msg.textContent = `${label}: pohotovost musí mít 2 techniky.`; tr.scrollIntoView({ block: 'center' }); return; }
      if (a === b) { msg.textContent = `${label}: vyberte dva různé techniky.`; tr.scrollIntoView({ block: 'center' }); return; }
      up.push({ week_start: tr.dataset.week, cal_ids: [Number(a), Number(b)] });
    }
    if (up.length) { const { error } = await sb.from('oncall').upsert(up); if (error) { msg.textContent = 'Chyba: ' + error.message; return; } }
    if (del.length) { const { error } = await sb.from('oncall').delete().in('week_start', del); if (error) { msg.textContent = 'Chyba: ' + error.message; return; } }
    closeModal(); toast('Rozpis pohotovostí uložen'); refreshEvents();
  });
}

/* ---------------- Správa uživatelů (admin) ---------------- */
function showUsersAdmin() {
  const roleOpts = r => ['technik', 'dispecer', 'admin'].map(x =>
    `<option value="${x}" ${x === r ? 'selected' : ''}>${{ admin: 'Administrátor', dispecer: 'Dispečer', technik: 'Technik' }[x]}</option>`).join('');
  const cals = state.calendars.filter(c => c.active);
  const calOf = uid => state.calendars.find(c => c.owner_id === uid);
  const calOpts = (sel, forInvite) => `<option value="">${forInvite ? '— bez podkalendáře —' : '—'}</option>` + cals.map(c => {
    const owner = c.owner_id && state.profiles.find(p => p.id === c.owner_id);
    const taken = forInvite && owner ? ` (${owner.full_name || owner.email})` : '';
    return `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}${esc(taken)}</option>`;
  }).join('');
  const rows = state.profiles.map(p => `
    <tr data-id="${p.id}">
      <td><input name="full_name" value="${esc(p.full_name)}"></td>
      <td style="font-size:12px">${esc(p.email)}</td>
      <td><input name="phone" value="${esc(p.phone)}"></td>
      <td><select name="role">${roleOpts(p.role)}</select></td>
      <td><select name="cal">${calOpts(calOf(p.id)?.id, false)}</select></td>
      <td style="white-space:nowrap"><button class="small u-save">Uložit</button> <button class="small u-link" title="Poslat e-mail s odkazem na nastavení hesla">Odkaz na heslo</button></td>
    </tr>`).join('');
  openModal(`
    <h2>Uživatelé</h2>
    <form id="inv-form" class="invite-box">
      <h3>Pozvat nového uživatele</h3>
      <div class="grid">
        <label>E-mail<input type="email" name="email" required autocomplete="off" placeholder="jmeno@suptel.cz"></label>
        <label>Jméno v aplikaci<input name="full_name" placeholder="podle podkalendáře"></label>
        <label>Podkalendář<select name="calendar_id">${calOpts(null, true)}</select></label>
        <label>Role<select name="role">${roleOpts('technik')}</select></label>
      </div>
      <p class="hint">Uživateli přijde e-mail s odkazem na nastavení hesla. Podkalendář určuje, které akce jsou „jeho“ – dostává k nim upozornění a smí je upravovat.</p>
      <div class="actions"><button type="submit" class="primary" id="inv-send">Poslat pozvánku</button></div>
      <p id="inv-msg" class="msg" aria-live="polite"></p>
    </form>
    <div style="overflow-x:auto"><table class="table-list">
      <thead><tr><th>Jméno</th><th>E-mail</th><th>Telefon</th><th>Role</th><th>Podkalendář</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p id="u-msg" class="msg" aria-live="polite"></p>
    <div class="actions"><button id="u-close">Zavřít</button></div>`);
  $('#u-close').addEventListener('click', closeModal);

  // Jméno se předvyplní podle zvoleného podkalendáře
  const form = $('#inv-form');
  const nameIn = form.elements.full_name, calSel = form.elements.calendar_id;
  const syncName = () => { if (!nameIn.dataset.touched) nameIn.value = cals.find(c => c.id === Number(calSel.value))?.name || ''; };
  nameIn.addEventListener('input', () => { nameIn.dataset.touched = '1'; });
  calSel.addEventListener('change', syncName); syncName();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#inv-send'), msg = $('#inv-msg');
    const f = form.elements;
    const calId = Number(f.calendar_id.value) || null;
    const cal = calId && state.calendars.find(c => c.id === calId);
    if (cal?.owner_id) {
      const o = state.profiles.find(p => p.id === cal.owner_id);
      if (!confirm(`Podkalendář ${cal.name} už patří uživateli ${o?.full_name || o?.email || '?'}. Přeřadit ho novému uživateli?`)) return;
    }
    btn.disabled = true; msg.className = 'msg'; msg.textContent = 'Odesílám pozvánku…';
    try {
      const { data: { session } } = await sb.auth.getSession();
      const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/invite-user`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: CFG.SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token || ''}` },
        body: JSON.stringify({ email: f.email.value, full_name: f.full_name.value, role: f.role.value, calendar_id: calId, redirect_to: location.origin + location.pathname })
      });
      const out = await r.json().catch(() => ({}));
      if (r.status === 404) throw new Error('Funkce pro pozvánky ještě není nasazená v Supabase.');
      if (r.status === 502 || r.status === 504) {
        // e-mail se odesílá pomalu – pozvánka většinou projde, jen odpověď nestihla dorazit
        await loadBaseData();
        if (state.profiles.some(p => (p.email || '').toLowerCase() === f.email.value.trim().toLowerCase())) {
          toast('Pozvánka se odesílala déle. Uživatel je vytvořený – zkontrolujte mu roli a podkalendář.', 7000);
          showUsersAdmin();
          return;
        }
      }
      if (!r.ok) throw new Error(out.error || `Chyba ${r.status}`);
      await loadBaseData();
      toast(`Pozvánka odeslána na ${f.email.value}`);
      showUsersAdmin();
      if (out.warning) toast(out.warning);
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message === 'Failed to fetch' ? 'Server pro pozvánky není dostupný (funkce invite-user není nasazená?).' : err.message;
      btn.disabled = false;
    }
  });

  $$('.u-link', $('#modal')).forEach(btn => btn.addEventListener('click', async () => {
    const p = state.profiles.find(x => x.id === btn.closest('tr').dataset.id);
    if (!p?.email) return;
    btn.disabled = true;
    const { error } = await sb.auth.resetPasswordForEmail(p.email, { redirectTo: location.origin + location.pathname });
    btn.disabled = false;
    if (error) { $('#u-msg').textContent = /rate|seconds/i.test(error.message) ? 'Odkaz už byl před chvílí odeslán, zkuste to za minutu.' : error.message; return; }
    toast(`Odkaz na nastavení hesla odeslán na ${p.email}`);
  }));
  $$('.u-save', $('#modal')).forEach(btn => btn.addEventListener('click', async () => {
    const tr = btn.closest('tr');
    const get = n => tr.querySelector(`[name=${n}]`);
    const uid = tr.dataset.id;
    const upd = { full_name: get('full_name').value.trim(), phone: get('phone').value.trim() || null, role: get('role').value };
    const { error } = await sb.from('profiles').update(upd).eq('id', uid);
    if (error) { $('#u-msg').textContent = error.message; return; }
    // podkalendář: odebrat starý, přiřadit nový
    const newCal = Number(get('cal').value) || null, oldCal = calOf(uid)?.id || null;
    if (newCal !== oldCal) {
      if (oldCal) { const r1 = await sb.from('calendars').update({ owner_id: null }).eq('id', oldCal); if (r1.error) { $('#u-msg').textContent = r1.error.message; return; } }
      if (newCal) { const r2 = await sb.from('calendars').update({ owner_id: uid }).eq('id', newCal); if (r2.error) { $('#u-msg').textContent = r2.error.message; return; } }
    }
    Object.assign(state.profiles.find(x => x.id === uid), upd);
    await loadBaseData();
    toast('Uloženo');
  }));
}

/* ---------------- Import z Teamupu (ICS) ---------------- */
function showImport() {
  const cals = editableCalendars();
  openModal(`
    <h2>Import z Teamupu</h2>
    <p class="hint">V Teamupu: Settings → Calendar Links → u odkazu zvolte iCalendar feed, otevřete ho v prohlížeči a uložte jako .ics. Nejlépe exportovat každý podkalendář zvlášť a importovat ho do odpovídajícího podkalendáře zde.</p>
    <label>Soubor .ics<input id="imp-file" type="file" accept=".ics,text/calendar"></label>
    <label style="margin-top:10px">Cílový podkalendář<select id="imp-cal">${cals.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    <label class="check" style="margin-top:10px"><input id="imp-future" type="checkbox" checked> Jen akce od dneška dál</label>
    <p id="imp-msg" class="msg" aria-live="polite"></p>
    <div class="actions"><button id="imp-close">Zavřít</button><button id="imp-go" class="primary">Importovat</button></div>`);
  $('#imp-close').addEventListener('click', closeModal);
  $('#imp-go').addEventListener('click', async () => {
    const msg = $('#imp-msg');
    const file = $('#imp-file').files[0];
    if (!file) { msg.textContent = 'Vyberte soubor.'; return; }
    const calId = Number($('#imp-cal').value);
    let items = parseIcs(await file.text());
    if ($('#imp-future').checked) { const t = startOfDay(new Date()); items = items.filter(i => i.end > t); }
    if (items.length === 0) { msg.textContent = 'V souboru nejsou žádné akce k importu.'; return; }
    const skipped = items.filter(i => i.recurring).length;
    const rows = items.map(i => ({
      calendar_ids: [calId],
      kind: 'teren',
      title: i.summary || '(bez názvu)',
      start_at: i.start.toISOString(),
      end_at: i.end.toISOString(),
      all_day: i.allDay,
      location: i.location || null,
      description: i.description || null
    }));
    msg.style.color = 'var(--muted)';
    msg.textContent = `Importuji ${rows.length} akcí…`;
    for (let k = 0; k < rows.length; k += 200) {
      const { error } = await sb.from('events').insert(rows.slice(k, k + 200));
      if (error) { msg.style.color = ''; msg.textContent = 'Chyba: ' + error.message; return; }
    }
    msg.textContent = `Hotovo: ${rows.length} akcí.` + (skipped ? ` Pozor: ${skipped} opakovaných akcí bylo naimportováno jen jako první výskyt.` : '');
    refreshEvents();
  });
}

function parseIcs(text) {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const unescape = v => v.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
  const parseDate = (params, value) => {
    if (/VALUE=DATE(;|$)/i.test(params) || /^\d{8}$/.test(value)) {
      return { date: new Date(+value.slice(0, 4), +value.slice(4, 6) - 1, +value.slice(6, 8)), allDay: true };
    }
    const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
    if (!m) return null;
    const [, y, mo, d, h, mi, s, z] = m.map((x, i) => (i > 0 && i < 7 ? Number(x) : x));
    // Bez Z (TZID nebo floating) bereme jako místní čas – pro Teamup s časovou zónou Praha správně
    return { date: z ? new Date(Date.UTC(y, mo - 1, d, h, mi, s)) : new Date(y, mo - 1, d, h, mi, s), allDay: false };
  };
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.start) {
        if (!cur.end) cur.end = cur.allDay ? addDays(cur.start, 1) : new Date(cur.start.getTime() + 3600000);
        out.push(cur);
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const left = line.slice(0, idx), value = line.slice(idx + 1);
    const [name, ...rest] = left.split(';');
    const params = rest.join(';');
    switch (name.toUpperCase()) {
      case 'SUMMARY': cur.summary = unescape(value); break;
      case 'LOCATION': cur.location = unescape(value); break;
      case 'DESCRIPTION': cur.description = unescape(value); break;
      case 'RRULE': cur.recurring = true; break;
      case 'DTSTART': { const p = parseDate(params, value); if (p) { cur.start = p.date; cur.allDay = p.allDay; } break; }
      case 'DTEND': { const p = parseDate(params, value); if (p) cur.end = p.date; break; }
    }
  }
  return out;
}

// Plovoucí šipka „na dnešek“ (jako v Teamupu): ukáže se jen mimo dnešek, míří směrem k dnešku
function updateTodayFab() {
  const b = $('#today-fab'); if (!b) return;
  const today = startOfDay(new Date()), sel = startOfDay(state.selDay || today);
  const weekMode = state.view === 'calendar' && state.agendaMode === 'week';
  const onToday = weekMode ? Math.abs(startOfWeekMon(sel) - startOfWeekMon(today)) < 3600000 : sel.getTime() === today.getTime();
  b.classList.toggle('show', !onToday);
  b.classList.toggle('back', sel > today); // dnešek je vlevo → šipka doleva
}
function startOfWeekMon(d) { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)).getTime(); }
$('#today-fab')?.addEventListener('click', () => {
  state.selDay = startOfDay(new Date());
  const el = state.view === 'timeline' ? $('#tl-mobile') : $('#agenda');
  Promise.resolve(el._rerender ? el._rerender() : refreshEvents()).then(() => {
    const t = state.selDay, key = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    const dayEl = state.agendaMode === 'week' && state.view === 'calendar' && document.getElementById('day-' + key);
    if (dayEl) dayEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); else window.scrollTo({ top: 0, behavior: 'smooth' });
  });
});

// Spodní panely (detail akce, filtr, menu): zavření stažením dolů za horní část
function enableSheetDrag(sheet, close) {
  let y0 = null, dy = 0, t0 = 0, active = false;
  sheet.addEventListener('touchstart', e => {
    if (!isMobile() || e.touches.length !== 1) return;
    const top = sheet.getBoundingClientRect().top;
    const onHandle = e.touches[0].clientY - top < 48;           // horní pruh
    if (!onHandle && sheet.scrollTop > 0) return;               // jinak jen když je obsah odrolovaný nahoru
    if (!onHandle && e.target.closest('input, textarea, select, .day-strip')) return;
    y0 = e.touches[0].clientY; dy = 0; t0 = Date.now(); active = false;
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (!active && dy > 8) active = true;
    if (!active) return;
    if (dy < 0) { sheet.style.transform = ''; return; }
    if (e.cancelable) e.preventDefault();
    sheet.style.transition = 'none';
    sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: false });
  const end = () => {
    if (y0 === null) return;
    const fast = dy / Math.max(Date.now() - t0, 1) > 0.5;
    y0 = null;
    if (!active) return;
    sheet.style.transition = 'transform .2s ease-out';
    if (dy > 110 || (fast && dy > 40)) {
      sheet.style.transform = 'translateY(100%)';
      setTimeout(() => { close(); sheet.style.transform = ''; sheet.style.transition = ''; }, 180);
    } else {
      sheet.style.transform = '';
      setTimeout(() => { sheet.style.transition = ''; }, 220);
    }
  };
  sheet.addEventListener('touchend', end, { passive: true });
  sheet.addEventListener('touchcancel', end, { passive: true });
}
enableSheetDrag($('#modal'), closeModal);
enableSheetDrag($('#sidebar'), () => { $('#sidebar').classList.remove('open'); syncBackdrop(); });
enableSheetDrag($('#user-dropdown'), () => { closeUserMenu(); syncBackdrop(); });

/* ---------------- Start ---------------- */


(async () => {
  if (CFG.SUPABASE_URL.includes('VAS-PROJEKT')) {
    showScreen('login');
    $('#login-msg').textContent = 'Nejdřív doplňte údaje Supabase do souboru config.js.';
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  handleSession(session);
})();

/* ---------------- Analytika používání aplikace ---------------- */
// Zapisuje se jen: kdo, kdy, zařízení, nainstalováno/prohlížeč, verze, offline, klepnutí na upozornění.
const USAGE_QUEUE = 'usageQueue', USAGE_LAST = 'usageLastOpen', USAGE_GAP = 30 * 60 * 1000;
let appVersion = null;
function usagePlatform() {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'Android';
  if (/iphone|ipod/i.test(ua)) return 'iPhone';
  if (/ipad/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/windows/i.test(ua)) return 'Windows';
  if (/macintosh/i.test(ua)) return 'Mac';
  if (/linux/i.test(ua)) return 'Linux';
  return 'Jiné';
}
function isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
function getAppVersion() {
  if (appVersion) return Promise.resolve(appVersion);
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return latestVersion().then(v => (appVersion = v)); // první spuštění, service worker ještě neřídí stránku
  return new Promise(resolve => {
    const done = v => { navigator.serviceWorker.removeEventListener('message', onMsg); clearTimeout(t); if (v) appVersion = v; resolve(v || null); };
    const onMsg = e => { if (e.data?.version) done(e.data.version); };
    const t = setTimeout(() => done(null), 1500);
    navigator.serviceWorker.addEventListener('message', onMsg);
    sw.postMessage('GET_VERSION');
  });
}
async function trackUsage(kind) {
  if (!state.user) return;
  if (kind === 'open') {
    const last = storeGet(USAGE_LAST, 0);
    if (Date.now() - last < USAGE_GAP) return;
    storeSet(USAGE_LAST, Date.now());
  }
  const row = {
    kind, at: new Date().toISOString(), platform: usagePlatform(), standalone: isStandalone(),
    version: await getAppVersion(), offline: !navigator.onLine || OFF.on
  };
  const q = storeGet(USAGE_QUEUE, []);
  q.push({ ...row, user_id: state.user.id });
  storeSet(USAGE_QUEUE, q.slice(-50));
  flushUsage();
}
let flushingUsage = false;
async function flushUsage() {
  if (flushingUsage || !state.user || state.cacheMode || !navigator.onLine) return;
  const q = storeGet(USAGE_QUEUE, []).filter(r => r.user_id === state.user.id && Date.now() - Date.parse(r.at) < 3 * 86400000);
  if (!q.length) { storeSet(USAGE_QUEUE, []); return; }
  flushingUsage = true;
  try {
    const { error } = await sb.from('app_events').insert(q);
    if (!error) storeSet(USAGE_QUEUE, []);
  } finally { flushingUsage = false; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') trackUsage('open'); });
window.addEventListener('online', () => setTimeout(flushUsage, 3000));
navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'open-event') trackUsage('push_click'); });

// Obrazovka pro admina
async function latestVersion() {
  try { return (await (await fetch('sw.js', { cache: 'no-store' })).text()).match(/VERSION\s*=\s*'([^']+)'/)?.[1] || null; }
  catch { return null; }
}
async function showUsageAdmin() {
  if (!isAdmin()) return;
  openModal('<h2>Používání aplikace</h2><p class="hint">Načítám…</p>');
  $('#modal').classList.add('wide', 'usage');
  const since = addDays(startOfDay(new Date()), -29);
  const [ov, ev, latest] = await Promise.all([
    sb.rpc('admin_usage_overview'),
    sb.from('app_events').select('user_id,at,kind,platform,standalone,version,offline').gte('at', since.toISOString()).order('at').limit(20000),
    latestVersion()
  ]);
  if (ov.error || ev.error) {
    $('#modal').innerHTML = `<h2>Používání aplikace</h2><p class="msg err">${esc((ov.error || ev.error).message)}</p><div class="actions"><button class="primary" id="ua-close">Zavřít</button></div>`;
    $('#ua-close').addEventListener('click', closeModal);
    return;
  }
  const users = ov.data, events = ev.data;
  const today = toDateInput(new Date()), d7 = addDays(startOfDay(new Date()), -6);
  const by = new Map(users.map(u => [u.id, { opens: 0, push: 0, offline: 0, days30: new Set(), days7: new Set(), last: null }]));
  const perDay = new Map();
  for (const e of events) {
    const s = by.get(e.user_id); if (!s) continue;
    const d = new Date(e.at), key = toDateInput(d);
    if (e.kind === 'open') { s.opens++; if (e.offline) s.offline++; } else s.push++;
    s.days30.add(key); if (d >= d7) s.days7.add(key);
    if (!s.last || d > new Date(s.last.at)) s.last = e;
    if (!perDay.has(key)) perDay.set(key, new Set());
    perDay.get(key).add(e.user_id);
  }
  const n = users.length;
  const activeToday = perDay.get(today)?.size || 0;
  const active7 = [...by.values()].filter(s => s.days7.size).length;
  const installed = [...by.values()].filter(s => s.last?.standalone).length;
  const pushOn = users.filter(u => u.push_devices > 0).length;

  // Graf: aktivní uživatelé po dnech (30 dní)
  const days = [...Array(30)].map((_, i) => addDays(since, i));
  const max = Math.max(1, n);
  const bw = 100 / 30;
  const bars = days.map((d, i) => {
    const v = perDay.get(toDateInput(d))?.size || 0, h = v / max * 100;
    const we = d.getDay() === 0 || d.getDay() === 6;
    return `<rect x="${(i * bw + bw * 0.15).toFixed(2)}" y="${(100 - h).toFixed(2)}" width="${(bw * 0.7).toFixed(2)}" height="${Math.max(h, v ? 0 : 1.2).toFixed(2)}" rx="0.6" class="${v ? (we ? 'we' : '') : 'zero'}"><title>${esc(d.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }))}: ${v} ${plural(v, 'uživatel', 'uživatelé', 'uživatelů')}</title></rect>`;
  }).join('');
  const ticks = days.map((d, i) => (29 - i) % 7 === 0 ? `<span style="left:${((i + 0.5) * bw).toFixed(2)}%">${d.getDate()}. ${d.getMonth() + 1}.</span>` : '').join('');

  const ROLE = { admin: 'admin', dispecer: 'dispečer', technik: 'technik' };
  const rows = users.map(u => {
    const s = by.get(u.id), warn = [];
    const accepted = u.has_password || !!u.last_sign_in_at;
    const invite = accepted ? '<span class="ok">✓ přijata</span>'
      : `<span class="bad">čeká</span><small>pozváno ${esc(u.invited_at ? fmtAgo(new Date(u.invited_at)) : '?')}</small>`;
    if (!accepted) warn.push('pozvánka');
    const lastAt = s.last ? new Date(s.last.at) : null;
    const lastTxt = lastAt ? esc(fmtAgo(lastAt)) : u.last_sign_in_at ? `<small>přihlášení ${esc(fmtAgo(new Date(u.last_sign_in_at)))}</small>` : '<span class="muted">nikdy</span>';
    const dev = s.last ? `${esc(s.last.platform || '?')}<small>${s.last.standalone ? 'nainstalovaná' : 'v prohlížeči'}</small>` : '<span class="muted">—</span>';
    const old = s.last?.version && latest && s.last.version !== latest;
    const ver = s.last?.version ? `<span class="${old ? 'bad' : ''}">${esc(s.last.version)}</span>${old ? '<small>stará verze</small>' : ''}` : '<span class="muted">—</span>';
    const push = u.push_devices > 0 ? `<span class="ok">zapnuto</span>${u.push_devices > 1 ? `<small>${u.push_devices} zařízení</small>` : ''}` : '<span class="bad">vypnuto</span>';
    return `<tr class="${!accepted || old || !u.push_devices ? 'has-warn' : ''}">
      <td><b>${esc(u.full_name || u.email)}</b><small>${esc(u.email)} · ${esc(ROLE[u.role] || u.role)}</small></td>
      <td>${invite}</td>
      <td>${lastTxt}</td>
      <td class="num">${s.days7.size} / ${s.days30.size}<small>${s.opens} otevř.${s.offline ? ` · ${s.offline} offline` : ''}</small></td>
      <td>${dev}</td>
      <td>${ver}</td>
      <td>${push}${s.push ? `<small>${s.push}× otevřeno z upoz.</small>` : ''}</td>
      <td class="num">${u.comments}<small>${u.reactions} reakcí</small></td>
    </tr>`;
  }).join('');

  $('#modal').innerHTML = `
    <h2>Používání aplikace</h2>
    <div class="kpis">
      <div><b>${activeToday}</b><span>aktivních dnes</span></div>
      <div><b>${active7}<small>/${n}</small></b><span>aktivních za 7 dní</span></div>
      <div><b>${installed}<small>/${n}</small></b><span>má nainstalováno</span></div>
      <div><b>${pushOn}<small>/${n}</small></b><span>má upozornění</span></div>
    </div>
    <h3 class="usage-h">Aktivní uživatelé po dnech <small>posledních 30 dní</small></h3>
    <div class="usage-chart"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Aktivní uživatelé po dnech">${bars}</svg><div class="ticks">${ticks}</div></div>
    <div class="usage-table"><table class="table-list">
      <thead><tr><th>Uživatel</th><th>Pozvánka</th><th>Naposledy</th><th>Aktivní dny<small>7 / 30</small></th><th>Zařízení</th><th>Verze</th><th>Upozornění</th><th>Komentáře</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">Aktuální verze: ${esc(latest || '?')}. Aktivita se zaznamenává od 23. 12. 2026 (otevření aplikace, nejvýš jednou za 30 minut na zařízení); bez polohy a bez obsahu. Záznamy starší než rok se mažou.</p>
    <div class="actions"><button class="primary" id="ua-close">Zavřít</button></div>`;
  $('#ua-close').addEventListener('click', closeModal);
}

/* ---------------- Nabídka „Nainstalovat aplikaci“ ---------------- */
const INSTALL_SNOOZE = 14 * 86400000; // po zavření křížkem znovu nabídnout za 14 dní
function isIosBrowser() {
  const ua = navigator.userAgent;
  return (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) && !isStandalone();
}
function maybeShowInstall() {
  if (!state.user || isStandalone() || $('#install-bar')) return;
  if (Date.now() - storeGet('installDismissed', 0) < INSTALL_SNOOZE) return;
  const prompt = window.__installPrompt;
  const ios = !prompt && isIosBrowser();
  if (!prompt && !ios) return;
  const bar = document.createElement('div');
  bar.id = 'install-bar';
  bar.className = 'install-bar';
  bar.setAttribute('role', 'dialog');
  bar.setAttribute('aria-label', 'Nainstalovat aplikaci');
  const share = '<svg class="ios-share" viewBox="0 0 24 24" aria-label="Sdílet"><path d="M12 15V3m0 0L8 7m4-4 4 4M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
  bar.innerHTML = `<img src="icons/icon-192.png" alt="" class="ib-icon">
    <div class="ib-text"><b>Nainstalovat aplikaci</b>
      <span>${ios ? `Klepněte na ${share} <b>Sdílet</b> a pak <b>Přidat na plochu</b>.` : 'Spuštění z plochy, upozornění a práce i bez signálu.'}</span></div>
    ${ios ? '' : '<button type="button" class="ib-go">Instalovat</button>'}
    <button type="button" class="ib-x" aria-label="Teď ne">✕</button>`;
  const close = () => { bar.classList.add('out'); setTimeout(() => bar.remove(), 200); };
  bar.querySelector('.ib-x').addEventListener('click', () => { storeSet('installDismissed', Date.now()); close(); });
  bar.querySelector('.ib-go')?.addEventListener('click', async () => {
    const p = window.__installPrompt;
    if (!p) { close(); return; }
    p.prompt();
    const choice = await p.userChoice.catch(() => null);
    window.__installPrompt = null; // událost jde použít jen jednou
    if (choice?.outcome !== 'accepted') storeSet('installDismissed', Date.now());
    close();
  });
  document.body.appendChild(bar);
}
document.addEventListener('install-available', () => maybeShowInstall());
document.addEventListener('install-done', () => { $('#install-bar')?.remove(); toast('Aplikace je nainstalovaná – najdete ji na ploše.'); });

/* ---------------- Rozpis dovolených ---------------- */
// Vidí všichni; přidávat, upravovat a mazat smí admin a dispečer.
async function fetchVacations(from, to) {
  if (!state.cacheMode) {
    const { data, error } = await sb.from('events').select('*')
      .eq('kind', 'volno').eq('all_day', true)
      .lt('start_at', to.toISOString()).gt('end_at', from.toISOString()).order('start_at');
    if (!error) return data;
    if (!isNetErr(error)) throw error;
    setOffline(true);
  }
  return cachedEvents(from, to).filter(isVacation).sort((a, b) => a.start_at.localeCompare(b.start_at));
}

async function showVacationView(opts = {}) {
  const today = startOfDay(new Date());
  const showPast = !!opts.past;
  const from = showPast ? addDays(today, -365) : addDays(today, -14), to = addDays(today, 400);
  const filter = opts.cal ?? storeGet('vacFilter', 0);
  let list = [];
  try { list = await fetchVacations(from, to); }
  catch (err) { toast('Chyba načítání: ' + err.message); return; }
  const active = state.calendars.filter(c => c.active).sort((a, b) => calSortKey(a) - calSortKey(b));
  list = list.filter(e => e.calendar_ids.some(id => calById(id)?.active) && (!filter || e.calendar_ids.includes(filter)));
  const editor = isEditor() && !isReadOnly();
  const mine = id => calById(id)?.owner_id === state.user.id;
  const chip = id => { const c = calById(id); return `<span class="ocv-tech${mine(id) ? ' me' : ''}" style="--c:${esc(c?.color || '#888')}">${esc(c?.name || '?')}</span>`; };

  // Kdo je na dovolené teď / tento týden
  const now = list.filter(e => vacCovers(e, today));
  const nowHtml = now.length
    ? vacCalIds(now).map(id => { const e = now.find(x => x.calendar_ids.includes(id)); return `<span class="vac-now">${chip(id)} do ${esc(dm(vacLast(e)))}</span>`; }).join('')
    : '<span class="hint">Dnes nikdo.</span>';

  // Seznam po měsících (podle začátku)
  const groups = new Map();
  for (const e of list) {
    const d = new Date(e.start_at), k = `${d.getFullYear()}-${d.getMonth()}`;
    if (!groups.has(k)) groups.set(k, { label: d.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' }), items: [] });
    groups.get(k).items.push(e);
  }
  const rows = [...groups.values()].map(g => `<h3 class="vac-month">${esc(g.label)}</h3>` + g.items.map(e => {
    const a = new Date(e.start_at), b = vacLast(e), wd = workDays(a, b);
    const past = b < today, cur = vacCovers(e, today);
    const note = e.title && !/^dovolená$/i.test(e.title.trim()) ? `<small class="vac-note">${esc(e.title)}</small>` : '';
    const ids = e.calendar_ids.filter(id => calById(id)?.active);
    return `<div class="vac-row${past ? ' past' : ''}${cur ? ' cur' : ''}${ids.some(mine) ? ' mine' : ''}${editor ? ' edit' : ''}" ${editor ? `data-vac-edit="${e.id}" role="button" tabindex="0"` : ''}>
      <div class="vac-when"><b>${esc(vacRange(e))}</b><small>${wd} ${plural(wd, 'pracovní den', 'pracovní dny', 'pracovních dní')}${cur ? ' · probíhá' : ''}</small></div>
      <div class="vac-who">${ids.map(chip).join(' ')}${note}</div>
      ${editor ? '<span class="vac-go">›</span>' : ''}
    </div>`;
  }).join('')).join('') || `<p class="hint">${filter ? 'Tento technik nemá zapsanou žádnou dovolenou.' : 'Žádné zapsané dovolené.'}</p>`;

  openModal(`
    <h2>${VAC_ICON} Rozpis dovolených</h2>
    <div class="vac-today"><b>Dnes na dovolené:</b> ${nowHtml}</div>
    <div class="vac-tools">
      <select id="vac-filter" aria-label="Technik"><option value="0">Všichni technici</option>${active.map(c => `<option value="${c.id}" ${c.id === filter ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <label class="check"><input type="checkbox" id="vac-past" ${showPast ? 'checked' : ''}> i starší</label>
      ${editor ? '<button id="vac-add" class="primary small">+ Přidat dovolenou</button>' : ''}
    </div>
    <div class="vac-list">${rows}</div>
    ${!isEditor() ? '<p class="hint">Dovolenou zapisuje dispečer nebo admin.</p>' : ''}
    <div class="actions"><button id="vac-close" class="primary">Zavřít</button></div>`);
  $('#modal').classList.add('wide');
  $('#vac-close').addEventListener('click', closeModal);
  $('#vac-filter').addEventListener('change', e => { const v = Number(e.target.value); storeSet('vacFilter', v); showVacationView({ cal: v, past: showPast }); });
  $('#vac-past').addEventListener('change', e => showVacationView({ cal: filter, past: e.target.checked }));
  $('#vac-add')?.addEventListener('click', () => openVacationForm(null, { cal: filter, past: showPast }));
  $$('[data-vac-edit]').forEach(r => {
    const open = () => openVacationForm(list.find(x => x.id === Number(r.dataset.vacEdit)), { cal: filter, past: showPast });
    r.addEventListener('click', open);
    r.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

function openVacationForm(row, back = {}) {
  if (!isEditor()) return;
  if (isReadOnly()) { toast('Bez signálu nejde rozpis upravovat.'); return; }
  const isNew = !row;
  const a = row ? new Date(row.start_at) : startOfDay(new Date());
  const b = row ? vacLast(row) : a;
  const sel = row ? row.calendar_ids : (back.cal ? [back.cal] : []);
  const techs = state.calendars.filter(c => c.active).sort((x, y) => calSortKey(x) - calSortKey(y));
  const chips = techs.map(c => `<label class="tech-chip" style="--c:${esc(c.color)}"><input type="checkbox" name="cal" value="${c.id}" ${sel.includes(c.id) ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('');
  openModal(`
    <h2>${VAC_ICON} ${isNew ? 'Přidat dovolenou' : 'Upravit dovolenou'}</h2>
    ${row?.teamup_id ? '<div class="teamup-note">Tahle dovolená je z Teamupu. Úpravu zde přepíše další změna v Teamupu – zatím ji raději upravte v Teamupu.</div>' : ''}
    <form id="vac-form" class="grid">
      <fieldset class="full techs"><legend>Technik *</legend><div class="chips">${chips}</div></fieldset>
      <label>Od *<input name="from" type="date" required value="${toDateInput(a)}"></label>
      <label>Do (včetně) *<input name="to" type="date" required value="${toDateInput(b)}"></label>
      <p class="full hint" id="vac-days"></p>
      <label class="full">Poznámka<input name="title" value="${esc(row?.title || 'Dovolená')}" maxlength="120"></label>
      <p id="vac-msg" class="msg full" aria-live="polite"></p>
    </form>
    <div class="actions">
      ${!isNew ? '<button id="vac-del" class="danger left">Smazat</button>' : ''}
      <button id="vac-back">Zpět</button>
      <button id="vac-save" class="primary">Uložit</button>
    </div>`);
  const form = $('#vac-form'), msg = $('#vac-msg');
  const parse = v => { const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d); };
  const showDays = () => {
    if (!form.from.value || !form.to.value) return;
    const s = parse(form.from.value), l = parse(form.to.value);
    if (l < s) { $('#vac-days').textContent = ''; return; }
    const wd = workDays(s, l), all = Math.round((l - s) / 864e5) + 1;
    $('#vac-days').textContent = `${all} ${plural(all, 'den', 'dny', 'dní')}, z toho ${wd} ${plural(wd, 'pracovní', 'pracovní', 'pracovních')}`;
  };
  form.from.addEventListener('change', () => { if (form.to.value < form.from.value) form.to.value = form.from.value; showDays(); delete form.dataset.confirmed; });
  form.to.addEventListener('change', () => { showDays(); delete form.dataset.confirmed; });
  showDays();
  $('#vac-back').addEventListener('click', () => showVacationView(back));
  $('#vac-save').addEventListener('click', async () => {
    const ids = $$('input[name=cal]:checked', form).map(x => Number(x.value));
    if (!ids.length) { msg.textContent = 'Vyberte technika.'; return; }
    if (!form.from.value || !form.to.value) { msg.textContent = 'Vyplňte datum od a do.'; return; }
    const s = parse(form.from.value), e = addDays(parse(form.to.value), 1);
    if (!(e > s)) { msg.textContent = 'Datum „do“ musí být stejné nebo pozdější než „od“.'; return; }
    if (form.dataset.confirmed !== '1') {
      const conflicts = await findConflicts(ids, s, e, row?.id);
      if (conflicts.length) {
        msg.innerHTML = `<span class="warn"><b>Pozor, v té době už má naplánováno:</b><br>${conflicts.map(esc).join('<br>')}</span>`;
        form.dataset.confirmed = '1';
        $('#vac-save').textContent = 'Uložit i tak';
        return;
      }
    }
    const payload = { title: form.title.value.trim() || 'Dovolená', calendar_ids: ids, kind: 'volno', status: 'potvrzeno', all_day: true, start_at: s.toISOString(), end_at: e.toISOString() };
    $('#vac-save').disabled = true;
    const res = isNew ? await sb.from('events').insert(payload) : await sb.from('events').update(payload).eq('id', row.id);
    $('#vac-save').disabled = false;
    if (res.error) { msg.textContent = 'Chyba: ' + res.error.message; return; }
    toast('Uloženo');
    refreshEvents();
    showVacationView(back);
  });
  $('#vac-del')?.addEventListener('click', async () => {
    if (!confirm(`Opravdu smazat dovolenou ${vacRange(row)} (${evNames(row)})?`)) return;
    const { error } = await sb.from('events').delete().eq('id', row.id);
    if (error) { msg.textContent = 'Chyba: ' + error.message; return; }
    toast('Smazáno');
    refreshEvents();
    showVacationView(back);
  });
}
