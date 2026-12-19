// @vitest-environment happy-dom
// FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY（I3 / P0）独立回归测试（J2-03 测试先行）：
// 覆盖：
// 1. 构建边界隔离：mobile-return-url.ts 纯函数模块零 next/headers、next/navigation、@/server/* 与 Cookie 依赖；
//    apps/admin/src/components/mobile/** 与 apps/admin/src/app/mobile/** 下全部 "use client" 组件直接与传递闭包均不触碰 mobile-auth-guard、@/server/* 或 next/headers；
// 2. 安全回跳纯函数不退化：站内路径、query、hash 与 next + returnTo 双参数编码保持一致，拦截 //evil、https://evil、javascript:、反斜杠、控制字符与 /login 自循环；
// 3. 服务端会话守卫兼容与 401 会话过期体验：mobile-auth-guard.ts 继续完整导出 sanitizeMobileReturnPath、buildMobileLoginRedirectUrl、requireMobileSession；
//    MobileSessionExpiredBanner / MobileSessionExpiredSheet 与 MobileApprovalWorkbench 在 401 时保留在途草稿备注并诚实提示重登。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { boundaryTracker, readSessionMock } = vi.hoisted(() => ({
  boundaryTracker: { nextHeadersLoaded: false },
  readSessionMock: vi.fn(),
}))

vi.mock('next/headers', () => {
  boundaryTracker.nextHeadersLoaded = true
  return {
    cookies: async () => ({ get: () => undefined }),
    headers: async () => new Headers(),
  }
})

vi.mock('@/server/auth', () => ({
  readSession: readSessionMock,
  SESSION_COOKIE: 'admin_session',
  LOCAL_DEV_TENANT_ID: '00000000-0000-4000-8000-000000000001',
}))

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../src')
const mobileCompDir = join(srcDir, 'components/mobile')
const mobileAppDir = join(srcDir, 'app/mobile')
const returnUrlFile = join(mobileCompDir, 'mobile-return-url.ts')
const authGuardFile = join(mobileCompDir, 'mobile-auth-guard.ts')
const authLoopFile = join(mobileCompDir, 'mobile-auth-loop.tsx')
const workbenchFile = join(mobileCompDir, 'mobile-approval-workbench.tsx')

interface MobileReturnUrlModule {
  sanitizeMobileReturnPath: (nextPath?: string | null, fallback?: string) => string
  buildMobileLoginRedirectUrl: (returnPath?: string | null) => string
}

interface MobileAuthGuardModule extends MobileReturnUrlModule {
  requireMobileSession: (returnPath?: string) => Promise<{ tenantId: string; userId: string }>
}

interface MobileAuthLoopModule {
  MobileSessionExpiredBanner: ComponentType<{
    readonly locale: string
    readonly returnPath?: string
    readonly onOpenSheet?: () => void
  }>
  MobileSessionExpiredSheet: ComponentType<{
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly locale: string
    readonly returnPath?: string
  }>
}

interface MobileApprovalWorkbenchModule {
  MobileApprovalWorkbench: ComponentType<{
    readonly locale: string
    readonly currentPath?: string
    readonly initialTab?: 'all' | 'quotes' | 'facts' | 'site'
    readonly autoLoad?: boolean
  }>
}

function walkCodeFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...walkCodeFiles(full))
    } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
      out.push(full)
    }
  }
  return out.sort()
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function isUseClientFile(filePath: string): boolean {
  const cleaned = stripComments(readFileSync(filePath, 'utf8')).trimStart()
  return cleaned.startsWith("'use client'") || cleaned.startsWith('"use client"')
}

function extractModuleSpecifiers(filePath: string): string[] {
  if (!existsSync(filePath) || (!filePath.endsWith('.ts') && !filePath.endsWith('.tsx'))) {
    return []
  }
  const src = stripComments(readFileSync(filePath, 'utf8'))
  const specs = new Set<string>()
  for (const match of src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
    if (match[1]) specs.add(match[1])
  }
  for (const match of src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (match[1]) specs.add(match[1])
  }
  return [...specs]
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let base: string | null = null
  if (specifier.startsWith('@/')) {
    base = join(srcDir, specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = normalize(join(dirname(fromFile), specifier))
  }
  if (!base) return null
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx'), `${base}.json`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate
    }
  }
  return base
}

