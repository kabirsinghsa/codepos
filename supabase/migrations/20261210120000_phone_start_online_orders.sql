-- Phone start (customer starts the wash from the car) and online wash orders (PayFast)

ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision,
  ADD COLUMN IF NOT EXISTS phone_start_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS phone_start_radius_m integer NOT NULL DEFAULT 150,
  ADD COLUMN IF NOT EXISTS online_sales_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.wash_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  site_wash_id uuid REFERENCES public.site_washes(id) ON DELETE SET NULL,
  option_ids uuid[] NOT NULL DEFAULT '{}',
  extra_ids uuid[] NOT NULL DEFAULT '{}',
  vehicle_type text NOT NULL DEFAULT 'any',
  wash_name text,
  amount numeric NOT NULL,
  customer_phone text,
  payment_status text NOT NULL DEFAULT 'pending',   -- pending | paid | cancelled | failed
  payfast_payment_id text,
  wash_code_id uuid REFERENCES public.wash_codes(id) ON DELETE SET NULL,
  code text,
  access_token uuid NOT NULL DEFAULT gen_random_uuid(),   -- lets only the buyer see the code
  whatsapp_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_wash_orders_site_created ON public.wash_orders(site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wash_orders_site_wash_id ON public.wash_orders(site_wash_id);
CREATE INDEX IF NOT EXISTS idx_wash_orders_wash_code_id ON public.wash_orders(wash_code_id);

ALTER TABLE public.wash_orders ENABLE ROW LEVEL SECURITY;
-- Customers never read this table directly (the get-wash-order function checks the access token).
DROP POLICY IF EXISTS "Admins read wash_orders" ON public.wash_orders;
CREATE POLICY "Admins read wash_orders" ON public.wash_orders FOR SELECT TO authenticated
  USING (public.has_role((select auth.uid()), 'admin') OR (public.has_role((select auth.uid()), 'site_manager') AND site_id = public.get_user_site_id((select auth.uid()))));
