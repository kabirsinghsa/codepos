import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Cable, Droplets, Loader2, Plus, QrCode, Settings2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MachineStatusBadge, hpState, machineState, useBayStatus } from '@/components/MachineStatus';
import { HP_DEFAULTS } from '@/lib/wiring';
import { useAuth } from '@/hooks/useAuth';

interface HpSite { id: string; name: string; address: string; active: boolean; bay_id: number | null }

const db = supabase as any;

/** Default washes for a new bay: 4 times, change them on the setup page. */
const STARTER_WASHES = [
  { name: 'Quick wash', minutes: 3, price: 20 },
  { name: 'Standard wash', minutes: 5, price: 30 },
  { name: 'Long wash', minutes: 8, price: 45 },
  { name: 'Max wash', minutes: 12, price: 60 },
];

const HpWashers = () => {
  const navigate = useNavigate();
  const { isAdmin, isSiteManager, siteId } = useAuth();
  const [sites, setSites] = useState<HpSite[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const bayRows = useBayStatus(sites.map(s => s.bay_id));

  useEffect(() => { if (!isAdmin && !isSiteManager) navigate('/'); }, [isAdmin, isSiteManager, navigate]);

  const load = useCallback(async () => {
    let q = db.from('sites').select('id, name, address, active, bay_id').eq('site_type', 'hp_washer').order('created_at');
    if (!isAdmin && siteId) q = q.eq('id', siteId);
    const { data, error } = await q;
    if (error) toast.error('Could not load the HP washers');
    setSites(data || []);
    setLoading(false);
  }, [isAdmin, siteId]);
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    if (!name.trim()) { toast.error('Give the washer bay a name'); return; }
    setSaving(true);
    try {
      const { data: site, error } = await db.from('sites').insert({
        name: name.trim(), address: address.trim(), site_type: 'hp_washer', hp_config: HP_DEFAULTS,
        vehicle_pricing: false, relay_count: 1, package_relay: 1, shop_enabled: false,
        ready_input_enabled: true, busy_input_enabled: true,
      }).select('id').single();
      if (error) throw error;
      await db.from('site_washes').insert(STARTER_WASHES.map((w, i) => ({
        site_id: site.id, name: w.name, relay_number: 1, duration_seconds: w.minutes * 60,
        price: w.price, price_suv: w.price, price_quantum: w.price, sort_order: i, active: true,
      })));
      toast.success('HP washer bay added – set the washes and switches next');
      setName(''); setAddress('');
      navigate(`/hp-washer?site=${site.id}`);
    } catch (e: any) {
      toast.error(e.message || 'Could not add the washer bay');
    } finally { setSaving(false); }
  };

  return (
    <div className="min-h-screen bg-background font-sans">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center gap-3">
          <button onClick={() => navigate('/')} aria-label="Back" className="p-2 rounded-xl hover:bg-secondary text-muted-foreground"><ArrowLeft className="w-5 h-5" /></button>
          <span className="icon-tile tile-cyan"><Droplets /></span>
          <div>
            <h1 className="text-lg font-black uppercase tracking-tight">HP Washers</h1>
            <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest">High-pressure washer bays</p>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-6 space-y-6">
        {isAdmin && (
          <section className="premium-card p-5 space-y-3">
            <h2 className="section-label">Add a washer bay</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="Name, e.g. Engen Rembrandt HP 1" />
              <Input value={address} onChange={e => setAddress(e.target.value)} placeholder="Address (optional)" />
            </div>
            <Button onClick={add} disabled={saving} className="gap-2">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Add washer bay
            </Button>
            <p className="text-xs text-muted-foreground">Starts with 4 washes (3, 5, 8 and 12 minutes). Change names, times and prices on the setup page.</p>
          </section>
        )}

        <section className="space-y-3">
          <h2 className="section-label">Washer bays ({sites.length})</h2>
          {loading ? (
            <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
          ) : sites.length === 0 ? (
            <p className="premium-card p-6 text-sm text-muted-foreground text-center">No HP washer bays yet.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {sites.map(s => (
                <div key={s.id} className={`premium-card p-4 space-y-3 ${s.active ? '' : 'opacity-60'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-lg truncate">{s.name}</p>
                      <p className="text-xs text-muted-foreground">Bay {s.bay_id}{s.address ? ` · ${s.address}` : ''}</p>
                    </div>
                    {s.bay_id && <MachineStatusBadge state={hpState(machineState(bayRows[s.bay_id], true, true))} />}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" className="gap-1" onClick={() => navigate(`/hp-washer?site=${s.id}`)}><Settings2 className="w-3 h-3" /> Washes &amp; switches</Button>
                    {isAdmin && <Button size="sm" variant="outline" className="gap-1" onClick={() => navigate(`/device-setup?site=${s.id}&device=hpwasher`)}><Zap className="w-3 h-3" /> Device setup</Button>}
                    <Button size="sm" variant="outline" className="gap-1" onClick={() => navigate(`/wiring?site=${s.id}`)}><Cable className="w-3 h-3" /> Wiring</Button>
                    <Button size="sm" className="gap-1" onClick={() => navigate(`/install?site_id=${s.bay_id}`)}><QrCode className="w-3 h-3" /> Deploy</Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
};

export default HpWashers;
