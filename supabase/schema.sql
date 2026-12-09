-- =====================================================================
-- SocialNet – Datenbank-Schema für Supabase
-- Einmal komplett im Supabase SQL Editor ausführen (Run).
-- Sicherheit: Row Level Security auf allen Tabellen, 2FA wird
-- serverseitig erzwungen, Admin-Felder sind gegen Manipulation geschützt.
-- =====================================================================

create extension if not exists pgcrypto;

-- Interne Hilfsfunktionen liegen im Schema "private": Es ist NICHT über die API erreichbar.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant usage on schema private to supabase_auth_admin;
  end if;
end $$;

-- ---------- Profile ----------
create table if not exists public.profiles (
  id            uuid primary key references auth.users on delete cascade,
  username      text unique not null check (username ~ '^[a-z0-9_]{3,20}$'),
  name          text not null check (char_length(name) between 1 and 50),
  bio           text not null default '' check (char_length(bio) <= 300),
  city          text not null default '' check (char_length(city) <= 60),
  color         text not null default 'blue' check (color in ('blue','teal','coral','purple','pink','amber')),
  avatar_url    text check (avatar_url is null or char_length(avatar_url) <= 500),
  is_admin      boolean not null default false,
  verified      boolean not null default false,
  banned        boolean not null default false,
  notif_seen_at timestamptz not null default now(),
  created_at    timestamptz not null default now()
);

-- ---------- Hilfsfunktionen ----------
-- Ist der aktuelle Nutzer Admin?
create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = (select auth.uid())), false)
$$;

-- 2FA-Pflicht: Wer 2FA eingerichtet hat, muss mit Code (aal2) angemeldet sein.
create or replace function private.aal_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified')
$$;

-- Darf der Nutzer schreiben? (angemeldet, nicht gesperrt, 2FA ok)
create or replace function private.is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select (select auth.uid()) is not null
     and (select private.aal_ok())
     and exists (select 1 from public.profiles where id = (select auth.uid()) and not banned)
$$;

-- Prüfen, ob ein Benutzername frei ist (auch vor der Registrierung).
create or replace function public.username_available(u text) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where username = lower(u))
$$;
grant execute on function public.username_available(text) to anon, authenticated;

-- Profil automatisch bei Registrierung anlegen.
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare u text; n text; suffix text := substr(replace(new.id::text, '-', ''), 1, 6);
begin
  n := left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), split_part(new.email, '@', 1)), 50);
  u := lower(regexp_replace(coalesce(new.raw_user_meta_data ->> 'username', ''), '[^a-zA-Z0-9_]', '', 'g'));
  if char_length(u) < 3 then u := 'user' || suffix; end if;
  u := left(u, 20);
  if exists (select 1 from public.profiles where username = u) then u := left(u, 14) || suffix; end if;
  insert into public.profiles (id, username, name) values (new.id, u, n);
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- Admin-Felder schützen: Nur Admins (oder der SQL Editor) dürfen sie ändern.
create or replace function private.protect_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.id := old.id; new.created_at := old.created_at;
  if (select auth.uid()) is not null and not (select private.is_admin()) then
    new.is_admin := old.is_admin; new.verified := old.verified; new.banned := old.banned;
  end if;
  -- Admins können sich nicht selbst die Admin-Rechte entziehen (Aussperr-Schutz)
  if (select auth.uid()) = old.id and old.is_admin and not new.is_admin then new.is_admin := true; end if;
  return new;
end $$;
drop trigger if exists protect_profile on public.profiles;
create trigger protect_profile before update on public.profiles
  for each row execute function private.protect_profile();

-- ---------- Inhalte ----------
create table if not exists public.posts (
  id         uuid primary key default gen_random_uuid(),
  author     uuid not null default auth.uid() references public.profiles on delete cascade,
  text       text not null default '' check (char_length(text) <= 3000),
  image_url  text check (image_url is null or char_length(image_url) <= 500),
  mood       text not null default '' check (char_length(mood) <= 40),
  share_of   uuid references public.posts on delete set null,
  pinned     boolean not null default false,
  created_at timestamptz not null default now(),
  edited_at  timestamptz
);
create index if not exists posts_created_idx on public.posts (created_at desc);
create index if not exists posts_author_idx on public.posts (author);

create or replace function private.protect_post() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.author := old.author; new.created_at := old.created_at; new.share_of := old.share_of;
  if not (select private.is_admin()) then new.pinned := old.pinned; end if;
  return new;
end $$;
drop trigger if exists protect_post on public.posts;
create trigger protect_post before update on public.posts
  for each row execute function private.protect_post();

