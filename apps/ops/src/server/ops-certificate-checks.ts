// B2-05: a staff member compares a merchant's certificate file with what the merchant recorded, and marks it checked or
// refused. The check columns of fact_evidence are written only here (the platform role); every open and decision is audited.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from '@platform/core'
import type { Db } from '../../../../packages/db/src/index.ts'

const REF_RE = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/

function idOf(ref: unknown): string {
  const parts = typeof ref === 'string' ? REF_RE.exec(ref) : null
  if (!parts) throw new AppError('not_found', 'certificate not found')
  return parts.slice(1).join('-')
}

export interface OpsCertificateCheck {
  /** the certificate, without hyphens */
  readonly ref: string
  /** what a decision has to name: a change by the merchant makes it stale */
  readonly version: string
  readonly merchant: string
  readonly schemeCode: string
  readonly number: string
  readonly standard: string | null
  readonly issuer: string | null
  readonly models: readonly string[]
  readonly holderName: string
  readonly holderIsSelf: boolean
  readonly validFrom: string | null
  readonly validUntil: string | null
  readonly fileName: string | null
  readonly fileScanned: boolean
  readonly letterName: string | null
}

export async function listCertificateChecksInDb(db: Db, input: { readonly staffId: string }): Promise<readonly OpsCertificateCheck[]> {
  return db.asPlatform({ staffId: input.staffId, reason: '运营台读取待核对的证书' }, async (tx) => {
    const { rows } = await tx.query<OpsCertificateCheck>(
      `SELECT replace(c.id::text, '-', '') AS ref, to_char(c.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS version,
              t.legal_name AS merchant, c.scheme_code AS "schemeCode", c.cert_number AS number, c.standard, c.issuer,
              c.applicable_models AS models, c.holder_name AS "holderName", c.holder_is_self AS "holderIsSelf",
              to_char(c.valid_from, 'YYYY-MM-DD') AS "validFrom", to_char(c.valid_until, 'YYYY-MM-DD') AS "validUntil",
              f.file_name AS "fileName", coalesce(f.scan_status = 'CLEAN', false) AS "fileScanned", l.file_name AS "letterName"
         FROM certificate c
         JOIN tenant t ON t.id = c.tenant_id
         LEFT JOIN source_file f ON f.tenant_id = c.tenant_id AND f.id = c.source_file_id
         LEFT JOIN source_file l ON l.tenant_id = c.tenant_id AND l.id = c.authorization_file_id
        WHERE EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PENDING')
        ORDER BY c.updated_at, c.id
        LIMIT 100`,
    )
    return rows
  })
}

export async function openCertificateFileInDb(
  db: Db,
  input: { readonly staffId: string; readonly ref: string; readonly which: 'certificate' | 'authorization' },
): Promise<{ readonly bytes: Buffer; readonly fileName: string }> {
  const certificateId = idOf(input.ref)
  return db.asPlatform({ staffId: input.staffId, reason: '运营台打开商户的证书文件' }, async (tx) => {
    const column = input.which === 'authorization' ? 'authorization_file_id' : 'source_file_id'
    const { rows } = await tx.query<{ tenant_id: string; storage_key: string; sha256: string; scan_status: string }>(
      `SELECT c.tenant_id::text AS tenant_id, f.storage_key, f.sha256, f.scan_status
         FROM certificate c JOIN source_file f ON f.tenant_id = c.tenant_id AND f.id = c.${column}
        WHERE c.id = $1::uuid`,
      [certificateId],
    )
    const file = rows[0]
    if (!file) throw new AppError('not_found', 'certificate file not found')
    if (file.scan_status !== 'CLEAN') throw new AppError('precondition_failed', 'the file has not passed the virus scan')
    const root = path.resolve(process.env.STOREFRONT_STATIC_ROOT?.trim() || '.data/storefront', 'objects')
    const target = path.resolve(root, ...file.storage_key.split('/').filter(Boolean))
    // only this workspace's own uploads
    if (!['intake', 'assets'].some((dir) => target.startsWith(path.join(root, dir, file.tenant_id) + path.sep))) {
      throw new AppError('not_found', 'certificate file not found')
    }
    const bytes = await readFile(target).catch(() => {
      throw new AppError('external_unavailable', 'the stored file cannot be read')
    })
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
      throw new AppError('precondition_failed', 'the stored file failed its integrity check')
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'certificate.file.open', 'certificate', $3::uuid, jsonb_build_object('which', $4::text))`,
      [file.tenant_id, input.staffId, certificateId, input.which],
    )
    const extension = /\.([a-z0-9]{2,5})$/i.exec(file.storage_key)?.[1] ?? 'bin'
    return { bytes, fileName: `${input.which}.${extension}` }
  })
}

export async function decideCertificateCheckInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly ref: unknown
    readonly version: unknown
    readonly decision: unknown
    readonly reason: unknown
  },
): Promise<{ readonly status: 'PASSED' | 'FAILED' }> {
  const certificateId = idOf(input.ref)
  if (input.decision !== 'PASS' && input.decision !== 'REFUSE') throw new AppError('invalid_input', 'decision must be PASS or REFUSE')
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (input.decision === 'REFUSE' && (reason.length < 4 || reason.length > 500)) {
    throw new AppError('invalid_input', 'a refusal needs a reason the merchant can act on')
  }
  const status = input.decision === 'PASS' ? 'PASSED' : 'FAILED'
  return db.asPlatform({ staffId: input.staffId, reason: '运营台核对商户证书' }, async (tx) => {
    const { rows } = await tx.query<{ tenant_id: string; version: string; scanned: boolean }>(
      `SELECT c.tenant_id::text AS tenant_id, to_char(c.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS version,
              EXISTS (SELECT 1 FROM source_file f WHERE f.tenant_id = c.tenant_id AND f.id = c.source_file_id AND f.scan_status = 'CLEAN') AS scanned
         FROM certificate c WHERE c.id = $1::uuid FOR UPDATE OF c`,
      [certificateId],
    )
    const certificate = rows[0]
    if (!certificate) throw new AppError('not_found', 'certificate not found')
    if (certificate.version !== input.version) throw new AppError('conflict', 'the merchant changed this certificate; read it again')
    if (status === 'PASSED' && !certificate.scanned) throw new AppError('precondition_failed', 'there is no scanned file to check against')
    const updated = await tx.query<{ id: string }>(
      `UPDATE fact_evidence SET check_status = $2, checked_at = now(), check_result = jsonb_build_object('reason', $3::text, 'staffId', $4::text)
        WHERE certificate_id = $1::uuid AND EXISTS (
          SELECT 1 FROM fact_evidence p WHERE p.certificate_id = $1::uuid AND p.check_status = 'PENDING')
        RETURNING id`,
      [certificateId, status, status === 'FAILED' ? reason : null, input.staffId],
    )
    // somebody else decided it first
    if (updated.rows.length === 0) throw new AppError('conflict', 'nothing is waiting for a check')
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'certificate.check', 'certificate', $3::uuid,
               jsonb_build_object('status', $4::text, 'reason', $5::text))`,
      [certificate.tenant_id, input.staffId, certificateId, status, status === 'FAILED' ? reason : null],
    )
    return { status }
  })
}
