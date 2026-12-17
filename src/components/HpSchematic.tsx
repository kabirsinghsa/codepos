/**
 * Full wiring sketch for an HP washer bay with a 24 V AC contactor coil.
 * Float, safety switch and gun each drive a 24 V AC 2-pole interface relay:
 *   pole 1 (11-14) is in the contactor coil circuit, so the hardware stops the pump on its own,
 *   pole 2 (21-24) is a clean dry contact to the ESP32 input.
 */

const C = { wire: '#111827', l: '#b45309', n: '#2563eb', pe: '#16a34a', ctl: '#dc2626', esp: '#7c3aed', grey: '#6b7280' };

type El =
  | { t: 'nc' | 'no' | 'fuse' | 'sw'; label: string; sub?: string; colour?: string; par?: { label: string; sub?: string } }
  | { t: 'coil'; label: string; sub?: string };

function Contact({ x, y, nc, label, sub, colour = C.wire }: { x: number; y: number; nc: boolean; label: string; sub?: string; colour?: string }) {
  return (
    <g>
      <line x1={x - 22} y1={y} x2={x - 7} y2={y} stroke={C.wire} strokeWidth={2} />
      <line x1={x - 7} y1={y - 11} x2={x - 7} y2={y + 11} stroke={colour} strokeWidth={2.5} />
      <line x1={x + 7} y1={y - 11} x2={x + 7} y2={y + 11} stroke={colour} strokeWidth={2.5} />
      {nc && <line x1={x - 12} y1={y + 12} x2={x + 12} y2={y - 12} stroke={colour} strokeWidth={2} />}
      <line x1={x + 7} y1={y} x2={x + 22} y2={y} stroke={C.wire} strokeWidth={2} />
      <text x={x} y={y - 18} fontSize={11} fontWeight={700} textAnchor="middle" fill={colour}>{label}</text>
      {sub && <text x={x} y={y + 26} fontSize={9.5} textAnchor="middle" fill={C.grey}>{sub}</text>}
    </g>
  );
}

function Switch({ x, y, label, sub, colour = C.wire }: { x: number; y: number; label: string; sub?: string; colour?: string }) {
  return (
    <g>
      <line x1={x - 22} y1={y} x2={x - 10} y2={y} stroke={C.wire} strokeWidth={2} />
      <circle cx={x - 10} cy={y} r={2.5} fill={C.wire} />
      <line x1={x - 10} y1={y} x2={x + 10} y2={y - 10} stroke={colour} strokeWidth={2.5} />
      <circle cx={x + 10} cy={y} r={2.5} fill={C.wire} />
      <line x1={x + 10} y1={y} x2={x + 22} y2={y} stroke={C.wire} strokeWidth={2} />
      <text x={x} y={y - 18} fontSize={11} fontWeight={700} textAnchor="middle" fill={colour}>{label}</text>
      {sub && <text x={x} y={y + 22} fontSize={9.5} textAnchor="middle" fill={C.grey}>{sub}</text>}
    </g>
  );
}

function Fuse({ x, y, label, sub }: { x: number; y: number; label: string; sub?: string }) {
  return (
    <g>
      <line x1={x - 22} y1={y} x2={x + 22} y2={y} stroke={C.wire} strokeWidth={2} />
      <rect x={x - 12} y={y - 6} width={24} height={12} fill="#fff" stroke={C.wire} strokeWidth={2} />
      <text x={x} y={y - 14} fontSize={11} fontWeight={700} textAnchor="middle" fill={C.wire}>{label}</text>
      {sub && <text x={x} y={y + 22} fontSize={9.5} textAnchor="middle" fill={C.grey}>{sub}</text>}
    </g>
  );
}

function Coil({ x, y, label, sub }: { x: number; y: number; label: string; sub?: string }) {
  return (
    <g>
      <line x1={x - 22} y1={y} x2={x - 14} y2={y} stroke={C.wire} strokeWidth={2} />
      <rect x={x - 14} y={y - 11} width={28} height={22} fill="#fff" stroke={C.ctl} strokeWidth={2.5} />
      <line x1={x + 14} y1={y} x2={x + 22} y2={y} stroke={C.wire} strokeWidth={2} />
      <text x={x} y={y - 17} fontSize={11} fontWeight={700} textAnchor="middle" fill={C.ctl}>{label}</text>
      {sub && <text x={x} y={y + 25} fontSize={9.5} textAnchor="middle" fill={C.grey}>{sub}</text>}
    </g>
  );
}

