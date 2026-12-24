import { listPspConnections, savePspConnection } from '@/server/psp-connection'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return listPspConnections()
}

export async function PUT(request: Request): Promise<Response> {
  return savePspConnection(request)
}
