// A4-05 / #115：所有者提交（或补件）企业验证资料，进入人工审核队列。
// 登记证明文件加密后落盘（A4-11），库里只有对象键；不调用任何外部核验，所以不扣验证费，也不写筛查结果。
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import type { KybDocType } from './kyb-filed'
import type { AdminSession } from './session'
import { writeStorefrontObjectToDisk } from './storefront-object-disk'

export interface KybSubmission {
  readonly legalName: string
  readonly countryRegion: string
  readonly registrationNumber: string
  readonly legalRepresentative: string
  readonly registeredAddress: string
  readonly file: { readonly name: string; readonly type: string; readonly bytes: Buffer }
  readonly ubos: readonly {
    fullName: string
    nationality: string
    residenceCountry: string
    ownershipBasisPoints: number
    isController: boolean
  }[]
  readonly supplementRemark: string
}

/** version | iv | tag | ciphertext, bound to the workspace */
function encryptFile(bytes: Buffer, tenantId: string): Buffer {
  const key = Buffer.from(process.env.FIELD_ENCRYPTION_KEY?.trim() ?? '', 'base64')
  if (key.length !== 32) throw new AppError('external_unavailable', 'encryption_not_configured')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(`kyb_document:${tenantId}`))
  const body = Buffer.concat([cipher.update(bytes), cipher.final()])
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body])
}

export async function submitKybDossier(db: Db, session: AdminSession, input: KybSubmission) {
  // 受益人（持股 25% 以上）和实际控制人才入库（A4-05）
  const owners = input.ubos.filter((o) => o.ownershipBasisPoints >= 2500 || o.isController)
  if (owners.length === 0) throw new AppError('invalid_input', 'controller_required')

  const root = process.env.STOREFRONT_STATIC_ROOT?.trim() || '.data/storefront'
  const sha256 = createHash('sha256').update(input.file.bytes).digest('hex')
  // 每次提交用新对象名：事务没提交时删掉它，不会碰到以前已入库的文件
  const objectPath = `kyb/${session.tenantId}/${sha256}-${randomUUID()}.enc`
  const discard = async () => {
    const file = path.resolve(root, 'objects', ...objectPath.split('/'))
    await Promise.all([file, `${file}.__meta__.json`].map((f) => rm(f, { force: true })))
  }

  const submit = db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1, 'kyb.manage') AS ok`, [session.tenantId])
    if (!allowed.rows[0]?.ok) throw new AppError('forbidden', '只有所有者能提交企业验证')

    await tx.query(`INSERT INTO kyb_case (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [session.tenantId])
    const found = await tx.query<{ id: string; status: string }>('SELECT id, status FROM kyb_case WHERE tenant_id = $1 FOR UPDATE', [session.tenantId])
    const kybCase = found.rows[0]
    // 审核中、已通过时资料锁定；未通过走申诉
    if (!kybCase || (kybCase.status !== 'NOT_SUBMITTED' && kybCase.status !== 'NEEDS_INFO')) throw new AppError('conflict', 'not_submittable')
    const paid = await tx.query(`SELECT 1 FROM topup WHERE tenant_id = $1 AND status = 'CREDITED' LIMIT 1`, [session.tenantId])
    if (paid.rows.length === 0) throw new AppError('conflict', 'topup_required') // R-063

    await writeStorefrontObjectToDisk(root, {
      tenantId: session.tenantId,
      path: objectPath,
      body: encryptFile(input.file.bytes, session.tenantId),
      contentType: 'application/octet-stream',
    })

    await tx.query(
      `UPDATE kyb_case SET registration_country = $3, registration_no = $4, legal_name = $5, legal_representative = $6, registered_address = $7
        WHERE tenant_id = $1 AND id = $2`,
      [session.tenantId, kybCase.id, input.countryRegion, input.registrationNumber, input.legalName, input.legalRepresentative, input.registeredAddress],
    )
    await tx.query('DELETE FROM beneficial_owner WHERE tenant_id = $1 AND case_id = $2', [session.tenantId, kybCase.id])
    for (const owner of owners) {
      await tx.query(
        `INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_ubo, is_controller, ownership_pct, nationality, residence_country)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          session.tenantId,
          kybCase.id,
          owner.fullName,
          owner.ownershipBasisPoints >= 2500,
          owner.isController,
          owner.ownershipBasisPoints / 100,
          owner.nationality,
          owner.residenceCountry,
        ],
      )
    }
    const inserted = await tx.query(
      `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256, uploaded_by)
       VALUES ($1, $2, 'REGISTRATION_CERT', $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, case_id, sha256) DO NOTHING RETURNING id`,
      [session.tenantId, kybCase.id, objectPath, input.file.name, input.file.type, input.file.bytes.byteLength, sha256, session.userId],
    )
    const done = await tx.query<{ submitted_at: Date }>(`UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = $1 AND id = $2 RETURNING submitted_at`, [
      session.tenantId,
      kybCase.id,
    ])
    await noteForReviewers(tx, session, kybCase.id, input.supplementRemark)
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'USER', $2, 'kyb.submit', 'kyb_case', $3, '{}'::jsonb)`,
      [session.tenantId, session.userId, kybCase.id],
    )
    const submittedAt = done.rows[0]?.submitted_at
    return {
      submissionId: kybCase.id,
      submittedAt: submittedAt?.toISOString(),
      reviewMode: 'MANUAL_QUEUE',
      status: 'IN_REVIEW',
      reused: inserted.rows.length === 0,
    }
  })
  const { reused, ...receipt } = await submit.catch(async (error) => {
    await discard()
    throw error
  })
  // 同一份文件以前已入库（补件时原样再传）：沿用原对象
  if (reused) await discard()
  return receipt
}

