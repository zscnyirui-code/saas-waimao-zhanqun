// /commissions 服务端会话守卫：缺失或失效时重定向到登录页。
import { redirect } from 'next/navigation'
import { getOpsDb } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { verifyOpsPlatformStaffInDb } from '../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export async function requireCommissionsStaff() {
  const session = await currentOpsCookieSession().catch(() => null)
  if (!session) redirect('/login?next=%2Fcommissions')
  const db = await getOpsDb()
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId: session.staffId, email: session.email, reason: '运营台代理商分润页会话校验' })
  return { db, staff, qaTenantIds: session.qaTenantIds, label: `${session.email} · ${session.role}` }
}
