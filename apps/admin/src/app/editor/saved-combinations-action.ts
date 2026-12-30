'use server'
// Saved combinations of blocks for the page editor. The site is the one the open page belongs to; the member's own session
// decides which sites can be read and written.
import { toAppError } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import type { PageSession } from '@/server/pages'
import { requireSession } from '@/server/session'
import { deleteCombination, listSavedCombinations, type SavedCombination, saveCombination, saveCombinationSchema } from '@/server/site-saved-combinations'

export type CombinationsResult = { ok: true; combinations: SavedCombination[] } | { ok: false; reason: 'invalid' | 'full' | 'forbidden' | 'failed' }

const uuid = z.uuid()

async function run(siteId: unknown, work: (db: Awaited<ReturnType<typeof getDb>>, session: PageSession, siteId: string) => Promise<SavedCombination[]>) {
  const session = await requireSession()
  const site = uuid.safeParse(siteId)
  if (!site.success) return { ok: false, reason: 'invalid' } as const
  try {
    return { ok: true, combinations: await work(await getDb(), session, site.data) } as const
  } catch (e) {
    const { code } = toAppError(e)
    const reason = code === 'validation_failed' ? 'invalid' : code === 'precondition_failed' ? 'full' : code === 'forbidden' ? 'forbidden' : 'failed'
    return { ok: false, reason } as const
  }
}

export async function listCombinationsAction(siteId: unknown): Promise<CombinationsResult> {
  return run(siteId, listSavedCombinations)
}

export async function saveCombinationAction(siteId: unknown, input: unknown): Promise<CombinationsResult> {
  const parsed = saveCombinationSchema.safeParse(input)
  if (!parsed.success) return { ok: false, reason: 'invalid' }
  return run(siteId, (db, session, site) => saveCombination(db, session, site, parsed.data))
}

export async function deleteCombinationAction(siteId: unknown, combinationId: unknown): Promise<CombinationsResult> {
  const id = uuid.safeParse(combinationId)
  if (!id.success) return { ok: false, reason: 'invalid' }
  return run(siteId, (db, session, site) => deleteCombination(db, session, site, id.data))
}
