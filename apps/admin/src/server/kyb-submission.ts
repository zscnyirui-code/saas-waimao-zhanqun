// A4-05 / A4-11：商户所有者提交或补交企业验证（KYB）主体资料、登记证照元数据与最终受益人（UBO / 实际控制人）声明。
// 严格遵循 0130_a4_kyb.sql 的触发器状态机（NOT_SUBMITTED / NEEDS_INFO / REJECTED -> 写入 kyb_document 与 beneficial_owner -> 推进至 IN_REVIEW）
// 与行级安全（app_member_can(tenant_id, 'kyb.manage')），只进人工审核队列（IN_REVIEW），绝不伪造自动升 T1/APPROVED。
import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export const MAX_KYB_LICENSE_BYTES = 10 * 1024 * 1024
const ALLOWED_MIME_SET = new Set(['application/pdf', 'image/jpeg', 'image/png'])
const ALLOWED_EXT_RE = /\.(pdf|jpe?g|png)$/i
const ISO2_COUNTRY_RE = /^[A-Z]{2}$/

export interface KybUboSubmissionItem {
  readonly fullName: string
  readonly nationality: string
  readonly residenceCountry: string
  readonly ownershipBasisPoints: number
  readonly isController: boolean
}

export interface SubmitKybMaterialsInput {
  readonly legalName: string
  readonly countryRegion: string
  readonly registrationNumber: string
  readonly legalRepresentative: string
  readonly registeredAddress?: string
  readonly licenseFile: {
    readonly name: string
    readonly size: number
    readonly type: string
  }
  readonly ubos?: readonly KybUboSubmissionItem[]
  readonly totalBasisPoints?: number
  readonly uboDeclaration: true
  readonly supplementRemark?: string
  readonly isSupplement?: boolean
  readonly isRecheck?: boolean
}

export interface SubmitKybMaterialsResult {
  readonly submissionId: string
  readonly submittedAt: string
  readonly status: 'IN_REVIEW'
  readonly nextPhase: 'IN_REVIEW'
  readonly reviewMode: 'MANUAL_QUEUE'
  readonly reviewRound: number
}

export interface LiveSettingsHydrationSummary {
  readonly companyFallback: {
    readonly nameZh: string
    readonly nameEn: string
    readonly address: string
    readonly timeZone: string
  } | null
  readonly kyb: {
    readonly status: 'NOT_SUBMITTED' | 'IN_REVIEW' | 'NEEDS_INFO' | 'APPROVED' | 'REJECTED' | null
    readonly legalName: string | null
    readonly registrationNumber: string | null
    readonly legalRepresentative: string | null
    readonly licenseFileName: string | null
  } | null
}

function normalizeCountryCode(raw: string, tenantCountryFallback: string): string {
  const upper = raw.trim().toUpperCase()
  if (ISO2_COUNTRY_RE.test(upper)) return upper
  if (upper === 'OTHER' && ISO2_COUNTRY_RE.test(tenantCountryFallback)) return tenantCountryFallback
  throw new AppError('invalid_input', '不支持的注册国家或地区代码')
}

function resolveMimeType(fileName: string, rawType: string): string {
  const cleanType = rawType.trim().toLowerCase()
  if (ALLOWED_MIME_SET.has(cleanType)) return cleanType
  if (/\.pdf$/i.test(fileName)) return 'application/pdf'
  if (/\.png$/i.test(fileName)) return 'image/png'
  if (/\.jpe?g$/i.test(fileName)) return 'image/jpeg'
  throw new AppError('invalid_input', '营业执照仅支持 PDF、JPG 或 PNG 格式')
}

