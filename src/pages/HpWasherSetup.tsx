import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Cable, Droplets, Loader2, MapPin, Plus, Save, Trash2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { HpConfig, hpConfig } from '@/lib/wiring';
import { useAuth } from '@/hooks/useAuth';

interface Wash { id?: string; name: string; minutes: string; price: string; active: boolean }
interface Site {
  id: string; name: string; bay_id: number | null; hp_config: unknown;
  online_sales_enabled: boolean; phone_start_enabled: boolean;
  latitude: number | null; longitude: number | null; phone_start_radius_m: number;
}

const db = supabase as any;

const HpWasherSetup = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const siteParam = params.get('site') || '';
  const { isAdmin, isSiteManager, siteId } = useAuth();
  const [site, setSite] = useState<Site | null>(null);
  const [washes, setWashes] = useState<Wash[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [cfg, setCfg] = useState<HpConfig>(hpConfig({}));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    if (!isAdmin && !(isSiteManager && siteId === siteParam)) { navigate('/'); return; }
    Promise.all([
      db.from('sites').select('id, name, bay_id, hp_config, online_sales_enabled, phone_start_enabled, latitude, longitude, phone_start_radius_m, site_type').eq('id', siteParam).maybeSingle(),
      db.from('site_washes').select('id, name, duration_seconds, price, active').eq('site_id', siteParam).order('sort_order').order('created_at'),
    ]).then(([s, w]: any[]) => {
      if (s.data && s.data.site_type !== 'hp_washer') { navigate(`/site-washes?site=${siteParam}`, { replace: true }); return; }
      setSite(s.data || null);
      setCfg(hpConfig(s.data?.hp_config));
      setWashes((w.data || []).map((x: any) => ({
        id: x.id, name: x.name, minutes: String(Math.round((x.duration_seconds || 300) / 6) / 10), price: String(x.price ?? 0), active: x.active !== false,
      })));
      setLoading(false);
    });
  }, [siteParam, isAdmin, isSiteManager, siteId, navigate]);

  const setWash = (i: number, patch: Partial<Wash>) => setWashes(prev => prev.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const setSiteField = (patch: Partial<Site>) => setSite(prev => (prev ? { ...prev, ...patch } : prev));

  const useMyLocation = () => {
    if (!navigator.geolocation) { toast.error('This device cannot give its location'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      p => { setSiteField({ latitude: p.coords.latitude, longitude: p.coords.longitude }); setLocating(false); toast.success(`Location set (about ${Math.round(p.coords.accuracy)} m accurate). Press Save.`); },
      () => { setLocating(false); toast.error('Could not get the location. Allow location for this site and try again.'); },
      { enableHighAccuracy: true, timeout: 20000 },
    );
  };

  const save = async () => {
    if (!site) return;
    const bad = washes.find(w => !w.name.trim() || !(Number(w.minutes) > 0) || Number(w.price) < 0 || Number.isNaN(Number(w.price)));
    if (bad) { toast.error('Every wash needs a name, a time in minutes and a price'); return; }
    if (site.phone_start_enabled && (site.latitude == null || site.longitude == null)) { toast.error('Set the bay location for Start from phone'); return; }
    setSaving(true);
    try {
      const { error } = await db.from('sites').update({
        hp_config: cfg, online_sales_enabled: site.online_sales_enabled, phone_start_enabled: site.phone_start_enabled,
        latitude: site.latitude, longitude: site.longitude, phone_start_radius_m: site.phone_start_radius_m || 150,
        ready_input_enabled: true, busy_input_enabled: true, vehicle_pricing: false, relay_count: 1,
        updated_at: new Date().toISOString(),
      }).eq('id', site.id);
      if (error) throw error;
      if (removed.length) {
        const { error: delErr } = await db.from('site_washes').delete().in('id', removed);
        if (delErr) throw delErr;
      }
      for (const [i, w] of washes.entries()) {
        const price = Math.round(Number(w.price) * 100) / 100;
        const row = {
          site_id: site.id, name: w.name.trim(), relay_number: 1, duration_seconds: Math.round(Number(w.minutes) * 60),
          price, price_suv: price, price_quantum: price, sort_order: i, active: w.active,
        };
        const res = w.id ? await db.from('site_washes').update(row).eq('id', w.id) : await db.from('site_washes').insert(row).select('id').single();
        if (res.error) throw res.error;
        if (!w.id && res.data?.id) setWash(i, { id: res.data.id });
      }
      setRemoved([]);
      toast.success('Saved. Press Send settings in Device setup if you changed the switches.');
    } catch (e: any) {
      toast.error(e.message || 'Could not save');
    } finally { setSaving(false); }
  };

  const toggleRow = (label: string, help: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5 cursor-pointer">
      <span><span className="block text-sm font-semibold">{label}</span><span className="block text-[11px] text-muted-foreground">{help}</span></span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );

  if (loading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>;
  if (!site) return <p className="p-6 text-sm text-muted-foreground">Washer bay not found.</p>;

  return (
    <div className="min-h-screen bg-background font-sans">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center gap-3">
          <button onClick={() => navigate('/hp-washers')} aria-label="Back" className="p-2 rounded-xl hover:bg-secondary text-muted-foreground"><ArrowLeft className="w-5 h-5" /></button>
          <span className="icon-tile tile-cyan"><Droplets /></span>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg font-black uppercase tracking-tight truncate">{site.name}</h1>
            <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest">HP washer · Bay {site.bay_id}</p>
          </div>
          <Button onClick={save} disabled={saving} className="gap-1">{saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save</Button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
        <section className="premium-card p-5 space-y-3">
          <h2 className="section-label">Washes</h2>
          <p className="text-xs text-muted-foreground">The time starts when the code is used and never pauses. The pump only runs while the gun is pressed.</p>
          <div className="space-y-2">
            <div className="grid grid-cols-[1fr_70px_80px_auto_auto] gap-2 text-[11px] font-bold uppercase text-muted-foreground px-1">
              <span>Name</span><span>Minutes</span><span>Price R</span><span>On</span><span />
            </div>
            {washes.map((w, i) => (
              <div key={w.id || `new-${i}`} className="grid grid-cols-[1fr_70px_80px_auto_auto] gap-2 items-center">
                <Input value={w.name} onChange={e => setWash(i, { name: e.target.value })} aria-label="Wash name" />
                <Input value={w.minutes} inputMode="decimal" onChange={e => setWash(i, { minutes: e.target.value })} aria-label="Minutes" />
                <Input value={w.price} inputMode="decimal" onChange={e => setWash(i, { price: e.target.value })} aria-label="Price in rand" />
                <Switch checked={w.active} onCheckedChange={(v: boolean) => setWash(i, { active: v })} aria-label="Wash on" />
                <button type="button" aria-label="Delete wash" className="p-2 rounded-lg hover:bg-destructive/10 text-destructive"
                  onClick={() => { if (w.id) setRemoved(r => [...r, w.id!]); setWashes(prev => prev.filter((_, j) => j !== i)); }}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
          <Button variant="outline" size="sm" className="gap-1" onClick={() => setWashes(prev => [...prev, { name: '', minutes: '5', price: '30', active: true }])}>
            <Plus className="w-4 h-4" /> Add wash
          </Button>
        </section>

        <section className="premium-card p-5 space-y-3">
          <h2 className="section-label">Switches</h2>
          {toggleRow('Gun pressure switches (2 in parallel) close when the gun is pressed', cfg.gun_closed_on_press ? 'Closed = spray (pump on)' : 'Open = spray (pump on)', cfg.gun_closed_on_press, v => setCfg({ ...cfg, gun_closed_on_press: v }))}
          {toggleRow('Float closes when there is water', cfg.float_closed_when_ok ? 'Closed = water OK' : 'Closed = tank empty', cfg.float_closed_when_ok, v => setCfg({ ...cfg, float_closed_when_ok: v }))}
          {toggleRow('Extra safety pressure switch fitted', 'Only if there is a separate over-pressure switch. Box shows OUT OF ORDER when it trips', cfg.safety_enabled, v => setCfg({ ...cfg, safety_enabled: v }))}
          {cfg.safety_enabled && toggleRow('Safety switch is closed when OK (NC)', cfg.safety_closed_when_ok ? 'Opens when it trips' : 'Closes when it trips', cfg.safety_closed_when_ok, v => setCfg({ ...cfg, safety_closed_when_ok: v }))}
          <label className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5">
            <span><span className="block text-sm font-semibold">Pump rest time</span><span className="block text-[11px] text-muted-foreground">Seconds the pump stays off before it may start again (stops contactor chatter)</span></span>
            <Input className="w-20" inputMode="numeric" value={String(cfg.min_off_s)} aria-label="Pump rest time in seconds"
              onChange={e => setCfg({ ...cfg, min_off_s: Math.max(0, Math.min(10, Number(e.target.value.replace(/\D/g, '')) || 0)) })} />
          </label>
        </section>

        <section className="premium-card p-5 space-y-3">
          <h2 className="section-label">Customer phone</h2>
          {toggleRow('Buy online', 'Customers pay with PayFast and get a code on their phone', site.online_sales_enabled, v => setSiteField({ online_sales_enabled: v }))}
          {toggleRow('Start from phone', 'Customers start the wash from their phone at the bay', site.phone_start_enabled, v => setSiteField({ phone_start_enabled: v }))}
          {site.phone_start_enabled && (
            <div className="space-y-2">
              <Button variant="outline" size="sm" className="gap-1" disabled={locating} onClick={useMyLocation}>
                {locating ? <Loader2 className="w-4 h-4 animate-spin" /> : <MapPin className="w-4 h-4" />} Use my location (stand at the bay)
              </Button>
              <p className="text-xs text-muted-foreground">
                {site.latitude != null ? `Set: ${site.latitude.toFixed(5)}, ${site.longitude?.toFixed(5)}` : 'Not set yet'} · allowed distance
                <Input className="inline-block w-20 h-8 mx-1" inputMode="numeric" value={String(site.phone_start_radius_m || 150)} aria-label="Allowed distance in metres"
                  onChange={e => setSiteField({ phone_start_radius_m: Number(e.target.value.replace(/\D/g, '')) || 150 })} /> m
              </p>
            </div>
          )}
        </section>

        <section className="flex flex-wrap gap-2">
          {isAdmin && <Button variant="outline" className="gap-1" onClick={() => navigate(`/device-setup?site=${site.id}&device=hpwasher`)}><Zap className="w-4 h-4" /> Device setup</Button>}
          <Button variant="outline" className="gap-1" onClick={() => navigate(`/wiring?site=${site.id}`)}><Cable className="w-4 h-4" /> Wiring</Button>
        </section>
      </main>
    </div>
  );
};

export default HpWasherSetup;
