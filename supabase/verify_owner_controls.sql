-- Read-only verification for the additive owner-control migrations.
-- Run after applying the additive owner-control, audit-hardening and page-text migrations
-- to the intended Supabase project.
-- This file contains SELECT statements only.

WITH expected(table_name) AS (
  VALUES ('community_admin_audit'), ('site_page_content')
)
SELECT
  e.table_name,
  to_regclass(format('public.%I', e.table_name)) IS NOT NULL AS table_exists,
  coalesce(c.relrowsecurity, false) AS rls_enabled,
  coalesce(c.relforcerowsecurity, false) AS force_rls
FROM expected e
LEFT JOIN pg_class c ON c.relname = e.table_name
LEFT JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
WHERE c.oid IS NULL OR n.oid IS NOT NULL
ORDER BY e.table_name;

SELECT
  has_table_privilege('anon', 'public.community_admin_audit', 'SELECT') AS anon_can_read_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'SELECT') AS authenticated_can_read_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'INSERT') AS authenticated_can_insert_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'UPDATE') AS authenticated_can_update_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'DELETE') AS authenticated_can_delete_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'TRUNCATE') AS authenticated_can_truncate_audit,
  has_table_privilege('service_role', 'public.community_admin_audit', 'SELECT') AS service_role_can_read_audit,
  has_table_privilege('service_role', 'public.community_admin_audit', 'INSERT') AS service_role_can_write_audit,
  has_table_privilege('anon', 'public.site_page_content', 'SELECT') AS anon_can_read_page_content,
  has_table_privilege('authenticated', 'public.site_page_content', 'SELECT') AS authenticated_can_read_page_content,
  has_table_privilege('service_role', 'public.site_page_content', 'SELECT') AS service_role_can_read_page_content,
  has_table_privilege('service_role', 'public.site_page_content', 'INSERT') AS service_role_can_write_page_content;



-- Verify workshop directory reads cannot expose legacy contact columns.
SELECT
  has_column_privilege('anon', 'public.workshops', 'id', 'SELECT') AS anon_can_read_workshop_id,
  has_column_privilege('anon', 'public.workshops', 'name', 'SELECT') AS anon_can_read_workshop_name,
  has_column_privilege('anon', 'public.workshops', 'phone', 'SELECT') AS anon_can_read_workshop_phone,
  has_column_privilege('anon', 'public.workshops', 'whatsapp', 'SELECT') AS anon_can_read_workshop_whatsapp,
  has_column_privilege('anon', 'public.workshops', 'website_url', 'SELECT') AS anon_can_read_workshop_website,
  (SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_schema='public' AND table_name='workshops' AND column_name='phone') AS workshop_phone_is_optional;

-- Verify Admin-only Forum category edits.
SELECT
  has_table_privilege('authenticated', 'public.forum_categories', 'UPDATE') AS authenticated_has_table_level_category_update_privilege,
  (has_column_privilege('authenticated', 'public.forum_categories', 'title', 'UPDATE')
    AND has_column_privilege('authenticated', 'public.forum_categories', 'description', 'UPDATE')
    AND has_column_privilege('authenticated', 'public.forum_categories', 'is_active', 'UPDATE')) AS authenticated_can_update_category_fields,
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public'
      AND tablename='forum_categories'
      AND policyname='forum_categories_admin_update'
      AND cmd='UPDATE'
  ) AS admin_only_category_update_policy_exists;


-- Verify the Admin Activity Log has no direct Data API privileges for anon
-- or authenticated users, while the service role retains required access.
SELECT
  has_table_privilege('anon', 'public.community_admin_audit', 'SELECT') AS anon_can_read_audit,
  has_table_privilege('anon', 'public.community_admin_audit', 'INSERT') AS anon_can_insert_audit,
  has_table_privilege('anon', 'public.community_admin_audit', 'UPDATE') AS anon_can_update_audit,
  has_table_privilege('anon', 'public.community_admin_audit', 'DELETE') AS anon_can_delete_audit,
  has_table_privilege('anon', 'public.community_admin_audit', 'TRUNCATE') AS anon_can_truncate_audit,
  has_table_privilege('anon', 'public.community_admin_audit', 'REFERENCES') AS anon_can_reference_audit,
  has_table_privilege('anon', 'public.community_admin_audit', 'TRIGGER') AS anon_can_create_audit_trigger,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'SELECT') AS authenticated_can_read_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'INSERT') AS authenticated_can_insert_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'UPDATE') AS authenticated_can_update_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'DELETE') AS authenticated_can_delete_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'TRUNCATE') AS authenticated_can_truncate_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'REFERENCES') AS authenticated_can_reference_audit,
  has_table_privilege('authenticated', 'public.community_admin_audit', 'TRIGGER') AS authenticated_can_create_audit_trigger,
  has_table_privilege('service_role', 'public.community_admin_audit', 'SELECT') AS service_role_can_read_audit,
  has_table_privilege('service_role', 'public.community_admin_audit', 'INSERT') AS service_role_can_insert_audit,
  has_table_privilege('service_role', 'public.community_admin_audit', 'UPDATE') AS service_role_can_update_audit,
  has_table_privilege('service_role', 'public.community_admin_audit', 'DELETE') AS service_role_can_delete_audit;

-- Check both public API roles: intended directory fields are readable,
-- while legacy workshop contact columns remain private.
SELECT
  has_column_privilege('anon', 'public.workshops', 'id', 'SELECT') AS anon_can_read_directory_id,
  has_column_privilege('anon', 'public.workshops', 'name', 'SELECT') AS anon_can_read_directory_name,
  has_column_privilege('anon', 'public.workshops', 'phone', 'SELECT') AS anon_can_read_legacy_phone,
  has_column_privilege('anon', 'public.workshops', 'whatsapp', 'SELECT') AS anon_can_read_legacy_whatsapp,
  has_column_privilege('anon', 'public.workshops', 'website_url', 'SELECT') AS anon_can_read_legacy_website,
  has_column_privilege('authenticated', 'public.workshops', 'id', 'SELECT') AS authenticated_can_read_directory_id,
  has_column_privilege('authenticated', 'public.workshops', 'name', 'SELECT') AS authenticated_can_read_directory_name,
  has_column_privilege('authenticated', 'public.workshops', 'phone', 'SELECT') AS authenticated_can_read_legacy_phone,
  has_column_privilege('authenticated', 'public.workshops', 'whatsapp', 'SELECT') AS authenticated_can_read_legacy_whatsapp,
  has_column_privilege('authenticated', 'public.workshops', 'website_url', 'SELECT') AS authenticated_can_read_legacy_website;
