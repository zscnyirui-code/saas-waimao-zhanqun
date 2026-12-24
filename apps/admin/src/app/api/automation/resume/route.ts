// POST /api/automation/resume：解除本工作区自己按下的暂停；平台按下的暂停返回 409。
import { writeSwitch } from '@/server/automation-switch'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return writeSwitch(request, false)
}