export function validateAndNormalizeKybSubmissionInput(raw: unknown): SubmitKybMaterialsInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('invalid_input', '无效的企业验证请求体')
  }
  const rec = raw as Record<string, unknown>

  const legalName = typeof rec.legalName === 'string' ? rec.legalName.trim() : ''
  const countryRegion = typeof rec.countryRegion === 'string' ? rec.countryRegion.trim().toUpperCase() : ''
  const registrationNumber = typeof rec.registrationNumber === 'string' ? rec.registrationNumber.trim().toUpperCase() : ''
  const legalRepresentative = typeof rec.legalRepresentative === 'string' ? rec.legalRepresentative.trim() : ''
  const registeredAddress = typeof rec.registeredAddress === 'string' ? rec.registeredAddress.trim() : ''
  const supplementRemark = typeof rec.supplementRemark === 'string' ? rec.supplementRemark.trim() : ''

  if (legalName.length < 2 || legalName.length > 200) throw new AppError('invalid_input', '企业法定全称长度无效')
  if (!countryRegion || (!ISO2_COUNTRY_RE.test(countryRegion) && countryRegion !== 'OTHER')) {
    throw new AppError('invalid_input', '注册国家或地区无效')
  }
  if (registrationNumber.length < 4 || registrationNumber.length > 64 || !/^[A-Z0-9][A-Z0-9-]*$/.test(registrationNumber)) {
    throw new AppError('invalid_input', '注册号或统一社会信用代码格式无效')
  }
  if (countryRegion === 'CN' && !/^[A-Z0-9]{15}(?:[A-Z0-9]{3})?$/.test(registrationNumber)) {
    throw new AppError('invalid_input', '中国大陆统一社会信用代码须为 15 或 18 位字母数字')
  }
  if (legalRepresentative.length < 2 || legalRepresentative.length > 120) {
    throw new AppError('invalid_input', '法定代表人姓名长度无效')
  }
  if (registeredAddress.length > 400) {
    throw new AppError('invalid_input', '注册地址过长')
  }
  if (rec.uboDeclaration !== true) {
    throw new AppError('invalid_input', '必须勾选最终受益人真实性声明')
  }
  if (supplementRemark.length > 1000) {
    throw new AppError('invalid_input', '补充说明过长')
  }

  const rawFile = rec.licenseFile
  if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
    throw new AppError('invalid_input', '缺少营业执照或登记证文件元数据')
  }
  const fileObj = rawFile as Record<string, unknown>
  const fileName = typeof fileObj.name === 'string' ? fileObj.name.trim() : ''
  const fileSize = typeof fileObj.size === 'number' ? fileObj.size : Number.NaN
  const fileType = typeof fileObj.type === 'string' ? fileObj.type.trim() : ''
  if (!fileName || fileName.length > 240) throw new AppError('invalid_input', '证照文件名无效')
  if (!Number.isInteger(fileSize) || fileSize <= 0 || fileSize > MAX_KYB_LICENSE_BYTES) {
    throw new AppError('invalid_input', '证照文件大小须在 1B 至 10MB 之间')
  }
  if (!ALLOWED_MIME_SET.has(fileType.toLowerCase()) && !ALLOWED_EXT_RE.test(fileName)) {
    throw new AppError('invalid_input', '证照文件格式不支持')
  }
  const normalizedMime = resolveMimeType(fileName, fileType)

  let normalizedUbos: KybUboSubmissionItem[] | undefined
  if (rec.ubos !== undefined) {
    if (!Array.isArray(rec.ubos) || rec.ubos.length === 0 || rec.ubos.length > 20) {
      throw new AppError('invalid_input', '最终受益人列表数量无效')
    }
    let sumBps = 0
    normalizedUbos = rec.ubos.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new AppError('invalid_input', '受益人条目格式无效')
      }
      const u = item as Record<string, unknown>
      const fullName = typeof u.fullName === 'string' ? u.fullName.trim() : ''
      const nationality = typeof u.nationality === 'string' ? u.nationality.trim().toUpperCase() : ''
      const residenceCountry = typeof u.residenceCountry === 'string' ? u.residenceCountry.trim().toUpperCase() : ''
      const bps =
        typeof u.ownershipBasisPoints === 'number' && Number.isInteger(u.ownershipBasisPoints)
          ? u.ownershipBasisPoints
          : typeof u.ownershipPct === 'number' && Number.isFinite(u.ownershipPct)
            ? Math.round(u.ownershipPct * 100)
            : Number.NaN
      if (fullName.length < 2 || fullName.length > 120) throw new AppError('invalid_input', '受益人姓名无效')
      if (!nationality || (!ISO2_COUNTRY_RE.test(nationality) && nationality !== 'OTHER')) {
        throw new AppError('invalid_input', '受益人国籍代码无效')
      }
      if (!residenceCountry || (!ISO2_COUNTRY_RE.test(residenceCountry) && residenceCountry !== 'OTHER')) {
        throw new AppError('invalid_input', '受益人常住地代码无效')
      }
      if (!Number.isInteger(bps) || bps <= 0 || bps > 10_000) {
        throw new AppError('invalid_input', '受益人持股比例基点无效')
      }
      sumBps += bps
      return {
        fullName,
        nationality,
        residenceCountry,
        ownershipBasisPoints: bps,
        isController: Boolean(u.isController),
      }
    })
    if (sumBps !== 10_000 || (rec.totalBasisPoints !== undefined && rec.totalBasisPoints !== 10_000)) {
      throw new AppError('invalid_input', '受益人持股比例合计必须精确等于 100.00%（10000 基点）')
    }
  }

  return {
    legalName,
    countryRegion,
    registrationNumber,
    legalRepresentative,
    ...(registeredAddress ? { registeredAddress } : {}),
    licenseFile: {
      name: fileName,
      size: fileSize,
      type: normalizedMime,
    },
    ...(normalizedUbos ? { ubos: normalizedUbos, totalBasisPoints: 10_000 } : {}),
    uboDeclaration: true,
    ...(supplementRemark ? { supplementRemark } : {}),
    isSupplement: Boolean(rec.isSupplement),
    isRecheck: Boolean(rec.isRecheck),
  }
}

