-- Razorpay webhook automation. No Storage objects or existing payment records are modified.
begin;

alter table public.orders
  add column if not exists second_stage_payment_link_id text,
  add column if not exists second_stage_razorpay_payment_id text;

alter table public.orders
  drop constraint if exists orders_second_stage_payment_link_id_check;
alter table public.orders
  add constraint orders_second_stage_payment_link_id_check
  check (second_stage_payment_link_id is null or second_stage_payment_link_id ~ '^plink_[A-Za-z0-9]+$');

alter table public.orders
  drop constraint if exists orders_second_stage_razorpay_payment_id_check;
alter table public.orders
  add constraint orders_second_stage_razorpay_payment_id_check
  check (second_stage_razorpay_payment_id is null or second_stage_razorpay_payment_id ~ '^pay_[A-Za-z0-9]+$');

alter table public.forum_customer_requests
  add column if not exists software_payment_verified_at timestamptz,
  add column if not exists software_razorpay_payment_id text;

alter table public.forum_customer_requests
  drop constraint if exists forum_customer_requests_software_razorpay_payment_id_check;
alter table public.forum_customer_requests
  add constraint forum_customer_requests_software_razorpay_payment_id_check
  check (software_razorpay_payment_id is null or software_razorpay_payment_id ~ '^pay_[A-Za-z0-9]+$');

create table if not exists public.razorpay_webhook_events (
  event_id text primary key check (char_length(event_id) between 1 and 160),
  event_type text not null check (event_type in ('payment.captured','payment_link.paid')),
  status text not null default 'processing' check (status in ('processing','processed','failed')),
  attempts integer not null default 1 check (attempts between 1 and 100),
  last_error text check (last_error is null or char_length(last_error) <= 400),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_started_at timestamptz
);
alter table public.razorpay_webhook_events enable row level security;
revoke all on public.razorpay_webhook_events from public, anon, authenticated;
grant select, insert, update on public.razorpay_webhook_events to service_role;

-- Webhook-only variant of the existing checkout finalizer.
-- It preserves existing validation and file association, but uses the customer ID
-- supplied by the trusted server after Razorpay independently confirms the capture.

