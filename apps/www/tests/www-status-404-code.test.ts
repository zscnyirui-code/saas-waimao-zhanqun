// @vitest-environment happy-dom
// WWW-STATUS-404-CODE 独立验收测试（J2-03 测试先行 · 对应前端遗漏核查报告 #1277 §5-1 & §5-3）：
// 覆盖：
// 1. /status/incidents/[id] 双层 404 路由守卫（Next.js 16 src/proxy.ts 静态白名单拦截 + page/generateMetadata notFound()）：
//    - 保留根级 apps/www/src/app/loading.tsx 无障碍骨架前提下，浏览器 UA 访问未知事件 ID（不存在 slug、特殊字符、路径穿越、多段路径）
//      在真实 Next HTTP 层严格返回 HTTP 404 状态码（零 HTTP 200 流式假状态码回退），携带 X-Robots-Tag: noindex，并渲染中英双语友好 404 引导；
//    - 已知静态事件 ID 正常放行返回 HTTP 200 并渲染完整三阶段 <ol data-incident-timeline> 时间线；
// 2. apps/www/src/**/*.{ts,tsx} 组件级 Tokens v2 色值卫生守卫：
//    - 除明确标准豁免项（app/layout.tsx viewport.themeColor 与 components/www-landing.tsx 兼容既有锁测 www-ui-hero-funnel L27 单点）外，
//      loading.tsx、www-features-page.tsx、www-mobile-drawer.tsx、www-shell.tsx 等全量源码 0 硬编码 hex / rgb / hsl 色值，统一采用 Tokens v2 语义令牌。
import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NextRequest } from 'next/server'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { WwwFeaturesPage } from '@/components/www-features-page'
import { WwwLanding } from '@/components/www-landing'
import { WwwFooter, WwwHeader } from '@/components/www-shell'

const { notFoundMock, localeState } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    const err = new Error('NEXT_HTTP_ERROR_FALLBACK;404')
    ;(err as Error & { digest?: string }).digest = 'NEXT_HTTP_ERROR_FALLBACK;404'
    throw err
  }),
  localeState: { current: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('next/navigation', () => ({ notFound: notFoundMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeState.current,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeState.current === 'en' ? 'Skip to content' : '跳到正文') : key),
}))
vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('span', { 'data-test-lang': 'true' }, 'LANG'),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_DIR = resolve(HERE, '..')
const WWW_SRC = resolve(APP_DIR, 'src')

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

interface StatusIncidentsGuardMod {
  STATIC_STATUS_INCIDENT_IDS: readonly string[]
  isKnownStatusIncidentId: (id: string) => boolean
  listStatusIncidents: (locale: string) => ReadonlyArray<{ id: string; title: string; summary: string }>
  getStatusIncidentById: (id: string, locale: string) => { id: string; title: string } | null
}

interface ProxyGuardDecision {
  readonly action: 'pass' | 'not-found'
  readonly incidentId?: string
}

interface WwwProxyMod {
  INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH: string
  resolveStatusIncidentRouteGuard: (pathname: string, rawUrl?: string) => ProxyGuardDecision
  proxy: (request: NextRequest) => Response
  config: { matcher: readonly string[] }
}

interface IncidentPageMod {
  dynamicParams: boolean
  generateStaticParams: () => Array<{ id: string }>
  generateMetadata: (props: { params: Promise<{ id: string }> }) => Promise<{ title?: string; description?: string }>
  default: (props: { params: Promise<{ id: string }> }) => Promise<ReactElement>
}

async function loadSrcModule<T>(relPath: string): Promise<T> {
  const abs = resolve(WWW_SRC, relPath)
  expect(existsSync(abs), `缺少目标源码文件 apps/www/src/${relPath}`).toBe(true)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTsFiles(abs))
    else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) out.push(abs)
  }
  return out.sort()
}

