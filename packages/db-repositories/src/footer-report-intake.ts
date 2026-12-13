// C10-05 / I2-03: repository only. The caller must resolve the site independently of the buyer payload.
import { createHash } from 'node:crypto'
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

const categories = new Set(['COUNTERFEIT', 'PROHIBITED_GOODS', 'EXPORT_CONTROLLED', 'FRAUD', 'COPYRIGHT', 'TRADEMARK', 'IMPERSONATION', 'OTHER'])
const submissionUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type ResolvedSite = { readonly tenantId: string; readonly canonicalSiteUrl: string }
type FooterReport = { readonly category: string; readonly submissionId: string }

function canonicalHomepage(raw: string): string {
  if (typeof raw === 'string' && raw.length <= 2048) {
    let url: URL | undefined
    try {
      url = new URL(raw)
    } catch {
      // Do not return the parser error or the submitted string.
    }
    if (url?.protocol === 'https:' && (raw === url.origin || raw === `${url.origin}/`) && url.origin.length < 2048) return `${url.origin}/`
  }
  throw new AppError('invalid_input', 'Canonical HTTPS site origin required')
}

/** Public write-only intake: first and repeated submissions have the same response. */
export async function acceptFooterReportInDb(db: Db, site: ResolvedSite, input: FooterReport): Promise<{ accepted: true }> {
  if (db.roles.length !== 1 || db.roles[0] !== 'app_public') throw new AppError('forbidden', 'Edge entry required')
  const tenant = assertUuidInput(site?.tenantId, 'tenantId')
  const target = canonicalHomepage(site?.canonicalSiteUrl)

  if (!input || Object.keys(input).some((key) => key !== 'category' && key !== 'submissionId')) throw new AppError('invalid_input', 'Invalid footer report')
  const { category, submissionId } = input
  if (!categories.has(category) || typeof submissionId !== 'string' || submissionId.length !== 36 || !submissionUuid.test(submissionId)) {
    throw new AppError('invalid_input', 'Invalid footer report')
  }

  // 0910 makes (source, dedupe_key) globally unique; namespace it by the trusted tenant and site.
  const dedupe = createHash('sha256')
    .update(JSON.stringify([tenant, target, submissionId.toLowerCase()]))
    .digest('hex')
  try {
    await db.asPublic({ tenantId: tenant }, async (tx) => {
      await tx.query(
        `INSERT INTO public.abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
         VALUES ($1, 'SITE_FOOTER', $2, $3, $4, $5)`,
        [tenant, category, target, `Site footer report: ${category}.`, dedupe],
      )
    })
  } catch (err) {
    // This role cannot SELECT. A rolled-back violation of this one unique constraint is a replay.
    const pg = err as { code?: string; schema?: string; table?: string; constraint?: string } | null
    if (pg?.code !== '23505' || pg.schema !== 'public' || pg.table !== 'abuse_report' || pg.constraint !== 'abuse_report_dedupe') throw toAppError(err)
  }
  return { accepted: true }
}