export async function submitKybMaterials(db: Db, session: AdminSession, input: SubmitKybMaterialsInput): Promise<SubmitKybMaterialsResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'kyb.manage', 'write') AS ok`, [session.tenantId])
    if (!allowed.rows[0]?.ok) {
      throw new AppError('forbidden', '只有企业所有者可以提交企业验证材料')
    }

    const tenantRes = await tx.query<{ country: string; existing_address: string | null; has_credited_topup: boolean }>(
      `SELECT t.country::text AS country,
              p.registered_address AS existing_address,
              EXISTS (SELECT 1 FROM topup tp WHERE tp.tenant_id = t.id AND tp.status = 'CREDITED') AS has_credited_topup
         FROM tenant t
         LEFT JOIN company_profile p ON p.tenant_id = t.id
        WHERE t.id = $1::uuid`,
      [session.tenantId],
    )
    const tenantRow = tenantRes.rows[0]
    if (!tenantRow) throw new AppError('forbidden', '当前工作区不存在或不可用')
    if (!tenantRow.has_credited_topup) {
      throw new AppError('precondition_failed', '提交企业验证前需先完成首次充值入账（R-063）')
    }

    const tenantCountry = tenantRow.country.trim().toUpperCase()
    const registrationCountry = normalizeCountryCode(input.countryRegion, tenantCountry)

    const existingRes = await tx.query<{
      id: string
      status: string
      review_round: number
      appeal_used: boolean
      registered_address: string | null
    }>(
      `SELECT id::text AS id, status, review_round, appeal_used, registered_address
         FROM kyb_case
        WHERE tenant_id = $1::uuid
        FOR UPDATE`,
      [session.tenantId],
    )
    const existing = existingRes.rows[0]

    if (existing && (existing.status === 'IN_REVIEW' || existing.status === 'APPROVED' || (existing.status === 'REJECTED' && existing.appeal_used))) {
      throw new AppError('conflict', '当前企业验证案件处于审核中、已通过或已用尽申诉次数，无法直接覆盖提交')
    }

    const resolvedAddress =
      input.registeredAddress?.trim() ||
      existing?.registered_address?.trim() ||
      tenantRow.existing_address?.trim() ||
      `${input.legalName} (${registrationCountry})`

    let caseId: string
    if (!existing) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO kyb_case (
           tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address
         )
         VALUES ($1::uuid, 'NOT_SUBMITTED', $2, $3, $4, $5, $6)
         RETURNING id::text AS id`,
        [session.tenantId, registrationCountry, input.registrationNumber, input.legalName, input.legalRepresentative, resolvedAddress],
      )
      caseId = inserted.rows[0]?.id ?? ''
    } else {
      caseId = existing.id
      await tx.query(
        `UPDATE kyb_case
            SET registration_country = $3,
                registration_no = $4,
                legal_name = $5,
                legal_representative = $6,
                registered_address = $7
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, caseId, registrationCountry, input.registrationNumber, input.legalName, input.legalRepresentative, resolvedAddress],
      )
      await tx.query('DELETE FROM beneficial_owner WHERE tenant_id = $1::uuid AND case_id = $2::uuid', [session.tenantId, caseId])
    }

    const docSha256 = createHash('sha256')
      .update(JSON.stringify([session.tenantId, caseId, input.registrationNumber, input.licenseFile.name, input.licenseFile.size, input.licenseFile.type]))
      .digest('hex')
    const storageKey = `kyb-restricted/${session.tenantId}/${caseId}/${docSha256}`

    await tx.query(
      `INSERT INTO kyb_document (
         tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256, uploaded_by
       )
       VALUES ($1::uuid, $2::uuid, 'REGISTRATION_CERT', $3, $4, $5, $6, $7, $8::uuid)
       ON CONFLICT (tenant_id, case_id, sha256) DO NOTHING`,
      [session.tenantId, caseId, storageKey, input.licenseFile.name, input.licenseFile.type, input.licenseFile.size, docSha256, session.userId],
    )

    if (input.ubos && input.ubos.length > 0) {
      const qualifying = input.ubos
        .map((u) => ({
          fullName: u.fullName,
          nationality: normalizeCountryCode(u.nationality, registrationCountry),
          residenceCountry: normalizeCountryCode(u.residenceCountry, registrationCountry),
          isUbo: u.ownershipBasisPoints >= 2500,
          isController: u.isController,
          ownershipPct: Number((u.ownershipBasisPoints / 100).toFixed(2)),
          basisPoints: u.ownershipBasisPoints,
        }))
        .filter((u) => u.isUbo || u.isController)

      if (qualifying.length > 0) {
        for (const owner of qualifying) {
          await tx.query(
            `INSERT INTO beneficial_owner (
               tenant_id, case_id, full_name, is_ubo, is_controller, ownership_pct, nationality, residence_country
             )
             VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)`,
            [session.tenantId, caseId, owner.fullName, owner.isUbo, owner.isController, owner.ownershipPct, owner.nationality, owner.residenceCountry],
          )
        }
      } else {
        const largest = [...input.ubos].sort((a, b) => b.ownershipBasisPoints - a.ownershipBasisPoints)[0]
        if (largest) {
          await tx.query(
            `INSERT INTO beneficial_owner (
               tenant_id, case_id, full_name, is_ubo, is_controller, ownership_pct, nationality, residence_country
             )
             VALUES ($1::uuid, $2::uuid, $3, false, true, $4, $5, $6)`,
            [
              session.tenantId,
              caseId,
              largest.fullName,
              Number((largest.ownershipBasisPoints / 100).toFixed(2)),
              normalizeCountryCode(largest.nationality, registrationCountry),
              normalizeCountryCode(largest.residenceCountry, registrationCountry),
            ],
          )
        }
      }
    } else {
      await tx.query(
        `INSERT INTO beneficial_owner (
           tenant_id, case_id, full_name, is_ubo, is_controller, ownership_pct, nationality, residence_country
         )
         VALUES ($1::uuid, $2::uuid, $3, false, true, NULL, $4, $5)`,
        [session.tenantId, caseId, input.legalRepresentative, registrationCountry, registrationCountry],
      )
    }

    const transitioned = await tx.query<{ status: 'IN_REVIEW'; review_round: number; submitted_at: Date }>(
      `UPDATE kyb_case
          SET status = 'IN_REVIEW'
        WHERE tenant_id = $1::uuid AND id = $2::uuid
        RETURNING status, review_round, submitted_at`,
      [session.tenantId, caseId],
    )
    const row = transitioned.rows[0]
    if (!row) throw new AppError('external_unavailable', '更新企业验证状态失败')

    if (input.supplementRemark) {
      const ticketId = randomUUID()
      await tx.query(
        `INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by, context)
         VALUES ($1::uuid, $2::uuid, 'KYB', 'NORMAL', 'KYB submission supplement note', 'ADMIN', $3::uuid, $4::jsonb)`,
        [ticketId, session.tenantId, session.userId, JSON.stringify({ kybCaseId: caseId, reviewRound: row.review_round })],
      )
      await tx.query(
        `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
         VALUES ($1::uuid, $2::uuid, 'USER', $3::uuid, $4)`,
        [session.tenantId, ticketId, session.userId, input.supplementRemark],
      )
    }

    const submittedAtIso = row.submitted_at.toISOString()
    const shortHash = createHash('sha256').update(`${caseId}:${submittedAtIso}:${row.review_round}`).digest('hex').slice(0, 6).toUpperCase()
    const submissionId = `SUB-${shortHash}`

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, $3, 'kyb_case', $4::uuid, $5::jsonb)`,
      [
        session.tenantId,
        session.userId,
        input.isSupplement ? 'kyb.supplement_submitted' : 'kyb.submitted',
        caseId,
        JSON.stringify({
          submissionRef: submissionId,
          reviewRound: row.review_round,
          registrationCountry,
          uboCount: input.ubos?.length ?? 1,
          isSupplement: Boolean(input.isSupplement),
          isRecheck: Boolean(input.isRecheck),
        }),
      ],
    )

    return {
      submissionId,
      submittedAt: submittedAtIso,
      status: 'IN_REVIEW',
      nextPhase: 'IN_REVIEW',
      reviewMode: 'MANUAL_QUEUE',
      reviewRound: row.review_round,
    }
  })
}

