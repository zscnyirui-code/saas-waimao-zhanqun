// The compiled demo site of /templates/demoN. GET only: there is nothing to send to a demo.
import { DEMO_SITE_CSP } from '@/lib/demo-csp'
import { demoSiteFile } from '@/server/demo-site'

const HEADERS = {
  'Content-Security-Policy': DEMO_SITE_CSP,
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

const plain = (status: number, text: string, more: Record<string, string> = {}) =>
  new Response(text, { status, headers: { ...HEADERS, ...more, 'Content-Type': 'text/plain; charset=utf-8' } })

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string; path?: string[] }> }): Promise<Response> {
  const { slug, path = [] } = await params
  let file: ReturnType<typeof demoSiteFile>
  try {
    file = demoSiteFile(slug, path)
  } catch {
    // logged where it happened; the visitor learns nothing about this server, and nobody keeps the answer
    return plain(503, 'This sample website is not available right now. Please try again in a minute.', { 'Cache-Control': 'no-store' })
  }
  if (!file) return plain(404, 'Not found')
  return new Response(file.body, { headers: { ...HEADERS, 'Content-Type': file.type, 'Cache-Control': 'public, max-age=300' } })
}
