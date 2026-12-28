-- =====================================================================
-- Rozpis dovolených: celodenní volno (kind = 'volno', all_day) smí
-- přidávat, měnit a mazat jen admin nebo dispečer.
-- Synchronizace z Teamupu (service role, bez přihlášeného uživatele) není omezená.
-- =====================================================================

create or replace function public.guard_vacation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_editor() then
    return coalesce(new, old);
  end if;
  if (tg_op in ('INSERT', 'UPDATE') and new.kind = 'volno' and new.all_day)
     or (tg_op in ('UPDATE', 'DELETE') and old.kind = 'volno' and old.all_day) then
    raise exception 'Dovolenou zapisuje dispečer nebo admin.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists events_guard_vacation on public.events;
create trigger events_guard_vacation
  before insert or update or delete on public.events
  for each row execute function public.guard_vacation();
