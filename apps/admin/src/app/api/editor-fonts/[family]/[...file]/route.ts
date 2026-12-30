// The self-hosted font files a published site gets (OFL-1.1), for the editor's canvas. Public files, no merchant data.
import { type SiteFonts, siteFonts } from '@platform/renderer/site-fonts'
import { FONT_FAMILIES } from '@platform/sitespec'

// one language of each script the fonts come in
const LOCALES = ['en', 'ru', 'ar', 'vi']
const loaded = new Map<string, SiteFonts | null>()

export async function GET(_request: Request, { params }: { params: Promise<{ family: string; file: string[] }> }): Promise<Response> {
  const { family, file } = await params
  if (!(FONT_FAMILIES as readonly string[]).includes(family)) return new Response(null, { status: 404 })
  let fonts = loaded.get(family)
  if (fonts === undefined) {
    fonts = siteFonts({ blocks: [family] }, LOCALES)
    loaded.set(family, fonts)
  }
  const name = file.join('/')
  if (fonts && name === 'site.css') {
    return new Response(fonts.css, { headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } })
  }
  // the stylesheet names its files relative to itself, and each name carries the hash of the file
  const font = fonts?.binaryFiles[`assets/${name}`]
  if (!font) return new Response(null, { status: 404 })
  return new Response(font.content as BodyInit, { headers: { 'Content-Type': font.contentType, 'Cache-Control': 'public, max-age=31536000, immutable' } })
}
