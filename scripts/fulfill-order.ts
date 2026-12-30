/**
 * Forward a PAID order to its supplier for fulfilment.
 * Usage: npx tsx scripts/fulfill-order.ts <orderNumber>
 *        npx tsx scripts/fulfill-order.ts <orderNumber> --dry
 *
 * Resolves each order item -> variant -> supplier-products mapping,
 * then calls the supplier order API (CJ createOrderV2 supported).
 * EPROLO items are reported for manual placement until their order
 * flow is validated with a real test order.
 */
import 'dotenv/config'
import { config } from 'dotenv'
config({ path: '.env.local', override: true })
import { getPayload } from 'payload'

const B = 'https://developers.cjdropshipping.com/api2.0/v1'
const DRY = process.argv.includes('--dry')
const orderNumber = process.argv.find((a) => /^GPS-/.test(a) || /^\d+$/.test(a))

let token: string | null = null
async function cjToken() {
  if (!token) {
    const r = await fetch(`${B}/authentication/getAccessToken`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: process.env.CJDROPSHIPPING_API_KEY }),
    })
    token = (await r.json())?.data?.accessToken
  }
  return token!
}
async function cj(path: string, body?: any) {
  const res = await fetch(`${B}${path}`, {
    method: 'POST',
    headers: { 'CJ-Access-Token': await cjToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return res.json() as Promise<any>
}
async function cjGet(path: string) {
  const res = await fetch(`${B}${path}`, {
    headers: { 'CJ-Access-Token': await cjToken() },
  })
  return res.json() as Promise<any>
}

async function main() {
  if (!orderNumber) { console.error('usage: npx tsx scripts/fulfill-order.ts <orderNumber|orderId> [--dry]'); process.exit(1) }
  const { default: cfg } = await import('../src/payload.config')
  const payload = await getPayload({ config: cfg })

  const found = await payload.find({
    collection: 'orders',
    where: { or: [{ orderNumber: { equals: orderNumber } }, { id: { equals: Number(orderNumber) || -1 } }] },
    limit: 1, depth: 0, overrideAccess: true,
  })
  const order: any = found.docs[0]
  if (!order) { console.error('order not found:', orderNumber); process.exit(1) }
  if (order.status !== 'paid') { console.error(`order ${order.orderNumber} is '${order.status}' — only forward PAID orders`); process.exit(1) }
  if (order.supplierOrderId) { console.error('already forwarded:', order.supplierOrderId); process.exit(1) }

  // resolve supplier mappings per item
  const cjItems: {
    pid: string
    vid: string
    quantity: number
    logisticName?: string
    liveStock?: Record<string, number>
  }[] = []
  const eproloItems: { sku?: string; name: string; qty: number }[] = []
  const manualItems: string[] = []
  for (const item of order.items ?? []) {
    const variantId = typeof item.variant === 'object' ? item.variant?.id : item.variant
    const sp = await payload.find({
      collection: 'supplier-products',
      where: { variant: { equals: variantId } },
      limit: 1, depth: 2, overrideAccess: true,
    })
    const mapping: any = sp.docs[0]
    if (!mapping?.supplierVariantId) { manualItems.push(`${item.name} (no supplier vid)`); continue }
    const supplierCode = typeof mapping.supplier === 'object'
      ? (mapping.supplier?.code ?? mapping.supplier?.providerType)
      : null
    if (supplierCode === 'eprolo') {
      eproloItems.push({ sku: mapping.supplierSku, name: item.name, qty: item.quantity ?? 1 })
      continue
    }
    if (supplierCode !== 'cjdropshipping') {
      manualItems.push(`${item.name} (unsupported supplier ${supplierCode ?? 'unknown'})`)
      continue
    }
    // pick logistic name from variant availability for destination country
    const variant = typeof item.variant === 'object'
      ? item.variant
      : await payload.findByID({ collection: 'product-variants', id: variantId, depth: 0, overrideAccess: true }).catch(() => null)
    const destCountry = order.shippingAddress?.country === 'Canada' ? 'CA' : 'US'
    const avail = (variant?.availability ?? []).find((a: any) => a.country === destCountry)
    cjItems.push({
      pid: String(mapping.supplierProductId),
      vid: String(mapping.supplierVariantId),
      quantity: item.quantity ?? 1,
      logisticName: avail?.serviceName,
    })
  }

  console.log(`Order ${order.orderNumber} — ${cjItems.length} CJ item(s), ${manualItems.length} manual`)
  manualItems.forEach((m) => console.log('  manual:', m))

  if (!cjItems.length) { console.log('nothing to forward to CJ') }
  if (!cjItems.length && !eproloItems.length) process.exit(0)

  const dest = order.shippingAddress?.country === 'Canada' ? 'CA' : 'US'
  let logisticName: string | undefined
  let fromCountryCode = 'CN'
  if (cjItems.length) {
    const products = cjItems.map((i) => ({ vid: i.vid, quantity: i.quantity }))
    for (const item of cjItems) {
      const inv = await cjGet(`/product/stock/getInventoryByPid?pid=${encodeURIComponent(item.pid)}`)
      if (inv?.code !== 200 || !inv?.data) {
        console.error(`CJ inventory lookup failed for ${item.pid}: ${inv?.message ?? inv?.code ?? 'empty response'} — not forwarding`)
        process.exit(1)
      }
      const variantInv = (inv.data.variantInventories ?? []).find((v: any) => String(v.vid) === item.vid)
      const stockRows = variantInv?.inventory ?? inv.data.inventories ?? []
      item.liveStock = {}
      for (const row of stockRows) {
        const country = String(row.countryCode ?? '').toUpperCase()
        if (!country) continue
        const total = Number(row.totalInventory ?? row.totalInventoryNum ?? 0) || Number(row.cjInventory ?? 0) + Number(row.factoryInventory ?? 0)
        item.liveStock[country] = (item.liveStock[country] ?? 0) + (Number.isFinite(total) ? total : 0)
      }
    }
    const originPreference = [...new Set([dest, 'CN', 'US'])]
    const sharedOrigin = originPreference.find((origin) =>
      cjItems.every((item) => Number(item.liveStock?.[origin] ?? 0) >= item.quantity),
    )
    if (!sharedOrigin) {
      console.error('CJ items do not share one sufficiently stocked warehouse country — not forwarding automatically')
      console.error('stock by item:', cjItems.map((i) => ({ vid: i.vid, quantity: i.quantity, stock: i.liveStock })))
      process.exit(1)
    }
    fromCountryCode = sharedOrigin

    const freightRes = await cj('/logistic/freightCalculate', {
      startCountryCode: fromCountryCode,
      endCountryCode: dest,
      products,
    })
    const freightList = Array.isArray(freightRes?.data)
      ? freightRes.data
      : (freightRes?.data?.logisticPriceList ?? freightRes?.data?.resultList ?? [])
    const freightPrice = (f: any) => Math.max(Number(f.logisticPrice ?? 0) || 0, Number(f.totalPostageFee ?? 0) || 0)
    const validFreight = (Array.isArray(freightList) ? freightList : [])
      .filter((f: any) => {
        const rawPrice = f.logisticPrice ?? f.totalPostageFee
        return (f.logisticName ?? f.logisticsName) && rawPrice !== undefined && rawPrice !== null && rawPrice !== '' && freightPrice(f) >= 0 && !f.error
      })
      .sort((a: any, b: any) => freightPrice(a) - freightPrice(b))
    const preferred = cjItems[0].logisticName
    const selected = validFreight.find((f: any) => (f.logisticName ?? f.logisticsName) === preferred) ?? validFreight[0]
    logisticName = selected?.logisticName ?? selected?.logisticsName ?? preferred
    if (!logisticName) {
      console.error('CJ returned no usable shipping service for this order — not forwarding')
      process.exit(1)
    }
    if (selected) {
      console.log(`CJ route ${fromCountryCode}->${dest}: ${logisticName} ($${freightPrice(selected).toFixed(2)}, ${selected.logisticAging ?? selected.aging ?? 'eta unknown'} days)`)
    } else {
      console.log(`CJ route ${fromCountryCode}->${dest}: fallback stored service ${logisticName}`)
    }
  }

  const body = {
    orderNumber: order.orderNumber,
    shippingCountryCode: dest,
    shippingCustomerName: order.customerName,
    shippingPhone: order.customerPhone ?? '',
    shippingAddress: order.shippingAddress?.line1 ?? '',
    shippingAddress2: order.shippingAddress?.line2 ?? '',
    shippingCity: order.shippingAddress?.city ?? '',
    shippingProvince: order.shippingAddress?.state ?? '',
    shippingZip: order.shippingAddress?.postalCode ?? '',
    shippingCountry: dest === 'CA' ? 'Canada' : 'United States',
    email: order.customerEmail,
    payType: 3,
    logisticName,
    fromCountryCode,
    products: cjItems.map((i) => ({ vid: i.vid, quantity: i.quantity })),
    remark: `GPSLane storefront order ${order.orderNumber}`,
  }

  if (DRY) {
    console.log('DRY RUN — would POST /shopping/order/createOrderV2:')
    console.log(JSON.stringify(body, null, 2))
    process.exit(0)
  }

  if (cjItems.length) {
    const res = await cj('/shopping/order/createOrderV2', body)
    console.log('CJ response:', JSON.stringify(res).slice(0, 500))
    const cjOrderId = res?.data?.orderId ?? res?.data?.orderNum
    if (!res?.result || !cjOrderId) { console.error('CJ order creation failed — do NOT retry blindly, check response above'); process.exit(1) }

    await payload.update({
      collection: 'orders', id: order.id, overrideAccess: true,
      data: { supplierOrderId: String(cjOrderId), status: 'processing' } as any,
    })
    console.log(`forwarded -> CJ order ${cjOrderId}, local order set to 'processing'`)
  }

  // EPROLO items — attempted separately, printed for verification.
  // Verify the order appears in the EPROLO dashboard before relying on this.
  for (const ep of eproloItems) {
    try {
      const { eproloPost } = await import('../src/lib/suppliers/eprolo')
      const res = await eproloPost('orders/create', {
        order_no: `${order.orderNumber}-${ep.sku ?? 'item'}`,
        product_skus: ep.sku ? [{ sku: ep.sku, quantity: ep.qty }] : [],
        consignee: {
          name: order.customerName,
          email: order.customerEmail,
          phone: order.customerPhone ?? '',
          address1: order.shippingAddress?.line1 ?? '',
          address2: order.shippingAddress?.line2 ?? '',
          city: order.shippingAddress?.city ?? '',
          province: order.shippingAddress?.state ?? '',
          zip: order.shippingAddress?.postalCode ?? '',
          country: dest === 'CA' ? 'Canada' : 'United States',
          country_code: dest,
        },
      })
      console.log(`EPROLO ${ep.name}:`, JSON.stringify(res).slice(0, 300))
    } catch (e: any) {
      console.log(`EPROLO ${ep.name} FAILED (place manually):`, e.message?.slice(0, 120))
    }
  }
  process.exit(0)
}
main().catch((e) => { console.error('FATAL', e); process.exit(1) })
