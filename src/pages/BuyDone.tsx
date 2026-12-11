import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, MessageCircle, Play, XCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { format } from 'date-fns';
import CustomerShell from '@/components/CustomerShell';
import { callFunction, saveOrder } from '@/lib/callFunction';

/** Customer page after PayFast: waits for the payment confirmation, then shows the code. */
export default function BuyDone() {
  const [params] = useSearchParams();
  const order = params.get('order') || '';
  const token = params.get('t') || '';
  const [info, setInfo] = useState<any>(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    let alive = true, tries = 0;
    const load = async () => {
      const r = await callFunction('get-wash-order', { order, token });
      if (!alive) return;
      if (r.ok) {
        setInfo(r.data);
        if (r.data.status === 'paid' && r.data.code) {
          saveOrder({ order, token, code: r.data.code, wash: r.data.wash_name, bay: r.data.bay, site: r.data.site_name, at: Date.now() });
          return;
        }
        if (r.data.status === 'cancelled' || r.data.status === 'failed') return;
      } else if (r.status === 404) { setInfo({ status: 'missing' }); return; }
      if (++tries > 60) { setGaveUp(true); return; }   // about 3 minutes
      setTimeout(load, 3000);
    };
    load();
    return () => { alive = false; };
  }, [order, token]);

  const paid = info?.status === 'paid' && info?.code;
  const waText = paid ? encodeURIComponent(`My car wash code for ${info.site_name}: ${info.code}\n${info.wash_name}\nStart from the car: ${window.location.origin}/go/${info.bay}?code=${info.code}`) : '';

  return (
    <CustomerShell title={info?.site_name || 'Your wash'} subtitle={paid ? 'Payment received' : 'Confirming payment'}>
      {!info || info.status === 'pending' ? (
        <div className="premium-card p-8 text-center space-y-3">
          {gaveUp ? <XCircle className="w-12 h-12 mx-auto text-amber-500" /> : <Loader2 className="w-12 h-12 mx-auto animate-spin text-primary" />}
          <p className="text-lg font-bold">{gaveUp ? 'Still waiting for PayFast' : 'Confirming your payment…'}</p>
          <p className="text-sm text-muted-foreground">{gaveUp ? 'This is taking longer than usual. Keep this page open or refresh it in a minute. You will not be charged twice.' : 'This usually takes a few seconds. Please keep this page open.'}</p>
        </div>
      ) : info.status === 'missing' || info.status === 'cancelled' || info.status === 'failed' ? (
        <div className="premium-card p-8 text-center space-y-3">
          <XCircle className="w-12 h-12 mx-auto text-destructive" />
          <p className="text-lg font-bold">{info.status === 'missing' ? 'Order not found' : 'Payment not completed'}</p>
          <p className="text-sm text-muted-foreground">No code was issued.{info.bay ? '' : ''}</p>
          {info.bay && <Link to={`/buy/${info.bay}`} className="inline-flex h-11 px-5 items-center rounded-xl bg-secondary border border-border font-semibold text-sm">Try again</Link>}
        </div>
      ) : (
        <>
          <div className="premium-card p-6 text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500" />
            <p className="section-label">Your wash code</p>
            <div className="inline-block rounded-xl bg-white p-3"><QRCodeSVG value={info.code} size={180} level="M" /></div>
            <p className="font-mono text-5xl font-bold tracking-[0.2em]">{info.code}</p>
            <p className="font-semibold">{info.wash_name}</p>
            <p className="text-sm text-muted-foreground">
              R{Number(info.amount).toFixed(2)}{info.expires_at ? ` · valid until ${format(new Date(info.expires_at), 'd MMM yyyy')}` : ''}{info.used ? ' · used' : ''}
            </p>
          </div>
          {info.phone_start && !info.used && (
            <Link to={`/go/${info.bay}?code=${info.code}`} className="w-full h-16 rounded-2xl gradient-primary text-white text-lg font-bold flex items-center justify-center gap-2">
              <Play className="w-6 h-6" /> Start wash now
            </Link>
          )}
          <a href={`https://wa.me/?text=${waText}`} target="_blank" rel="noreferrer" className="menu-card justify-center">
            <span className="icon-tile tile-green !w-9 !h-9"><MessageCircle /></span>Save it to my WhatsApp
          </a>
          <p className="text-center text-xs text-muted-foreground">Tip: take a screenshot. You can also show the QR code at the scanner.</p>
        </>
      )}
    </CustomerShell>
  );
}
