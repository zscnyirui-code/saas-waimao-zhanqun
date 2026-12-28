// H5-04 / H5-05: wording that goes in front of buyers. The patterns live in packages/guards only; here we decide which hits
// this workspace has not proven and which links leave its own sites.
import type { Tx } from '@platform/db'
import { isClaimConfirmedByFacts } from '@/app/seo/meta-persist/seo-claim-guard'
import { classifyHighRiskCategory } from '@/lib/fact-evidence-rule'
import { findUnsafeSchemeLinks, scanClaimsAndOutput } from '../../../../packages/guards/src/h5-guardrails.ts'
import { factText, type UsableFact, unsupportedClaims } from './marketing-evidence'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim'

const CLAIM_CODES: ReadonlySet<string> = new Set(['unverified_efficacy_claim', 'competitor_disparagement', 'unsubstantiated_superlative'])

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ')

/** the claim stands in the fact as whole words; Chinese text next to it does not glue on, another digit or letter does */
function saysWord(fact: string, claim: string): boolean {
  const escaped = claim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![A-Za-z0-9.]|\\d,)${escaped}(?![A-Za-z0-9])`, 'i').test(fact)
}

function scan(text: string, allowedDomains: readonly string[]) {
  return scanClaimsAndOutput({ text, today: new Date().toISOString().slice(0, 10), allowedDomains }).issues
}

/** Efficacy claims, superlatives and attacks on competitors that none of these confirmed, unexpired fact texts contains. */
export function unprovenClaimPhrases(text: string, factTexts: readonly string[]): string[] {
  const proven = factTexts.map(normalize)
  const phrases = scan(text, [])
    .filter((issue) => CLAIM_CODES.has(issue.code) && !proven.some((fact) => fact.includes(normalize(issue.matched))))
    .map((issue) => issue.matched.trim())
  return [...new Set(phrases)]
}

export { findUnsafeSchemeLinks }

/** What keeps an automatic reply from going out: unproven claim phrases, figures and certificates, links that are not to this workspace's own sites, and links with a scheme that is not allowed. */
export async function findReplyProblems(tx: Tx, tenantId: string, text: string): Promise<{ claims: string[]; links: string[]; unsafe: string[] }> {
  const rows = await tx.query<UsableFact & { riskLevel: string; ownClaim: boolean }>(
    `SELECT f.id::text AS id, f.attribute_key AS "attributeKey", f.value, f.unit, f.confirmed_at::text AS "confirmedAt",
            f.risk_level AS "riskLevel", ${OWN_CLAIM_SHOWN_SQL} AS "ownClaim" FROM fact f
      WHERE f.tenant_id = $1::uuid AND f.status = 'CONFIRMED'
        AND (f.valid_until IS NULL OR f.valid_until > (now() AT TIME ZONE 'UTC')::date)`,
    [tenantId],
  )
  // a certification nobody has checked does not back an automatic reply either (B2-09)
  const facts = {
    rows: rows.rows.filter((f) => f.ownClaim || classifyHighRiskCategory({ attributeKey: f.attributeKey, riskLevel: f.riskLevel }) !== 'certification'),
  }
  // the merchant database role cannot read edge_route: own sites are the active own domains and the platform subdomain
  const hosts = await tx.query<{ hostname: string }>(
    `SELECT hostname FROM site_domain WHERE tenant_id = $1::uuid AND status = 'ACTIVE'
     UNION
     SELECT slug || '.' || $2 FROM tenant WHERE id = $1::uuid
     UNION
     SELECT 'merchant-' || left(id::text, 8) || '.' || $2 FROM tenant WHERE id = $1::uuid
     UNION
     SELECT site_slug || '.' || $2 FROM tenant_brand_profile
      WHERE tenant_id = $1::uuid AND site_slug IS NOT NULL AND published_at IS NOT NULL`,
    [tenantId, (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim().toLowerCase() || 'residential-agent.com'],
  )
  const links = scan(
    text,
    hosts.rows.map((r) => r.hostname),
  )
    .filter((issue) => issue.code === 'disallowed_external_link')
    .map((issue) => issue.matched)
  const texts = facts.rows.map(factText)
  // certificates and figures follow the same evidence rule as articles; whole words only, so "25000 hours" never backs "5000 hours"
  const reply = { contentKind: '', locale: '', title: '', summary: '', bodyMarkdown: text, gatedDownload: false }
  // the article rule does not read hours written in Chinese; "24小时内" is a promise about timing, not a product figure
  const hours = (text.match(/\d+\s*小时(?!内)/g) ?? []).filter((claim) => !isClaimConfirmedByFacts(claim, texts))
  const figures = unsupportedClaims(reply, facts.rows).filter((claim) => !texts.some((fact) => saysWord(fact, claim)))
  const claims = [...unprovenClaimPhrases(text, texts), ...figures, ...hours]
  return { claims: [...new Set(claims)], links: [...new Set(links)], unsafe: findUnsafeSchemeLinks(text) }
}
