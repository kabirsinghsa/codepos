-- GES Code Controller: machine READY signal + vehicle options (roof rack, pick-up, jeep...)
-- Safe to run more than once. Supabase: SQL Editor -> New query -> paste -> Run.

-- 1. Up to 16 relays per site
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conrelid::regclass AS tbl, conname FROM pg_constraint
           WHERE contype = 'c'
             AND conrelid IN ('public.sites'::regclass, 'public.site_washes'::regclass)
             AND pg_get_constraintdef(oid) ~ '(relay_count|package_relay|relay_number)'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;
ALTER TABLE public.sites       ADD CONSTRAINT sites_relay_count_check   CHECK (relay_count   BETWEEN 1 AND 16);
ALTER TABLE public.sites       ADD CONSTRAINT sites_package_relay_check CHECK (package_relay BETWEEN 1 AND 16);
ALTER TABLE public.site_washes ADD CONSTRAINT site_washes_relay_number_check CHECK (relay_number BETWEEN 1 AND 16);

-- 2. Machine READY input per site (QR codes only accepted while the machine says ready)
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS ready_input_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.wash_bay_status
  ADD COLUMN IF NOT EXISTS machine_ready boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ready_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS current_relays integer[];

-- 3. Vehicle options: each switches its own relay together with the programme relay (no extra price)
CREATE TABLE IF NOT EXISTS public.site_vehicle_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  name text NOT NULL,
  relay_number integer NOT NULL CHECK (relay_number BETWEEN 1 AND 16),
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_site_vehicle_options_site ON public.site_vehicle_options(site_id, sort_order);
ALTER TABLE public.site_vehicle_options ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can read site_vehicle_options" ON public.site_vehicle_options;
CREATE POLICY "Anyone can read site_vehicle_options" ON public.site_vehicle_options FOR SELECT USING (true);
DROP POLICY IF EXISTS "Admins or site managers manage site_vehicle_options" ON public.site_vehicle_options;
CREATE POLICY "Admins or site managers manage site_vehicle_options" ON public.site_vehicle_options FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR (public.has_role(auth.uid(), 'site_manager') AND site_id = public.get_user_site_id(auth.uid())))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR (public.has_role(auth.uid(), 'site_manager') AND site_id = public.get_user_site_id(auth.uid())));

-- 4. A wash code remembers every relay it must switch (programme + options)
ALTER TABLE public.wash_codes
  ADD COLUMN IF NOT EXISTS relays integer[],
  ADD COLUMN IF NOT EXISTS option_names text[];

-- 5. ESP32 reports busy + ready (device key checked; row only rewritten on change or every 30 s)
CREATE OR REPLACE FUNCTION public.report_bay_state(p_bay integer, p_key text, p_busy boolean, p_ready boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_site uuid; v_ok boolean; v_busy boolean; v_ready boolean; v_bat timestamptz; v_rat timestamptz;
BEGIN
  SELECT s.id INTO v_site FROM public.sites s WHERE s.bay_id = p_bay;
  IF v_site IS NULL THEN RETURN false; END IF;
  SELECT (d.device_key = p_key) INTO v_ok FROM public.site_devices d WHERE d.site_id = v_site;
  IF NOT COALESCE(v_ok, false) THEN RETURN false; END IF;

  SELECT machine_busy, busy_updated_at, machine_ready, ready_updated_at
    INTO v_busy, v_bat, v_ready, v_rat FROM public.wash_bay_status WHERE id = p_bay;
  IF v_busy IS DISTINCT FROM p_busy OR v_ready IS DISTINCT FROM p_ready
     OR v_bat IS NULL OR v_bat < now() - interval '30 seconds'
     OR v_rat IS NULL OR v_rat < now() - interval '30 seconds' THEN
    UPDATE public.wash_bay_status
       SET machine_busy = p_busy, busy_updated_at = now(),
           machine_ready = p_ready, ready_updated_at = now(),
           locked_until = CASE WHEN v_busy AND NOT p_busy THEN now() ELSE locked_until END
     WHERE id = p_bay;
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.report_bay_state(integer, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.report_bay_state(integer, text, boolean, boolean) TO anon, authenticated;

-- 6. Clearing a bay also clears the relays of the last wash
CREATE OR REPLACE FUNCTION public.reset_bay_idle(p_bay_id integer)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.wash_bay_status
  SET status = 'idle', current_wash_type = NULL, current_code = NULL, current_relay = NULL,
      current_relays = NULL, started_at = NULL, updated_at = now()
  WHERE id = p_bay_id AND status <> 'idle'
    AND (started_at IS NULL OR started_at < now() - interval '8 seconds');
$$;
REVOKE ALL ON FUNCTION public.reset_bay_idle(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reset_bay_idle(integer) TO anon, authenticated;
