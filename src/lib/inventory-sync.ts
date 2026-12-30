import type { Payload } from 'payload'
import { eproloGet } from './suppliers/eprolo'

const CJ_BASE = 'https://developers.cjdropshipping.com/api2.0/v1'

async function cjToken(): Promise<string | null> {
  try {
    const r = await fetch(`${CJ_BASE}/authentication/getAccessToken`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: process.env.CJDROPSHIPPING_API_KEY }),
    })
    const j: any = await r.json()
    return j?.data?.accessToken ?? j?.accessToken ?? null
  } catch {
    return null
  }
}

type StockLookup = {
  total: number
  byCountry?: Partial<Record<'US' | 'CA' | 'CN', number>>
}

/**
 * Pull live stock from suppliers, refresh supplier stock metadata, and disable variant availability when OOS.
 * Safe to run on a schedule — never mutates prices.
 */
export async function syncInventory({ payload }: { payload: Payload }) {
  const products = await payload.find({
    collection: 'products', limit: 100, depth: 0,
    where: { status: { equals: 'published' } },
  })
  const token = await cjToken()
  const results = { checked: 0, oos: 0, skipped: 0, supplierRowsUpdated: 0, highPriceBlocked: 0 }
  const lookupStock = async (p: any): Promise<StockLookup | null> => {
    try {
      if (p.cjProductId && token) {
        const r = await fetch(`${CJ_BASE}/product/stock/getInventoryByPid?pid=${p.cjProductId}`, { headers: { 'CJ-Access-Token': token } })
        const j: any = await r.json()
        const inv = j?.data?.inventories ?? []
        if (!Array.isArray(inv)) return null
        const byCountry: StockLookup['byCountry'] = {}
        let total = 0
        for (const row of inv) {
          const amount = Number(row.totalInventoryNum ?? row.inventoryNum ?? 0) || 0
          const country = String(row.countryCode ?? '').toUpperCase() as 'US' | 'CA' | 'CN'
          total += amount
          if (country === 'US' || country === 'CA' || country === 'CN') {
            byCountry[country] = (byCountry[country] ?? 0) + amount
          }
        }
        return { total, byCountry }
      }
      if (p.eproloProductId) {
        const d: any = await eproloGet('getproduct.html', { id: p.eproloProductId, product_id: `gpslane-${p.eproloProductId}` })
        const pd = d?.data ?? d
        const total = (pd?.variantlist ?? []).reduce((n: number, v: any) => n + (v.inventory_quantity ?? v.inventory ?? 0), 0) || null
        return total == null ? null : { total }
      }
    } catch (error) {
      if (/no data/i.test(error instanceof Error ? error.message : String(error))) {
        return { total: 0 }
      }
      return null
    }
    return null
  }

  const docs = products.docs as any[]
  const batchSize = 5
  for (let i = 0; i < docs.length; i += batchSize) {
    const batch = docs.slice(i, i + batchSize)
    const stocks = await Promise.all(batch.map((p) => lookupStock(p)))
    for (const [index, p] of batch.entries()) {
      const stock = stocks[index]
      if (stock == null) { results.skipped++; continue }
      results.checked++
      const variants = await payload.find({ collection: 'product-variants', where: { product: { equals: p.id } }, limit: 20, depth: 0 })
      if (p.cjProductId && stock.byCountry) {
        for (const v of variants.docs as any[]) {
          const mapping = await payload.find({
            collection: 'supplier-products',
            where: { and: [{ variant: { equals: v.id } }, { supplierProductId: { equals: p.cjProductId } }] },
            limit: 1, depth: 0,
          })
          const row = mapping.docs[0] as any
          if (!row) continue
          await payload.update({
            collection: 'supplier-products', id: row.id,
            data: {
              stockUs: stock.byCountry.US ?? 0,
              stockCa: stock.byCountry.CA ?? 0,
              stockCn: stock.byCountry.CN ?? 0,
              lastInventorySyncAt: new Date().toISOString(),
              syncStatus: 'ok',
              syncError: null,
            } as any,
          })
          results.supplierRowsUpdated++
        }
      }
      for (const v of variants.docs as any[]) {
        const usdPrice = (v.prices ?? []).find((x: any) => x.currency === 'usd')?.priceCents ?? 0
        const usAvailability = (v.availability ?? []).find((a: any) => a.country === 'US')
        const highPriceBlocked = usdPrice + (usAvailability?.shippingCostCents ?? 0) >= 10000
        if (highPriceBlocked) results.highPriceBlocked++
        if (stock.total <= 0 || highPriceBlocked) {
          if (!(v.availability ?? []).every((a: any) => a.available === false)) {
            const av = (v.availability ?? []).map((a: any) => ({ ...a, available: false }))
            await payload.update({ collection: 'product-variants', id: v.id, data: { availability: av } as any })
            results.oos++
          }
        }
      }
    }
  }
  return results
}
