/* Ukázkový režim: náhrada Supabase s daty v paměti (nic se neukládá na server) */
(() => {
  const pad = n => String(n).padStart(2, '0');
  // Ukázková data jsou poskládaná kolem dneška: „den 1“ = dnes
  const monday = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 1); return d; })();
  const at = (day, h, m = 0) => { const d = new Date(monday); d.setDate(d.getDate() + day); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const dayAt = day => at(day, 0);

  const ME = 'u-marek';
  const db = {
    profiles: [
      { id: 'u-marek', email: 'marek@firma.cz', full_name: 'Mára', phone: '+420 777 100 200', role: 'admin', ics_token: '6f1c2b9e-4d3a-4c55-9a77-1e2f3a4b5c6d' },
      { id: 'u-petr', email: 'pepa@firma.cz', full_name: 'Pepa', phone: '+420 777 100 201', role: 'technik', ics_token: '11111111-2222-3333-4444-555555555555' },
      { id: 'u-jan', email: 'jarda@firma.cz', full_name: 'Jarda', phone: '+420 777 100 202', role: 'technik', ics_token: '66666666-7777-8888-9999-000000000000' },
      { id: 'u-tomas', email: 'tomas@firma.cz', full_name: 'Tomáš', phone: '+420 777 100 203', role: 'technik', ics_token: '22222222-3333-4444-5555-666666666666' },
      { id: 'u-matej', email: 'matej@firma.cz', full_name: 'Matěj', phone: '+420 777 100 204', role: 'technik', ics_token: '33333333-4444-5555-6666-777777777777' },
      { id: 'u-vojta', email: 'vojta@firma.cz', full_name: 'Vojta', phone: '+420 777 100 205', role: 'technik', ics_token: '44444444-5555-6666-7777-888888888888' },
      { id: 'u-marek2', email: 'marek.b@firma.cz', full_name: 'Marek', phone: '+420 777 100 206', role: 'technik', ics_token: '55555555-6666-7777-8888-999999999999' },
      { id: 'u-eva', email: 'eva@firma.cz', full_name: 'Eva (dispečink)', phone: '+420 777 100 210', role: 'dispecer', ics_token: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }
    ],
    // Názvy a barvy podle skutečného Teamup kalendáře SUPTel-DISK Hradec Králové
    calendars: [
      { id: 8, name: 'DISK', color: '#D8135A', owner_id: null, active: true, sort: 0 },
      { id: 3, name: 'Jarda', color: '#CE1212', owner_id: 'u-jan', active: true, sort: 1 },
      { id: 1, name: 'Mára', color: '#88B347', owner_id: 'u-marek', active: true, sort: 2 },
      { id: 7, name: 'Marek', color: '#9D3283', owner_id: 'u-marek2', active: true, sort: 3 },
      { id: 5, name: 'Matěj', color: '#F16C20', owner_id: 'u-matej', active: true, sort: 4 },
      { id: 2, name: 'Pepa', color: '#F6C811', owner_id: 'u-petr', active: true, sort: 5 },
      { id: 4, name: 'Tomáš', color: '#2D850E', owner_id: 'u-tomas', active: true, sort: 6 },
      { id: 6, name: 'Vojta', color: '#0080A6', owner_id: 'u-vojta', active: true, sort: 7 }
    ],
    events: [],
    oncall: [],
    oncall_swaps: [],
    push_subscriptions: [],
    event_comments: [],
    comment_reactions: [{ comment_id: 1, user_id: 'u-petr', emoji: '💙' }, { comment_id: 1, user_id: 'u-jan', emoji: '💙' }, { comment_id: 3, user_id: 'u-jan', emoji: '🤬' }, { comment_id: 2, user_id: 'u-eva', emoji: '💎' }, { comment_id: 2, user_id: 'u-marek', emoji: '😂' }]
  };

  let nextId = 1;
  const ev = (cals, title, start_at, end_at, extra = {}) => db.events.push({
    id: nextId++, calendar_ids: cals, kind: 'teren', status: 'potvrzeno', title, start_at, end_at, all_day: false, location: null,
    contact_name: null, contact_phone: null, description: null, ticket_ref: null, ticket_url: null, folder_url: null,
    created_by: 'u-eva', updated_at: new Date().toISOString(), ...extra
  });

  // včera
  ev([1], 'Výměna routeru Cisco → Huawei', at(0, 8), at(0, 11), { location: 'Jičín, Husova 112', contact_name: 'p. Dvořák', contact_phone: '+420 603 111 222', ticket_ref: 'T-24811', description: 'Pobočka, VPN do centrály. Starou konfiguraci zálohovat před výměnou.' });
  ev([2], 'Servis LTE linky', at(0, 9), at(0, 10, 30), { location: 'Hořice, Komenského 540', contact_name: 'pí Malá', contact_phone: '+420 604 333 444', ticket_ref: 'T-24790' });
  ev([3], 'Kontrola Ubiquiti spoje', at(0, 13), at(0, 15), { location: 'Hradec Králové, Gočárova 1250', contact_phone: '+420 739 777 888' });
  ev([4], 'Příprava konfigurací pro Tchibo', at(0, 8), at(0, 16), { kind: 'kancelar', location: 'Kancelář', description: '5× Huawei AR611 – konfigurace podle šablony v1004.' });
  // dnes
  ev([1], 'Porucha – výpadek VPN', at(1, 7, 30), at(1, 9), { location: 'Nová Paka, Pražská 1430', contact_name: 'p. Novák', contact_phone: '+420 731 555 666', ticket_ref: 'T-24830', description: 'Zákazník hlásí výpadky každé ráno kolem 7:00.' });
  ev([1, 2], 'Instalace Racom spoje', at(1, 10), at(1, 15), { location: 'Dvůr Králové n. L., Riegrova 8', contact_name: 'p. Horák', contact_phone: '+420 736 444 555', ticket_ref: 'T-24799', description: 'Dva technici – montáž na stožár.' });
  { const n = new Date(); const a = new Date(n); a.setMinutes(0, 0, 0); a.setHours(n.getHours() - 1); const b = new Date(a); b.setHours(a.getHours() + 2);
    ev([3], 'Kontrola LTE záložní linky', a.toISOString(), b.toISOString(), { location: 'Hořice, nám. Jiřího z Poděbrad 342', contact_name: 'p. Beneš', contact_phone: '+420 605 222 333', ticket_ref: 'T-24868' }); }
  ev([4], 'Kancelář – dokumentace a předávací protokoly', at(1, 8), at(1, 16), { kind: 'kancelar', location: 'Kancelář' });
  // další dny
  ev([3, 4], 'Výměna Huawei – nová konfigurace', at(2, 8), at(2, 12), { location: 'Jaroměř, Náměstí ČSA 16', ticket_ref: 'T-24805' });
  ev([2], 'Přeložení přípojky', at(2, 10), at(2, 13), { location: 'Hořice, Riegrova 1101' });
  ev([1], 'Školení – nové Huawei řady', at(3, 9), at(3, 12), { kind: 'kancelar', location: 'Kancelář' });
  ev([3], 'Servis po bouřce', at(3, 13), at(3, 16), { location: 'Miletín, Náměstí 3', ticket_ref: 'T-24842' });
  ev([1, 2, 3], 'Instalace nové pobočky', at(4, 8), at(4, 14), { location: 'Trutnov, Horská 45', ticket_ref: 'T-24850' });
  ev([2], 'Dovolená', dayAt(6), dayAt(9), { kind: 'volno', all_day: true });
  ev([3], 'Lékař', at(3, 7), at(3, 10), { kind: 'lekar' });
  ev([4], 'Instalace wttx V2 – TRAFICON', at(2, 9), at(2, 12), { location: 'Hlinsko, Poličská 1545 okr. Chrudim', contact_phone: '+420 602 111 999' });
  ev([1], 'Dovolená – odpoledne', at(4, 13), at(4, 16), { kind: 'volno' });
  // další technici z reálného kalendáře
  ev([5], 'Instalace B2B – Hradec Králové', at(1, 9), at(1, 12), { location: 'Hradec Králové, Gočárova 1250', ticket_ref: 'T-24870' });
  ev([5, 6], 'Výměna antény – stožár', at(2, 8), at(2, 13), { location: 'Jaroměř, Náměstí ČSA 16', ticket_ref: 'T-24871' });
  ev([6], 'Servis TLP', at(1, 13), at(1, 15), { location: 'Špindlerův Mlýn, Špindlerovská 264' });
  ev([7], 'Průzkum lokality', at(1, 8), at(1, 10, 30), { location: 'Pardubice, U Zámečku 27' });
  ev([7], 'Instalace wttx V2', at(3, 9), at(3, 12), { location: 'Rychnov nad Kněžnou, Hrdinů odboje 1606' });
  ev([8], 'Vánoční večírek', at(4, 12), at(4, 17), { kind: 'kancelar', location: 'Kancelář', description: 'Společná akce celé firmy.' });
  ev([3], 'Vyzvednutí HW', at(1, 8), at(1, 9), { location: 'Kancelář' });
  // Rezervace termínů (akce ještě nedomluvené)
  ev([2], 'Rezervace – výměna routeru Vodafone', at(2, 13), at(2, 16), { status: 'rezervace', location: 'Jičín (upřesní se)', description: 'Čeká se na potvrzení termínu od zákazníka.' });
  ev([1, 3], 'Rezervace – instalace LTE záložní linky', at(5, 8), at(5, 12), { status: 'rezervace', location: 'Hradec Králové' });
  ev([4], 'Rezervace – servis Racom', at(9, 10), at(9, 13), { status: 'rezervace' });
  ev([1], 'Výměna routeru u zákazníka', at(8, 8), at(8, 10), { location: 'Lázně Bělohrad, Pardubická 210', ticket_ref: 'T-24861' });
  ev([3], 'Servis LTE', at(9, 9), at(9, 11), { location: 'Jičín, 17. listopadu 30' });

  // Komentáře
  { const ago = m => new Date(Date.now() - m * 60000).toISOString();
    db.event_comments.push(
      { id: 1, event_id: 6, user_id: 'u-eva', body: 'Zákazník potvrdil, klíče od stožáru budou na vrátnici.', created_at: ago(180) },
      { id: 2, event_id: 6, user_id: 'u-petr', body: 'Beru s sebou i náhradní anténu, minule byla vadná.', created_at: ago(95) },
      { id: 3, event_id: 5, user_id: 'u-eva', body: 'Výpadky hlásí i dnes ráno, prosím zkontrolovat i LTE zálohu.', created_at: ago(40) }); }

  // Pohotovosti po týdnech (pondělí)
  const mon = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; })();
  const wk = n => { const d = new Date(mon); d.setDate(d.getDate() + 7 * n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  db.oncall.push({ week_start: wk(-1), cal_ids: [2, 4] }, { week_start: wk(0), cal_ids: [1, 3] }, { week_start: wk(1), cal_ids: [5, 6] }, { week_start: wk(2), cal_ids: [7, 2] });
  // Záskok: ve středu tohoto týdne drží pohotovost Pepa místo Máry
  { const d = new Date(mon); d.setDate(d.getDate() + 2); db.oncall_swaps.push({ id: 1, day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, out_cal: 1, in_cal: 2 }); }

  const listeners = [];
  const session = { user: { id: ME, email: 'marek@firma.cz' } };
  let loggedIn = true;

  function query(table) {
    const st = { filters: [], orders: [], op: 'select', payload: null, single: false };
    const api = {
      select() { return api; },
      eq(k, v) { st.filters.push(r => r[k] === v || (r[k] != null && String(r[k]) === String(v))); return api; },
      in(k, arr) { st.filters.push(r => arr.includes(r[k])); return api; },
      lt(k, v) { st.filters.push(r => r[k] < v); return api; },
      gt(k, v) { st.filters.push(r => r[k] > v); return api; },
      gte(k, v) { st.filters.push(r => r[k] >= v); return api; },
      overlaps(k, arr) { st.filters.push(r => (r[k] || []).some(x => arr.includes(x))); return api; },
      upsert(p, opts) { st.op = 'upsert'; st.payload = p; st.key = opts?.onConflict || 'week_start'; return api; },
      order(k) { st.orders.push(k); return api; },
      limit() { return api; },
      lte(k, v) { st.filters.push(r => r[k] <= v); return api; },
      not() { return api; },
      single() { st.single = true; return api; },
      insert(p) { st.op = 'insert'; st.payload = p; return api; },
      update(p) { st.op = 'update'; st.payload = p; return api; },
      delete() { st.op = 'delete'; return api; },
      then(res, rej) { return new Promise(r => setTimeout(r, 60)).then(exec).then(res, rej); }
    };
    function exec() {
      const rows = db[table] || (db[table] = []);
      const match = r => st.filters.every(f => f(r));
      const copy = o => JSON.parse(JSON.stringify(o));
      if (st.op === 'insert') {
        const items = Array.isArray(st.payload) ? st.payload : [st.payload];
        for (const it of items) {
          const row = { id: table === 'profiles' ? 'u-' + Date.now() : (Math.max(0, ...rows.map(r => r.id)) + 1), ...it };
          if (table === 'events') Object.assign(row, { created_by: ME, updated_at: new Date().toISOString() });
          if (table === 'event_comments' || table === 'comment_reactions') Object.assign(row, { user_id: ME, created_at: new Date().toISOString() });
          rows.push(row);
        }
        return { data: null, error: null };
      }
      if (st.op === 'upsert') {
        if (table === 'oncall' && db.profiles.find(p => p.id === ME).role !== 'admin') return { data: null, error: { message: 'Pohotovosti může upravovat jen administrátor' } };
        for (const it of (Array.isArray(st.payload) ? st.payload : [st.payload])) {
          const ex = rows.find(r => r[st.key] === it[st.key]);
          ex ? Object.assign(ex, it) : rows.push({ ...it });
        }
        return { data: null, error: null };
      }
      if (st.op === 'update') {
        if (table === 'profiles' && 'role' in st.payload && db.profiles.find(p => p.id === ME).role !== 'admin') {
          const target = rows.find(match);
          if (target && target.role !== st.payload.role) return { data: null, error: { message: 'Roli může měnit jen administrátor' } };
        }
        rows.filter(match).forEach(r => Object.assign(r, st.payload, table === 'events' ? { updated_at: new Date().toISOString() } : {}));
        return { data: null, error: null };
      }
      if (st.op === 'delete') {
        db[table] = rows.filter(r => !match(r));
        if (table === 'calendars') { db.events.forEach(e => { e.calendar_ids = e.calendar_ids.filter(id => db.calendars.some(c => c.id === id)); }); db.events = db.events.filter(e => e.calendar_ids.length); db.oncall = db.oncall.filter(o => o.cal_ids.every(id => db.calendars.some(c => c.id === id))); }
        return { data: null, error: null };
      }
      let out = rows.filter(match).map(copy);
      for (const k of [...st.orders].reverse()) out.sort((a, b) => (a[k] ?? '') > (b[k] ?? '') ? 1 : (a[k] ?? '') < (b[k] ?? '') ? -1 : 0);
      if (st.single) return out.length ? { data: out[0], error: null } : { data: null, error: { message: 'Nenalezeno' } };
      return { data: out, error: null };
    }
    return api;
  }

  window.DEMO = {
    db,
    setRole(role) { db.profiles.find(p => p.id === ME).role = role; },
    session
  };

  window.supabase = {
    createClient() {
      return {
        from: query,
        async rpc() { return { data: [], error: null }; },
        auth: {
          async getSession() { return { data: { session: loggedIn ? session : null } }; },
          onAuthStateChange(cb) {
            listeners.push(cb);
            setTimeout(() => cb('INITIAL_SESSION', loggedIn ? session : null), 0);
            return { data: { subscription: { unsubscribe() {} } } };
          },
          async signInWithPassword() { loggedIn = true; listeners.forEach(cb => cb('SIGNED_IN', session)); return { error: null }; },
          async signOut() { loggedIn = false; listeners.forEach(cb => cb('SIGNED_OUT', null)); return { error: null }; },
          async resetPasswordForEmail() { return { error: null }; },
          async updateUser() { return { error: null }; }
        },
        channel() { const ch = { on() { return ch; }, subscribe() { return ch; } }; return ch; },
        removeChannel() {}
      };
    }
  };

  // V náhledu nejsou dostupná systémová okna – potvrzení automaticky
  window.confirm = () => true;
})();
