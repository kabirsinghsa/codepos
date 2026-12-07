-- Refresh READY/BUSY timestamps on every relay-box heartbeat (every 20 s) instead of every 30 s+,
-- so the scanner box (60 s offline limit) no longer flickers to MACHINE OFFLINE.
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
     OR v_bat IS NULL OR v_bat < now() - interval '10 seconds'
     OR v_rat IS NULL OR v_rat < now() - interval '10 seconds' THEN
    UPDATE public.wash_bay_status
       SET machine_busy = p_busy, busy_updated_at = now(),
           machine_ready = p_ready, ready_updated_at = now(),
           locked_until = CASE WHEN v_busy AND NOT p_busy THEN now() ELSE locked_until END
     WHERE id = p_bay;
  END IF;
  RETURN true;
END;
$$;
