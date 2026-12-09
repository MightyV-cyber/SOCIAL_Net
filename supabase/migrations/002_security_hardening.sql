-- =====================================================================
-- SocialNet – Sicherheits-Härtung (Teil 2, nach schema.sql ausführen)
-- 1. Inhaber-Schutz: Ein Inhaber-Konto, das kein anderer Admin sperren,
--    entrechten, bearbeiten oder löschen kann. Nur der Inhaber vergibt Admin-Rechte.
-- 2. Admin-Rechte wirken nur mit aktiver 2FA (aal2).
-- 3. Bild-URLs nur aus dem eigenen Ordner im eigenen Speicher (kein Tracking über fremde Server).
-- 4. Spam-Bremse: Limits pro Minute/Stunde für Beiträge, Kommentare, Nachrichten usw.
-- 5. Gesperrte Nutzer können ihr Profil nicht mehr ändern; Likes/Kommentare/Nachrichten
--    nur auf sichtbare Beiträge bzw. an sichtbare Personen.
-- Idempotent: kann mehrfach ausgeführt werden.
-- =====================================================================

-- ---------- 1. Inhaber ----------
alter table public.profiles add column if not exists is_owner boolean not null default false;
-- Höchstens ein Inhaber
create unique index if not exists profiles_single_owner on public.profiles (is_owner) where is_owner;

-- Beim ersten Einspielen wird der älteste Admin zum Inhaber.
update public.profiles set is_owner = true
where id = (select id from public.profiles where is_admin order by created_at limit 1)
  and not exists (select 1 from public.profiles where is_owner);

-- ---------- 2. Admin nur mit 2FA ----------
create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
     and coalesce((select is_admin from public.profiles where id = (select auth.uid())), false)
$$;

create or replace function private.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select (select private.is_admin())
     and coalesce((select is_owner from public.profiles where id = (select auth.uid())), false)
$$;

-- Darf der aktuelle Admin Person t moderieren?
-- Normale Admins: nur normale Mitglieder. Inhaber: alle außer sich selbst.
create or replace function private.can_moderate(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (select private.is_admin())
     and t is distinct from (select auth.uid())
     and ((select private.is_owner())
          or not exists (select 1 from public.profiles where id = t and (is_admin or is_owner)))
$$;

create or replace function private.can_moderate_folder(f text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when f ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then private.can_moderate(f::uuid)
              else (select private.is_admin()) end
$$;

create or replace function private.protect_profile() returns trigger
language plpgsql security definer set search_path = public as $$
declare uid uuid := (select auth.uid());
begin
  new.id := old.id; new.created_at := old.created_at;
  if uid is null then return new; end if;            -- SQL Editor / Server: alles erlaubt
  new.is_owner := old.is_owner;                       -- Inhaber nur per SQL Editor änderbar
  if old.is_owner and uid <> old.id then
    raise exception 'Das Inhaber-Konto kann nur vom Inhaber geändert werden.' using errcode = '42501';
  end if;
  if not (select private.is_admin()) then
    new.is_admin := old.is_admin; new.verified := old.verified; new.banned := old.banned;
  else
    if not (select private.is_owner()) then
      new.is_admin := old.is_admin;                   -- nur der Inhaber vergibt/entzieht Admin
      if old.is_admin then new.banned := old.banned; end if;
    end if;
    if uid = old.id then new.banned := old.banned; end if;
  end if;
  -- Aussperr-Schutz
  if uid = old.id and old.is_admin and not new.is_admin then new.is_admin := true; end if;
  return new;
end $$;

create or replace function public.admin_delete_user(target uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if not private.can_moderate(target) then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from auth.users where id = target;
end $$;

-- ---------- 3. Bild-URLs ----------
create or replace function private.own_media(url text, owner uuid) returns boolean
language sql immutable set search_path = '' as $$
  select url is null or (
    starts_with(url, 'https://dllxdngexzdieibbkxmx.supabase.co/storage/v1/object/public/media/' || owner::text || '/')
    and url !~ '["''<>\s()\\]' and position('..' in url) = 0 and char_length(url) <= 500)
$$;

create or replace function private.check_media() returns trigger
language plpgsql security definer set search_path = '' as $$
declare owner uuid; url text; old_url text;
begin
  if tg_table_name = 'profiles' then
    owner := new.id; url := new.avatar_url;
    if tg_op = 'UPDATE' then old_url := old.avatar_url; end if;
  else
    owner := new.author; url := new.image_url;
    if tg_op = 'UPDATE' then old_url := old.image_url; end if;
  end if;
  if url is distinct from old_url and not private.own_media(url, owner) then
    raise exception 'Ungültige Bild-Adresse.' using errcode = '22023';
  end if;
  return new;
end $$;

-- "zz_" damit der Trigger nach protect_* läuft (Trigger feuern alphabetisch)
drop trigger if exists zz_check_media on public.profiles;
create trigger zz_check_media before update on public.profiles
  for each row execute function private.check_media();
drop trigger if exists zz_check_media on public.posts;
create trigger zz_check_media before insert or update on public.posts
  for each row execute function private.check_media();
drop trigger if exists zz_check_media on public.stories;
create trigger zz_check_media before insert or update on public.stories
  for each row execute function private.check_media();

-- ---------- 4. Spam-Bremse ----------
-- Argumente: Limit, Zeitfenster, Spalte mit dem Autor
create or replace function private.rate_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); n int;
begin
  if uid is null then return new; end if;
  execute format('select count(*) from public.%I where %I = $1 and created_at > now() - $2::interval',
                 tg_table_name, tg_argv[2])
    into n using uid, tg_argv[1];
  if n >= tg_argv[0]::int then
    raise exception 'Zu viele Aktionen in kurzer Zeit – bitte warte einen Moment.' using errcode = 'P0001', hint = 'rate_limit';
  end if;
  return new;
end $$;

drop trigger if exists rate_limit on public.posts;
create trigger rate_limit before insert on public.posts
  for each row execute function private.rate_limit('10', '10 minutes', 'author');
drop trigger if exists rate_limit on public.comments;
create trigger rate_limit before insert on public.comments
  for each row execute function private.rate_limit('30', '10 minutes', 'author');
drop trigger if exists rate_limit on public.messages;
create trigger rate_limit before insert on public.messages
  for each row execute function private.rate_limit('40', '5 minutes', 'sender');
drop trigger if exists rate_limit on public.stories;
create trigger rate_limit before insert on public.stories
  for each row execute function private.rate_limit('15', '1 hour', 'author');
drop trigger if exists rate_limit on public.follows;
create trigger rate_limit before insert on public.follows
  for each row execute function private.rate_limit('100', '1 hour', 'follower');
drop trigger if exists rate_limit on public.likes;
create trigger rate_limit before insert on public.likes
  for each row execute function private.rate_limit('300', '1 hour', 'user_id');

create index if not exists posts_author_created_idx    on public.posts (author, created_at);
create index if not exists comments_author_created_idx on public.comments (author, created_at);
create index if not exists stories_author_created_idx  on public.stories (author, created_at);
create index if not exists follows_follower_created_idx on public.follows (follower, created_at);
create index if not exists likes_user_created_idx      on public.likes (user_id, created_at);

-- ---------- 5. Policies ----------
drop policy if exists "profiles update" on public.profiles;
create policy "profiles update" on public.profiles for update to authenticated
  using ((select private.aal_ok()) and ((id = (select auth.uid()) and not banned) or private.can_moderate(id)))
  with check (id = (select auth.uid()) or private.can_moderate(id));

drop policy if exists "posts update" on public.posts;
create policy "posts update" on public.posts for update to authenticated
  using ((select private.is_active()) and (author = (select auth.uid()) or private.can_moderate(author)));
drop policy if exists "posts delete" on public.posts;
create policy "posts delete" on public.posts for delete to authenticated
  using ((select private.aal_ok()) and (author = (select auth.uid()) or private.can_moderate(author)));

drop policy if exists "likes insert" on public.likes;
create policy "likes insert" on public.likes for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_active())
              and exists (select 1 from public.posts p where p.id = post_id));