/** One ladder rung between the 24 V and 0 V rails. Elements are spread out, the coil sits at the right. */
function Rung({ y, els, left, right }: { y: number; els: El[]; left: number; right: number }) {
  const parts = els.filter(e => e.t !== 'coil');
  const coil = els.find(e => e.t === 'coil');
  const coilX = right - 50;
  const span = coilX - 85 - (left + 40);
  const step = parts.length > 1 ? span / (parts.length - 1) : 0;
  const xs = parts.map((_, i) => (parts.length > 1 ? left + 40 + i * step : left + 40 + span / 2));
  const segs: [number, number][] = [];
  let prev = left;
  xs.forEach(x => { segs.push([prev, x - 22]); prev = x + 22; });
  segs.push([prev, coilX - 22]);
  segs.push([coilX + 22, right]);
  return (
    <g>
      {segs.map(([a, b], i) => b > a && <line key={i} x1={a} y1={y} x2={b} y2={y} stroke={C.wire} strokeWidth={2} />)}
      {parts.map((e, i) => {
        const x = xs[i];
        if (e.t === 'fuse') return <Fuse key={i} x={x} y={y} label={e.label} sub={e.sub} />;
        if (e.t === 'sw' && e.par) return (
          <g key={i}>
            <Switch x={x} y={y} label={e.label} sub={e.sub} colour={e.colour} />
            <Switch x={x} y={y + 52} label={e.par.label} sub={e.par.sub} colour={e.colour} />
            <line x1={x - 34} y1={y} x2={x - 34} y2={y + 52} stroke={C.wire} strokeWidth={2} />
            <line x1={x + 34} y1={y} x2={x + 34} y2={y + 52} stroke={C.wire} strokeWidth={2} />
            <line x1={x - 34} y1={y + 52} x2={x - 22} y2={y + 52} stroke={C.wire} strokeWidth={2} />
            <line x1={x + 22} y1={y + 52} x2={x + 34} y2={y + 52} stroke={C.wire} strokeWidth={2} />
            <circle cx={x - 34} cy={y} r={3} fill={C.wire} /><circle cx={x + 34} cy={y} r={3} fill={C.wire} />
          </g>
        );
        if (e.t === 'sw') return <Switch key={i} x={x} y={y} label={e.label} sub={e.sub} colour={e.colour} />;
        return <Contact key={i} x={x} y={y} nc={e.t === 'nc'} label={e.label} sub={e.sub} colour={(e as any).colour} />;
      })}
      {coil && <Coil x={coilX} y={y} label={coil.label} sub={coil.sub} />}
      <circle cx={left} cy={y} r={3} fill={C.wire} />
      <circle cx={right} cy={y} r={3} fill={C.wire} />
    </g>
  );
}

