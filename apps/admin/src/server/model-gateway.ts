// 商户后台的模型网关入口（FU-C3-PUCK-D-GW 第一批：运行时装配 + 余额闸 + 落账）。
// 网关按会话租户装配：端点、同意书、资格、虚拟密钥、上限与钱包都在每次调用时从库里读（不跨请求缓存），
// 计量与扣费落到会话租户的钱包。全程只用 db.asTenant（成员身份）。
// 仓库里还没有真实的模型传输适配器：getModelGateway 在第一批里恒返回 null（不把假传输写成真实集成）；
// createSessionModelGateway 是可测试的接缝，测试注入假传输。
import { createStoreBackedGateway, type LlmTransport } from '@platform/ai-gateway'
import type { ModelGateway } from '@platform/core'
import type { Db } from '@platform/db'
import { createSqlGatewayRuntimeStore } from '@platform/db-repositories/model-gateway-store'
import { getDb } from './db.ts'
import type { PageSession } from './pages.ts'

export type ModelGatewayEnv = { ok: true; baseUrl: string } | { ok: false; missing: string[] }

function validBaseUrl(raw: string, profile: string | undefined): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.username !== '' || u.password !== '') return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && profile === 'local' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
}

/** 判定真实网关所需的三个环境变量；后台进程不接收 LITELLM_MASTER_KEY 与任何供应商密钥（J5-07） */
export function readModelGatewayEnv(env: Readonly<Record<string, string | undefined>>): ModelGatewayEnv {
  const missing: string[] = []
  if (env.ADAPTER_MODE !== 'live') missing.push('ADAPTER_MODE')
  const baseUrl = (env.LITELLM_BASE_URL ?? '').trim()
  if (baseUrl === '' || !validBaseUrl(baseUrl, env.APP_PROFILE)) missing.push('LITELLM_BASE_URL')
  if ((env.FIELD_ENCRYPTION_KEY ?? '') === '') missing.push('FIELD_ENCRYPTION_KEY')
  return missing.length > 0 ? { ok: false, missing } : { ok: true, baseUrl }
}

/** 按会话租户装配的网关（可测试接缝，不经环境变量）；每次 invoke 才取库连接并读新快照 */
export function createSessionModelGateway(session: PageSession, deps: { db: () => Promise<Db>; transport: LlmTransport }): ModelGateway {
  return createStoreBackedGateway({
    store: async () => createSqlGatewayRuntimeStore(await deps.db(), { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }),
    transport: deps.transport,
  })
}

/** 真实传输在第二批接入（OpenAI 兼容客户端 + 虚拟密钥解密）；在那之前恒为 null */
function liveTransport(_env: { baseUrl: string }): LlmTransport | null {
  return null
}

/** 网关按租户装配（计量与扣费落到会话租户的钱包），所以必须带会话；不许做成进程级单例。签名保持同步。 */
export function getModelGateway(session: PageSession): ModelGateway | null {
  const env = readModelGatewayEnv(process.env)
  if (!env.ok) return null
  const transport = liveTransport(env)
  if (transport === null) return null
  return createSessionModelGateway(session, { db: getDb, transport })
}
