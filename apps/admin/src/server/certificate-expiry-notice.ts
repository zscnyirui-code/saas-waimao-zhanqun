// B2-09: tells the owner that a certificate reached its expiry date, and says truthfully whether the live site still
// names it. The storefront removes the marked certificate elements by itself; the merchant's own words and pages
// published before the marks stay, and only the merchant changes those.

import type { Db, Tx } from '@platform/db'
import { withoutLapsedCertificates } from '@platform/renderer/certificate-marks'
import { certificationBacking, namesCertificate } from './certification-claims.ts'
import { readLiveSite } from './live-site-pages.ts'
import { resolveEffectiveStorefrontPublishTarget } from './merchant-site-compile.ts'

const CTX = { workflowKey: 'a6.notification_sweep', runId: 'sweep' }

interface Due {
  tenant_id: string
  certificate_id: string
  scheme_code: string
  cert_number: string
  name: string
  dedupe_key: string
}

/** The words a visitor reads, one element a line. */
function visibleText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<meta name="description" content="([^"]*)"[^>]*>/gi, '\n$1\n')
    .replace(/<\/?(?:strong|em|b|i)>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

async function pagesStillNaming(tx: Tx, due: Due): Promise<{ pages: string[]; checked: boolean }> {
  const live = await readLiveSite(tx, due.tenant_id)
  if (!live) return { pages: [], checked: true }
  const release = await tx.query<{ id: string }>('SELECT current_release_id::text AS id FROM site WHERE tenant_id = $1::uuid ORDER BY created_at LIMIT 1', [
    due.tenant_id,
  ])
  const target = resolveEffectiveStorefrontPublishTarget()
  const backing = await certificationBacking(tx, due.tenant_id)
  const states = await tx.query<{ id: string; own: boolean }>(
    `SELECT c.id::text AS id, c.claim_scope = 'AS_HOLDER' AS own FROM certificate c
      WHERE c.tenant_id = $1::uuid AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)`,
    [due.tenant_id],
  )
  const inForce = new Map(states.rows.map((row) => [row.id, { passed: true, own: row.own }]))
  const today = new Date().toISOString().slice(0, 10)
  const pages: string[] = []
  let read = 0
  for (const { path } of live.pages) {
    const file = `releases/${due.tenant_id}/${release.rows[0]?.id}/${path === '/' ? '' : `${path.slice(1)}/`}index.html`
    const input = { tenantId: due.tenant_id, path: file }
    const stored = target?.storage?.getObject ? await target.storage.getObject(input) : await target?.siteEngine.readObject?.(input)
    if (!stored) continue
    read += 1
    const shown = visibleText(withoutLapsedCertificates(new TextDecoder().decode(stored.body), today, inForce))
    if (shown.includes(due.cert_number) || namesCertificate(shown, backing, due.scheme_code)) pages.push(path)
  }
  return { pages, checked: read > 0 }
}

export async function announceExpiredCertificates(db: Db): Promise<void> {
  const due = await db.asSystem(CTX, async (tx) => (await tx.query<Due & Record<string, unknown>>('SELECT * FROM b2_certificate_expired_due()')).rows)
  for (const certificate of due) {
    let found: { pages: string[]; checked: boolean } = { pages: [], checked: false }
    try {
      const owner = await db.asSystem(CTX, async (tx) => {
        const res = await tx.query<{ user_id: string }>(
          `SELECT user_id::text AS user_id FROM membership WHERE tenant_id = $1::uuid AND role = 'OWNER' AND status = 'ACTIVE' LIMIT 1`,
          [certificate.tenant_id],
        )
        return res.rows[0]?.user_id
      })
      if (owner) {
        const ctx = { tenantId: certificate.tenant_id, userId: owner, actor: 'MEMBER', readOnly: true } as const
        found = await db.asTenant(ctx, (tx) => pagesStillNaming(tx, certificate))
      }
    } catch (err) {
      console.error('[certificate-expiry] the live site could not be checked:', err instanceof Error ? err.message : err)
    }
    await db.asSystem(CTX, (tx) =>
      tx.query(`SELECT a6_emit($1::uuid, 'certificate.expiring', $2, $3::jsonb, ARRAY['member.manage', 'fact.manage'])`, [
        certificate.tenant_id,
        certificate.dedupe_key,
        JSON.stringify({ kind: 'certificate_expired', certificate_id: certificate.certificate_id, name: certificate.name, ...found }),
      ]),
    )
  }
}
