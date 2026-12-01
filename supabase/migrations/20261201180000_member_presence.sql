-- Privacy-minimal member presence.
-- Only the server service role may read or write this table; no public Data API access.
create table if not exists public.member_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table public.member_presence enable row level security;
revoke all on table public.member_presence from anon, authenticated;
grant all on table public.member_presence to service_role;

comment on table public.member_presence is
  'Minimal member presence timestamps. No IP address, device fingerprint, page path, or message content is stored.';
