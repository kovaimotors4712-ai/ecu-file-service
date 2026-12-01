-- Make the Admin Activity Log server-only.
-- All dashboard reads and writes go through authenticated server endpoints that use the service role.
-- This removes direct Data API access, including the excessive TRUNCATE privilege previously granted.
revoke all on table public.community_admin_audit from anon, authenticated;
grant all on table public.community_admin_audit to service_role;

comment on table public.community_admin_audit is
  'Server-only administrative audit log. Read and write through authenticated Admin/Moderator server endpoints; no direct anon/authenticated Data API privileges.';
