// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"enableCSSFileLoading":false,"enableImageFileLoading":false,"disableJavaScriptFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}

// C7-04 + C1-05: the page's own Content-Security-Policy must let the player load that its "Play video" button inserts.
// The player address is taken from the served script (never hard-coded) and matched against the header served with the page.
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

interface Node {
  querySelector(selector: string): Node | null
  querySelectorAll(selector: string): ArrayLike<Node>
  getAttribute(name: string): string | null
  click(): void
}
declare const DOMParser: { new (): { parseFromString(html: string, type: 'text/html'): Node } }

const TENANT_ID = 'c7040000-0000-4000-8000-000000000701'

function directive(csp: string, name: string): string[] {
  const found = csp
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name)
  return found?.slice(1) ?? []
}

/** Would a browser let `url` load under these CSP sources? Covers the source forms a storefront may use. */
function allows(sources: readonly string[], url: string): boolean {
  const target = new URL(url)
  return sources.some((source) => {
    if (source === '*') return true
    if (/^[a-z]+:$/.test(source)) return source === target.protocol
    const m = /^https:\/\/(\*\.)?([a-z0-9.-]+)(\/.*)?$/.exec(source)
    if (!m || target.protocol !== 'https:') return false
    const hostOk = m[1] ? target.hostname.endsWith(`.${m[2]}`) : target.hostname === m[2]
    return hostOk && (!m[3] || (m[3].endsWith('/') ? target.pathname.startsWith(m[3]) : target.pathname === m[3]))
  })
}

async function openPublishedVideoPage(video: { provider: string; videoId: string }, kind: 'Hero' | 'Video') {
  const runtime = createPlatformBackendRuntime()
  const baseUrl = `https://${runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'video-policy')}`
  const demo = buildDemoCompileInput()
  const poster = { assetId: 'c7040000-0000-4000-8000-000000000702', alt: 'Assembly line' }
  const block =
    kind === 'Hero'
      ? { type: 'Hero', props: { id: 'clip', _v: 1, headline: 'Assembly line', media: { kind: 'video', video, poster }, align: 'start' } }
      : { type: 'Video', props: { id: 'clip', _v: 1, title: 'Assembly line', video } }
  const pages = demo.site.pages.map((page) => {
    if (page.type !== 'HOME') return page
    const doc = structuredClone(page.document) as { locales: Record<string, { content: unknown[] }> }
    doc.locales.en?.content.push(block)
    return { ...page, document: doc }
  })
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_ID,
    releaseId: 'video-policy',
    baseUrl,
    trustLevel: 'T1',
    assets: new Map(demo.assets).set(poster.assetId, {
      id: poster.assetId,
      publicPath: '/media/poster.a11111111111.webp',
      width: 1280,
      height: 720,
      altText: poster.alt,
      contentSha256: 'a'.repeat(64),
    }),
    site: { ...demo.site, pages: pages as typeof demo.site.pages },
  })
  await runtime.siteEngine.publishStaticRelease({ tenantId: TENANT_ID, releaseId: 'video-policy', trustLevel: 'T1', files })
  const worker = createStorefrontWorker({ runtime })
  const res = await worker.fetch(new Request(`${baseUrl}/`))
  expect(res.status).toBe(200)
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html')

  const src = Array.from(doc.querySelectorAll('script[src]'), (el) => el.getAttribute('src') ?? '').find((s) => s.startsWith('/assets/site.'))
  const js = await (await worker.fetch(new Request(`${baseUrl}${src}`))).text()
  runInNewContext(js, { document: doc, window: { document: doc, addEventListener() {} }, HTMLButtonElement: { prototype: {} } }, { timeout: 1000 })
  const button = doc.querySelector('#clip button[data-video-trigger="true"]')
  if (!button) throw new Error('the published page has no play button')
  button.click()
  const player = doc.querySelector('#clip iframe')?.getAttribute('src')
  if (!player) throw new Error('pressing play inserted no player')
  return { csp: res.headers.get('content-security-policy') ?? '', player }
}

describe('a video a merchant put on the page plays under the policy the page is served with', () => {
  beforeEach(() => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('no outside request')
      }),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it.each([
    ['youtube', 'dQw4w9WgXcQ', 'Hero'],
    ['youtube', 'dQw4w9WgXcQ', 'Video'],
    ['vimeo', '76979871', 'Hero'],
    ['vimeo', '76979871', 'Video'],
  ] as const)('%s video %s in a %s block is not blocked by frame-src', async (provider, videoId, kind) => {
    const { csp, player } = await openPublishedVideoPage({ provider, videoId }, kind)
    expect(player).toContain(videoId)
    const frameSrc = directive(csp, 'frame-src')
    expect(allows(frameSrc, player), `frame-src ${frameSrc.join(' ')} must allow ${player}`).toBe(true)
  })

  it('opens the policy for the two players only', async () => {
    const { csp } = await openPublishedVideoPage({ provider: 'youtube', videoId: 'dQw4w9WgXcQ' }, 'Video')
    const frameSrc = directive(csp, 'frame-src')
    expect(allows(frameSrc, 'https://challenges.cloudflare.com/turnstile')).toBe(true)
    expect(allows(frameSrc, 'https://evil.example/embed/dQw4w9WgXcQ')).toBe(false)
    expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"])
    // The player lives in a frame: no third-party script may run in the buyer page itself.
    expect(directive(csp, 'script-src')).toEqual(["'self'", 'https://challenges.cloudflare.com'])
  })
})
