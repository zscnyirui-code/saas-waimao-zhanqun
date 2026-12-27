// Shared authoritative PostgreSQL KYB + Trust Tier loader for /settings/kyb and /settings/verification.
// Reads tenant.trust_level, kyb_case (excluding internal staff decision_reason), and latest unpurged REGISTRATION_CERT file_name
// inside a single read-only owner-scoped db.asTenant transaction, redacting all 36-char UUIDs before returning to RSC/client props.

import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export type MerchantKybTrustTier = 'T0' | 'T1' | 'T2'

export interface MerchantKybRequestSnapshot {
  readonly items: readonly string[]
  readonly note: string | null
}

export interface MerchantKybSubmittedSnapshot {
  readonly legalName: string | null
  readonly registrationNumber: string | null
  readonly countryRegion: string | null
  readonly legalRepresentative: string | null
  readonly licenseFileName: string | null
}

export interface MerchantKybServerContext {
  readonly trustTier: MerchantKybTrustTier
  readonly caseRef: string | null
  readonly merchantRequest: MerchantKybRequestSnapshot | null
  readonly submittedSnapshot: MerchantKybSubmittedSnapshot | null
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function shortDeterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

function makeShortCode(seed: string, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'KYB'
  return `${safePrefix}-${shortDeterministicHash(seed || safePrefix)}`
}

function redactUuidText(raw: string | null | undefined, prefix = 'KYB'): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (UUID_EXACT_RE.test(trimmed)) {
    return makeShortCode(trimmed.toLowerCase(), prefix)
  }
  return trimmed.replace(UUID_GLOBAL_RE, (matched) => makeShortCode(matched.toLowerCase(), prefix))
}

function normalizeTrustTier(raw: unknown): MerchantKybTrustTier {
  if (raw === 'T2') return 'T2'
  if (raw === 'T1') return 'T1'
  return 'T0'
}

interface KybContextRow {
  readonly trust_level: string
  readonly case_id: string | null
  readonly case_status: string | null
  readonly legal_name: string | null
  readonly registration_country: string | null
  readonly registration_no: string | null
  readonly legal_representative: string | null
  readonly merchant_request: { readonly items?: unknown; readonly note?: unknown } | null
  readonly license_file_name: string | null
}

const CONTEXT_QUERY = `
  SELECT t.trust_level,
         k.id::text AS case_id,
         k.status AS case_status,
         k.legal_name,
         k.registration_country,
         k.registration_no,
         k.legal_representative,
         CASE WHEN k.status IN ('NEEDS_INFO', 'REJECTED') THEN k.merchant_request ELSE NULL END AS merchant_request,
         (SELECT d.file_name
            FROM kyb_document d
           WHERE d.tenant_id = k.tenant_id
             AND d.case_id = k.id
             AND d.doc_type = 'REGISTRATION_CERT'
             AND d.purged_at IS NULL
           ORDER BY d.created_at DESC
           LIMIT 1) AS license_file_name
    FROM membership m
    JOIN tenant t ON t.id = m.tenant_id
    LEFT JOIN kyb_case k ON k.tenant_id = m.tenant_id
   WHERE m.tenant_id = $1::uuid
     AND m.user_id = $2::uuid
     AND m.status = 'ACTIVE'
     AND m.role = 'OWNER'
     AND t.status IN ('ONBOARDING', 'ACTIVE')
     AND app_member_can(m.tenant_id, 'kyb.manage', 'read')
   LIMIT 1
`

export async function readMerchantKybServerContext(db: Db, session: AdminSession): Promise<MerchantKybServerContext | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<KybContextRow>(CONTEXT_QUERY, [session.tenantId, session.userId])
    const row = rows[0]
    if (!row) return null

    const trustTier = normalizeTrustTier(row.trust_level)
    const caseRef = row.case_id ? redactUuidText(row.case_id, 'KYB') : null

    const req = row.merchant_request
    const merchantRequest: MerchantKybRequestSnapshot | null = req
      ? {
          items: Array.isArray(req.items)
            ? req.items
                .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
                .map((item) => redactUuidText(item, 'KYB') ?? '')
                .filter(Boolean)
            : [],
          note: redactUuidText(typeof req.note === 'string' ? req.note : null, 'KYB'),
        }
      : null

    const legalName = redactUuidText(row.legal_name, 'KYB')
    const registrationNumber = redactUuidText(row.registration_no, 'KYB')
    const countryRegion = redactUuidText(row.registration_country, 'KYB')
    const legalRepresentative = redactUuidText(row.legal_representative, 'KYB')
    const licenseFileName = redactUuidText(row.license_file_name, 'KYB')

    const hasSubmittedFields = Boolean(legalName || registrationNumber || countryRegion || legalRepresentative || licenseFileName)
    const submittedSnapshot: MerchantKybSubmittedSnapshot | null =
      row.case_id && row.case_status !== 'NOT_SUBMITTED' && hasSubmittedFields
        ? {
            legalName,
            registrationNumber,
            countryRegion,
            legalRepresentative,
            licenseFileName,
          }
        : null

    return {
      trustTier,
      caseRef,
      merchantRequest,
      submittedSnapshot,
    }
  })
}
