// @vitest-environment happy-dom
// ADM-GLOSSARY-PARSEJOBS-UI (UI-DX-11 / UI-DK-12, P1) 独立验收测试（J2-03 先红后锁再绿）：
// 覆盖：
//   1. 纯领域模型 glossary-parsejobs-model.ts 严守 RSC 边界（无 'use client'、零硬编码色值），
//      覆盖禁译词规范化、精确与大小写/空白归一化去重、4096 UTF-8 字节上限、严格 4 键加锁载荷与保留原词拼写的 5 键解锁载荷、
//      品牌/型号 SKU/行业认证分类推断，以及解析任务重试资格状态机（20 次上限、安全扫描拦截、速率限制与零请求体路径生成）
//   2. 路由级 page.tsx（requireSession 未登录拦截 + LocalDemoNotice 守卫）、loading.tsx（aria-busy + motion-reduce）与 error.tsx（'use client' + 零堆栈凭据泄漏）
//   3. 禁译词表管理工作台直连真实 GET/POST /api/glossary/do-not-translate：默认语言对首屏加载、语言对切换/互换与同语种拦截、
//      50+1 ?after= 游标续查、<bdi> 原文无富文本注入展示、新增禁译词（重复词前端拦截零 POST）、解除禁译指定替换译文及 401/403/503 恢复
//   4. 文档解析任务与重试面板（UI-DX-11 / UI-DK-12）：queued/processing/failed/completed 四态与失败诊断归类展示、
//      直连零字节 POST /api/parse-jobs/[jobId]/retry（严禁携带 body 或 query）、200 状态跃迁、20 次重试上限拦截、429 限流冷却、409 冲突与 503 保态重试、
//      以及外部 OCR/LLM 解析器未配置时的诚实降级说明（零虚构任务与零假数）
//   5. 中英双语（zh-CN / en）100% 键集对齐、英文零中文残留、Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）与 DOM innerHTML 零原始 UUID 泄漏

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, isDemoSessionMock, getDbMock, localeRef } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(async () => ({
    tenantId: '00000000-0000-4000-8000-00000000a801',
    userId: '00000000-0000-4000-8000-00000000b802',
  })),
  isDemoSessionMock: vi.fn(async () => false),
  getDbMock: vi.fn(),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('@/server/session', () => ({ requireSession: requireSessionMock }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: isDemoSessionMock }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => key,
}))

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ current, title, children }: { current: string; title: string; children?: ReactNode }) =>
    h('div', { 'data-mock-shell': current, 'data-shell-title': title }, h('main', { id: 'main' }, children)),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const GLOSSARY_DIR = resolve(HERE, '../src/app/content/glossary')

const TERM_UUID = (n: number) => `b7000001-0000-4000-8000-${String(n).padStart(12, '0')}`
const JOB_UUID = (n: number) => `b1000004-0000-4000-8000-${String(n).padStart(12, '0')}`

type ParseJobBackendStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED'
type ParseFileScanStatus = 'CLEAN' | 'PENDING' | 'REJECTED'

interface GlossaryTermItem {
  readonly id: string
  readonly sourceTerm: string
}

interface ParseJobRecord {
  readonly jobId: string
  readonly fileName: string
  readonly mimeType?: string
  readonly status: ParseJobBackendStatus
  readonly attempt: number
  readonly pagesTotal: number | null
  readonly pagesDone: number
  readonly factsProposed: number
  readonly scanStatus: ParseFileScanStatus
  readonly errorCode: string | null
  readonly updatedAt?: string | null
}

