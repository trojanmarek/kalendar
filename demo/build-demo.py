# Sestaví jednosouborový náhled demo/demo.html z docs/ + ukázkových dat
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
pub = root / 'docs'
idx = (pub / 'index.html').read_text(encoding='utf-8')
body = idx.split('<body>')[1].split('<script')[0]
import base64
for rel in ['img/logo.svg', 'img/logo-negativ.svg', 'img/sup.svg', 'icons/icon-192.png']:
    pass
for rel in ['img/logo.svg', 'img/logo-negativ.svg', 'img/sup.svg', 'icons/icon-192.png']:
    b64 = base64.b64encode((pub/rel).read_bytes()).decode()
    mime = 'image/svg+xml' if rel.endswith('.svg') else 'image/png'
    body = body.replace(f'src="{rel}"', f'src="data:{mime};base64,' + b64 + '"')
css = (pub / 'styles.css').read_text(encoding='utf-8')
css = css.replace('url(img/sup.svg)', 'url(data:image/svg+xml;base64,' + base64.b64encode((pub/'img/sup.svg').read_bytes()).decode() + ')')
app = (pub / 'app.js').read_text(encoding='utf-8')
offline = (pub / 'offline.js').read_text(encoding='utf-8')
mock = (root / 'demo' / 'demo-mock.js').read_text(encoding='utf-8')

