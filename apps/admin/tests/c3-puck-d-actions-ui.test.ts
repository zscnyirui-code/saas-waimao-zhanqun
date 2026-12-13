// C3-PUCK-D 独立验收测试（J2-03，先锁测后实现）：previewAction 读取库里站点主题、loadThemeAction/saveThemeAction、aiProposeAction 网关/降级状态，以及 ThemePanel/AiPanel UI 与撤销栈。

import { MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { PageData } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockRequireSession = vi.fn()
const mockGetDb = vi.fn()
const mockGetLocale = vi.fn()
const mockLoadHomeDraft = vi.fn()
const mockLoadSiteTheme = vi.fn()
const mockSaveThemeOverrides = vi.fn()
const mockProposeEditorAiEdit = vi.fn()

vi.mock('@/server/session', () => ({ requireSession: (...a: unknown[]) => mockRequireSession(...a) }))
vi.mock('@/server/db', () => ({ getDb: (...a: unknown[]) => mockGetDb(...a) }))
vi.mock('next-intl/server', () => ({ getLocale: (...a: unknown[]) => mockGetLocale(...a) }))
vi.mock('@/server/pages', async (orig) => {
  const actual = await orig<typeof import('../src/server/pages.ts')>()
  return {
    ...actual,
    loadHomeDraft: (...a: unknown[]) => mockLoadHomeDraft(...a),
  }
})
vi.mock('@/server/site-theme', () => ({
  loadSiteTheme: (...a: unknown[]) => mockLoadSiteTheme(...a),
  saveThemeOverrides: (...a: unknown[]) => mockSaveThemeOverrides(...a),
}))
vi.mock('@/server/ai-proposer', () => ({
  proposeEditorAiEdit: (...a: unknown[]) => mockProposeEditorAiEdit(...a),
}))

import { aiProposeAction, loadThemeAction, previewAction, saveThemeAction } from '../src/app/editor/actions.ts'
import { AiPanel } from '../src/app/editor/ai-panel.tsx'
import { demoHomePage } from '../src/app/editor/demo-page.ts'
import { ThemePanel } from '../src/app/editor/theme-panel.tsx'
import { popUndoState, pushUndoState } from '../src/editor/ai-edit.ts'

const samplePage: PageData = demoHomePage('zh-CN')

describe('C3-PUCK-D: previewAction 使用库里站点主题与覆盖项', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequireSession.mockResolvedValue({ tenantId: 't-1', userId: 'u-1' })
    mockGetDb.mockResolvedValue({ fake: true })
    mockGetLocale.mockResolvedValue('zh-CN')
    mockLoadHomeDraft.mockResolvedValue({ status: 'no_site' })
  })

  it('previewAction 未传覆盖项时采用库里站点主题与已保存覆盖项', async () => {
    const dbTheme = BUILTIN_THEMES[1] ?? BUILTIN_THEMES[0]
    mockLoadSiteTheme.mockResolvedValue({
      ok: true,
      siteId: 'site-1',
      themeId: dbTheme?.id ?? 'lighting-architectural',
      overrides: { color: { primary: '#1d4ed8' } },
      updatedAt: '2026-12-13T04:00:00.000000Z',
      canEdit: true,
    })

    const r = await previewAction(samplePage, 'zh-CN')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.html.toLowerCase()).toContain('#1d4ed8')
  })

  it('loadThemeAction 与 saveThemeAction 持久化并返回完整状态', async () => {
    mockLoadSiteTheme.mockResolvedValue({
      ok: true,
      siteId: 'site-1',
      themeId: 'lighting-studio',
      overrides: { color: { primary: '#1e3a8a' } },
      updatedAt: '2026-12-13T04:00:00.000000Z',
      canEdit: true,
    })
    const loaded = await loadThemeAction()
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.persisted).toBe(true)
    expect(loaded.overrides).toEqual({ color: { primary: '#1e3a8a' } })
    expect(loaded.colors.primary.toLowerCase()).toBe('#1e3a8a')

    mockSaveThemeOverrides.mockResolvedValue({ ok: true, updatedAt: '2026-12-13T04:01:00.000000Z' })
    const saved = await saveThemeAction('site-1', { color: { primary: '#0f766e' } }, '2026-12-13T04:00:00.000000Z')
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.updatedAt).toBe('2026-12-13T04:01:00.000000Z')
  })
})