interface GlossaryModelModule {
  readonly GLOSSARY_MAX_PAYLOAD_BYTES: number
  readonly GLOSSARY_PAGE_SIZE: number
  readonly MAX_PARSE_JOB_ATTEMPTS: number
  normalizeGlossaryTermInput(raw: string): string
  toGlossaryDedupKey(term: string): string
  findDuplicateGlossaryTerm(
    candidateRaw: string,
    existingItems: readonly GlossaryTermItem[],
  ): { readonly kind: 'exact' | 'normalized'; readonly matchedTerm: string } | null
  inferGlossaryTermCategory(term: string): 'brand' | 'sku' | 'certification'
  validateAndBuildGlossaryLockPayload(input: { sourceLocale: string; targetLocale: string; rawSourceTerm: string; existingItems: readonly GlossaryTermItem[] }):
    | {
        readonly ok: true
        readonly payload: {
          readonly sourceLocale: string
          readonly targetLocale: string
          readonly sourceTerm: string
          readonly locked: true
        }
      }
    | { readonly ok: false; readonly errorCode: string; readonly matchedTerm?: string }
  validateAndBuildGlossaryUnlockPayload(input: { sourceLocale: string; targetLocale: string; exactStoredSourceTerm: string; rawReplacementTarget: string }):
    | {
        readonly ok: true
        readonly payload: {
          readonly sourceLocale: string
          readonly targetLocale: string
          readonly sourceTerm: string
          readonly locked: false
          readonly target: string
        }
      }
    | { readonly ok: false; readonly errorCode: string }
  parseGlossaryBatchResponse(
    raw: unknown,
    afterCursor: string | null,
  ): { readonly items: readonly GlossaryTermItem[]; readonly nextCursor: string | null } | null
  mapParseJobDisplayStatus(status: ParseJobBackendStatus): 'queued' | 'processing' | 'completed' | 'failed'
  classifyParseDiagnosticCode(errorCode: string | null | undefined, scanStatus: ParseFileScanStatus): string
  evaluateParseJobRetryEligibility(
    job: Pick<ParseJobRecord, 'status' | 'attempt' | 'scanStatus'>,
    isInFlight: boolean,
    isRateLimited: boolean,
  ): {
    readonly canRetry: boolean
    readonly blockReason: 'none' | 'in_flight' | 'rate_limited' | 'status_not_failed' | 'attempt_cap_reached' | 'scan_not_clean'
  }
  buildParseJobRetryEndpoint(jobId: string): string | null
  applyParseJobRetrySuccess(
    jobs: readonly ParseJobRecord[],
    targetJobId: string,
    nextJob: { readonly id: string; readonly attempt: number; readonly status: ParseJobBackendStatus },
  ): readonly ParseJobRecord[]
  parseRetryAfterSeconds(headerValue: string | null): number | null
}

interface WorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  readonly initialParseJobs?: readonly ParseJobRecord[]
  readonly parserConfigured?: boolean
  readonly defaultSourceLocale?: string
  readonly defaultTargetLocale?: string
}

async function loadGlossaryModule<T>(relFile: string): Promise<T> {
  const abs = resolve(GLOSSARY_DIR, relFile)
  if (!existsSync(abs)) {
    throw new Error(`Missing required module: apps/admin/src/app/content/glossary/${relFile}`)
  }
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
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

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...extraHeaders },
  })
}

const SAMPLE_JOBS: readonly ParseJobRecord[] = [
  {
    jobId: JOB_UUID(1),
    fileName: 'lumina-industrial-catalog-2026.pdf',
    mimeType: 'application/pdf',
    status: 'FAILED',
    attempt: 2,
    pagesTotal: 12,
    pagesDone: 5,
    factsProposed: 8,
    scanStatus: 'CLEAN',
    errorCode: 'OCR_TIMEOUT',
  },
  {
    jobId: JOB_UUID(2),
    fileName: 'ul1598-test-report.pdf',
    mimeType: 'application/pdf',
    status: 'PARTIAL',
    attempt: 20,
    pagesTotal: 6,
    pagesDone: 4,
    factsProposed: 3,
    scanStatus: 'CLEAN',
    errorCode: 'ROTATED_TABLE',
  },
  {
    jobId: JOB_UUID(3),
    fileName: 'quarantined-attachment.zip',
    mimeType: 'application/zip',
    status: 'FAILED',
    attempt: 1,
    pagesTotal: null,
    pagesDone: 0,
    factsProposed: 0,
    scanStatus: 'REJECTED',
    errorCode: 'SCAN_REJECTED',
  },
  {
    jobId: JOB_UUID(4),
    fileName: 'factory-iso9001-cert.pdf',
    mimeType: 'application/pdf',
    status: 'PROCESSING',
    attempt: 1,
    pagesTotal: 4,
    pagesDone: 2,
    factsProposed: 1,
    scanStatus: 'CLEAN',
    errorCode: null,
  },
  {
    jobId: JOB_UUID(5),
    fileName: 'spec-sheet-ax72.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    status: 'DONE',
    attempt: 1,
    pagesTotal: 3,
    pagesDone: 3,
    factsProposed: 14,
    scanStatus: 'CLEAN',
    errorCode: null,
  },
  {
    jobId: JOB_UUID(6),
    fileName: 'queued-brochure.pdf',
    mimeType: 'application/pdf',
    status: 'PENDING',
    attempt: 1,
    pagesTotal: null,
    pagesDone: 0,
    factsProposed: 0,
    scanStatus: 'CLEAN',
    errorCode: null,
  },
]

