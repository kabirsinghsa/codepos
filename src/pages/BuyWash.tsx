import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Check, CreditCard, Loader2, Play } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import CustomerShell from '@/components/CustomerShell';
import { callFunction } from '@/lib/callFunction';

const VEHICLES = [
  { id: 'small_medium', label: 'Small / Medium' },
  { id: 'bakkie_suv', label: 'Bakkie / SUV' },
  { id: 'quantum', label: 'Quantum' },
];
const money = (n: number) => `R${n.toFixed(2)}`;

/** Customer page: buy a wash code online (PayFast). */
export default function BuyWash() {
  const { bay: bayParam } = useParams();
  const bay = Number.parseInt(bayParam || '', 10) || 0;
  const [params] = useSearchParams();
  const [site, setSite] = useState<any>(null);
  const [missing, setMissing] = useState(false);
  const [washes, setWashes] = useState<any[]>([]);
  const [options, setOptions] = useState<any[]>([]);
  const [extras, setExtras] = useState<any[]>([]);
  const [vehicle, setVehicle] = useState('small_medium');
  const [washId, setWashId] = useState<string | null>(null);
  const [optionIds, setOptionIds] = useState<Set<string>>(new Set());
  const [extraIds, setExtraIds] = useState<Set<string>>(new Set());
  const [phone, setPhone] = useState(() => { try { return localStorage.getItem('ges_buy_phone') || ''; } catch { return ''; } });
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!bay) { setMissing(true); return; }
    const db = supabase as any;
    db.from('sites').select('id, name, logo_url, vehicle_pricing, online_sales_enabled, active').eq('bay_id', bay).maybeSingle()
      .then(async ({ data: s }: any) => {
        if (!s || s.active === false) { setMissing(true); return; }
        setSite(s);
        const [w, o, e] = await Promise.all([
          db.from('site_washes').select('id, name, description, price, price_suv, price_quantum').eq('site_id', s.id).eq('active', true).order('sort_order').order('created_at'),
          db.from('site_vehicle_options').select('id, name').eq('site_id', s.id).eq('active', true).order('sort_order').order('created_at'),
          db.from('wash_extras').select('id, name, price').eq('active', true).or(`site_id.eq.${s.id},site_id.is.null`).order('sort_order').order('name'),
        ]);
        setWashes(w.data || []); setOptions(o.data || []); setExtras(e.data || []);
        if (w.data?.length) setWashId(w.data[0].id);
      });
  }, [bay]);

  const pricingOn = site?.vehicle_pricing !== false;
  const priceOf = (w: any) => Number(!pricingOn || vehicle === 'small_medium' ? w.price : vehicle === 'bakkie_suv' ? w.price_suv : w.price_quantum) || 0;
  const wash = washes.find(w => w.id === washId);
  const total = useMemo(() => (wash ? priceOf(wash) : 0) + extras.filter(e => extraIds.has(e.id)).reduce((s, e) => s + Number(e.price || 0), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wash, extras, extraIds, vehicle, pricingOn]);
  const toggle = (set: Set<string>, id: string, fn: (s: Set<string>) => void) => { const n = new Set(set); n.has(id) ? n.delete(id) : n.add(id); fn(n); };
  const phoneOk = !phone.trim() || /^0\d{9}$/.test(phone.replace(/\s/g, ''));

  const pay = async () => {
    if (!wash || paying) return;
    if (!phoneOk) { setError('Enter a 10-digit cellphone number like 0821234567, or leave it empty.'); return; }
    setPaying(true); setError('');
    const cleanPhone = phone.replace(/\s/g, '');
    try { localStorage.setItem('ges_buy_phone', cleanPhone); } catch { /* ignore */ }
    const r = await callFunction('create-wash-order', {
      bay, site_wash_id: wash.id, vehicle_type: vehicle, option_ids: [...optionIds], extra_ids: [...extraIds], customer_phone: cleanPhone,
    });
    if (!r.ok || !r.data?.payfast_url) { setError(r.data?.error || 'Could not start the payment.'); setPaying(false); return; }
    // Hand over to PayFast with a normal form post
    const form = document.createElement('form');
    form.method = 'POST'; form.action = r.data.payfast_url;
    Object.entries(r.data.payfast_data as Record<string, string>).forEach(([k, v]) => {
      const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; form.appendChild(i);
    });
    document.body.appendChild(form); form.submit();
  };

  if (missing) return <CustomerShell title="Car wash not found"><p className="premium-card p-6 text-sm text-muted-foreground">This link is not valid.</p></CustomerShell>;
  if (!site) return <CustomerShell title="Loading…"><div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div></CustomerShell>;
  if (!site.online_sales_enabled) return (
    <CustomerShell title={site.name} logo={site.logo_url || undefined}>
      <p className="premium-card p-6 text-sm text-muted-foreground">Online buying is not available at this car wash yet. Please pay at the counter.</p>
    </CustomerShell>
  );

  const chip = (on: boolean) => `rounded-xl border p-3 text-left transition-colors ${on ? 'border-primary bg-primary/10' : 'border-border bg-secondary hover:border-primary/40'}`;
  return (
    <CustomerShell title={site.name} subtitle="Buy a wash" logo={site.logo_url || undefined}>
      {params.get('cancelled') && <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-600 dark:text-amber-400">Payment cancelled. You have not been charged.</p>}

      <section className="premium-card p-5 space-y-5">
        {pricingOn && (
          <div className="space-y-2">
            <p className="section-label">1 — Your vehicle</p>
            <div className="grid grid-cols-3 gap-2">
              {VEHICLES.map(v => <button key={v.id} onClick={() => setVehicle(v.id)} className={`${chip(vehicle === v.id)} text-center text-xs font-semibold`}>{v.label}</button>)}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <p className="section-label">{pricingOn ? '2' : '1'} — Wash</p>
          {washes.length === 0 && <p className="text-sm text-muted-foreground">No washes set up yet.</p>}
          <div className="grid gap-2">
            {washes.map(w => (
              <button key={w.id} onClick={() => setWashId(w.id)} className={`${chip(washId === w.id)} flex items-center gap-3`}>
                <span className={`w-5 h-5 rounded-full border-2 shrink-0 flex items-center justify-center ${washId === w.id ? 'border-primary' : 'border-border'}`}>{washId === w.id && <span className="w-2.5 h-2.5 rounded-full bg-primary" />}</span>
                <span className="flex-1 min-w-0"><span className="block font-semibold">{w.name}</span>{w.description && <span className="block text-xs text-muted-foreground">{w.description}</span>}</span>
                <span className="font-mono font-bold text-primary">{money(priceOf(w))}</span>
              </button>
            ))}
          </div>
        </div>

        {options.length > 0 && (
          <div className="space-y-2">
            <p className="section-label">Vehicle options · tick all that apply, no extra cost</p>
            <div className="flex flex-wrap gap-2">
              {options.map(o => {
                const on = optionIds.has(o.id);
                return <button key={o.id} onClick={() => toggle(optionIds, o.id, setOptionIds)} className={`${chip(on)} flex items-center gap-2 text-sm font-semibold !py-2.5`}>
                  <span className={`w-4 h-4 rounded border flex items-center justify-center ${on ? 'bg-primary border-primary text-white' : 'border-border'}`}>{on && <Check className="w-3 h-3" />}</span>{o.name}</button>;
              })}
            </div>
          </div>
        )}

        {extras.length > 0 && (
          <div className="space-y-2">
            <p className="section-label">Extras (optional)</p>
            <div className="grid grid-cols-2 gap-2">
              {extras.map(e => {
                const on = extraIds.has(e.id);
                return <button key={e.id} onClick={() => toggle(extraIds, e.id, setExtraIds)} className={chip(on)}>
                  <span className="flex items-center justify-between gap-2"><span className="font-semibold text-sm">{e.name}</span>
                    <span className={`w-4 h-4 rounded border flex items-center justify-center ${on ? 'bg-primary border-primary text-white' : 'border-border'}`}>{on && <Check className="w-3 h-3" />}</span></span>
                  <span className="text-xs font-mono text-muted-foreground">+{money(Number(e.price))}</span></button>;
              })}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <p className="section-label">WhatsApp number (to receive your code)</p>
          <input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" placeholder="082 123 4567"
            className={`w-full h-12 rounded-xl bg-secondary border px-4 font-mono text-lg outline-none focus:border-primary ${phoneOk ? 'border-border' : 'border-destructive'}`} />
          <p className="text-[11px] text-muted-foreground">Optional. Your code is also shown on screen after paying.</p>
        </div>
      </section>

      {error && <p className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

      <button onClick={pay} disabled={!wash || paying || total < 5}
        className="w-full h-16 rounded-2xl gradient-primary text-white text-lg font-bold flex items-center justify-center gap-2 disabled:opacity-40">
        {paying ? <Loader2 className="w-6 h-6 animate-spin" /> : <CreditCard className="w-6 h-6" />} Pay {money(total)}
      </button>
      <p className="text-center text-[11px] text-muted-foreground">Secure payment by PayFast · card, Instant EFT and more</p>

      <Link to={`/go/${bay}`} className="menu-card justify-center"><span className="icon-tile tile-green !w-9 !h-9"><Play /></span>Already have a code? Start your wash</Link>
    </CustomerShell>
  );
}
