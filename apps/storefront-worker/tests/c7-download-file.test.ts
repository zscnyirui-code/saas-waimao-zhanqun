// C7-DOWNLOAD-FILE 独立验收测试（J2-03 TDD 先行锁定）：
// C7-01..03、B4-06 R1：英简（en / zh-CN）从工厂页导航进入 B09 技术下载页，沿实际下载按钮读回同版显式提供的公开 /files 配光文件，
// 核对型号、Content-Type 与原始字节；保留 /assets 下载与常规站内页面多语言本地化；
// 缺失的 /files 文件不伪装成下载（降级到同语种 /inquiry 且剥离 download 属性）；严格限制在 /files/* 范围不越界。

import { createHash } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import {
  type CompiledReleaseArtifact,
  type CompileInput,
  compileIncrementalSiteRelease,
  createStaticSiteRenderer,
  type RenderAssetMeta,
} from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const TENANT_ID = 'c7000000-0000-4000-8000-000000000909'

function makeSyntheticIes(model: string, lumens: number) {
  const content = [
    'IESNA:LM-63-2002',
    `[MANUFAC] Northlight Optoelectronics`,
    `[LUMCAT] ${model}`,
    `[LUMINAIRE] Industrial High Bay ${model}`,
    'TILT=NONE',
    `1 ${lumens} 1 3 1 1 2 0.45 0.45 0.12`,
    '1.0 1.0 150',
    '0 45 90',
    '0',
    '5200 3100 120',
    '',
  ].join('\r\n')
  const sha = createHash('sha256').update(content, 'utf8').digest('hex')
  const relPath = `files/${model}.${sha.slice(0, 16)}.ies`
  return {
    model,
    content,
    bytes: Buffer.from(content, 'utf8'),
    sha256: sha,
    relPath,
    href: `/${relPath}`,
    contentType: 'text/plain; charset=utf-8',
  }
}

function makeControlAsset() {
  const content = 'Control specification note v1\nSKU: HB-150W\n'
  const sha = createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16)
  const relPath = `assets/spec-note.${sha}.txt`
  return {
    content,
    bytes: Buffer.from(content, 'utf8'),
    relPath,
    href: `/${relPath}`,
    contentType: 'text/plain; charset=utf-8',
  }
}

function findDownloadAnchorTag(html: string, trackId: string): string {
  const escaped = trackId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`<a\\b[^>]*\\bdata-track-download="${escaped}"[^>]*>`, 'i')
  const match = html.match(re)
  if (!match) {
    throw new Error(`Missing download anchor for data-track-download="${trackId}"`)
  }
  return match[0]
}

