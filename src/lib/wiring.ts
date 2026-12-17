/** Pin plans for the ESP32-DEV boxes. Used by the Wiring page and Device setup (sent to the single box). */

export type Colour = 'lcd' | 'row' | 'col' | 'relay' | 'busy' | 'ready' | 'scan' | 'power' | 'avoid' | 'gun' | 'float' | 'safety';
export interface PinUse { label: string; colour: Colour; pullup?: 'resistor' | 'opto' }
export interface BoxPlan {
  title: string;
  relays: number[];                 // GPIO for relay 1, 2, ...
  rows: number[]; cols: number[];   // keypad (empty = no keypad)
  busyPin: number | null; readyPin: number | null;
  lcd: boolean; scanner: boolean;
  pins: Record<number, PinUse>;     // GPIO -> what it is wired to
}

const RELAY_ORDER = [4, 5, 16, 17, 18, 19, 23, 32];
const INPUT_PREF = [25, 33, 32, 23, 19, 18, 17, 16];   // pins with a pull-up inside the chip
const INPUT_ONLY = [34, 35, 36, 39];                  // no pull-up inside: needs one outside
export const SINGLE_MAX_RELAYS = 8;

export const relayBoard = (n: number, total: number) => {
  if (total <= 2) return `2-ch board  IN${n}`;
  return `Board ${String.fromCharCode(65 + Math.floor((n - 1) / 4))}  IN${((n - 1) % 4) + 1}`;
};

function common(pins: Record<number, PinUse>) {
  for (const p of [0, 2, 12, 15]) pins[p] = { label: 'Leave empty (boot pin)', colour: 'avoid' };
}

/** One ESP32 does everything. The layout depends on the relay count so the fewest resistors are needed. */
export function singleBoxPlan(relayCount: number, busy: boolean, ready: boolean): BoxPlan {
  const n = Math.min(SINGLE_MAX_RELAYS, Math.max(1, relayCount || 1));
  const relays = RELAY_ORDER.slice(0, n);
  const free = INPUT_PREF.filter(p => !relays.includes(p));
  const q = [...INPUT_ONLY];
  const take = () => (free.length ? free.shift()! : q.shift()!);
  const cols = [take(), take(), take(), take()];
  const busyPin = busy ? take() : null;
  const readyPin = ready ? take() : null;
  const rows = [13, 14, 27, 26];
  const pins: Record<number, PinUse> = {};
  common(pins);
  pins[21] = { label: 'LCD SDA', colour: 'lcd' };
  pins[22] = { label: 'LCD SCL', colour: 'lcd' };
  rows.forEach((p, i) => { pins[p] = { label: `Keypad R${i + 1} (pin ${i + 1})`, colour: 'row' }; });
  cols.forEach((p, i) => {
    pins[p] = { label: `Keypad C${i + 1} (pin ${i + 5})`, colour: 'col', pullup: p >= 34 ? 'resistor' : undefined };
  });
  relays.forEach((p, i) => { pins[p] = { label: `Relay ${i + 1} (${relayBoard(i + 1, n)})`, colour: 'relay' }; });
  if (busyPin != null) pins[busyPin] = { label: 'BUSY opto OUT', colour: 'busy', pullup: busyPin >= 34 ? 'opto' : undefined };
  if (readyPin != null) pins[readyPin] = { label: 'READY opto OUT', colour: 'ready', pullup: readyPin >= 34 ? 'opto' : undefined };
  return { title: 'Single box', relays, rows, cols, busyPin, readyPin, lcd: true, scanner: false, pins };
}

/** The pin layout string the single-box firmware stores: relays | rows | cols | busy | ready */
export function singleBoxPinString(plan: BoxPlan): string {
  // a signal that is switched off still needs a harmless pin number: use a spare input-only pin
  const spare = INPUT_ONLY.filter(p => !plan.cols.includes(p) && p !== plan.busyPin && p !== plan.readyPin);
  const busy = plan.busyPin ?? spare.shift() ?? 39;
  const ready = plan.readyPin ?? spare.shift() ?? 36;
  return [plan.relays.join(','), plan.rows.join(','), plan.cols.join(','), busy, ready].join('|');
}

/** Two-box setup: scanner box at the pay point. */
export function scannerBoxPlan(keypad: boolean, scanner: boolean): BoxPlan {
  const pins: Record<number, PinUse> = {};
  common(pins);
  pins[21] = { label: 'LCD SDA', colour: 'lcd' };
  pins[22] = { label: 'LCD SCL', colour: 'lcd' };
  if (scanner) {
    pins[16] = { label: 'Scanner TX', colour: 'scan' };
    pins[17] = { label: 'Scanner RX', colour: 'scan' };
  }
  const rows = keypad ? [13, 14, 27, 26] : [];
  const cols = keypad ? [25, 33, 32, 23] : [];
  rows.forEach((p, i) => { pins[p] = { label: `Keypad R${i + 1} (pin ${i + 1})`, colour: 'row' }; });
  cols.forEach((p, i) => { pins[p] = { label: `Keypad C${i + 1} (pin ${i + 5})`, colour: 'col' }; });
  return { title: 'Scanner box', relays: [], rows, cols, busyPin: null, readyPin: null, lcd: true, scanner, pins };
}

