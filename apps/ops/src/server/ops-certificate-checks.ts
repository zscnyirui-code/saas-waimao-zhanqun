// B2-05: a staff member compares a merchant's certificate file with what the merchant recorded, and marks it checked or
// refused. The check columns of fact_evidence are written only here (the platform role); every open and decision is audited.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { AppError } from '@platform/core'
import type { Db } from '../../../../packages/db/src/index.ts'
import { CERTIFICATE_WORDS, certificateScopeLine, schemeTitle } from '../../../admin/src/lib/certificate-words.ts'
import { certificateName } from '../../../admin/src/lib/fact-attributes.ts'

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
  /** the line the public certificates page would show once passed */
  readonly publicWording?: { readonly en: string; readonly 'zh-CN': string }
  readonly holderIsSelf: boolean
  readonly validFrom: string | null
  readonly validUntil: string | null
  /** past its expiry date: it can only be refused */
  readonly ended: boolean
  readonly fileName: string | null
  readonly fileScanned: boolean
  readonly letterName: string | null
  readonly letterScanned: boolean
  /** every fact that passing this record would let the site say */
  readonly facts: readonly { readonly name: string; readonly value: string; readonly product: string | null }[]
}

/** A decision must match the record and the linked facts as the staff member saw them. */
const VERSION_SQL = `to_char(c.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || ':' || md5(coalesce((
  SELECT string_agg(e.id::text || f.attribute_key || f.value::text || f.status, ',' ORDER BY e.id)
    FROM fact_evidence e JOIN fact f ON f.tenant_id = e.tenant_id AND f.id = e.fact_id
   WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id), ''))`

interface LinkedFact {
  key: string
  names: Partial<Record<string, string>> | null
  value: Record<string, unknown>
  product: string | null
}

const factOf = (fact: LinkedFact) => ({
  name: fact.names?.['zh-CN'] ?? fact.names?.en ?? certificateName(fact.key) ?? schemeTitle(fact.key.toUpperCase()),
  value: String(Object.entries(fact.value).find(([k]) => k !== 't' && k !== 'unit')?.[1] ?? ''),
  product: fact.product,
})

/** As the certificates page composes it: a scheme of the merchant's own goes under the name of its fact. */
function publicWording(
  locale: 'en' | 'zh-CN',
  cert: Pick<OpsCertificateCheck, 'schemeCode' | 'number' | 'standard' | 'models' | 'holderName' | 'holderIsSelf'> & { claimScope: string },
  facts: readonly { name: string }[],
): string {
  const name = (/^(?:OWN|CERT)_/.test(cert.schemeCode) && facts[0]?.name) || schemeTitle(cert.schemeCode)
  return [name, cert.number, certificateScopeLine(CERTIFICATE_WORDS[locale], { ...cert, applicableModels: cert.models })].filter(Boolean).join(' · ')
}

