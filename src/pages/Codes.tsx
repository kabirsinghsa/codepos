import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Search } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { WashCode, WashType, getCodeStatus } from '@/lib/codeGenerator';
import { CodeDisplay } from '@/components/CodeDisplay';
import Footer from '@/components/Footer';

type FilterType = 'all' | 'active' | 'used' | 'expired';

export function rowToCode(row: any): WashCode {
  return {
    id: row.id,
    code: row.code,
    washType: row.wash_type as WashType,
    washName: row.wash_name ?? undefined,
    customerPhone: row.customer_phone,
    price: Number(row.price),
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
    used: row.used,
    usedAt: row.used_at ? new Date(row.used_at) : undefined,
    totalWashes: row.total_washes ?? 1,
    washesUsed: row.washes_used ?? 0,
    vehicleType: row.vehicle_type ?? 'small_medium',
    selectedExtras: row.selected_extras ?? [],
  } as WashCode;
}

/** All codes generated for the current site (newest first, last 100). */
export default function Codes() {
  const navigate = useNavigate();
  const { isAdmin, siteId: profileSiteId } = useAuth();
  const siteId = useMemo(() => {
    if (profileSiteId) return profileSiteId;
    try { return localStorage.getItem('codepos_admin_site'); } catch { return null; }
  }, [profileSiteId]);

  const [codes, setCodes] = useState<WashCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterType>('all');
  const [search, setSearch] = useState('');
  const [siteName, setSiteName] = useState('');
  const [settings, setSettings] = useState({ business_name: '', business_phone: '', receipt_footer: '' });

  useEffect(() => {
    supabase.from('business_settings').select('key, value').then(({ data }) => {
      const s = { business_name: '', business_phone: '', receipt_footer: '' };
      (data || []).forEach((r: any) => { if (r.key in s) (s as any)[r.key] = r.value; });
      setSettings(s);
    });
    if (siteId) {
      (supabase as any).from('sites').select('name').eq('id', siteId).maybeSingle()
        .then(({ data }: any) => setSiteName(data?.name || ''));
    }
  }, [siteId]);

  const fetchCodes = useCallback(async () => {
    let q = supabase.from('wash_codes').select('*').order('created_at', { ascending: false }).limit(100);
    if (siteId) q = q.eq('site_id', siteId);
    const { data, error } = await q;
    if (error) toast.error('Failed to load codes');
    else setCodes((data || []).map(rowToCode));
    setLoading(false);
  }, [siteId]);

  useEffect(() => { fetchCodes(); }, [fetchCodes]);

  const handleMarkUsed = useCallback(async (id: string) => {
    const code = codes.find(c => c.id === id);
    if (!code) return;
    const newWashesUsed = code.washesUsed + 1;
    const isFullyUsed = code.totalWashes <= 1 || newWashesUsed >= code.totalWashes;
    const { error } = await supabase.from('wash_codes').update({
      washes_used: newWashesUsed, used: isFullyUsed, used_at: isFullyUsed ? new Date().toISOString() : null,
    } as any).eq('id', id);
    if (error) { toast.error('Update failed'); return; }
    fetchCodes();
    toast.info('Status updated');
  }, [codes, fetchCodes]);

  const term = search.trim().toLowerCase();
  const shown = codes.filter(c =>
    (filter === 'all' || getCodeStatus(c) === filter) &&
    (!term || c.code.includes(term) || (c.customerPhone || '').toLowerCase().includes(term) || (c.washName || '').toLowerCase().includes(term)),
  );

  return (
    <div className="page-container">
      <header className="page-header">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 flex items-center gap-2.5 h-14">
          <button onClick={() => navigate('/')} aria-label="Back to dashboard" className="p-2 rounded-lg bg-secondary border border-border hover:bg-accent transition-colors">
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-semibold leading-tight">Generated codes</h1>
            <p className="text-[11px] text-muted-foreground truncate">{siteName || 'All sites'} · last 100</p>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px] sm:max-w-sm">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search code, phone or wash…"
              className="w-full h-10 rounded-lg bg-card border border-border pl-9 pr-3 text-sm outline-none focus:border-primary" />
          </div>
          <div className="flex gap-1">
            {(['all', 'active', 'used', 'expired'] as FilterType[]).map(f => (
              <button key={f} onClick={() => setFilter(f)}
                className={`px-3 h-10 rounded-lg text-xs font-semibold capitalize border transition-colors ${filter === f ? 'gradient-primary text-white border-transparent' : 'bg-secondary border-border text-muted-foreground hover:text-foreground'}`}>
                {f}
              </button>
            ))}
          </div>
          <span className="ml-auto text-sm text-muted-foreground">{shown.length} code{shown.length === 1 ? '' : 's'}</span>
        </div>

        {loading ? (
          <p className="py-16 text-center text-sm text-muted-foreground">Loading codes…</p>
        ) : shown.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">No codes match.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {shown.map(code => (
              <CodeDisplay key={code.id} code={code} onMarkUsed={handleMarkUsed} isAdmin={isAdmin}
                businessPhone={settings.business_phone} businessName={settings.business_name}
                receiptFooter={settings.receipt_footer} siteName={siteName} />
            ))}
          </div>
        )}
      </main>
      <Footer />
    </div>
  );
}
