import { postReviewResume } from '@/server/automation-service'
import { handleOpsWrite } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { readonly params: Promise<{ readonly id: string }> }): Promise<Response> {
  const { id } = await context.params
  return handleOpsWrite(request, 'ops automation resume post-review', (ctx) => postReviewResume(ctx, id))
}
