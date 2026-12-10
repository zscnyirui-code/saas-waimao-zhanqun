import { AppError, assertCan, isRole, isSiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog } from './helpers.ts'

interface Member {
  readonly tenantId: string
  readonly userId: string
}

interface Segment {
  readonly sourceLocale: string
  readonly targetLocale: string
  readonly sourceText: string
}

function memberContext(member: Member) {
  return { tenantId: assertUuidInput(member.tenantId, 'tenantId'), userId: assertUuidInput(member.userId, 'userId'), actor: 'MEMBER' as const }
}

function validateSegment({ sourceLocale, targetLocale, sourceText }: Segment) {
  if (!isSiteLocale(sourceLocale) || !isSiteLocale(targetLocale) || sourceLocale === targetLocale) {
    throw new AppError('invalid_input', 'translation memory requires two different supported site locales')
  }
  // 空白只用来判断空值，不折叠原文。记忆的键是句段原样，而不是归一化文本。
  assertNonEmptyText(sourceText, 'sourceText')
}

async function checkMemberRole(tx: Tx, mode: 'read' | 'write') {
  const { rows } = await tx.query<{ role: string }>("SELECT role FROM membership WHERE tenant_id=$1 AND user_id=$2 AND status='ACTIVE'", [
    tx.tenantId,
    tx.userId,
  ])
  const role = rows[0]?.role
  if (!isRole(role)) throw new AppError('forbidden', 'active merchant member required')
  assertCan({ role }, 'fact.manage', mode)
}

/** B7-04：成员身份来自调用方已认证的会话，模型/程序不能替商户确认。 */
export function createTranslationMemoryRepository(db: Db) {
  return {
    async lookup(member: Member, segment: Segment): Promise<string | null> {
      const ctx = memberContext(member)
      validateSegment(segment)
      return db.asTenant({ ...ctx, readOnly: true }, async (tx) => {
        await checkMemberRole(tx, 'read')
        const { rows } = await tx.query<{ target_text: string }>(
          `SELECT target_text FROM translation_memory
           WHERE tenant_id=$1 AND source_locale=$2 AND target_locale=$3 AND md5(source_text)=md5($4) AND source_text=$4`,
          [ctx.tenantId, segment.sourceLocale, segment.targetLocale, segment.sourceText],
        )
        return rows[0]?.target_text ?? null
      })
    },

    async confirm(member: Member, segment: Segment & { readonly targetText: string }): Promise<void> {
      const ctx = memberContext(member)
      validateSegment(segment)
      const targetText = assertNonEmptyText(segment.targetText, 'targetText')
      await db.asTenant(ctx, async (tx) => {
        await checkMemberRole(tx, 'write')
        // 0360 的表达式索引保证并发下同一语言对的句段唯一；摘要冲突不能覆盖另一段原文。
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO translation_memory (tenant_id, source_locale, target_locale, source_text, target_text, confirmed_by)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, source_locale, target_locale, md5(source_text)) DO UPDATE
             SET target_text=EXCLUDED.target_text, confirmed_by=EXCLUDED.confirmed_by,
                 confirmed_at=GREATEST(clock_timestamp(),translation_memory.confirmed_at + interval '1 microsecond')
             WHERE translation_memory.source_text=EXCLUDED.source_text
           RETURNING id`,
          [ctx.tenantId, segment.sourceLocale, segment.targetLocale, segment.sourceText, targetText, ctx.userId],
        )
        const id = rows[0]?.id
        if (!id) throw new AppError('conflict', 'translation memory key conflict')
        await insertAuditLog(tx, {
          tenantId: ctx.tenantId,
          actor: { type: 'USER', id: ctx.userId },
          action: 'translation_memory.confirm',
          targetType: 'translation_memory',
          targetId: id,
        })
      })
    },
  }
}