function findForbiddenBoundaryEdges(entryFile: string, forbidNavigation = false): string[] {
  const visited = new Set<string>()
  const queue: Array<{ file: string; chain: string[] }> = [{ file: entryFile, chain: [relative(srcDir, entryFile)] }]
  const violations: string[] = []

  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || visited.has(current.file)) continue
    visited.add(current.file)

    for (const spec of extractModuleSpecifiers(current.file)) {
      const forbiddenExternal =
        spec === 'next/headers' ||
        spec === 'next/cookies' ||
        spec.startsWith('next/headers/') ||
        spec.startsWith('@/server/') ||
        spec === '@/server' ||
        spec.includes('mobile-auth-guard') ||
        (forbidNavigation && (spec === 'next/navigation' || spec.startsWith('next/navigation/')))

      if (forbiddenExternal) {
        violations.push(`${current.chain.join(' -> ')} => ${spec}`)
        continue
      }

      const resolved = resolveLocalModule(current.file, spec)
      if (!resolved) continue
      const relTarget = relative(srcDir, resolved).replace(/\\/g, '/')
      if (relTarget.startsWith('server/') || relTarget === 'components/mobile/mobile-auth-guard.ts') {
        violations.push(`${current.chain.join(' -> ')} => ${relTarget}`)
        continue
      }
      if (existsSync(resolved) && (resolved.endsWith('.ts') || resolved.endsWith('.tsx')) && !visited.has(resolved)) {
        queue.push({ file: resolved, chain: [...current.chain, relTarget] })
      }
    }
  }

  return violations
}

async function loadReturnUrlModule(): Promise<MobileReturnUrlModule> {
  return (await import(/* @vite-ignore */ returnUrlFile)) as MobileReturnUrlModule
}

async function loadAuthGuardModule(): Promise<MobileAuthGuardModule> {
  return (await import(/* @vite-ignore */ authGuardFile)) as MobileAuthGuardModule
}

async function loadAuthLoopModule(): Promise<MobileAuthLoopModule> {
  return (await import(/* @vite-ignore */ authLoopFile)) as MobileAuthLoopModule
}

async function loadWorkbenchModule(): Promise<MobileApprovalWorkbenchModule> {
  return (await import(/* @vite-ignore */ workbenchFile)) as MobileApprovalWorkbenchModule
}

const QUOTE_DRAFT_A = '11111111-1111-4111-8111-111111111901'
const QUOTE_DRAFT_B = '11111111-1111-4111-8111-111111111902'

function makePendingQuotesFixture() {
  return {
    quotes: [
      {
        id: QUOTE_DRAFT_A,
        kind: 'QUOTE',
        status: 'DRAFT',
        number: null,
        currency: 'USD',
        totalMinor: '96000',
        incoterm: 'FOB',
        incotermPlace: 'Ningbo',
        paymentTerms: '30% T/T deposit',
        leadTime: '14 days',
        validUntilIso: '2026-12-31T00:00:00.000Z',
        lineCount: 1,
        hasIssuedVersion: false,
      },
      {
        id: QUOTE_DRAFT_B,
        kind: 'PROFORMA',
        status: 'DRAFT',
        number: null,
        currency: 'EUR',
        totalMinor: '45000',
        incoterm: 'CIF',
        incotermPlace: 'Rotterdam',
        paymentTerms: '100% T/T',
        leadTime: '21 days',
        validUntilIso: null,
        lineCount: 1,
        hasIssuedVersion: false,
      },
    ],
    paymentRequests: [],
    channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
  }
}

