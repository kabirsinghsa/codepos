import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Cpu, Loader2, PlugZap, Send, Info, Zap, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ESPLoader, Transport } from 'esptool-js';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { singleBoxPlan, singleBoxPinString, hpConfig } from '@/lib/wiring';
import Footer from '@/components/Footer';

const ESPRESSIF_VID = 0x303a;   // ESP32-S3's own (native) USB port

/** The boxes the app can flash. Firmware lives in /public/firmware/<folder>. */
type DeviceType = 'aio' | 'kiosk' | 'relay32' | 'relayw' | 'single' | 'hpwasher';
interface DeviceDef {
  label: string; short: string; folder: string; source: string; chip: RegExp; chipName: string;
  pong: string; nativeUsb: boolean; maxRelays: number; relays: boolean; scanner: boolean; reports: boolean;
  usbHelp: string; description: string;
}
const DEVICES: Record<DeviceType, DeviceDef> = {
  kiosk: {
    label: 'Scanner box (ESP32)', short: 'Scanner box', folder: 'ges-kiosk-esp32', source: 'ges_kiosk.ino',
    chip: /^ESP32(?!-(S2|S3|C2|C3|C5|C6|H2|P4))/i, chipName: 'ESP32 (ESP32-DEV)', pong: 'PONG GES-KIOSK', nativeUsb: false, maxRelays: 0,
    relays: false, scanner: true, reports: false,
    usbHelp: 'Plug a USB data cable into the ESP32-DEV micro-USB / USB-C port.',
    description: 'Two-box setup, box at the pay point: QR scanner + 20x4 LCD. Shows WASHING / MACHINE NOT READY from the relay box and only accepts codes when the machine is ready.',
  },
  relay32: {
    label: 'Relay box (ESP32 + relay board)', short: 'Relay box', folder: 'ges-relay-esp32', source: 'ges_relay.ino',
    chip: /^ESP32(?!-(S2|S3|C2|C3|C5|C6|H2|P4))/i, chipName: 'ESP32 (ESP32-DEV)', pong: 'PONG GES-RELAY', nativeUsb: false, maxRelays: 8,
    relays: true, scanner: false, reports: true,
    usbHelp: 'Plug a USB data cable into the ESP32-DEV micro-USB / USB-C port.',
    description: 'Two-box setup, box at the machine: up to 8 relays to the PLC inputs (GPIO 26, 27, 32, 33, 25, 14, 13, 23). Reads READY on GPIO 18 and BUSY on GPIO 4.',
  },
  single: {
    label: 'Single box (ESP32: keypad + LCD + 8 relays)', short: 'Single box', folder: 'ges-single-esp32', source: 'ges_single.ino',
    chip: /^ESP32(?!-(S2|S3|C2|C3|C5|C6|H2|P4))/i, chipName: 'ESP32 (ESP32-DEV)', pong: 'PONG GES-SINGLE', nativeUsb: false, maxRelays: 8,
    relays: true, scanner: true, reports: true,
    usbHelp: 'Plug a USB data cable into the ESP32-DEV micro-USB / USB-C port.',
    description: 'One ESP32-DEV does everything: 20x4 LCD + 4x4 keypad + up to 8 relays + READY/BUSY. No QR scanner. The pins depend on how many relays the site uses: open Wiring for this site\'s diagram.',
  },
  hpwasher: {
    label: 'HP washer box (ESP32)', short: 'HP washer', folder: 'ges-hpwasher-esp32', source: 'ges_hpwasher.ino',
    chip: /^ESP32(?!-(S2|S3|C2|C3|C5|C6|H2|P4))/i, chipName: 'ESP32 (ESP32-DEV)', pong: 'PONG GES-HPWASHER', nativeUsb: false, maxRelays: 1,
    relays: false, scanner: true, reports: true,
    usbHelp: 'Plug a USB data cable into the ESP32-DEV micro-USB / USB-C port.',
    description: 'High-pressure washer bay: LCD + keypad and/or QR scanner, pump contactor relay, gun pressure switch, tank float and safety switch. The wash time counts down from when the code is used.',
  },
  relayw: {
    label: 'Relay box (Waveshare W26756)', short: 'Relay box W26756', folder: 'ges-relay-w26756', source: 'ges_relay.ino',
    chip: /ESP32-S3/i, chipName: 'ESP32-S3 (W26756)', pong: 'PONG GES-RELAY', nativeUsb: true, maxRelays: 6,
    relays: true, scanner: false, reports: true,
    usbHelp: 'Plug a USB-C data cable into the W26756. It shows up as "USB JTAG/serial debug unit" (or similar).',
    description: 'Two-box setup, box at the machine: the 6 built-in relays to the PLC inputs. Reads READY on GPIO 5 and BUSY on GPIO 4 (pins can be changed below).',
  },
  aio: {
    label: 'All-in-one box (ESP32-S3, 16 relays)', short: 'All-in-one', folder: 'ges-aio-esp32s3', source: 'ges_aio.ino',
    chip: /ESP32-S3/i, chipName: 'ESP32-S3', pong: 'PONG GES-AIO', nativeUsb: false, maxRelays: 16,
    relays: true, scanner: true, reports: true,
    usbHelp: 'Use a USB data cable into the ESP32-S3 USB-C port marked UART (or COM).',
    description: 'One box: QR scanner + 20x4 LCD + up to 16 relays + READY/BUSY inputs.',
  },
};

