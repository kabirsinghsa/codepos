import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Cable, Loader2, Printer, AlertTriangle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import BoardDrawing from '@/components/BoardDrawing';
import { SINGLE_MAX_RELAYS, hpConfig, hpWasherPlan, optoPullups, pinName, relayBoard, relayBoxPlan, resistorCount, scannerBoxPlan, singleBoxPlan } from '@/lib/wiring';

interface SiteRow {
  id: string; name: string; bay_id: number | null; relay_count: number; package_relay: number;
  busy_input_enabled: boolean; ready_input_enabled: boolean;
  site_type?: string; hp_config?: unknown;
}
interface Named { name: string; relay_number: number; active: boolean }
type Layout = 'single' | 'two';
type InputMode = 'qr' | 'keypad' | 'both';

const db = supabase as any;
const Wiring = () => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const siteId = params.get('site') || '';
  const layout: Layout = params.get('box') === 'two' ? 'two' : 'single';
  const [site, setSite] = useState<SiteRow | null>(null);
  const [washes, setWashes] = useState<Named[]>([]);
  const [options, setOptions] = useState<Named[]>([]);
  const [loading, setLoading] = useState(true);
  const [inputMode] = useState<InputMode>(() => {
    try { return (localStorage.getItem('ges_input_' + siteId) as InputMode) || 'keypad'; } catch { return 'keypad'; }
  });

  useEffect(() => {
    if (!siteId) { setLoading(false); return; }
    Promise.all([
      db.from('sites').select('id, name, bay_id, relay_count, package_relay, busy_input_enabled, ready_input_enabled, site_type, hp_config').eq('id', siteId).maybeSingle(),
      db.from('site_washes').select('name, relay_number, active').eq('site_id', siteId).order('sort_order'),
      db.from('site_vehicle_options').select('name, relay_number, active').eq('site_id', siteId).order('sort_order'),
    ]).then(([s, w, o]: any[]) => {
      setSite(s.data || null); setWashes(w.data || []); setOptions(o.data || []); setLoading(false);
    });
  }, [siteId]);

  const plans = useMemo(() => {
    if (!site) return [];
    if (site.site_type === 'hp_washer') return [hpWasherPlan(inputMode !== 'qr', inputMode !== 'keypad', hpConfig(site.hp_config).safety_enabled)];
    const busy = !!site.busy_input_enabled, ready = !!site.ready_input_enabled;
    if (layout === 'single') return [singleBoxPlan(site.relay_count, busy, ready)];
    return [scannerBoxPlan(inputMode !== 'qr', inputMode !== 'keypad'), relayBoxPlan(site.relay_count, busy, ready)];
  }, [site, layout, inputMode]);

  const isHp = site?.site_type === 'hp_washer';
  const relayJobs = (n: number) => {
    if (isHp) return 'Pump contactor coil (through the safety chain below)';
    const jobs = [
      ...washes.filter(w => w.active && w.relay_number === n).map(w => w.name),
      ...options.filter(o => o.active && o.relay_number === n).map(o => `${o.name} (vehicle option)`),
    ];
    if (site && site.package_relay === n) jobs.push('Package / plate washes');
    return jobs.length ? jobs.join(', ') : 'not used by any wash yet';
  };

  const relayPlan = plans.find(p => p.relays.length);
  const totalRelays = relayPlan?.relays.length || 0;
  const resistors = plans.reduce((s, p) => s + resistorCount(p), 0);
  const optoPull = plans.reduce((s, p) => s + optoPullups(p), 0);
  const signals = site ? Number(!!site.busy_input_enabled) + Number(!!site.ready_input_enabled) : 0;
  const tooMany = layout === 'single' && !!site && site.relay_count > SINGLE_MAX_RELAYS;

  const th = 'text-left text-[11px] uppercase tracking-wide text-muted-foreground font-bold py-1.5 pr-3 print:text-black';
  const td = 'py-1.5 pr-3 align-top';

  return (
    <div className="min-h-screen bg-background font-sans print:bg-white print:text-black">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-10 print:static print:border-black">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center gap-3">
          <button onClick={() => navigate(-1)} aria-label="Back" className="p-2 rounded-xl hover:bg-secondary text-muted-foreground print:hidden">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="p-2 rounded-xl bg-primary/10 text-primary print:hidden"><Cable className="w-6 h-6" /></div>
          <div className="flex-1">
            <h1 className="text-lg font-black uppercase tracking-tight">{site?.name || 'Wiring'}</h1>
            <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest print:text-black">
              Wiring{site?.bay_id ? ` · Bay ${site.bay_id}` : ''} · {layout === 'single' ? 'single box' : 'two boxes'}
            </p>
          </div>
          <Button size="sm" className="gap-1 print:hidden" onClick={() => window.print()}><Printer className="w-4 h-4" /> Print / PDF</Button>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-6 space-y-6">
        {loading ? (
          <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
        ) : !site ? (
          <p className="text-sm text-muted-foreground">Site not found. Open this page from Sites → Washes &amp; relays.</p>
        ) : (
          <>
            {!isHp && <section className="premium-card p-5 space-y-3 print:hidden">
              <div className="grid grid-cols-2 gap-2">
                {([['single', 'Single box (one ESP32)'], ['two', 'Two boxes (scanner + relay)']] as [Layout, string][]).map(([k, label]) => (
                  <button key={k} type="button" onClick={() => setParams({ site: siteId, box: k })}
                    className={`p-3 rounded-xl border-2 text-xs font-bold ${layout === k ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary'}`}>
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Made from this site's saved settings: <b>{site.relay_count} relay{site.relay_count > 1 ? 's' : ''}</b>,
                READY {site.ready_input_enabled ? 'on' : 'off'}, BUSY {site.busy_input_enabled ? 'on' : 'off'}.
                Change them on Washes &amp; relays (and save), then open this page again
                and press <b>Send settings</b> in Device setup.
              </p>
            </section>}

            {isHp && (
              <section className="premium-card p-5 space-y-2 text-sm print:border print:border-black">
                <h2 className="section-label">HP washer: how it is wired</h2>
                <p>
                  <b>Contactor coil circuit (in series):</b> supply → E-stop (NC) → motor overload (NC) → tank float (closed = water) →
                  safety pressure switch (NC) → ESP32 relay COM/NO → contactor coil → return.
                  The float and safety switch stop the pump on their own, even if the ESP32 fails.
                </p>
                <p>
                  <b>Signals to the ESP32</b> (each switch closes to GND; use a spare contact or the PC817 opto board if the switch
                  is in a 230 V / 24 V circuit): gun pressure switch → GPIO 18, float → GPIO 5{hpConfig(site.hp_config).safety_enabled ? ', safety switch → GPIO 19' : ''}.
                  No resistors needed.
                </p>
                <p className="text-xs text-muted-foreground print:text-black">Switch types (open/closed) are set on HP Washers → Washes &amp; switches.</p>
              </section>
            )}

            {tooMany && (
              <div className="p-4 rounded-xl border-2 border-destructive/40 bg-destructive/10 text-sm flex gap-2">
                <AlertTriangle className="w-5 h-5 shrink-0 text-destructive" />
                This site uses {site.relay_count} relays. A single ESP32-DEV box has up to 8 – only relays 1–8 are shown.
                Use two boxes or the all-in-one ESP32-S3 for more.
              </div>
            )}

            <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                ['Relays', String(totalRelays)],
                ['Relay boards', isHp ? '1 × 1-ch' : totalRelays <= 2 ? '1 × 2-ch' : totalRelays <= 4 ? '1 × 4-ch' : '2 × 4-ch'],
                ['10k resistors', String(resistors)],
                ['Opto channels', isHp ? (hpConfig(site.hp_config).safety_enabled ? 'up to 3' : 'up to 2') : signals ? String(signals) : 'none'],
              ].map(([k, v]) => (
                <div key={k} className="premium-card p-3 print:border print:border-black">
                  <span className="block text-[11px] text-muted-foreground uppercase font-bold print:text-black">{k}</span>
                  <b className="text-lg">{v}</b>
                </div>
              ))}
            </section>

            {plans.map(plan => (
              <section key={plan.title} className="premium-card p-5 space-y-4 break-inside-avoid print:border print:border-black">
                <h2 className="section-label">{plan.title}{isHp ? '' : plan.lcd ? ' (at the pay point / driver)' : ' (at the machine)'}</h2>
                <div className="rounded-xl bg-white p-2"><BoardDrawing plan={plan} /></div>

                {plan.lcd && (
                  <div>
                    <p className="text-sm font-bold mb-1">LCD 20x4 (I2C)</p>
                    <p className="text-sm">GND → GND, VCC → 5 V, SDA → GPIO 21, SCL → GPIO 22. Keep the LCD cable under about 1–2 m.</p>
                  </div>
                )}

                {plan.scanner && (
                  <div>
                    <p className="text-sm font-bold mb-1">QR scanner (TTL)</p>
                    <p className="text-sm">Scanner TX → GPIO 16, scanner RX → GPIO 17, VCC → 5 V, GND → GND.</p>
                  </div>
                )}

                {plan.rows.length > 0 && (
                  <div>
                    <p className="text-sm font-bold mb-1">Keypad 4x4 (pins 1–8 left to right, looking at the front)</p>
                    <table className="w-full text-sm">
                      <thead><tr><th className={th}>Keypad pin</th><th className={th}>Goes to</th><th className={th}>Pull-up</th></tr></thead>
                      <tbody>
                        {plan.rows.map((p, i) => <tr key={'r' + p} className="border-t border-border"><td className={td}>{i + 1}  R{i + 1}</td><td className={td}>{pinName(p)}</td><td className={td}>–</td></tr>)}
                        {plan.cols.map((p, i) => (
                          <tr key={'c' + p} className="border-t border-border">
                            <td className={td}>{i + 5}  C{i + 1}</td><td className={td}>{pinName(p)}</td>
                            <td className={td}>{p >= 34 ? <b className="text-pink-600">10k from {pinName(p)} to 3V3</b> : 'built in'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="text-xs text-muted-foreground mt-1 print:text-black"># = OK, * = clear, D = delete. If keys come out wrong, swap the row and column wires.</p>
                  </div>
                )}

                {plan.relays.length > 0 && (
                  <div>
                    <p className="text-sm font-bold mb-1">Relays (active LOW)</p>
                    <table className="w-full text-sm">
                      <thead><tr><th className={th}>Relay</th><th className={th}>GPIO</th><th className={th}>Relay board</th><th className={th}>Switches</th></tr></thead>
                      <tbody>
                        {plan.relays.map((p, i) => (
                          <tr key={p} className="border-t border-border">
                            <td className={td}><b>{i + 1}</b></td><td className={td}>{pinName(p)}</td>
                            <td className={td}>{relayBoard(i + 1, plan.relays.length)}</td><td className={td}>{relayJobs(i + 1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="text-xs text-muted-foreground mt-1 print:text-black">
                      Every relay board: remove the JD-VCC jumper, VCC → 3V3, JD-VCC → 5 V, GND → GND.
                      Relay COM / NO → the matching PLC input.
                    </p>
                  </div>
                )}

                {(plan.busyPin != null || plan.readyPin != null) && (
                  <div>
                    <p className="text-sm font-bold mb-1">Machine signals (PC817 opto board)</p>
                    <table className="w-full text-sm">
                      <thead><tr><th className={th}>Signal</th><th className={th}>Opto OUT goes to</th><th className={th}>Pull-up</th></tr></thead>
                      <tbody>
                        {([['BUSY (washing)', plan.busyPin], ['READY (car in position)', plan.readyPin]] as [string, number | null][])
                          .filter(([, p]) => p != null).map(([name, p]) => (
                            <tr key={name} className="border-t border-border">
                              <td className={td}>{name}</td><td className={td}>{pinName(p!)}</td>
                              <td className={td}>{p! >= 34 ? <b className="text-pink-600">opto board output VCC → 3V3, or a 10k from {pinName(p!)} to 3V3</b> : 'built in'}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                    <p className="text-xs text-muted-foreground mt-1 print:text-black">Opto input side: the machine's BUSY / READY outputs. Opto output GND → GND.</p>
                  </div>
                )}
              </section>
            ))}

            {(resistors > 0 || optoPull > 0) && (
              <section className="premium-card p-5 space-y-1 text-sm print:border print:border-black">
                <h2 className="section-label">Why the pull-ups</h2>
                <p>
                  With {totalRelays} relays, some inputs have to use GPIO 34, 35, 36 or 39. Those pins have no pull-up inside the chip,
                  so without one they "float" and pick up noise (random key presses or a false BUSY / READY).
                  {totalRelays > 6 ? ' Use 6 relays or fewer and the keypad needs no resistors.' : ''}
                  {optoPull > 0 && totalRelays > 4 ? ' Use 4 relays or fewer and nothing needs a pull-up.' : ''}
                </p>
              </section>
            )}

            <section className="premium-card p-5 space-y-1 text-sm print:border print:border-black">
              <h2 className="section-label">Power</h2>
              <p>
                One <b>5 V {totalRelays > 4 ? '2' : '1'} A</b> supply feeds the ESP32 <b>V5</b> pin{layout === 'two' ? 's' : ''}, the LCD and JD-VCC on the relay
                board{totalRelays > 4 ? 's' : ''}. Join all GNDs.
              </p>
            </section>
          </>
        )}
      </main>
    </div>
  );
};

export default Wiring;
