-- =====================================================================
-- SocialNet – Blockieren & Melden (Teil 3, nach 002_security_hardening.sql)
-- Blockieren: Die blockierte Person erfährt es nicht. Zwischen beiden sind
--   keine Nachrichten, Kommentare, Likes, Follows oder geteilten Beiträge mehr möglich;
--   bestehende Follows in beide Richtungen werden entfernt.
-- Melden: Beiträge, Kommentare und Profile können an die Admins gemeldet werden.
--   Nur die meldende Person und Admins (mit 2FA) sehen eine Meldung.
-- Idempotent: kann mehrfach ausgeführt werden.
-- =====================================================================

-- ---------- Blockieren ----------
create table if not exists public.blocks (
  blocker    uuid not null default auth.uid() references public.profiles on delete cascade,
  blocked    uuid not null references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index if not exists blocks_blocked_idx on public.blocks (blocked);
create index if not exists blocks_blocker_created_idx on public.blocks (blocker, created_at);
alter table public.blocks enable row level security;

-- Haben sich a und b gegenseitig (in irgendeiner Richtung) blockiert?
create or replace function private.blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.blocks
                 where (blocker = a and blocked = b) or (blocker = b and blocked = a))
$$;

-- Beim Blockieren Follows in beide Richtungen entfernen
create or replace function private.on_block() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.follows
  where (follower = new.blocker and following = new.blocked)
     or (follower = new.blocked and following = new.blocker);
  return new;
end $$;
drop trigger if exists on_block on public.blocks;
create trigger on_block after insert on public.blocks
  for each row execute function private.on_block();

drop trigger if exists rate_limit on public.blocks;
create trigger rate_limit before insert on public.blocks
  for each row execute function private.rate_limit('50', '1 hour', 'blocker');

drop policy if exists "blocks read own" on public.blocks;
create policy "blocks read own" on public.blocks for select to authenticated
  using ((select private.aal_ok()) and blocker = (select auth.uid()));
drop policy if exists "blocks insert own" on public.blocks;
create policy "blocks insert own" on public.blocks for insert to authenticated
  with check (blocker = (select auth.uid()) and (select private.aal_ok()));
drop policy if exists "blocks delete own" on public.blocks;
create policy "blocks delete own" on public.blocks for delete to authenticated
  using ((select private.aal_ok()) and blocker = (select auth.uid()));

-- Darf der Beitrag geteilt werden? (sichtbar und keine Blockade) – als Funktion, weil eine
-- Regel auf "posts" die Tabelle "posts" nicht selbst abfragen darf (Endlosschleife).
create or replace function private.can_share(post uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.posts p where p.id = post
                 and private.visible(p.author)
                 and not private.blocked_between((select auth.uid()), p.author))
$$;

-- Blockaden in den bestehenden Regeln berücksichtigen
drop policy if exists "posts insert" on public.posts;
create policy "posts insert" on public.posts for insert to authenticated
  with check (author = (select auth.uid()) and (select private.is_active())
              and (pinned = false or (select private.is_admin()))
              and (share_of is null or private.can_share(share_of)));

drop policy if exists "likes insert" on public.likes;
create policy "likes insert" on public.likes for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_active())
              and exists (select 1 from public.posts p where p.id = post_id
                          and not private.blocked_between((select auth.uid()), p.author)));

drop policy if exists "comments insert" on public.comments;
create policy "comments insert" on public.comments for insert to authenticated
  with check (author = (select auth.uid()) and (select private.is_active())
              and exists (select 1 from public.posts p where p.id = post_id
                          and not private.blocked_between((select auth.uid()), p.author)));

drop policy if exists "follows insert" on public.follows;
create policy "follows insert" on public.follows for insert to authenticated
  with check (follower = (select auth.uid()) and (select private.is_active()) and private.visible(following)
              and not private.blocked_between((select auth.uid()), following));

drop policy if exists "messages insert" on public.messages;
create policy "messages insert" on public.messages for insert to authenticated
  with check (sender = (select auth.uid()) and read_at is null and (select private.is_active())
              and private.visible(recipient) and not private.blocked_between((select auth.uid()), recipient));

