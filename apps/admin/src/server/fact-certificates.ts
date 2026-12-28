// B2-09: the certificate record behind a certification fact. Written in the transaction that holds the fact's evidence;
// the check of it is a staff member's (apps/ops), never the merchant's.

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import { type CertificateState, certificateState, schemeCodeOf } from '@/lib/certificate-form'
import { classifyHighRiskCategory, validateEvidenceReference } from '@/lib/fact-evidence-rule'
import { isValidUuid } from './api-http'
import type { AdminSession } from './session'

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v))
const line = z.string().trim().min(1).max(200)

export const certificateSchema = z
  .strictObject({
    number: z.string().trim().refine(validateEvidenceReference),
    standard: line.optional(),
    issuer: line.optional(),
    holderName: line,
    holderIsSelf: z.boolean(),
    authorizationFileId: z.string().refine(isValidUuid).optional(),
    models: z.array(line).max(100).default([]),
    validFrom: day.optional(),
    validUntil: day.optional(),
  })
  .refine((c) => !c.validFrom || !c.validUntil || c.validUntil > c.validFrom)

export const saveCertificateSchema = z.strictObject({ certificate: certificateSchema, sourceFileId: z.string().refine(isValidUuid).optional() })

export type CertificateInput = z.infer<typeof certificateSchema>

const isCertification = (fact: { attribute_key: string; risk_level: string }) =>
  classifyHighRiskCategory({ attributeKey: fact.attribute_key, riskLevel: fact.risk_level }) === 'certification'

async function usableFile(tx: Tx, fileId: string): Promise<void> {
  const res = await tx.query<{ scan_status: string }>('SELECT scan_status FROM source_file WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [fileId])
  if (!res.rows[0]) throw new AppError('not_found', 'file not found')
  if (res.rows[0].scan_status === 'REJECTED') throw new AppError('conflict', 'file refused', { reason: 'evidence_file_rejected' })
}

/** Creates or corrects the record of one certification fact. A change after a check puts the check back to waiting. */
export async function saveFactCertificate(tx: Tx, factId: string, input: CertificateInput, sourceFileId: string | undefined): Promise<void> {
  const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
  if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to record a certificate')
  const fact = (
    await tx.query<{ attribute_key: string; risk_level: string }>(
      `SELECT attribute_key, risk_level FROM fact WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status IN ('DRAFT', 'CONFIRMED')`,
      [factId],
    )
  ).rows[0]
  if (!fact) throw new AppError('not_found', 'fact not found')
  if (!isCertification(fact)) throw new AppError('invalid_input', 'not a certification fact')

  const recorded = (
    await tx.query<{ id: string; source_file_id: string | null }>(
      `SELECT c.id, c.source_file_id FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
        WHERE e.tenant_id = app_tenant_id() AND e.fact_id = $1::uuid ORDER BY e.created_at DESC, e.id LIMIT 1`,
      [factId],
    )
  ).rows[0]
  // the file named now, else the one already on the record, else the newest one attached to the fact
  const file =
    sourceFileId ??
    recorded?.source_file_id ??
    (
      await tx.query<{ source_file_id: string }>(
        `SELECT source_file_id FROM fact_evidence WHERE tenant_id = app_tenant_id() AND fact_id = $1::uuid AND source_file_id IS NOT NULL
          ORDER BY created_at DESC, id LIMIT 1`,
        [factId],
      )
    ).rows[0]?.source_file_id
  if (!file) throw new AppError('conflict', 'a certificate needs its file', { reason: 'evidence_required' })
  await usableFile(tx, file)
  const letter = input.holderIsSelf ? null : (input.authorizationFileId ?? null)
  if (letter) await usableFile(tx, letter)

  // B2-09: in the merchant's own name only for its own certificate, or with the holder's authorization letter
  const scope = input.holderIsSelf || letter ? 'AS_HOLDER' : 'MADE_BY_HOLDER'
  const values = [
    input.number,
    input.standard ?? null,
    input.issuer ?? null,
    input.models,
    input.holderName,
    input.holderIsSelf,
    letter,
    scope,
    input.validFrom ?? null,
    input.validUntil ?? null,
    file,
  ]
  const columns = `cert_number, standard, issuer, applicable_models, holder_name, holder_is_self, authorization_file_id, claim_scope, valid_from, valid_until, source_file_id`
  const slots = `$1, $2, $3, $4::text[], $5, $6, $7::uuid, $8, $9::date, $10::date, $11::uuid`
  if (recorded) {
    const changed = await tx.query(
      `SELECT 1 FROM certificate WHERE tenant_id = app_tenant_id() AND id = $12::uuid AND (${columns}) IS DISTINCT FROM (${slots})`,
      [...values, recorded.id],
    )
    if (changed.rows.length > 0) await tx.query('SELECT b2_withdraw_certificate_check($1::uuid)', [recorded.id])
    await tx.query(`UPDATE certificate SET (${columns}) = (${slots}) WHERE tenant_id = app_tenant_id() AND id = $12::uuid`, [...values, recorded.id])
  } else {
    // The same certificate recorded for another fact is one record: it is linked as it stands, never overwritten.
    // A new link is waiting until a staff member has seen it on the record.
    const scheme = schemeCodeOf(fact.attribute_key)
    const existing = (
      await tx.query<{ id: string; same: boolean }>(
        `SELECT id, (standard, issuer, applicable_models, holder_name, holder_is_self, authorization_file_id, claim_scope, valid_from, valid_until)
                    IS NOT DISTINCT FROM ($3::text, $4::text, $5::text[], $6::text, $7::boolean, $8::uuid, $9::text, $10::date, $11::date) AS same
           FROM certificate WHERE tenant_id = app_tenant_id() AND scheme_code = $1 AND cert_number = $2`,
        [scheme, ...values.slice(0, 10)],
      )
    ).rows[0]
    if (existing && !existing.same) throw new AppError('conflict', 'certificate number in use', { reason: 'number_in_use' })
    const certificateId =
      existing?.id ??
      (
        await tx.query<{ id: string }>(
          `INSERT INTO certificate (tenant_id, scheme_code, ${columns}, created_by)
           VALUES (app_tenant_id(), $12, ${slots}, app_user_id()) RETURNING id`,
          [...values, scheme],
        )
      ).rows[0]?.id
    await tx.query(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, certificate_id, note, created_by)
       VALUES (app_tenant_id(), $1::uuid, 'CERTIFICATE', $2::uuid, $3::uuid, $4, app_user_id())`,
      [factId, file, certificateId, input.number],
    )
  }
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), 'certificate.record', 'fact', $1::uuid, jsonb_build_object('corrected', $2::boolean))`,
    [factId, Boolean(recorded)],
  )
}

export async function recordFactCertificate(db: Db, session: AdminSession, factId: string, input: z.infer<typeof saveCertificateSchema>): Promise<void> {
  try {
    await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => saveFactCertificate(tx, factId, input.certificate, input.sourceFileId))
  } catch (error) {
    // the number belongs to another record of this workspace
    if ((error as { code?: string }).code === '23505') throw new AppError('conflict', 'certificate number in use', { reason: 'number_in_use' })
    throw error
  }
}

