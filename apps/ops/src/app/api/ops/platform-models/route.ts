// The models configured for this deployment (AI_GATEWAY_*), registered into model_endpoint by a platform administrator.
// Without that row merchants cannot choose the model and calls to it are not metered.
import { parsePlatformModels } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff, requireOpsJsonMutation } from '@/server/ops-api-http'
import { createExtendedOpsAndWorkflowRepositories } from '../../../../../../../packages/db-repositories/src/extended-ops-and-workflow-repo.ts'

export const dynamic = 'force-dynamic'

type Auth = Exclude<Awaited<ReturnType<typeof requireOpsApiStaff>>, Response>

async function snapshot(auth: Auth) {
  const config = parsePlatformModels(process.env)
  const rows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '读取平台模型端点登记' }, (tx) =>
    tx.query<{ key: string; model: string; base_url: string }>('SELECT key, model, base_url FROM model_endpoint'),
  )
  return {
    canRegister: auth.staff.staffRole === 'PLATFORM_ADMIN',
    provider: config?.provider ?? null,
    dataRegion: config?.dataRegion ?? null,
    models: (config?.models ?? []).map(({ key, model }) => ({
      key,
      model,
      registered: rows.rows.some((r) => r.key === key && r.model === model && r.base_url === config?.baseUrl),
    })),
  }
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取平台模型配置')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds) return opsJsonFailure('forbidden')
    return opsJsonOk(await snapshot(auth))
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '登记平台模型端点' })
    if (auth instanceof Response) return auth
    if (auth.staff.staffRole !== 'PLATFORM_ADMIN') return opsJsonFailure('forbidden')
    const config = parsePlatformModels(process.env)
    if (!config?.provider || !config.dataRegion) return opsJsonFailure('precondition_failed')
    const repo = createExtendedOpsAndWorkflowRepositories(auth.db)
    for (const { key, model } of config.models) {
      await repo.registerModelEndpointByPlatform({
        staffId: auth.staff.staffId,
        reason: '登记部署环境已配置的模型',
        key,
        provider: config.provider,
        model,
        baseUrl: config.baseUrl,
        hosting: 'VENDOR',
        dataRegion: config.dataRegion,
        allowsPersonalData: false,
      })
    }
    return opsJsonOk(await snapshot(auth))
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

// H1-12: which registered models the merchant presets "Standard" and "High quality" use, one task category at a time.
const PRESET_CATEGORIES = [
  'SITE_WRITING',
  'SITE_EDIT_ASSISTANT',
  'REPLY_DRAFT',
  'SITE_CHAT',
  'IMAGE',
  'VIDEO',
  'CHECK_CLAIM_SCAN',
  'CHECK_GATE',
  'CHECK_SPAM_FILTER',
]
const isKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200

export async function PUT(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason: '设置模型预设' })
    if (auth instanceof Response) return auth
    if (auth.staff.staffRole !== 'PLATFORM_ADMIN') return opsJsonFailure('forbidden')
    const { preset, category, primaryKey, fallbackKey = null } = auth.body
    if (
      (preset !== 'STANDARD' && preset !== 'HIGH_QUALITY') ||
      !PRESET_CATEGORIES.includes(category as string) ||
      !isKey(primaryKey) ||
      (fallbackKey !== null && !isKey(fallbackKey)) ||
      primaryKey === fallbackKey
    ) {
      return opsJsonFailure('invalid_input')
    }
    const saved = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '设置模型预设' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id, fallback_endpoint_id, updated_by)
         SELECT $1, $2, p.id, f.id, app_staff_id() FROM model_endpoint p LEFT JOIN model_endpoint f ON f.key = $4
          WHERE p.key = $3 AND ($4::text IS NULL OR f.id IS NOT NULL)
         ON CONFLICT (preset_key, task_category) DO UPDATE SET primary_endpoint_id = EXCLUDED.primary_endpoint_id,
           fallback_endpoint_id = EXCLUDED.fallback_endpoint_id, updated_by = EXCLUDED.updated_by
         RETURNING id`,
        [preset, category, primaryKey, fallbackKey],
      )
      const id = res.rows[0]?.id
      if (id) {
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES (NULL, 'STAFF', app_staff_id(), 'model_preset.save', 'MODEL_PRESET', $1::uuid,
                   jsonb_build_object('preset', $2::text, 'category', $3::text, 'primary', $4::text, 'fallback', $5::text))`,
          [id, preset, category, primaryKey, fallbackKey],
        )
      }
      return Boolean(id)
    })
    return saved ? opsJsonOk({ preset, category }) : opsJsonFailure('not_found')
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
