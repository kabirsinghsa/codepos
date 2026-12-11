import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { crypto } from 'https://deno.land/std@0.224.0/crypto/mod.ts'
import { encodeHex } from 'https://deno.land/std@0.224.0/encoding/hex.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// PayFast signs with PHP urlencode(): spaces as "+", and ! ' ( ) * ~ encoded too
const pfEncode = (v: string) =>
  encodeURIComponent(v.trim())
    .replace(/[!'()*~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, '+')

async function md5(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const hashBuffer = await crypto.subtle.digest('MD5', data)
  return encodeHex(new Uint8Array(hashBuffer))
}

// ---- Online wash orders (custom_str1 = 'wash') ----
const RELAY_TYPE = ['basic', 'standard', 'premium', 'ultimate']

async function uniqueCode(supabase: any, siteId: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const code = String(Math.floor(100000 + Math.random() * 900000))
    const { data } = await supabase.from('wash_codes').select('id').eq('code', code).eq('site_id', siteId)
      .gt('expires_at', new Date().toISOString()).limit(1)
    if (!data || data.length === 0) return code
  }
  return String(Math.floor(100000 + Math.random() * 900000))
}

/** WhatsApp Cloud API (optional). Needs secrets WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID and an approved
 *  template (default name "wash_code", body with 3 values: code, wash, site). */
async function sendWhatsApp(phone: string, code: string, washName: string, siteName: string): Promise<string> {
  const token = Deno.env.get('WHATSAPP_TOKEN'), phoneId = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID')
  if (!token || !phoneId) return 'not_configured'
  let to = phone.replace(/[^\d]/g, '')
  if (to.startsWith('0') && to.length === 10) to = '27' + to.slice(1)
  if (to.length < 10) return 'bad_number'
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to, type: 'template',
        template: {
          name: Deno.env.get('WHATSAPP_TEMPLATE') || 'wash_code',
          language: { code: Deno.env.get('WHATSAPP_TEMPLATE_LANG') || 'en' },
          components: [{ type: 'body', parameters: [code, washName, siteName].map(t => ({ type: 'text', text: t.slice(0, 60) })) }],
        },
      }),
    })
    return r.ok ? 'sent' : `error_${r.status}`
  } catch {
    return 'error'
  }
}

