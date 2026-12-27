// A5-04: the prices in force, read through the one function app_auth may call (migration 1353).
import type { PublicPrices } from '@/components/public-price-table'
import { getWwwDb, hasConfiguredWwwDatabase } from './db'

/** null = the prices could not be loaded; the page says so and shows no figures. */
export async function loadPublicPrices(): Promise<PublicPrices | null> {
  if (!hasConfiguredWwwDatabase()) return null
  try {
    const db = await getWwwDb()
    const result = await db.asAuth({}, (tx) => tx.query<{ doc: PublicPrices }>('SELECT a5_public_price_list() AS doc'))
    const doc = result.rows[0]?.doc ?? null
    if (!doc?.list) return doc
    // Verification is free: a price row for it is never shown next to that statement
    return { ...doc, list: { ...doc.list, items: doc.list.items.filter((item) => item.feeType !== 'KYB_CHECK') } }
  } catch (error) {
    console.error('public price list could not be loaded', error instanceof Error ? error.name : 'unknown')
    return null
  }
}
