import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { crypto } from 'https://deno.land/std@0.224.0/crypto/mod.ts'
import { encodeHex } from 'https://deno.land/std@0.224.0/encoding/hex.ts'

// Online "Buy a wash": prices are worked out here from the database, never trusted from the browser.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
}
const j = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

// PayFast signs with PHP urlencode(): spaces as "+", and ! ' ( ) * ~ encoded too
const pfEncode = (v: string) =>
  encodeURIComponent(v.trim())
    .replace(/[!'()*~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, '+')

async function md5(input: string): Promise<string> {
  const hash = await crypto.subtle.digest('MD5', new TextEncoder().encode(input))
  return encodeHex(new Uint8Array(hash))
}

const VEHICLES = ['small_medium', 'bakkie_suv', 'quantum']

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  try {
    const body = await req.json()
    const bay = Number.parseInt(String(body.bay), 10)
    if (!bay) return j({ error: 'Car wash not found' }, 400)

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    const { data: site } = await supabase.from('sites')
      .select('id, name, active, vehicle_pricing, online_sales_enabled').eq('bay_id', bay).maybeSingle()
    if (!site || site.active === false) return j({ error: 'Car wash not found' }, 404)
    if (!site.online_sales_enabled) return j({ error: 'Online buying is not switched on at this car wash.' }, 403)

    const { data: wash } = await supabase.from('site_washes')
      .select('id, name, price, price_suv, price_quantum, relay_number, active, site_id').eq('id', body.site_wash_id).maybeSingle()
    if (!wash || wash.site_id !== site.id || wash.active === false) return j({ error: 'Please choose a wash' }, 400)

    const pricingOn = site.vehicle_pricing !== false
    const vehicle = pricingOn && VEHICLES.includes(body.vehicle_type) ? body.vehicle_type : (pricingOn ? 'small_medium' : 'any')
    const washPrice = Number(!pricingOn || vehicle === 'small_medium' ? wash.price : vehicle === 'bakkie_suv' ? wash.price_suv : wash.price_quantum) || 0

    const optionIds: string[] = Array.isArray(body.option_ids) ? body.option_ids.slice(0, 10) : []
    const extraIds: string[] = Array.isArray(body.extra_ids) ? body.extra_ids.slice(0, 20) : []
    const { data: options } = optionIds.length
      ? await supabase.from('site_vehicle_options').select('id, name, relay_number').eq('site_id', site.id).eq('active', true).in('id', optionIds)
      : { data: [] as any[] }
    const { data: extras } = extraIds.length
      ? await supabase.from('wash_extras').select('id, name, price, site_id').eq('active', true).in('id', extraIds)
      : { data: [] as any[] }
    const okExtras = (extras || []).filter((e: any) => !e.site_id || e.site_id === site.id)
    const amount = Math.round((washPrice + okExtras.reduce((s: number, e: any) => s + Number(e.price || 0), 0)) * 100) / 100
    if (amount < 5) return j({ error: 'This wash has no online price yet. Please pay at the counter.' }, 400)

    const phone = String(body.customer_phone || '').replace(/[^\d+]/g, '').slice(0, 15)
    const washName = [wash.name, ...(options || []).map((o: any) => o.name)].join(' + ')

    const { data: rows } = await supabase.from('business_settings').select('key, value')
      .in('key', ['payfast_enabled', 'payfast_merchant_id', 'payfast_merchant_key', 'payfast_passphrase', 'payfast_sandbox'])
    const st: Record<string, string> = {}
    rows?.forEach((r: any) => { st[r.key] = r.value })
    if (st['payfast_enabled'] !== 'true' || !st['payfast_merchant_id'] || !st['payfast_merchant_key']) {
      return j({ error: 'Online payments are not set up yet. Please pay at the counter.' }, 503)
    }

    const { data: order, error } = await supabase.from('wash_orders').insert({
      site_id: site.id, site_wash_id: wash.id,
      option_ids: (options || []).map((o: any) => o.id), extra_ids: okExtras.map((e: any) => e.id),
      vehicle_type: vehicle, wash_name: washName, amount, customer_phone: phone || null,
    }).select('id, access_token, amount').single()
    if (error || !order) { console.error('order insert', error); return j({ error: 'Could not create the order' }, 500) }

    const appUrl = (Deno.env.get('APP_URL') || req.headers.get('origin') || 'https://codepos.vercel.app').replace(/\/$/, '')
    const cell = /^0\d{9}$/.test(phone) ? phone : ''
    // Field order matters for the PayFast signature
    const pf: Record<string, string> = {
      merchant_id: st['payfast_merchant_id'].trim(),
      merchant_key: st['payfast_merchant_key'].trim(),
      return_url: `${appUrl}/buy/done?order=${order.id}&t=${order.access_token}`,
      cancel_url: `${appUrl}/buy/${bay}?cancelled=1`,
      notify_url: `${Deno.env.get('SUPABASE_URL')}/functions/v1/payfast-itn`,
      cell_number: cell,
      m_payment_id: order.id,
      amount: Number(order.amount).toFixed(2),
      item_name: `Car wash - ${site.name}`.slice(0, 100),
      item_description: washName.slice(0, 255),
      custom_str1: 'wash',
    }
    const params = Object.entries(pf).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${pfEncode(v)}`).join('&')
    const pass = (st['payfast_passphrase'] || '').trim()
    const signature = await md5(pass ? `${params}&passphrase=${pfEncode(pass)}` : params)
    const payfast_data: Record<string, string> = {}
    Object.entries(pf).forEach(([k, v]) => { if (v !== '') payfast_data[k] = v })
    payfast_data.signature = signature

    return j({
      order_id: order.id,
      payfast_url: st['payfast_sandbox'] === 'true' ? 'https://sandbox.payfast.co.za/eng/process' : 'https://www.payfast.co.za/eng/process',
      payfast_data,
    })
  } catch (err) {
    console.error(err)
    return j({ error: 'Invalid request' }, 400)
  }
})