interface SiteRow {
  id: string; name: string; bay_id: number | null; relay_count: number;
  pulse_ms: number; busy_input_enabled: boolean; ready_input_enabled: boolean;
  site_type?: string; hp_config?: unknown;
}
interface Manifest { version: string; chip: string; files: { file: string; address: number; size: number; sha256: string }[] }

const db = supabase as any;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const lcdTitle = (name: string) => name.toUpperCase().replace(/[^A-Z0-9 &'.-]/g, '').slice(0, 20);
const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');

/** Simple line-based console over Web Serial (115200 baud) to talk to the firmware. */
async function openConsole(port: any, onLine: (l: string) => void, reset = false) {
  await port.open({ baudRate: 115200 });
  // ESP32-DEV boards wire DTR/RTS to BOOT/EN. Release both so the chip runs normally
  // (some USB drivers hold RTS on after opening, which keeps the ESP32 in reset).
  try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not supported */ }
  if (reset) {
    // short pulse on EN = clean restart into the GES firmware
    try {
      await port.setSignals({ requestToSend: true });
      await sleep(120);
      await port.setSignals({ requestToSend: false });
      await sleep(1500);
    } catch { /* not supported */ }
  }
  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const lines: string[] = [];
  let buf = '';
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const l = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          lines.push(l);
          onLine(l);
        }
      }
    } catch { /* port closed */ }
  })();
  let seen = 0;
  return {
    send: (s: string) => writer.write(enc.encode(s + '\n')),
    /** Wait for a line matching pred (only lines received after the last wait). */
    waitFor: async (pred: (l: string) => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        while (seen < lines.length) { const l = lines[seen++]; if (pred(l)) return l; }
        await sleep(50);
      }
      return null;
    },
    close: async () => {
      try { await reader.cancel(); } catch { /* ignore */ }
      await pump;
      try { reader.releaseLock(); } catch { /* ignore */ }
      try { writer.releaseLock(); } catch { /* ignore */ }
      try { await port.close(); } catch { /* ignore */ }
    },
  };
}

