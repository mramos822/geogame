-- Lookups by these columns had no index and scanned the whole table.
-- Undo: drop index public.friendships_user_b_status_idx, public.matches_host_id_idx,
--       public.matches_guest_id_idx, public.lobby_members_user_id_idx;
create index if not exists friendships_user_b_status_idx on public.friendships (user_b, status);
create index if not exists matches_host_id_idx on public.matches (host_id);
create index if not exists matches_guest_id_idx on public.matches (guest_id);
create index if not exists lobby_members_user_id_idx on public.lobby_members (user_id);
