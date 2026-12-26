import { refuseUnconfirmedPspAction } from '@/server/psp-connection'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return refuseUnconfirmedPspAction(request, (await params).id, 'sandbox-test')
}