create table if not exists public.likes (
  post_id    uuid not null references public.posts on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.comments (
  id         uuid primary key default gen_random_uuid(),
  post_id    uuid not null references public.posts on delete cascade,
  author     uuid not null default auth.uid() references public.profiles on delete cascade,
  text       text not null check (char_length(text) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists comments_post_idx on public.comments (post_id);

create table if not exists public.follows (
  follower   uuid not null default auth.uid() references public.profiles on delete cascade,
  following  uuid not null references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower, following),
  check (follower <> following)
);

create table if not exists public.stories (
  id         uuid primary key default gen_random_uuid(),
  author     uuid not null default auth.uid() references public.profiles on delete cascade,
  text       text not null default '' check (char_length(text) <= 200),
  bg         text not null default 's1' check (bg in ('s1','s2','s3','s4','s5')),
  image_url  text check (image_url is null or char_length(image_url) <= 500),
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  sender     uuid not null default auth.uid() references public.profiles on delete cascade,
  recipient  uuid not null references public.profiles on delete cascade,
  text       text not null check (char_length(text) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at    timestamptz,
  check (sender <> recipient)
);
create index if not exists messages_recipient_idx on public.messages (recipient, created_at);
create index if not exists messages_sender_idx on public.messages (sender, created_at);

create table if not exists public.saved (
  user_id    uuid not null default auth.uid() references public.profiles on delete cascade,
  post_id    uuid not null references public.posts on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create table if not exists public.settings (
  id       int primary key default 1 check (id = 1),
  announce text not null default '' check (char_length(announce) <= 500)
);
insert into public.settings (id) values (1) on conflict do nothing;

create index if not exists comments_author_idx on public.comments (author);
create index if not exists follows_following_idx on public.follows (following);
create index if not exists likes_user_idx on public.likes (user_id);
create index if not exists posts_share_of_idx on public.posts (share_of);
create index if not exists saved_post_idx on public.saved (post_id);
create index if not exists stories_author_idx on public.stories (author);

-- ---------- Row Level Security ----------
alter table public.profiles enable row level security;
alter table public.posts    enable row level security;
alter table public.likes    enable row level security;
alter table public.comments enable row level security;
alter table public.follows  enable row level security;
alter table public.stories  enable row level security;
alter table public.messages enable row level security;
alter table public.saved    enable row level security;
alter table public.settings enable row level security;

-- Gesperrte Nutzer sind für alle außer Admins unsichtbar
create or replace function private.visible(u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select u = (select auth.uid()) or (select private.is_admin())
      or exists (select 1 from public.profiles where id = u and not banned)
$$;

drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated
  using ((select private.aal_ok()) and private.visible(id));
drop policy if exists "profiles update" on public.profiles;
create policy "profiles update" on public.profiles for update to authenticated
  using ((select private.aal_ok()) and (id = (select auth.uid()) or (select private.is_admin())))
  with check (id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists "posts read" on public.posts;
create policy "posts read" on public.posts for select to authenticated
  using ((select private.aal_ok()) and private.visible(author));
drop policy if exists "posts insert" on public.posts;
create policy "posts insert" on public.posts for insert to authenticated
  with check (author = (select auth.uid()) and (select private.is_active()) and (pinned = false or (select private.is_admin())));
drop policy if exists "posts update" on public.posts;
create policy "posts update" on public.posts for update to authenticated
  using ((select private.is_active()) and (author = (select auth.uid()) or (select private.is_admin())));
drop policy if exists "posts delete" on public.posts;
create policy "posts delete" on public.posts for delete to authenticated
  using ((select private.aal_ok()) and (author = (select auth.uid()) or (select private.is_admin())));

drop policy if exists "likes read" on public.likes;
create policy "likes read" on public.likes for select to authenticated using ((select private.aal_ok()) and private.visible(user_id));
drop policy if exists "likes insert" on public.likes;
create policy "likes insert" on public.likes for insert to authenticated with check (user_id = (select auth.uid()) and (select private.is_active()));
drop policy if exists "likes delete" on public.likes;
create policy "likes delete" on public.likes for delete to authenticated using ((select private.aal_ok()) and (user_id = (select auth.uid()) or (select private.is_admin())));

drop policy if exists "comments read" on public.comments;
create policy "comments read" on public.comments for select to authenticated using ((select private.aal_ok()) and private.visible(author));
drop policy if exists "comments insert" on public.comments;
create policy "comments insert" on public.comments for insert to authenticated with check (author = (select auth.uid()) and (select private.is_active()));
drop policy if exists "comments delete" on public.comments;
create policy "comments delete" on public.comments for delete to authenticated using (
  (select private.aal_ok()) and (author = (select auth.uid()) or (select private.is_admin())
    or exists (select 1 from public.posts p where p.id = post_id and p.author = (select auth.uid()))));

drop policy if exists "follows read" on public.follows;
create policy "follows read" on public.follows for select to authenticated using ((select private.aal_ok()));
drop policy if exists "follows insert" on public.follows;
create policy "follows insert" on public.follows for insert to authenticated with check (follower = (select auth.uid()) and (select private.is_active()));
drop policy if exists "follows delete" on public.follows;
create policy "follows delete" on public.follows for delete to authenticated using ((select private.aal_ok()) and (follower = (select auth.uid()) or (select private.is_admin())));

drop policy if exists "stories read" on public.stories;
create policy "stories read" on public.stories for select to authenticated
  using ((select private.aal_ok()) and created_at > now() - interval '24 hours' and private.visible(author));
drop policy if exists "stories insert" on public.stories;
create policy "stories insert" on public.stories for insert to authenticated with check (author = (select auth.uid()) and (select private.is_active()));
drop policy if exists "stories delete" on public.stories;
create policy "stories delete" on public.stories for delete to authenticated using ((select private.aal_ok()) and (author = (select auth.uid()) or (select private.is_admin())));

-- Nachrichten sind wirklich privat: nur Sender und Empfänger können sie lesen.
drop policy if exists "messages read" on public.messages;
create policy "messages read" on public.messages for select to authenticated
  using ((select private.aal_ok()) and (sender = (select auth.uid()) or recipient = (select auth.uid())));
drop policy if exists "messages insert" on public.messages;
create policy "messages insert" on public.messages for insert to authenticated
  with check (sender = (select auth.uid()) and read_at is null and (select private.is_active()));
drop policy if exists "messages delete" on public.messages;
create policy "messages delete" on public.messages for delete to authenticated using ((select private.aal_ok()) and sender = (select auth.uid()));

drop policy if exists "saved own" on public.saved;
create policy "saved own" on public.saved for all to authenticated
  using ((select private.aal_ok()) and user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and (select private.aal_ok()));

drop policy if exists "settings read" on public.settings;
create policy "settings read" on public.settings for select to authenticated using (true);
drop policy if exists "settings update" on public.settings;
create policy "settings update" on public.settings for update to authenticated using ((select private.is_admin()) and (select private.aal_ok()));

-- ---------- API-Freigaben ----------
-- Seit 2026 sind neue Tabellen nicht mehr automatisch über die Data API erreichbar.
-- Nur angemeldete Nutzer bekommen Zugriff; was sie sehen/ändern dürfen, regelt RLS.
grant usage on schema public to anon, authenticated;
revoke all on public.profiles, public.posts, public.likes, public.comments, public.follows,
  public.stories, public.messages, public.saved, public.settings from anon;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.posts to authenticated;
grant select, insert, delete on public.likes, public.comments, public.follows, public.stories, public.saved to authenticated;
grant select, insert, delete on public.messages to authenticated;
grant select, update on public.settings to authenticated;

-- ---------- Funktionen für die App ----------
create or replace function public.mark_read(other uuid) returns void
language sql security definer set search_path = public as $$
  update public.messages set read_at = now()
  where recipient = (select auth.uid()) and sender = other and read_at is null and (select private.aal_ok())
$$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if (select auth.uid()) is null or not (select private.aal_ok()) then raise exception 'not allowed'; end if;
  delete from auth.users where id = (select auth.uid());
end $$;

create or replace function public.admin_delete_user(target uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if not (select private.is_admin()) or not (select private.aal_ok()) then raise exception 'not allowed'; end if;
  if target = (select auth.uid()) then raise exception 'cannot delete yourself here'; end if;
  delete from auth.users where id = target;
end $$;

-- Ausführungsrechte: interne Funktionen nicht öffentlich aufrufbar
revoke all on function private.is_admin(), private.aal_ok(), private.is_active(), private.visible(uuid),
  public.mark_read(uuid), public.delete_my_account(), public.admin_delete_user(uuid),
  private.handle_new_user(), private.protect_profile(), private.protect_post() from public, anon, authenticated;
grant execute on function private.is_admin(), private.aal_ok(), private.is_active(), private.visible(uuid),
  public.mark_read(uuid), public.delete_my_account(), public.admin_delete_user(uuid) to authenticated;
revoke all on function public.username_available(text) from public;
grant execute on function public.username_available(text) to anon, authenticated;

-- ---------- Foto-Speicher ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', true, 5242880, array['image/jpeg','image/png','image/gif','image/webp'])
on conflict (id) do nothing;

drop policy if exists "media upload own folder" on storage.objects;
create policy "media upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.is_active()));
drop policy if exists "media delete own" on storage.objects;
create policy "media delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select private.is_admin())));

-- ---------- Live-Updates ----------
do $$
declare t text;
begin
  foreach t in array array['posts','likes','comments','follows','stories','messages','profiles','settings'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- =====================================================================
-- NACH deiner eigenen Registrierung einmal ausführen, um Admin zu werden
-- (E-Mail anpassen, Zeile ohne "--" ausführen):
-- update public.profiles set is_admin = true, verified = true
--   where id = (select id from auth.users where email = 'deine@mail.de');
-- =====================================================================
