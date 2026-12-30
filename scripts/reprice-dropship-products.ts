/**
 * Reprice published dropship products from live supplier cost + live shipping + owner-directed margin.
 *
 * Usage:
 *   npx tsx scripts/reprice-dropship-products.ts          # dry run
 *   npx tsx scripts/reprice-dropship-products.ts --write  # update Neon/Payload rows
 *
 * CJ cost/freight is refreshed live. EPROLO cost/freight is also refreshed live when credentials exist.
 * No secrets are printed.
 */
import 'dotenv/config'
import { config } from 'dotenv'
config({ path: '.env.local', override: true })

import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Client } from 'pg'
import { eproloGet } from '../src/lib/suppliers/eprolo'

const WRITE = process.argv.includes('--write')
const arg = (name: string, dflt: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : dflt
}
const LIMIT = Number(arg('limit', '0')) || 0
const OFFSET = Number(arg('offset', '0')) || 0
const ONLY_SLUGS = String(arg('slug', '')).split(',').filter(Boolean)
const CJ_BASE = 'https://developers.cjdropshipping.com/api2.0/v1'
const USD_CAD = Number(process.env.REPRICE_USD_CAD ?? 1.38)
const MAX_FAST_DAYS = Number(process.env.REPRICE_MAX_FAST_DAYS ?? 12)

const LOW_TIER_THRESHOLD_CENTS = Number(process.env.REPRICE_LOW_THRESHOLD_CENTS ?? 2500)
const HIGH_TIER_THRESHOLD_CENTS = Number(process.env.REPRICE_HIGH_THRESHOLD_CENTS ?? 5000)
const LOW_MARGIN_CENTS = Number(process.env.REPRICE_LOW_MARGIN_CENTS ?? 2500)
const MID_MARGIN_CENTS = Number(process.env.REPRICE_MID_MARGIN_CENTS ?? 3000)
const HIGH_MARGIN_CENTS = Number(process.env.REPRICE_HIGH_MARGIN_CENTS ?? 5000)
const PAYMENT_RATE = Number(process.env.REPRICE_PAYMENT_RATE ?? 0.0349)
const PAYMENT_FIXED_CENTS = Number(process.env.REPRICE_PAYMENT_FIXED_CENTS ?? 49)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()
const num = (value: unknown) => {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : 0
}
const centsFromDollars = (value: unknown) => {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null
}

let cjToken: string | null = null
async function getCjToken() {
  if (cjToken) return cjToken
  const r = await fetch(`${CJ_BASE}/authentication/getAccessToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: process.env.CJDROPSHIPPING_API_KEY }),
  })
  const j: any = await r.json()
  if (!j?.result || !j?.data?.accessToken) throw new Error(`CJ auth failed: ${j?.message ?? r.status}`)
  cjToken = j.data.accessToken
  return cjToken
}

async function cj(path: string, init?: RequestInit) {
  let lastError: any = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${CJ_BASE}${path}`, {
        ...init,
        headers: {
          'CJ-Access-Token': (await getCjToken()) as string,
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
      })
      const j: any = await res.json()
      if (j?.code === 200 && j?.result !== false) {
        await sleep(1050)
        return j.data
      }
      if (j?.code === 1600001) {
        cjToken = null
        await sleep(1200)
        continue
      }
      if (j?.code === 16900500) throw new Error('CJ daily API points exhausted')
      lastError = new Error(`CJ ${path} -> ${j?.code ?? res.status} ${j?.message ?? ''}`)
      if (!/frequency|too many|rate|limit/i.test(j?.message ?? '')) break
      await sleep(2200)
    } catch (e: any) {
      lastError = e
      if (/daily API points/.test(String(e?.message))) break
      await sleep(1200)
    }
  }
  throw lastError ?? new Error(`CJ ${path} failed`)
}

function inventoryUnits(row: any) {
  return Math.max(
    num(row?.totalInventory),
    num(row?.totalInventoryNum),
    num(row?.cjInventory) + num(row?.factoryInventory),
    num(row?.cjInventoryNum) + num(row?.factoryInventoryNum),
  )
}