describe('ADM-GLOSSARY-PARSEJOBS-UI · 禁译词表管理与文档解析任务重试工作台', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    localeRef.value = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '00000000-0000-4000-8000-00000000a801',
      userId: '00000000-0000-4000-8000-00000000b802',
    })
    isDemoSessionMock.mockReset().mockResolvedValue(false)
    getDbMock.mockReset()
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch call'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('1. 源码卫生、Tokens v2 与双语键集对称：模型无 use client、全目录零硬编码色值、双语 100% 键对齐且英文零中文残留', async () => {
    const files = collectFiles(GLOSSARY_DIR)
    expect(files.length).toBeGreaterThanOrEqual(7)

    const modelPath = resolve(GLOSSARY_DIR, 'glossary-parsejobs-model.ts')
    expect(existsSync(modelPath)).toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc.trimStart()).not.toMatch(/^['"]use client['"]/)

    for (const file of files) {
      if (!/\.(ts|tsx|css)$/.test(file)) continue
      const code = stripComments(readFileSync(file, 'utf8'))
      const rel = file.slice(GLOSSARY_DIR.length + 1)
      expect(code, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${rel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }

    const zhPath = resolve(GLOSSARY_DIR, 'messages.zh-CN.json')
    const enPath = resolve(GLOSSARY_DIR, 'messages.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(35)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `文案禁止内部编号或自证调试口吻: ${key}`).not.toMatch(
        /\b(?:UI-DX-11|UI-DK-12|B7-02|B1-12|A3-15|R3)\b|不展示写死假数|本地预览模拟|就绪（模拟）/,
      )
    }
  })

  it('2. 纯领域模型：术语规范化与去重、4096 字节严格载荷、原词精确解锁及解析重试资格状态机', async () => {
    const model = await loadGlossaryModule<GlossaryModelModule>('glossary-parsejobs-model.ts')
    expect(model.GLOSSARY_MAX_PAYLOAD_BYTES).toBe(4096)
    expect(model.GLOSSARY_PAGE_SIZE).toBe(50)
    expect(model.MAX_PARSE_JOB_ATTEMPTS).toBe(20)

    expect(model.normalizeGlossaryTermInput('  Obsidian   AX-72  ')).toBe('Obsidian   AX-72')
    expect(model.toGlossaryDedupKey('  Obsidian   AX-72  ')).toBe('obsidian ax-72')

    expect(model.inferGlossaryTermCategory('CE EN 60598-1')).toBe('certification')
    expect(model.inferGlossaryTermCategory('AX-7200Pro')).toBe('sku')
    expect(model.inferGlossaryTermCategory('LuminaCraft')).toBe('brand')

    const existing: readonly GlossaryTermItem[] = [
      { id: TERM_UUID(1), sourceTerm: 'Obsidian AX-72' },
      { id: TERM_UUID(2), sourceTerm: '  Legacy  Padded  ' },
    ]

    expect(model.findDuplicateGlossaryTerm('Obsidian AX-72', existing)).toEqual({
      kind: 'exact',
      matchedTerm: 'Obsidian AX-72',
    })
    expect(model.findDuplicateGlossaryTerm('  obsidian   ax-72 ', existing)).toEqual({
      kind: 'normalized',
      matchedTerm: 'Obsidian AX-72',
    })
    expect(model.findDuplicateGlossaryTerm('UL 1598', existing)).toBeNull()

    // 严格 4 键锁定载荷（不含多余字段，匹配后端 z.strictObject）
    const validLock = model.validateAndBuildGlossaryLockPayload({
      sourceLocale: 'zh-CN',
      targetLocale: 'en',
      rawSourceTerm: '  UL 1598  ',
      existingItems: existing,
    })
    expect(validLock).toEqual({
      ok: true,
      payload: { sourceLocale: 'zh-CN', targetLocale: 'en', sourceTerm: 'UL 1598', locked: true },
    })
    if (validLock.ok) {
      expect(Object.keys(validLock.payload).sort()).toEqual(['locked', 'sourceLocale', 'sourceTerm', 'targetLocale'])
    }

    // 拦截同语种、空词、非法字符、重复词与超过 4096 UTF-8 字节载荷
    expect(
      model.validateAndBuildGlossaryLockPayload({
        sourceLocale: 'en',
        targetLocale: 'en',
        rawSourceTerm: 'UL 1598',
        existingItems: [],
      }),
    ).toEqual({ ok: false, errorCode: 'same_locale_pair' })

    expect(
      model.validateAndBuildGlossaryLockPayload({
        sourceLocale: 'zh-CN',
        targetLocale: 'en',
        rawSourceTerm: '   ',
        existingItems: [],
      }),
    ).toEqual({ ok: false, errorCode: 'empty_source_term' })

    expect(
      model.validateAndBuildGlossaryLockPayload({
        sourceLocale: 'zh-CN',
        targetLocale: 'en',
        rawSourceTerm: 'Bad\0Term',
        existingItems: [],
      }),
    ).toEqual({ ok: false, errorCode: 'invalid_characters' })

    expect(
      model.validateAndBuildGlossaryLockPayload({
        sourceLocale: 'zh-CN',
        targetLocale: 'en',
        rawSourceTerm: 'obsidian   ax-72',
        existingItems: existing,
      }),
    ).toEqual({ ok: false, errorCode: 'duplicate_normalized', matchedTerm: 'Obsidian AX-72' })

    expect(
      model.validateAndBuildGlossaryLockPayload({
        sourceLocale: 'zh-CN',
        targetLocale: 'en',
        rawSourceTerm: 'X'.repeat(4100),
        existingItems: [],
      }),
    ).toEqual({ ok: false, errorCode: 'payload_too_large' })

    // 严格 5 键解锁载荷：保留库内原词精确拼写（含历史首尾空白），并对替换译文做校验
    const validUnlock = model.validateAndBuildGlossaryUnlockPayload({
      sourceLocale: 'zh-CN',
      targetLocale: 'en',
      exactStoredSourceTerm: '  Legacy  Padded  ',
      rawReplacementTarget: '  Legacy Padded Translated  ',
    })
    expect(validUnlock).toEqual({
      ok: true,
      payload: {
        sourceLocale: 'zh-CN',
        targetLocale: 'en',
        sourceTerm: '  Legacy  Padded  ',
        locked: false,
        target: 'Legacy Padded Translated',
      },
    })
    expect(
      model.validateAndBuildGlossaryUnlockPayload({
        sourceLocale: 'zh-CN',
        targetLocale: 'en',
        exactStoredSourceTerm: 'Obsidian AX-72',
        rawReplacementTarget: '   ',
      }),
    ).toEqual({ ok: false, errorCode: 'empty_replacement_target' })

    // 游标批次校验：不足 50 条却带非空游标或乱序 UUID 一律拒绝
    expect(model.parseGlossaryBatchResponse({ items: [{ id: TERM_UUID(1), sourceTerm: 'AX-72' }], nextCursor: TERM_UUID(1) }, null)).toBeNull()

    // 解析任务重试状态机与路径校验
    expect(model.mapParseJobDisplayStatus('PENDING')).toBe('queued')
    expect(model.mapParseJobDisplayStatus('PROCESSING')).toBe('processing')
    expect(model.mapParseJobDisplayStatus('DONE')).toBe('completed')
    expect(model.mapParseJobDisplayStatus('PARTIAL')).toBe('failed')
    expect(model.mapParseJobDisplayStatus('FAILED')).toBe('failed')

    expect(model.evaluateParseJobRetryEligibility({ status: 'FAILED', attempt: 2, scanStatus: 'CLEAN' }, false, false)).toEqual({
      canRetry: true,
      blockReason: 'none',
    })
    expect(model.evaluateParseJobRetryEligibility({ status: 'PARTIAL', attempt: 20, scanStatus: 'CLEAN' }, false, false)).toEqual({
      canRetry: false,
      blockReason: 'attempt_cap_reached',
    })
    expect(model.evaluateParseJobRetryEligibility({ status: 'FAILED', attempt: 1, scanStatus: 'REJECTED' }, false, false)).toEqual({
      canRetry: false,
      blockReason: 'scan_not_clean',
    })
    expect(model.evaluateParseJobRetryEligibility({ status: 'DONE', attempt: 1, scanStatus: 'CLEAN' }, false, false)).toEqual({
      canRetry: false,
      blockReason: 'status_not_failed',
    })
    expect(model.evaluateParseJobRetryEligibility({ status: 'FAILED', attempt: 1, scanStatus: 'CLEAN' }, false, true)).toEqual({
      canRetry: false,
      blockReason: 'rate_limited',
    })

    expect(model.buildParseJobRetryEndpoint(JOB_UUID(1))).toBe(`/api/parse-jobs/${JOB_UUID(1)}/retry`)
    expect(model.buildParseJobRetryEndpoint('not-a-uuid')).toBeNull()
    expect(model.parseRetryAfterSeconds('45')).toBe(45)

    const updated = model.applyParseJobRetrySuccess(SAMPLE_JOBS, JOB_UUID(1), {
      id: JOB_UUID(99),
      attempt: 3,
      status: 'PENDING',
    })
    expect(updated[0]).toMatchObject({
      jobId: JOB_UUID(99),
      attempt: 3,
      status: 'PENDING',
      pagesDone: 0,
      pagesTotal: null,
      errorCode: null,
    })
  })

  it('3. 路由级边界：page.tsx 未登录守卫与 LocalDemoNotice、loading.tsx 骨架屏与 error.tsx 安全错误恢复', async () => {
    const pageMod = await loadGlossaryModule<{
      default: () => Promise<ReactElement>
      generateMetadata: () => Promise<{ title?: string }>
    }>('page.tsx')
    const loadingMod = await loadGlossaryModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadGlossaryModule<{
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }>('error.tsx')

    // 未登录重定向在任何查询前抛出
    const redirectErr = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' })
    requireSessionMock.mockRejectedValueOnce(redirectErr)
    await expect(pageMod.default()).rejects.toThrow('NEXT_REDIRECT')
    expect(fetchSpy).not.toHaveBeenCalled()

    // 本地未开通演示租户渲染 LocalDemoNotice，零报错红框
    isDemoSessionMock.mockResolvedValueOnce(true)
    localeRef.value = 'en'
    const meta = await pageMod.generateMetadata()
    expect(meta.title).toBeTruthy()
    expect(meta.title).not.toMatch(/[\u4e00-\u9fff]/)

    const demoTree = await pageMod.default()
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, demoTree))
    })
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()

    // loading.tsx 渲染无障碍骨架屏且不重复嵌套 <main>
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC' }, h(loadingMod.default)))
    })
    const skeleton = host.querySelector('[data-route-state="loading"]')
    expect(skeleton?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx 绝不泄漏数据库串与堆栈，重试按钮具备 min-h-11 且触发 reset()
    const errorSrc = readFileSync(resolve(GLOSSARY_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)
    const resetSpy = vi.fn()
    const leakyError = Object.assign(new Error('FATAL postgres://admin:secret@10.0.0.8/prod SELECT * FROM glossary_term'), {
      digest: 'SAFE_REF_808',
      stack: 'Error: secret\n  at /srv/internal/glossary.ts:19:4',
    })
    await act(async () => {
      root.render(
        h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, h(errorMod.default, { error: leakyError, reset: resetSpy })),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('glossary_term')
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it.each(['zh-CN', 'en'] as const)(
    '4. [%s] 禁译词表管理闭环：GET 首屏与 50+1 游标续查、<bdi> 原词保护、POST 新增禁译词、重复词拦截与指定译文解除禁译',
    async (lang) => {
      const { GlossaryParseJobsWorkbench } = await loadGlossaryModule<{
        GlossaryParseJobsWorkbench: ComponentType<WorkbenchProps>
      }>('glossary-workbench.tsx')

      const fiftyItems = Array.from({ length: 50 }, (_, idx) => ({
        id: TERM_UUID(idx + 1),
        sourceTerm: idx === 0 ? 'Obsidian AX-72' : idx === 1 ? '<em>UL 1598</em>' : `Model-${idx + 1}`,
      }))
      const cursor50 = TERM_UUID(50)
      const recordedCalls: Array<{ method: string; url: string; body: unknown }> = []

      let currentItems: GlossaryTermItem[] = [...fiftyItems]
      let hasSecondPage = true

      fetchSpy.mockImplementation(async (input, init) => {
        const reqUrl = new URL(input instanceof Request ? input.url : String(input), location.href)
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
        const rawBody = init?.body ? String(init.body) : null
        const parsedBody: unknown = rawBody ? JSON.parse(rawBody) : null
        recordedCalls.push({ method, url: `${reqUrl.pathname}${reqUrl.search}`, body: parsedBody })

        if (reqUrl.pathname === '/api/glossary/do-not-translate' && method === 'GET') {
          const after = reqUrl.searchParams.get('after')
          if (after === cursor50) {
            return jsonResponse({ items: [{ id: TERM_UUID(51), sourceTerm: 'ISO 9001:2015' }], nextCursor: null })
          }
          return jsonResponse({
            items: currentItems.slice(0, 50),
            nextCursor: hasSecondPage && currentItems.length >= 50 ? cursor50 : null,
          })
        }

        if (reqUrl.pathname === '/api/glossary/do-not-translate' && method === 'POST') {
          const payload = parsedBody as { sourceTerm: string; locked: boolean; target?: string }
          if (payload.locked) {
            currentItems = [{ id: TERM_UUID(1), sourceTerm: payload.sourceTerm }, ...currentItems.slice(0, 4)]
            hasSecondPage = false
            return jsonResponse({ changed: true })
          }
          currentItems = currentItems.filter((item) => item.sourceTerm !== payload.sourceTerm)
          hasSecondPage = false
          return jsonResponse({ changed: true })
        }

        return jsonResponse({ code: 'not_found' }, 404)
      })

      await act(async () => {
        root.render(
          h(GlossaryParseJobsWorkbench, {
            locale: lang,
            initialParseJobs: [],
            parserConfigured: false,
          }),
        )
      })
      await flushAsync()

      const section = host.querySelector<HTMLElement>('[data-section="dnt-glossary"]')
      expect(section).not.toBeNull()
      if (lang === 'en') {
        expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 首屏自动读取默认语言对 zh-CN -> en，且绝不在 DOM innerHTML 暴露任何 UUID
      expect(recordedCalls[0]).toEqual({
        method: 'GET',
        url: '/api/glossary/do-not-translate?sourceLocale=zh-CN&targetLocale=en',
        body: null,
      })
      expect(host.innerHTML).not.toContain('b7000001-0000')

      // 原词通过 <bdi> 展示，<em>UL 1598</em> 不被解析为 HTML 标签
      const rowsBefore = host.querySelectorAll('[data-glossary-list] > li')
      expect(rowsBefore).toHaveLength(50)
      expect(rowsBefore[1]?.querySelector('bdi')).not.toBeNull()
      expect(rowsBefore[1]?.querySelector('em')).toBeNull()
      expect(rowsBefore[1]?.textContent).toContain('<em>UL 1598</em>')

      // 点击加载更多：使用 ?after=cursor50 追加第 51 项
      const loadMoreBtn = host.querySelector<HTMLButtonElement>('button[data-glossary-action="load-more"]')
      expect(loadMoreBtn).not.toBeNull()
      expect(loadMoreBtn?.className).toContain('min-h-11')
      await act(async () => loadMoreBtn?.click())
      await flushAsync()
      expect(recordedCalls[1]).toEqual({
        method: 'GET',
        url: `/api/glossary/do-not-translate?sourceLocale=zh-CN&targetLocale=en&after=${cursor50}`,
        body: null,
      })
      expect(host.querySelectorAll('[data-glossary-list] > li')).toHaveLength(51)

      // 重复词前端拦截（大小写/空白变体）：设置 aria-invalid="true"、播报 role="alert"，且零 POST 请求
      const termInput = host.querySelector<HTMLInputElement>('input[data-glossary-control="new-term"]')
      const addForm = host.querySelector<HTMLFormElement>('form[data-glossary-form="add-term"]')
      expect(termInput).not.toBeNull()
      expect(termInput?.className).toContain('min-h-11')
      await act(async () => {
        if (termInput) setInputValue(termInput, '  obsidian   ax-72 ')
      })
      const callCountBeforeDup = recordedCalls.length
      await act(async () => {
        addForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushAsync()
      expect(recordedCalls).toHaveLength(callCountBeforeDup)
      expect(termInput?.getAttribute('aria-invalid')).toBe('true')
      expect(termInput?.getAttribute('aria-describedby')).toBeTruthy()
      expect(section?.querySelector('[role="alert"]')).not.toBeNull()

      // 提交合法新认证词：发送严格 4 键 POST /api/glossary/do-not-translate 并回读列表
      await act(async () => {
        if (termInput) setInputValue(termInput, '  CE EN 60598-2-22  ')
      })
      await act(async () => {
        addForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushAsync()

      const lockPost = recordedCalls.find((c) => c.method === 'POST')
      expect(lockPost).toEqual({
        method: 'POST',
        url: '/api/glossary/do-not-translate',
        body: {
          sourceLocale: 'zh-CN',
          targetLocale: 'en',
          sourceTerm: 'CE EN 60598-2-22',
          locked: true,
        },
      })
      expect(section?.textContent).toContain('CE EN 60598-2-22')

      // 解除第一条禁译词：必须填写目标替换译文，发送严格 5 键 POST 载荷（locked: false + target）
      const openUnlockBtn = host.querySelector<HTMLButtonElement>('button[data-glossary-action="open-unlock"][data-glossary-index="0"]')
      expect(openUnlockBtn).not.toBeNull()
      expect(openUnlockBtn?.className).toContain('min-h-11')
      await act(async () => openUnlockBtn?.click())

      const unlockForm = host.querySelector<HTMLFormElement>('form[data-glossary-form="unlock-term"]')
      const replacementInput = host.querySelector<HTMLInputElement>('input[data-glossary-control="replacement-target"]')
      expect(unlockForm).not.toBeNull()
      expect(replacementInput?.className).toContain('min-h-11')

      // 空替换译文拦截零 POST
      const countBeforeEmptyUnlock = recordedCalls.length
      await act(async () => {
        unlockForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushAsync()
      expect(recordedCalls).toHaveLength(countBeforeEmptyUnlock)
      expect(replacementInput?.getAttribute('aria-invalid')).toBe('true')

      // 填入有效替换译文提交解锁
      await act(async () => {
        if (replacementInput) setInputValue(replacementInput, 'CE Standard EN 60598-2-22')
      })
      await act(async () => {
        unlockForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushAsync()

      const postCalls = recordedCalls.filter((c) => c.method === 'POST')
      expect(postCalls[1]).toEqual({
        method: 'POST',
        url: '/api/glossary/do-not-translate',
        body: {
          sourceLocale: 'zh-CN',
          targetLocale: 'en',
          sourceTerm: 'CE EN 60598-2-22',
          locked: false,
          target: 'CE Standard EN 60598-2-22',
        },
      })

      if (lang === 'en') {
        expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }
      expect(host.innerHTML).not.toContain('b7000001-0000')
    },
  )

  it.each(['zh-CN', 'en'] as const)(
    '5. [%s] 文档解析任务与重试面板：四态与失败诊断、零请求体 POST /api/parse-jobs/[jobId]/retry、20 次上限与安全扫描拦截、429 限流、503 保态重试及未配置诚实降级',
    async (lang) => {
      const { GlossaryParseJobsWorkbench } = await loadGlossaryModule<{
        GlossaryParseJobsWorkbench: ComponentType<WorkbenchProps>
      }>('glossary-workbench.tsx')

      const retryCalls: Array<{ url: string; method: string; body: BodyInit | null | undefined }> = []
      let retryInvocation = 0

      fetchSpy.mockImplementation(async (input, init) => {
        const reqUrl = new URL(input instanceof Request ? input.url : String(input), location.href)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (reqUrl.pathname === '/api/glossary/do-not-translate') {
          return jsonResponse({ items: [], nextCursor: null })
        }
        if (reqUrl.pathname.startsWith('/api/parse-jobs/')) {
          retryCalls.push({ url: `${reqUrl.pathname}${reqUrl.search}`, method, body: init?.body })
          retryInvocation += 1
          if (retryInvocation === 1) {
            return jsonResponse({ code: 'external_unavailable', detail: 'secret-ocr-endpoint-trace' }, 503)
          }
          if (retryInvocation === 2) {
            return jsonResponse({ code: 'rate_limited' }, 429, { 'Retry-After': '30' })
          }
          return jsonResponse({
            job: { id: JOB_UUID(88), attempt: 3, status: 'PENDING' },
          })
        }
        return jsonResponse({ code: 'not_found' }, 404)
      })

      await act(async () => {
        root.render(
          h(GlossaryParseJobsWorkbench, {
            locale: lang,
            initialParseJobs: SAMPLE_JOBS,
            parserConfigured: false,
          }),
        )
      })
      await flushAsync()

      const parseSection = host.querySelector<HTMLElement>('[data-section="parse-jobs"]')
      expect(parseSection).not.toBeNull()

      // 1) 外部 OCR/LLM 解析器未配置诚实降级横幅存在且不是红框 role="alert"
      const degradedNote = parseSection?.querySelector('[data-parser-degraded="unconfigured"]')
      expect(degradedNote).not.toBeNull()
      expect(degradedNote?.getAttribute('role')).toBe('note')

      // 2) DOM innerHTML 绝不暴露任何原始 jobId UUID 或租户 ID
      expect(host.innerHTML).not.toContain('b1000004-0000')
      expect(host.innerHTML).not.toContain('00000000-0000-4000-8000')

      // 3) 四类显示状态全部准确呈现：failed (含 PARTIAL)、processing、completed、queued
      const rows = parseSection?.querySelectorAll('article[data-parse-row]') ?? []
      expect(rows).toHaveLength(6)
      expect(rows[0]?.getAttribute('data-parse-display-status')).toBe('failed')
      expect(rows[0]?.querySelector('[data-parse-diagnostic="ocr_timeout"]')).not.toBeNull()
      expect(rows[3]?.getAttribute('data-parse-display-status')).toBe('processing')
      expect(rows[4]?.getAttribute('data-parse-display-status')).toBe('completed')
      expect(rows[5]?.getAttribute('data-parse-display-status')).toBe('queued')

      // 已完成 / 解析中 / 排队中的任务绝不渲染重试按钮
      expect(parseSection?.querySelector('button[data-parse-action="retry"][data-parse-index="3"]')).toBeNull()
      expect(parseSection?.querySelector('button[data-parse-action="retry"][data-parse-index="4"]')).toBeNull()
      expect(parseSection?.querySelector('button[data-parse-action="retry"][data-parse-index="5"]')).toBeNull()

      // 已达 20 次上限的任务（index 1）与安全扫描未通过任务（index 2）禁用重试按钮并标记原因
      const capBtn = parseSection?.querySelector<HTMLButtonElement>('button[data-parse-action="retry"][data-parse-index="1"]')
      expect(capBtn?.disabled).toBe(true)
      expect(capBtn?.getAttribute('data-parse-retry-blocked')).toBe('attempt_cap_reached')

      const scanBtn = parseSection?.querySelector<HTMLButtonElement>('button[data-parse-action="retry"][data-parse-index="2"]')
      expect(scanBtn?.disabled).toBe(true)
      expect(scanBtn?.getAttribute('data-parse-retry-blocked')).toBe('scan_not_clean')

      // 可重试失败任务（index 0）：具备 min-h-11
      const retryBtn0 = parseSection?.querySelector<HTMLButtonElement>('button[data-parse-action="retry"][data-parse-index="0"]')
      expect(retryBtn0).not.toBeNull()
      expect(retryBtn0?.disabled).toBe(false)
      expect(retryBtn0?.className).toContain('min-h-11')

      // 第 1 次点击 -> 503 服务不可用：请求体严格为空（undefined/null），不泄漏内部 detail，保留失败态可再次点击
      await act(async () => retryBtn0?.click())
      await flushAsync()
      expect(retryCalls).toHaveLength(1)
      expect(retryCalls[0]).toEqual({
        url: `/api/parse-jobs/${JOB_UUID(1)}/retry`,
        method: 'POST',
        body: undefined,
      })
      expect(parseSection?.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.textContent).not.toContain('secret-ocr-endpoint-trace')
      expect(retryBtn0?.disabled).toBe(false)

      // 第 2 次点击 -> 429 速率限制：展示冷却提示并进入 rate_limited 临时禁用，计时结束后恢复
      vi.useFakeTimers()
      await act(async () => retryBtn0?.click())
      await flushAsync()
      expect(retryCalls).toHaveLength(2)
      expect(retryBtn0?.disabled).toBe(true)
      expect(retryBtn0?.getAttribute('data-parse-retry-blocked')).toBe('rate_limited')

      await act(async () => {
        vi.advanceTimersByTime(31_000)
      })
      vi.useRealTimers()
      expect(retryBtn0?.disabled).toBe(false)

      // 第 3 次点击 -> 200 成功排队新尝试（attempt: 3, status: 'PENDING'）：状态跃迁为 queued，移除该行重试按钮并通过 role="status" 播报
      await act(async () => retryBtn0?.click())
      await flushAsync()
      expect(retryCalls).toHaveLength(3)
      expect(retryCalls[2]).toEqual({
        url: `/api/parse-jobs/${JOB_UUID(1)}/retry`,
        method: 'POST',
        body: undefined,
      })
      const updatedRow0 = parseSection?.querySelector('article[data-parse-row="0"]')
      expect(updatedRow0?.getAttribute('data-parse-display-status')).toBe('queued')
      expect(parseSection?.querySelector('button[data-parse-action="retry"][data-parse-index="0"]')).toBeNull()
      expect(parseSection?.querySelector('[role="status"]')?.textContent).toBeTruthy()
      expect(host.innerHTML).not.toContain('b1000004-0000')

      // 全工作台交互控件触控高度检查（button / select / input 均包含 min-h-11）
      for (const control of host.querySelectorAll<HTMLElement>('button, select, input')) {
        expect(control.className, `控件缺少 min-h-11: ${control.tagName}`).toContain('min-h-11')
      }
      if (lang === 'en') {
        expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('6. 语言对互换与同语种保护 + 禁译词接口 401/503 错误降级恢复与解析任务诚实空态', async () => {
    const { GlossaryParseJobsWorkbench } = await loadGlossaryModule<{
      GlossaryParseJobsWorkbench: ComponentType<WorkbenchProps>
    }>('glossary-workbench.tsx')

    let glossaryAttempt = 0
    fetchSpy.mockImplementation(async (input) => {
      const reqUrl = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (reqUrl.pathname === '/api/glossary/do-not-translate') {
        glossaryAttempt += 1
        if (glossaryAttempt === 1) return jsonResponse({ code: 'external_unavailable' }, 503)
        if (glossaryAttempt === 2) return jsonResponse({ items: [{ id: TERM_UUID(9), sourceTerm: 'TÜV Rheinland' }], nextCursor: null })
        if (glossaryAttempt === 3) return jsonResponse({ items: [{ id: TERM_UUID(10), sourceTerm: 'DIN VDE 0100' }], nextCursor: null })
        if (glossaryAttempt === 4) return jsonResponse({ code: 'unauthenticated' }, 401)
      }
      return jsonResponse({ items: [], nextCursor: null })
    })

    await act(async () => {
      root.render(
        h(GlossaryParseJobsWorkbench, {
          locale: 'en',
          initialParseJobs: [],
          parserConfigured: true,
        }),
      )
    })
    await flushAsync()

    // 首次 503：展示告警与手动重试按钮
    const retryLoadBtn = host.querySelector<HTMLButtonElement>('button[data-glossary-action="retry-load"]')
    expect(retryLoadBtn).not.toBeNull()
    await act(async () => retryLoadBtn?.click())
    await flushAsync()
    expect(host.textContent).toContain('TÜV Rheinland')

    // 选择相同源/目标语言：清空列表、拦截网络请求并提示选择不同语言
    const callsBeforeSame = fetchSpy.mock.calls.length
    const targetSelect = host.querySelector<HTMLSelectElement>('select[data-glossary-control="target-locale"]')
    expect(targetSelect).not.toBeNull()
    await act(async () => {
      if (targetSelect) setInputValue(targetSelect, 'zh-CN')
    })
    await flushAsync()
    expect(fetchSpy.mock.calls).toHaveLength(callsBeforeSame)
    expect(host.querySelectorAll('[data-glossary-list] > li')).toHaveLength(0)

    // 切换到 de（attempt 3 -> DIN VDE 0100），再点击语言互换按钮 -> 发起 de -> zh-CN 查询（attempt 4 -> 401 /login）
    await act(async () => {
      if (targetSelect) setInputValue(targetSelect, 'de')
    })
    await flushAsync()
    expect(host.textContent).toContain('DIN VDE 0100')

    const swapBtn = host.querySelector<HTMLButtonElement>('button[data-glossary-action="swap-locales"]')
    expect(swapBtn).not.toBeNull()
    await act(async () => swapBtn?.click())
    await flushAsync()
    expect(host.querySelector('a[href="/login"]')).not.toBeNull()

    // 解析任务列表为空时展示诚实空态，零假数字与零中文残留
    const parseSection = host.querySelector('[data-section="parse-jobs"]')
    expect(parseSection?.querySelectorAll('article[data-parse-row]')).toHaveLength(0)
    expect(parseSection?.querySelector('[data-parse-empty]')).not.toBeNull()
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
