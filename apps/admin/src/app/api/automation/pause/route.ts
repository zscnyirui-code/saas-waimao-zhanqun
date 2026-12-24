// ADM-AUTOMATION-PAUSE-API：商户后台自动化一键暂停读写接口 GET/PUT/POST /api/automation/pause。
// GET/PUT 供自动化总览（UI-DX-22），POST 供 marketing/kill-switch 工作台；实现见 server/automation-switch.ts。
import { readSwitch, writeSwitch } from '@/server/automation-switch'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return readSwitch()
}

export async function PUT(request: Request): Promise<Response> {
  return writeSwitch(request)
}

export async function POST(request: Request): Promise<Response> {
  return writeSwitch(request, true)
}