const DeviceSetup = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const siteId = params.get('site') || '';
  const supported = typeof navigator !== 'undefined' && 'serial' in navigator;

  const [site, setSite] = useState<SiteRow | null>(null);
  const [deviceKey, setDeviceKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [ssid, setSsid] = useState('');
  const [pass, setPass] = useState('');
  const [poll, setPoll] = useState(3);
  const [title, setTitle] = useState('');
  const [port, setPort] = useState<any>(null);
  const [type, setType] = useState<DeviceType>(() => (params.get('device') as DeviceType) in DEVICES ? params.get('device') as DeviceType : 'kiosk');
  const [busyPin, setBusyPin] = useState('');
  const [readyPin, setReadyPin] = useState('');
  type InputMode = 'qr' | 'keypad' | 'both';
  const [inputMode, setInputModeState] = useState<InputMode>(() => {
    try { return (localStorage.getItem('ges_input_' + (params.get('site') || '')) as InputMode) || 'qr'; } catch { return 'qr'; }
  });
  const setInputMode = (m: InputMode) => {
    setInputModeState(m);
    try { localStorage.setItem('ges_input_' + (params.get('site') || ''), m); } catch { /* ignore */ }
  };
  const dev = DEVICES[type];
  const FIRMWARE_BASE = `/firmware/${dev.folder}`;
  const [busy, setBusy] = useState(false);
  const [eraseFirst, setEraseFirst] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const logRef = useRef<HTMLDivElement>(null);

  const addLog = (l: string) => setLog(prev => [...prev.slice(-300), l]);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [log]);

  useEffect(() => {
    if (!siteId) { setLoading(false); return; }
    Promise.all([
      db.from('sites').select('id, name, bay_id, relay_count, pulse_ms, busy_input_enabled, ready_input_enabled, site_type, hp_config').eq('id', siteId).maybeSingle(),
      db.from('site_devices').select('device_key').eq('site_id', siteId).maybeSingle(),
    ]).then(([s, d]: any[]) => {
      setSite(s.data || null);
      if (s.data) setTitle(lcdTitle(s.data.name));
      if (s.data?.site_type === 'hp_washer') setType('hpwasher');
      else if (s.data) setType(t => (t === 'hpwasher' ? 'kiosk' : t));
      setDeviceKey(d.data?.device_key || '');
      setLoading(false);
    });
  }, [siteId]);

  const settingsJson = () => {
    const cfg: Record<string, unknown> = {
      ssid: ssid.trim(), pass, bay: site?.bay_id, poll: poll * 1000,
      busy: !!site?.busy_input_enabled, ready: !!site?.ready_input_enabled,
    };
    if (dev.scanner) cfg.title = lcdTitle(title || site?.name || '');
    if (type === 'kiosk' || type === 'hpwasher') cfg.input = inputMode;
    if (type === 'hpwasher') Object.assign(cfg, hpConfig(site?.hp_config));
    if (dev.relays) {
      cfg.relays = Math.min(dev.maxRelays, Math.max(1, site?.relay_count || 4));
      cfg.pulse = site?.pulse_ms || 1000;
    }
    if (dev.reports) cfg.key = deviceKey;
    if (type === 'single' && site) cfg.pins = singleBoxPinString(singleBoxPlan(site.relay_count, !!site.busy_input_enabled, !!site.ready_input_enabled));
    if (type !== 'aio' && type !== 'single' && type !== 'hpwasher' && dev.reports) {
      if (busyPin.trim()) cfg.busy_pin = Number(busyPin);
      if (readyPin.trim()) cfg.ready_pin = Number(readyPin);
    }
    return JSON.stringify(cfg);
  };

  /** The W26756 re-appears on USB after a reset; find it again among the ports this page may use. */
  const findPortAgain = async (old: any) => {
    const want = old?.getInfo?.() || {};
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const ports: any[] = await (navigator as any).serial.getPorts();
      const p = ports.find(x => x === old) || ports.find(x => {
        const inf = x.getInfo?.() || {};
        return inf.usbVendorId === want.usbVendorId && inf.usbProductId === want.usbProductId;
      });
      if (p) return p;
    }
    return old;
  };

  const checkReady = () => {
    if (!site?.bay_id) { toast.error('This site has no bay number'); return false; }
    if (!ssid.trim()) { toast.error('Enter the WiFi name'); return false; }
    if (dev.reports && (site.busy_input_enabled || site.ready_input_enabled) && !deviceKey) { toast.error('Device key missing. Only admins can set up devices.'); return false; }
    if (!port) { toast.error('Connect the ESP32 first'); return false; }
    if (dev.relays && site.relay_count > dev.maxRelays) toast.warning(`This site uses ${site.relay_count} relays but the ${dev.short} has ${dev.maxRelays}. Only relays 1-${dev.maxRelays} will work.`);
    const info = port.getInfo?.() || {};
    if (!dev.nativeUsb && info.usbVendorId === ESPRESSIF_VID) {
      toast.error('Wrong USB port. Plug the cable into the ESP32-S3 port marked UART / COM, then connect again.');
      return false;
    }
    return true;
  };

  const connect = async () => {
    try {
      const p = await (navigator as any).serial.requestPort();
      setPort(p);
      const info = p.getInfo?.() || {};
      addLog(`Connected: USB ${info.usbVendorId?.toString(16) || '?'}:${info.usbProductId?.toString(16) || '?'}`);
      if (info.usbVendorId === ESPRESSIF_VID && !dev.nativeUsb) addLog('Warning: this is the ESP32-S3 USB port. Use the port marked UART / COM.');
    } catch {
      addLog('No port selected');
    }
  };

  /** Send the site settings to an ESP32 running the GES firmware. */
  const sendSettings = async (afterFlash: boolean, usePort: any = port) => {
    addLog('Opening serial console...');
    const con = await openConsole(usePort, l => addLog('ESP32: ' + l), !dev.nativeUsb);
    try {
      if (afterFlash && dev.nativeUsb) await sleep(1500);
      let pong: string | null = null;
      for (let i = 0; i < 20 && !pong; i++) {
        await con.send('PING');
        pong = await con.waitFor(l => l.startsWith('PONG GES-'), 700);
      }
      if (!pong) throw new Error('The ESP32 did not answer. Press the EN (or RST) button on the ESP32, wait 3 seconds, then press Send settings only. If it still fails, press Flash firmware again.');
      if (!pong.startsWith(dev.pong)) throw new Error(`This device has different firmware (${pong.replace('PONG ', '')}). Choose the right device type or press Flash firmware.`);
      addLog('Sending settings...');
      await con.send('CFG ' + settingsJson());
      const res = await con.waitFor(l => l.startsWith('CFG '), 5000);
      if (res !== 'CFG OK') throw new Error(res ? res.replace('CFG ', '') : 'No reply to settings');
      addLog('Settings saved. ESP32 restarting...');
      if (dev.nativeUsb) {
        // native USB drops off while it restarts - reconnect before reading the info
        await con.close();
        const again = await findPortAgain(usePort);
        setPort(again);
        const con2 = await openConsole(again, l => addLog('ESP32: ' + l));
        try {
          for (let i = 0; i < 10; i++) { await con2.send('INFO'); if (await con2.waitFor(l => l.startsWith('INFO '), 800)) break; }
        } finally { await con2.close(); }
        toast.success(`${dev.short} set up: it will join WiFi and connect to bay ${site?.bay_id}`);
        return;
      }
      const ready = await con.waitFor(l => l.includes('READY'), 8000);
      if (ready) {
        await sleep(300);
        await con.send('INFO');
        await con.waitFor(l => l.startsWith('INFO '), 3000);
      }
      toast.success(dev.scanner ? 'Device set up: it will join WiFi and show the site name on the LCD' : `${dev.short} set up: it will join WiFi and connect to bay ${site?.bay_id}`);
    } finally {
      await con.close();
    }
  };

  const flash = async () => {
    if (!checkReady()) return;
    setBusy(true); setProgress(0);
    let transport: any = null;
    try {
      addLog('Downloading firmware...');
      const manifest: Manifest = await (await fetch(`${FIRMWARE_BASE}/manifest.json`, { cache: 'no-store' })).json();
      const fileArray: { data: Uint8Array; address: number }[] = [];
      for (const f of manifest.files) {
        const buf = await (await fetch(`${FIRMWARE_BASE}/${f.file}`, { cache: 'no-store' })).arrayBuffer();
        const hash = toHex(await crypto.subtle.digest('SHA-256', buf));
        if (hash !== f.sha256) throw new Error(`Firmware file ${f.file} is damaged. Reload the page and try again.`);
        fileArray.push({ data: new Uint8Array(buf), address: f.address });
      }
      addLog(`Firmware ${manifest.version} ready (${fileArray.reduce((n, f) => n + f.data.length, 0)} bytes)`);

      transport = new Transport(port, false);
      const loader = new ESPLoader({
        transport, baudrate: 460800, romBaudrate: 115200,
        terminal: { clean: () => {}, writeLine: (d: string) => addLog(d), write: (d: string) => addLog(d) },
      });
      addLog('Connecting to the chip (hold BOOT if it does not connect)...');
      const chip = await loader.main();
      addLog('Chip: ' + chip);
      if (!dev.chip.test(chip)) throw new Error(`This is a ${chip}. The ${dev.short} firmware needs an ${dev.chipName}. Choose the right device type.`);
      if (eraseFirst) {
        addLog('Erasing the whole ESP32 first (old sketch and saved settings). This takes 10-30 seconds...');
        setProgress(2);
        await loader.eraseFlash();
        addLog('Erase done.');
      }
      await loader.writeFlash({
        fileArray, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
        reportProgress: (i: number, written: number, total: number) => {
          const done = fileArray.slice(0, i).reduce((n, f) => n + f.data.length, 0) + (written / total) * fileArray[i].data.length;
          setProgress(Math.round((done / fileArray.reduce((n, f) => n + f.data.length, 0)) * 100));
        },
      });
      addLog('Flashing done. Restarting the ESP32...');
      await loader.after('hard_reset');
      await transport.disconnect();
      transport = null;
      setProgress(100);
      if (dev.nativeUsb) {
        addLog('Waiting for the board to come back on USB...');
        await sleep(2500);
        const again = await findPortAgain(port);
        setPort(again);
        await sendSettings(true, again);
      } else {
        await sendSettings(true);
      }
    } catch (e: any) {
      addLog('ERROR: ' + (e?.message || String(e)));
      toast.error(e?.message || 'Flashing failed');
    } finally {
      if (transport) { try { await transport.disconnect(); } catch { /* ignore */ } }
      setBusy(false);
    }
  };

  /** Wipe the whole ESP32: old sketch, WiFi and settings. Nothing is written afterwards. */
  const eraseOnly = async () => {
    if (!port) { toast.error('Connect the ESP32 first'); return; }
    if (!window.confirm('Erase everything on this ESP32? The firmware and its settings will be wiped. You will need to press Flash afterwards.')) return;
    setBusy(true); setProgress(null);
    let transport: any = null;
    try {
      transport = new Transport(port, false);
      const loader = new ESPLoader({
        transport, baudrate: 460800, romBaudrate: 115200,
        terminal: { clean: () => {}, writeLine: (d: string) => addLog(d), write: (d: string) => addLog(d) },
      });
      addLog('Connecting to the chip (hold BOOT if it does not connect)...');
      addLog('Chip: ' + await loader.main());
      addLog('Erasing the whole ESP32. This takes 10-30 seconds...');
      await loader.eraseFlash();
      await loader.after('hard_reset');
      addLog('Erase done. The ESP32 is now empty - press Flash firmware + settings.');
      toast.success('ESP32 erased');
    } catch (e: any) {
      addLog('ERROR: ' + (e?.message || String(e)));
      toast.error(e?.message || 'Erase failed');
    } finally {
      if (transport) { try { await transport.disconnect(); } catch { /* ignore */ } }
      setBusy(false);
    }
  };

  const settingsOnly = async () => {
    if (!checkReady()) return;
    setBusy(true);
    try { await sendSettings(false); }
    catch (e: any) { addLog('ERROR: ' + (e?.message || String(e))); toast.error(e?.message || 'Failed'); }
    finally { setBusy(false); }
  };

  const readInfo = async () => {
    if (!port) { toast.error('Connect the ESP32 first'); return; }
    setBusy(true);
    try {
      const con = await openConsole(port, l => addLog('ESP32: ' + l));
      try {
        await con.send('INFO');
        const r = await con.waitFor(l => l.startsWith('INFO ') || l.startsWith('PONG'), 3000);
        if (!r) addLog('No answer. Is the GES firmware on this ESP32?');
      } finally { await con.close(); }
    } catch (e: any) { addLog('ERROR: ' + (e?.message || String(e))); }
    finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen bg-background font-sans">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center gap-3">
          <button onClick={() => navigate('/sites')} aria-label="Back" className="p-2 rounded-xl hover:bg-secondary text-muted-foreground">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="p-2 rounded-xl bg-primary/10 text-primary"><Cpu className="w-6 h-6" /></div>
          <div>
            <h1 className="text-lg font-black uppercase tracking-tight">{site?.name || 'Device setup'}</h1>
            <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-widest">
              Flash ESP32{site?.bay_id ? ` · Bay ${site.bay_id}` : ''}
            </p>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        {!supported && (
          <div className="p-4 rounded-xl border-2 border-destructive/40 bg-destructive/10 text-sm">
            Flashing needs <b>Chrome or Edge on a laptop or PC</b> (this browser can't talk to USB devices).
            Open this page there, plug in the ESP32 and try again.
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
        ) : !site ? (
          <p className="text-sm text-muted-foreground">Site not found. Open this page from Sites → Device setup.</p>
        ) : (
          <>
            <section className="premium-card p-5 space-y-2">
              <h2 className="section-label">Which box are you flashing?</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                {(Object.keys(DEVICES) as DeviceType[]).filter(k => (site?.site_type === 'hp_washer') === (k === 'hpwasher')).map(k => (
                  <button key={k} type="button" disabled={busy} onClick={() => { setType(k); setPort(null); setProgress(null); }}
                    className={`p-3 rounded-xl border-2 text-left text-xs font-bold ${type === k ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary'}`}>
                    {DEVICES[k].label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{dev.description}</p>
              {(type === 'single' || type === 'kiosk' || type === 'relay32' || type === 'hpwasher') && (
                <Button variant="outline" size="sm" onClick={() => navigate(`/wiring?site=${site.id}&box=${type === 'single' ? 'single' : 'two'}`)}>
                  Wiring for this site
                </Button>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-sm">
                <div><span className="block text-xs text-muted-foreground">Bay</span><b>{site.bay_id ?? '-'}</b></div>
                <div><span className="block text-xs text-muted-foreground">Relays</span><b>{dev.relays ? Math.min(site.relay_count, dev.maxRelays) : 'none'}</b></div>
                <div><span className="block text-xs text-muted-foreground">Pulse</span><b>{dev.relays ? `${(site.pulse_ms / 1000).toFixed(1)} s` : '-'}</b></div>
                <div><span className="block text-xs text-muted-foreground">Ready signal</span><b>{site.ready_input_enabled ? 'On' : 'Off'}</b></div>
                <div><span className="block text-xs text-muted-foreground">Busy signal</span><b>{site.busy_input_enabled ? 'On' : 'Off'}</b></div>
              </div>
              <p className="text-xs text-muted-foreground">
                Two-box setup: flash the <b>Scanner box</b> and one <b>Relay box</b> with the same site. One-box setup: flash only the <b>Single box</b>. Change relays, washes and the
                ready/busy signals on Sites → Washes &amp; relays first, then press <b>Send settings</b> again on every box.
              </p>
            </section>

            <section className="premium-card p-5 space-y-3">
              <h2 className="section-label">1. Site WiFi</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input placeholder="WiFi name (SSID)" value={ssid} onChange={e => setSsid(e.target.value)} />
                <Input placeholder="WiFi password" type="password" value={pass} onChange={e => setPass(e.target.value)} />
                {dev.scanner && <Input placeholder="LCD title" value={title} maxLength={20} onChange={e => setTitle(e.target.value)} />}
                <select value={poll} onChange={e => setPoll(Number(e.target.value))} aria-label="Check interval"
                  className="h-10 rounded-md bg-secondary border border-border px-3 text-sm">
                  <option value={1}>Check every 1 s (most data)</option>
                  <option value={3}>Check every 3 s (recommended)</option>
                  <option value={5}>Check every 5 s (least data)</option>
                </select>
              </div>
              {(type === 'kiosk' || type === 'hpwasher') && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold">How customers enter their code</p>
                  <div className="grid grid-cols-3 gap-2">
                    {([['qr', 'QR scanner'], ['keypad', 'Keypad'], ['both', 'Both']] as [InputMode, string][]).map(([m, label]) => (
                      <button key={m} type="button" disabled={busy} onClick={() => setInputMode(m)}
                        className={`p-2.5 rounded-xl border-2 text-xs font-bold ${inputMode === m ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Keypad 4x4: R1-R4 to GPIO 13, 14, 27, 26 and C1-C4 to GPIO 25, 33, 32, 23. Customer types the 6-digit code and presses #.
                  </p>
                </div>
              )}
              {type !== 'aio' && type !== 'single' && type !== 'hpwasher' && dev.reports && (
                <div className="grid grid-cols-2 gap-2">
                  <Input placeholder={`READY input GPIO (default ${type === 'relayw' ? 5 : 18})`} inputMode="numeric" value={readyPin} onChange={e => setReadyPin(e.target.value.replace(/\D/g, ''))} />
                  <Input placeholder="BUSY input GPIO (default 4)" inputMode="numeric" value={busyPin} onChange={e => setBusyPin(e.target.value.replace(/\D/g, ''))} />
                </div>
              )}
              <p className="text-xs text-muted-foreground">The WiFi password is sent only to the ESP32. It is not saved in the app.</p>
            </section>

            <section className="premium-card p-5 space-y-3">
              <h2 className="section-label">2. Connect the ESP32</h2>
              <p className="text-xs text-muted-foreground">
                {dev.usbHelp} Then press Connect and pick the port.
              </p>
              <Button variant="outline" className="gap-2" onClick={connect} disabled={!supported || busy}>
                <PlugZap className="w-4 h-4" /> {port ? 'Connected: choose again' : 'Connect ESP32'}
              </Button>
            </section>

            <section className="premium-card p-5 space-y-3">
              <h2 className="section-label">3. Flash and set up</h2>
              <div className="flex flex-wrap gap-2">
                <Button className="gap-2" onClick={flash} disabled={!supported || busy || !port}>
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />} Flash firmware + settings
                </Button>
                <Button variant="outline" className="gap-2" onClick={settingsOnly} disabled={!supported || busy || !port}>
                  <Send className="w-4 h-4" /> Send settings only
                </Button>
                <Button variant="ghost" className="gap-2" onClick={readInfo} disabled={!supported || busy || !port}>
                  <Info className="w-4 h-4" /> Read device info
                </Button>
                <Button variant="ghost" className="gap-2 text-destructive hover:text-destructive" onClick={eraseOnly} disabled={!supported || busy || !port}>
                  <Trash2 className="w-4 h-4" /> Erase ESP32
                </Button>
              </div>
              <label className="flex items-start gap-2.5 rounded-xl border border-border bg-secondary/40 p-3 text-sm cursor-pointer">
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]" checked={eraseFirst} disabled={busy}
                  onChange={e => setEraseFirst(e.target.checked)} />
                <span>
                  <b>Erase the ESP32 before flashing</b>
                  <span className="block text-xs text-muted-foreground">Wipes any old sketch and saved settings first, so the board starts clean. Adds 10-30 seconds. Recommended for a new or reused board.</span>
                </span>
              </label>
              {progress !== null && (
                <div className="w-full h-3 rounded-full bg-secondary overflow-hidden" aria-label="Flash progress">
                  <div className="h-full bg-primary transition-all" style={{ width: `${progress}%` }} />
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                First flash takes about 30-60 seconds. If it can't connect, hold the <b>BOOT</b> button on the ESP32, press Flash, and let go when writing starts.
                Use <b>Send settings only</b> to change WiFi or settings on a device that already has the firmware.
              </p>
              <div ref={logRef} className="h-48 overflow-auto rounded-lg bg-black/90 text-green-300 font-mono text-[11px] p-2 whitespace-pre-wrap">
                {log.length ? log.join('\n') : 'Log will appear here.'}
              </div>
              <a className="text-xs text-primary underline" href={`${FIRMWARE_BASE}/${dev.source}`} download>Download firmware source (.ino)</a>
            </section>
          </>
        )}
      </main>
      <Footer />
    </div>
  );
};

export default DeviceSetup;