drop policy if exists "likes delete" on public.likes;
create policy "likes delete" on public.likes for delete to authenticated
  using ((select private.aal_ok()) and (user_id = (select auth.uid()) or private.can_moderate(user_id)));

drop policy if exists "comments insert" on public.comments;
create policy "comments insert" on public.comments for insert to authenticated
  with check (author = (select auth.uid()) and (select private.is_active())
              and exists (select 1 from public.posts p where p.id = post_id));
drop policy if exists "comments delete" on public.comments;
create policy "comments delete" on public.comments for delete to authenticated using (
  (select private.aal_ok()) and (author = (select auth.uid()) or private.can_moderate(author)
    or exists (select 1 from public.posts p where p.id = post_id and p.author = (select auth.uid()))));

drop policy if exists "follows insert" on public.follows;
create policy "follows insert" on public.follows for insert to authenticated
  with check (follower = (select auth.uid()) and (select private.is_active()) and private.visible(following));
drop policy if exists "follows delete" on public.follows;
create policy "follows delete" on public.follows for delete to authenticated
  using ((select private.aal_ok()) and (follower = (select auth.uid()) or private.can_moderate(follower)));

drop policy if exists "stories delete" on public.stories;
create policy "stories delete" on public.stories for delete to authenticated
  using ((select private.aal_ok()) and (author = (select auth.uid()) or private.can_moderate(author)));

drop policy if exists "messages insert" on public.messages;
create policy "messages insert" on public.messages for insert to authenticated
  with check (sender = (select auth.uid()) and read_at is null and (select private.is_active())
              and private.visible(recipient));

drop policy if exists "saved own" on public.saved;
create policy "saved own" on public.saved for all to authenticated
  using ((select private.aal_ok()) and user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and (select private.aal_ok())
              and exists (select 1 from public.posts p where p.id = post_id));

drop policy if exists "media delete own" on storage.objects;
create policy "media delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and ((storage.foldername(name))[1] = (select auth.uid())::text
         or private.can_moderate_folder((storage.foldername(name))[1])));

-- ---------- Ausführungsrechte ----------
revoke all on function private.is_owner(), private.can_moderate(uuid), private.can_moderate_folder(text),
  private.own_media(text, uuid), private.check_media(), private.rate_limit() from public, anon, authenticated;
grant execute on function private.is_admin(), private.is_owner(), private.can_moderate(uuid),
  private.can_moderate_folder(text) to authenticated;
revoke all on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;

-- is_owner ist lesbar, aber über die API nicht änderbar (Trigger + nur SQL Editor)
