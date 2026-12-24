// What the /facts review queue needs beyond the ledger rows: where each value came from, who decided it, and editing a draft.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from './session'

export interface FactSourceView {
  readonly origin: 'EXTRACTED' | 'OWNER_INPUT' | 'CONSULTANT_INPUT'
  readonly sourceFileName: string | null
  readonly sourcePage: number | null
  readonly sourceExcerpt: string | null
  readonly hasVerifiedEvidence: boolean
  readonly reviewedBy: string | null
  readonly reviewedAtIso: string | null
  /** The stored value of a draft that can be corrected here (plain text or a single number); null otherwise. */
  readonly editableText: string | null
}

export interface FactReviewDetails {
  readonly sources: Readonly<Record<string, FactSourceView>>
  readonly expiringCertificates: number
}

export async function readFactReviewDetails(db: Db, session: AdminSession): Promise<FactReviewDetails> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to read fact ledger')
    const rows = await tx.query<{
      id: string
      origin: FactSourceView['origin']
      file_name: string | null
      source_page: number | null
      source_quote: string | null
      verified: boolean
      reviewer: string | null
      confirmed_at: Date | null
      editable_text: string | null
    }>(
      `SELECT f.id, f.origin, s.file_name, f.source_page, f.source_quote, u.display_name AS reviewer, f.confirmed_at,
              EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED'
                         AND (e.source_file_id IS NOT NULL OR e.certificate_id IS NOT NULL)) AS verified,
              CASE WHEN f.status = 'DRAFT' AND NOT EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id)
                   THEN CASE f.value ->> 't' WHEN 'text' THEN f.value ->> 'text' WHEN 'number' THEN f.value ->> 'n' END END AS editable_text
         FROM fact f
         LEFT JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id
         LEFT JOIN user_account u ON u.id = f.confirmed_by
        WHERE f.tenant_id = app_tenant_id()`,
    )
    const expiring = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM certificate
        WHERE tenant_id = app_tenant_id() AND valid_until > current_date AND valid_until <= current_date + 30`,
    )
    return {
      expiringCertificates: expiring.rows[0]?.n ?? 0,
      sources: Object.fromEntries(
        rows.rows.map((r) => [
          r.id,
          {
            origin: r.origin,
            sourceFileName: r.file_name,
            sourcePage: r.source_page,
            sourceExcerpt: r.source_quote,
            hasVerifiedEvidence: r.verified,
            reviewedBy: r.reviewer,
            reviewedAtIso: r.confirmed_at?.toISOString() ?? null,
            editableText: r.editable_text,
          },
        ]),
      ),
    }
  })
}

export const editFactDraftSchema = z.strictObject({
  text: z.string().trim().min(1).max(2000),
  validUntil: z.iso.date().nullable(),
})

/** Corrects a draft. Confirmed facts stay frozen, and a draft with evidence keeps the value that evidence was checked against. */
export async function updateMerchantDraftFact(db: Db, session: AdminSession, factId: string, input: z.infer<typeof editFactDraftSchema>): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to edit facts')
    const found = await tx.query<{ type: string; checked: boolean }>(
      `SELECT f.value ->> 't' AS type,
              EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id) AS checked
         FROM fact f WHERE f.tenant_id = app_tenant_id() AND f.id = $1::uuid AND f.status = 'DRAFT' FOR UPDATE`,
      [factId],
    )
    const draft = found.rows[0]
    if (!draft) throw new AppError('not_found', 'draft fact not found')
    if (draft.checked || (draft.type !== 'text' && draft.type !== 'number')) throw new AppError('conflict', 'this draft cannot be edited here')
    if (draft.type === 'number' && !/^-?\d+(\.\d+)?$/.test(input.text)) throw new AppError('invalid_input', 'a number is required')
    // A person typed the new value, so the draft is no longer "extracted"; the source link stays for comparison.
    await tx.query(
      `UPDATE fact SET value = jsonb_set(value, ARRAY[$2::text], $3::jsonb), origin = 'OWNER_INPUT', valid_until = $4::date
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [factId, draft.type === 'number' ? 'n' : 'text', JSON.stringify(draft.type === 'number' ? Number(input.text) : input.text), input.validUntil],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'fact.draft_edited', 'fact', $1::uuid, '{}'::jsonb)`,
      [factId],
    )
  })
}
