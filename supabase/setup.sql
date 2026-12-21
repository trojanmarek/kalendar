-- Spustit po schema.sql: adresa Edge Functions tohoto projektu (bgzocajnltbojberouii nahraďte ID projektu)
insert into public.app_config (name, value)
  values ('functions_url', 'https://bgzocajnltbojberouii.supabase.co/functions/v1')
  on conflict (name) do update set value = excluded.value;
