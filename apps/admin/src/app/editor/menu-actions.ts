'use server'
// The editor's header and footer menu panel: reads and saves the site's real menus. The tenant comes from the session only.
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { loadSiteMenus, type SaveMenusInput, type SaveMenusResult, type SiteMenus, saveSiteMenus } from '@/server/site-menus'

export type LoadMenusResult = { ok: true; menus: SiteMenus | null } | { ok: false }

export async function loadMenusAction(): Promise<LoadMenusResult> {
  const session = await requireSession()
  try {
    return { ok: true, menus: await loadSiteMenus(await getDb(), session) }
  } catch (error) {
    console.error('[site-menus] load failed:', error instanceof Error ? error.message : error)
    return { ok: false }
  }
}

export async function saveMenusAction(input: SaveMenusInput): Promise<SaveMenusResult | { ok: false; reason: 'failed' }> {
  const session = await requireSession()
  try {
    return await saveSiteMenus(await getDb(), session, input)
  } catch (error) {
    console.error('[site-menus] save failed:', error instanceof Error ? error.message : error)
    return { ok: false, reason: 'failed' }
  }
}
