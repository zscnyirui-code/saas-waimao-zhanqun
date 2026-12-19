// @vitest-environment happy-dom
// ADM-RELEASE-QA-ROLLBACK-UI 独立验收锁测（J2-03 TDD 先行 · UI-DK-09 / UI-OV-12）：
// 1. 路由架构与安全边界：/site/releases/qa 独占路径（page.tsx requireSession + AppShell + LocalDemoNotice、loading.tsx、'use client' error.tsx、无 'use client' 领域模型）、Tokens v2 零硬编码色值、不触碰既有 /site/releases/page.tsx；
// 2. 双语与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 键集对齐、英文零中文残留、零内部研发代号与调试自证字样；
// 3. 纯领域模型：原始 36 位 UUID 全局脱敏、4 维度质检分类（facts / seo / compliance / performance）与修复链接映射、严重级别筛选、回滚前置资格与确认输入校验；
// 4. 真实 API 接线与版本选择器（UI-DK-09）：GET /api/releases（cache: 'no-store'）与 GET /api/releases/[releaseId]/qa-report，展示版本号/序号/UTC 时间戳/LIVE 状态徽标，DOM textContent 与 innerHTML 零原始 UUID 泄漏，全交互控件 min-h-11；
// 5. 四维质检差距检视器（UI-DK-09）：按 facts / seo / compliance / performance 渲染 PASS / WARNING / BLOCKER 检查状态、按严重度与维度筛选、可跳转修复入口，以及 403 / 503 报告读取错误重试恢复；
// 6. 安全回滚预检与原生 <dialog> 二次确认（UI-OV-12）：LIVE / FAILED 版本禁止回滚，SUPERSEDED 版本点击仅触发 showModal()（无冗余 role/aria-modal、零提前 POST、取消归焦触发器），原因与版本号确认词必填校验（非法提交零 POST、aria-invalid、role="alert"、聚焦首错控件）；
// 7. 回滚异常与冲突处理：POST /api/releases/[releaseId]/rollback 覆盖 409 冲突、403 无权限、503 服务暂不可用与 422 数据库质检门禁阻断；
// 8. 回滚成功闭环：200 OK 关闭原生 <dialog>、展示回滚上线回执（v1 -> v4）并自动回读 GET /api/releases 与新版本质检报告。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const QA_DIR = resolve(ADMIN_SRC, 'app/site/releases/qa')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const SITE_UUID = '11111111-2222-4333-8444-555555555555'
const REL_V3_LIVE_UUID = 'aaaaaaaa-1111-4222-8333-444444444403'
const REL_V2_FAILED_UUID = 'bbbbbbbb-1111-4222-8333-444444444402'
const REL_V1_SUPERSEDED_UUID = 'cccccccc-1111-4222-8333-444444444401'
const REL_V4_ROLLED_UUID = 'dddddddd-1111-4222-8333-444444444404'
const REPORT_V3_UUID = 'eeeeeeee-1111-4222-8333-999999999903'
const REPORT_V2_UUID = 'eeeeeeee-1111-4222-8333-999999999902'
const REPORT_V1_UUID = 'eeeeeeee-1111-4222-8333-999999999901'
const REPORT_V4_UUID = 'eeeeeeee-1111-4222-8333-999999999904'
const EMBEDDED_FACT_UUID = 'f0f0f0f0-aaaa-4bbb-8ccc-1234567890ab'

type Locale = 'zh-CN' | 'en'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

interface WorkbenchProps {
  readonly locale: Locale
  readonly initialSnapshot?: unknown
}

