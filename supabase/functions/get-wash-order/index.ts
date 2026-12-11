import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// The buyer's page asks for its order with the secret access token from the PayFast return link.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
}
const j = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  try {
    const { order, token } = await req.json()
    if (!UUID.test(String(order)) || !UUID.test(String(token))) return j({ error: 'Order not found' }, 404)
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: o } = await supabase.from('wash_orders')
      .select('id, access_token, payment_status, code, wash_name, amount, created_at, wash_code_id, site_id').eq('id', order).maybeSingle()
    if (!o || o.access_token !== token) return j({ error: 'Order not found' }, 404)
    const { data: site } = await supabase.from('sites').select('name, bay_id, phone_start_enabled').eq('id', o.site_id).maybeSingle()
    let expires_at: string | null = null, used = false
    if (o.wash_code_id) {
      const { data: c } = await supabase.from('wash_codes').select('expires_at, used').eq('id', o.wash_code_id).maybeSingle()
      expires_at = c?.expires_at ?? null; used = !!c?.used
    }
    return j({
      status: o.payment_status, code: o.payment_status === 'paid' ? o.code : null, wash_name: o.wash_name,
      amount: o.amount, created_at: o.created_at, expires_at, used,
      site_name: site?.name ?? '', bay: site?.bay_id ?? null, phone_start: !!site?.phone_start_enabled,
    })
  } catch {
    return j({ error: 'Invalid request' }, 400)
  }
})
