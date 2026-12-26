// D2-04: real PostgreSQL inquiry assignment mode and routing rules (inquiry_setting + inquiry_assignment_rule).
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const CATEGORY_CODE_TO_SLUG: Readonly<Record<string, { readonly slug: string; readonly nameZh: string }>> = {
  SOLAR_STORAGE: { slug: 'solar-storage', nameZh: '光伏储能' },
  INDUSTRIAL_LIGHTING: { slug: 'industrial-lighting', nameZh: '工业照明' },
  CNC_MACHINERY: { slug: 'cnc-machinery', nameZh: '数控机床' },
  PACKAGING: { slug: 'packaging', nameZh: '包装材料' },
  ELECTRONICS: { slug: 'electronics', nameZh: '电子元器件' },
}

const SLUG_TO_CATEGORY_CODE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CATEGORY_CODE_TO_SLUG).map(([code, meta]) => [meta.slug, code]),
)

const ruleInputSchema = z.object({
  id: z.string().max(120).optional(),
  priority: z.number().int().min(1).max(999).optional(),
  position: z.number().int().min(1).max(999).optional(),
  regionCode: z.string().trim().max(16).optional(),
  matchCountry: z.string().trim().max(16).nullable().optional(),
  categoryCode: z.string().trim().max(64).optional(),
  matchCategoryId: z.string().trim().max(64).nullable().optional(),
  assigneeId: z.string().refine(isValidUuid),
  enabled: z.boolean().optional(),
})

const putRulesBodySchema = z.strictObject({
  assignmentMode: z.enum(['MANUAL', 'RULES', 'ROUND_ROBIN']),
  fallbackAssigneeId: z.string().refine(isValidUuid).nullable().optional(),
  rules: z.array(ruleInputSchema).max(100),
})

async function loadInquiryRulesSnapshotInTx(tx: Parameters<Parameters<Awaited<ReturnType<typeof getDb>>['asTenant']>[1]>[0], tenantId: string, userId: string) {
  const me = (
    await tx.query<{ can_view: boolean; can_manage: boolean; role: string }>(
      `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS can_view,
              app_member_can($1::uuid, 'member.manage', 'write') AS can_manage,
              m.role
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE t.id = $1::uuid
          AND m.user_id = $2::uuid
          AND m.status = 'ACTIVE'`,
      [tenantId, userId],
    )
  ).rows[0]
  if (!me?.can_view) return 'forbidden' as const

  const [settingRes, membersRes, rulesRes] = await Promise.all([
    tx.query<{ assignment_mode: 'MANUAL' | 'RULES' | 'ROUND_ROBIN' }>('SELECT assignment_mode FROM inquiry_setting WHERE tenant_id = $1::uuid', [tenantId]),
    tx.query<{ membership_id: string; user_id: string; display_name: string; role: string }>(
      `SELECT m.id::text AS membership_id,
              m.user_id::text AS user_id,
              u.display_name,
              m.role
         FROM membership m
         JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = $1::uuid
          AND m.status = 'ACTIVE'
          AND m.role <> 'VIEWER'
        ORDER BY CASE m.role WHEN 'OWNER' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END, m.created_at ASC`,
      [tenantId],
    ),
    tx.query<{
      id: string
      position: number
      match_country: string | null
      match_category_id: string | null
      category_slug: string | null
      membership_id: string
      assignee_name: string
      enabled: boolean
    }>(
      `SELECT r.id::text AS id,
              r.position,
              r.match_country,
              r.match_category_id::text AS match_category_id,
              pc.slug AS category_slug,
              r.membership_id::text AS membership_id,
              u.display_name AS assignee_name,
              r.enabled
         FROM inquiry_assignment_rule r
         JOIN membership m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id
         JOIN user_account u ON u.id = m.user_id
         LEFT JOIN product_category pc ON pc.tenant_id = r.tenant_id AND pc.id = r.match_category_id
        WHERE r.tenant_id = $1::uuid
        ORDER BY r.position ASC, r.created_at ASC`,
      [tenantId],
    ),
  ])

  const fallbackRow = rulesRes.rows.find((r) => r.position === 999 && r.match_country === null && r.match_category_id === null)
  const explicitRules = rulesRes.rows.filter((r) => r !== fallbackRow)

  return {
    assignmentMode: settingRes.rows[0]?.assignment_mode ?? 'MANUAL',
    role: me.role.toLowerCase(),
    canWrite: me.can_manage && me.role !== 'VIEWER',
    fallbackAssigneeId: fallbackRow?.membership_id ?? null,
    members: membersRes.rows.map((m) => ({
      id: m.membership_id,
      membershipId: m.membership_id,
      userId: m.user_id,
      displayName: m.display_name,
      role: m.role,
    })),
    rules: explicitRules.map((r, idx) => ({
      id: r.id,
      priority: idx + 1,
      position: r.position,
      regionCode: regionOf(r.match_country),
      categoryCode: r.category_slug ? (SLUG_TO_CATEGORY_CODE[r.category_slug] ?? r.category_slug.toUpperCase()) : 'ALL',
      assigneeId: r.membership_id,
      assigneeName: r.assignee_name,
      enabled: r.enabled,
    })),
  }
}

