-- Razorpay webhook automation. No storage objects or existing payment records are modified.
begin;

alter table public.orders
  add column if not exists second_stage_payment_link_id text,
  add column if not exists second_stage_razorpay_payment_id text;

alter table public.orders
  drop constraint if exists orders_second_stage_payment_link_id_check;
alter table public.orders
  add constraint orders_second_stage_payment_link_id_check
  check (second_stage_payment_link_id is null or second_stage_payment_link_id ~ '^plink_[A-Za-z0-9]+$');

create table if not exists public.razorpay_webhook_events (
  event_id text primary key check (char_length(event_id) between 1 and 160),
  event_type text not null check (event_type in ('payment.captured','payment_link.paid')),
  status text not null default 'processing' check (status in ('processing','processed','failed')),
  attempts integer not null default 1 check (attempts between 1 and 100),
  last_error text check (last_error is null or char_length(last_error) <= 400),
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
alter table public.razorpay_webhook_events enable row level security;
revoke all on public.razorpay_webhook_events from public, anon, authenticated;
grant select, insert, update on public.razorpay_webhook_events to service_role;

-- Webhook-only variant of the existing checkout finalizer. It preserves the original
-- validation, file checks, proof calculation, order creation and notification triggers,
-- but accepts the verified customer id as an argument instead of requiring auth.uid().