async function handleWashOrder(supabase: any, orderId: string, paymentStatus: string, amountGross: string, pfPaymentId: string) {
  const { data: order } = await supabase.from('wash_orders').select('*').eq('id', orderId).maybeSingle()
  if (!order) return new Response('ORDER_NOT_FOUND', { status: 404 })
  if (!amountGross || Math.abs(Number(amountGross) - Number(order.amount)) > 0.01) {
    console.error('Wash order amount mismatch', { expected: order.amount, received: amountGross })
    return new Response('AMOUNT_MISMATCH', { status: 400 })
  }
  if (paymentStatus !== 'COMPLETE') {
    if (order.payment_status !== 'paid') {
      await supabase.from('wash_orders').update({ payment_status: paymentStatus === 'CANCELLED' ? 'cancelled' : 'failed', payfast_payment_id: pfPaymentId || null }).eq('id', orderId)
    }
    return new Response('OK', { status: 200 })
  }
  if (order.payment_status === 'paid' && order.code) return new Response('OK', { status: 200 })   // PayFast retry

  const [{ data: wash }, { data: options }, { data: extras }, { data: site }, { data: days }] = await Promise.all([
    supabase.from('site_washes').select('id, name, relay_number').eq('id', order.site_wash_id).maybeSingle(),
    order.option_ids?.length ? supabase.from('site_vehicle_options').select('name, relay_number').in('id', order.option_ids) : Promise.resolve({ data: [] }),
    order.extra_ids?.length ? supabase.from('wash_extras').select('name, price').in('id', order.extra_ids) : Promise.resolve({ data: [] }),
    supabase.from('sites').select('name').eq('id', order.site_id).maybeSingle(),
    supabase.from('business_settings').select('value').eq('key', 'online_code_days').maybeSingle(),
  ])
  const relay = wash?.relay_number || 1
  const expires = new Date()
  expires.setDate(expires.getDate() + (Number(days?.value) || 30))
  const code = await uniqueCode(supabase, order.site_id)
  const { data: wc, error } = await supabase.from('wash_codes').insert({
    code,
    wash_type: RELAY_TYPE[relay - 1] ?? 'basic',
    customer_phone: order.customer_phone || '',
    price: order.amount,
    expires_at: expires.toISOString(),
    plc_input: relay,
    site_wash_id: wash?.id ?? null,
    wash_name: order.wash_name,
    relay_number: relay,
    relays: Array.from(new Set([relay, ...(options || []).map((o: any) => o.relay_number)])),
    option_names: (options || []).map((o: any) => o.name),
    total_washes: 1,
    washes_used: 0,
    vehicle_type: order.vehicle_type || 'any',
    selected_extras: (extras || []).map((e: any) => ({ name: e.name, price: e.price })),
    site_id: order.site_id,
  }).select('id').single()
  if (error || !wc) { console.error('wash code insert', error); return new Response('CODE_CREATE_FAILED', { status: 500 }) }

  const whatsapp = order.customer_phone ? await sendWhatsApp(order.customer_phone, code, order.wash_name || 'Car wash', site?.name || '') : 'no_phone'
  await supabase.from('wash_orders').update({
    payment_status: 'paid', paid_at: new Date().toISOString(), payfast_payment_id: pfPaymentId || null,
    wash_code_id: wc.id, code, whatsapp_status: whatsapp,
  }).eq('id', orderId)
  console.log('Wash order paid', { orderId, code, whatsapp })
  return new Response('OK', { status: 200 })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    const body = await req.text()
    const params = new URLSearchParams(body)
    const pfData: Record<string, string> = {}
    params.forEach((value, key) => { pfData[key] = value })

    console.log('PayFast ITN received:', JSON.stringify(pfData))

    const orderId = pfData['m_payment_id']
    const paymentStatus = pfData['payment_status']
    const pfPaymentId = pfData['pf_payment_id']
    const amountGross = pfData['amount_gross']

    if (!orderId) {
      console.error('No m_payment_id in ITN')
      return new Response('NO_ORDER_ID', { status: 400 })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    // Get PayFast settings for signature verification
    const { data: settings } = await supabase
      .from('business_settings')
      .select('key, value')
      .in('key', ['payfast_merchant_id', 'payfast_passphrase', 'payfast_sandbox'])

    const settingsMap: Record<string, string> = {}
    settings?.forEach((s: any) => { settingsMap[s.key] = s.value })

    // Verify signature
    // Payment must be for OUR merchant account
    if (settingsMap['payfast_merchant_id'] && pfData['merchant_id'] && pfData['merchant_id'] !== settingsMap['payfast_merchant_id'].trim()) {
      console.error('Merchant ID mismatch')
      return new Response('MERCHANT_MISMATCH', { status: 400 })
    }

    const passphrase = (settingsMap['payfast_passphrase'] || '').trim()
    const receivedSignature = pfData['signature']

    const signatureParams = Object.entries(pfData)
      .filter(([k]) => k !== 'signature')
      .map(([k, v]) => `${k}=${pfEncode(v)}`)
      .join('&')

    const signatureInput = passphrase
      ? `${signatureParams}&passphrase=${pfEncode(passphrase)}`
      : signatureParams

    const calculatedSignature = await md5(signatureInput)

    if (calculatedSignature !== receivedSignature) {
      console.error('Signature mismatch:', { calculated: calculatedSignature, received: receivedSignature })
      return new Response('SIGNATURE_MISMATCH', { status: 400 })
    }

    // Verify with PayFast server
    const sandbox = settingsMap['payfast_sandbox'] === 'true'
    const pfHost = sandbox ? 'sandbox.payfast.co.za' : 'www.payfast.co.za'

    try {
      const verifyResponse = await fetch(`https://${pfHost}/eng/query/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body,
      })
      const verifyResult = await verifyResponse.text()
      if (verifyResult !== 'VALID') {
        console.error('PayFast server validation failed:', verifyResult)
        return new Response('VALIDATION_FAILED', { status: 400 })
      }
    } catch (verifyErr) {
      console.error('PayFast validation request failed:', verifyErr)
      // Fail closed: PayFast retries the ITN, so a temporary error is safe
      return new Response('VALIDATION_UNAVAILABLE', { status: 503 })
    }

    if (pfData['custom_str1'] === 'wash') {
      return await handleWashOrder(supabase, orderId, paymentStatus, amountGross, pfPaymentId)
    }

    // Fetch the order
    const { data: order, error: orderError } = await supabase
      .from('package_orders')
      .select('*')
      .eq('id', orderId)
      .single()

    if (orderError || !order) {
      console.error('Order not found:', orderId)
      return new Response('ORDER_NOT_FOUND', { status: 404 })
    }

    // Verify amount matches
    if (!amountGross || Math.abs(Number(amountGross) - Number(order.amount)) > 0.01) {
      console.error('Amount mismatch:', { expected: order.amount, received: amountGross })
      return new Response('AMOUNT_MISMATCH', { status: 400 })
    }

    if (paymentStatus === 'COMPLETE') {
      if (order.payment_status === 'activated') {
        return new Response('OK', { status: 200 })
      }

      const startDate = new Date()
      const endDate = new Date()
      endDate.setDate(endDate.getDate() + (order.duration_days || 30))

      const { data: pkg, error: pkgError } = await supabase
        .from('wash_packages')
        .insert({
          vehicle_reg: order.vehicle_reg,
          vehicle_make: order.vehicle_make || '',
          vehicle_colour: order.vehicle_colour || '',
          customer_phone: order.customer_phone || '',
          wash_type: order.package_type || 'ultimate_exterior',
          price: order.amount || 0,
          start_date: startDate.toISOString(),
          end_date: endDate.toISOString(),
          site_id: order.site_id || null,
          active: true,
        })
        .select()
        .single()

      if (pkgError) {
        console.error('Package creation error:', pkgError)
        return new Response('PACKAGE_CREATE_FAILED', { status: 500 })
      }

      await supabase
        .from('package_orders')
        .update({
          payment_status: 'activated',
          package_id: pkg.id,
          payfast_payment_id: pfPaymentId || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', orderId)

      console.log('Package activated:', { orderId, packageId: pkg.id })
    } else if (paymentStatus === 'CANCELLED') {
      await supabase
        .from('package_orders')
        .update({
          payment_status: 'cancelled',
          payfast_payment_id: pfPaymentId || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', orderId)
    } else {
      await supabase
        .from('package_orders')
        .update({
          payment_status: 'paid',
          payfast_payment_id: pfPaymentId || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', orderId)
    }

    return new Response('OK', { status: 200 })
  } catch (err) {
    console.error('ITN Error:', err)
    return new Response('ERROR', { status: 500 })
  }
})
