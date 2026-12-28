// 运营台租户目录与 360 只读巡检：将脱敏短码（TNT-XXXXXX）、slug 或 UUID 解析为真实租户 UUID。
import { AppError } from '@platform/core'
import { toShortEntityRef } from '@/app/tenant-directory/tenant-directory-model'
import type { getOpsDb } from '@/server/db'
import { isValidOpsUuid } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export async function resolveOpsTenantIdentifierInDb(
  db: OpsDb,
  input: {
    readonly staffId: string
    readonly rawIdentifier: string
    readonly reason: string
    readonly qaTenantIds?: readonly string[]
  },
): Promise<string> {
  const trimmed = input.rawIdentifier.trim()
  if (!trimmed) throw new AppError('not_found', 'Tenant not found')

  if (isValidOpsUuid(trimmed)) {
    const lower = trimmed.toLowerCase()
    if (input.qaTenantIds && !input.qaTenantIds.includes(lower)) {
      throw new AppError('not_found', 'Tenant not found')
    }
    return lower
  }

  const [match, ...others] = await resolveOpsTenantMatchesInDb(db, input)
  if (!match) throw new AppError('not_found', 'Tenant not found')
  if (others.length > 0) throw new AppError('conflict', 'Several tenants share this code')
  return match
}

/** Every tenant a slug or short code names; two tenants can share a short code. */
export async function resolveOpsTenantMatchesInDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly rawIdentifier: string; readonly reason: string; readonly qaTenantIds?: readonly string[] },
): Promise<readonly string[]> {
  const rawStr = String(input.rawIdentifier.trim())
  const upper = rawStr.toUpperCase()
  const lower = rawStr.toLowerCase()

  return db.asPlatform({ staffId: input.staffId, reason: input.reason }, async (tx) => {
    const res = await tx.query<{ id: string; slug: string }>(
      `SELECT id::text AS id, slug
         FROM tenant
        WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))`,
      [input.qaTenantIds ?? null],
    )
    return res.rows
      .filter((row) => row.slug.toLowerCase() === lower || toShortEntityRef(row.id.toLowerCase(), 'TNT').toUpperCase() === upper)
      .map((row) => row.id.toLowerCase())
  })
}