async function flushUi() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function setTextFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY · 客户端/服务端构建边界静态与运行时隔离', () => {
  it('mobile-return-url.ts 独立存在且零服务端/路由/Cookie 依赖，全部移动端 "use client" 组件闭包永不触碰 mobile-auth-guard、@/server/* 或 next/headers', () => {
    expect(existsSync(returnUrlFile), '缺少客户端安全纯函数模块 mobile-return-url.ts').toBe(true)

    const returnUrlSrc = readFileSync(returnUrlFile, 'utf8')
    expect(returnUrlSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(returnUrlSrc).not.toMatch(/next\/headers|next\/navigation|@\/server|cookies|currentSession|requireSession|'use server'|"use server"/)
    expect(extractModuleSpecifiers(returnUrlFile)).toEqual([])
    expect(findForbiddenBoundaryEdges(returnUrlFile, true)).toEqual([])

    const mobileFiles = [...walkCodeFiles(mobileCompDir), ...walkCodeFiles(mobileAppDir)]
    const clientFiles = mobileFiles.filter(isUseClientFile)
    expect(clientFiles.length).toBeGreaterThanOrEqual(15)

    for (const clientFile of clientFiles) {
      const violations = findForbiddenBoundaryEdges(clientFile, false)
      expect(violations, `客户端组件存在越界服务端依赖: ${relative(srcDir, clientFile)}`).toEqual([])
    }
  })

  it('运行时加载 mobile-return-url、mobile-auth-loop 与 mobile-approval-workbench 均不会触发 next/headers 模块求值', async () => {
    expect(existsSync(returnUrlFile)).toBe(true)
    const returnUrlMod = await loadReturnUrlModule()
    const authLoopMod = await loadAuthLoopModule()
    const workbenchMod = await loadWorkbenchModule()

    expect(typeof returnUrlMod.sanitizeMobileReturnPath).toBe('function')
    expect(typeof returnUrlMod.buildMobileLoginRedirectUrl).toBe('function')
    expect(typeof authLoopMod.MobileSessionExpiredBanner).toBe('function')
    expect(typeof authLoopMod.MobileSessionExpiredSheet).toBe('function')
    expect(typeof workbenchMod.MobileApprovalWorkbench).toBe('function')
    expect(boundaryTracker.nextHeadersLoaded).toBe(false)
  })
})

