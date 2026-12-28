// Model routing limited to what this deployment can call, and which model the next AI action of this merchant uses:
// model_choice, then the STANDARD preset, then the configured default. Consent and eligibility come from the same
// routing view the page shows, read at call time, so a withdrawn consent stops the call.
import { type DataLevel, type PlatformModelConfig, parsePlatformModels, requiresCnConsent } from '@platform/core'
import type { Db } from '@platform/db'
import type { RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'
import { type ModelRoutingView, type RouteRefusal, RouteRefusedError, readModelRouting, saveModelChoice } from './model-routing-pg'
import type { PageSession } from './pages.ts'
import type { AdminSession } from './session'

export type Env = Readonly<Record<string, string | undefined>>

export interface CallableModel {
  readonly endpointKey: string
  readonly model: string
}

export type ResolvedModels =
  | { readonly ok: true; readonly baseUrl: string; readonly apiKey: string; readonly candidates: readonly CallableModel[] }
  | { readonly ok: false; readonly reason: RouteRefusal | 'no_credentials' }

function platformConfig(env: Env): PlatformModelConfig | null {
  return env.AI_GATEWAY_API_KEY?.trim() ? parsePlatformModels(env) : null
}

/** Whether this server has a model to call at all; /settings/model says the same */
export const modelConfigured = (env: Env = process.env): boolean => platformConfig(env) !== null

/** Registered models at the configured address that the configuration lists */
async function callableModels(db: Db, session: PageSession, config: PlatformModelConfig | null): Promise<CallableModel[]> {
  if (!config) return []
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) => readCallable(tx, config))
}

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

async function readCallable(tx: Tx, config: PlatformModelConfig): Promise<CallableModel[]> {
  const res = await tx.query<{ key: string; model: string; base_url: string }>('SELECT key, model, base_url FROM model_endpoint ORDER BY key')
  return res.rows
    .filter((r) => r.base_url.replace(/\/+$/, '') === config.baseUrl)
    .filter((r) => config.models.some((m) => m.model === r.model))
    .map((r) => ({ endpointKey: r.key, model: r.model }))
}

/** Keys of the registered models that can be called now */
export async function callableKeys(tx: Tx, env: Env = process.env): Promise<ReadonlySet<string>> {
  const config = platformConfig(env)
  return new Set(config ? (await readCallable(tx, config)).map((m) => m.endpointKey) : [])
}

/** The routing page's view, offering only models that can be called */
export async function readCallableRouting(
  db: Db,
  session: AdminSession,
  env: Env = process.env,
): Promise<ModelRoutingView & { readonly platformConfigured: boolean }> {
  const config = platformConfig(env)
  const view = await readModelRouting(db, session)
  const keys = new Set((await callableModels(db, session, config)).map((m) => m.endpointKey))
  return {
    ...view,
    platformConfigured: config !== null,
    tasks: view.tasks.map((t) => ({ ...t, options: t.options.filter((o) => keys.has(o.key)) })),
  }
}

export async function saveCallableChoice(
  db: Db,
  session: AdminSession,
  task: RoutingTaskKey,
  primaryKey: string,
  fallbackKey: string | null,
  env: Env = process.env,
) {
  const keys = new Set((await callableModels(db, session, platformConfig(env))).map((m) => m.endpointKey))
  if (!keys.has(primaryKey) || (fallbackKey !== null && !keys.has(fallbackKey))) throw new RouteRefusedError('endpoint_unavailable')
  return saveModelChoice(db, session, task, primaryKey, fallbackKey)
}

/** `level`: what the caller actually sends, when that is more than the task's own level (product data under "site") */
export async function resolveModels(
  db: Db | null,
  session: PageSession,
  task: RoutingTaskKey,
  env: Env = process.env,
  level?: DataLevel,
): Promise<ResolvedModels> {
  const config = platformConfig(env)
  const first = config?.models[0]
  const apiKey = env.AI_GATEWAY_API_KEY?.trim()
  if (!config || !first || !apiKey) return { ok: false, reason: 'no_credentials' }
  const call = (candidates: readonly CallableModel[]): ResolvedModels => ({ ok: true, baseUrl: config.baseUrl, apiKey, candidates })
  if (!db) return call([{ endpointKey: first.key, model: first.model }])

  const route = (await readModelRouting(db, session)).tasks.find((t) => t.task === task)
  const callable = await callableModels(db, session, config)
  const picked = route?.source === 'none' ? [] : [route?.primary?.key, route?.fallback?.key]
  const wanted = picked.length > 0 ? picked : [callable.find((m) => m.model === first.model)?.endpointKey]
  const option = (key: string | undefined) => route?.options.find((o) => o.key === key)
  const usable = wanted.flatMap((key) => callable.filter((m) => m.endpointKey === key && option(key)?.refusal === null))
  if (usable.length > 0) {
    const allowed = level && requiresCnConsent(level) ? await consented(db, session, usable, level) : usable
    return allowed.length > 0 ? call(allowed) : { ok: false, reason: 'consent_required' }
  }
  if (wanted[0]) return { ok: false, reason: option(wanted[0])?.refusal ?? 'endpoint_unavailable' }
  if (picked.length > 0) return { ok: false, reason: 'endpoint_unavailable' }
  // The default is not registered yet: a mainland China address still needs this merchant's consent
  const sends = level ?? (task === 'reply' ? 'PERSONAL' : 'INTERNAL')
  if (config.dataRegion === 'CN' && requiresCnConsent(sends)) {
    const covered = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ ok: boolean }>('SELECT app_cn_consent_covers(app_tenant_id(), $1, $2) AS ok', [config.provider, sends]),
    )
    if (!covered.rows[0]?.ok) return { ok: false, reason: 'consent_required' }
  }
  return call([{ endpointKey: first.key, model: first.model }])
}

/** Without a signed consent, candidates hosted in mainland China drop out */
async function consented(db: Db, session: PageSession, candidates: readonly CallableModel[], level: DataLevel): Promise<CallableModel[]> {
  const res = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ key: string }>(
      `SELECT key FROM model_endpoint WHERE key = ANY($1::text[]) AND (data_region <> 'CN' OR app_cn_consent_covers(app_tenant_id(), provider, $2))`,
      [candidates.map((c) => c.endpointKey), level],
    ),
  )
  const allowed = new Set(res.rows.map((r) => r.key))
  return candidates.filter((c) => allowed.has(c.endpointKey))
}
