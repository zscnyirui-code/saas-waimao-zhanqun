// GET /api/automation/status：停止开关的已存状态、当前成员角色与待发帖数（与 GET pause 同一快照）。
import { readSwitch } from '@/server/automation-switch'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return readSwitch()
}
