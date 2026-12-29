# Kalendář techniků – SUPTel-DISK

Sdílený kalendář pro techniky po vzoru Teamupu. Jedna webová aplikace: na počítači admin/dispečink, v mobilu aplikace pro techniky (PWA, instaluje se na plochu).

**Provoz:** aplikace na GitHub Pages, databáze a serverové funkce v Supabase (Frankfurt, EU). Obojí zdarma, bez limitu uživatelů.

## Co umí
- podkalendáře techniků s barvami, zobrazení Den (sloupce techniků) / Týden (bez víkendu, lze zapnout) / Měsíc / Technici
- akce pro jednoho i víc techniků, typ **Terén / Kancelář / Volno / Lékař**, volno i na hodiny
- **rezervace termínu** (akce ještě nedomluvená) – admin vidí počet a varování na další pracovní den (minulé nepotvrzené se nehlásí)
- **pohotovost** – vždy 2 technici na týden Po–Ne + záskoky po dnech (upravuje jen admin na webu)
- upozornění na **kolize**, **komentáře** s emoji reakcemi
- **push upozornění** do mobilu (nová / změněná / zrušená akce, komentář, potvrzená rezervace, odpolední kontrola rezervací)
- navigace do oblíbené aplikace technika (Google Mapy, Waze, Mapy.com, Apple Mapy), úprava adres pro navigaci
- osobní **ICS odkaz** pro Google / Outlook / iPhone kalendář, **import z Teamupu**

## Struktura
```
docs/                         webová aplikace (GitHub Pages ji servíruje ze složky docs/)
docs/config.js                ← adresa a veřejný klíč Supabase
supabase/schema.sql           databáze, oprávnění (RLS), triggery, plánovač
supabase/setup.sql            adresa Edge Functions projektu
supabase/functions/ics        ICS odběr kalendáře
supabase/functions/notify     push upozornění (volá ho databáze)
supabase/functions/rezervace-kontrola   odpolední kontrola rezervací (pg_cron)
demo/                         ukázkový náhled s vymyšlenými daty
```

## Nasazení

### 1. Supabase
1. Nový projekt, region **Central EU (Frankfurt)**.
2. **SQL Editor:** spustit celý `supabase/schema.sql`, pak `supabase/setup.sql` (s ID projektu).
3. **Edge Functions:** vytvořit funkce `ics`, `notify`, `rezervace-kontrola` (obsah `index.ts`) a u každé **vypnout „Verify JWT“** – přístup chrání vlastní tajný klíč nebo osobní token.
4. **Authentication → Sign In / Providers:** vypnout „Allow new users to sign up“.
5. **Authentication → URL Configuration:** Site URL = adresa aplikace na GitHub Pages.
6. **Authentication → Emails → SMTP Settings:** zapnout vlastní SMTP (Brevo). Bez něj Supabase neposílá pozvánky ani obnovu hesla nikomu mimo tým projektu.

Tajné klíče (webhook, VAPID pro push) se vygenerují samy a uloží do tabulky `app_secrets` – nic se ručně nekopíruje.

### 2. Brevo (e-maily)
Účet na brevo.com → SMTP & API → SMTP klíč. Do Supabase: host `smtp-relay.brevo.com`, port `587`, uživatel = přihlašovací e-mail Brevo, heslo = SMTP klíč, odesílatel = ověřená adresa.

### 3. GitHub Pages
1. Repozitář `kalendar` (celý projekt).
2. V `docs/config.js` je `SUPABASE_URL` a **publishable** klíč (veřejný – data chrání RLS).
3. Settings → Pages → Deploy from a branch → `main` / `/docs`.
4. Adresa aplikace: https://trojanmarek.github.io/kalendar/

### 4. První spuštění
1. Supabase → Authentication → Users → **Invite user** → váš e-mail. **První uživatel je automaticky admin.**
2. Odkaz v e-mailu → nastavit heslo.
3. V aplikaci: Podkalendáře (technici + barvy), pak pozvat techniky a přiřadit je k podkalendářům.

