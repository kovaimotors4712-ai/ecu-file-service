-- Make the Admin Activity Log server-only.
-- All dashboard reads and writes go through authenticated server endpoints that use the service role.
-- This removes direct Data API access, including the excessive TRUNCATE privilege previously granted.
revoke all on table public.community_admin_audit from anon, authenticated;
grant all on table public.community_admin_audit to service_role;

comment on table public.community_admin_audit is
  'Server-only administrative audit log. Read and write through authenticated Admin/Moderator server endpoints; no direct anon/authenticated Data API privileges.';

-- Keep Forum category editing restricted to Admin accounts.
grant update (title, description, is_active) on public.forum_categories to authenticated;

drop policy if exists forum_categories_admin_update on public.forum_categories;
create policy forum_categories_admin_update
on public.forum_categories
for update to authenticated
using (coalesce((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false))
with check (coalesce((select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false));