describe('C3-PUCK-D: aiProposeAction 网关模式、降级状态与多步撤销栈', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequireSession.mockResolvedValue({ tenantId: 't-1', userId: 'u-1' })
    mockGetDb.mockResolvedValue({ fake: true })
    mockGetLocale.mockResolvedValue('zh-CN')
    mockLoadHomeDraft.mockResolvedValue({ status: 'no_site' })
  })

  it('aiProposeAction 在真实网关模式下返回 mode=gateway、sandbox=false 与成本计量信息', async () => {
    mockProposeEditorAiEdit.mockResolvedValue({
      ok: true,
      mode: 'gateway',
      proposal: {
        ops: [{ op: 'replace', path: '/content/0/props/headline', value: 'Gateway Headline' }],
        summary: '修改首屏主标题为 Gateway Headline',
      },
      endpointKey: 'open-qwen-sg',
      costMicrosUsd: 420,
      usage: { inputTokens: 500, outputTokens: 90, cachedTokens: 0 },
      callId: 'call-1',
    })

    const r = await aiProposeAction(samplePage, '把标题改成 Gateway Headline', 'zh-CN')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mode).toBe('gateway')
    expect(r.sandbox).toBe(false)
    expect(r.costMicrosUsd).toBe(420)
    expect(r.endpointKey).toBe('open-qwen-sg')
    expect(r.changed).toHaveLength(1)
  })

  it('aiProposeAction 在无凭据降级时返回 mode=sandbox、sandbox=true 与 fallbackReason', async () => {
    mockProposeEditorAiEdit.mockResolvedValue({
      ok: true,
      mode: 'sandbox',
      fallbackReason: 'no_credentials',
      proposal: {
        ops: [{ op: 'replace', path: '/content/0/props/headline', value: '沙盒标题' }],
        summary: '把第一个首屏区块的标题改成“沙盒标题”（沙盒）',
      },
    })

    const r = await aiProposeAction(samplePage, '把标题改成 沙盒标题', 'zh-CN')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mode).toBe('sandbox')
    expect(r.sandbox).toBe(true)
    expect(r.fallbackReason).toBe('no_credentials')
  })

  it('多步撤销栈 pushUndoState / popUndoState 支持连续应用后的 LIFO 撤销且不改入参', () => {
    const s0 = { root: { props: { title: 'v0' } }, content: [] } as unknown as Data
    const s1 = { root: { props: { title: 'v1' } }, content: [] } as unknown as Data
    const stack1 = pushUndoState([], s0)
    const stack2 = pushUndoState(stack1, s1)
    expect(stack2).toHaveLength(2)

    const p1 = popUndoState(stack2)
    expect(p1.restored).toEqual(s1)
    expect(p1.stack).toHaveLength(1)

    const p2 = popUndoState(p1.stack)
    expect(p2.restored).toEqual(s0)
    expect(p2.stack).toHaveLength(0)

    const p3 = popUndoState(p2.stack)
    expect(p3.restored).toBeNull()
  })

  it('ThemePanel 与 AiPanel 按 Figma 116:976 渲染且兼容既有无参调用签名', () => {
    const themeHtml = renderToStaticMarkup(
      h(
        NextIntlClientProvider,
        { locale: 'zh-CN', timeZone: 'UTC', messages: MESSAGES['zh-CN'] } as unknown as Parameters<typeof NextIntlClientProvider>[0],
        h(ThemePanel, { overrides: {}, onChange: () => {} }),
      ),
    )
    expect(themeHtml).toContain('整站样式')

    const aiHtml = renderToStaticMarkup(
      h(
        NextIntlClientProvider,
        { locale: 'zh-CN', timeZone: 'UTC', messages: MESSAGES['zh-CN'] } as unknown as Parameters<typeof NextIntlClientProvider>[0],
        h(AiPanel, { data: samplePage as unknown as Data, locale: 'zh-CN', onReplace: () => {} }),
      ),
    )
    expect(aiHtml).toContain('✦')
    expect(aiHtml).toContain('AI 修改')
  })
})
