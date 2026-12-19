import { handleCreateRedirect, handleDeleteRedirect, handleGetRedirects, handlePutRedirects } from '../_lib/handlers'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleGetRedirects(request)
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateRedirect(request)
}

export async function PUT(request: Request): Promise<Response> {
  return handlePutRedirects(request)
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteRedirect(request)
}
