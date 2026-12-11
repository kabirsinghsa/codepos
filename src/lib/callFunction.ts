/** Calls a Supabase Edge Function and always returns its JSON body, even for 4xx/5xx replies. */
export async function callFunction<T = any>(name: string, body: unknown): Promise<{ ok: boolean; status: number; data: T }> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'No internet connection. Please try again.' } as any };
  }
}

/** Codes bought online on this phone, newest first (kept only on this device). */
export interface SavedOrder { order: string; token: string; code?: string; wash?: string; bay?: number; site?: string; at: number }
const KEY = 'ges_my_orders';
export function savedOrders(): SavedOrder[] {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}
export function saveOrder(o: SavedOrder) {
  try {
    const list = savedOrders().filter(x => x.order !== o.order);
    list.unshift(o);
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20)));
  } catch { /* ignore */ }
}