create or replace function public.efsi_finalize_paid_checkout_webhook(
  p_customer_id uuid,
  p_intent_id uuid,
  p_payment_provider text,
  p_provider_order_id text,
  p_provider_payment_id text,
  p_amount_paise bigint,
  p_currency text,
  p_paid_at timestamptz,
  p_payment_proof text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer_id uuid := p_customer_id;
  v_secret text;
  v_expected_proof text;
  v_intent public.checkout_intents%rowtype;
  v_order_id uuid;
  v_request jsonb;
  v_category text;
  v_vehicle_year smallint;
  v_original_id uuid;
begin
  if v_customer_id is null then
    raise exception 'Authentication required' using errcode='42501';
  end if;
  if p_payment_provider <> 'razorpay' then
    raise exception 'Unsupported payment provider' using errcode='22023';
  end if;
  if p_amount_paise is null or p_amount_paise < 1 or p_amount_paise > 100000000 then
    raise exception 'Invalid payment amount' using errcode='22023';
  end if;
  if p_currency <> 'INR' then
    raise exception 'Invalid payment currency' using errcode='22023';
  end if;
  if p_provider_order_id is null or length(p_provider_order_id) < 3 or length(p_provider_order_id) > 128
     or p_provider_payment_id is null or length(p_provider_payment_id) < 3 or length(p_provider_payment_id) > 128
     or p_payment_proof is null
     or p_payment_proof !~ '^[a-f0-9]{64}
    raise exception 'Invalid verified payment data' using errcode='22023';
  end if;

  select * into v_intent
  from public.checkout_intents
  where id = p_intent_id and customer_id = v_customer_id
  for update;

  if not found then
    raise exception 'Checkout intent not found' using errcode='P0002';
  end if;

  if v_intent.payment_status = 'PAID' and v_intent.status = 'PAID' then
    if v_intent.payment_provider = p_payment_provider
       and v_intent.provider_order_id = p_provider_order_id
       and v_intent.provider_payment_id = p_provider_payment_id
       and v_intent.amount_paise = p_amount_paise then
      v_order_id := v_intent.order_id;
      if v_order_id is null then
        select id into v_order_id from public.orders where provider_order_id = p_provider_order_id limit 1;
      end if;
      if v_order_id is not null then return v_order_id; end if;
    end if;
    raise exception 'Checkout intent was already paid with different payment references' using errcode='23505';
  end if;

  if v_intent.status not in ('FILE_STAGED','PAYMENT_PENDING')
     or coalesce(p_paid_at, now()) > v_intent.expires_at
     or coalesce(p_paid_at, now()) > now() + interval '5 minutes'
     or v_intent.payment_status <> 'PENDING' then
    raise exception 'Checkout intent is not payable' using errcode='40900';
  end if;
  if v_intent.payment_provider is not null and v_intent.payment_provider <> p_payment_provider then
    raise exception 'Payment provider does not match this checkout' using errcode='22023';
  end if;
  if v_intent.provider_order_id is not null and v_intent.provider_order_id <> p_provider_order_id then
    raise exception 'Provider order does not match this checkout' using errcode='22023';
  end if;
  if v_intent.amount_paise <> p_amount_paise or v_intent.currency <> p_currency then
    raise exception 'Payment amount or currency does not match this checkout' using errcode='22023';
  end if;

  if not exists (
    select 1 from storage.objects
    where bucket_id='private-ecu-files' and name=v_intent.storage_path
  ) then
    raise exception 'Original file is not staged in private storage' using errcode='P0002';
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name='efsi_payment_gate_proof_secret'
  limit 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'Payment verification is not configured' using errcode='55000';
  end if;

  v_expected_proof := encode(extensions.hmac(
    convert_to(
      'EFSI_PAYMENT_CONFIRMATION_V2|' ||
      v_customer_id::text || '|' ||
      v_intent.id::text || '|' ||
      p_payment_provider || '|' ||
      p_provider_order_id || '|' ||
      p_provider_payment_id || '|' ||
      p_amount_paise::text || '|' ||
      v_intent.request_sha256,
      'UTF8'
    ),
    convert_to(v_secret,'UTF8'),
    'sha256'
  ), 'hex');

  if lower(p_payment_proof) <> v_expected_proof then
    raise exception 'Payment server proof is invalid' using errcode='42501';
  end if;

  if exists (
    select 1 from public.orders
    where provider_order_id = p_provider_order_id
       or provider_payment_id = p_provider_payment_id
  ) then
    raise exception 'Payment reference already used' using errcode='23505';
  end if;

  v_request := v_intent.request_json;
  v_category := v_request ->> 'category';
  v_vehicle_year := nullif(v_request ->> 'vehicleYear','')::smallint;

  -- Preserve the existing AIRBAG Crash Clear validation and private attachments.
  if v_category not in ('ECU','AIRBAG') then
    raise exception 'New orders must be ECU or AIRBAG' using errcode='22023';
  end if;
  if v_category = 'AIRBAG' then
    if nullif(pg_catalog.btrim(v_request ->> 'moduleDetails'),'') is null
       or pg_catalog.length(v_request ->> 'moduleDetails') > 1200
       or v_vehicle_year is null
       or pg_catalog.jsonb_typeof(v_request -> 'modulePhoto') <> 'object'
       or pg_catalog.jsonb_typeof(v_request -> 'partNumberPhoto') <> 'object'
       or v_request ->> 'selectedServices' is null
       or v_request -> 'selectedServices' <> '["Crash Clear"]'::jsonb then
      raise exception 'Airbag Crash Clear details are incomplete' using errcode='22023';
    end if;
    if (v_request -> 'modulePhoto' ->> 'mime') not in ('image/jpeg','image/png','image/webp')
       or (v_request -> 'partNumberPhoto' ->> 'mime') not in ('image/jpeg','image/png','image/webp')
       or coalesce((v_request -> 'modulePhoto' ->> 'size')::bigint,0) not between 1 and 10485760
       or coalesce((v_request -> 'partNumberPhoto' ->> 'size')::bigint,0) not between 1 and 10485760
       or (v_request -> 'modulePhoto' ->> 'sha256') !~ '^[a-f0-9]{64}
    id, customer_id, status, category, vehicle_brand, vehicle_type, vehicle_model,
    vehicle_year, ecu_manufacturer, ecu_model, reading_tool, selected_services,
    notes, module_details, contact_name, contact_phone, contact_email,
    payment_status, payment_provider, provider_order_id, provider_payment_id,
    verification_amount_paise, payment_request_sha256, paid_at,
    razorpay_order_id, razorpay_payment_id
  ) values (
    extensions.gen_random_uuid(), v_customer_id, 'New', v_category,
    v_request ->> 'vehicleBrand', v_request ->> 'vehicleType', v_request ->> 'vehicleModel',
    v_vehicle_year,
    case when v_category='ECU' then nullif(v_request ->> 'ecuManufacturer','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'ecuModel','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'readingTool','') else null end,
    array(select jsonb_array_elements_text(v_request -> 'selectedServices')),
    nullif(v_request ->> 'notes',''),
    case when v_category='AIRBAG' then nullif(v_request ->> 'moduleDetails','') else null end,
    v_request ->> 'contactName', v_request ->> 'contactPhone', nullif(v_request ->> 'contactEmail',''),
    'PAID', p_payment_provider, p_provider_order_id, p_provider_payment_id,
    p_amount_paise, v_intent.request_sha256, coalesce(p_paid_at, now()),
    case when p_payment_provider='razorpay' then p_provider_order_id else null end,
    case when p_payment_provider='razorpay' then p_provider_payment_id else null end
  ) returning id into v_order_id;

  insert into public.order_files (
    order_id, owner_id, kind, bucket_id, object_path,
    original_name, mime_type, size_bytes, uploaded_by
  ) values (
    v_order_id, v_customer_id, 'original', 'private-ecu-files', v_intent.storage_path,
    v_intent.original_name, v_intent.original_mime, v_intent.original_size, v_customer_id
  ) returning id into v_original_id;

  if v_category = 'AIRBAG' then
    insert into public.order_attachments (
      order_id, owner_id, kind, bucket_id, object_path, original_name, mime_type, size_bytes, uploaded_by
    ) values (
      v_order_id, v_customer_id, 'module_photo', 'private-ecu-files', v_request -> 'modulePhoto' ->> 'storagePath',
      v_request -> 'modulePhoto' ->> 'name', v_request -> 'modulePhoto' ->> 'mime',
      (v_request -> 'modulePhoto' ->> 'size')::bigint, v_customer_id
    );
    insert into public.order_attachments (
      order_id, owner_id, kind, bucket_id, object_path, original_name, mime_type, size_bytes, uploaded_by
    ) values (
      v_order_id, v_customer_id, 'part_number_photo', 'private-ecu-files', v_request -> 'partNumberPhoto' ->> 'storagePath',
      v_request -> 'partNumberPhoto' ->> 'name', v_request -> 'partNumberPhoto' ->> 'mime',
      (v_request -> 'partNumberPhoto' ->> 'size')::bigint, v_customer_id
    );
  end if;

  update public.checkout_intents
  set status='PAID', payment_status='PAID', order_id=v_order_id, payment_provider=p_payment_provider,
      provider_order_id=p_provider_order_id, provider_payment_id=p_provider_payment_id,
      paid_at=coalesce(p_paid_at, now()), updated_at=now()
  where id=v_intent.id and customer_id=v_customer_id;

  return v_order_id;
