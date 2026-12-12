// B2 事实账本、源文件登记、FactReader 与 FactUsageRecorder 真实 SQL 仓储实现。

import {
  AppError,
  assertTransition,
  type FactReader,
  type FactRecord,
  type FactSubjectType,
  type FactUsageRecorder,
  factMachine,
  parseFactValue,
} from '@platform/core'
import type { Db } from '@platform/db'
import {
  assertNonEmptyText,
  assertOptionalDateString,
  assertUuidInput,
  inferSourceFileKind,
  insertAuditLog,
  isValidUuid,
  mapFactRow,
  type SqlFactRow,
  toJsonbParam,
} from './helpers.ts'
import type { PgDatabaseRepositories } from './types.ts'

const FACT_SELECT_COLUMNS =
  'id, tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, source_file_id, status, confirmed_by, confirmed_at, valid_until'

// 0340 的 risk_level 由数据库落实行业/自定义属性风险下限。基线无此列。
// 用外层的单行 NULL 作旧库兜底：PostgreSQL 优先解析内层 fact 自己的同名列。
// 只投影读接口所需字段，不把整条 fact（如原文摘录）转为 JSON。
const FACT_READER_ROWS = `(
  SELECT projected.* FROM (VALUES (NULL::text)) AS legacy(risk_level)
  CROSS JOIN LATERAL (
    SELECT ${FACT_SELECT_COLUMNS}, created_at, risk_level AS stored_risk_level FROM fact
  ) AS projected
) AS readable_facts`

