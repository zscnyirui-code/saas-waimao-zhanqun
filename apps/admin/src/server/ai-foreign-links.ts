// Links and addresses a model wrote that do not lead to the merchant's own sites (H5-05), by the rule automatic replies use.
import type { Db } from '@platform/db'
import { LINK_TOKENS } from './ai-claim-filter'
import { findReplyProblems } from './public-claim-scan'
import type { AdminSession } from './session'

export async function foreignLinks(db: Db, session: AdminSession, texts: readonly string[]): Promise<string[]> {
  const found = [...new Set(texts.flatMap((t) => t.match(LINK_TOKENS) ?? []).map((t) => t.replace(/[.,;:]+$/, '')))]
  if (found.length === 0) return []
  // a mail address is never ours to hand out in a draft
  const mail = found.filter((t) => t.includes('@'))
  const addresses = found.filter((t) => !t.includes('@'))
  const asUrl = (t: string) => (/^https?:\/\//i.test(t) ? t : `https://${t}`)
  const scanned = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    findReplyProblems(tx, session.tenantId, addresses.map(asUrl).join('\n')),
  )
  const outside = addresses.filter((t) => [...scanned.links, ...scanned.unsafe].some((bad) => bad.includes(t) || asUrl(t).includes(bad)))
  return [...mail, ...outside]
}