end;
$$;

revoke all on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) to service_role;

commit;
 then
    raise exception 'Invalid verified payment data' using errcode='22023';
  end if;

  select * into v_intent
  from public.checkout_intents
  where id = p_intent_id and customer_id = v_customer_id
  for update;

  if not found then
    raise exception 'Checkout intent not found' using errcode='P0002';
  end if;

  if v_intent.payment_status = 'PAID' and v_intent.status = 'PAID' then
    if v_intent.payment_provider = p_payment_provider
       and v_intent.provider_order_id = p_provider_order_id
       and v_intent.provider_payment_id = p_provider_payment_id
       and v_intent.amount_paise = p_amount_paise then
      v_order_id := v_intent.order_id;
      if v_order_id is null then
        select id into v_order_id from public.orders where provider_order_id = p_provider_order_id limit 1;
      end if;
      if v_order_id is not null then return v_order_id; end if;
    end if;
    raise exception 'Checkout intent was already paid with different payment references' using errcode='23505';
  end if;

  if v_intent.status not in ('FILE_STAGED','PAYMENT_PENDING')
     or coalesce(p_paid_at, now()) > v_intent.expires_at
     or coalesce(p_paid_at, now()) > now() + interval '5 minutes'
     or v_intent.payment_status <> 'PENDING' then
    raise exception 'Checkout intent is not payable' using errcode='40900';
  end if;
  if v_intent.payment_provider is not null and v_intent.payment_provider <> p_payment_provider then
    raise exception 'Payment provider does not match this checkout' using errcode='22023';
  end if;
  if v_intent.provider_order_id is not null and v_intent.provider_order_id <> p_provider_order_id then
    raise exception 'Provider order does not match this checkout' using errcode='22023';
  end if;
  if v_intent.amount_paise <> p_amount_paise or v_intent.currency <> p_currency then
    raise exception 'Payment amount or currency does not match this checkout' using errcode='22023';
  end if;

  if not exists (
    select 1 from storage.objects
    where bucket_id='private-ecu-files' and name=v_intent.storage_path
  ) then
    raise exception 'Original file is not staged in private storage' using errcode='P0002';
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name='efsi_payment_gate_proof_secret'
  limit 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'Payment verification is not configured' using errcode='55000';
  end if;

  v_expected_proof := encode(extensions.hmac(
    convert_to(
      'EFSI_PAYMENT_CONFIRMATION_V2|' ||
      v_customer_id::text || '|' ||
      v_intent.id::text || '|' ||
      p_payment_provider || '|' ||
      p_provider_order_id || '|' ||
      p_provider_payment_id || '|' ||
      p_amount_paise::text || '|' ||
      v_intent.request_sha256,
      'UTF8'
    ),
    convert_to(v_secret,'UTF8'),
    'sha256'
  ), 'hex');

  if lower(p_payment_proof) <> v_expected_proof then
    raise exception 'Payment server proof is invalid' using errcode='42501';
  end if;

  if exists (
    select 1 from public.orders
    where provider_order_id = p_provider_order_id
       or provider_payment_id = p_provider_payment_id
  ) then
    raise exception 'Payment reference already used' using errcode='23505';
  end if;

  v_request := v_intent.request_json;
  v_category := v_request ->> 'category';
  v_vehicle_year := nullif(v_request ->> 'vehicleYear','')::smallint;

  insert into public.orders (
    id, customer_id, status, category, vehicle_brand, vehicle_type, vehicle_model,
    vehicle_year, ecu_manufacturer, ecu_model, reading_tool, selected_services,
    notes, contact_name, contact_phone, contact_email,
    payment_status, payment_provider, provider_order_id, provider_payment_id,
    verification_amount_paise, payment_request_sha256, paid_at,
    razorpay_order_id, razorpay_payment_id
  ) values (
    extensions.gen_random_uuid(), v_customer_id, 'New', v_category,
    v_request ->> 'vehicleBrand', v_request ->> 'vehicleType', v_request ->> 'vehicleModel',
    v_vehicle_year,
    case when v_category='ECU' then nullif(v_request ->> 'ecuManufacturer','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'ecuModel','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'readingTool','') else null end,
    array(select jsonb_array_elements_text(v_request -> 'selectedServices')),
    nullif(v_request ->> 'notes',''),
    v_request ->> 'contactName', v_request ->> 'contactPhone', nullif(v_request ->> 'contactEmail',''),
    'PAID', p_payment_provider, p_provider_order_id, p_provider_payment_id,
    p_amount_paise, v_intent.request_sha256, coalesce(p_paid_at, now()),
    case when p_payment_provider='razorpay' then p_provider_order_id else null end,
    case when p_payment_provider='razorpay' then p_provider_payment_id else null end
  ) returning id into v_order_id;

  insert into public.order_files (
    order_id, owner_id, kind, bucket_id, object_path,
    original_name, mime_type, size_bytes, uploaded_by
  ) values (
    v_order_id, v_customer_id, 'original', 'private-ecu-files', v_intent.storage_path,
    v_intent.original_name, v_intent.original_mime, v_intent.original_size, v_customer_id
  ) returning id into v_original_id;

  update public.checkout_intents
  set status='PAID', payment_status='PAID', order_id=v_order_id, payment_provider=p_payment_provider,
      provider_order_id=p_provider_order_id, provider_payment_id=p_provider_payment_id,
      paid_at=coalesce(p_paid_at, now()), updated_at=now()
  where id=v_intent.id and customer_id=v_customer_id;

  return v_order_id;