function chooseOrigin(entries: any[], destination: 'US' | 'CA') {
  const positive = (entries ?? [])
    .map((entry) => ({ country: String(entry?.countryCode ?? '').toUpperCase(), units: inventoryUnits(entry) }))
    .filter((entry) => entry.country && entry.units > 0)
  if (!positive.length) return null
  const preferred = destination === 'CA' ? ['CA', 'US', 'CN'] : ['US', 'CN', 'CA']
  for (const country of preferred) if (positive.some((entry) => entry.country === country)) return country
  return positive[0].country
}

function parseMaxDays(value: unknown) {
  const nums = String(value ?? '').match(/\d+/g)?.map(Number) ?? []
  return nums.length ? Math.max(...nums) : 999
}

function normalizeCjFreight(rows: any[]) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const logisticCents = centsFromDollars(row?.logisticPrice)
      const totalCents = centsFromDollars(row?.totalPostageFee)
      const costUsdCents = Math.max(logisticCents ?? -1, totalCents ?? -1)
      return {
        service: row?.logisticName ?? row?.logisticsName ?? null,
        costUsdCents: costUsdCents >= 0 ? costUsdCents : null,
        etaMinDays: parseMaxDays(String(row?.logisticAging ?? row?.aging ?? '').split('-')[0]),
        etaMaxDays: parseMaxDays(row?.logisticAging ?? row?.aging),
        aging: row?.logisticAging ?? row?.aging ?? null,
        hasError: Boolean(row?.error || row?.errorMessage),
      }
    })
    .filter((row) => row.service && row.costUsdCents !== null && row.costUsdCents >= 0 && !row.hasError)
    .sort((a, b) => (a.costUsdCents ?? 0) - (b.costUsdCents ?? 0) || a.etaMaxDays - b.etaMaxDays)
}

function normalizeEproloFreight(rows: any[]) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      service: row?.ship_method ?? null,
      costUsdCents: centsFromDollars(row?.cost),
      etaMinDays: parseMaxDays(String(row?.shiptime ?? '').split('-')[0]),
      etaMaxDays: parseMaxDays(row?.shiptime),
      aging: row?.shiptime ?? null,
      hasError: false,
    }))
    .filter((row) => row.service && row.costUsdCents !== null && row.costUsdCents >= 0 && !/battery|partial/i.test(row.service))
    .sort((a, b) => (a.costUsdCents ?? 0) - (b.costUsdCents ?? 0) || a.etaMaxDays - b.etaMaxDays)
}

function pickCheapFast<T extends { costUsdCents: number | null; etaMaxDays: number }>(rows: T[]) {
  const fast = rows.filter((row) => row.etaMaxDays <= MAX_FAST_DAYS)
  const picked = (fast.length ? fast : rows)[0] ?? null
  return picked ? { ...picked, slowFallback: !fast.length } : null
}

function targetMarginCents(landedCents: number) {
  if (landedCents >= HIGH_TIER_THRESHOLD_CENTS) return HIGH_MARGIN_CENTS
  if (landedCents >= LOW_TIER_THRESHOLD_CENTS) return MID_MARGIN_CENTS
  return LOW_MARGIN_CENTS
}

function roundUpTo99(cents: number) {
  const base = Math.floor(cents / 100) * 100 + 99
  return cents <= base ? base : base + 100
}

function calculateSalePriceCents(costCents: number, freightCents: number) {
  const landedCents = costCents + freightCents
  const marginCents = targetMarginCents(landedCents)
  const raw = (landedCents + marginCents + PAYMENT_FIXED_CENTS) / (1 - PAYMENT_RATE)
  const totalCents = roundUpTo99(raw)
  const paymentCents = totalCents * PAYMENT_RATE + PAYMENT_FIXED_CENTS
  return {
    landedCents,
    marginCents,
    totalCents,
    estimatedNetCents: Math.round(totalCents - landedCents - paymentCents),
  }
}

function etaMinFromAging(aging: unknown, fallbackMax: number) {
  const match = String(aging ?? '').match(/\d+/)
  return match ? Number(match[0]) : Math.min(fallbackMax, 7)
}

