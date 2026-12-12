// B3-06 · 已认证商户的品牌语气仓储，沿用 0350 的单租户一行以及按语言的词表。
import { AppError, isSiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

const PRESETS = ['PROFESSIONAL', 'FRIENDLY', 'TECHNICAL', 'PREMIUM', 'INDUSTRIAL'] as const
export type PgBrandVoicePreset = (typeof PRESETS)[number]
type TermsByLocale = Readonly<Record<string, readonly string[]>>
type Member = { readonly tenantId: string; readonly userId: string }
type Voice = { readonly preset: PgBrandVoicePreset; readonly bannedTerms: TermsByLocale; readonly requiredTerms: TermsByLocale }

export type PgBrandVoice = Voice & { readonly tenantId: string; readonly updatedBy: string | null }

function memberContext(member: Member) {
  return { tenantId: assertUuidInput(member.tenantId, 'tenantId'), userId: assertUuidInput(member.userId, 'userId'), actor: 'MEMBER' as const }
}

async function requireAccess(tx: Tx, tenantId: string, mode: 'read' | 'write') {
  // B3 属于企业资料/事实；让数据库按当前有效成员及已有权限矩阵裁定，不信任调用方传来的角色。
  const { rows } = await tx.query<{ ok: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', $2) AS ok", [tenantId, mode])
  if (!rows[0]?.ok) throw new AppError('forbidden', 'Brand voice access is not permitted')
}

function serializeTerms(value: TermsByLocale): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError('invalid_input', 'Expected a locale-to-terms map')
  const result: Record<string, readonly string[]> = {}
  for (const [locale, terms] of Object.entries(value)) {
    if (!isSiteLocale(locale) || !Array.isArray(terms) || terms.length > 500) throw new AppError('invalid_input', 'Invalid brand voice term list')
    for (const term of terms) {
      if (typeof term !== 'string' || term.trim().length === 0 || [...term].length > 100) throw new AppError('invalid_input', 'Invalid brand voice term')
    }
    result[locale] = [...terms]
  }
  return JSON.stringify(result)
}

const fields = 'tenant_id AS "tenantId", preset, banned_terms AS "bannedTerms", required_terms AS "requiredTerms", updated_by AS "updatedBy"'

/** 接收服务端已认证的租户和成员身份。save 整份替换必用/禁用词表，不修改其他品牌设置。 */
export function createPgBrandVoiceRepository(db: Db) {
  return {
    async get(member: Member): Promise<PgBrandVoice | null> {
      const ctx = memberContext(member)
      return db.asTenant({ ...ctx, readOnly: true }, async (tx) => {
        await requireAccess(tx, ctx.tenantId, 'read')
        const res = await tx.query<PgBrandVoice>(`SELECT ${fields} FROM brand_voice WHERE tenant_id = $1::uuid`, [ctx.tenantId])
        return res.rows[0] ?? null
      })
    },
    async save(input: Member & Voice): Promise<PgBrandVoice> {
      const ctx = memberContext(input)
      return db.asTenant(ctx, async (tx) => {
        await requireAccess(tx, ctx.tenantId, 'write')
        if (!PRESETS.includes(input.preset)) throw new AppError('invalid_input', 'Invalid brand voice preset')
        const res = await tx.query<PgBrandVoice & { id: string }>(
          `INSERT INTO brand_voice (tenant_id, preset, banned_terms, required_terms, updated_by)
           VALUES ($1::uuid, $2, $3::jsonb, $4::jsonb, $5::uuid)
           ON CONFLICT (tenant_id) DO UPDATE SET
             preset = EXCLUDED.preset, banned_terms = EXCLUDED.banned_terms,
             required_terms = EXCLUDED.required_terms, updated_by = EXCLUDED.updated_by
           RETURNING id, ${fields}`,
          [ctx.tenantId, input.preset, serializeTerms(input.bannedTerms), serializeTerms(input.requiredTerms), ctx.userId],
        )
        const row = res.rows[0]
        if (!row) throw new AppError('internal', 'Could not save brand voice')
        const { id, ...voice } = row
        await insertAuditLog(tx, {
          tenantId: ctx.tenantId,
          actor: { type: 'USER', id: ctx.userId },
          action: 'brand.voice.set',
          targetType: 'brand_voice',
          targetId: id,
        })
        return voice
      })
    },
  }
}