export function ControlCircuit({ safety }: { safety: boolean }) {
  const left = 60, right = 760, top = 50;
  const rungs: { els: El[]; note: string }[] = [
    {
      note: 'Pump contactor: every condition must be OK, then the ESP32 relay switches the coil',
      els: [
        { t: 'fuse', label: 'F2', sub: '2 A' },
        { t: 'nc', label: 'S0', sub: 'E-stop 11-12' },
        { t: 'nc', label: 'F1', sub: 'overload 95-96' },
        { t: 'no', label: 'KF', sub: 'float relay 11-14', colour: '#0d9488' },
        ...(safety ? [{ t: 'no' as const, label: 'KS', sub: 'safety relay 11-14', colour: '#b91c1c' }] : []),
        { t: 'no', label: 'RL1', sub: 'ESP32 relay', colour: C.esp },
        { t: 'coil', label: 'K1', sub: 'contactor coil' },
      ],
    },
    { note: 'Float relay: on while there is water', els: [{ t: 'sw', label: 'B1', sub: 'tank float', colour: '#0d9488' }, { t: 'coil', label: 'KF', sub: 'A1-A2' }] },
    ...(safety ? [{ note: 'Safety relay: on while pressure is safe', els: [{ t: 'nc' as const, label: 'B2', sub: 'safety pressure switch (NC)', colour: '#b91c1c' }, { t: 'coil' as const, label: 'KS', sub: 'A1-A2' }] }] : []),
    { note: 'Gun relay: on while the gun is pressed (either pressure switch)', els: [{ t: 'sw', label: 'B3', colour: '#0284c7', par: { label: 'B4', sub: 'pressure switches 1 & 2, parallel' } }, { t: 'coil', label: 'KG', sub: 'A1-A2' }] },
  ];
  const gap = 92;
  const bottom = top + (rungs.length - 1) * gap + 95;
  return (
    <svg viewBox={`0 0 820 ${bottom + 30}`} className="w-full h-auto" role="img" aria-label="24 V AC control circuit">
      <line x1={left} y1={top - 20} x2={left} y2={bottom} stroke={C.l} strokeWidth={3} />
      <line x1={right} y1={top - 20} x2={right} y2={bottom} stroke={C.n} strokeWidth={3} />
      <text x={left} y={top - 28} fontSize={12} fontWeight={700} textAnchor="middle" fill={C.l}>24 V AC</text>
      <text x={right} y={top - 28} fontSize={12} fontWeight={700} textAnchor="middle" fill={C.n}>0 V</text>
      <text x={left} y={bottom + 18} fontSize={10} textAnchor="middle" fill={C.grey}>from T1 secondary</text>
      <text x={right} y={bottom + 18} fontSize={10} textAnchor="middle" fill={C.grey}>T1 secondary</text>
      {rungs.map((r, i) => (
        <g key={i}>
          <text x={(left + right) / 2} y={top + i * gap - 34} fontSize={10.5} textAnchor="middle" fill={C.grey} fontStyle="italic">{r.note}</text>
          <Rung y={top + i * gap + 6} els={r.els} left={left} right={right} />
        </g>
      ))}
    </svg>
  );
}

export function PowerCircuit() {
  const y1 = 60, y2 = 130, mx = 700, my = (y1 + y2) / 2;
  const boxes: [number, string, string][] = [[110, 'Q1', 'MCB / isolator'], [340, 'K1', 'contactor main contacts'], [520, 'F1', 'motor overload']];
  const supplies: [number, string, string, string][] = [[190, 'T1', '230/24 V AC 50 VA', 'feeds the control circuit'], [260, 'PSU', '230 V → 5 V DC 2 A', 'ESP32, LCD, relay board']];
  return (
    <svg viewBox="0 0 820 320" className="w-full h-auto" role="img" aria-label="230 V power circuit">
      <text x={18} y={y1 + 4} fontSize={13} fontWeight={700} fill={C.l}>L</text>
      <text x={18} y={y2 + 4} fontSize={13} fontWeight={700} fill={C.n}>N</text>
      <line x1={36} y1={y1} x2={640} y2={y1} stroke={C.l} strokeWidth={2.5} />
      <line x1={36} y1={y2} x2={640} y2={y2} stroke={C.n} strokeWidth={2.5} />
      <line x1={640} y1={y1} x2={mx - 18} y2={my - 24} stroke={C.l} strokeWidth={2.5} />
      <line x1={640} y1={y2} x2={mx - 18} y2={my + 24} stroke={C.n} strokeWidth={2.5} />
      {boxes.map(([x, l, sub]) => (
        <g key={l}>
          <rect x={x - 20} y={y1 - 14} width={40} height={y2 - y1 + 28} fill="#fff" stroke={C.wire} strokeWidth={2} rx={4} />
          <text x={x} y={my + 5} fontSize={12} fontWeight={700} textAnchor="middle">{l}</text>
          <text x={x} y={y1 - 22} fontSize={10} textAnchor="middle" fill={C.grey}>{sub}</text>
        </g>
      ))}
      <circle cx={mx} cy={my} r={30} fill="#fff" stroke={C.wire} strokeWidth={2.5} />
      <text x={mx} y={my + 6} fontSize={18} fontWeight={700} textAnchor="middle">M</text>
      <text x={mx} y={y2 + 30} fontSize={10} textAnchor="middle" fill={C.grey}>HP pump motor</text>
      {supplies.map(([x, l, s1, s2]) => (
        <g key={l}>
          <circle cx={x} cy={y1} r={3.5} fill={C.l} />
          <circle cx={x + 16} cy={y2} r={3.5} fill={C.n} />
          <line x1={x} y1={y1} x2={x} y2={190} stroke={C.l} strokeWidth={2} />
          <line x1={x + 16} y1={y2} x2={x + 16} y2={190} stroke={C.n} strokeWidth={2} />
          <rect x={x - 14} y={190} width={44} height={40} fill="#fff" stroke={C.wire} strokeWidth={2} rx={4} />
          <text x={x + 8} y={215} fontSize={11} fontWeight={700} textAnchor="middle">{l}</text>
        </g>
      ))}
      <text x={180} y={252} fontSize={10} fill={C.grey}>T1: 230/24 V AC 50 VA, feeds the control circuit</text>
      <text x={180} y={266} fontSize={10} fill={C.grey}>PSU: 230 V → 5 V DC 2 A, feeds ESP32, LCD and relay board</text>
      <text x={18} y={292} fontSize={10} fill={C.grey}>3-phase pump: L1 L2 L3 through Q1, K1 and F1; take T1 and the PSU from one phase and N.</text>
      <text x={18} y={308} fontSize={10} fill={C.pe}>Earth (PE) to the motor, pump frame, panel and transformer core.</text>
    </svg>
  );
}

