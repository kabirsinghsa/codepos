import { BoxPlan, Colour, HEADER_LEFT, HEADER_RIGHT, optoPullups, resistorCount } from '@/lib/wiring';

const HEX: Record<Colour, string> = {
  lcd: '#2563eb', row: '#7c3aed', col: '#db2777', relay: '#ea580c', busy: '#dc2626', ready: '#16a34a',
  scan: '#0891b2', power: '#111827', avoid: '#9ca3af', gun: '#0284c7', float: '#0d9488', safety: '#b91c1c',
};

/** Drawing of the 38-pin ESP32-DEV with every used pin labelled. */
export default function BoardDrawing({ plan }: { plan: BoxPlan }) {
  const pitch = 26, bw = 150, bx = 275, top = 20, first = top + 62;
  const bh = pitch * 19 + 80;
  const power: Record<string, string> = {
    '3V3': plan.cols.some(c => c >= 34) || plan.relays.length ? '3V3: relay boards VCC' + (resistorCount(plan) || optoPullups(plan) ? ', pull-ups' : '') : '',
    V5: '5 V in from the supply', GND: 'GND (0 V) – all boards',
  };
  const row = (items: [string, number | null][], side: 'L' | 'R') => items.map(([name, gpio], i) => {
    const y = first + i * pitch;
    const px = side === 'L' ? bx + 12 : bx + bw - 12;
    const use = gpio != null ? plan.pins[gpio] : undefined;
    const pwr = gpio == null && power[name] && !(name === 'GND' && side === 'L' && i !== 13) ? power[name] : '';
    const colour = use ? HEX[use.colour] : pwr ? HEX.power : '#6b7280';
    const label = use ? use.label + (use.pullup === 'resistor' ? ' + 10k to 3V3' : use.pullup === 'opto' ? ' + pull-up' : '') : pwr;
    const bold = (use && use.colour !== 'avoid') || !!pwr;
    return (
      <g key={side + i}>
        <circle cx={px} cy={y} r={5.5} fill={use || pwr ? colour : '#6b7280'} />
        <text x={side === 'L' ? px + 10 : px - 10} y={y + 4} fontSize={10.5} fill="#fff" fontWeight={bold ? 700 : 400}
          textAnchor={side === 'L' ? 'start' : 'end'}>{name}</text>
        {label && <>
          <line x1={side === 'L' ? bx - 4 : bx + bw + 4} y1={y} x2={side === 'L' ? bx - 24 : bx + bw + 24} y2={y} stroke={colour} strokeWidth={2} />
          <text x={side === 'L' ? bx - 28 : bx + bw + 28} y={y + 4} fontSize={12} fill={colour} fontWeight={bold ? 700 : 400}
            textAnchor={side === 'L' ? 'end' : 'start'}>{label}</text>
        </>}
      </g>
    );
  });
  return (
    <svg viewBox={`0 0 700 ${bh + 50}`} className="w-full h-auto" role="img" aria-label={`${plan.title} ESP32 wiring`}>
      <rect x={bx} y={top} width={bw} height={bh} rx={10} fill="#1f2937" />
      <rect x={bx + 28} y={top + 10} width={bw - 56} height={32} fill="#9ca3af" />
      <text x={bx + bw / 2} y={top + 31} fontSize={11} fontWeight={700} textAnchor="middle" fill="#111">ESP-32 antenna</text>
      {row(HEADER_LEFT, 'L')}
      {row(HEADER_RIGHT, 'R')}
      <rect x={bx + bw / 2 - 18} y={top + bh - 6} width={36} height={14} rx={3} fill="#d1d5db" />
      <text x={bx + bw / 2} y={top + bh - 14} fontSize={9} textAnchor="middle" fill="#fff">USB</text>
      <text x={bx + 10} y={top + bh - 14} fontSize={9} fill="#fff">RST</text>
      <text x={bx + bw - 10} y={top + bh - 14} fontSize={9} textAnchor="end" fill="#fff">BOOT</text>
      <text x={350} y={top + bh + 36} fontSize={11} textAnchor="middle" fill="#6b7280">
        Names as printed on the board, chip up, USB at the bottom. SP = GPIO 36, SN = GPIO 39.
      </text>
    </svg>
  );
}