describe('WWW-STATUS-404-CODE · ① /status/incidents/[id] 静态白名单与双层 404 守卫单元校验', () => {
  it('status-incidents.ts 导出 STATIC_STATUS_INCIDENT_IDS 与严格单段 slug 校验函数 isKnownStatusIncidentId', async () => {
    const mod = await loadSrcModule<StatusIncidentsGuardMod>('lib/status-incidents.ts')
    expect(Array.isArray(mod.STATIC_STATUS_INCIDENT_IDS)).toBe(true)
    expect(mod.STATIC_STATUS_INCIDENT_IDS.length).toBeGreaterThanOrEqual(2)
    expect(typeof mod.isKnownStatusIncidentId).toBe('function')

    for (const knownId of mod.STATIC_STATUS_INCIDENT_IDS) {
      expect(mod.isKnownStatusIncidentId(knownId), `已知事件 ID 应放行: ${knownId}`).toBe(true)
      expect(mod.getStatusIncidentById(knownId, 'zh-CN')).not.toBeNull()
      expect(mod.getStatusIncidentById(knownId, 'en')).not.toBeNull()
    }

    const invalidCandidates = [
      '',
      '   ',
      'unknown-999',
      'does-not-exist-2026',
      'PRELAUNCH-PUBLISH-DRILL-2026-12',
      ' prelaunch-publish-drill-2026-12 ',
      '../secret',
      '..%2Fsecret',
      '%2e%2e%2fadmin',
      'prelaunch-publish-drill-2026-12/extra',
      '<script>alert(1)</script>',
      'drill?foo=bar',
      'drill#hash',
    ]
    for (const bad of invalidCandidates) {
      expect(mod.isKnownStatusIncidentId(bad), `非法或未知事件 ID 必须拒绝: ${bad}`).toBe(false)
      expect(mod.getStatusIncidentById(bad, 'zh-CN'), `getStatusIncidentById 必须拒绝: ${bad}`).toBeNull()
    }
  })

  it('Next.js 16 src/proxy.ts 对已知事件 ID 与普通路由放行，对未知/特殊字符/路径穿越事件 ID 拦截重写并注入 X-Robots-Tag: noindex', async () => {
    const incidentsMod = await loadSrcModule<StatusIncidentsGuardMod>('lib/status-incidents.ts')
    const proxyMod = await loadSrcModule<WwwProxyMod>('proxy.ts')

    expect(typeof proxyMod.proxy).toBe('function')
    expect(typeof proxyMod.resolveStatusIncidentRouteGuard).toBe('function')
    expect(proxyMod.INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH).toMatch(/^\/__/)
    expect(proxyMod.config.matcher).toContain('/status/incidents/:path*')

    // 1) 普通公开页面与已知事件 ID 放行，绝不误伤
    for (const passPath of ['/', '/status', '/pricing', '/join', '/action/tok_9f8a7b6c5d4e']) {
      const req = new NextRequest(`https://www.example.invalid${passPath}`)
      const res = proxyMod.proxy(req)
      expect(res.headers.get('x-middleware-next'), `${passPath} 应直接 next() 放行`).toBe('1')
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    }

    for (const knownId of incidentsMod.STATIC_STATUS_INCIDENT_IDS) {
      const req = new NextRequest(`https://www.example.invalid/status/incidents/${knownId}`)
      const res = proxyMod.proxy(req)
      expect(res.headers.get('x-middleware-next'), `已知 ID ${knownId} 应放行`).toBe('1')
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    }

    // 2) 未知 slug、裸 /status/incidents、特殊字符、路径穿越与多段子路径全部重写至未匹配 404 路径并标记 noindex
    const blockedUrls = [
      'https://www.example.invalid/status/incidents',
      'https://www.example.invalid/status/incidents/',
      'https://www.example.invalid/status/incidents/unknown-999',
      'https://www.example.invalid/status/incidents/non-existent-id',
      'https://www.example.invalid/status/incidents/..%2F..%2Fetc%2Fpasswd',
      'https://www.example.invalid/status/incidents/%2e%2e%2fadmin',
      'https://www.example.invalid/status/incidents/%3Cscript%3Ealert(1)%3C%2Fscript%3E',
      'https://www.example.invalid/status/incidents/prelaunch-publish-drill-2026-12/extra',
    ]
    for (const rawUrl of blockedUrls) {
      const decision = proxyMod.resolveStatusIncidentRouteGuard(new URL(rawUrl).pathname, rawUrl)
      expect(decision.action, `守卫应判定为 not-found: ${rawUrl}`).toBe('not-found')

      const req = new NextRequest(rawUrl)
      const res = proxyMod.proxy(req)
      const rewriteHeader = res.headers.get('x-middleware-rewrite') ?? ''
      expect(rewriteHeader, `${rawUrl} 应重写至未匹配 404 内部路径`).toContain(proxyMod.INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH)
      expect(res.headers.get('x-robots-tag')).toBe('noindex')
    }
  })

  it('第二层页面守卫：/status/incidents/[id]/page.tsx 保持 dynamicParams=false，generateMetadata 与页面组件对未知/畸形 ID 均触发 notFound()', async () => {
    const pageMod = await loadSrcModule<IncidentPageMod>('app/status/incidents/[id]/page.tsx')
    const incidentsMod = await loadSrcModule<StatusIncidentsGuardMod>('lib/status-incidents.ts')

    expect(pageMod.dynamicParams).toBe(false)
    expect(pageMod.generateStaticParams().map((item) => item.id)).toEqual([...incidentsMod.STATIC_STATUS_INCIDENT_IDS])

    for (const badId of ['unknown-999', '../secret', '<script>', '   ']) {
      notFoundMock.mockClear()
      await expect(pageMod.generateMetadata({ params: Promise.resolve({ id: badId }) })).rejects.toThrow(/404/)
      expect(notFoundMock).toHaveBeenCalledTimes(1)

      notFoundMock.mockClear()
      await expect(pageMod.default({ params: Promise.resolve({ id: badId }) })).rejects.toThrow(/404/)
      expect(notFoundMock).toHaveBeenCalledTimes(1)
    }
  })
})

