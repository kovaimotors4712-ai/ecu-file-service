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
set search_path = ''
as $$
declare
  needs_approval boolean;
begin
  select approval_required into needs_approval
  from public.site_owner_content_policies
  where content_type = tg_table_name;

  if coalesce(needs_approval, true) then
    new.is_hidden := true;
  end if;
  return new;
end;
$$;
revoke all on function public.apply_owner_hidden_content_policy() from public, anon, authenticated;

create or replace function public.apply_owner_pending_content_policy()
returns trigger
language plpgsql
set search_path = ''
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
revoke all on function public.apply_owner_pending_content_policy() from public, anon, authenticated;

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

-- Align member INSERT policies with the server-controlled state set by the triggers above.
-- This prevents approval-required submissions from being rejected by the older
-- hard-coded is_hidden=false / status='pending' checks, while still preventing
-- members from choosing their own moderation state.

drop policy if exists forum_topics_insert_owner on public.forum_topics;
create policy forum_topics_insert_owner
on public.forum_topics
for insert to authenticated
with check (
  author_id = (select auth.uid())
  and is_hidden = coalesce((
    select p.approval_required
    from public.site_owner_content_policies p
    where p.content_type = 'forum_topics'
  ), true)
  and is_pinned = false
  and is_locked = false
  and exists (
    select 1 from public.forum_categories c
    where c.id = category_id and c.is_active = true
  )
);

drop policy if exists forum_replies_insert_owner on public.forum_replies;
create policy forum_replies_insert_owner
on public.forum_replies
for insert to authenticated
with check (
  author_id = (select auth.uid())
  and is_hidden = coalesce((
    select p.approval_required
    from public.site_owner_content_policies p
    where p.content_type = 'forum_replies'
  ), true)
  and exists (
    select 1 from public.forum_topics t
    where t.id = topic_id and t.is_hidden = false and t.is_locked = false
  )
);

drop policy if exists forum_chat_insert_owner on public.forum_chat_messages;
create policy forum_chat_insert_owner
on public.forum_chat_messages
for insert to authenticated
with check (
  author_id = (select auth.uid())
  and char_length(btrim(body)) between 1 and 1200
  and is_hidden = coalesce((
    select p.approval_required
    from public.site_owner_content_policies p
    where p.content_type = 'forum_chat_messages'
  ), true)
);

drop policy if exists workshops_owner_insert_pending on public.workshops;
create policy workshops_owner_insert_pending
on public.workshops
for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and status = case when coalesce((
    select p.approval_required
    from public.site_owner_content_policies p
    where p.content_type = 'workshops'
  ), true) then 'pending' else 'approved' end
  and is_verified = false
);

drop policy if exists workshop_reviews_owner_insert on public.workshop_reviews;
create policy workshop_reviews_owner_insert
on public.workshop_reviews
for insert to authenticated
with check (
  reviewer_id = (select auth.uid())
  and status = case when coalesce((
    select p.approval_required
    from public.site_owner_content_policies p
    where p.content_type = 'workshop_reviews'
  ), true) then 'pending' else 'published' end
);

comment on table public.site_owner_content_policies is
  'Admin-managed per-content-type approval settings. New content is held for manual review when approval_required is true; existing content is not changed.';

-- The central Admin moderation screen can edit/deactivate Forum categories.
-- Keep this capability Admin-only; Moderators retain read access but cannot
-- change category definitions or activation state.
grant update (title, description, is_active) on public.forum_categories to authenticated;

drop policy if exists forum_categories_admin_update on public.forum_categories;
create policy forum_categories_admin_update
on public.forum_categories
for update to authenticated
using (coalesce((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false))
with check (coalesce((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false));
