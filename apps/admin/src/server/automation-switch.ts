// 自动化停止开关（automation_switch）的读写：GET/PUT/POST /api/automation/pause、GET status、POST resume 共用。
// automation_switch / platform_automation_switch、app_user 会话 RLS、app_member_can('autopilot.grant', 'write') 与 audit_log。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

type DbScope = 'ALL' | 'social.post'
type FrontendScope = 'all_automation' | 'social_dispatch'
type PausedBy = 'TENANT' | 'PLATFORM' | null
type ActorRoleLower = 'owner' | 'admin' | 'editor' | 'operator' | 'viewer'

const putPauseBodySchema = z
  .object({
    paused: z.boolean(),
    scope: z.enum(['all_automation', 'social_dispatch', 'ALL', 'social.post']).optional(),
    reason: z.string().trim().max(500).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict()

interface ActiveSwitchRow {
  readonly id: string
  readonly scope: string
  readonly paused_by_type: 'TENANT' | 'PLATFORM'
  readonly reason: string | null
  readonly paused_at: Date | string
}

interface PlatformSwitchRow {
  readonly id: string
  readonly scope_type: 'ALL' | 'FEATURE' | 'INDUSTRY'
  readonly scope_key: string
  readonly reason: string
  readonly paused_at: Date | string
}

interface MemberContextRow {
  readonly role: string
  readonly industry_pack: string
  readonly can_manage: boolean
}

function toDbScope(raw: 'all_automation' | 'social_dispatch' | 'ALL' | 'social.post'): DbScope {
  if (raw === 'social_dispatch' || raw === 'social.post') return 'social.post'
  return 'ALL'
}

function toFrontendScope(dbScope: string): FrontendScope {
  if (dbScope === 'social.post' || dbScope === 'social_dispatch') return 'social_dispatch'
  return 'all_automation'
}

function toActorRole(raw: string): ActorRoleLower {
  switch (raw.toUpperCase()) {
    case 'OWNER':
      return 'owner'
    case 'ADMIN':
      return 'admin'
    case 'EDITOR':
      return 'editor'
    case 'VIEWER':
      return 'viewer'
    default:
      return 'operator'
  }
}

function toIsoString(raw: Date | string | null | undefined): string | null {
  if (!raw) return null
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString()
  const parsed = Date.parse(raw)
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
}

type TxLike = {
  query: <R = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<{ rows: R[] }>
}

async function readMemberContext(tx: TxLike, tenantId: string, userId: string, forShare: boolean): Promise<MemberContextRow | null> {
  const lockClause = forShare ? ' FOR SHARE OF t, m' : ''
  const { rows } = await tx.query<MemberContextRow>(
    `SELECT m.role,
            t.industry_pack,
            app_member_can($1::uuid, 'autopilot.grant', 'write') AS can_manage
     FROM membership m
     JOIN tenant t ON t.id = m.tenant_id
     WHERE t.id = $1::uuid
       AND m.user_id = $2::uuid
       AND m.status = 'ACTIVE'
       AND t.status IN ('ACTIVE', 'ONBOARDING')${lockClause}`,
    [tenantId, userId],
  )
  return rows[0] ?? null
}

async function readPauseSnapshot(tx: TxLike, tenantId: string, ctx: MemberContextRow) {
  const [{ rows: switchRows }, { rows: platformRows }, { rows: socialCountRows }] = await Promise.all([
    tx.query<ActiveSwitchRow>(
      `SELECT id, scope, paused_by_type, reason, paused_at
       FROM automation_switch
       WHERE tenant_id = $1::uuid
         AND resumed_at IS NULL
       ORDER BY (paused_by_type = 'PLATFORM') DESC, (scope = 'ALL') DESC, paused_at DESC, id DESC`,
      [tenantId],
    ),
    tx.query<PlatformSwitchRow>(
      `SELECT id, scope_type, scope_key, reason, paused_at
       FROM platform_automation_switch
       WHERE resumed_at IS NULL
         AND (scope_type = 'ALL' OR (scope_type = 'INDUSTRY' AND scope_key = $1))
       ORDER BY (scope_type = 'ALL') DESC, paused_at DESC, id DESC`,
      [ctx.industry_pack],
    ),
    tx.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM social_post
       WHERE tenant_id = $1::uuid
         AND status = 'SCHEDULED'`,
      [tenantId],
    ),
  ])

  const tenantSwitches = switchRows.filter((r) => r.paused_by_type === 'TENANT')
  const tenantPlatformSwitches = switchRows.filter((r) => r.paused_by_type === 'PLATFORM')
  const platformPaused = tenantPlatformSwitches.length > 0 || platformRows.length > 0
  const tenantPaused = tenantSwitches.length > 0
  const paused = platformPaused || tenantPaused

  const primaryTenantRow = tenantPlatformSwitches[0] ?? tenantSwitches[0] ?? null
  const primaryPlatformGlobalRow = platformRows[0] ?? null

  const pausedBy: PausedBy = platformPaused ? 'PLATFORM' : tenantPaused ? 'TENANT' : null
  const primaryDbScope = primaryTenantRow
    ? primaryTenantRow.scope
    : primaryPlatformGlobalRow
      ? primaryPlatformGlobalRow.scope_type === 'FEATURE'
        ? primaryPlatformGlobalRow.scope_key
        : 'ALL'
      : null
  const primaryFrontendScope = primaryDbScope ? toFrontendScope(primaryDbScope) : null
  const primaryReason = primaryTenantRow?.reason ?? primaryPlatformGlobalRow?.reason ?? null
  const primaryPausedAt = toIsoString(primaryTenantRow?.paused_at ?? primaryPlatformGlobalRow?.paused_at ?? null)
  const receiptId = primaryTenantRow?.id ?? primaryPlatformGlobalRow?.id ?? null

  const socialPendingCount = Number(socialCountRows[0]?.cnt ?? 0)

  const switches = [
    ...switchRows.map((row) => ({
      id: row.id,
      scope: toFrontendScope(row.scope),
      dbScope: row.scope,
      pausedBy: row.paused_by_type,
      reason: row.reason,
      pausedAt: toIsoString(row.paused_at),
    })),
    ...platformRows.map((row) => ({
      id: row.id,
      scope: toFrontendScope(row.scope_type === 'FEATURE' ? row.scope_key : 'ALL'),
      dbScope: row.scope_type === 'FEATURE' ? row.scope_key : 'ALL',
      pausedBy: 'PLATFORM' as const,
      reason: row.reason,
      pausedAt: toIsoString(row.paused_at),
    })),
  ]

  return {
    paused,
    scope: primaryFrontendScope,
    activeScope: primaryFrontendScope,
    dbScope: primaryDbScope,
    pausedBy,
    tenantPaused,
    platformPaused,
    reason: primaryReason,
    pausedAt: primaryPausedAt,
    pausedAtIso: primaryPausedAt,
    resumedAt: null,
    receiptId,
    role: toActorRole(ctx.role),
    canManage: Boolean(ctx.can_manage),
    queueCounts: {
      socialPendingCount,
      followUpScheduledCount: 0,
      weeklyReportScheduledCount: 0,
      withdrawnDuringPauseCount: 0,
    },
    switches,
  }
}

export async function readSwitch(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const ctx = await readMemberContext(tx, session.tenantId, session.userId, false)
      if (!ctx) return jsonFailure('forbidden')
      const snapshot = await readPauseSnapshot(tx, session.tenantId, ctx)
      return jsonOk(snapshot)
    })
  } catch (error) {
    return mapRouteError(error)
  }
}

/** `forced` is the POST pause/resume form: the path says which way, so the body carries no `paused`. */
export async function writeSwitch(request: Request, forced?: boolean): Promise<Response> {
  try {
    const req = await requireJsonMutationSession(request, { maxBytes: 4096 })
    if (req instanceof Response) return req

    const schema = forced === undefined ? putPauseBodySchema : putPauseBodySchema.omit({ paused: true }).transform((v) => ({ ...v, paused: forced }))
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = req
    const input = parsed.data
    const requestedDbScope: DbScope | null = input.scope ? toDbScope(input.scope) : null
    const targetDbScope: DbScope = requestedDbScope ?? 'ALL'
    // "Resume" on a pause of everything lifts every pause of this workspace, the social-only one included.
    const liftDbScope = forced === false && requestedDbScope === 'ALL' ? null : requestedDbScope
    const normalizedReason = input.reason && input.reason.length > 0 ? input.reason : null

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const ctx = await readMemberContext(tx, session.tenantId, session.userId, true)
      if (!ctx?.can_manage) return jsonFailure('forbidden')

      if (input.paused) {
        const { rows: insertedRows } = await tx.query<{ id: string }>(
          `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason)
           VALUES ($1::uuid, $2, 'TENANT', $3::uuid, $4)
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [session.tenantId, targetDbScope, session.userId, normalizedReason],
        )
        const insertedId = insertedRows[0]?.id
        if (insertedId) {
          const metadata: Record<string, string> = {
            scope: toFrontendScope(targetDbScope),
            dbScope: targetDbScope,
            pausedBy: 'TENANT',
          }
          if (input.idempotencyKey) metadata.idempotencyKey = input.idempotencyKey
          await tx.query(
            `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
             VALUES ($1::uuid, 'USER', $2::uuid, 'automation.paused', 'automation_switch', $3::uuid, $4::jsonb)`,
            [session.tenantId, session.userId, insertedId, JSON.stringify(metadata)],
          )
        }
        const snapshot = await readPauseSnapshot(tx, session.tenantId, ctx)
        return jsonOk(snapshot)
      }

      const { rows: resumedRows } = liftDbScope
        ? await tx.query<{ id: string; scope: string }>(
            `UPDATE automation_switch
             SET resumed_at = now(), resumed_by = $2::uuid
             WHERE tenant_id = $1::uuid
               AND paused_by_type = 'TENANT'
               AND scope = $3
               AND resumed_at IS NULL
             RETURNING id, scope`,
            [session.tenantId, session.userId, liftDbScope],
          )
        : await tx.query<{ id: string; scope: string }>(
            `UPDATE automation_switch
             SET resumed_at = now(), resumed_by = $2::uuid
             WHERE tenant_id = $1::uuid
               AND paused_by_type = 'TENANT'
               AND resumed_at IS NULL
             RETURNING id, scope`,
            [session.tenantId, session.userId],
          )

      for (const row of resumedRows) {
        const metadata: Record<string, string> = {
          scope: toFrontendScope(row.scope),
          dbScope: row.scope,
          pausedBy: 'TENANT',
        }
        if (input.idempotencyKey) metadata.idempotencyKey = input.idempotencyKey
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, 'automation.resumed', 'automation_switch', $3::uuid, $4::jsonb)`,
          [session.tenantId, session.userId, row.id, JSON.stringify(metadata)],
        )
      }

      const snapshot = await readPauseSnapshot(tx, session.tenantId, ctx)
      if (resumedRows.length === 0 && snapshot.platformPaused) {
        return jsonFailure('conflict', 409, snapshot)
      }
      return jsonOk(snapshot)
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
