import { handleCreateRedirect, handleDeleteRedirect, handleGetRedirects, handlePutRedirects } from '@/app/api/seo/_lib/handlers'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handleGetRedirects(request, siteId)
}

export async function POST(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handleCreateRedirect(request, siteId)
}

export async function PUT(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handlePutRedirects(request, siteId)
}

export async function DELETE(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handleDeleteRedirect(request, siteId)
}
