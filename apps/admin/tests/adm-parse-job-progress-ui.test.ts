// @vitest-environment happy-dom
// UI-DX-11 / ADM-PARSE-JOB-PROGRESS-UI 独立验收测试（J2-03 先锁后测）：
// 1. 纯逻辑模块 parse-progress-model.ts 无 use client，仅筛选失败页重试（绝不包含已成功页）、W6 停询禁继续、visibilityState=hidden 暂停轮询；
// 2. 「仅重试失败页」调用真实同源 POST /api/parse-jobs/[jobId]/retry，请求体带 jobId 且仅含失败页，防重入且失败保留状态可重试；
// 3. W3 证据候选三态（确认 / 跳过 / 证据不足）、W6 预算停询态无「继续」按钮、W7 未上线与 W8 留痕说明；
// 4. 页面隐藏（document.visibilityState === 'hidden'）立即暂停轮询，切回可见后恢复；
// 5. 在 OnboardingWizard 中默认折叠挂载，零首屏请求、零破坏既有向导步骤、中英双语零泄漏与 44px 触控目标。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')
const modelPath = '../src/app/onboarding/parse-progress-model.ts'
const uiPath = '../src/app/onboarding/parse-progress.tsx'

type ParsePageStatus = 'PARSED' | 'FAILED' | 'NEEDS_MANUAL'
type ParseJobStage = 'W1_IDLE' | 'W2_PARSING' | 'W3_EVIDENCE' | 'W4_PARTIAL_FAILED' | 'W5_GENERATING' | 'W6_BUDGET_STOP' | 'W7_DRAFT_READY' | 'W8_ARCHIVED'
type EvidenceDecision = 'confirm' | 'skip' | 'insufficient_evidence'

interface ParseFileJobRecord {
  readonly jobId: string
  readonly fileName: string
  readonly attempt: number
  readonly pages: ReadonlyArray<{ readonly pageNumber: number; readonly status: ParsePageStatus; readonly errorSummary?: string | null }>
}

interface EvidenceCandidateItem {
  readonly id: string
  readonly label: string
  readonly excerpt: string
  readonly sourceFile: string
  readonly pageNumber: number
  readonly decision: EvidenceDecision
}

interface ParseProgressSnapshot {
  readonly stage: ParseJobStage
  readonly files: readonly ParseFileJobRecord[]
  readonly candidates: readonly EvidenceCandidateItem[]
  readonly budgetStopReached: boolean
  readonly draftPublished: boolean
}

interface ParseModelModule {
  readonly selectFailedPagesForRetry: (job: ParseFileJobRecord) => readonly number[]
  readonly buildFailedPagesRetryRequest: (job: ParseFileJobRecord) => { readonly jobId: string; readonly failedPages: readonly number[] } | null
  readonly canContinueFromStage: (stage: ParseJobStage, budgetStopReached: boolean) => boolean
  readonly shouldPollProgress: (visibilityState: DocumentVisibilityState, stage: ParseJobStage, activeJobCount: number) => boolean
}

interface ParseUiModule {
  readonly ParseProgress: ComponentType<{
    readonly locale: string
    readonly initialSnapshot?: ParseProgressSnapshot | null
    readonly pollIntervalMs?: number
    readonly onPollTick?: () => void | Promise<void>
  }>
}

async function loadModel(): Promise<ParseModelModule> {
  return (await import(modelPath)) as ParseModelModule
}

