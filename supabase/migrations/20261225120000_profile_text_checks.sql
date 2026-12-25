-- Second barrier against stored XSS (the first one is escHtml in the client):
-- a profile can no longer hold a name, avatar or customization code that isn't
-- plain. Until now only change_username validated the name; signing up straight
-- through the API, or updating avatar_url, accepted anything.
-- All 699 existing profiles already satisfy every rule (checked 2026-12-25).
--
-- Undo: alter table public.profiles
--         drop constraint profiles_username_format,
--         drop constraint profiles_avatar_url_format,
--         drop constraint profiles_customize_codes_format;
alter table public.profiles
  add constraint profiles_username_format
    check (username ~ '^[a-zA-Z0-9]{4,12}$'),
  add constraint profiles_avatar_url_format
    check (avatar_url is null
      or avatar_url ~ '^https://(xituwurshmaqsnnnrdhx\.supabase\.co/storage/v1/object/public/avatars|imgs\.crazygames\.com)/[A-Za-z0-9._~/%?=&+-]+$'),
  add constraint profiles_customize_codes_format
    check (coalesce(frame_code, '0001') ~ '^[0-9]{4}$'
       and coalesce(card_code,  '0001') ~ '^[0-9]{4}$'
       and coalesce(cell_code,  '0001') ~ '^[0-9]{4}$'
       and coalesce(panel_code, '0001') ~ '^[0-9]{4}$');