export interface FactCertificateView {
  readonly factId: string
  readonly attributeKey: string
  readonly value: string
  readonly factStatus: string
  /** the number given at confirmation, kept for the details form while there is no record */
  readonly evidenceNumber?: string
  /** null: confirmed with no details yet, so it is not on the certificates page */
  readonly record:
    | (Omit<CertificateInput, 'models'> & {
        readonly models: readonly string[]
        readonly state: CertificateState
        readonly reason: string | null
        /** waiting with a file the virus scanner has not passed: no reviewer can check it yet */
        readonly unscanned?: boolean
      })
    | null
}

interface ViewRow {
  fact_id: string
  attribute_key: string
  risk_level: string
  value: Record<string, unknown>
  status: string
  number: string | null
  standard: string | null
  issuer: string | null
  models: string[] | null
  holder_name: string | null
  holder_is_self: boolean | null
  letter: string | null
  valid_from: string | null
  valid_until: string | null
  checks: string[] | null
  reason: string | null
  today: string
  evidence_number: string | null
  unscanned: boolean
}

/** The workspace's certification facts with their certificate records. */
export async function listFactCertificates(db: Db, session: AdminSession): Promise<readonly FactCertificateView[]> {
  const res = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<ViewRow>(
      `SELECT f.id AS fact_id, f.attribute_key, f.risk_level, f.value, f.status,
              c.cert_number AS number, c.standard, c.issuer, c.applicable_models AS models, c.holder_name, c.holder_is_self,
              c.authorization_file_id AS letter, to_char(c.valid_from, 'YYYY-MM-DD') AS valid_from,
              to_char(c.valid_until, 'YYYY-MM-DD') AS valid_until,
              (SELECT array_agg(e.check_status) FROM fact_evidence e
                WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.fact_id = f.id) AS checks,
              (SELECT e.check_result->>'reason' FROM fact_evidence e
                WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.fact_id = f.id AND e.check_status = 'FAILED' LIMIT 1) AS reason,
              to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS today,
              (SELECT e.note FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.note IS NOT NULL
                ORDER BY e.created_at DESC, e.id LIMIT 1) AS evidence_number,
              EXISTS (SELECT 1 FROM source_file s WHERE s.tenant_id = c.tenant_id AND s.id IN (c.source_file_id, c.authorization_file_id)
                        AND s.scan_status = 'PENDING') AS unscanned
         FROM fact f
         LEFT JOIN LATERAL (
           SELECT c.* FROM fact_evidence e JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
            WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id ORDER BY e.created_at DESC, e.id LIMIT 1) c ON true
        WHERE f.tenant_id = app_tenant_id() AND f.status IN ('CONFIRMED', 'EXPIRED')
        ORDER BY f.created_at, f.id`,
    ),
  )
  return res.rows.filter(isCertification).map((r) => ({
    factId: r.fact_id,
    attributeKey: r.attribute_key,
    value: String(r.value?.text ?? r.value?.value ?? ''),
    factStatus: r.status,
    ...(r.number === null && r.evidence_number && validateEvidenceReference(r.evidence_number) ? { evidenceNumber: r.evidence_number } : {}),
    record:
      r.number === null
        ? null
        : {
            number: r.number,
            ...(r.standard ? { standard: r.standard } : {}),
            ...(r.issuer ? { issuer: r.issuer } : {}),
            holderName: r.holder_name ?? '',
            holderIsSelf: r.holder_is_self ?? false,
            ...(r.letter ? { authorizationFileId: r.letter } : {}),
            models: r.models ?? [],
            ...(r.valid_from ? { validFrom: r.valid_from } : {}),
            ...(r.valid_until ? { validUntil: r.valid_until } : {}),
            state: certificateState(r.checks ?? [], r.valid_until, r.today),
            reason: r.reason,
            ...(r.unscanned && certificateState(r.checks ?? [], r.valid_until, r.today) === 'waiting' ? { unscanned: true } : {}),
          },
  }))
}