/** Two-box setup: relay box at the machine. */
export function relayBoxPlan(relayCount: number, busy: boolean, ready: boolean): BoxPlan {
  const n = Math.min(8, Math.max(1, relayCount || 1));
  const relays = [26, 27, 32, 33, 25, 14, 13, 23].slice(0, n);
  const pins: Record<number, PinUse> = {};
  common(pins);
  relays.forEach((p, i) => { pins[p] = { label: `Relay ${i + 1} (${relayBoard(i + 1, n)})`, colour: 'relay' }; });
  if (busy) pins[4] = { label: 'BUSY opto OUT', colour: 'busy' };
  if (ready) pins[18] = { label: 'READY opto OUT', colour: 'ready' };
  return { title: 'Relay box', relays, rows: [], cols: [], busyPin: busy ? 4 : null, readyPin: ready ? 18 : null, lcd: false, scanner: false, pins };
}

/** High-pressure washer bay: one ESP32-DEV, fixed pins. */
export function hpWasherPlan(keypad: boolean, scanner: boolean, safety: boolean): BoxPlan {
  const pins: Record<number, PinUse> = {};
  common(pins);
  pins[21] = { label: 'LCD SDA', colour: 'lcd' };
  pins[22] = { label: 'LCD SCL', colour: 'lcd' };
  if (scanner) {
    pins[16] = { label: 'Scanner TX', colour: 'scan' };
    pins[17] = { label: 'Scanner RX', colour: 'scan' };
  }
  const rows = keypad ? [13, 14, 27, 26] : [];
  const cols = keypad ? [25, 33, 32, 23] : [];
  rows.forEach((p, i) => { pins[p] = { label: `Keypad R${i + 1} (pin ${i + 1})`, colour: 'row' }; });
  cols.forEach((p, i) => { pins[p] = { label: `Keypad C${i + 1} (pin ${i + 5})`, colour: 'col' }; });
  pins[4] = { label: 'RL1 relay IN (pump)', colour: 'relay' };
  pins[18] = { label: 'KG gun relay 21-24', colour: 'gun' };
  pins[5] = { label: 'KF float relay 21-24', colour: 'float' };
  if (safety) pins[19] = { label: 'KS safety relay 21-24', colour: 'safety' };
  return { title: 'HP washer box', relays: [4], rows, cols, busyPin: null, readyPin: null, lcd: true, scanner, pins };
}

export interface HpConfig {
  gun_closed_on_press: boolean; float_closed_when_ok: boolean;
  safety_enabled: boolean; safety_closed_when_ok: boolean; min_off_s: number;
}
export const HP_DEFAULTS: HpConfig = {
  gun_closed_on_press: true, float_closed_when_ok: true, safety_enabled: false, safety_closed_when_ok: true, min_off_s: 2,
};
export const hpConfig = (raw: unknown): HpConfig => ({ ...HP_DEFAULTS, ...((raw && typeof raw === 'object') ? raw as Partial<HpConfig> : {}) });

export const resistorCount = (plan: BoxPlan) => Object.values(plan.pins).filter(u => u.pullup === 'resistor').length;
export const optoPullups = (plan: BoxPlan) => Object.values(plan.pins).filter(u => u.pullup === 'opto').length;

/** Board header, top to bottom, chip side up, USB at the bottom (38-pin ESP32-DEV). [label, gpio] */
export const HEADER_LEFT: [string, number | null][] = [
  ['3V3', null], ['EN', null], ['SP', 36], ['SN', 39], ['G34', 34], ['G35', 35], ['G32', 32], ['G33', 33], ['G25', 25],
  ['G26', 26], ['G27', 27], ['G14', 14], ['G12', 12], ['GND', null], ['G13', 13], ['SD2', null], ['SD3', null], ['CMD', null], ['V5', null],
];
export const HEADER_RIGHT: [string, number | null][] = [
  ['GND', null], ['G23', 23], ['G22', 22], ['TXD', null], ['RXD', null], ['G21', 21], ['GND', null], ['G19', 19], ['G18', 18],
  ['G5', 5], ['G17', 17], ['G16', 16], ['G4', 4], ['G0', 0], ['G2', 2], ['G15', 15], ['SD1', null], ['SD0', null], ['CLK', null],
];
export const pinName = (gpio: number) => (gpio === 36 ? 'SP (GPIO 36)' : gpio === 39 ? 'SN (GPIO 39)' : `GPIO ${gpio}`);
