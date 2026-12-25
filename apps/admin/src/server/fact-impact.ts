// B2-11：进件页「唯一证据影响」只列库里实际记着的引用（已发布页面、页面草稿、未结报价单）。
import type { SoleEvidenceImpactReport } from '@/app/facts/intake-parse/intake-parse-model'
import { readFactTracking } from './fact-tracking'
import type { AdminSession } from './session'

export async function readIntakeImpact(
  db: Parameters<typeof readFactTracking>[0],
  session: AdminSession,
  titles: { readonly live: string; readonly draft: string },
): Promise<Record<string, SoleEvidenceImpactReport>> {
  const { used } = await readFactTracking(db, session)
  const out: Record<string, SoleEvidenceImpactReport> = {}
  for (const { factId, uses } of used) {
    const pages = uses.flatMap((u) =>
      u.kind === 'live' || u.kind === 'page'
        ? [{ pageRef: u.id, route: u.label, titleLabel: titles[u.kind === 'live' ? 'live' : 'draft'], versionLabel: '' }]
        : [],
    )
    const quotes = uses.flatMap((u) => (u.kind === 'quote' ? [{ quoteRef: u.id, quoteNumber: u.label, buyerLabel: '', statusLabel: '' }] : []))
    if (pages.length + quotes.length > 0) out[factId] = { factId, pages, quotes }
  }
  return out
}