// match_country is two letters: the three-letter region groups are stored under ISO 3166 user-assigned codes,
// which no buyer can have. Their member countries are listed in the intake trigger (migration 1202).
const REGION_GROUP_CODES: Readonly<Record<string, string>> = { SEA: 'XS', MEA: 'XM', LATAM: 'XL' }
const regionOf = (stored: string | null) => Object.keys(REGION_GROUP_CODES).find((region) => REGION_GROUP_CODES[region] === stored) ?? stored ?? 'ALL'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const db = await getDb()
    const snapshot = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      loadInquiryRulesSnapshotInTx(tx, session.tenantId, session.userId),
    )
    if (snapshot === 'forbidden') return jsonFailure('forbidden')
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const parsed = putRulesBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { assignmentMode, fallbackAssigneeId, rules } = parsed.data
    const db = await getDb()

    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const me = (
        await tx.query<{ can_manage: boolean }>(
          `SELECT app_member_can($1::uuid, 'member.manage', 'write') AS can_manage
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
            WHERE t.id = $1::uuid
              AND m.user_id = $2::uuid
              AND m.status = 'ACTIVE'
              AND t.status IN ('ONBOARDING', 'ACTIVE')`,
          [session.tenantId, session.userId],
        )
      ).rows[0]
      if (!me?.can_manage) return 'forbidden' as const

      const validMembersRes = await tx.query<{ id: string }>(
        "SELECT id::text AS id FROM membership WHERE tenant_id = $1::uuid AND status = 'ACTIVE' AND role <> 'VIEWER'",
        [session.tenantId],
      )
      const validMemberIds = new Set(validMembersRes.rows.map((r) => r.id.toLowerCase()))

      if (fallbackAssigneeId && !validMemberIds.has(fallbackAssigneeId.toLowerCase())) {
        return 'invalid_input' as const
      }

      const resolvedRules: Array<{
        readonly position: number
        readonly matchCountry: string | null
        readonly matchCategoryId: string | null
        readonly membershipId: string
        readonly enabled: boolean
      }> = []

      for (let idx = 0; idx < rules.length; idx++) {
        const rule = rules[idx]
        if (!rule) continue
        if (!validMemberIds.has(rule.assigneeId.toLowerCase())) return 'invalid_input' as const

        const rawCountry = (rule.matchCountry ?? rule.regionCode ?? 'ALL').trim().toUpperCase()
        let matchCountry: string | null = null
        if (rawCountry && rawCountry !== 'ALL') {
          const stored = REGION_GROUP_CODES[rawCountry] ?? rawCountry
          if (!/^[A-Z]{2}$/.test(stored)) return 'invalid_input' as const
          matchCountry = stored
        }

        const rawCategory = (rule.matchCategoryId ?? rule.categoryCode ?? 'ALL').trim()
        let matchCategoryId: string | null = null
        if (rawCategory && rawCategory.toUpperCase() !== 'ALL') {
          if (UUID_EXACT_RE.test(rawCategory)) {
            const catCheck = await tx.query('SELECT 1 FROM product_category WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, rawCategory])
            if (!catCheck.rows.length) return 'invalid_input' as const
            matchCategoryId = rawCategory
          } else {
            const preset = CATEGORY_CODE_TO_SLUG[rawCategory.toUpperCase()]
            if (!preset) return 'invalid_input' as const
            const catRes = await tx.query<{ id: string }>(
              `INSERT INTO product_category (tenant_id, name_zh, slug)
               VALUES ($1::uuid, $2, $3)
               ON CONFLICT (tenant_id, slug) DO UPDATE SET slug = EXCLUDED.slug
               RETURNING id::text AS id`,
              [session.tenantId, preset.nameZh, preset.slug],
            )
            matchCategoryId = catRes.rows[0]?.id ?? null
          }
        }

        resolvedRules.push({
          position: idx + 1,
          matchCountry,
          matchCategoryId,
          membershipId: rule.assigneeId,
          enabled: rule.enabled !== false,
        })
      }

      await tx.query(
        `INSERT INTO inquiry_setting (tenant_id, assignment_mode)
         VALUES ($1::uuid, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET assignment_mode = EXCLUDED.assignment_mode`,
        // the page has no mode switch and sends the stored mode back; saved rules must take effect
        [session.tenantId, assignmentMode === 'MANUAL' && (resolvedRules.length > 0 || fallbackAssigneeId) ? 'RULES' : assignmentMode],
      )

      await tx.query('DELETE FROM inquiry_assignment_rule WHERE tenant_id = $1::uuid', [session.tenantId])

      for (const r of resolvedRules) {
        await tx.query(
          `INSERT INTO inquiry_assignment_rule (tenant_id, position, match_country, match_category_id, membership_id, enabled)
           VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6)`,
          [session.tenantId, r.position, r.matchCountry, r.matchCategoryId, r.membershipId, r.enabled],
        )
      }

      const hasUnconditionalForFallback =
        fallbackAssigneeId !== null &&
        fallbackAssigneeId !== undefined &&
        resolvedRules.some((r) => r.matchCountry === null && r.matchCategoryId === null && r.membershipId.toLowerCase() === fallbackAssigneeId.toLowerCase())

      if (fallbackAssigneeId && !hasUnconditionalForFallback) {
        await tx.query(
          `INSERT INTO inquiry_assignment_rule (tenant_id, position, match_country, match_category_id, membership_id, enabled)
           VALUES ($1::uuid, 999, NULL, NULL, $2::uuid, true)`,
          [session.tenantId, fallbackAssigneeId],
        )
      }

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'inquiry.assignment_rules_updated', 'inquiry_setting', $1::uuid, $3::jsonb)`,
        [session.tenantId, session.userId, JSON.stringify({ assignmentMode, ruleCount: resolvedRules.length })],
      )

      return await loadInquiryRulesSnapshotInTx(tx, session.tenantId, session.userId)
    })

    if (outcome === 'forbidden') return jsonFailure('forbidden')
    if (outcome === 'invalid_input') return jsonFailure('invalid_input')
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
