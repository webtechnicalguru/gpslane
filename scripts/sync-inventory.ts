/**
 * Sync supplier inventory → supplier stock metadata + variant availability.
 * Sets availability[].available=false when the supplier reports 0 stock.
 * Run manually or on a schedule (e.g. Vercel Cron / nightly task).
 */
import 'dotenv/config'
import { config } from 'dotenv'
config({ path: '.env.local', override: true })
import { getPayload } from 'payload'
import { syncInventory } from '../src/lib/inventory-sync'

async function main() {
  const { default: cfg } = await import('../src/payload.config')
  const payload = await getPayload({ config: cfg })
  const results = await syncInventory({ payload })
  console.log('done —', results)
  process.exit(0)
}
main().catch((e) => { console.error('FATAL', e); process.exit(1) })