banner_css = """
html,body{height:100%}
body{display:flex;flex-direction:column}
.screen{flex:1;min-height:0;height:auto}
.demo-bar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:8px 14px;background:#FAEEDA;color:#633806;font-size:14px;border-bottom:1px solid #EF9F27}
.demo-bar select{width:auto;padding:4px 8px;font-size:14px}
.demo-bar label{flex-direction:row;align-items:center;gap:6px;color:#633806;font-size:14px}
.phone-notifs{position:fixed;top:10px;left:50%;transform:translateX(-50%);width:min(380px,calc(100vw - 20px));z-index:500;display:flex;flex-direction:column;gap:8px;pointer-events:none}
.pn{pointer-events:auto;display:flex;gap:10px;align-items:flex-start;background:rgba(245,246,248,.97);backdrop-filter:blur(16px);border-radius:20px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,.25);cursor:pointer;animation:pnIn .45s cubic-bezier(.2,.9,.3,1.2) both;color:#111;text-align:left;border:none;width:100%;font:inherit}
.pn.out{animation:pnOut .3s ease-in forwards}
.pn img{width:38px;height:38px;border-radius:10px;flex-shrink:0}
.pn .pn-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.pn .pn-top{display:flex;justify-content:space-between;font-size:12px;color:#6b7280}
.pn .pn-top b{text-transform:uppercase;letter-spacing:.02em;font-weight:600}
.pn .pn-title{font-weight:700;font-size:15px}
.pn .pn-body{font-size:14px;line-height:1.3;color:#222;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
@keyframes pnIn{from{opacity:0;transform:translateY(-120%) scale(.96)}to{opacity:1;transform:none}}
@keyframes pnOut{to{opacity:0;transform:translateY(-120%)}}
"""
banner = """
<div class="demo-bar">
  <span>Ukázkový náhled s vymyšlenými daty. Změny se neukládají a po obnovení stránky zmizí.</span>
  <label for="demo-role">Zobrazit jako</label>
  <select id="demo-role">
    <option value="admin">Mára – administrátor</option>
    <option value="dispecer">Mára – dispečer</option>
    <option value="technik">Mára – technik</option>
  </select>
  <label for="demo-push">Simulovat upozornění</label>
  <select id="demo-push">
    <option value="">vyberte…</option>
    <option value="new">Nová akce</option>
    <option value="change">Změna akce</option>
    <option value="comment">Nový komentář</option>
    <option value="confirmed">Rezervace potvrzena</option>
    <option value="cancel">Akce zrušena</option>
    <option value="rez">Nepotvrzené rezervace (admin)</option>
  </select>
</div>
<div id="phone-notifs" class="phone-notifs" aria-live="polite"></div>
"""
role_js = r"""
// ---------- Simulace push upozornění (v ostré aplikaci je posílá server, tady jen ukázka vzhledu) ----------
{
  const icon = document.querySelector('link[rel=icon]')?.href || '';
  const fmtWhen = e => { const s = new Date(e.start_at), en = new Date(e.end_at);
    const d = x => x.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' });
    return e.all_day ? d(s) : `${d(s)} ${fmtTime(s)}–${fmtTime(en)}`; };
  window.demoPush = (title, body, eventId) => {
    const box = document.getElementById('phone-notifs');
    const n = document.createElement('button');
    n.className = 'pn';
    n.innerHTML = `<img src="${PN_ICON}" alt=""><span class="pn-txt"><span class="pn-top"><b>Kalendář techniků</b><span>teď</span></span><span class="pn-title"></span><span class="pn-body"></span></span>`;
    n.querySelector('.pn-title').textContent = title;
    n.querySelector('.pn-body').textContent = body;
    const close = () => { n.classList.add('out'); setTimeout(() => n.remove(), 300); };
    n.addEventListener('click', () => { close(); const row = DEMO.db.events.find(e => e.id === eventId); if (row) showEventDetail(JSON.parse(JSON.stringify(row))); });
    box.prepend(n);
    if (navigator.vibrate) try { navigator.vibrate([60, 40, 60]); } catch {}
    setTimeout(close, 7000);
  };
  const mine = () => DEMO.db.events.filter(e => e.calendar_ids.includes(1) && new Date(e.end_at) > new Date()).sort((a, b) => a.start_at.localeCompare(b.start_at));
  const evText = e => [kindPrefix(e.kind) + e.title, fmtWhen(e), e.kind === 'teren' ? e.location : null].filter(Boolean).join(' · ');
  document.getElementById('demo-push').addEventListener('change', ev => {
    const v = ev.target.value; ev.target.value = '';
    const e = mine()[0] || DEMO.db.events[0];
    if (v === 'new') {
      const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); const d2 = new Date(d); d2.setHours(11);
      const row = { id: Math.max(...DEMO.db.events.map(x => x.id)) + 1, calendar_ids: [1], kind: 'teren', status: 'potvrzeno', title: 'Servis Huawei AR611 – výpadek WAN', start_at: d.toISOString(), end_at: d2.toISOString(), all_day: false, location: 'Nová Paka, Pražská 1430', contact_name: 'p. Novák', contact_phone: '+420 731 555 666', ticket_ref: 'T-24890', created_by: 'u-eva', updated_at: new Date().toISOString() };
      DEMO.db.events.push(row); refreshEvents();
      demoPush('Nová akce', evText(row), row.id);
    }
    if (v === 'change') demoPush('Změna akce', evText(e), e.id);
    if (v === 'comment') {
      const c = { id: Date.now(), event_id: e.id, user_id: 'u-eva', body: 'Zákazník volal, ať dorazíte radši až po 10:00 – ráno mají poradu.', created_at: new Date().toISOString() };
      DEMO.db.event_comments.push(c); refreshCommentCounts(); if (state.openEventId === e.id) loadComments(e.id);
      demoPush(`Komentář: ${e.title}`, `Eva (dispečink): ${c.body}`, e.id);
    }
    if (v === 'confirmed') { const r = DEMO.db.events.find(x => x.status === 'rezervace') || e; demoPush('Akce potvrzena', evText(r), r.id); }
    if (v === 'cancel') demoPush('Akce zrušena', evText(e), e.id);
    if (v === 'rez') demoPush('Nepotvrzené rezervace: 2', `2 akce do ${nextWorkingDay().toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' })} jsou stále v rezervaci. Potvrďte je nebo přesuňte.`, null);
  });
  // Když v náhledu napíšete komentář, za chvíli „odpoví“ kolega – i s upozorněním
  const origInsert = DEMO.db.event_comments.push.bind(DEMO.db.event_comments);
  let replying = false;
  DEMO.db.event_comments.push = (...items) => {
    const r = origInsert(...items);
    const c = items[0];
    if (!replying && c && c.user_id === 'u-marek') {
      replying = true;
      setTimeout(() => {
        const ev = DEMO.db.events.find(x => x.id === c.event_id);
        const reply = { id: Date.now(), event_id: c.event_id, user_id: 'u-petr', body: 'Rozumím, díky za info!', created_at: new Date().toISOString() };
        origInsert(reply); replying = false;
        refreshCommentCounts(); if (state.openEventId === c.event_id) loadComments(c.event_id);
        demoPush(`Komentář: ${ev ? ev.title : ''}`, `Pepa: ${reply.body}`, c.event_id);
      }, 3500);
    }
    return r;
  };
}
""" + """
{
  const sel = document.getElementById('demo-role');
  sel.addEventListener('change', () => {
    DEMO.setRole(sel.value);
    closeModal();
    teardown();
    state.user = null;
    handleSession(DEMO.session);
    toast('Role přepnuta: ' + sel.options[sel.selectedIndex].text);
  });
}
"""
config = """window.APP_CONFIG = { SUPABASE_URL: 'https://demo.invalid', SUPABASE_ANON_KEY: 'demo', APP_NAME: 'Kalendář techniků', TIMEZONE: 'Europe/Prague', TICKET_URL_TEMPLATE: 'https://tikety.firma.local/ticket/{id}' };"""

pn_icon = 'data:image/png;base64,' + base64.b64encode((pub/'icons'/'icon-192.png').read_bytes()).decode()
role_js = role_js.replace('PN_ICON', "'" + pn_icon + "'")
html = f"""<!DOCTYPE html>
<html lang="cs">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kalendář techniků – náhled</title>
<meta name="claude:search" content="Ukázkový náhled sdíleného kalendáře pro servisní techniky po vzoru Teamupu. Podkalendáře pro jednotlivé techniky, týdenní a měsíční zobrazení, pohled technici po dnech, detail akce s navigací a voláním. Lze přepínat roli administrátor, dispečer a technik.">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Carlito:ital,wght@0,400;0,700;1,400&display=swap">
<style>{css}{banner_css}</style>
</head>
<body>
{banner}
{body}
<script>{mock}</script>
<script src="https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@fullcalendar/core@6.1.15/locales/cs.global.min.js"></script>
<script>{config}</script>
<script>{offline}</script>
<script>{app}</script>
<script>{role_js}</script>
</body>
</html>
"""
(root / 'demo' / 'demo.html').write_text(html, encoding='utf-8')
print('demo.html', len(html))
