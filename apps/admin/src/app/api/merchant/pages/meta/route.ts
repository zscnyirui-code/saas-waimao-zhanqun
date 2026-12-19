import { handleGetSeoMetaInventory } from '@/app/api/seo/_lib/handlers'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleGetSeoMetaInventory(request)
}
