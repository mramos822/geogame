-- Rooms used to be deleted by AGE (30 min since creation), by every player's
-- browser. Now the server does it every 5 minutes, by ACTIVITY: each member
-- reports in once a minute and a room goes only when nobody in it has done so
-- for 10 minutes.

-- Null until the first report (clients older than this change never report).
alter table public.lobby_members add column if not exists last_seen timestamptz;

-- Server clock on purpose: a player's clock can be wrong.
create or replace function public.touch_lobby(p_lobby uuid)
returns void language sql security definer set search_path = public as $$
  update public.lobby_members set last_seen = now()
  where lobby_id = p_lobby and user_id = auth.uid();
$$;
revoke all on function public.touch_lobby(uuid) from public, anon;
grant execute on function public.touch_lobby(uuid) to authenticated;

-- Same name as before: old clients still call it, and now it's harmless.
create or replace function public.cleanup_stale_lobbies()
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.lobbies l
  where l.status = 'closed'
     -- empty (2 min of margin: the room is created just before its first member)
     or (l.created_at < now() - interval '2 minutes'
         and not exists (select 1 from public.lobby_members m where m.lobby_id = l.id))
     -- nobody inside has shown up for 10 minutes
     or (l.created_at < now() - interval '10 minutes'
         and not exists (
           select 1 from public.lobby_members m
           left join public.profiles p on p.id = m.user_id
           where m.lobby_id = l.id
             and coalesce(m.last_seen, greatest(m.joined_at, least(p.last_active, now())))
                 > now() - interval '10 minutes'));

  -- 1v1 matches: same rules as before, plus invites nobody ever answered.
  delete from public.matches
  where (status in ('abandoned','declined','expired','finished','cancelled')
         and created_at < now() - interval '30 minutes')
     or (status = 'pending' and created_at < now() - interval '1 hour');
  update public.matches set status = 'abandoned'
  where status = 'active' and created_at < now() - interval '45 minutes';
end;
$$;
revoke all on function public.cleanup_stale_lobbies() from public, anon;
grant execute on function public.cleanup_stale_lobbies() to authenticated;

-- Players could delete any room older than 30 minutes, even with people inside.
drop policy if exists lobbies_delete on public.lobbies;
create policy lobbies_delete on public.lobbies for delete using (host_id = auth.uid());

select cron.schedule('cleanup-stale-lobbies', '*/5 * * * *', 'select public.cleanup_stale_lobbies();');

-- Undo:
--   select cron.unschedule('cleanup-stale-lobbies');
--   drop function public.touch_lobby(uuid);
--   alter table public.lobby_members drop column last_seen;
--   (previous function and policy: see the code snapshot of 2026-12-24 / git history)
