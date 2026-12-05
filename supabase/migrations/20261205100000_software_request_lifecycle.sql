-- Permanently delete Admin-selected customer requests.
-- Associated private request messages are removed by the existing ON DELETE CASCADE FK.
-- An unsettled Razorpay payment link must be cancelled or expire before the request can be deleted.

-- Required by the payment-history deletion guard below; keep this before function creation.
alter table public.forum_customer_requests
  add column if not exists software_payment_verified_at timestamptz;
CREATE OR REPLACE FUNCTION public.efsi_admin_delete_customer_request(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  r public.forum_customer_requests%rowtype;
BEGIN
  IF COALESCE(((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator role required' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO r
    FROM public.forum_customer_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF r.request_type = 'software_requirement'
     AND COALESCE(r.software_status, '') = 'awaiting_payment'
     AND (r.software_payment_link_id IS NOT NULL OR r.software_payment_link IS NOT NULL)
     AND r.software_payment_verified_at IS NULL THEN
    RAISE EXCEPTION 'An unsettled Razorpay payment link exists. Cancel the link or wait for it to expire before deleting this request.'
      USING ERRCODE = '55000';
  END IF;

  DELETE FROM public.forum_customer_requests
   WHERE id = p_request_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.efsi_admin_delete_customer_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.efsi_admin_delete_customer_request(uuid) TO authenticated;

COMMENT ON FUNCTION public.efsi_admin_delete_customer_request(uuid) IS
  'Admin-only permanent deletion. Removes the request and cascaded private messages. Blocks deletion while an unsettled Razorpay payment link is attached.';