## Přechodná synchronizace s Teamupem
Dokud se nové akce zadávají v Teamupu, funkce `teamup-sync` je každých 10 minut přebírá do kalendáře (jednosměrně, Teamup je hlavní zdroj):
- nové, změněné a smazané akce z Teamupu se promítnou do aplikace (technici dostanou upozornění),
- akce založené přímo v aplikaci se nemění,
- akce z teamupového kalendáře DISK se jménem Káťa v názvu jdou do kalendáře Káťa (v Teamupu vlastní nemá),
- změnu akce z Teamupu provedenou v aplikaci přepíše další změna v Teamupu.

Adresa iCalendar feedu Teamupu je uložená v databázi (`app_secrets.teamup_ics_url`), ne v repozitáři. Migrace: `supabase/migrace/2026-12-21-teamup-sync.sql`.

**Ukončení** (až se Teamup přestane používat): v SQL Editoru spustit
`select cron.unschedule('teamup-sync'); delete from public.app_secrets where name = 'teamup_ics_url';`

## Offline režim (jen ke čtení)

- Aplikace (service worker `docs/sw.js`) má v telefonu uložené své soubory i knihovny z CDN, takže se otevře i úplně bez signálu.
- Data: po každém přihlášení a při změnách se do telefonu (IndexedDB, `docs/offline.js`) uloží akce **týden zpět a ~6 týdnů dopředu**, pohotovosti, záskoky, technici, podkalendáře a počty komentářů.
- Start: hned se ukážou uložená data, čerstvá dorazí na pozadí. Bez signálu se nahoře ukáže proužek **„Offline · data z 7:42 · jen ke čtení“**; přidávání, úpravy a komentáře jsou skryté.
- Navigace (Waze/Mapy) a volání fungují i offline; mapa samotná potřebuje vlastní offline mapy v navigační aplikaci.
- Při odhlášení se uložená data z telefonu smažou.

## Používání aplikace (admin)

- Menu → „Používání aplikace“: aktivní uživatelé, graf po dnech, stav pozvánek, zařízení, verze, upozornění.
- Tabulka `app_events` + funkce `admin_usage_overview()` (migrace `supabase/migrace/2026-12-23-pouzivani-aplikace.sql`). Číst smí jen admin, záznamy starší než rok maže cron `app-events-cleanup`.
- Aplikace zapisuje otevření nejvýš 1× za 30 min na zařízení; otevření bez signálu se odešle později.

## Údržba
- **Zálohy:** bezplatný Supabase nedělá automatické zálohy – nastavit týdenní export (viz níže) nebo Supabase Pro.
- **Uspání:** bezplatný projekt se uspí po týdnu bez aktivity (data zůstanou, obnoví se v dashboardu). Při běžném provozu nenastane.
- Knihovny jsou zafixované na ověřených verzích (FullCalendar 6.1.15, supabase-js 2.120.0) – nic se samo nezmění.

## Vydání nové verze
1. **Aplikace:** v `docs/sw.js` zvednout `VERSION` (např. `1.0.0` → `1.0.1`) a nahrát změny na GitHub. GitHub Pages je vystaví asi do minuty. Otevřeným aplikacím se do 30 minut, nebo hned po návratu do aplikace, ukáže lišta **„Je k dispozici nová verze – Obnovit“**.
2. **Databáze:** změny jako samostatné soubory v `supabase/migrace/`, spustit jednou v SQL Editoru. Před větší změnou udělat zálohu.
3. **Serverové funkce:** vložit nový kód do editoru funkce v Supabase a dát Deploy.
4. **Návrat zpět:** revert commitu v GitHubu (a znovu zvednout `VERSION`).

## Bezpečnost
- Oprávnění hlídá databáze (Row Level Security), ne prohlížeč.
- Roli může měnit jen admin, pohotovosti jen admin, rezervace admin/dispečer.
- Servisní klíč Supabase nikdy nepatří do `config.js` ani do repozitáře.
- ICS odkaz je osobní – při úniku ho uživatel v profilu vygeneruje znovu.