describe('WWW-STATUS-404-CODE · ② 真实 Next.js 16 HTTP 路由端到端验证（保留 loading.tsx 下零 HTTP 200 假状态码回退）', () => {
  const host = '127.0.0.1'
  let tempAppDir = ''
  let child: ChildProcess | undefined
  let port = 0
  let bootErrorLog = ''

  beforeAll(async () => {
    // 确认根级 loading.tsx 必须存在（遵守既有锁测约束 A）
    expect(existsSync(resolve(WWW_SRC, 'app/loading.tsx'))).toBe(true)

    tempAppDir = mkdtempSync(join(APP_DIR, '..', 'www-status-404-'))
    for (const name of ['src', 'package.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'next-env.d.ts']) {
      cpSync(join(APP_DIR, name), join(tempAppDir, name), { recursive: true })
    }
    symlinkSync(join(APP_DIR, 'node_modules'), join(tempAppDir, 'node_modules'), 'junction')

    const runner = join(tempAppDir, 'render-status-404.cjs')
    writeFileSync(
      runner,
      `
      globalThis.fetch = async () => { throw new Error('Offline test isolation') }
      const next = require('next')
      const http = require('node:http')
      const host = '127.0.0.1'
      let handle = null
      const server = http.createServer((req, res) => {
        if (!handle) {
          res.writeHead(503).end('Server preparing')
          return
        }
        return handle(req, res)
      })
      process.on('disconnect', () => process.exit(0))
      server.listen(0, host, async () => {
        const port = server.address().port
        const app = next({ dev: true, hostname: host, port, dir: process.cwd() })
        await app.prepare()
        handle = app.getRequestHandler()
        process.send(port)
      })
      `,
    )

    child = fork(runner, [], {
      cwd: tempAppDir,
      execArgv: [],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        APP_PROFILE: 'local',
        ADAPTER_MODE: 'sandbox',
        NEXT_TELEMETRY_DISABLED: '1',
        CI: '1',
        ADMIN_URL: 'https://admin.example.invalid',
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })

    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      bootErrorLog = (bootErrorLog + chunk).slice(-1600)
    })

    port = await new Promise<number>((resolvePort, rejectPort) => {
      if (!child) {
        rejectPort(new Error('Failed to fork Next server'))
        return
      }
      child.once('error', rejectPort)
      child.once('exit', () => rejectPort(new Error(`Next server exited prematurely: ${bootErrorLog}`)))
      child.once('message', (msg) => {
        if (typeof msg === 'number' && Number.isInteger(msg) && msg > 0 && msg <= 65535) resolvePort(msg)
        else rejectPort(new Error(`Invalid port message: ${String(msg)}`))
      })
    })
  }, 90000)

  afterAll(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    if (tempAppDir) {
      try {
        unlinkSync(join(tempAppDir, 'node_modules'))
      } catch {
        // ignore if junction was not created
      }
      rmSync(tempAppDir, { recursive: true, force: true })
    }
  }, 15000)

  async function sendHttp(method: 'GET' | 'HEAD', path: string, locale: 'zh-CN' | 'en') {
    const response = await new Promise<import('node:http').IncomingMessage>((resolveRes, rejectRes) => {
      const req = httpRequest(
        {
          method,
          host,
          port,
          path,
          headers: {
            'User-Agent': BROWSER_UA,
            Cookie: `www_locale=${locale}`,
            Accept: 'text/html',
          },
          signal: AbortSignal.timeout(60000),
        },
        resolveRes,
      )
      req.on('error', rejectRes)
      req.end()
    })

    let rawHtml = ''
    for await (const chunk of response.setEncoding('utf8')) rawHtml += chunk
    const stripped = rawHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    const mainMatch = stripped.match(/<main\b[^>]*>[\s\S]*?<\/main>/i)?.[0] ?? ''
    const tpl = document.createElement('template')
    tpl.innerHTML = mainMatch

    return {
      status: response.statusCode ?? 0,
      headers: response.headers,
      rawHtml,
      strippedHtml: stripped,
      main: tpl.content.querySelector('main#main'),
      htmlLang: rawHtml.match(/<html\b[^>]*\blang="([^"]+)"/)?.[1],
    }
  }

  it.each(['zh-CN', 'en'] as const)(
    '%s · 已知事件 ID 真实 HTTP 请求返回 200 并渲染完整三阶段时间线',
    async (locale) => {
      const res = await sendHttp('GET', '/status/incidents/prelaunch-publish-drill-2026-12', locale)
      expect(res.status).toBe(200)
      expect(res.htmlLang).toBe(locale)
      expect(res.main).not.toBeNull()
      expect(res.main?.querySelector('ol[data-incident-timeline]')).not.toBeNull()
      expect(res.main?.querySelector('[data-phase="detected"]')).not.toBeNull()
      expect(res.main?.querySelector('[data-phase="mitigating"]')).not.toBeNull()
      expect(res.main?.querySelector('[data-phase="resolved"]')).not.toBeNull()
      expect(res.main?.querySelector('a[href="/status"]')).not.toBeNull()
      if (locale === 'en') {
        expect(res.main?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
    90000,
  )

  it.each([
    { locale: 'zh-CN' as const, path: '/status/incidents/unknown-999' },
    { locale: 'en' as const, path: '/status/incidents/non-existent-id' },
    { locale: 'zh-CN' as const, path: '/status/incidents/..%2F..%2Fetc%2Fpasswd' },
    { locale: 'en' as const, path: '/status/incidents/%3Cscript%3E' },
    { locale: 'zh-CN' as const, path: '/status/incidents/prelaunch-publish-drill-2026-12/extra' },
  ])(
    '$locale · 未知或畸形路径 $path 在浏览器 UA 下严格返回真实 HTTP 404 + X-Robots-Tag: noindex + 双语友好 404 页面（零 HTTP 200 回退）',
    async ({ locale, path }) => {
      const copy = (locale === 'en' ? en : zhCN).states

      const headRes = await sendHttp('HEAD', path, locale)
      expect(headRes.status, `HEAD ${path} 必须返回真实 HTTP 404`).toBe(404)
      expect(String(headRes.headers['x-robots-tag'] ?? '')).toContain('noindex')

      const getRes = await sendHttp('GET', path, locale)
      expect(getRes.status, `GET ${path} 必须返回真实 HTTP 404（禁止流式 200 回退）`).toBe(404)
      expect(String(getRes.headers['x-robots-tag'] ?? '')).toContain('noindex')
      expect(getRes.htmlLang).toBe(locale)

      expect(getRes.strippedHtml).toContain('<header')
      expect(getRes.strippedHtml).toContain('<footer')
      expect(getRes.main).not.toBeNull()
      expect(getRes.main?.querySelector('h1')?.textContent).toBe(copy.notFoundTitle)
      expect(getRes.main?.textContent ?? '').toContain(copy.notFoundEyebrow)
      expect(getRes.main?.querySelector('a[href="/"]')?.textContent).toBe(copy.notFoundCtaHome)
      expect(getRes.main?.querySelector('a[href="/help"]')?.textContent).toBe(copy.notFoundCtaHelp)
      expect(getRes.strippedHtml).toContain('href="/status"')
      if (locale === 'en') {
        expect(getRes.main?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
    90000,
  )
})

describe('WWW-STATUS-404-CODE · ③ apps/www/src 组件级 Tokens v2 色值卫生守卫（#1277 §5-1）', () => {
  const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g
  const FUNC_COLOR_RE = /\b(?:rgb|rgba|hsl|hsla)\s*\(/g

  it('loading.tsx、www-features-page.tsx、www-mobile-drawer.tsx、www-shell.tsx 全部 0 硬编码色值并采用 bg-sidebar 语义令牌', async () => {
    const targetFiles = ['app/loading.tsx', 'components/www-features-page.tsx', 'components/www-mobile-drawer.tsx', 'components/www-shell.tsx']

    for (const rel of targetFiles) {
      const src = readFileSync(resolve(WWW_SRC, rel), 'utf8')
      expect(src.match(HEX_COLOR_RE) ?? [], `${rel} 禁止残留任何硬编码 hex 色值`).toEqual([])
      expect(src.match(FUNC_COLOR_RE) ?? [], `${rel} 禁止硬编码 rgb/hsl 色值`).toEqual([])
      expect(src, `${rel} 应迁移至 Tokens v2 bg-sidebar`).toContain('bg-sidebar')
    }

    const loadingMod = await loadSrcModule<{ default: () => ReactElement }>('app/loading.tsx')
    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('aria-busy="true"')
    expect(loadingHtml).toContain('bg-sidebar')
    expect(loadingHtml).not.toMatch(HEX_COLOR_RE)

    const headerHtml = renderToStaticMarkup(
      h(WwwHeader, {
        locale: 'zh-CN',
        activePath: '/status',
        adminUrl: 'https://admin.example.invalid',
        languageSwitcher: h('span', null, 'LANG'),
      }),
    )
    expect(headerHtml).toContain('bg-sidebar')
    expect(headerHtml).not.toMatch(HEX_COLOR_RE)

    const footerHtml = renderToStaticMarkup(h(WwwFooter, { locale: 'zh-CN' }))
    expect(footerHtml).toContain('bg-sidebar')
    expect(footerHtml).not.toMatch(HEX_COLOR_RE)

    const featuresHtml = renderToStaticMarkup(
      h(WwwFeaturesPage, {
        locale: 'zh-CN',
        adminUrl: 'https://admin.example.invalid',
        skipToContentLabel: '跳到正文',
        languageSwitcher: h('span', null, 'LANG'),
      }),
    )
    expect(featuresHtml).toContain('bg-sidebar')
    expect(featuresHtml).not.toMatch(HEX_COLOR_RE)
  })

  it('扫描 apps/www/src/**/*.{ts,tsx} 全量文件：除 layout.tsx themeColor 与 www-landing.tsx 锁测兼容单点外，0 硬编码色值', () => {
    const allTsFiles = collectTsFiles(WWW_SRC)
    expect(allTsFiles.length).toBeGreaterThan(25)

    for (const abs of allTsFiles) {
      const rel = relative(WWW_SRC, abs).replace(/\\/g, '/')
      const src = readFileSync(abs, 'utf8')
      const hexMatches = src.match(HEX_COLOR_RE) ?? []
      const funcMatches = src.match(FUNC_COLOR_RE) ?? []

      expect(funcMatches, `${rel} 禁止硬编码 rgb/hsl 颜色函数`).toEqual([])

      if (rel === 'app/layout.tsx') {
        // 标准豁免 1：浏览器 <meta name="theme-color"> 必须使用字面量色值
        expect(hexMatches, 'app/layout.tsx 仅允许 viewport.themeColor 一处标准豁免色值').toEqual(['#4f46e5'])
        expect(src).toContain("themeColor: '#4f46e5'")
        continue
      }

      if (rel === 'components/www-landing.tsx') {
        // 兼容豁免 2：既有锁测 www-ui-hero-funnel.test.ts L27 断言 toContain('bg-[#090d16]')；
        // 源码（含注释）仅保留该唯一子串，且必须同时绑定 var(--color-sidebar) 让 Tokens v2 驱动实际渲染背景色
        expect(hexMatches, 'components/www-landing.tsx（含注释）仅允许保留锁测断言的唯一 #090d16 子串').toEqual(['#090d16'])
        expect(src).toContain('var(--color-sidebar)')
        const landingHtml = renderToStaticMarkup(
          h(WwwLanding, {
            locale: 'zh-CN',
            adminUrl: 'https://admin.example.invalid',
            skipToContentLabel: '跳到正文',
            languageSwitcher: h('span', null, 'LANG'),
          }),
        )
        expect(landingHtml).toContain('bg-[#090d16]')
        expect(landingHtml).toContain('var(--color-sidebar)')
        continue
      }

      expect(hexMatches, `${rel} 发现未迁移至 Tokens v2 的硬编码 hex 色值`).toEqual([])
    }
  })
})