export async function listCertificateChecksInDb(db: Db, input: { readonly staffId: string }): Promise<readonly OpsCertificateCheck[]> {
  return db.asPlatform({ staffId: input.staffId, reason: '运营台读取待核对的证书' }, async (tx) => {
    const { rows } = await tx.query<Omit<OpsCertificateCheck, 'facts'> & { facts: LinkedFact[]; claimScope: string }>(
      `SELECT replace(c.id::text, '-', '') AS ref, ${VERSION_SQL} AS version, c.claim_scope AS "claimScope",
              t.legal_name AS merchant, c.scheme_code AS "schemeCode", c.cert_number AS number, c.standard, c.issuer,
              c.applicable_models AS models, c.holder_name AS "holderName", c.holder_is_self AS "holderIsSelf",
              to_char(c.valid_from, 'YYYY-MM-DD') AS "validFrom", to_char(c.valid_until, 'YYYY-MM-DD') AS "validUntil",
              coalesce(c.valid_until <= (now() AT TIME ZONE 'UTC')::date, false) AS ended,
              f.file_name AS "fileName", coalesce(f.scan_status = 'CLEAN', false) AS "fileScanned", l.file_name AS "letterName",
              coalesce(l.scan_status = 'CLEAN', false) AS "letterScanned",
              (SELECT coalesce(jsonb_agg(jsonb_build_object('key', x.attribute_key, 'names', d.names, 'value', x.value,
                        'product', p.name_zh || coalesce(' · ' || p.model_no, '')) ORDER BY x.created_at, x.id), '[]'::jsonb)
                 FROM fact x
                 LEFT JOIN custom_attribute_def d ON d.tenant_id = x.tenant_id AND d.key = x.attribute_key
                 LEFT JOIN product p ON p.tenant_id = x.tenant_id AND p.id = x.product_id
                WHERE x.tenant_id = c.tenant_id
                  AND EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = x.tenant_id AND e.fact_id = x.id AND e.certificate_id = c.id)) AS facts
         FROM certificate c
         JOIN tenant t ON t.id = c.tenant_id
         LEFT JOIN source_file f ON f.tenant_id = c.tenant_id AND f.id = c.source_file_id
         LEFT JOIN source_file l ON l.tenant_id = c.tenant_id AND l.id = c.authorization_file_id
        WHERE EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PENDING')
        ORDER BY c.updated_at, c.id
        LIMIT 100`,
    )
    return rows.map((row) => {
      const facts = row.facts.map(factOf)
      return { ...row, facts, publicWording: { en: publicWording('en', row, facts), 'zh-CN': publicWording('zh-CN', row, facts) } }
    })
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
    const { rows } = await tx.query<{ tenant_id: string; version: string; scanned: boolean; letter_ok: boolean; ended: boolean }>(
      `SELECT c.tenant_id::text AS tenant_id, ${VERSION_SQL} AS version,
              coalesce(c.valid_until <= (now() AT TIME ZONE 'UTC')::date, false) AS ended,
              EXISTS (SELECT 1 FROM source_file f WHERE f.tenant_id = c.tenant_id AND f.id = c.source_file_id AND f.scan_status = 'CLEAN') AS scanned,
              (c.authorization_file_id IS NULL OR EXISTS (SELECT 1 FROM source_file l
                 WHERE l.tenant_id = c.tenant_id AND l.id = c.authorization_file_id AND l.scan_status = 'CLEAN')) AS letter_ok
         FROM certificate c WHERE c.id = $1::uuid FOR UPDATE OF c`,
      [certificateId],
    )
    const certificate = rows[0]
    if (!certificate) throw new AppError('not_found', 'certificate not found')
    if (certificate.version !== input.version) throw new AppError('conflict', 'the merchant changed this certificate; read it again')
    if (status === 'PASSED' && certificate.ended) {
      throw new AppError('precondition_failed', 'this certificate has already ended; refuse it and ask for the renewed one')
    }
    if (status === 'PASSED' && !certificate.scanned) throw new AppError('precondition_failed', 'there is no scanned file to check against')
    if (status === 'PASSED' && !certificate.letter_ok) throw new AppError('precondition_failed', 'the authorization letter has not passed the virus scan')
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
    // the owner and those who manage facts hear it: bell, and a mail queued for the notification sweep
    await tx.query(
      `SELECT a6_emit(c.tenant_id, 'certificate.expiring', 'certificate.check:' || c.id || ':' || clock_timestamp()::text,
                      jsonb_build_object('kind', 'certificate_check', 'result', $2::text, 'reason', $3::text,
                        'name', replace(regexp_replace(c.scheme_code, '^((OWN|CERT|X)_)+', ''), '_', ' ') || ' ' || c.cert_number),
                      ARRAY['fact.manage'])
         FROM certificate c WHERE c.id = $1::uuid`,
      [certificateId, status, status === 'FAILED' ? reason : null],
    )
    return { status }
  })
}
