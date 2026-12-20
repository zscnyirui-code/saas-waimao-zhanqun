import { handleGetSeoMetaInventory, handleWritePageMeta } from '../_lib/handlers'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleGetSeoMetaInventory(request)
}

export async function PATCH(request: Request): Promise<Response> {
  return handleWritePageMeta(request)
}

export async function PUT(request: Request): Promise<Response> {
  return handleWritePageMeta(request)
}
