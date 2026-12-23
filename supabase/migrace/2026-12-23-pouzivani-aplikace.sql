-- =====================================================================
-- Analytika používání aplikace (jen pro admina)
-- Ukládá se jen: kdo, kdy, jaké zařízení, nainstalováno/prohlížeč, verze,
-- offline a klepnutí na upozornění. Žádná poloha ani obsah. Mazání po roce.
-- =====================================================================

create table if not exists public.app_events (
  id          bigserial primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  at          timestamptz not null default now(),
  kind        text not null check (kind in ('open', 'push_click')),
  platform    text check (char_length(platform) <= 20),
  standalone  boolean,
  version     text check (char_length(version) <= 20),
  offline     boolean not null default false
);
create index if not exists app_events_at_idx on public.app_events (at);
create index if not exists app_events_user_at_idx on public.app_events (user_id, at desc);

alter table public.app_events enable row level security;

-- zapisovat smí každý jen sám za sebe (čas max. 3 dny zpět = otevření bez signálu odeslaná později)
drop policy if exists app_events_insert on public.app_events;
create policy app_events_insert on public.app_events
  for insert to authenticated
  with check (user_id = auth.uid() and at <= now() + interval '5 minutes' and at >= now() - interval '3 days');

-- číst smí jen admin
drop policy if exists app_events_admin on public.app_events;
create policy app_events_admin on public.app_events
  for select to authenticated using (public.is_admin());

-- Přehled uživatelů pro admina: stav pozvánky, poslední přihlášení, upozornění, komentáře
create or replace function public.admin_usage_overview()
returns table (
  id uuid, email text, full_name text, role text,
  invited_at timestamptz, created_at timestamptz, last_sign_in_at timestamptz,
  has_password boolean, push_devices int, comments int, reactions int, nav_app text
)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.is_admin() then
    raise exception 'Jen pro administrátora';
  end if;
  return query
  select p.id, p.email::text, p.full_name::text, p.role::text,
         u.invited_at, u.created_at, u.last_sign_in_at,
         (coalesce(u.encrypted_password, '') <> ''
           or coalesce((u.raw_user_meta_data ->> 'password_set')::boolean, false)) as has_password,
         (select count(*)::int from public.push_subscriptions s where s.user_id = p.id),
         (select count(*)::int from public.event_comments c where c.user_id = p.id),
         (select count(*)::int from public.comment_reactions r where r.user_id = p.id),
         p.nav_app::text
  from public.profiles p
  left join auth.users u on u.id = p.id
  order by p.full_name;
end $$;
revoke all on function public.admin_usage_overview() from public, anon;
grant execute on function public.admin_usage_overview() to authenticated;

-- Úklid: záznamy starší než rok smazat (každou noc ve 3:15)
select cron.unschedule('app-events-cleanup') where exists (select 1 from cron.job where jobname = 'app-events-cleanup');
select cron.schedule('app-events-cleanup', '15 3 * * *', $$delete from public.app_events where at < now() - interval '1 year'$$);
