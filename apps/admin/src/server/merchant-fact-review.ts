// What the /facts review queue needs beyond the ledger rows: where each value came from, who decided it, and editing a draft.
import { AppError, factValueSchema } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { displayFactValue, merchantFactValue } from './pages'
import type { AdminSession } from './session'

export interface FactSourceView {
  readonly origin: 'EXTRACTED' | 'OWNER_INPUT' | 'CONSULTANT_INPUT'
  readonly sourceFileName: string | null
  readonly sourcePage: number | null
  readonly sourceExcerpt: string | null
  readonly hasVerifiedEvidence: boolean
  readonly reviewedBy: string | null
  readonly reviewedAtIso: string | null
  /** What the edit field starts with, for a draft that can be corrected; null otherwise. */
  readonly editableText: string | null
}

export interface FactReviewDetails {
  readonly sources: Readonly<Record<string, FactSourceView>>
  readonly expiringCertificates: number
}

type StoredValue = Record<string, unknown>

/** The stored value as a person types it (no unit). */
export function editableText(v: StoredValue, locale = 'en'): string | null {
  if (v.t === 'text') return String(v.text)
  if (v.t === 'number') return String(v.n)
  if (v.t === 'date') return String(v.date)
  if (v.t === 'range') return `${v.min ?? ''}–${v.max ?? ''}`
  if (v.t === 'list') return (v.items as unknown[]).join(', ')
  if (v.t === 'boolean') return displayFactValue(v, locale)
  if (v.t === 'enum') return String(v.code)
  return null
}

const toNumber = (text: string): number => (/^[+-]?\d[\d,]*(\.\d+)?$/.test(text) ? Number(text.replaceAll(',', '')) : Number.NaN)

/** The typed text read as the same kind of value the draft already holds. */
function retype(current: StoredValue, text: string): unknown {
  if (current.t === 'number') return { ...current, n: toNumber(text) }
  if (current.t === 'range') {
    // a dash directly after a digit separates the two ends; a leading one is a minus sign
    const [min = '', max = '', ...rest] = text.split(/\s*[–~]\s*|(?<=\d)\s*-\s*/)
    const { min: _min, max: _max, ...kept } = current
    if (rest.length > 0) return null
    return { ...kept, ...(min ? { min: toNumber(min) } : {}), ...(max ? { max: toNumber(max) } : {}) }
  }
  if (current.t === 'list') {
    const items = text.split(/\s*[,，、]\s*/).filter(Boolean)
    return { ...current, items: (current.items as unknown[]).every((x) => typeof x === 'number') ? items.map(toNumber) : items }
  }
  if (current.t === 'date') return { ...current, date: text }
  // only a clear yes or no: any other word must not turn into "no"
  if (current.t === 'boolean') {
    const word = text.toLowerCase()
    if (['yes', 'true', '是'].includes(word)) return { ...current, b: true }
    return ['no', 'false', '否'].includes(word) ? { ...current, b: false } : null
  }
  if (current.t === 'enum') return { ...current, code: text.toLowerCase() }
  return { ...current, text }
}

export async function readFactReviewDetails(db: Db, session: AdminSession, locale = 'en'): Promise<FactReviewDetails> {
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
      value: StoredValue
      editable: boolean
    }>(
      `SELECT f.id, f.origin, s.file_name, f.source_page, f.source_quote, u.display_name AS reviewer, f.confirmed_at,
              EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED'
                         AND (e.source_file_id IS NOT NULL OR e.certificate_id IS NOT NULL)) AS verified,
              f.value,
              f.status = 'DRAFT' AND NOT EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id) AS editable
         FROM fact f
         LEFT JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id
         LEFT JOIN user_account u ON u.id = f.confirmed_by
        WHERE f.tenant_id = app_tenant_id()`,
    )
    const expiring = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM fact
        WHERE tenant_id = app_tenant_id() AND status = 'CONFIRMED'
          AND valid_until > (now() AT TIME ZONE 'UTC')::date AND valid_until <= (now() AT TIME ZONE 'UTC')::date + 30`,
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
            editableText: r.editable ? editableText(r.value, locale) : null,
          },
        ]),
      ),
    }
  })
}

export const editFactDraftSchema = z.strictObject({
  valueText: z.string().trim().min(1).max(4000),
  /** left out: unchanged; null: no expiry date */
  validUntil: z.iso.date().nullable().optional(),
})

/** Corrects a draft. Confirmed facts stay frozen, and a draft with evidence keeps the value that evidence was checked against. */
export async function updateMerchantDraftFact(
  db: Db,
  session: AdminSession,
  factId: string,
  input: z.infer<typeof editFactDraftSchema>,
  locale = 'en',
): Promise<{ valueDisplay: string; editableText: string | null }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to edit facts')
    const found = await tx.query<{ value: StoredValue; checked: boolean }>(
      `SELECT f.value, EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id) AS checked
         FROM fact f WHERE f.tenant_id = app_tenant_id() AND f.id = $1::uuid AND f.status = 'DRAFT' FOR UPDATE`,
      [factId],
    )
    const draft = found.rows[0]
    if (!draft) throw new AppError('not_found', 'draft fact not found')
    if (draft.checked || editableText(draft.value) === null) throw new AppError('conflict', 'this draft cannot be edited here')

    const parsed = factValueSchema.safeParse(retype(draft.value, input.valueText))
    const value = parsed.success ? parsed.data : null
    if (!value || (value.t === 'range' && ((value.min === undefined && value.max === undefined) || (value.min ?? -Infinity) > (value.max ?? Infinity))))
      throw new AppError('invalid_input', 'the value does not match the field type')

    // A person typed the new value, so the draft is no longer "extracted"; the source link stays for comparison.
    await tx.query(
      `UPDATE fact SET value = $2::jsonb, origin = 'OWNER_INPUT', valid_until = CASE WHEN $3::boolean THEN $4::date ELSE valid_until END
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [factId, JSON.stringify(value), input.validUntil !== undefined, input.validUntil ?? null],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'fact.edit', 'fact', $1::uuid, $2::jsonb)`,
      [factId, JSON.stringify({ from: draft.value, to: value })],
    )
    return { valueDisplay: merchantFactValue(value, locale), editableText: editableText(value, locale) }
  })
}