end;
$$;

revoke all on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) to service_role;

commit;

       or (v_request -> 'partNumberPhoto' ->> 'sha256') !~ '^[a-f0-9]{64}
    id, customer_id, status, category, vehicle_brand, vehicle_type, vehicle_model,
    vehicle_year, ecu_manufacturer, ecu_model, reading_tool, selected_services,
    notes, contact_name, contact_phone, contact_email,
    payment_status, payment_provider, provider_order_id, provider_payment_id,
    verification_amount_paise, payment_request_sha256, paid_at,
    razorpay_order_id, razorpay_payment_id
  ) values (
    extensions.gen_random_uuid(), v_customer_id, 'New', v_category,
    v_request ->> 'vehicleBrand', v_request ->> 'vehicleType', v_request ->> 'vehicleModel',
    v_vehicle_year,
    case when v_category='ECU' then nullif(v_request ->> 'ecuManufacturer','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'ecuModel','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'readingTool','') else null end,
    array(select jsonb_array_elements_text(v_request -> 'selectedServices')),
    nullif(v_request ->> 'notes',''),
    v_request ->> 'contactName', v_request ->> 'contactPhone', nullif(v_request ->> 'contactEmail',''),
    'PAID', p_payment_provider, p_provider_order_id, p_provider_payment_id,
    p_amount_paise, v_intent.request_sha256, coalesce(p_paid_at, now()),
    case when p_payment_provider='razorpay' then p_provider_order_id else null end,
    case when p_payment_provider='razorpay' then p_provider_payment_id else null end
  ) returning id into v_order_id;

  insert into public.order_files (
    order_id, owner_id, kind, bucket_id, object_path,
    original_name, mime_type, size_bytes, uploaded_by
  ) values (
    v_order_id, v_customer_id, 'original', 'private-ecu-files', v_intent.storage_path,
    v_intent.original_name, v_intent.original_mime, v_intent.original_size, v_customer_id
  ) returning id into v_original_id;

  update public.checkout_intents
  set status='PAID', payment_status='PAID', order_id=v_order_id, payment_provider=p_payment_provider,
      provider_order_id=p_provider_order_id, provider_payment_id=p_provider_payment_id,
      paid_at=coalesce(p_paid_at, now()), updated_at=now()
  where id=v_intent.id and customer_id=v_customer_id;

  return v_order_id;
