// 本机/测试服演示登录守卫：仅当本地档位 + 本地演示租户 + 已配置 DATABASE_URL 且库里尚无该用户 ACTIVE 成员记录时返回 true，
// 供服务端页面温和降级为中性提示（绝不削弱任何 API 路由或 RLS 权限校验）。
import { getDb } from './db'
import { isLocalProfile } from './profile'

/** 与 apps/admin/src/server/auth.ts 中的 LOCAL_DEV_TENANT_ID 保持一致（不直接导入 ./auth，避免影响只 mock readSession 的既有单测） */
const LOCAL_DEV_TENANT_ID = '00000000-0000-4000-8000-00000000a001'
const UNPROVISIONED_MEMBER_ERROR = '该用户不是此租户的 ACTIVE 成员'

export async function isUnprovisionedLocalDemoSession(session: { tenantId: string; userId: string }): Promise<boolean> {
  if (!session || typeof session.tenantId !== 'string' || typeof session.userId !== 'string') return false
  if (!isLocalProfile()) return false
  if (session.tenantId !== LOCAL_DEV_TENANT_ID) return false
  if (!process.env.DATABASE_URL?.trim()) return false

  try {
    const db = await getDb()
    await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) => tx.query('SELECT 1'))
    return false
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return message.includes(UNPROVISIONED_MEMBER_ERROR)
  }
}
