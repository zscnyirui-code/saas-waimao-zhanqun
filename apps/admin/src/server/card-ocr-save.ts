// D4-07：商户核对过的名片内容落到 D4 的 company / contact 表。
// 仅当 Google Cloud Vision OCR 真实跑通且本租户会话签名凭证校验通过时记为 CARD_OCR；手工录入一律记为 MANUAL。
import { createHash, createHmac } from 'node:crypto'
import { extractEmailDomain, inferCompanyDomain } from '@platform/crm-inquiries/spam-and-intake'
import type { Db, Queryable } from '@platform/db'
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

/**
 * 找公司，没有就新建。默认按邮箱域名（免费邮箱除外）或同名；
 * nameOnly（商户自己填了公司名的导入）只认同名，域名已被别的公司占用时新建一家不带域名的，不改用别人的名字。
 */
export async function findOrCreateCompany(
  tx: Queryable,
  company: {
    tenantId: string
    userId: string
    name: string
    email: string
    website: string | null
    country: string | null
    source: string
    dataSource: string | null
    nameOnly?: boolean
  },
): Promise<string | null> {
  const { tenantId, userId, name, email, website, country, source, dataSource, nameOnly = false } = company
  const first = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id
  const domain = inferCompanyDomain(extractEmailDomain(email), undefined)
  const find = () =>
    first(
      `SELECT id FROM company WHERE tenant_id=$1 AND (email_domain=$2 OR lower(name)=lower($3))
       ORDER BY (email_domain=$2) DESC NULLS LAST, created_at LIMIT 1`,
      [tenantId, nameOnly ? null : domain, name],
    )
  const insert = (emailDomain: string | null) =>
    first(
      `INSERT INTO company(tenant_id,name,email_domain,website,country,source,data_source,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id,email_domain) DO NOTHING RETURNING id`,
      [tenantId, name, emailDomain, website, country, source, dataSource, userId],
    )
  // 插入撞上域名时先再找一次：同时提交的另一方可能刚建了同名公司。
  return (await find()) ?? (await insert(domain)) ?? (await find()) ?? (nameOnly ? await insert(null) : null) ?? null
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
  const proof = typeof input.ocrToken === 'string' ? input.ocrToken : ''
  if (fromPhoto && (!isGoogleVisionConfigured() || !verifyCardOcrProof(proof, { tenantId: session.tenantId, userId: session.userId }))) {
    return { status: 'ocr_unverified' }
  }

  const f = clean(input)
  if ('field' in f) return { status: 'invalid', field: f.field }

  // Only opaque digests are recorded in the immutable audit receipt. The request
  // MAC is keyed by the signed proof so the reviewed contact fields are not stored
  // in audit metadata or exposed via a plain hash of personal information.
  const receipt = fromPhoto
    ? {
        ocr_receipt_sha256: createHash('sha256').update(proof).digest('hex'),
        ocr_request_mac: createHmac('sha256', proof).update(JSON.stringify(f)).digest('hex'),
      }
    : null
  const source = fromPhoto ? 'CARD_OCR' : 'MANUAL'
  const dataSource = null
  const auditAction = fromPhoto ? 'contact.card_ocr' : 'contact.manual_add'

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx): Promise<SaveResult> => {
    const first = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id
    const byEmail = () => first('SELECT id FROM contact WHERE tenant_id=$1 AND email=$2', [session.tenantId, f.email])
    const appendReceipt = async (contactId: string, action: string) => {
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES($1,'USER',$2,$3,'contact',$4,$5::jsonb)`,
        [session.tenantId, session.userId, action, contactId, JSON.stringify(receipt ?? {})],
      )
    }

    if (receipt) {
      // Serialize the *proof*, not the submitted email: a competing submit may
      // supply an entirely different email/company. The tenant-scoped audit log
      // is append-only and retained well beyond the proof TTL. Its consumption
      // record is written within this same contact transaction, so a commit (or
      // rollback) covers both the contact result and the proof.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [session.tenantId, `d4_card_ocr:${receipt.ocr_receipt_sha256}`])
      const { rows } = await tx.query<{ contact_id: string | null; request_mac: string | null }>(
        `SELECT target_id::text AS contact_id, metadata->>'ocr_request_mac' AS request_mac
           FROM audit_log
          WHERE tenant_id=$1 AND actor_type='USER' AND actor_id=$2 AND target_type='contact'
            AND action IN ('contact.card_ocr','contact.card_ocr.receipt') AND metadata->>'ocr_receipt_sha256'=$3
          LIMIT 2`,
        [session.tenantId, session.userId, receipt.ocr_receipt_sha256],
      )
      const prior = rows[0]
      if (prior) {
        if (rows.length !== 1 || prior.request_mac !== receipt.ocr_request_mac || !prior.contact_id) return { status: 'ocr_unverified' }
        const contactId = await first('SELECT id FROM contact WHERE tenant_id=$1 AND id=$2', [session.tenantId, prior.contact_id])
        return contactId ? { status: 'exists', contactId } : { status: 'ocr_unverified' }
      }
    }

    const existingResult = async (contactId: string): Promise<SaveResult> => {
      // A valid new scan can find a contact that already existed. Consume that
      // receipt too, without relabeling the contact as OCR or logging a creation.
      if (receipt) await appendReceipt(contactId, 'contact.card_ocr.receipt')
      return { status: 'exists', contactId }
    }
    const existing = f.email ? await byEmail() : undefined
    if (existing) return existingResult(existing)

    const companyId = f.company
      ? await findOrCreateCompany(tx, {
          tenantId: session.tenantId,
          userId: session.userId,
          name: f.company,
          email: f.email,
          website: f.website || null,
          country: f.country || null,
          source,
          dataSource,
        })
      : null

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
    if (!created) {
      const winner = f.email ? await byEmail() : undefined
      if (!winner) throw new Error('contact_save_missing_winner')
      return existingResult(winner)
    }
    await appendReceipt(created, auditAction)
    return { status: 'created', contactId: created }
  })
}