end;
$$;

revoke all on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) to service_role;

commit;
 then
    raise exception 'Invalid verified payment data' using errcode='22023';
  end if;

  select * into v_intent
  from public.checkout_intents
  where id = p_intent_id and customer_id = v_customer_id
  for update;

  if not found then
    raise exception 'Checkout intent not found' using errcode='P0002';
  end if;

  if v_intent.payment_status = 'PAID' and v_intent.status = 'PAID' then
    if v_intent.payment_provider = p_payment_provider
       and v_intent.provider_order_id = p_provider_order_id
       and v_intent.provider_payment_id = p_provider_payment_id
       and v_intent.amount_paise = p_amount_paise then
      v_order_id := v_intent.order_id;
      if v_order_id is null then
        select id into v_order_id from public.orders where provider_order_id = p_provider_order_id limit 1;
      end if;
      if v_order_id is not null then return v_order_id; end if;
    end if;
    raise exception 'Checkout intent was already paid with different payment references' using errcode='23505';
  end if;

  if v_intent.status not in ('FILE_STAGED','PAYMENT_PENDING')
     or coalesce(p_paid_at, now()) > v_intent.expires_at
     or coalesce(p_paid_at, now()) > now() + interval '5 minutes'
     or v_intent.payment_status <> 'PENDING' then
    raise exception 'Checkout intent is not payable' using errcode='40900';
  end if;
  if v_intent.payment_provider is not null and v_intent.payment_provider <> p_payment_provider then
    raise exception 'Payment provider does not match this checkout' using errcode='22023';
  end if;
  if v_intent.provider_order_id is not null and v_intent.provider_order_id <> p_provider_order_id then
    raise exception 'Provider order does not match this checkout' using errcode='22023';
  end if;
  if v_intent.amount_paise <> p_amount_paise or v_intent.currency <> p_currency then
    raise exception 'Payment amount or currency does not match this checkout' using errcode='22023';
  end if;

  if not exists (
    select 1 from storage.objects
    where bucket_id='private-ecu-files' and name=v_intent.storage_path
  ) then
    raise exception 'Original file is not staged in private storage' using errcode='P0002';
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name='efsi_payment_gate_proof_secret'
  limit 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'Payment verification is not configured' using errcode='55000';
  end if;

  v_expected_proof := encode(extensions.hmac(
    convert_to(
      'EFSI_PAYMENT_CONFIRMATION_V2|' ||
      v_customer_id::text || '|' ||
      v_intent.id::text || '|' ||
      p_payment_provider || '|' ||
      p_provider_order_id || '|' ||
      p_provider_payment_id || '|' ||
      p_amount_paise::text || '|' ||
      v_intent.request_sha256,
      'UTF8'
    ),
    convert_to(v_secret,'UTF8'),
    'sha256'
  ), 'hex');

  if lower(p_payment_proof) <> v_expected_proof then
    raise exception 'Payment server proof is invalid' using errcode='42501';
  end if;

  if exists (
    select 1 from public.orders
    where provider_order_id = p_provider_order_id
       or provider_payment_id = p_provider_payment_id
  ) then
    raise exception 'Payment reference already used' using errcode='23505';
  end if;

  v_request := v_intent.request_json;
  v_category := v_request ->> 'category';
  v_vehicle_year := nullif(v_request ->> 'vehicleYear','')::smallint;

  insert into public.orders (
    id, customer_id, status, category, vehicle_brand, vehicle_type, vehicle_model,
    vehicle_year, ecu_manufacturer, ecu_model, reading_tool, selected_services,
    notes, contact_name, contact_phone, contact_email,
    payment_status, payment_provider, provider_order_id, provider_payment_id,
    verification_amount_paise, payment_request_sha256, paid_at,
    razorpay_order_id, razorpay_payment_id
  ) values (
    extensions.gen_random_uuid(), v_customer_id, 'New', v_category,
    v_request ->> 'vehicleBrand', v_request ->> 'vehicleType', v_request ->> 'vehicleModel',
    v_vehicle_year,
    case when v_category='ECU' then nullif(v_request ->> 'ecuManufacturer','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'ecuModel','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'readingTool','') else null end,
    array(select jsonb_array_elements_text(v_request -> 'selectedServices')),
    nullif(v_request ->> 'notes',''),
    v_request ->> 'contactName', v_request ->> 'contactPhone', nullif(v_request ->> 'contactEmail',''),
    'PAID', p_payment_provider, p_provider_order_id, p_provider_payment_id,
    p_amount_paise, v_intent.request_sha256, coalesce(p_paid_at, now()),
    case when p_payment_provider='razorpay' then p_provider_order_id else null end,
    case when p_payment_provider='razorpay' then p_provider_payment_id else null end
  ) returning id into v_order_id;

  insert into public.order_files (
    order_id, owner_id, kind, bucket_id, object_path,
    original_name, mime_type, size_bytes, uploaded_by
  ) values (
    v_order_id, v_customer_id, 'original', 'private-ecu-files', v_intent.storage_path,
    v_intent.original_name, v_intent.original_mime, v_intent.original_size, v_customer_id
  ) returning id into v_original_id;

  update public.checkout_intents
  set status='PAID', payment_status='PAID', order_id=v_order_id, payment_provider=p_payment_provider,
      provider_order_id=p_provider_order_id, provider_payment_id=p_provider_payment_id,
      paid_at=coalesce(p_paid_at, now()), updated_at=now()
  where id=v_intent.id and customer_id=v_customer_id;

  return v_order_id;
