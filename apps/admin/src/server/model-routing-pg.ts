import { AppError, type DataLevel, type Modality, requiresCnConsent } from '@platform/core'
import { ROUTING_TASK_KEYS, type RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'
import type { getDb } from './db'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>
type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

/** Page task → model_choice categories. The page's single "check" card covers the three check categories. */
export const ROUTE_TASKS: Record<RoutingTaskKey, { categories: readonly string[]; modality: Modality; dataLevel: DataLevel }> = {
  site: { categories: ['SITE_WRITING'], modality: 'TEXT', dataLevel: 'PUBLIC' },
  assistant: { categories: ['SITE_EDIT_ASSISTANT'], modality: 'TEXT', dataLevel: 'INTERNAL' },
  reply: { categories: ['REPLY_DRAFT'], modality: 'TEXT', dataLevel: 'PERSONAL' },
  chat: { categories: ['SITE_CHAT'], modality: 'TEXT', dataLevel: 'PERSONAL' },
  image: { categories: ['IMAGE'], modality: 'IMAGE', dataLevel: 'INTERNAL' },
  video: { categories: ['VIDEO'], modality: 'VIDEO', dataLevel: 'INTERNAL' },
  check: { categories: ['CHECK_CLAIM_SCAN', 'CHECK_GATE', 'CHECK_SPAM_FILTER'], modality: 'TEXT', dataLevel: 'INTERNAL' },
}

export type RouteRefusal = 'consent_required' | 'eligibility_required' | 'endpoint_unavailable'

export class RouteRefusedError extends Error {
  constructor(readonly reason: RouteRefusal | 'preset_unavailable') {
    super(reason)
  }
}

export interface RouteOption {
  readonly key: string
  readonly label: string
  readonly dataRegion: string
  /** Why saving this model would be refused right now */
  readonly refusal: RouteRefusal | null
}

export interface RouteModel {
  readonly key: string
  readonly label: string
}

export interface TaskRoute {
  readonly task: RoutingTaskKey
  /** choice = saved by this workspace; standard = the platform STANDARD preset; none = nothing configured */
  readonly source: 'choice' | 'standard' | 'none'
  readonly primary: RouteModel | null
  readonly fallback: RouteModel | null
  readonly options: readonly RouteOption[]
}

export interface ModelRoutingView {
  readonly canEdit: boolean
  readonly tasks: readonly TaskRoute[]
}

export interface EndpointRow {
  id: string
  key: string
  provider: string
  model: string
  data_region: string
  restriction_class: 'OPEN' | 'CN_HOSTED' | 'RESTRICTED_VENDOR'
  modalities: string[]
  enabled: boolean
  eligible: boolean
  covers_internal: boolean
  covers_personal: boolean
}

export interface PickRow {
  task_category: string
  primary_endpoint_id: string
  fallback_endpoint_id: string | null
}

export async function memberRole(tx: Tx, session: AdminSession): Promise<string> {
  const res = await tx.query<{ role: string }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
    session.tenantId,
    session.userId,
  ])
  const role = res.rows[0]?.role
  if (!role) throw new AppError('forbidden', 'not an active member')
  return role
}

export const canEditRole = (role: string) => role === 'OWNER' || role === 'ADMIN'

export async function readEndpoints(tx: Tx): Promise<EndpointRow[]> {
  const res = await tx.query<EndpointRow>(
    `SELECT id, key, provider, model, data_region, restriction_class, modalities, enabled,
            app_tenant_ai_eligible(app_tenant_id(), provider) AS eligible,
            app_cn_consent_covers(app_tenant_id(), provider, 'INTERNAL') AS covers_internal,
            app_cn_consent_covers(app_tenant_id(), provider, 'PERSONAL') AS covers_personal
       FROM model_endpoint ORDER BY provider, key`,
  )
  return res.rows
}

export function refusalFor(e: EndpointRow, task: RoutingTaskKey): RouteRefusal | null {
  const { modality, dataLevel } = ROUTE_TASKS[task]
  if (!e.enabled || !e.modalities.includes(modality)) return 'endpoint_unavailable'
  if (e.restriction_class === 'RESTRICTED_VENDOR' && !e.eligible) return 'eligibility_required'
  if (e.restriction_class === 'CN_HOSTED' && requiresCnConsent(dataLevel)) {
    if (!(dataLevel === 'PERSONAL' ? e.covers_personal : e.covers_internal)) return 'consent_required'
  }
  return null
}

export const labelOf = (e: EndpointRow) => `${e.model} (${e.provider}, ${e.data_region})`

