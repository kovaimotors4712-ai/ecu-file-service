-- Privacy-minimal per-tab member presence.
-- Session IDs are random per-tab values, not device fingerprints.
-- Only the server service role may read or write this table.
create table if not exists public.member_presence (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  is_online boolean not null default true,
  primary key (user_id, session_id)
);

create index if not exists member_presence_last_seen_idx
  on public.member_presence (last_seen_at desc);

alter table public.member_presence enable row level security;
revoke all on table public.member_presence from anon, authenticated;
grant all on table public.member_presence to service_role;

comment on table public.member_presence is
  'Minimal per-tab presence timestamps. Session IDs are random ephemeral tab identifiers; no IP address, device fingerprint, page path, or message content is stored.';


-- Preserve the original first-seen timestamp when an existing tab heartbeat is upserted.
-- PostgREST upserts apply column defaults to omitted values; without this trigger,
-- first_seen_at could be reset on every heartbeat.
create or replace function public.preserve_member_presence_first_seen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.first_seen_at := old.first_seen_at;
  return new;
end;
$$;

revoke all on function public.preserve_member_presence_first_seen() from public, anon, authenticated;

drop trigger if exists member_presence_preserve_first_seen on public.member_presence;
create trigger member_presence_preserve_first_seen
before update on public.member_presence
for each row execute function public.preserve_member_presence_first_seen();