function extractHref(anchorTag: string): string {
  const match = anchorTag.match(/\bhref="([^"]+)"/)
  if (!match?.[1]) {
    throw new Error(`Missing href on anchor: ${anchorTag}`)
  }
  return match[1]
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('C7-DOWNLOAD-FILE 技术下载页 B09 返回同版公开 /files 配光文件而非询价网页', () => {
  it('英简工厂导航进入 B09 后沿下载按钮取回同版显式提供的 /files 配光文件与 /assets 对照，缺失项不伪装成下载', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('Unexpected external network call')
      }),
    )

    const now = () => new Date('2026-12-14T09:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const hostname = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'northlight-b09')
    const baseUrl = `https://${hostname}`
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const renderer = createStaticSiteRenderer()
    const demo = buildDemoCompileInput()

    const ies = makeSyntheticIes('HB-150W', 22500)
    const controlAsset = makeControlAsset()

    const buyerPages: NonNullable<CompileInput['buyerPages']> = {
      brandName: 'Northlight Lighting',
      legalEntityName: 'Northlight Optoelectronics Co., Ltd.',
      publicFiles: {
        [ies.relPath]: {
          content: ies.content,
          contentType: ies.contentType,
        },
      },
      factory: {
        confirmedMetrics: [{ label: 'SMT Lines', value: '6', detail: 'Automated optical assembly' }],
        qcStages: [{ title: 'Integrating Sphere', description: '100% lumen & CCT verification' }],
        certifications: [],
      },
      downloadsFaq: {
        downloads: [
          {
            id: 'ies-hb150',
            title: 'HB-150W Photometric Curve',
            format: 'IES',
            sizeLabel: '340 B',
            category: 'Photometry',
            href: ies.href,
          },
          {
            id: 'asset-ctrl',
            title: 'HB-150W Application Note',
            format: 'DOC',
            sizeLabel: '44 B',
            category: 'Reference',
            href: controlAsset.href,
          },
          {
            id: 'ies-missing',
            title: 'HB-240W Unreleased Curve',
            format: 'IES',
            sizeLabel: '340 B',
            category: 'Photometry',
            href: '/files/HB-240W.unreleased.ies',
          },
          {
            id: 'outside-scope',
            title: 'Internal Draft Spec',
            format: 'PDF',
            sizeLabel: '120 KB',
            category: 'Internal',
            href: '/docs/internal-draft.pdf',
          },
        ],
        faqs: [{ question: 'Which software opens IES files?', answer: 'DIALux and AGi32.' }],
      },
    }

    const input: CompileInput = {
      ...demo,
      tenantId: TENANT_ID,
      releaseId: 'rel-b09-files-1',
      baseUrl,
      trustLevel: 'T1',
      today: '2026-12-14',
      buyerPages,
    }

    const artifact = renderer.compileStaticSiteRelease(input)
    expect(artifact.files[ies.relPath]).toEqual({
      content: ies.content,
      contentType: ies.contentType,
    })

    await runtime.siteEngine.publishStaticRelease({
      tenantId: TENANT_ID,
      releaseId: input.releaseId,
      trustLevel: input.trustLevel,
      files: {
        ...artifact.files,
        [controlAsset.relPath]: {
          content: controlAsset.content,
          contentType: controlAsset.contentType,
        },
      },
    })

    for (const locale of ['en', 'zh-CN'] as const) {
      const prefix = locale === 'en' ? '' : '/zh-CN'

      // 1. 从同语种工厂页 B07 主导航进入技术下载页 B09，核验常规页面本地化保持不变
      const factoryRes = await worker.fetch(new Request(`${baseUrl}${prefix}/factory`))
      expect(factoryRes.status).toBe(200)
      expect(factoryRes.headers.get('content-type')).toContain('text/html')
      const factoryHtml = await factoryRes.text()
      expect(factoryHtml).toContain(`lang="${locale}"`)
      expect(factoryHtml).toContain('data-buyer-page="B07_FACTORY_CAPABILITIES"')

      const navHtml = factoryHtml.match(/<ul class="bt-nav-list">([\s\S]*?)<\/ul>/)?.[1] ?? ''
      const expectedDownloadsRoute = `${prefix}/downloads`
      expect(navHtml).toContain(`href="${expectedDownloadsRoute}"`)

      // 2. 打开同语种 B09 技术下载页（沿用原组件 bt-card / bt-btn）
      const b09Res = await worker.fetch(new Request(`${baseUrl}${expectedDownloadsRoute}`))
      expect(b09Res.status).toBe(200)
      expect(b09Res.headers.get('content-type')).toContain('text/html')
      const b09Html = await b09Res.text()
      expect(b09Html).toContain('data-buyer-page="B09_DOWNLOADS_FAQ"')
      expect(b09Html).toContain(`href="${prefix}/factory"`)

      // 3. 沿已明确提供的公开 /files 配光文件下载按钮读回原始型号、类型与字节（绝不误指 /inquiry）
      const iesAnchor = findDownloadAnchorTag(b09Html, 'ies-hb150')
      expect(iesAnchor).toContain('class="bt-btn bt-btn-secondary"')
      expect(iesAnchor).toMatch(/\sdownload(?:\s|>|=)/)
      const iesHref = extractHref(iesAnchor)
      expect(iesHref).toBe(ies.href)

      const fileRes = await worker.fetch(new Request(new URL(iesHref, baseUrl)))
      expect(fileRes.status).toBe(200)
      expect(fileRes.headers.get('content-type')).toBe(ies.contentType)
      expect(fileRes.headers.get('content-type')).not.toContain('text/html')
      const fileBytes = Buffer.from(await fileRes.arrayBuffer())
      expect(fileBytes.equals(ies.bytes)).toBe(true)
      expect(fileBytes.toString('utf8')).toContain(`[LUMCAT] ${ies.model}`)

      // 4. /assets 对照按钮同样保持原路径与原始字节
      const ctrlAnchor = findDownloadAnchorTag(b09Html, 'asset-ctrl')
      expect(extractHref(ctrlAnchor)).toBe(controlAsset.href)
      expect(ctrlAnchor).toMatch(/\sdownload(?:\s|>|=)/)
      const ctrlRes = await worker.fetch(new Request(new URL(extractHref(ctrlAnchor), baseUrl)))
      expect(ctrlRes.status).toBe(200)
      expect(Buffer.from(await ctrlRes.arrayBuffer()).equals(controlAsset.bytes)).toBe(true)

      // 5. 同版未提供的缺失 /files 文件与超范围路径均降级到同语种 /inquiry，且剥离 download 属性不伪装成文件下载
      const expectedInquiryFallback = `${prefix}/inquiry`
      const missingAnchor = findDownloadAnchorTag(b09Html, 'ies-missing')
      expect(extractHref(missingAnchor)).toBe(expectedInquiryFallback)
      expect(missingAnchor).not.toMatch(/\sdownload(?:\s|>|=)/)

      const outsideAnchor = findDownloadAnchorTag(b09Html, 'outside-scope')
      expect(extractHref(outsideAnchor)).toBe(expectedInquiryFallback)
      expect(outsideAnchor).not.toMatch(/\sdownload(?:\s|>|=)/)
    }
  })

  it('支持经 CompileInput.assets 登记公开 /files 路径并与增量编译保持逐字节一致；拒绝超出 /files 范围的 publicFiles', () => {
    const renderer = createStaticSiteRenderer()
    const demo = buildDemoCompileInput()
    const iesA = makeSyntheticIes('DL-24W', 2640)

    const assets = new Map<string, RenderAssetMeta>(demo.assets)
    assets.set('asset-ies-dl24', {
      id: 'asset-ies-dl24',
      publicPath: iesA.href,
      width: 0,
      height: 0,
      altText: 'DL-24W IES',
      contentSha256: iesA.sha256,
    })

    const withAssetFile: CompileInput = {
      ...demo,
      trustLevel: 'T1',
      assets,
      buyerPages: {
        downloadsFaq: {
          downloads: [
            {
              id: 'dl24-ies',
              title: 'DL-24W Photometric',
              format: 'IES',
              sizeLabel: '310 B',
              category: 'Photometry',
              href: iesA.href,
            },
          ],
          faqs: [],
        },
      },
    }

    const assetCompiled: CompiledReleaseArtifact = renderer.compileStaticSiteRelease(withAssetFile)
    for (const docPath of ['downloads/index.html', 'zh-CN/downloads/index.html']) {
      const html = assetCompiled.files[docPath]?.content ?? ''
      const anchor = findDownloadAnchorTag(html, 'dl24-ies')
      expect(extractHref(anchor)).toBe(iesA.href)
      expect(anchor).toMatch(/\sdownload(?:\s|>|=)/)
    }

    // 增量编译：从无文件 -> 显式提供 publicFiles -> 撤回 publicFiles，均与全量编译逐字节一致
    const withoutFileInput: CompileInput = {
      ...demo,
      trustLevel: 'T1',
      buyerPages: {
        downloadsFaq: {
          downloads: [
            {
              id: 'dl24-ies',
              title: 'DL-24W Photometric',
              format: 'IES',
              sizeLabel: '310 B',
              category: 'Photometry',
              href: iesA.href,
            },
          ],
          faqs: [],
        },
      },
    }
    const withoutFileArtifact = renderer.compileStaticSiteRelease(withoutFileInput)
    expect(extractHref(findDownloadAnchorTag(withoutFileArtifact.files['downloads/index.html']?.content ?? '', 'dl24-ies'))).toBe('/inquiry')

    const withPublicFileInput: CompileInput = {
      ...withoutFileInput,
      buyerPages: {
        ...withoutFileInput.buyerPages,
        publicFiles: {
          [iesA.relPath]: { content: iesA.content, contentType: iesA.contentType },
        },
      },
    }
    const addedInc = compileIncrementalSiteRelease(withoutFileArtifact, withoutFileInput, withPublicFileInput, renderer.fullBlockRegistry)
    expect(addedInc.artifact).toEqual(renderer.compileStaticSiteRelease(withPublicFileInput))
    expect(extractHref(findDownloadAnchorTag(addedInc.artifact.files['zh-CN/downloads/index.html']?.content ?? '', 'dl24-ies'))).toBe(iesA.href)

    const withdrawnInc = compileIncrementalSiteRelease(addedInc.artifact, withPublicFileInput, withoutFileInput, renderer.fullBlockRegistry)
    expect(withdrawnInc.artifact).toEqual(withoutFileArtifact)

    // 越出 /files/* 范围或包含路径穿越的 publicFiles 必须在编译期失败关闭
    for (const badPath of ['docs/manual.pdf', '/assets/override.js', 'files/../index.html', 'files/', '/private/secret.ies']) {
      expect(
        () =>
          renderer.compileStaticSiteRelease({
            ...withoutFileInput,
            buyerPages: {
              ...withoutFileInput.buyerPages,
              publicFiles: {
                [badPath]: { content: 'bad', contentType: 'text/plain' },
              },
            },
          }),
        badPath,
      ).toThrow()
    }
  })
})