export async function loadLiveSettingsHydrationSummary(db: Db, session: AdminSession): Promise<LiveSettingsHydrationSummary | null> {
  try {
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const tenantRes = await tx.query<{
        legal_name: string | null
        display_name_zh: string | null
        time_zone: string
        registered_address: string | null
        can_kyb: boolean
      }>(
        `SELECT t.legal_name,
                t.display_name_zh,
                t.time_zone,
                p.registered_address,
                app_member_can(t.id, 'kyb.manage', 'read') AS can_kyb
           FROM tenant t
           LEFT JOIN company_profile p ON p.tenant_id = t.id
          WHERE t.id = $1::uuid`,
        [session.tenantId],
      )
      const tRow = tenantRes.rows[0]
      if (!tRow) return null

      let kyb: LiveSettingsHydrationSummary['kyb'] = null
      if (tRow.can_kyb) {
        const kybRes = await tx.query<{
          status: 'NOT_SUBMITTED' | 'IN_REVIEW' | 'NEEDS_INFO' | 'APPROVED' | 'REJECTED'
          legal_name: string | null
          registration_no: string | null
          legal_representative: string | null
          registered_address: string | null
          license_file_name: string | null
        }>(
          `SELECT k.status,
                  k.legal_name,
                  k.registration_no,
                  k.legal_representative,
                  k.registered_address,
                  (SELECT d.file_name
                     FROM kyb_document d
                    WHERE d.tenant_id = k.tenant_id
                      AND d.case_id = k.id
                      AND d.doc_type = 'REGISTRATION_CERT'
                      AND d.purged_at IS NULL
                    ORDER BY d.created_at DESC
                    LIMIT 1) AS license_file_name
             FROM kyb_case k
            WHERE k.tenant_id = $1::uuid
            LIMIT 1`,
          [session.tenantId],
        )
        const kRow = kybRes.rows[0]
        kyb = kRow
          ? {
              status: kRow.status,
              legalName: kRow.legal_name,
              registrationNumber: kRow.registration_no,
              legalRepresentative: kRow.legal_representative,
              licenseFileName: kRow.license_file_name,
            }
          : {
              status: null,
              legalName: null,
              registrationNumber: null,
              legalRepresentative: null,
              licenseFileName: null,
            }
      }

      return {
        companyFallback: {
          nameZh: tRow.display_name_zh ?? '',
          nameEn: tRow.legal_name ?? '',
          address: tRow.registered_address ?? '',
          timeZone: tRow.time_zone || 'UTC',
        },
        kyb,
      }
    })
  } catch {
    return null
  }
}