end;
$$;

revoke all on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) to service_role;

commit;

       or (v_request -> 'modulePhoto' ->> 'storagePath') <> ('content/' || (v_request -> 'modulePhoto' ->> 'sha256'))
       or (v_request -> 'partNumberPhoto' ->> 'storagePath') <> ('content/' || (v_request -> 'partNumberPhoto' ->> 'sha256')) then
      raise exception 'Airbag photo metadata is invalid' using errcode='22023';
    end if;
    if not exists (select 1 from storage.objects where bucket_id='private-ecu-files' and name=v_request -> 'modulePhoto' ->> 'storagePath')
       or not exists (select 1 from storage.objects where bucket_id='private-ecu-files' and name=v_request -> 'partNumberPhoto' ->> 'storagePath') then
      raise exception 'Airbag photos are not staged in private storage' using errcode='P0002';
    end if;
  end if;

  insert into public.orders (
    id, customer_id, status, category, vehicle_brand, vehicle_type, vehicle_model,
    vehicle_year, ecu_manufacturer, ecu_model, reading_tool, selected_services,
    notes, contact_name, contact_phone, contact_email,
    payment_status, payment_provider, provider_order_id, provider_payment_id,
    verification_amount_paise, payment_request_sha256, paid_at,
    razorpay_order_id, razorpay_payment_id
  ) values (
    extensions.gen_random_uuid(), v_customer_id, 'New', v_category,
    v_request ->> 'vehicleBrand', v_request ->> 'vehicleType', v_request ->> 'vehicleModel',
    v_vehicle_year,
    case when v_category='ECU' then nullif(v_request ->> 'ecuManufacturer','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'ecuModel','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'readingTool','') else null end,
    array(select jsonb_array_elements_text(v_request -> 'selectedServices')),
    nullif(v_request ->> 'notes',''),
    v_request ->> 'contactName', v_request ->> 'contactPhone', nullif(v_request ->> 'contactEmail',''),
    'PAID', p_payment_provider, p_provider_order_id, p_provider_payment_id,
    p_amount_paise, v_intent.request_sha256, coalesce(p_paid_at, now()),
    case when p_payment_provider='razorpay' then p_provider_order_id else null end,
    case when p_payment_provider='razorpay' then p_provider_payment_id else null end
  ) returning id into v_order_id;

  insert into public.order_files (
    order_id, owner_id, kind, bucket_id, object_path,
    original_name, mime_type, size_bytes, uploaded_by
  ) values (
    v_order_id, v_customer_id, 'original', 'private-ecu-files', v_intent.storage_path,
    v_intent.original_name, v_intent.original_mime, v_intent.original_size, v_customer_id
  ) returning id into v_original_id;

  update public.checkout_intents
  set status='PAID', payment_status='PAID', order_id=v_order_id, payment_provider=p_payment_provider,
      provider_order_id=p_provider_order_id, provider_payment_id=p_provider_payment_id,
      paid_at=coalesce(p_paid_at, now()), updated_at=now()
  where id=v_intent.id and customer_id=v_customer_id;

  return v_order_id;
