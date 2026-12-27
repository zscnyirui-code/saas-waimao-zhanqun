// H1-12: the two platform presets ("Standard", "High quality"). Applying one copies it into the merchant's own model_choice;
// categories it leaves out have no own choice and therefore follow the standard. The platform administrator fills the presets.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'
import { canEditRole, type EndpointRow, labelOf, memberRole, type PickRow, ROUTE_TASKS, RouteRefusedError, readEndpoints, refusalFor } from './model-routing-pg'
import { callableKeys, type Env } from './platform-model-routing'
import type { AdminSession } from './session'

export const MODEL_PRESETS = ['STANDARD', 'HIGH_QUALITY'] as const
export type ModelPreset = (typeof MODEL_PRESETS)[number]

export interface ModelPresetView {
  readonly preset: ModelPreset
  /** false = the platform has not chosen models for this preset yet */
  readonly available: boolean
  /** the workspace's own choices are exactly this preset */
  readonly inUse: boolean
  readonly models: readonly { readonly category: string; readonly task: RoutingTaskKey; readonly primary: string; readonly fallback: string | null }[]
}

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

const taskOf = (category: string) =>
  (Object.keys(ROUTE_TASKS) as RoutingTaskKey[]).find((task) => ROUTE_TASKS[task].categories.includes(category)) as RoutingTaskKey

const presetRows = async (tx: Tx, preset: ModelPreset) =>
  (
    await tx.query<PickRow>('SELECT task_category, primary_endpoint_id, fallback_endpoint_id FROM model_preset WHERE preset_key = $1 ORDER BY task_category', [
      preset,
    ])
  ).rows

const signature = (rows: readonly PickRow[]) => JSON.stringify(rows.map((r) => [r.task_category, r.primary_endpoint_id, r.fallback_endpoint_id]).sort())

const ownRows = async (tx: Tx) =>
  (await tx.query<PickRow>('SELECT task_category, primary_endpoint_id, fallback_endpoint_id FROM model_choice WHERE tenant_id = app_tenant_id()')).rows

export async function readModelPresets(db: Db, session: AdminSession, env: Env = process.env): Promise<ModelPresetView[]> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await memberRole(tx, session)
    const endpoints = new Map((await readEndpoints(tx)).map((e) => [e.id, e]))
    const callable = await callableKeys(tx, env)
    const own = signature(await ownRows(tx))
    const name = (id: string | null) => {
      const e = id ? endpoints.get(id) : undefined
      return e ? labelOf(e) : null
    }
    const views: ModelPresetView[] = []
    for (const preset of MODEL_PRESETS) {
      const rows = await presetRows(tx, preset)
      views.push({
        preset,
        available: rows.length > 0 && rows.every((r) => callable.has(endpoints.get(r.primary_endpoint_id)?.key ?? '')),
        inUse: rows.length > 0 && own === signature(rows),
        models: rows.map((r) => ({
          category: r.task_category,
          task: taskOf(r.task_category),
          primary: name(r.primary_endpoint_id) ?? '',
          fallback: name(r.fallback_endpoint_id),
        })),
      })
    }
    return views
  })
}

/** All or nothing: one model that may not be used for its task leaves every choice as it was. */
export async function applyModelPreset(db: Db, session: AdminSession, preset: ModelPreset, env: Env = process.env) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!canEditRole(await memberRole(tx, session))) throw new AppError('forbidden', 'only an owner or admin can change models')
    const rows = await presetRows(tx, preset)
    if (rows.length === 0) throw new RouteRefusedError('preset_unavailable')
    const endpoints = await readEndpoints(tx)
    const callable = await callableKeys(tx, env)
    const usable = (id: string | null, category: string): EndpointRow | null => {
      const e = endpoints.find((x) => x.id === id)
      if (!e || !callable.has(e.key)) return null
      const refusal = refusalFor(e, taskOf(category))
      if (refusal) throw new RouteRefusedError(refusal)
      return e
    }
    const next: PickRow[] = rows.map((r) => {
      const primary = usable(r.primary_endpoint_id, r.task_category)
      if (!primary) throw new RouteRefusedError('preset_unavailable')
      // A backup that cannot be called is left out, as on the preferences page
      return {
        task_category: r.task_category,
        primary_endpoint_id: primary.id,
        fallback_endpoint_id: usable(r.fallback_endpoint_id, r.task_category)?.id ?? null,
      }
    })
    if (signature(await ownRows(tx)) === signature(next)) return { preset, changed: false }
    await tx.query('DELETE FROM model_choice WHERE tenant_id = app_tenant_id()')
    for (const row of next) {
      await tx.query(
        `INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id, updated_by)
         VALUES (app_tenant_id(), $1, $2::uuid, $3::uuid, app_user_id())`,
        [row.task_category, row.primary_endpoint_id, row.fallback_endpoint_id],
      )
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'model.preset.apply', 'model_choice', jsonb_build_object('preset', $1::text))`,
      [preset],
    )
    return { preset, changed: true }
  })
}
