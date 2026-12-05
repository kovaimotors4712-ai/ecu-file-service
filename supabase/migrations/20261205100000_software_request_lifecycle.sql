-- Hide deleted customer requests from both the Admin active inbox and the Member active request list.
-- Keep the underlying row and its payment/delivery history for audit and support purposes.
CREATE OR REPLACE FUNCTION public.efsi_admin_delete_customer_request(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF COALESCE(((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator role required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.forum_customer_requests
     SET admin_archived_at = COALESCE(admin_archived_at, pg_catalog.now()),
         customer_hidden_at = COALESCE(customer_hidden_at, pg_catalog.now()),
         updated_at = pg_catalog.now()
   WHERE id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer request not found.' USING ERRCODE = 'P0002';
  END IF;
END;
$function$;
