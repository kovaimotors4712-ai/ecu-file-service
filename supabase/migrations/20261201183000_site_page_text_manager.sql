-- Safe text-only CMS overrides for public website pages.
-- Layout, forms, URLs, scripts, pricing and payment flows are not editable through this table.
create table if not exists public.site_page_content (
  page_slug text primary key check (page_slug in ('home', 'about', 'advertise', 'advertising-quote', 'airbag-crash-clear', 'announcements', 'car-diagnostic-help', 'car-electrical-diagnostics', 'contact', 'dtc-search', 'ecu-family-identification-guide', 'ecu-fault-code-diagnosis', 'ecu-file-identification-original-backup', 'ecu-file-services', 'forum', 'guides', 'hyundai-i20-ecu-identification-diagnostics', 'international-ecu-file-support', 'membership', 'privacy', 'store', 'terms', 'vehicle-ecu-wiring-diagnostic-guide', 'workshops')),
  content jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.site_page_content enable row level security;
revoke all on table public.site_page_content from anon, authenticated;
grant all on table public.site_page_content to service_role;

comment on table public.site_page_content is
  'Server-managed text-only overrides for allowlisted public page metadata and headings. No HTML, layout, links, scripts, pricing or payment settings are stored.';
