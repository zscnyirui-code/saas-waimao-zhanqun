import { redirect } from 'next/navigation'
import { getDb } from '@/server/db'
import { readContactFilterName } from '@/server/merchant-search'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** Opens a search result. The target page applies its own access check. */
export async function GET(_request: Request, context: { readonly params: Promise<{ readonly kind: string; readonly ref: string }> }): Promise<Response> {
  const session = await requireSession()
  const { kind, ref } = await context.params
  const id = /^[0-9a-f]{32}$/.test(ref) ? ref.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null
  if (id && kind === 'inquiry') redirect(`/inquiries/${id}`)
  if (id && kind === 'quote') redirect(`/quotes/editor/${id}`)
  if (id && kind === 'contact') {
    const name = await readContactFilterName(await getDb(), session, id)
    redirect(name ? `/customers/directory?company=${encodeURIComponent(name)}` : '/customers/directory')
  }
  redirect('/search/command-palette')
}
