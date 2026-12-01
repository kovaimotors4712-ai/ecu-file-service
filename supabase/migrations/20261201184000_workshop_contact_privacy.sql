-- Keep legacy workshop contact values private and allow the Telegram-first
-- registration form to submit without collecting a phone number.
-- Existing phone/WhatsApp/website values are retained, not deleted.
begin;

alter table public.workshops
  alter column phone drop not null;

-- Public and authenticated Data API clients can read only directory fields.
-- Admin server endpoints continue using the service role for private management.
revoke select on table public.workshops from public, anon, authenticated;
grant select (
  id,
  owner_id,
  name,
  description,
  services,
  address,
  city,
  state,
  pincode,
  opening_hours,
  status,
  is_verified,
  created_at,
  updated_at
) on table public.workshops to anon, authenticated;

comment on column public.workshops.phone is
  'Legacy private workshop contact value; not exposed through anon/authenticated Data API column privileges.';
comment on column public.workshops.whatsapp is
  'Legacy private workshop contact value; not exposed through anon/authenticated Data API column privileges.';
comment on column public.workshops.website_url is
  'Legacy private workshop contact value; not exposed through anon/authenticated Data API column privileges.';

commit;