-- ---------- Melden ----------
create table if not exists public.reports (
  id         uuid primary key default gen_random_uuid(),
  reporter   uuid not null default auth.uid() references public.profiles on delete cascade,
  target     uuid references public.profiles on delete cascade,
  post_id    uuid references public.posts on delete set null,     -- Meldung bleibt als Verlauf erhalten
  comment_id uuid references public.comments on delete set null,
  reason     text not null check (reason in ('spam','beleidigung','hass','gewalt','nacktheit','falschinfo','sonstiges')),
  note       text not null default '' check (char_length(note) <= 500),
  status     text not null default 'offen' check (status in ('offen','erledigt','abgelehnt')),
  handled_by uuid references public.profiles on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now(),
  check (num_nonnulls(post_id, comment_id) <= 1)
);
-- Falls die Tabelle schon mit "on delete cascade" existierte
alter table public.reports drop constraint if exists reports_post_id_fkey,
  add constraint reports_post_id_fkey foreign key (post_id) references public.posts on delete set null;
alter table public.reports drop constraint if exists reports_comment_id_fkey,
  add constraint reports_comment_id_fkey foreign key (comment_id) references public.comments on delete set null;
create index if not exists reports_status_idx on public.reports (status, created_at desc);
create index if not exists reports_reporter_created_idx on public.reports (reporter, created_at);
create index if not exists reports_target_idx on public.reports (target);
create index if not exists reports_post_idx on public.reports (post_id);
create index if not exists reports_comment_idx on public.reports (comment_id);
create index if not exists reports_handled_by_idx on public.reports (handled_by);
-- Pro Person nur eine offene Meldung je Inhalt
create unique index if not exists reports_once on public.reports (reporter, target, post_id, comment_id)
  nulls not distinct where status = 'offen';
alter table public.reports enable row level security;

-- Ziel automatisch aus Beitrag/Kommentar ableiten, Bearbeitungsfelder schützen
create or replace function private.prepare_report() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.post_id is not null then select author into new.target from public.posts where id = new.post_id;
    elsif new.comment_id is not null then select author into new.target from public.comments where id = new.comment_id;
    end if;
    if new.target is null then raise exception 'Gemeldeter Inhalt nicht gefunden.' using errcode = '22023'; end if;
    if new.target = new.reporter then raise exception 'Du kannst dich nicht selbst melden.' using errcode = '22023'; end if;
    new.status := 'offen'; new.handled_by := null; new.handled_at := null; new.created_at := now();
  else
    new.id := old.id; new.reporter := old.reporter; new.target := old.target;
    new.reason := old.reason; new.note := old.note; new.created_at := old.created_at;
    -- post_id/comment_id dürfen nur auf NULL gehen (Inhalt wurde gelöscht) – dann ist die Meldung erledigt
    if new.post_id is not null then new.post_id := old.post_id; end if;
    if new.comment_id is not null then new.comment_id := old.comment_id; end if;
    if old.status = 'offen' and ((old.post_id is not null and new.post_id is null)
                                 or (old.comment_id is not null and new.comment_id is null)) then
      new.status := 'erledigt';
    end if;
    if new.status is distinct from old.status then
      new.handled_by := case when (select private.is_admin()) then (select auth.uid()) end; new.handled_at := now();
    else
      new.handled_by := old.handled_by; new.handled_at := old.handled_at;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists prepare_report on public.reports;
create trigger prepare_report before insert or update on public.reports
  for each row execute function private.prepare_report();

drop trigger if exists rate_limit on public.reports;
create trigger rate_limit before insert on public.reports
  for each row execute function private.rate_limit('20', '1 hour', 'reporter');

drop policy if exists "reports read" on public.reports;
create policy "reports read" on public.reports for select to authenticated
  using ((select private.aal_ok()) and (reporter = (select auth.uid()) or (select private.is_admin())));
drop policy if exists "reports insert" on public.reports;
create policy "reports insert" on public.reports for insert to authenticated
  with check (reporter = (select auth.uid()) and (select private.is_active())
              and (post_id is null or exists (select 1 from public.posts p where p.id = post_id))
              and (comment_id is null or exists (select 1 from public.comments c where c.id = comment_id))
              and (target is null or private.visible(target)));
drop policy if exists "reports update" on public.reports;
create policy "reports update" on public.reports for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
drop policy if exists "reports delete" on public.reports;
create policy "reports delete" on public.reports for delete to authenticated
  using ((select private.is_admin()));

-- ---------- Rechte ----------
revoke all on public.blocks, public.reports from anon;
grant select, insert, delete on public.blocks to authenticated;
grant select, insert, delete on public.reports to authenticated;
grant update (status) on public.reports to authenticated;

revoke all on function private.blocked_between(uuid, uuid), private.can_share(uuid), private.on_block(), private.prepare_report()
  from public, anon, authenticated;
grant execute on function private.blocked_between(uuid, uuid), private.can_share(uuid) to authenticated;

-- ---------- Live-Updates ----------
do $$
declare t text;
begin
  foreach t in array array['blocks','reports'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;