export function createFactRepositories(
  db: Db,
): Pick<PgDatabaseRepositories, 'registerSourceFileInDb' | 'createDraftFactInDb' | 'confirmFactInDb' | 'factReaderForTenant' | 'factUsageRecorderForTenant'> {
  const registerSourceFileInDb: PgDatabaseRepositories['registerSourceFileInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = assertUuidInput(input.userId, 'userId')
    const fileName = assertNonEmptyText(input.fileName, 'fileName')
    const mimeType = assertNonEmptyText(input.mimeType, 'mimeType')
    const sha256 = assertNonEmptyText(input.sha256, 'sha256')
    const storageKey = assertNonEmptyText(input.storageKey, 'storageKey')
    const kind = inferSourceFileKind(mimeType, fileName)

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
         VALUES ($1::uuid, $2, $3, $4, $5::bigint, $6, $7, $8::uuid)
         ON CONFLICT (tenant_id, sha256) DO UPDATE
           SET file_name = EXCLUDED.file_name
         RETURNING id`,
        [tenantId, kind, fileName, mimeType, input.sizeBytes, sha256, storageKey, userId],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to persist source_file row')
      }
      return { sourceFileId: row.id }
    })
  }

  const createDraftFactInDb: PgDatabaseRepositories['createDraftFactInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = assertUuidInput(input.userId, 'userId')
    const attributeKey = assertNonEmptyText(input.attributeKey, 'attributeKey')
    const validatedValue = parseFactValue(input.value)
    const subjectId = input.subjectId === null ? null : assertUuidInput(input.subjectId, 'subjectId')
    const sourceFileId = input.sourceFileId === undefined || input.sourceFileId === null ? null : assertUuidInput(input.sourceFileId, 'sourceFileId')
    const validUntil = assertOptionalDateString(input.validUntil, 'validUntil')
    const unit = 'unit' in validatedValue ? (validatedValue.unit ?? null) : null

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<SqlFactRow>(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, source_file_id, status, valid_until)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5::jsonb, $6, $7, $8::uuid, 'DRAFT', $9::date)
         RETURNING ${FACT_SELECT_COLUMNS}`,
        [tenantId, input.subjectType, subjectId, attributeKey, toJsonbParam(validatedValue), unit, input.origin, sourceFileId, validUntil],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to insert draft fact')
      }
      return mapFactRow(row)
    })
  }

  const confirmFactInDb: PgDatabaseRepositories['confirmFactInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const factId = assertUuidInput(input.factId, 'factId')

    // B2-03 人类确认铁律：仅允许 USER 人类主体确认，AI / SYSTEM / BUYER / PROVIDER / STAFF 均拦截
    if (input.actor.type !== 'USER') {
      throw new AppError('forbidden', `actor type ${input.actor.type} is forbidden from confirming facts`)
    }
    const actorUserId = assertUuidInput(input.actor.id, 'actor.id')

    return db.asTenant({ tenantId, userId: actorUserId, actor: actorUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const existingRes = await tx.query<SqlFactRow>(
        `SELECT ${FACT_SELECT_COLUMNS}
         FROM fact
         WHERE id = $1::uuid
         FOR UPDATE`,
        [factId],
      )
      const target = existingRes.rows[0]
      if (!target) {
        throw new AppError('not_found', `fact ${factId} not found in tenant ${tenantId}`)
      }

      assertTransition(factMachine, target.status, 'CONFIRMED', 'human')

      const prevConfirmedRes = await tx.query<{ id: string }>(
        `SELECT id
         FROM fact
         WHERE subject_type = $1
           AND subject_id IS NOT DISTINCT FROM $2::uuid
           AND attribute_key = $3
           AND status = 'CONFIRMED'
           AND id <> $4::uuid
         FOR UPDATE`,
        [target.subject_type, target.subject_id, target.attribute_key, factId],
      )
      const supersededFactId = prevConfirmedRes.rows[0]?.id ?? null

      if (supersededFactId !== null) {
        await tx.query(
          `UPDATE fact
           SET status = 'SUPERSEDED',
               updated_at = now()
           WHERE id = $1::uuid`,
          [supersededFactId],
        )
      }

      const confirmedRes = await tx.query<SqlFactRow>(
        `UPDATE fact
         SET status = 'CONFIRMED',
             confirmed_by = $2::uuid,
             confirmed_at = now(),
             supersedes_id = $3::uuid,
             updated_at = now()
         WHERE id = $1::uuid
         RETURNING ${FACT_SELECT_COLUMNS}`,
        [factId, actorUserId, supersededFactId],
      )
      const confirmedRow = confirmedRes.rows[0]
      if (!confirmedRow) {
        throw new AppError('internal', 'failed to confirm fact')
      }

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: actorUserId },
        action: 'fact.confirm',
        targetType: 'FACT',
        targetId: factId,
        metadata: {
          subjectType: confirmedRow.subject_type,
          attributeKey: confirmedRow.attribute_key,
          supersededFactId,
        },
      })

      return {
        confirmed: mapFactRow(confirmedRow),
        supersededFactId,
      }
    })
  }

  const factReaderForTenant = (tenantId: string, userId?: string): FactReader => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null

    return {
      async getMany(ids: readonly string[]): Promise<Map<string, FactRecord>> {
        const validIds = [...new Set(ids.filter(isValidUuid).map((id) => id.toLowerCase()))]
        const out = new Map<string, FactRecord>()
        if (validIds.length === 0) return out

        const rows = await db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
          const res = await tx.query<SqlFactRow>(
            `SELECT ${FACT_SELECT_COLUMNS}, stored_risk_level
             FROM ${FACT_READER_ROWS}
             WHERE id = ANY($1::uuid[])`,
            [validIds],
          )
          return res.rows
        })

        for (const row of rows) {
          const mapped = mapFactRow(row)
          out.set(mapped.id, mapped)
        }
        return out
      },

      async confirmedFor(subjectType: FactSubjectType, subjectId: string | null): Promise<FactRecord[]> {
        if (subjectId !== null && !isValidUuid(subjectId)) {
          return []
        }
        const normalizedSubjectId = subjectId === null ? null : subjectId.toLowerCase()

        const rows = await db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
          const res = await tx.query<SqlFactRow>(
            `SELECT ${FACT_SELECT_COLUMNS}, stored_risk_level
             FROM ${FACT_READER_ROWS}
             WHERE subject_type = $1
               AND subject_id IS NOT DISTINCT FROM $2::uuid
               AND status = 'CONFIRMED'
               AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)
             ORDER BY attribute_key ASC, created_at ASC`,
            [subjectType, normalizedSubjectId],
          )
          return res.rows
        })

        return rows.map(mapFactRow)
      },
    }
  }

  const factUsageRecorderForTenant = (tenantId: string, userId?: string): FactUsageRecorder => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validUserId = userId ? assertUuidInput(userId, 'userId') : null

    return {
      async replaceUsages(
        consumer: { type: 'PAGE_VERSION' | 'SOCIAL_POST' | 'QUOTE' | 'REPLY'; id: string },
        refs: readonly { factId: string; pointer: string }[],
      ): Promise<void> {
        if (consumer.type !== 'PAGE_VERSION') {
          throw new AppError('invalid_input', `baseline fact_usage only supports PAGE_VERSION, got ${consumer.type}`)
        }
        const specVersionId = assertUuidInput(consumer.id, 'consumer.id')

        await db.asTenant({ tenantId: validTenantId, userId: validUserId, actor: validUserId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
          await tx.query('DELETE FROM fact_usage WHERE spec_version_id = $1::uuid', [specVersionId])

          for (const ref of refs) {
            const factId = assertUuidInput(ref.factId, 'ref.factId')
            if (typeof ref.pointer !== 'string' || (ref.pointer !== '' && !ref.pointer.startsWith('/'))) {
              throw new AppError('invalid_input', `invalid JSON pointer: ${String(ref.pointer)}`)
            }
            await tx.query(
              `INSERT INTO fact_usage (tenant_id, fact_id, spec_version_id, json_pointer)
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
               ON CONFLICT (spec_version_id, json_pointer, fact_id) DO NOTHING`,
              [validTenantId, factId, specVersionId, ref.pointer],
            )
          }
        })
      },
    }
  }

  return {
    registerSourceFileInDb,
    createDraftFactInDb,
    confirmFactInDb,
    factReaderForTenant,
    factUsageRecorderForTenant,
  }
}
