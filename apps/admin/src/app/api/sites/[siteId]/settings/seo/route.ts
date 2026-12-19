import { handleGetSiteSeoSettings, handleWriteSiteSeoSettings } from '@/app/api/seo/_lib/handlers'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handleGetSiteSeoSettings(siteId)
}

export async function PATCH(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handleWriteSiteSeoSettings(request, siteId)
}

export async function PUT(request: Request, { params }: { params: Promise<{ siteId: string }> }): Promise<Response> {
  const { siteId } = await params
  return handleWriteSiteSeoSettings(request, siteId)
}