end;
$$;

revoke all on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) to service_role;

commit;
 then
    raise exception 'Invalid verified payment data' using errcode='22023';
  end if;

  select * into v_intent
  from public.checkout_intents
  where id = p_intent_id and customer_id = v_customer_id
  for update;

  if not found then
    raise exception 'Checkout intent not found' using errcode='P0002';
  end if;

  if v_intent.payment_status = 'PAID' and v_intent.status = 'PAID' then
    if v_intent.payment_provider = p_payment_provider
       and v_intent.provider_order_id = p_provider_order_id
       and v_intent.provider_payment_id = p_provider_payment_id
       and v_intent.amount_paise = p_amount_paise then
      v_order_id := v_intent.order_id;
      if v_order_id is null then
        select id into v_order_id from public.orders where provider_order_id = p_provider_order_id limit 1;
      end if;
      if v_order_id is not null then return v_order_id; end if;
    end if;
    raise exception 'Checkout intent was already paid with different payment references' using errcode='23505';
  end if;

  if v_intent.status not in ('FILE_STAGED','PAYMENT_PENDING')
     or coalesce(p_paid_at, now()) > v_intent.expires_at
     or coalesce(p_paid_at, now()) > now() + interval '5 minutes'
     or v_intent.payment_status <> 'PENDING' then
    raise exception 'Checkout intent is not payable' using errcode='40900';
  end if;
  if v_intent.payment_provider is not null and v_intent.payment_provider <> p_payment_provider then
    raise exception 'Payment provider does not match this checkout' using errcode='22023';
  end if;
  if v_intent.provider_order_id is not null and v_intent.provider_order_id <> p_provider_order_id then
    raise exception 'Provider order does not match this checkout' using errcode='22023';
  end if;
  if v_intent.amount_paise <> p_amount_paise or v_intent.currency <> p_currency then
    raise exception 'Payment amount or currency does not match this checkout' using errcode='22023';
  end if;

  if not exists (
    select 1 from storage.objects
    where bucket_id='private-ecu-files' and name=v_intent.storage_path
  ) then
    raise exception 'Original file is not staged in private storage' using errcode='P0002';
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name='efsi_payment_gate_proof_secret'
  limit 1;
  if v_secret is null or length(v_secret) < 32 then
    raise exception 'Payment verification is not configured' using errcode='55000';
  end if;

  v_expected_proof := encode(extensions.hmac(
    convert_to(
      'EFSI_PAYMENT_CONFIRMATION_V2|' ||
      v_customer_id::text || '|' ||
      v_intent.id::text || '|' ||
      p_payment_provider || '|' ||
      p_provider_order_id || '|' ||
      p_provider_payment_id || '|' ||
      p_amount_paise::text || '|' ||
      v_intent.request_sha256,
      'UTF8'
    ),
    convert_to(v_secret,'UTF8'),
    'sha256'
  ), 'hex');

  if lower(p_payment_proof) <> v_expected_proof then
    raise exception 'Payment server proof is invalid' using errcode='42501';
  end if;

  if exists (
    select 1 from public.orders
    where provider_order_id = p_provider_order_id
       or provider_payment_id = p_provider_payment_id
  ) then
    raise exception 'Payment reference already used' using errcode='23505';
  end if;

  v_request := v_intent.request_json;
  v_category := v_request ->> 'category';
  v_vehicle_year := nullif(v_request ->> 'vehicleYear','')::smallint;

  insert into public.orders (
    id, customer_id, status, category, vehicle_brand, vehicle_type, vehicle_model,
    vehicle_year, ecu_manufacturer, ecu_model, reading_tool, selected_services,
    notes, contact_name, contact_phone, contact_email,
    payment_status, payment_provider, provider_order_id, provider_payment_id,
    verification_amount_paise, payment_request_sha256, paid_at,
    razorpay_order_id, razorpay_payment_id
  ) values (
    extensions.gen_random_uuid(), v_customer_id, 'New', v_category,
    v_request ->> 'vehicleBrand', v_request ->> 'vehicleType', v_request ->> 'vehicleModel',
    v_vehicle_year,
    case when v_category='ECU' then nullif(v_request ->> 'ecuManufacturer','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'ecuModel','') else null end,
    case when v_category='ECU' then nullif(v_request ->> 'readingTool','') else null end,
    array(select jsonb_array_elements_text(v_request -> 'selectedServices')),
    nullif(v_request ->> 'notes',''),
    v_request ->> 'contactName', v_request ->> 'contactPhone', nullif(v_request ->> 'contactEmail',''),
    'PAID', p_payment_provider, p_provider_order_id, p_provider_payment_id,
    p_amount_paise, v_intent.request_sha256, coalesce(p_paid_at, now()),
    case when p_payment_provider='razorpay' then p_provider_order_id else null end,
    case when p_payment_provider='razorpay' then p_provider_payment_id else null end
  ) returning id into v_order_id;

  insert into public.order_files (
    order_id, owner_id, kind, bucket_id, object_path,
    original_name, mime_type, size_bytes, uploaded_by
  ) values (
    v_order_id, v_customer_id, 'original', 'private-ecu-files', v_intent.storage_path,
    v_intent.original_name, v_intent.original_mime, v_intent.original_size, v_customer_id
  ) returning id into v_original_id;

  update public.checkout_intents
  set status='PAID', payment_status='PAID', order_id=v_order_id, payment_provider=p_payment_provider,
      provider_order_id=p_provider_order_id, provider_payment_id=p_provider_payment_id,
      paid_at=coalesce(p_paid_at, now()), updated_at=now()
  where id=v_intent.id and customer_id=v_customer_id;

  return v_order_id;
end;
$$;

revoke all on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.efsi_finalize_paid_checkout_webhook(uuid,uuid,text,text,text,bigint,text,timestamptz,text) to service_role;

commit;
