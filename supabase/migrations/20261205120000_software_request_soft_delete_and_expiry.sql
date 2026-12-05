-- Software request removal and stale-request expiry.
-- Admin "Delete" is a shared soft-hide: preserve payment, delivery and message history.
create or replace function public.efsi_admin_delete_customer_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if coalesce(((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'), false) is not true then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;

  update public.forum_customer_requests
     set status = 'closed',
         admin_archived_at = pg_catalog.now(),
         customer_hidden_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   where id = p_request_id;

  if not found then
    raise exception 'Customer request not found.' using errcode = 'P0002';
  end if;
end;
$function$;

revoke all on function public.efsi_admin_delete_customer_request(uuid) from public, anon;
grant execute on function public.efsi_admin_delete_customer_request(uuid) to authenticated;

comment on function public.efsi_admin_delete_customer_request(uuid) is
  'Admin-only soft deletion. Hides a customer request from active Admin and Member views while retaining payment, delivery and message history.';