describe('FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY · 安全回跳 URL 纯函数与服务端会话守卫一致性', () => {
  beforeEach(() => {
    readSessionMock.mockReset()
  })

  it('sanitizeMobileReturnPath 与 buildMobileLoginRedirectUrl 保留站内路径/query/hash 与双参数编码，严格拦截一切外部与非法回跳', async () => {
    const { sanitizeMobileReturnPath, buildMobileLoginRedirectUrl } = await loadReturnUrlModule()

    expect(sanitizeMobileReturnPath('/mobile')).toBe('/mobile')
    expect(sanitizeMobileReturnPath('/mobile/approvals')).toBe('/mobile/approvals')
    expect(sanitizeMobileReturnPath('/mobile/approvals?tab=quotes&filter=high')).toBe('/mobile/approvals?tab=quotes&filter=high')
    expect(sanitizeMobileReturnPath('/mobile/approvals?tab=facts#fact-card-2')).toBe('/mobile/approvals?tab=facts#fact-card-2')
    expect(sanitizeMobileReturnPath('/mobile/quotes#pending')).toBe('/mobile/quotes#pending')
    expect(sanitizeMobileReturnPath('  /mobile/approvals?tab=site  ')).toBe('/mobile/approvals?tab=site')

    expect(sanitizeMobileReturnPath('', '/mobile')).toBe('/mobile')
    expect(sanitizeMobileReturnPath(null, '//evil.example/fallback')).toBe('/mobile/approvals')
    expect(sanitizeMobileReturnPath(undefined, 'https://evil.example/fallback')).toBe('/mobile/approvals')

    const rejectedInputs: Array<string | null | undefined> = [
      '//evil.example/phish',
      '///evil.example/path',
      'https://evil.example/mobile',
      'http://evil.example/mobile',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '/\\evil.example',
      '/mobile\\..\\admin',
      '/mobile/approvals\u0000',
      '/mobile/approvals\r\nSet-Cookie:admin_session=spoof',
      '/mobile/approvals\u001f',
      '/mobile/approvals\u007f',
      '/login',
      '/login/',
      '/login?next=/mobile',
      '/LOGIN?returnTo=/mobile',
      '/login/reset',
      'mobile/approvals',
      '',
      '   ',
      null,
      undefined,
    ]
    for (const candidate of rejectedInputs) {
      expect(sanitizeMobileReturnPath(candidate), `必须拒绝非法回跳输入: ${String(candidate)}`).toBe('/mobile/approvals')
    }

    const targetWithQueryAndHash = '/mobile/approvals?tab=quotes#quote-1'
    const encoded = encodeURIComponent(targetWithQueryAndHash)
    const redirectUrl = buildMobileLoginRedirectUrl(targetWithQueryAndHash)
    expect(redirectUrl).toBe(`/login?next=${encoded}&returnTo=${encoded}`)

    const parsed = new URL(redirectUrl, 'https://admin.local')
    expect(parsed.pathname).toBe('/login')
    expect(parsed.searchParams.get('next')).toBe(targetWithQueryAndHash)
    expect(parsed.searchParams.get('returnTo')).toBe(targetWithQueryAndHash)

    expect(buildMobileLoginRedirectUrl('//evil.example/steal')).toBe('/login?next=%2Fmobile%2Fapprovals&returnTo=%2Fmobile%2Fapprovals')
  })

  it('mobile-auth-guard.ts 原样重导出安全回跳纯函数，且 requireMobileSession 未登录重定向与已登录放行语义不变', async () => {
    const returnUrlMod = await loadReturnUrlModule()
    const authGuardMod = await loadAuthGuardModule()

    expect(authGuardMod.sanitizeMobileReturnPath).toBe(returnUrlMod.sanitizeMobileReturnPath)
    expect(authGuardMod.buildMobileLoginRedirectUrl).toBe(returnUrlMod.buildMobileLoginRedirectUrl)
    expect(typeof authGuardMod.requireMobileSession).toBe('function')

    readSessionMock.mockResolvedValueOnce(null)
    await expect(authGuardMod.requireMobileSession('/mobile/approvals?tab=facts')).rejects.toMatchObject({
      digest: expect.stringContaining('/login?next=%2Fmobile%2Fapprovals%3Ftab%3Dfacts&returnTo=%2Fmobile%2Fapprovals%3Ftab%3Dfacts'),
    })

    readSessionMock.mockResolvedValueOnce(null)
    await expect(authGuardMod.requireMobileSession('https://evil.example/hijack')).rejects.toMatchObject({
      digest: expect.stringContaining('/login?next=%2Fmobile%2Fapprovals&returnTo=%2Fmobile%2Fapprovals'),
    })

    const activeSession = { tenantId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000099' }
    readSessionMock.mockResolvedValueOnce(activeSession)
    await expect(authGuardMod.requireMobileSession('/mobile/approvals')).resolves.toEqual(activeSession)
  })
})

describe('FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY · 401 会话过期双语提示、重登弹层与在途草稿现场保留', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
    view.happyDOM.setViewport({ width: 390, height: 844 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    fetchMock.mockReset().mockRejectedValue(new Error('unexpected fetch'))
    vi.stubGlobal('fetch', fetchMock)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  function get<T extends HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`Missing element: ${selector}`)
    return el
  }

  it.each(['zh-CN', 'en'] as const)(
    'MobileSessionExpiredBanner 与 MobileSessionExpiredSheet (%s) 输出合规重登双参数链接与 assertive 告警语义',
    async (locale) => {
      const { MobileSessionExpiredBanner, MobileSessionExpiredSheet } = await loadAuthLoopModule()
      const onOpenSheet = vi.fn()
      const onOpenChange = vi.fn()

      await act(async () => {
        root.render(
          h(
            'div',
            null,
            h(MobileSessionExpiredBanner, { locale, returnPath: '/mobile/approvals?tab=site#live', onOpenSheet }),
            h(MobileSessionExpiredSheet, { open: true, onOpenChange, locale, returnPath: '/mobile/approvals?tab=site#live' }),
          ),
        )
      })
      await flushUi()

      const expectedHref = '/login?next=%2Fmobile%2Fapprovals%3Ftab%3Dsite%23live&returnTo=%2Fmobile%2Fapprovals%3Ftab%3Dsite%23live'
      const banner = get('[data-mobile-auth-banner="session-expired"]')
      expect(banner.getAttribute('role')).toBe('alert')
      expect(banner.getAttribute('aria-live')).toBe('assertive')

      const bannerLink = get<HTMLAnchorElement>('a[data-mobile-auth-action="relogin"]')
      expect(bannerLink.getAttribute('href')).toBe(expectedHref)
      expect(bannerLink.className).toContain('min-h-11')

      const openSheetBtn = get<HTMLButtonElement>('button[data-mobile-auth-action="open-sheet"]')
      await act(async () => openSheetBtn.click())
      expect(onOpenSheet).toHaveBeenCalledTimes(1)

      const sheetLink = get<HTMLAnchorElement>('a[data-mobile-auth-sheet-action="relogin"]')
      expect(sheetLink.getAttribute('href')).toBe(expectedHref)
      expect(sheetLink.className).toContain('min-h-11')

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('MobileApprovalWorkbench 遭遇 401 会话过期时完整保留待审卡片与在途退回草稿输入', async () => {
    const { MobileApprovalWorkbench } = await loadWorkbenchModule()

    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url.endsWith('/api/merchant/quotes')) return Response.json(makePendingQuotesFixture())
      if (method === 'GET' && url.endsWith('/api/merchant/facts')) {
        return Response.json({ utcToday: '2026-12-16', counts: { pending: 0, confirmed: 1, expired: 0, rejected: 0 }, items: [] })
      }
      if (method === 'GET' && url.endsWith('/api/releases')) {
        return Response.json({ site: null, releases: [] })
      }
      if (method === 'PATCH' && url.includes(`/api/merchant/quotes/${QUOTE_DRAFT_A}`)) {
        return Response.json({ code: 'unauthenticated', error: 'unauthenticated' }, { status: 401 })
      }
      return Response.json({ code: 'not_found' }, { status: 404 })
    })

    await act(async () => {
      root.render(h(MobileApprovalWorkbench, { locale: 'zh-CN', currentPath: '/mobile/approvals?tab=quotes', initialTab: 'quotes', autoLoad: true }))
    })
    await flushUi()

    expect(host.querySelectorAll('[data-quote-approval-card]').length).toBe(2)

    await act(async () => get<HTMLButtonElement>(`button[data-quote-action="reject"][data-quote-id="${QUOTE_DRAFT_A}"]`).click())
    await act(async () => get<HTMLButtonElement>('button[data-quote-reject-reason="missing_spec"]').click())
    const draftNote = '保留在途审批备注：核实 Ningbo FOB 包装箱规后再发报价'
    await act(async () => {
      setTextFieldValue(get<HTMLTextAreaElement>('textarea[data-quote-reject-note]'), draftNote)
    })
    await act(async () => get<HTMLButtonElement>('button[data-quote-reject-submit]').click())
    await flushUi()

    expect(host.querySelectorAll('[data-quote-approval-card]').length).toBe(2)
    expect(get<HTMLTextAreaElement>('textarea[data-quote-reject-note]').value).toBe(draftNote)

    const expectedLoginHref = '/login?next=%2Fmobile%2Fapprovals%3Ftab%3Dquotes&returnTo=%2Fmobile%2Fapprovals%3Ftab%3Dquotes'
    const banner = get('[data-mobile-auth-banner="session-expired"]')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.getAttribute('aria-live')).toBe('assertive')
    expect(get<HTMLAnchorElement>('a[data-mobile-auth-action="relogin"]').getAttribute('href')).toBe(expectedLoginHref)
    expect(get<HTMLAnchorElement>('a[data-mobile-auth-sheet-action="relogin"]').getAttribute('href')).toBe(expectedLoginHref)
  })
})
