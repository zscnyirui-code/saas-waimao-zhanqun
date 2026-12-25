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
