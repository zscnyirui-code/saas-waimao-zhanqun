import { handleGetPageMeta, handleWritePageMeta } from '@/app/api/seo/_lib/handlers'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  const { pageId } = await params
  return handleGetPageMeta(pageId)
}

export async function PATCH(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  const { pageId } = await params
  return handleWritePageMeta(request, pageId)
}

export async function PUT(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  const { pageId } = await params
  return handleWritePageMeta(request, pageId)
}
