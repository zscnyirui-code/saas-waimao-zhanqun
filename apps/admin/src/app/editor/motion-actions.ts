'use server'
// The editor's motion panel: reads and saves how the site moves. The member's own session decides which sites that can be.
import { type SiteMotion, siteMotionSchema } from '@platform/sitespec'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { loadSiteMotion, type SaveMotionResult, type SiteMotionState, saveSiteMotion } from '@/server/site-motion'

const uuid = z.uuid()

export type LoadMotionResult = { ok: true; state: SiteMotionState | null } | { ok: false }

export async function loadMotionAction(siteId: string): Promise<LoadMotionResult> {
  const session = await requireSession()
  const site = uuid.safeParse(siteId)
  if (!site.success) return { ok: true, state: null }
  try {
    return { ok: true, state: await loadSiteMotion(await getDb(), session, site.data) }
  } catch (error) {
    console.error('[site-motion] load failed:', error instanceof Error ? error.message : error)
    return { ok: false }
  }
}

export async function saveMotionAction(siteId: string, input: SiteMotion): Promise<SaveMotionResult | { ok: false; reason: 'failed' }> {
  const session = await requireSession()
  const site = uuid.safeParse(siteId)
  const motion = siteMotionSchema.safeParse(input)
  if (!site.success || !motion.success) return { ok: false, reason: 'failed' }
  try {
    return await saveSiteMotion(await getDb(), session, site.data, motion.data)
  } catch (error) {
    console.error('[site-motion] save failed:', error instanceof Error ? error.message : error)
    return { ok: false, reason: 'failed' }
  }
}
