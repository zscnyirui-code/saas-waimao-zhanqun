// B2-09: tells the owner that a certificate reached its expiry date, and says truthfully whether the live site still
// names it. The storefront removes the marked certificate elements by itself; the merchant's own words and pages
// published before the marks stay, and only the merchant changes those.
// The timers run this with plain node: every import down the chain is relative and ends in .ts.

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Db, Tx } from '@platform/db'
import { withoutLapsedCertificates } from '@platform/renderer/certificate-marks'
import { type CertificationBacking, certificationBacking, namesCertificate } from './certification-claims.ts'
import { storefrontStaticRoot } from './static-root.ts'

const CTX = { workflowKey: 'a6.notification_sweep', runId: 'sweep' }
/** how many page addresses a notice names; the rest are counted */
const PAGES_NAMED = 5

interface Due {
  tenant_id: string
  certificate_id: string
  scheme_code: string
  cert_number: string
  name: string
  dedupe_key: string
}

/** What a visitor can open now, read once per workspace and sweep. */
interface LiveSite {
  /** null: it could not be read; empty: nothing is live */
  readonly pages: readonly { readonly path: string; readonly text: string }[] | null
  readonly backing: CertificationBacking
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

async function readLiveSite(tx: Tx, tenantId: string): Promise<LiveSite> {
  const backing = await certificationBacking(tx, tenantId)
  const release = await tx.query<{ id: string }>(
    `SELECT r.id::text AS id FROM site s JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
      WHERE s.tenant_id = $1::uuid ORDER BY s.created_at LIMIT 1`,
    [tenantId],
  )
  if (!release.rows[0]) return { pages: [], backing }
  const inForce = await tx.query<{ id: string; own: boolean }>(
    `SELECT c.id::text AS id, c.claim_scope = 'AS_HOLDER' AS own FROM certificate c
      WHERE c.tenant_id = $1::uuid AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)`,
    [tenantId],
  )
  const states = new Map(inForce.rows.map((row) => [row.id, { passed: true, own: row.own }]))
  const today = new Date().toISOString().slice(0, 10)
  // every published page, the generated ones too: they are in neither the saved site nor the sitemap
  const folder = path.join(storefrontStaticRoot(), 'objects', 'releases', tenantId, release.rows[0].id)
  const files = await readdir(folder, { recursive: true }).catch(() => [])
  const pages: { path: string; text: string }[] = []
  for (const file of files.filter((name) => name.endsWith('.html')).sort()) {
    const html = await readFile(path.join(folder, file), 'utf8')
    const address = `/${file
      .split(path.sep)
      .join('/')
      .replace(/(^|\/)index\.html$/, '')}`
    pages.push({ path: address, text: visibleText(withoutLapsedCertificates(html, today, states)) })
  }
  return { pages: pages.length ? pages : null, backing }
}

function stillNaming(site: LiveSite | null, due: Due): { pages: string[]; more: number; checked: boolean } {
  if (!site?.pages) return { pages: [], more: 0, checked: false }
  const found = site.pages
    .filter(({ text }) => text.includes(due.cert_number) || namesCertificate(text, site.backing, due.scheme_code))
    .map((page) => page.path)
  return { pages: found.slice(0, PAGES_NAMED), more: Math.max(0, found.length - PAGES_NAMED), checked: true }
}

async function liveSiteOf(db: Db, tenantId: string): Promise<LiveSite | null> {
  try {
    const owner = await db.asSystem(CTX, async (tx) => {
      const res = await tx.query<{ user_id: string }>(
        `SELECT user_id::text AS user_id FROM membership WHERE tenant_id = $1::uuid AND role = 'OWNER' AND status = 'ACTIVE' LIMIT 1`,
        [tenantId],
      )
      return res.rows[0]?.user_id
    })
    if (!owner) return null
    return await db.asTenant({ tenantId, userId: owner, actor: 'MEMBER', readOnly: true }, (tx) => readLiveSite(tx, tenantId))
  } catch (err) {
    console.error('[certificate-expiry] the live site could not be checked:', err instanceof Error ? err.message : err)
    return null
  }
}

export async function announceExpiredCertificates(db: Db): Promise<void> {
  const due = await db.asSystem(CTX, async (tx) => (await tx.query<Due & Record<string, unknown>>('SELECT * FROM b2_certificate_expired_due()')).rows)
  const sites = new Map<string, LiveSite | null>()
  for (const certificate of due) {
    const tenantId = certificate.tenant_id
    if (!sites.has(tenantId)) sites.set(tenantId, await liveSiteOf(db, tenantId))
    const found = stillNaming(sites.get(tenantId) ?? null, certificate)
    await db.asSystem(CTX, (tx) =>
      tx.query(`SELECT a6_emit($1::uuid, 'certificate.expiring', $2, $3::jsonb, ARRAY['member.manage', 'fact.manage'])`, [
        tenantId,
        certificate.dedupe_key,
        JSON.stringify({ kind: 'certificate_expired', certificate_id: certificate.certificate_id, name: certificate.name, ...found }),
      ]),
    )
  }
}
