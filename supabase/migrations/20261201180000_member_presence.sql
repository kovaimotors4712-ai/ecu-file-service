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