/* ------------------------------------------------------------------------------------------
   ESP32 box: every wire from an ESP32 pin to a module terminal, with relay terminal numbers.
------------------------------------------------------------------------------------------ */
interface Conn { esp: string; term: string; colour: string }
interface Mod { name: string; sub: string; conns: Conn[]; notes?: string[] }

const W = { sig: '#7c3aed', pwr5: '#dc2626', pwr3: '#ea580c', gnd: '#111827', lcd: '#2563eb', key: '#db2777', scan: '#0891b2', gun: '#0284c7', flt: '#0d9488', saf: '#b91c1c' };

export function EspConnections({ keypad, scanner, safety }: { keypad: boolean; scanner: boolean; safety: boolean }) {
  const left: Mod[] = [];
  if (keypad) left.push({
    name: 'Keypad 4x4', sub: 'pins 1-8 left to right',
    conns: [['G13', '1 R1'], ['G14', '2 R2'], ['G27', '3 R3'], ['G26', '4 R4'], ['G25', '5 C1'], ['G33', '6 C2'], ['G32', '7 C3'], ['G23', '8 C4']]
      .map(([esp, term]) => ({ esp, term, colour: W.key })),
  });
  left.push({
    name: 'LCD 20x4 I2C', sub: 'backpack pins',
    conns: [{ esp: 'G21', term: 'SDA', colour: W.lcd }, { esp: 'G22', term: 'SCL', colour: W.lcd }, { esp: 'V5', term: 'VCC', colour: W.pwr5 }, { esp: 'GND', term: 'GND', colour: W.gnd }],
  });

  const right: Mod[] = [
    {
      name: 'RL1 relay module (1-ch, 5 V)', sub: 'remove the JD-VCC jumper',
      conns: [{ esp: 'G4', term: 'IN', colour: W.sig }, { esp: '3V3', term: 'VCC', colour: W.pwr3 }, { esp: 'V5', term: 'JD-VCC', colour: W.pwr5 }, { esp: 'GND', term: 'GND', colour: W.gnd }],
      notes: ['COM ← ' + (safety ? 'KS' : 'KF') + ' 14 (24 V)', 'NO → K1 coil A1'],
    },
    {
      name: 'KG gun relay (24 V AC, 2-pole)', sub: 'contact 21-24 = dry contact',
      conns: [{ esp: 'G18', term: '24 (NO)', colour: W.gun }, { esp: 'GND', term: '21 (COM)', colour: W.gnd }],
      notes: ['coil ← B3 / B4 (parallel)'],
    },
    {
      name: 'KF float relay (24 V AC, 2-pole)', sub: 'contact 21-24 = dry contact',
      conns: [{ esp: 'G5', term: '24 (NO)', colour: W.flt }, { esp: 'GND', term: '21 (COM)', colour: W.gnd }],
      notes: ['coil ← B1 tank float', '11-14 in K1 coil chain'],
    },
  ];
  if (safety) right.push({
    name: 'KS safety relay (24 V AC, 2-pole)', sub: 'contact 21-24 = dry contact',
    conns: [{ esp: 'G19', term: '24 (NO)', colour: W.saf }, { esp: 'GND', term: '21 (COM)', colour: W.gnd }],
    notes: ['coil ← B2 safety switch', '11-14 in K1 coil chain'],
  });
  if (scanner) right.push({
    name: 'QR scanner (TTL)', sub: '9600 baud',
    conns: [{ esp: 'G16', term: 'TX', colour: W.scan }, { esp: 'G17', term: 'RX', colour: W.scan }, { esp: 'V5', term: 'VCC', colour: W.pwr5 }, { esp: 'GND', term: 'GND', colour: W.gnd }],
  });
  right.push({
    name: '5 V DC power supply', sub: '2 A DIN',
    conns: [{ esp: 'V5', term: '+5 V', colour: W.pwr5 }, { esp: 'GND', term: '0 V', colour: W.gnd }],
    notes: ['input: 230 V L / N after Q1'],
  });

  const ROW = 22, GAP = 30, TOP = 40;
  const layout = (mods: Mod[]) => {
    let y = TOP;
    return mods.map(m => {
      const start = y + 18;
      y = start + m.conns.length * ROW + GAP;
      return { m, start };
    });
  };
  const L = layout(left), R = layout(right);
  const height = Math.max(
    L.length ? L[L.length - 1].start + L[L.length - 1].m.conns.length * ROW : 0,
    R[R.length - 1].start + R[R.length - 1].m.conns.length * ROW,
  ) + 60;
  const espL = 330, espR = 470, modLx = 40, modLw = 170, modRx = 600, modRw = 190;

  const box = (x: number, w: number, start: number, m: Mod, side: 'L' | 'R') => {
    const h = m.conns.length * ROW + 12;
    return (
      <g key={m.name}>
        <text x={x} y={start - 10} fontSize={11.5} fontWeight={700} fill={C.wire}>{m.name}</text>
        <text x={x} y={start + h + 12} fontSize={9.5} fill={C.grey}>{m.sub}</text>
        <rect x={x} y={start - 4} width={w} height={h} rx={6} fill="#f9fafb" stroke={C.wire} strokeWidth={1.5} />
        {m.conns.map((c, i) => {
          const y = start + 8 + i * ROW;
          const tx = side === 'L' ? x + w - 8 : x + 8;
          const ex = side === 'L' ? espL : espR;
          const mx = side === 'L' ? x + w : x;
          return (
            <g key={i}>
              <text x={tx} y={y + 4} fontSize={10.5} fontWeight={700} textAnchor={side === 'L' ? 'end' : 'start'} fill={c.colour}>{c.term}</text>
              <line x1={mx} y1={y} x2={ex} y2={y} stroke={c.colour} strokeWidth={2} />
              <circle cx={mx} cy={y} r={3} fill={c.colour} />
              <circle cx={ex} cy={y} r={3} fill={c.colour} />
              <text x={side === 'L' ? ex + 8 : ex - 8} y={y + 4} fontSize={10.5} fontWeight={700} textAnchor={side === 'L' ? 'start' : 'end'} fill="#fff">{c.esp}</text>
            </g>
          );
        })}
        {side === 'R' && m.notes?.map((n, i) => (
          <text key={i} x={x + w + 8} y={start + 12 + i * 14} fontSize={9.5} fill={C.ctl}>{n}</text>
        ))}
      </g>
    );
  };

  return (
    <svg viewBox={`0 0 1010 ${height}`} className="w-full h-auto" role="img" aria-label="ESP32 connections">
      <rect x={espL} y={TOP - 50} width={espR - espL} height={height - TOP + 34} rx={10} fill="#1f2937" />
      <text x={(espL + espR) / 2} y={TOP - 28} fontSize={13} fontWeight={700} textAnchor="middle" fill="#fff">ESP32-DEV</text>
      <text x={(espL + espR) / 2} y={TOP - 13} fontSize={9.5} textAnchor="middle" fill="#9ca3af">38 pin, names as printed</text>
      <text x={(espL + espR) / 2} y={height - 26} fontSize={9.5} textAnchor="middle" fill="#9ca3af">Leave G0, G2, G12, G15 empty</text>
      {L.map(({ m, start }) => box(modLx, modLw, start, m, 'L'))}
      {R.map(({ m, start }) => box(modRx, modRw, start, m, 'R'))}
    </svg>
  );
}