/**
 * The documents the reviewers asked for, without touching what was filed: all of them are stored and the case goes back
 * to review once, or nothing is stored. Only while they are waiting.
 */
/** What each kind of document answers, as written into the note to the reviewers */
const REQUESTED_ITEM: Readonly<Record<KybDocType, string>> = {
  REGISTRATION_CERT: '最新企业注册登记证明核验件 Certified business registration extract',
  OWNERSHIP_PROOF: '最终受益所有人签章穿透声明 Signed ultimate beneficial owner declaration',
  ADDRESS_PROOF: '近三个月实际经营场所水电或物业账单 Operating address utility or lease statement within last 3 months',
  OTHER: '授权签署人授权委托书或其他文件 Authorized signatory appointment letter or other document',
}

export async function submitKybDocuments(
  db: Db,
  session: AdminSession,
  input: {
    readonly documents: readonly (KybSubmission['file'] & { readonly docType: KybDocType; readonly alsoDocTypes?: readonly KybDocType[] })[]
    readonly supplementRemark: string
  },
) {
  const root = process.env.STOREFRONT_STATIC_ROOT?.trim() || '.data/storefront'
  // one combined scan can answer several requested items: stored once, the note says which
  const byHash = new Map<string, KybSubmission['file'] & { docType: KybDocType; kinds: Set<KybDocType>; sha256: string; objectPath: string }>()
  for (const file of input.documents) {
    const sha256 = createHash('sha256').update(file.bytes).digest('hex')
    const entry = byHash.get(sha256) ?? { ...file, kinds: new Set(), sha256, objectPath: `kyb/${session.tenantId}/${sha256}-${randomUUID()}.enc` }
    for (const kind of [file.docType, ...(file.alsoDocTypes ?? [])]) entry.kinds.add(kind)
    byHash.set(sha256, entry)
  }
  const documents = [...byHash.values()]
  const shared = documents
    .filter((file) => file.kinds.size > 1)
    .map((file) => `${file.name}: ${[...file.kinds].map((kind) => REQUESTED_ITEM[kind]).join('; ')}`)
  const note = [input.supplementRemark, ...(shared.length ? ['一份文件对应多项要求 / One file answers several requested items', ...shared] : [])]
    .filter(Boolean)
    .join('\n')

  return db
    .asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1, 'kyb.manage') AS ok`, [session.tenantId])
      if (!allowed.rows[0]?.ok) throw new AppError('forbidden', '只有所有者能提交企业验证')
      const found = await tx.query<{ id: string; status: string }>('SELECT id, status FROM kyb_case WHERE tenant_id = $1 FOR UPDATE', [session.tenantId])
      const kybCase = found.rows[0]
      if (kybCase?.status !== 'NEEDS_INFO') throw new AppError('conflict', 'not_submittable')

      const stored: { fileName: string; docType: string; uploadedOn: string }[] = []
      const known: string[] = []
      for (const file of documents) {
        await writeStorefrontObjectToDisk(root, {
          tenantId: session.tenantId,
          path: file.objectPath,
          body: encryptFile(file.bytes, session.tenantId),
          contentType: 'application/octet-stream',
        })
        const inserted = await tx.query<{ day: string }>(
          `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (tenant_id, case_id, sha256) DO NOTHING
           RETURNING to_char(created_at AT TIME ZONE coalesce((SELECT time_zone FROM tenant WHERE id = app_tenant_id()), 'UTC'), 'YYYY-MM-DD') AS day`,
          [session.tenantId, kybCase.id, file.docType, file.objectPath, file.name, file.type, file.bytes.byteLength, file.sha256, session.userId],
        )
        // the same file again answers nothing
        const day = inserted.rows[0]?.day
        if (!day) {
          known.push(file.name)
          continue
        }
        stored.push({ fileName: file.name, docType: file.docType, uploadedOn: day })
      }
      // nothing of this request is kept: the transaction rolls back and every new object is removed below
      if (known.length) throw new AppError('conflict', 'same_file', { files: known })
      const done = await tx.query<{ submitted_at: Date }>(`UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = $1 AND id = $2 RETURNING submitted_at`, [
        session.tenantId,
        kybCase.id,
      ])
      await noteForReviewers(tx, session, kybCase.id, note)
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, 'kyb.submit', 'kyb_case', $3, '{}'::jsonb)`,
        [session.tenantId, session.userId, kybCase.id],
      )
      return {
        submissionId: kybCase.id,
        submittedAt: done.rows[0]?.submitted_at?.toISOString(),
        reviewMode: 'MANUAL_QUEUE',
        status: 'IN_REVIEW',
        documents: stored,
      }
    })
    .catch(async (error) => {
      const files = documents.map((file) => path.resolve(root, 'objects', ...file.objectPath.split('/')))
      await Promise.all(files.flatMap((file) => [file, `${file}.__meta__.json`]).map((f) => rm(f, { force: true })))
      throw error
    })
}

// 补充说明交给审核人员：与申诉一样记成一张企业验证工单
async function noteForReviewers(tx: Tx, session: AdminSession, caseId: string, remark: string): Promise<void> {
  if (!remark) return
  const ticket = await tx.query<{ id: string }>(
    `INSERT INTO ticket (tenant_id, category, priority, subject, source, opened_by, context)
     VALUES ($1, 'KYB', 'NORMAL', 'KYB submission note', 'ADMIN', $2, $3::jsonb) RETURNING id`,
    [session.tenantId, session.userId, JSON.stringify({ kybCaseId: caseId })],
  )
  await tx.query(`INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'USER', $3, $4)`, [
    session.tenantId,
    ticket.rows[0]?.id,
    session.userId,
    remark,
  ])
}