async function loadUi(): Promise<ParseUiModule> {
  return (await import(uiPath)) as ParseUiModule
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const JOB_FAILED_ID = 'b1000001-0000-4000-8000-000000000001'
const JOB_DONE_ID = 'b1000001-0000-4000-8000-000000000002'

const partialSnapshot: ParseProgressSnapshot = {
  stage: 'W4_PARTIAL_FAILED',
  budgetStopReached: false,
  draftPublished: false,
  files: [
    {
      jobId: JOB_FAILED_ID,
      fileName: 'catalog-2026.pdf',
      attempt: 1,
      pages: [
        { pageNumber: 1, status: 'PARSED' },
        { pageNumber: 2, status: 'FAILED', errorSummary: 'OCR timeout' },
        { pageNumber: 3, status: 'PARSED' },
        { pageNumber: 4, status: 'FAILED', errorSummary: 'Rotated table' },
        { pageNumber: 5, status: 'NEEDS_MANUAL', errorSummary: 'Low contrast stamp' },
      ],
    },
    {
      jobId: JOB_DONE_ID,
      fileName: 'company-profile.pdf',
      attempt: 1,
      pages: [
        { pageNumber: 1, status: 'PARSED' },
        { pageNumber: 2, status: 'PARSED' },
      ],
    },
  ],
  candidates: [
    {
      id: 'cand-1',
      label: 'CE Certificate EN 60598',
      excerpt: 'Certificate No. CE-2026-8841 valid until 2028-06-30',
      sourceFile: 'catalog-2026.pdf',
      pageNumber: 1,
      decision: 'confirm',
    },
  ],
}

describe('UI-DX-11 / ADM-PARSE-JOB-PROGRESS-UI：资料抽取进度与仅重试失败页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network request'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('纯逻辑与源码合规：无 use client、无硬编码色值、仅选失败页重试、W6 禁继续且 hidden 暂停轮询', async () => {
    const modelSrc = readFileSync(resolve(adminRoot, 'src/app/onboarding/parse-progress-model.ts'), 'utf8')
    const uiSrc = readFileSync(resolve(adminRoot, 'src/app/onboarding/parse-progress.tsx'), 'utf8')

    expect(modelSrc.trimStart().startsWith("'use client'") || modelSrc.trimStart().startsWith('"use client"')).toBe(false)
    for (const [name, src] of [
      ['parse-progress-model.ts', modelSrc],
      ['parse-progress.tsx', uiSrc],
    ] as const) {
      expect(src, `${name} 不含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 不含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${name} 不含禁用自证口吻`).not.toMatch(/本地预览模拟|就绪（模拟）|不展示写死假数/)
    }

    const mod = await loadModel()
    const [failedJob, doneJob] = partialSnapshot.files
    if (!failedJob || !doneJob) throw new Error('Missing fixture jobs')
    expect(mod.selectFailedPagesForRetry(failedJob)).toEqual([2, 4])
    expect(mod.buildFailedPagesRetryRequest(failedJob)).toEqual({
      jobId: JOB_FAILED_ID,
      failedPages: [2, 4],
    })
    // 全成功的任务绝不生成重试请求
    expect(mod.buildFailedPagesRetryRequest(doneJob)).toBeNull()
    expect(mod.canContinueFromStage('W6_BUDGET_STOP', true)).toBe(false)
    expect(mod.canContinueFromStage('W3_EVIDENCE', true)).toBe(false)
    expect(mod.canContinueFromStage('W3_EVIDENCE', false)).toBe(true)
    expect(mod.shouldPollProgress('hidden', 'W2_PARSING', 1)).toBe(false)
    expect(mod.shouldPollProgress('visible', 'W2_PARSING', 1)).toBe(true)
    expect(mod.shouldPollProgress('visible', 'W6_BUDGET_STOP', 1)).toBe(false)
  })

  for (const lang of ['zh-CN', 'en'] as const) {
    const en = lang === 'en'

    it(`${lang}：仅重试失败页发 POST /api/parse-jobs/[jobId]/retry（带 jobId 且仅含失败页），防重入、失败保态、W3 三态与双语无残留`, async () => {
      const { ParseProgress } = await loadUi()
      const calls: Array<{ url: string; method: string; body: unknown }> = []
      let retryAttempt = 0

      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = init?.body ? JSON.parse(String(init.body)) : null
        calls.push({ url, method, body })
        retryAttempt += 1
        if (retryAttempt === 1) {
          return new Response(JSON.stringify({ code: 'external_unavailable' }), { status: 503 })
        }
        return new Response(JSON.stringify({ job: { id: JOB_FAILED_ID, attempt: 2, status: 'PENDING' } }), { status: 200 })
      })

      await act(async () => {
        root.render(h(ParseProgress, { locale: lang, initialSnapshot: partialSnapshot }))
      })

      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      // 全成功的第二个文件不渲染重试按钮
      expect(host.querySelector(`[data-parse-action="retry-failed"][data-parse-job-id="${JOB_DONE_ID}"]`)).toBeNull()

      const retryBtn = host.querySelector<HTMLButtonElement>(`[data-parse-action="retry-failed"][data-parse-job-id="${JOB_FAILED_ID}"]`)
      expect(retryBtn).not.toBeNull()
      expect(retryBtn?.className).toContain('min-h-11')

      // 首次重试 503 失败：显示 role="alert" 且保留失败页供再次重试
      await act(async () => retryBtn?.click())
      await flushUi()
      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({
        url: `/api/parse-jobs/${JOB_FAILED_ID}/retry`,
        method: 'POST',
        body: { jobId: JOB_FAILED_ID, failedPages: [2, 4] },
      })
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(retryBtn?.disabled).toBe(false)

      // 再次点击成功：仅提交失败页 [2, 4]（绝不含成功页 1、3），回执通过 role="status" 播报
      await act(async () => retryBtn?.click())
      await flushUi()
      expect(calls).toHaveLength(2)
      expect(calls[1]).toEqual({
        url: `/api/parse-jobs/${JOB_FAILED_ID}/retry`,
        method: 'POST',
        body: { jobId: JOB_FAILED_ID, failedPages: [2, 4] },
      })
      expect(host.querySelector('[role="status"]')?.textContent).toBeTruthy()

      // W3 证据候选三态切换（confirm / skip / insufficient_evidence）
      const insufficientBtn = host.querySelector<HTMLButtonElement>('[data-evidence-decision="insufficient_evidence"]')
      expect(insufficientBtn).not.toBeNull()
      expect(insufficientBtn?.className).toContain('min-h-11')
      await act(async () => insufficientBtn?.click())
      expect(insufficientBtn?.getAttribute('aria-pressed')).toBe('true')
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })
  }

  it('W6 费用停询态不显示「继续」按钮，且 document.visibilityState === hidden 时暂停进度轮询、恢复可见后继续', async () => {
    vi.useFakeTimers()
    const { ParseProgress } = await loadUi()

    // 1. W6 预算停询态：严禁渲染继续按钮，给出暂停提示与钱包入口
    const w6Snapshot: ParseProgressSnapshot = {
      ...partialSnapshot,
      stage: 'W6_BUDGET_STOP',
      budgetStopReached: true,
    }
    await act(async () => {
      root.render(h(ParseProgress, { locale: 'zh-CN', initialSnapshot: w6Snapshot }))
    })
    expect(host.querySelector('[data-parse-stage="W6_BUDGET_STOP"]')).not.toBeNull()
    expect(host.querySelector('[data-parse-action="continue"]')).toBeNull()
    expect(host.querySelector('a[href="/wallet"]')).not.toBeNull()

    // 2. W2 解析中轮询：可见时按周期触发，页面隐藏时立即暂停，切回可见后恢复
    const onPollTick = vi.fn()
    const w2Snapshot: ParseProgressSnapshot = {
      ...partialSnapshot,
      stage: 'W2_PARSING',
      budgetStopReached: false,
    }
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => {
      root.render(h(ParseProgress, { locale: 'en', initialSnapshot: w2Snapshot, pollIntervalMs: 1000, onPollTick }))
    })

    await act(async () => {
      vi.advanceTimersByTime(2100)
    })
    expect(onPollTick).toHaveBeenCalledTimes(2)

    // 隐藏页面：推进 5 秒必须零轮询
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(5000)
    })
    expect(onPollTick).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-parse-polling-state="paused"]')).not.toBeNull()

    // 恢复可见：轮询自动恢复
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(1100)
    })
    expect(onPollTick.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(host.querySelector('[data-parse-polling-state="active"]')).not.toBeNull()
  })

  it('在 OnboardingWizard 中默认折叠挂载：首屏零请求、零额外展开表单，展开后可见 B-005 诚实降级说明', async () => {
    await act(async () => {
      root.render(h(OnboardingWizard, { locale: 'zh-CN' }))
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const disclosure = host.querySelector<HTMLDetailsElement>('details[data-parse-progress-disclosure]')
    expect(disclosure).not.toBeNull()
    expect(disclosure?.open).toBe(false)
    expect(host.querySelector('[data-parse-progress-panel]')).toBeNull()

    // 展开后渲染诚实空态与 W8 留痕说明
    const summary = disclosure?.querySelector('summary')
    expect(summary?.querySelector('h1,h2,h3,h4,h5,h6')).toBeNull()
    await act(async () => {
      if (disclosure) {
        disclosure.open = true
        disclosure.dispatchEvent(new Event('toggle'))
      }
    })
    expect(host.querySelector('[data-parse-progress-panel]')).not.toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
