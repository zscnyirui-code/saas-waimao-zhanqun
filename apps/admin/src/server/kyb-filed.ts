// What this workspace filed for verification, so a request for one more document does not mean typing it all again.
// Owner only (RLS on the three tables). No identity document number is collected, so there is none to hold back.
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export const KYB_DOC_TYPES = ['REGISTRATION_CERT', 'ADDRESS_PROOF', 'OWNERSHIP_PROOF', 'OTHER'] as const
export type KybDocType = (typeof KYB_DOC_TYPES)[number]

export interface KybFiled {
  readonly legalName: string
  readonly countryRegion: string
  readonly registrationNumber: string
  readonly legalRepresentative: string
  readonly registeredAddress: string
  readonly ubos: readonly { fullName: string; nationality: string; residenceCountry: string; sharePct: string; isController: boolean }[]
  /** reviewStatus is what a reviewer marked on the file itself; absent for a file sent since the page was read */
  readonly documents: readonly { fileName: string; docType: string; uploadedOn: string; reviewStatus?: string }[]
}

/** null: nothing filed yet. undefined: this member may not see the case, so nothing can be said about it. */
export function readKybFiled(db: Db, session: AdminSession): Promise<KybFiled | null | undefined> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1, 'kyb.manage') AS ok`, [session.tenantId])
    if (!allowed.rows[0]?.ok) return undefined
    const found = await tx.query<Record<string, string | null>>(
      `SELECT id, legal_name, registration_country, registration_no, legal_representative, registered_address
         FROM kyb_case WHERE tenant_id = $1::uuid AND status <> 'NOT_SUBMITTED'`,
      [session.tenantId],
    )
    const row = found.rows[0]
    if (!row) return null
    const owners = await tx.query<{ full_name: string; nationality: string; residence_country: string; pct: string; is_controller: boolean }>(
      `SELECT full_name, nationality, residence_country, trim_scale(ownership_pct)::text AS pct, is_controller
         FROM beneficial_owner WHERE tenant_id = $1::uuid AND case_id = $2::uuid ORDER BY ownership_pct DESC, full_name`,
      [session.tenantId, row.id],
    )
    // the day in the workspace's own time zone
    const documents = await tx.query<{ file_name: string | null; doc_type: string; day: string; review_status: string }>(
      `SELECT d.file_name, d.doc_type, d.review_status, to_char(d.created_at AT TIME ZONE coalesce(t.time_zone, 'UTC'), 'YYYY-MM-DD') AS day
         FROM kyb_document d JOIN tenant t ON t.id = d.tenant_id
        WHERE d.tenant_id = $1::uuid AND d.case_id = $2::uuid AND d.purged_at IS NULL ORDER BY d.created_at DESC`,
      [session.tenantId, row.id],
    )
    return {
      legalName: row.legal_name ?? '',
      countryRegion: row.registration_country ?? '',
      registrationNumber: row.registration_no ?? '',
      legalRepresentative: row.legal_representative ?? '',
      registeredAddress: row.registered_address ?? '',
      ubos: owners.rows.map((o) => ({
        fullName: o.full_name,
        nationality: o.nationality,
        residenceCountry: o.residence_country,
        sharePct: o.pct,
        isController: o.is_controller,
      })),
      documents: documents.rows.map((d) => ({ fileName: d.file_name ?? '', docType: d.doc_type, uploadedOn: d.day, reviewStatus: d.review_status })),
    }
  })
}