async function loadQaModule<T>(fileName: string): Promise<T> {
  const abs = resolve(QA_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function setFormValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function buildReleasesFixture() {
  return {
    site: {
      id: SITE_UUID,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      currentReleaseId: REL_V3_LIVE_UUID,
      draftPageCount: 6,
    },
    releases: [
      {
        id: REL_V3_LIVE_UUID,
        version: 3,
        status: 'LIVE',
        qaStatus: 'PASSED',
        blockingCount: 0,
        warningCount: 0,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: '2026-12-15T10:30:00.000Z',
        createdAt: '2026-12-15T10:29:00.000Z',
      },
      {
        id: REL_V2_FAILED_UUID,
        version: 2,
        status: 'FAILED',
        qaStatus: 'FAILED',
        blockingCount: 2,
        warningCount: 1,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: null,
        createdAt: '2026-12-14T16:15:00.000Z',
      },
      {
        id: REL_V1_SUPERSEDED_UUID,
        version: 1,
        status: 'SUPERSEDED',
        qaStatus: 'PASSED',
        blockingCount: 0,
        warningCount: 1,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: '2026-12-12T08:00:00.000Z',
        createdAt: '2026-12-12T07:58:00.000Z',
      },
    ],
  }
}

function buildQaReportFixture(releaseId: string) {
  if (releaseId === REL_V3_LIVE_UUID) {
    return {
      releaseId,
      report: {
        id: REPORT_V3_UUID,
        source: 'BOUND' as const,
        status: 'PASSED' as const,
        blockingCount: 0,
        warningCount: 0,
        findings: [],
        hasMore: false,
      },
    }
  }
  if (releaseId === REL_V2_FAILED_UUID) {
    return {
      releaseId,
      report: {
        id: REPORT_V2_UUID,
        source: 'BOUND' as const,
        status: 'FAILED' as const,
        blockingCount: 2,
        warningCount: 1,
        findings: [
          {
            id: 'f1111111-1111-4111-8111-111111111111',
            severity: 'BLOCKER' as const,
            code: 'unconfirmed_fact',
            locale: 'en',
            pointer: `/pages/0/blocks/${EMBEDDED_FACT_UUID}`,
            message: `Referenced certificate fact is unconfirmed or expired: ${EMBEDDED_FACT_UUID}`,
          },
          {
            id: 'f2222222-2222-4222-8222-222222222222',
            severity: 'BLOCKER' as const,
            code: 'missing_privacy_page',
            locale: null,
            pointer: '/routes/privacy',
            message: 'Required privacy policy route is missing from storefront bundle.',
          },
          {
            id: 'f3333333-3333-4333-8333-333333333333',
            severity: 'WARNING' as const,
            code: 'stale_translation',
            locale: 'zh-CN',
            pointer: '/pages/about/metaDescription',
            message: 'Localized SEO summary lags behind updated default locale draft.',
          },
        ],
        hasMore: false,
      },
    }
  }
  if (releaseId === REL_V1_SUPERSEDED_UUID) {
    return {
      releaseId,
      report: {
        id: REPORT_V1_UUID,
        source: 'BOUND' as const,
        status: 'PASSED' as const,
        blockingCount: 0,
        warningCount: 1,
        findings: [
          {
            id: 'f4444444-4444-4444-8444-444444444444',
            severity: 'WARNING' as const,
            code: 'script_budget_near_limit',
            locale: 'en',
            pointer: '/assets/entry.js',
            message: 'First-load script bundle is at 66 KB (mobile 4G budget <= 70 KB).',
          },
        ],
        hasMore: false,
      },
    }
  }
  return {
    releaseId,
    report: {
      id: REPORT_V4_UUID,
      source: 'BOUND' as const,
      status: 'PASSED' as const,
      blockingCount: 0,
      warningCount: 0,
      findings: [],
      hasMore: false,
    },
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

describe('ADM-RELEASE-QA-ROLLBACK-UI · 版本质检差距检视与原生 <dialog> 安全回滚工作台', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: Locale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  async function flushAsync() {
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  it('1. 路由文件结构、requireSession + LocalDemoNotice 守卫、Tokens v2 零硬编码色值与 loading/error 边界合规', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'release-qa-rollback-model.ts',
      'release-qa-workbench.tsx',
      'release-history-selector.tsx',
      'qa-gap-inspector.tsx',
      'rollback-confirm-dialog.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(resolve(QA_DIR, file)), `缺少文件 app/site/releases/qa/${file}`).toBe(true)
    }

    const pageSrc = readFileSync(resolve(QA_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')

    const modelSrc = stripComments(readFileSync(resolve(QA_DIR, 'release-qa-rollback-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(resolve(QA_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeEntries = readdirSync(QA_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(codeEntries.length).toBeGreaterThanOrEqual(8)
    for (const entry of codeEntries) {
      const code = stripComments(readFileSync(join(QA_DIR, entry), 'utf8'))
      expect(code, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${entry} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${entry} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const loadingMod = await loadQaModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadQaModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      await mountWithIntl(locale, h(loadingMod.default))
      const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
      expect(loadingEl).not.toBeNull()
      expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

      const reset = vi.fn()
      const leakyError = Object.assign(new Error('FATAL postgres://admin:secret@db.internal/prod SELECT * FROM site_release'), {
        digest: 'REL_QA_ERR_01',
        stack: 'Error: leaked-stack-trace\n    at /srv/internal/release.ts:19:3',
      })
      await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))
      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.querySelector('main')).toBeNull()
      const errText = host.textContent ?? ''
      expect(errText).not.toContain('postgres://')
      expect(errText).not.toContain('leaked-stack-trace')
      expect(errText).not.toContain('SELECT * FROM site_release')
      if (locale === 'en') expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn).not.toBeNull()
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(reset).toHaveBeenCalledTimes(1)
      expect(host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')?.getAttribute('href')).toBe('/')
    }
  })

  it('2. 双语消息文件 messages.{zh-CN,en}.json 100% 键集对称、英文零中文残留且零内部研发代号', () => {
    const zh = flattenStrings(JSON.parse(readFileSync(resolve(QA_DIR, 'messages.zh-CN.json'), 'utf8')))
    const en = flattenStrings(JSON.parse(readFileSync(resolve(QA_DIR, 'messages.en.json'), 'utf8')))

    expect(Object.keys(zh).length).toBeGreaterThan(35)
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    for (const [key, val] of Object.entries(en)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const forbidden = /\b(?:UI-DK-09|UI-OV-12|A3-15|B2-07|C9-04|L09|L12|R3|I1)\b|不展示写死假数|本地预览模拟|就绪（模拟）|原型演示/
    for (const [key, val] of Object.entries({ ...zh, ...en })) {
      expect(val, `${key} 禁止包含内部代号或调试口吻`).not.toMatch(forbidden)
    }
  })

  it('3. 领域模型纯函数：UUID 剥离、四维质检分类映射、严重度筛选及回滚前置资格与确认输入校验', async () => {
    const model = await loadQaModule<{
      scrubUuidTokens: (input: string | null | undefined) => string
      containsRawUuid: (input: string) => boolean
      classifyFindingDimension: (f: { code: string; pointer: string | null; message: string }) => {
        dimension: 'facts' | 'seo' | 'compliance' | 'performance'
        remediationHref: string
      }
      parseReleaseQaReportPayload: (raw: unknown) => { releaseId: string; report: unknown } | null
      buildFourDimensionQaMatrix: (report: unknown) => {
        status: string
        blockingCount: number
        warningCount: number
        dimensions: Record<'facts' | 'seo' | 'compliance' | 'performance', { state: string; blockerCount: number; warningCount: number }>
        allFindings: ReadonlyArray<{ severity: string; dimension: string; scrubbedMessage: string; scrubbedPointer: string | null; remediationHref: string }>
      }
      filterEnrichedFindings: (
        findings: ReadonlyArray<{ severity: 'BLOCKER' | 'WARNING'; dimension: 'facts' | 'seo' | 'compliance' | 'performance' }>,
        severity: 'ALL' | 'BLOCKER' | 'WARNING',
        dimension: 'ALL' | 'facts' | 'seo' | 'compliance' | 'performance',
      ) => ReadonlyArray<unknown>
      evaluateRollbackPreflight: (
        snapshot: unknown,
        target: unknown,
      ) => { eligible: boolean; reason?: string; confirmToken: string | null; targetVersion: number | null; currentLiveVersion: number | null }
      validateRollbackConfirmationInput: (input: { reason: string; typedToken: string; expectedToken: string }) => {
        ok: boolean
        reasonError?: string | null
        tokenError?: string | null
      }
    }>('release-qa-rollback-model.ts')

    const scrubbed = model.scrubUuidTokens(`Fact ${EMBEDDED_FACT_UUID} blocked on release ${REL_V2_FAILED_UUID}`)
    expect(model.containsRawUuid(scrubbed)).toBe(false)
    expect(scrubbed).not.toContain(EMBEDDED_FACT_UUID)
    expect(scrubbed).not.toContain(REL_V2_FAILED_UUID)

    expect(model.classifyFindingDimension({ code: 'unconfirmed_fact', pointer: null, message: '' })).toMatchObject({
      dimension: 'facts',
      remediationHref: '/facts',
    })
    expect(model.classifyFindingDimension({ code: 'stale_translation', pointer: '/pages/home/seo', message: '' })).toMatchObject({
      dimension: 'seo',
      remediationHref: '/seo',
    })
    expect(model.classifyFindingDimension({ code: 'missing_privacy_page', pointer: '/privacy', message: '' })).toMatchObject({
      dimension: 'compliance',
      remediationHref: '/site/pages',
    })
    expect(model.classifyFindingDimension({ code: 'script_budget_exceeded', pointer: '/bundle.js', message: '' })).toMatchObject({
      dimension: 'performance',
      remediationHref: '/editor',
    })

    const parsedV2 = model.parseReleaseQaReportPayload(buildQaReportFixture(REL_V2_FAILED_UUID))
    expect(parsedV2).not.toBeNull()
    const matrix = model.buildFourDimensionQaMatrix(parsedV2?.report ?? null)
    expect(matrix.status).toBe('FAILED')
    expect(matrix.blockingCount).toBe(2)
    expect(matrix.warningCount).toBe(1)
    expect(matrix.dimensions.facts.state).toBe('BLOCKER')
    expect(matrix.dimensions.compliance.state).toBe('BLOCKER')
    expect(matrix.dimensions.seo.state).toBe('WARNING')
    expect(matrix.dimensions.performance.state).toBe('PASS')
    for (const item of matrix.allFindings) {
      expect(model.containsRawUuid(item.scrubbedMessage)).toBe(false)
      expect(model.containsRawUuid(item.scrubbedPointer ?? '')).toBe(false)
    }

    expect(model.filterEnrichedFindings(matrix.allFindings as never, 'BLOCKER', 'ALL')).toHaveLength(2)
    expect(model.filterEnrichedFindings(matrix.allFindings as never, 'WARNING', 'ALL')).toHaveLength(1)
    expect(model.filterEnrichedFindings(matrix.allFindings as never, 'ALL', 'compliance')).toHaveLength(1)

    const snap = buildReleasesFixture()
    expect(model.evaluateRollbackPreflight(snap, snap.releases[0])).toMatchObject({ eligible: false, reason: 'already_live' })
    expect(model.evaluateRollbackPreflight(snap, snap.releases[1])).toMatchObject({ eligible: false, reason: 'not_previously_published' })
    expect(model.evaluateRollbackPreflight(snap, snap.releases[2])).toMatchObject({
      eligible: true,
      confirmToken: 'v1',
      targetVersion: 1,
      currentLiveVersion: 3,
    })

    expect(model.validateRollbackConfirmationInput({ reason: '  ', typedToken: '', expectedToken: 'v1' })).toMatchObject({
      ok: false,
      reasonError: 'required',
      tokenError: 'required',
    })
    expect(model.validateRollbackConfirmationInput({ reason: 'bad', typedToken: 'v2', expectedToken: 'v1' })).toMatchObject({
      ok: false,
      reasonError: 'too_short',
      tokenError: 'mismatch',
    })
    expect(model.validateRollbackConfirmationInput({ reason: 'Restore verified holiday catalog specs', typedToken: 'v1', expectedToken: 'v1' })).toMatchObject({
      ok: true,
    })
  })

  it.each(['zh-CN', 'en'] as const)(
    '4. (%s) GET /api/releases 与 GET /api/releases/[releaseId]/qa-report 真实接线、版本切换、全控件 min-h-11 且 DOM 零原始 UUID 泄漏',
    async (locale) => {
      const calls: Array<{ url: string; init?: RequestInit }> = []
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        calls.push({ url, init })
        if (url === '/api/releases') {
          return jsonResponse(buildReleasesFixture())
        }
        const match = url.match(/^\/api\/releases\/([^/]+)\/qa-report$/)
        if (match?.[1]) {
          return jsonResponse(buildQaReportFixture(decodeURIComponent(match[1])))
        }
        return jsonResponse({ error: 'not_found' }, 404)
      })
      vi.stubGlobal('fetch', fetchMock)

      const { ReleaseQaWorkbench } = await loadQaModule<{ ReleaseQaWorkbench: ComponentType<WorkbenchProps> }>('release-qa-workbench.tsx')
      await mountWithIntl(locale, h(ReleaseQaWorkbench, { locale }))
      await flushAsync()

      expect(calls[0]?.url).toBe('/api/releases')
      expect(calls[0]?.init?.cache).toBe('no-store')
      expect(calls.some((c) => c.url === `/api/releases/${REL_V3_LIVE_UUID}/qa-report` && c.init?.cache === 'no-store')).toBe(true)

      const v3Btn = host.querySelector<HTMLButtonElement>('button[data-release-version="3"]')
      const v2Btn = host.querySelector<HTMLButtonElement>('button[data-release-version="2"]')
      const v1Btn = host.querySelector<HTMLButtonElement>('button[data-release-version="1"]')
      expect(v3Btn).not.toBeNull()
      expect(v2Btn).not.toBeNull()
      expect(v1Btn).not.toBeNull()
      expect(v3Btn?.getAttribute('aria-pressed')).toBe('true')
      expect(host.querySelector('[data-live-badge="true"]')).not.toBeNull()

      // 切换选择 v2（含内嵌 UUID 的阻断报告）
      await act(async () => v2Btn?.click())
      await flushAsync()

      expect(calls.some((c) => c.url === `/api/releases/${REL_V2_FAILED_UUID}/qa-report`)).toBe(true)
      expect(v2Btn?.getAttribute('aria-pressed')).toBe('true')

      // 验证 textContent 与 innerHTML 均零原始 36 位 UUID 泄漏
      expect(host.textContent ?? '').not.toMatch(UUID_RE)
      expect(host.innerHTML).not.toMatch(UUID_RE)

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 所有交互控件均满足 >=44px 触控目标（min-h-11 或 size-11）
      const controls = host.querySelectorAll<HTMLElement>('button, input, textarea, select, a[data-finding-remediation]')
      expect(controls.length).toBeGreaterThan(6)
      for (const ctrl of controls) {
        expect(ctrl.className, `控件 ${ctrl.tagName} 缺少 min-h-11/size-11`).toMatch(/\b(?:min-h-11|size-11)\b/)
      }
    },
  )

  it('5. 四维质检差距检视器（UI-DK-09）：四维度状态卡、按严重度与维度筛选、修复跳转链接及 503/403 报告错误恢复', async () => {
    let failV1Once = true
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/releases') return jsonResponse(buildReleasesFixture())
      if (url === `/api/releases/${REL_V1_SUPERSEDED_UUID}/qa-report` && failV1Once) {
        failV1Once = false
        return jsonResponse({ error: 'external_unavailable' }, 503)
      }
      const match = url.match(/^\/api\/releases\/([^/]+)\/qa-report$/)
      if (match?.[1]) return jsonResponse(buildQaReportFixture(decodeURIComponent(match[1])))
      return jsonResponse({ error: 'not_found' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { ReleaseQaWorkbench } = await loadQaModule<{ ReleaseQaWorkbench: ComponentType<WorkbenchProps> }>('release-qa-workbench.tsx')
    await mountWithIntl('en', h(ReleaseQaWorkbench, { locale: 'en' }))
    await flushAsync()

    // 选择 v2 检视四维差距报告
    const v2Btn = host.querySelector<HTMLButtonElement>('button[data-release-version="2"]')
    await act(async () => v2Btn?.click())
    await flushAsync()

    expect(host.querySelector('[data-qa-status="FAILED"]')).not.toBeNull()
    expect(host.querySelector('[data-qa-dimension="facts"]')?.getAttribute('data-dimension-state')).toBe('BLOCKER')
    expect(host.querySelector('[data-qa-dimension="compliance"]')?.getAttribute('data-dimension-state')).toBe('BLOCKER')
    expect(host.querySelector('[data-qa-dimension="seo"]')?.getAttribute('data-dimension-state')).toBe('WARNING')
    expect(host.querySelector('[data-qa-dimension="performance"]')?.getAttribute('data-dimension-state')).toBe('PASS')

    expect(host.querySelectorAll('li[data-qa-finding]')).toHaveLength(3)
    expect(host.querySelector('a[data-finding-remediation][href="/facts"]')).not.toBeNull()
    expect(host.querySelector('a[data-finding-remediation][href="/site/pages"]')).not.toBeNull()
    expect(host.querySelector('a[data-finding-remediation][href="/seo"]')).not.toBeNull()

    // 按严重级别筛选：仅 BLOCKER -> 2 条；仅 WARNING -> 1 条；恢复 ALL -> 3 条
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-severity="BLOCKER"]')?.click())
    expect(host.querySelectorAll('li[data-qa-finding]')).toHaveLength(2)

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-severity="WARNING"]')?.click())
    expect(host.querySelectorAll('li[data-qa-finding]')).toHaveLength(1)

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-severity="ALL"]')?.click())
    expect(host.querySelectorAll('li[data-qa-finding]')).toHaveLength(3)

    // 按维度筛选：compliance -> 1 条
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-filter-dimension="compliance"]')?.click())
    expect(host.querySelectorAll('li[data-qa-finding]')).toHaveLength(1)

    // 切换到 v1 触发 503 错误 -> 展示 role="alert" 与重试按钮，点击重试后恢复加载 v1 报告
    const v1Btn = host.querySelector<HTMLButtonElement>('button[data-release-version="1"]')
    await act(async () => v1Btn?.click())
    await flushAsync()

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-qa-report"]')
    expect(retryBtn).not.toBeNull()
    expect(host.querySelector('[data-section="qa-gap-inspector"] [role="alert"]')).not.toBeNull()

    await act(async () => retryBtn?.click())
    await flushAsync()

    expect(host.querySelector('[data-qa-status="PASSED"]')).not.toBeNull()
    expect(host.querySelector('[data-qa-dimension="performance"]')?.getAttribute('data-dimension-state')).toBe('WARNING')
  })

  it('6. 安全回滚预检与原生 <dialog> 确认模态框（UI-OV-12）：LIVE/FAILED 禁回滚、showModal 语义、零提前 POST、取消归焦及必填校验', async () => {
    const postCalls: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (init?.method === 'POST') postCalls.push(url)
      if (url === '/api/releases') return jsonResponse(buildReleasesFixture())
      const match = url.match(/^\/api\/releases\/([^/]+)\/qa-report$/)
      if (match?.[1]) return jsonResponse(buildQaReportFixture(decodeURIComponent(match[1])))
      return jsonResponse({ error: 'not_found' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { ReleaseQaWorkbench } = await loadQaModule<{ ReleaseQaWorkbench: ComponentType<WorkbenchProps> }>('release-qa-workbench.tsx')
    await mountWithIntl('zh-CN', h(ReleaseQaWorkbench, { locale: 'zh-CN' }))
    await flushAsync()

    // 当前 LIVE 版本（v3）不可回滚
    const openBtnLive = host.querySelector<HTMLButtonElement>('button[data-action="open-rollback-dialog"]')
    expect(openBtnLive).not.toBeNull()
    expect(openBtnLive?.disabled).toBe(true)

    // 未曾上线的 FAILED 版本（v2）不可回滚
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-release-version="2"]')?.click())
    await flushAsync()
    expect(host.querySelector<HTMLButtonElement>('button[data-action="open-rollback-dialog"]')?.disabled).toBe(true)

    // 选择历史曾上线版本（v1 SUPERSEDED）-> 可打开原生 <dialog>
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-release-version="1"]')?.click())
    await flushAsync()

    const trigger = host.querySelector<HTMLButtonElement>('button[data-action="open-rollback-dialog"]')
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-rollback-dialog]')
    expect(trigger?.disabled).toBe(false)
    expect(dialog).not.toBeNull()
    if (!trigger || !dialog) return

    // 原生 <dialog> 禁止冗余 role="dialog" 或 aria-modal
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy()

    const showModalSpy = vi.spyOn(dialog, 'showModal')
    trigger.focus()
    await act(async () => trigger.click())

    expect(showModalSpy).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)
    expect(postCalls).toHaveLength(0)
    expect(dialog.querySelector('[data-rollback-summary]')?.textContent).toContain('v1')
    expect(dialog.querySelector('[data-rollback-impact]')).not.toBeNull()

    // 点击取消关闭 <dialog>，零 POST 且焦点归还触发按钮
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="cancel-rollback"]')
    await act(async () => cancelBtn?.click())
    expect(dialog.open).toBe(false)
    expect(postCalls).toHaveLength(0)
    expect(document.activeElement).toBe(trigger)

    // 重新打开并空提交 -> 零 POST、aria-invalid="true"、role="alert" 且聚焦首错字段
    await act(async () => trigger.click())
    expect(dialog.open).toBe(true)

    const reasonField = dialog.querySelector<HTMLTextAreaElement>('textarea[data-field="rollback-reason"]')
    const tokenField = dialog.querySelector<HTMLInputElement>('input[data-field="rollback-confirm-token"]')
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="confirm-rollback"]')
    expect(reasonField).not.toBeNull()
    expect(tokenField).not.toBeNull()
    expect(confirmBtn).not.toBeNull()
    if (!reasonField || !tokenField || !confirmBtn) return

    await act(async () => confirmBtn.click())
    expect(postCalls).toHaveLength(0)
    expect(reasonField.getAttribute('aria-invalid')).toBe('true')
    expect(tokenField.getAttribute('aria-invalid')).toBe('true')
    expect(dialog.querySelector('[role="alert"]')).not.toBeNull()
    expect(document.activeElement).toBe(reasonField)

    // 填写合法原因但错误版本号 -> 聚焦到确认词输入框，仍零 POST
    await act(async () => setFormValue(reasonField, '紧急退回节前已核验商品目录快照'))
    await act(async () => setFormValue(tokenField, 'v3'))
    await act(async () => confirmBtn.click())
    expect(postCalls).toHaveLength(0)
    expect(reasonField.getAttribute('aria-invalid')).toBe('false')
    expect(tokenField.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(tokenField)
  })

  it('7. 回滚请求异常与门禁冲突处理：准确识别 409 / 403 / 503 与 422 数据库质检阻断且零 UUID 泄漏', async () => {
    const rollbackQueue: Response[] = [
      jsonResponse({ code: 'conflict', error: 'conflict' }, 409),
      jsonResponse({ code: 'forbidden', error: 'forbidden' }, 403),
      jsonResponse({ code: 'external_unavailable', error: 'external_unavailable' }, 503),
      jsonResponse(
        {
          ok: false,
          code: 'validation_failed',
          releaseId: REL_V4_ROLLED_UUID,
          qaReportId: REPORT_V4_UUID,
          findings: [
            {
              id: 'f9999999-9999-4999-8999-999999999999',
              severity: 'BLOCKER',
              code: 'unconfirmed_fact',
              message: `Expired ISO certificate fact ${EMBEDDED_FACT_UUID} blocked rollback promotion`,
              fixUrl: '/facts',
            },
          ],
        },
        422,
      ),
    ]

    const rollbackBodies: Array<{ headers: HeadersInit | undefined; body: unknown }> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/releases/${REL_V1_SUPERSEDED_UUID}/rollback` && init?.method === 'POST') {
        rollbackBodies.push({ headers: init.headers, body: init.body ? JSON.parse(String(init.body)) : null })
        return rollbackQueue.shift() ?? jsonResponse({ error: 'external_unavailable' }, 503)
      }
      if (url === '/api/releases') return jsonResponse(buildReleasesFixture())
      const match = url.match(/^\/api\/releases\/([^/]+)\/qa-report$/)
      if (match?.[1]) return jsonResponse(buildQaReportFixture(decodeURIComponent(match[1])))
      return jsonResponse({ error: 'not_found' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { ReleaseQaWorkbench } = await loadQaModule<{ ReleaseQaWorkbench: ComponentType<WorkbenchProps> }>('release-qa-workbench.tsx')
    await mountWithIntl('en', h(ReleaseQaWorkbench, { locale: 'en' }))
    await flushAsync()

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-release-version="1"]')?.click())
    await flushAsync()

    const trigger = host.querySelector<HTMLButtonElement>('button[data-action="open-rollback-dialog"]')
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-rollback-dialog]')
    await act(async () => trigger?.click())
    if (!dialog) return

    const reasonField = dialog.querySelector<HTMLTextAreaElement>('textarea[data-field="rollback-reason"]')
    const tokenField = dialog.querySelector<HTMLInputElement>('input[data-field="rollback-confirm-token"]')
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="confirm-rollback"]')
    if (!reasonField || !tokenField || !confirmBtn) return

    await act(async () => setFormValue(reasonField, 'Revert broken pricing banner to verified v1 snapshot'))
    await act(async () => setFormValue(tokenField, 'v1'))

    // 1) 409 Conflict
    await act(async () => confirmBtn.click())
    await flushAsync()
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('[role="alert"][data-rollback-error="409"]')).not.toBeNull()
    expect(dialog.querySelector('button[data-action="refresh-after-conflict"]')).not.toBeNull()
    expect(rollbackBodies[0]?.body).toEqual({ reason: 'Revert broken pricing banner to verified v1 snapshot' })

    // 2) 403 Forbidden
    await act(async () => confirmBtn.click())
    await flushAsync()
    expect(dialog.querySelector('[role="alert"][data-rollback-error="403"]')).not.toBeNull()

    // 3) 503 Service Unavailable
    await act(async () => confirmBtn.click())
    await flushAsync()
    expect(dialog.querySelector('[role="alert"][data-rollback-error="503"]')).not.toBeNull()

    // 4) 422 QA Gate Blocked
    await act(async () => confirmBtn.click())
    await flushAsync()
    const blockedAlert = dialog.querySelector('[role="alert"][data-rollback-error="422"]')
    expect(blockedAlert).not.toBeNull()
    expect(dialog.querySelector('a[href="/facts"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('8. 回滚成功闭环：POST /api/releases/[releaseId]/rollback 200 OK 关闭弹窗、展示上线回执并回读最新快照', async () => {
    let rolledBack = false
    const rolledRelease = {
      id: REL_V4_ROLLED_UUID,
      version: 4,
      status: 'LIVE',
      qaStatus: 'PASSED',
      blockingCount: 0,
      warningCount: 0,
      rollbackOfId: REL_V1_SUPERSEDED_UUID,
      rollbackOfVersion: 1,
      publishedAt: '2026-12-15T15:50:00.000Z',
      createdAt: '2026-12-15T15:50:00.000Z',
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === `/api/releases/${REL_V1_SUPERSEDED_UUID}/rollback` && init?.method === 'POST') {
        rolledBack = true
        return jsonResponse({ ok: true, release: rolledRelease }, 200)
      }
      if (url === '/api/releases') {
        const base = buildReleasesFixture()
        if (!rolledBack) return jsonResponse(base)
        return jsonResponse({
          site: { ...base.site, currentReleaseId: REL_V4_ROLLED_UUID },
          releases: [rolledRelease, { ...base.releases[0], status: 'SUPERSEDED' }, base.releases[1], base.releases[2]],
        })
      }
      const match = url.match(/^\/api\/releases\/([^/]+)\/qa-report$/)
      if (match?.[1]) return jsonResponse(buildQaReportFixture(decodeURIComponent(match[1])))
      return jsonResponse({ error: 'not_found' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { ReleaseQaWorkbench } = await loadQaModule<{ ReleaseQaWorkbench: ComponentType<WorkbenchProps> }>('release-qa-workbench.tsx')
    await mountWithIntl('zh-CN', h(ReleaseQaWorkbench, { locale: 'zh-CN' }))
    await flushAsync()

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-release-version="1"]')?.click())
    await flushAsync()

    const trigger = host.querySelector<HTMLButtonElement>('button[data-action="open-rollback-dialog"]')
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-rollback-dialog]')
    await act(async () => trigger?.click())
    if (!dialog) return

    const reasonField = dialog.querySelector<HTMLTextAreaElement>('textarea[data-field="rollback-reason"]')
    const tokenField = dialog.querySelector<HTMLInputElement>('input[data-field="rollback-confirm-token"]')
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="confirm-rollback"]')
    if (!reasonField || !tokenField || !confirmBtn) return

    await act(async () => setFormValue(reasonField, '恢复已确认的 v1 工业照明目录快照'))
    await act(async () => setFormValue(tokenField, 'v1'))
    await act(async () => confirmBtn.click())
    await flushAsync()

    expect(dialog.open).toBe(false)
    const receipt = host.querySelector<HTMLElement>('[role="status"][data-rollback-receipt]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent).toContain('v1')
    expect(receipt?.textContent).toContain('v4')

    const v4Btn = host.querySelector<HTMLButtonElement>('button[data-release-version="4"]')
    expect(v4Btn).not.toBeNull()
    expect(v4Btn?.getAttribute('aria-pressed')).toBe('true')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })
})
