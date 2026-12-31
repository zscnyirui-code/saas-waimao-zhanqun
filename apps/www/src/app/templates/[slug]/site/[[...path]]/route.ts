// The compiled demo site of /templates/demoN. GET only: there is nothing to send to a demo.
import { DEMO_SITE_CSP } from '@/lib/demo-csp'
import { demoSiteFile } from '@/server/demo-site'

const HEADERS = {
  'Content-Security-Policy': DEMO_SITE_CSP,
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string; path?: string[] }> }): Promise<Response> {
  const { slug, path = [] } = await params
  const file = demoSiteFile(slug, path)
  if (!file) return new Response('Not found', { status: 404, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } })
  return new Response(file.body, { headers: { ...HEADERS, 'Content-Type': file.type, 'Cache-Control': 'public, max-age=300' } })
}