export async function readModelRouting(db: Db, session: AdminSession): Promise<ModelRoutingView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const role = await memberRole(tx, session)
    const endpoints = await readEndpoints(tx)
    const byId = new Map(endpoints.map((e) => [e.id, e]))
    const choices = (
      await tx.query<PickRow>('SELECT task_category, primary_endpoint_id, fallback_endpoint_id FROM model_choice WHERE tenant_id = app_tenant_id()')
    ).rows
    const presets = (await tx.query<PickRow>("SELECT task_category, primary_endpoint_id, fallback_endpoint_id FROM model_preset WHERE preset_key = 'STANDARD'"))
      .rows
    const model = (id: string | null | undefined): RouteModel | null => {
      const e = id ? byId.get(id) : undefined
      return e ? { key: e.key, label: labelOf(e) } : null
    }
    return {
      canEdit: canEditRole(role),
      tasks: ROUTING_TASK_KEYS.map((task) => {
        const { categories, modality } = ROUTE_TASKS[task]
        const chosen = choices.find((c) => categories.includes(c.task_category))
        const pick = chosen ?? presets.find((c) => categories.includes(c.task_category))
        return {
          task,
          source: chosen ? 'choice' : pick ? 'standard' : 'none',
          primary: model(pick?.primary_endpoint_id),
          fallback: model(pick?.fallback_endpoint_id),
          options: endpoints
            .filter((e) => e.enabled && e.modalities.includes(modality))
            .map((e) => ({ key: e.key, label: labelOf(e), dataRegion: e.data_region, refusal: refusalFor(e, task) })),
        } satisfies TaskRoute
      }),
    }
  })
}

/** Writes one page task's choice and its audit entry. Checking the endpoints is the caller's job. */
export async function writeModelChoice(tx: Tx, task: RoutingTaskKey, primary: EndpointRow, fallback: EndpointRow | null) {
  let choiceId = ''
  for (const category of ROUTE_TASKS[task].categories) {
    const res = await tx.query<{ id: string }>(
      `INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id, updated_by)
       VALUES (app_tenant_id(), $1, $2::uuid, $3::uuid, app_user_id())
       ON CONFLICT (tenant_id, task_category) DO UPDATE
         SET primary_endpoint_id = EXCLUDED.primary_endpoint_id, fallback_endpoint_id = EXCLUDED.fallback_endpoint_id, updated_by = EXCLUDED.updated_by
       RETURNING id`,
      [category, primary.id, fallback?.id ?? null],
    )
    choiceId = res.rows[0]?.id ?? ''
  }
  const audit = await tx.query<{ id: string; created_at: Date | string }>(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), 'model.choice.save', 'model_choice', $1::uuid,
             jsonb_build_object('task', $2::text, 'primary', $3::text, 'fallback', $4::text))
     RETURNING id, created_at`,
    [choiceId, task, primary.key, fallback?.key ?? null],
  )
  const row = audit.rows[0]
  if (!row) throw new AppError('internal', 'model choice was not recorded')
  return {
    task,
    confirmedEndpointKey: primary.key,
    fallbackEndpointKey: fallback?.key ?? null,
    receiptRef: `AUD-${row.id.slice(0, 8)}`,
    confirmedAt: new Date(row.created_at).toISOString(),
  }
}

/** Back to the platform standard. Repeating it changes nothing and records nothing. */
export async function clearModelChoice(db: Db, session: AdminSession, task: RoutingTaskKey) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!canEditRole(await memberRole(tx, session))) throw new AppError('forbidden', 'only an owner or admin can change models')
    let removed = 0
    for (const category of ROUTE_TASKS[task].categories) {
      const res = await tx.query('DELETE FROM model_choice WHERE tenant_id = app_tenant_id() AND task_category = $1 RETURNING id', [category])
      removed += res.rows.length
    }
    if (removed > 0) {
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, metadata)
         VALUES (app_tenant_id(), 'USER', app_user_id(), 'model.choice.reset', 'model_choice', jsonb_build_object('task', $1::text))`,
        [task],
      )
    }
    return { task }
  })
}

export async function saveModelChoice(db: Db, session: AdminSession, task: RoutingTaskKey, primaryKey: string, fallbackKey: string | null) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!canEditRole(await memberRole(tx, session))) throw new AppError('forbidden', 'only an owner or admin can change models')
    if (primaryKey === fallbackKey) throw new AppError('invalid_input', 'the backup model must differ from the primary model')
    const endpoints = await readEndpoints(tx)
    const pick = (key: string): EndpointRow => {
      const e = endpoints.find((x) => x.key === key)
      if (!e) throw new RouteRefusedError('endpoint_unavailable')
      const refusal = refusalFor(e, task)
      if (refusal) throw new RouteRefusedError(refusal)
      return e
    }
    const primary = pick(primaryKey)
    const fallback = fallbackKey === null ? null : pick(fallbackKey)
    return writeModelChoice(tx, task, primary, fallback)
  })
}
