import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

/** Same limit the scanner box uses: no report from the relay box for this long = offline. */
const STALE_MS = 90_000;

interface BayRow {
  id: number;
  status: string | null;
  machine_ready: boolean | null;
  machine_busy: boolean | null;
  ready_updated_at: string | null;
  busy_updated_at: string | null;
}

export interface MachineState {
  kind: 'online-ready' | 'online-busy' | 'online-notready' | 'online' | 'offline' | 'never' | 'off';
  label: string;
  detail: string;
}

function ago(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function machineState(row: BayRow | undefined, readyOn: boolean, busyOn: boolean, now = Date.now()): MachineState {
  if (!readyOn && !busyOn) return { kind: 'off', label: 'Signals off', detail: 'Turn on READY/BUSY in Washes & relays to see the machine' };
  const stamps = [row?.ready_updated_at, row?.busy_updated_at].filter(Boolean).map(t => Date.parse(t as string));
  if (!stamps.length) return { kind: 'never', label: 'Never connected', detail: 'The relay box has not reported yet' };
  const last = Math.max(...stamps);
  const age = now - last;
  if (age > STALE_MS) return { kind: 'offline', label: 'Machine offline', detail: `Last seen ${ago(age)}` };
  const seen = `Online · ${ago(age)}`;
  if (busyOn && row?.machine_busy) return { kind: 'online-busy', label: 'Washing', detail: seen };
  if (readyOn && !row?.machine_ready) return { kind: 'online-notready', label: 'Not ready', detail: seen };
  if (readyOn) return { kind: 'online-ready', label: 'Ready', detail: seen };
  return { kind: 'online', label: 'Online', detail: seen };
}

/** HP washer bays use the same signals: busy = in use, ready = water OK. */
export function hpState(st: MachineState): MachineState {
  if (st.kind === 'online-busy') return { ...st, label: 'In use' };
  if (st.kind === 'online-notready') return { ...st, label: 'No water / stopped' };
  if (st.kind === 'online-ready') return { ...st, label: 'Ready' };
  if (st.kind === 'never') return { ...st, detail: 'The washer box has not reported yet' };
  return st;
}

/** Polls wash_bay_status for the given bays (every 10 s unless told otherwise). */
export function useBayStatus(bayIds: (number | null | undefined)[], intervalMs = 10_000) {
  const ids = Array.from(new Set(bayIds.filter((b): b is number => typeof b === 'number' && b > 0))).sort();
  const key = ids.join(',');
  const [rows, setRows] = useState<Record<number, BayRow>>({});
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!ids.length) return;
    let alive = true;
    const load = async () => {
      const { data } = await (supabase as any).from('wash_bay_status')
        .select('id, status, machine_ready, machine_busy, ready_updated_at, busy_updated_at').in('id', ids);
      if (!alive || !data) return;
      const map: Record<number, BayRow> = {};
      for (const r of data as BayRow[]) map[r.id] = r;
      setRows(map);
    };
    load();
    const poll = setInterval(load, intervalMs);
    const clock = setInterval(() => setTick(t => t + 1), 5_000);   // keeps "x s ago" and offline fresh
    return () => { alive = false; clearInterval(poll); clearInterval(clock); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, intervalMs]);

  return rows;
}

const STYLE: Record<MachineState['kind'], { dot: string; pill: string }> = {
  'online-ready':    { dot: 'bg-emerald-500', pill: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  'online':          { dot: 'bg-emerald-500', pill: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  'online-busy':     { dot: 'bg-sky-500',     pill: 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400' },
  'online-notready': { dot: 'bg-amber-500',   pill: 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  'offline':         { dot: 'bg-red-500',     pill: 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400' },
  'never':           { dot: 'bg-zinc-400',    pill: 'border-border bg-secondary text-muted-foreground' },
  'off':             { dot: 'bg-zinc-400',    pill: 'border-border bg-secondary text-muted-foreground' },
};

export function MachineStatusBadge({ state, compact = false, onDark = false }: { state: MachineState; compact?: boolean; onDark?: boolean }) {
  const st = STYLE[state.kind];
  const live = state.kind.startsWith('online');
  return (
    <span
      title={state.detail}
      className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-semibold ${onDark ? 'border-white/20 bg-white/10 text-white' : st.pill}`}
    >
      <span className="relative flex h-2.5 w-2.5">
        <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${st.dot}`} />
      </span>
      <span className={compact ? 'hidden min-[430px]:inline' : ''}>{state.label}</span>
      {!compact && <span className={`font-normal ${onDark ? 'text-white/70' : 'opacity-75'}`}>· {state.detail.replace(/^Online · /, '')}</span>}
    </span>
  );
}
