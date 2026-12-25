-- Server-side validation of profiles.username and profiles.avatar_url (2026-12-24)
--
-- Both are shown to other players and are writable from the public API: the
-- username travels in the sign-up metadata and avatar_url is a plain UPDATE, so
-- the rules in the web forms could be skipped. The client now escapes them
-- (escHtml); this is the second barrier, and also covers older builds.
--  * username: 4-12 letters/digits, same rule as the register form. Checked
--    only when it's set or changed, so older accounts with other names keep
--    working (list them with the query at the end).
--  * avatar_url: only the player's own file in our "avatars" bucket, or the
--    CrazyGames picture that crazygames-auth stores. Anything else is ignored,
--    in the same style as protect_stat_columns.

create or replace function public.is_allowed_avatar_url(p_url text, p_uid uuid)
returns boolean
language sql
immutable
set search_path = public
as $function$
  select p_url is null
      or (length(p_url) <= 500 and (
           p_url ~ ('^https://xituwurshmaqsnnnrdhx\.supabase\.co/storage/v1/object/public/avatars/'
                    || p_uid::text || '/[A-Za-z0-9._-]+(\?t=[0-9]+)?$')
        or p_url ~ '^https://([a-z0-9-]+\.)*crazygames\.com/[A-Za-z0-9._~/?=&%,:@+-]*$'
      ))
$function$;

create or replace function public.validate_profile_identity()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  if tg_op = 'INSERT' or new.username is distinct from old.username then
    if new.username is null or new.username !~ '^[A-Za-z0-9]{4,12}$' then
      raise exception '__invalid_username__';
    end if;
  end if;
  if tg_op = 'INSERT' then
    if not public.is_allowed_avatar_url(new.avatar_url, new.id) then
      new.avatar_url := null;
    end if;
  elsif new.avatar_url is distinct from old.avatar_url
        and not public.is_allowed_avatar_url(new.avatar_url, new.id) then
    new.avatar_url := old.avatar_url;
  end if;
  return new;
end;
$function$;
revoke all on function public.validate_profile_identity() from public, anon, authenticated;

drop trigger if exists validate_profile_identity_trigger on public.profiles;
create trigger validate_profile_identity_trigger
  before insert or update of username, avatar_url on public.profiles
  for each row execute function public.validate_profile_identity();

-- Pictures already stored that don't meet the rule go back to the default one.
-- BEFORE applying, see which ones would be reset:
--   select id, username, avatar_url from public.profiles
--    where not public.is_allowed_avatar_url(avatar_url, id);
update public.profiles set avatar_url = null
 where not public.is_allowed_avatar_url(avatar_url, id);

-- Existing names outside the rule (kept as they are, review by hand):
--   select id, username from public.profiles where username !~ '^[A-Za-z0-9]{4,12}$';
