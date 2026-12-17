import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import { Car, CheckCircle2, Loader2, MapPin, Play, ShoppingCart, Waves, XCircle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import CustomerShell from '@/components/CustomerShell';
import { machineState, useBayStatus } from '@/components/MachineStatus';
import { callFunction, savedOrders } from '@/lib/callFunction';

interface SiteInfo {
  name: string; logo_url: string | null; ready_input_enabled: boolean; busy_input_enabled: boolean;
  phone_start_enabled: boolean; online_sales_enabled: boolean; site_type?: string;
}

function getPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('This phone cannot share its location.')); return; }
    navigator.geolocation.getCurrentPosition(resolve, err => reject(new Error(
      err.code === 1 ? 'Please allow location for this page so we can check you are at the car wash.' : 'Could not get your location. Please try again.',
    )), { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  });
}

/** Customer page: start a wash from the car (opened from the SMS/WhatsApp link, the bay sign or "Start wash now"). */
export default function GoStart() {
  const { bay: bayParam } = useParams();
  const bay = Number.parseInt(bayParam || '', 10) || 0;
  const [params] = useSearchParams();
  const [site, setSite] = useState<SiteInfo | null>(null);
  const [missing, setMissing] = useState(false);
  const [code, setCode] = useState((params.get('code') || '').replace(/\D/g, '').slice(0, 6));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; wash?: string } | null>(null);
  const rows = useBayStatus([bay], 3000);

  useEffect(() => {
    if (!bay) { setMissing(true); return; }
    (supabase as any).from('sites')
      .select('name, logo_url, ready_input_enabled, busy_input_enabled, phone_start_enabled, online_sales_enabled, active, site_type')
      .eq('bay_id', bay).maybeSingle()
      .then(({ data }: any) => { if (!data || data.active === false) setMissing(true); else setSite(data); });
  }, [bay]);

  const myCodes = useMemo(() => savedOrders().filter(o => o.bay === bay && o.code), [bay]);
  const st = site ? machineState(rows[bay], site.ready_input_enabled, site.busy_input_enabled) : null;

  // What the customer should do right now
  const step = !st || st.kind === 'off' ? null
    : st.kind === 'offline' || st.kind === 'never' ? { tone: 'bad', icon: XCircle, title: 'Machine unavailable', text: 'Please call the attendant.' }
    : site?.site_type === 'hp_washer' ? (
        st.kind === 'online-busy' ? { tone: 'busy', icon: Waves, title: 'Washer in use', text: 'Please wait until the current wash is finished.' }
        : st.kind === 'online-notready' ? { tone: 'wait', icon: Waves, title: 'No water', text: 'The tank is filling. Please try again shortly.' }
        : { tone: 'go', icon: CheckCircle2, title: 'Ready', text: 'Start your wash, then press the gun to spray.' })
    : st.kind === 'online-busy' ? { tone: 'busy', icon: Waves, title: 'Washing', text: 'Please wait until the wash is finished.' }
    : st.kind === 'online-notready' ? { tone: 'wait', icon: Car, title: 'Drive in', text: 'Drive into the bay and stop in position.' }
    : { tone: 'go', icon: CheckCircle2, title: 'In position', text: 'You can start your wash.' };
  const canStart = !!site?.phone_start_enabled && code.length === 6 && !busy &&
    (!step || step.tone === 'go');

  const start = async () => {
    setBusy(true); setResult(null);
    try {
      const pos = await getPosition();
      const r = await callFunction('validate-code', {
        code, site_id: bay, site_name: site?.name, source: 'phone',
        lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy,
      });
      if (r.ok && r.data?.valid) setResult({ ok: true, text: 'Your wash is starting. Follow the signs on the machine.', wash: r.data.wash_name });
      else setResult({ ok: false, text: r.data?.error || 'This code could not be used.' });
    } catch (e: any) {
      setResult({ ok: false, text: e?.message || 'Something went wrong. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  if (missing) return <CustomerShell title="Car wash not found"><p className="premium-card p-6 text-sm text-muted-foreground">This link is not valid. Please check the sign at the car wash.</p></CustomerShell>;
  if (!site) return <CustomerShell title="Loading…"><div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div></CustomerShell>;

  const toneCls: Record<string, string> = {
    go: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    wait: 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400',
    busy: 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400',
    bad: 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400',
  };

  return (
    <CustomerShell title={site.name} subtitle="Start your wash from your car" logo={site.logo_url || undefined}>
      {step && (
        <div className={`rounded-2xl border p-4 flex items-center gap-3 ${toneCls[step.tone]}`}>
          <step.icon className="w-8 h-8 shrink-0" />
          <div>
            <p className="text-lg font-bold leading-tight">{step.title}</p>
            <p className="text-sm opacity-90">{step.text}</p>
          </div>
        </div>
      )}

      {result ? (
        <div className={`premium-card p-6 text-center space-y-3 ${result.ok ? '' : ''}`}>
          {result.ok ? <CheckCircle2 className="w-14 h-14 mx-auto text-emerald-500" /> : <XCircle className="w-14 h-14 mx-auto text-destructive" />}
          <p className="text-xl font-bold">{result.ok ? 'Wash starting' : 'Not started'}</p>
          {result.wash && <p className="font-semibold">{result.wash}</p>}
          <p className="text-sm text-muted-foreground">{result.text}</p>
          {!result.ok && <button onClick={() => setResult(null)} className="h-11 px-5 rounded-xl bg-secondary border border-border font-semibold text-sm">Try again</button>}
        </div>
      ) : !site.phone_start_enabled ? (
        <div className="premium-card p-5 text-sm text-muted-foreground">Starting from your phone is not switched on at this car wash. Please use the scanner or keypad at the bay.</div>
      ) : (
        <section className="premium-card p-5 space-y-4">
          <div>
            <p className="section-label mb-2">Your wash code</p>
            <input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code"
              placeholder="6-digit code" className="w-full h-16 rounded-xl bg-secondary border border-border text-center font-mono text-3xl tracking-[0.3em] outline-none focus:border-primary" />
          </div>
          {myCodes.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {myCodes.slice(0, 4).map(o => (
                <button key={o.order} onClick={() => setCode(o.code!)} className={`px-3 py-2 rounded-lg border text-xs font-semibold ${code === o.code ? 'border-primary bg-primary/10' : 'border-border bg-secondary'}`}>
                  <span className="font-mono">{o.code}</span> · {o.wash}
                </button>
              ))}
            </div>
          )}
          <button onClick={start} disabled={!canStart}
            className="w-full h-16 rounded-2xl gradient-primary text-white text-lg font-bold flex items-center justify-center gap-2 disabled:opacity-40">
            {busy ? <Loader2 className="w-6 h-6 animate-spin" /> : <Play className="w-6 h-6" />} Start wash
          </button>
          <p className="text-[11px] text-muted-foreground flex items-start gap-1.5"><MapPin className="w-3.5 h-3.5 shrink-0 mt-px" /> We check your phone's location once, to make sure you are at the car wash. Stay in your car.</p>
        </section>
      )}

      {site.online_sales_enabled && (
        <Link to={`/buy/${bay}`} className="menu-card justify-center"><span className="icon-tile tile-orange !w-9 !h-9"><ShoppingCart /></span>No code? Buy a wash</Link>
      )}
    </CustomerShell>
  );
}