function quoteId() {
  return randomBytes(12).toString('hex')
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL missing')
  const db = new Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()

  const productsResult = await db.query(
    `select p.id product_id,p.slug,p.name,p.cj_product_id,p.eprolo_product_id,
            v.id variant_id,v.sku,
            sp.id supplier_row_id,sp.supplier_product_id,sp.supplier_variant_id,sp.unit_cost_cents,
            s.name supplier_name
       from products p
       join product_variants v on v.product_id=p.id
       join supplier_products sp on sp.variant_id=v.id
       join suppliers s on s.id=sp.supplier_id
      where p.status='published' and p.product_type='physical' and v.status='active'
      order by p.slug`,
  )
  const filteredRows = ONLY_SLUGS.length
    ? productsResult.rows.filter((r) => ONLY_SLUGS.includes(r.slug))
    : productsResult.rows
  const rows = filteredRows.slice(OFFSET, LIMIT ? OFFSET + LIMIT : undefined)
  const variantIds = rows.map((r) => r.variant_id)
  const pricesResult = await db.query(
    `select _parent_id,currency,price_cents from product_variants_prices where _parent_id = any($1::int[])`,
    [variantIds],
  )
  const availabilityResult = await db.query(
    `select _parent_id,country,available,shipping_cost_cents,eta_min_days,eta_max_days,service_name
       from product_variants_availability where _parent_id = any($1::int[])`,
    [variantIds],
  )
  const priceBy = new Map<string, Map<string, number>>()
  for (const row of pricesResult.rows) {
    if (!priceBy.has(row._parent_id)) priceBy.set(row._parent_id, new Map())
    priceBy.get(row._parent_id)!.set(row.currency, Number(row.price_cents))
  }
  const availabilityBy = new Map<string, Map<string, any>>()
  for (const row of availabilityResult.rows) {
    if (!availabilityBy.has(row._parent_id)) availabilityBy.set(row._parent_id, new Map())
    availabilityBy.get(row._parent_id)!.set(row.country, row)
  }

  const report: any[] = []
  const errors: string[] = []

  console.log(`${WRITE ? 'WRITE' : 'DRY RUN'} — ${rows.length} published supplier variants`)

  for (const row of rows) {
    try {
      let costUsdCents: number | null = null
      let supplierVariantId = String(row.supplier_variant_id ?? '')
      const quotes: Record<'US' | 'CA', any> = { US: null, CA: null }
      const origins: Record<'US' | 'CA', string | null> = { US: null, CA: null }

      if (row.cj_product_id) {
        const pid = String(row.cj_product_id)
        const variants = await cj(`/product/variant/query?pid=${encodeURIComponent(pid)}`)
        const inventory = await cj(`/product/stock/getInventoryByPid?pid=${encodeURIComponent(pid)}`)
        const cjVariant = (variants ?? []).find((v: any) => String(v.vid) === supplierVariantId) ?? variants?.[0]
        if (!cjVariant) throw new Error('CJ variant not found')
        supplierVariantId = String(cjVariant.vid)
        costUsdCents = centsFromDollars(cjVariant.variantSellPrice)
        const invByVid = new Map((inventory?.variantInventories ?? []).map((v: any) => [String(v.vid), v.inventory ?? []]))
        const entries = invByVid.get(supplierVariantId) ?? inventory?.inventories ?? []
        for (const destination of ['US', 'CA'] as const) {
          const origin = chooseOrigin(entries, destination)
          origins[destination] = origin
          if (!origin) continue
          const freight = await cj('/logistic/freightCalculate', {
            method: 'POST',
            body: JSON.stringify({ startCountryCode: origin, endCountryCode: destination, products: [{ vid: supplierVariantId, quantity: 1 }] }),
          })
          quotes[destination] = pickCheapFast(normalizeCjFreight(freight))
        }
      } else if (row.eprolo_product_id) {
        const productId = String(row.eprolo_product_id)
        const detail: any = await eproloGet('getproduct.html', { id: productId })
        const pd = detail?.product ?? detail?.data ?? detail
        const epVariant = (pd?.variantlist ?? []).find((v: any) => String(v.id) === supplierVariantId) ?? pd?.variantlist?.[0]
        if (!epVariant) throw new Error('EPROLO variant not found')
        supplierVariantId = String(epVariant.id)
        costUsdCents = centsFromDollars(epVariant.cost)
        for (const destination of ['US', 'CA'] as const) {
          const ship: any = await eproloGet('get_product_shiping_fees.html', { productid: productId, variantId: supplierVariantId, countrycode: destination })
          const vl = ship?.data?.variantlist?.[0] ?? ship?.variantlist?.[0]
          const list = vl?.logistics_cost_list?.[0]?.cost_list ?? vl?.logistics_cost_list?.cost_list ?? []
          quotes[destination] = pickCheapFast(normalizeEproloFreight(list))
          origins[destination] = 'CN'
          await sleep(350)
        }
      } else {
        throw new Error('no CJ or EPROLO product id')
      }

      if (!costUsdCents) throw new Error('supplier cost missing')
      if (!quotes.US || !quotes.CA) {
        report.push({
          slug: row.slug,
          supplier: row.supplier_name,
          skipped: true,
          reason: `missing freight quote ${!quotes.US ? 'US' : ''}${!quotes.US && !quotes.CA ? '+' : ''}${!quotes.CA ? 'CA' : ''}`,
        })
        continue
      }

      const usPricing = calculateSalePriceCents(costUsdCents, quotes.US.costUsdCents)
      const caPricingUsd = calculateSalePriceCents(costUsdCents, quotes.CA.costUsdCents)
      const caShipCadCents = Math.round(quotes.CA.costUsdCents * USD_CAD)
      const caTotalCadCents = roundUpTo99(caPricingUsd.totalCents * USD_CAD)
      const usBaseCents = usPricing.totalCents - quotes.US.costUsdCents
      const caBaseCents = caTotalCadCents - caShipCadCents
      const oldUsBase = priceBy.get(row.variant_id)?.get('usd') ?? null
      const oldCaBase = priceBy.get(row.variant_id)?.get('cad') ?? null
      const oldUsShip = Number(availabilityBy.get(row.variant_id)?.get('US')?.shipping_cost_cents ?? 0)
      const oldTotal = oldUsBase === null ? null : oldUsBase + oldUsShip

      report.push({
        slug: row.slug,
        supplier: row.supplier_name,
        supplierVariantId,
        costUsdCents,
        origins,
        quotes,
        oldUsBaseCents: oldUsBase,
        oldCaBaseCents: oldCaBase,
        oldUsDisplayedTotalCents: oldTotal,
        usBaseCents,
        caBaseCents,
        usDisplayedTotalCents: usPricing.totalCents,
        caDisplayedTotalCents: caTotalCadCents,
        usShippingCents: quotes.US.costUsdCents,
        caShippingCadCents: caShipCadCents,
        usMarginTargetCents: usPricing.marginCents,
        caMarginTargetCents: caPricingUsd.marginCents,
        estimatedUsNetCents: usPricing.estimatedNetCents,
        slowFallback: quotes.US.slowFallback || quotes.CA.slowFallback,
        skipped: false,
      })

      if (WRITE) {
        await db.query('begin')
        try {
          await db.query(
            `update product_variants_prices set price_cents=$1 where _parent_id=$2 and currency='usd'`,
            [usBaseCents, row.variant_id],
          )
          await db.query(
            `update product_variants_prices set price_cents=$1 where _parent_id=$2 and currency='cad'`,
            [caBaseCents, row.variant_id],
          )
          for (const destination of ['US', 'CA'] as const) {
            const quote = quotes[destination]
            const shippingCents = destination === 'CA' ? Math.round(quote.costUsdCents * USD_CAD) : quote.costUsdCents
            await db.query(
              `update product_variants_availability
                  set shipping_cost_cents=$1,eta_min_days=$2,eta_max_days=$3,service_name=$4
                where _parent_id=$5 and country=$6`,
              [shippingCents, etaMinFromAging(quote.aging, quote.etaMaxDays), quote.etaMaxDays, quote.service, row.variant_id, destination],
            )
            const existingQuote = await db.query(
              `select id from supplier_products_shipping_quotes where _parent_id=$1 and destination_country=$2 limit 1`,
              [row.supplier_row_id, destination],
            )
            if (existingQuote.rows[0]) {
              await db.query(
                `update supplier_products_shipping_quotes
                    set cost_cents=$1,origin_country=$2,service_name=$3,eta_min_days=$4,eta_max_days=$5,quoted_at=$6
                  where id=$7`,
                [quote.costUsdCents, origins[destination], quote.service, etaMinFromAging(quote.aging, quote.etaMaxDays), quote.etaMaxDays, nowIso(), existingQuote.rows[0].id],
              )
            } else {
              const order = destination === 'US' ? 1 : 2
              await db.query(
                `insert into supplier_products_shipping_quotes
                  (_order,_parent_id,id,destination_country,cost_cents,origin_country,service_name,eta_min_days,eta_max_days,quoted_at)
                 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                [order, row.supplier_row_id, quoteId(), destination, quote.costUsdCents, origins[destination], quote.service, etaMinFromAging(quote.aging, quote.etaMaxDays), quote.etaMaxDays, nowIso()],
              )
            }
          }
          await db.query(
            `update supplier_products
                set unit_cost_cents=$1,supplier_variant_id=$2,last_cost_sync_at=$3,sync_status='ok',sync_error=null,updated_at=$3
              where id=$4`,
            [costUsdCents, supplierVariantId, nowIso(), row.supplier_row_id],
          )
          await db.query('commit')
        } catch (error) {
          await db.query('rollback')
          throw error
        }
      }
      console.log(`${WRITE ? 'UPDATED' : 'CHECKED'} ${row.slug} | cost $${(costUsdCents / 100).toFixed(2)} | US ship $${(quotes.US.costUsdCents / 100).toFixed(2)} ${quotes.US.aging ?? ''} | total $${(usPricing.totalCents / 100).toFixed(2)} | net ~$${(usPricing.estimatedNetCents / 100).toFixed(2)}`)
    } catch (error: any) {
      errors.push(`${row.slug}: ${error?.message ?? String(error)}`)
      report.push({ slug: row.slug, supplier: row.supplier_name, skipped: true, reason: error?.message ?? String(error) })
    }
  }

  const changed = report.filter((r) => !r.skipped && r.oldUsDisplayedTotalCents !== r.usDisplayedTotalCents)
  const increases = changed.filter((r) => r.usDisplayedTotalCents > (r.oldUsDisplayedTotalCents ?? 0))
  const decreases = changed.filter((r) => r.usDisplayedTotalCents < (r.oldUsDisplayedTotalCents ?? 0))
  const summary = {
    generatedAt: nowIso(),
    write: WRITE,
    products: rows.length,
    checked: report.filter((r) => !r.skipped).length,
    skipped: report.filter((r) => r.skipped).length,
    changed: changed.length,
    increases: increases.length,
    decreases: decreases.length,
    slowFallback: report.filter((r) => !r.skipped && r.slowFallback).length,
    errors,
    marginRulesCents: {
      low: LOW_MARGIN_CENTS,
      mid: MID_MARGIN_CENTS,
      high: HIGH_MARGIN_CENTS,
      lowTierThreshold: LOW_TIER_THRESHOLD_CENTS,
      highTierThreshold: HIGH_TIER_THRESHOLD_CENTS,
      paymentRate: PAYMENT_RATE,
      paymentFixed: PAYMENT_FIXED_CENTS,
      usdCad: USD_CAD,
      maxFastDays: MAX_FAST_DAYS,
    },
  }
  const outDir = path.resolve('data/pricing')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(path.join(outDir, 'latest-repricing-report.json'), JSON.stringify({ ...summary, rows: report }, null, 2))
  console.log('SUMMARY', JSON.stringify(summary, null, 2))
  console.log('Report: data/pricing/latest-repricing-report.json')

  await db.end()
  if (errors.length) process.exitCode = 1
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
