// Doplňte údaje ze Supabase: Project Settings → API
// (anon key je veřejný klíč, smí být v prohlížeči – data chrání RLS pravidla v databázi)
window.APP_CONFIG = {
  SUPABASE_URL: 'https://bgzocajnltbojberouii.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_9uOGlDQ3jbBKq9sazVWbtw_Int43V0d',
  APP_NAME: 'Kalendář techniků',
  TIMEZONE: 'Europe/Prague',
  // Odkaz na tiket z čísla tiketu – {id} se nahradí číslem, např. 'https://tikety.firma.local/ticket/{id}'
  // Nechte prázdné, pokud se odkaz zadává ručně. Systém je dostupný jen z firemní sítě / VPN.
  TICKET_URL_TEMPLATE: '',
  // Push upozornění: klíč se načte automaticky ze serveru, není potřeba vyplňovat
  VAPID_PUBLIC_KEY: '',
  // Klíč Mapy.com API (developer.mapy.com) – ověří adresu a uloží souřadnice, navigace pak trefí přesně.
  // Bez klíče se adresa jen upraví do tvaru „ulice číslo, obec“.
  MAPY_API_KEY: ''
};
