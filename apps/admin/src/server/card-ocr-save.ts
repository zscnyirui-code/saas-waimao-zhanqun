// D4-07：商户核对过的名片内容落到 D4 的 company / contact 表。
// 仅当 Google Cloud Vision OCR 真实跑通且本租户会话签名凭证校验通过时记为 CARD_OCR；手工录入一律记为 MANUAL。
import { extractEmailDomain, inferCompanyDomain } from '@platform/crm-inquiries/spam-and-intake'
import type { Db } from '@platform/db'
import { isGoogleVisionConfigured, verifyCardOcrProof } from './card-ocr'
import { type CardFields, EMPTY_CARD, toE164 } from './card-ocr-parse'
import type { AdminSession } from './session'

export type CardField = keyof CardFields
export type SaveResult =
  | { status: 'created' | 'exists'; contactId: string }
  | { status: 'invalid'; field: CardField | 'identity' }
  | { status: 'forbidden' }
  | { status: 'ocr_unverified' }

const EMAIL_RE = /^[a-z0-9._%+'-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const LIMITS: Record<CardField, number> = { name: 200, company: 300, jobTitle: 200, email: 320, phone: 40, website: 2000, country: 2 }

function clean(input: Record<string, unknown>): CardFields | { field: CardField | 'identity' } {
  const f = { ...EMPTY_CARD }
  for (const key of Object.keys(f) as CardField[]) {
    const value = input[key]
    f[key] = typeof value === 'string' ? value.trim() : ''
    if (f[key].length > LIMITS[key]) return { field: key }
  }
  f.email = f.email.toLowerCase()
  if (f.email && !EMAIL_RE.test(f.email)) return { field: 'email' }
  if (f.phone) {
    const phone = toE164(f.phone)
    if (!phone) return { field: 'phone' }
    f.phone = phone
  }
  if (f.website) {
    if (/\s/.test(f.website) || !f.website.includes('.')) return { field: 'website' }
    if (!/^https?:\/\//i.test(f.website)) f.website = `https://${f.website}`
  }
  f.country = f.country.toUpperCase()
  if (f.country && !/^[A-Z]{2}$/.test(f.country)) return { field: 'country' }
  return f.name || f.email || f.phone ? f : { field: 'identity' }
}

/** 能录联系人的人：可回复询盘的在职成员 */
export async function canAddContact(db: Db, session: AdminSession): Promise<boolean> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const { rows } = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1,'inquiry.reply','write') AS ok`, [session.tenantId])
    return rows[0]?.ok === true
  })
}

export async function saveCardContact(db: Db, session: AdminSession, input: Record<string, unknown>): Promise<SaveResult> {
  if (!(await canAddContact(db, session))) return { status: 'forbidden' }

  const fromPhoto = input.fromPhoto === true
  if (fromPhoto) {
    if (!isGoogleVisionConfigured() || !verifyCardOcrProof(input.ocrToken, { tenantId: session.tenantId, userId: session.userId })) {
      return { status: 'ocr_unverified' }
    }
  }

  const f = clean(input)
  if ('field' in f) return { status: 'invalid', field: f.field }

  const source = fromPhoto ? 'CARD_OCR' : 'MANUAL'
  const dataSource = null
  const auditAction = fromPhoto ? 'contact.card_ocr' : 'contact.manual_add'

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx): Promise<SaveResult> => {
    const first = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id
    const byEmail = () => first('SELECT id FROM contact WHERE tenant_id=$1 AND email=$2', [session.tenantId, f.email])
    const existing = f.email ? await byEmail() : undefined
    if (existing) return { status: 'exists', contactId: existing }

    let companyId: string | null = null
    if (f.company) {
      const domain = inferCompanyDomain(extractEmailDomain(f.email), undefined)
      const find = () =>
        first(
          `SELECT id FROM company WHERE tenant_id=$1 AND (email_domain=$2 OR lower(name)=lower($3))
           ORDER BY (email_domain=$2) DESC NULLS LAST, created_at LIMIT 1`,
          [session.tenantId, domain, f.company],
        )
      companyId =
        (await find()) ??
        (await first(
          `INSERT INTO company(tenant_id,name,email_domain,website,country,source,data_source,created_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id,email_domain) DO NOTHING RETURNING id`,
          [session.tenantId, f.company, domain, f.website || null, f.country || null, source, dataSource, session.userId],
        )) ??
        (await find()) ??
        null
    }

    const created = await first(
      `INSERT INTO contact(tenant_id,company_id,name,job_title,email,phone,country,source,data_source,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (tenant_id,email) DO NOTHING RETURNING id`,
      [
        session.tenantId,
        companyId,
        f.name || null,
        f.jobTitle || null,
        f.email || null,
        f.phone || null,
        f.country || null,
        source,
        dataSource,
        session.userId,
      ],
    )
    if (!created) return { status: 'exists', contactId: (await byEmail()) as string }
    await tx.query(
      `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
       VALUES($1,'USER',$2,$3,'contact',$4,'{}'::jsonb)`,
      [session.tenantId, session.userId, auditAction, created],
    )
    return { status: 'created', contactId: created }
  })
}
