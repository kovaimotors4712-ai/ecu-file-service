-- Owner-controlled approval policy for public community content.
-- Policies default to auto-publish to preserve current member workflows.
create table if not exists public.site_owner_content_policies (
  content_type text primary key check (content_type in (
    'forum_topics',
    'forum_replies',
    'forum_chat_messages',
    'workshops',
    'workshop_reviews'
  )),
  approval_required boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.site_owner_content_policies enable row level security;
revoke all on table public.site_owner_content_policies from anon, authenticated;
grant select on table public.site_owner_content_policies to authenticated;
grant all on table public.site_owner_content_policies to service_role;

drop policy if exists site_owner_content_policies_read on public.site_owner_content_policies;
create policy site_owner_content_policies_read
  on public.site_owner_content_policies
  for select to authenticated
  using (true);

insert into public.site_owner_content_policies (content_type, approval_required)
values
  ('forum_topics', false),
  ('forum_replies', false),
  ('forum_chat_messages', false),
  ('workshops', true),
  ('workshop_reviews', true)
on conflict (content_type) do nothing;

create or replace function public.apply_owner_hidden_content_policy()
returns trigger
language plpgsql
as $$
declare
  needs_approval boolean;
begin
  select approval_required into needs_approval
  from public.site_owner_content_policies
  where content_type = tg_table_name;

  if coalesce(needs_approval, false) then
    new.is_hidden := true;
  end if;
  return new;
end;
$$;

create or replace function public.apply_owner_pending_content_policy()
returns trigger
language plpgsql
as $$
declare
  needs_approval boolean;
begin
  select approval_required into needs_approval
  from public.site_owner_content_policies
  where content_type = tg_table_name;

  if coalesce(needs_approval, true) then
    new.status := 'pending';
  elsif tg_table_name = 'workshops' then
    new.status := 'approved';
    new.is_verified := false;
  else
    new.status := 'published';
  end if;
  return new;
end;
$$;

drop trigger if exists owner_policy_forum_topics on public.forum_topics;
create trigger owner_policy_forum_topics
before insert on public.forum_topics
for each row execute function public.apply_owner_hidden_content_policy();

drop trigger if exists owner_policy_forum_replies on public.forum_replies;
create trigger owner_policy_forum_replies
before insert on public.forum_replies
for each row execute function public.apply_owner_hidden_content_policy();

drop trigger if exists owner_policy_forum_chat_messages on public.forum_chat_messages;
create trigger owner_policy_forum_chat_messages
before insert on public.forum_chat_messages
for each row execute function public.apply_owner_hidden_content_policy();

drop trigger if exists owner_policy_workshops on public.workshops;
create trigger owner_policy_workshops
before insert on public.workshops
for each row execute function public.apply_owner_pending_content_policy();

drop trigger if exists owner_policy_workshop_reviews on public.workshop_reviews;
create trigger owner_policy_workshop_reviews
before insert on public.workshop_reviews
for each row execute function public.apply_owner_pending_content_policy();

comment on table public.site_owner_content_policies is
  'Admin-managed per-content-type approval settings. New content is held for manual review when approval_required is true; existing content is not changed.';
