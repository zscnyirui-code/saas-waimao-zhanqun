// A5-04: the prices in force, read through the one function app_auth may call (migration 1223).
import type { PublicPrices } from '@/components/public-price-table'
import { getWwwDb, hasConfiguredWwwDatabase } from './db'

/** null = the prices could not be loaded; the page says so and shows no figures. */
export async function loadPublicPrices(): Promise<PublicPrices | null> {
  if (!hasConfiguredWwwDatabase()) return null
  try {
    const db = await getWwwDb()
    const result = await db.asAuth({}, (tx) => tx.query<{ doc: PublicPrices }>('SELECT a5_public_price_list() AS doc'))
    return result.rows[0]?.doc ?? null
  } catch (error) {
    console.error('public price list could not be loaded', error instanceof Error ? error.name : 'unknown')
    return null
  }
}
