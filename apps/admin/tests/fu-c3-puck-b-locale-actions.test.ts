// FU-C3-PUCK-B-LOCALE 独立验收测试（Server Actions 校验 + 手机端保存状态反馈 Figma 2279:154135 / 237:52170）。
import { AppError } from '@platform/core'
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockRequireSession = vi.fn()
const mockGetDb = vi.fn()
const mockGetLocale = vi.fn()
const mockLoadHomeDraft = vi.fn()
const mockCreateHomeDraft = vi.fn()
const mockSaveDraft = vi.fn()

vi.mock('@/server/session', () => ({ requireSession: (...a: unknown[]) => mockRequireSession(...a) }))
vi.mock('@/server/db', () => ({ getDb: (...a: unknown[]) => mockGetDb(...a) }))
vi.mock('next-intl/server', () => ({ getLocale: (...a: unknown[]) => mockGetLocale(...a) }))
vi.mock('@/server/pages', async (orig) => {
  const actual = await orig<typeof import('../src/server/pages.ts')>()
  return {
    ...actual,
    loadHomeDraft: (...a: unknown[]) => mockLoadHomeDraft(...a),
    createHomeDraft: (...a: unknown[]) => mockCreateHomeDraft(...a),
    saveDraft: (...a: unknown[]) => mockSaveDraft(...a),
  }
})

import { createHomeAction, saveDraftAction } from '../src/app/editor/actions.ts'
import { SimpleMode } from '../src/app/editor/simple-mode.tsx'
import { describeMobileSaveState } from '../src/editor/mobile-simple.ts'

const defaults = (type: string): Record<string, unknown> => structuredClone((coreRegistry.get(type)?.defaults ?? {}) as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })
const samplePage: PageData = {
  root: { props: { title: 'Home' } },
  content: [block('Hero', 'hero-1', { headline: '12W 防眩筒灯，一周出样' }), block('InquiryForm', 'form-1')],
} as unknown as PageData

describe('FU-C3-PUCK-B-LOCALE: Server Actions 语言校验与 23505 映射', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequireSession.mockResolvedValue({ tenantId: 't-1', userId: 'u-1' })
    mockGetDb.mockResolvedValue({ fake: true })
    mockGetLocale.mockResolvedValue('zh-CN')
  })

  it('saveDraftAction 拒绝非法 locale，不静默回退到 zh-CN', async () => {
    for (const bad of ['xx-ZZ', '', null, 123]) {
      const res = await saveDraftAction('page-1', bad, 1, samplePage)
      expect(res).toEqual({ ok: false, issues: ['invalid input'] })
    }
    expect(mockGetDb).not.toHaveBeenCalled()
    expect(mockSaveDraft).not.toHaveBeenCalled()
  })

  it('saveDraftAction 透传合法的站点语言码（如 fr）给 loadHomeDraft 与 saveDraft', async () => {
    mockLoadHomeDraft.mockResolvedValue({
      status: 'ok',
      pageId: 'page-1',
      siteId: 'site-1',
      route: '/',
      draftVersion: 1,
      page: null,
      factBindings: [],
      factValues: {},
    })
    mockSaveDraft.mockResolvedValue({ ok: true, draftVersion: 2 })

    const res = await saveDraftAction('page-1', 'fr', 1, samplePage)
    expect(res).toEqual({ ok: true, draftVersion: 2 })
    expect(mockLoadHomeDraft).toHaveBeenCalledWith({ fake: true }, { tenantId: 't-1', userId: 'u-1' }, 'fr')
    expect(mockSaveDraft).toHaveBeenCalledWith(
      { fake: true },
      { tenantId: 't-1', userId: 'u-1' },
      expect.objectContaining({ pageId: 'page-1', locale: 'fr', baseVersion: 1, requiredBlockIds: [] }),
    )
  })

  it('createHomeAction 拒绝不在内置演示模板范围的语言（如 fr），不静默建 zh-CN', async () => {
    for (const bad of ['fr', 'bad', null, undefined]) {
      const res = await createHomeAction('site-1', bad)
      expect(res).toEqual({ ok: false, message: 'invalid input' })
    }
    expect(mockGetDb).not.toHaveBeenCalled()
    expect(mockCreateHomeDraft).not.toHaveBeenCalled()
  })

  it('createHomeAction 将 23505 与 AppError(conflict) 均映射为本地化 homeExists 提示', async () => {
    mockLoadHomeDraft.mockResolvedValue({ status: 'no_page', siteId: 'site-1' })
    mockCreateHomeDraft.mockRejectedValueOnce({ code: '23505' })
    expect(await createHomeAction('site-1', 'en')).toEqual({ ok: false, message: MESSAGES['zh-CN'].editor.homeExists })

    mockCreateHomeDraft.mockRejectedValueOnce(new AppError('conflict', 'duplicate home'))
    expect(await createHomeAction('site-1', 'zh-CN')).toEqual({ ok: false, message: MESSAGES['zh-CN'].editor.homeExists })
  })
})

describe('FU-C3-PUCK-B-LOCALE: 移动端保存状态反馈（Figma 2279:154135 & 237:52170）', () => {
  it('describeMobileSaveState 对 saving/saved/conflict/error 给出正确的双语文案与 ARIA 级别', () => {
    const savingZh = describeMobileSaveState({ kind: 'saving' }, 'zh-CN')
    expect(savingZh.badge).toBe('保存中')
    expect(savingZh.title).toContain('正在保存')
    expect(savingZh.role).toBe('status')
    expect(savingZh.live).toBe('off')

    const savedZh = describeMobileSaveState({ kind: 'saved', version: 3, savedAt: '14:20' }, 'zh-CN')
    expect(savedZh.badge).toBe('已保存')
    expect(savedZh.title).toContain('已保存')
    expect(savedZh.hint).toContain('14:20')
    expect(savedZh.role).toBe('status')
    expect(savedZh.live).toBe('polite')

    const conflictEn = describeMobileSaveState({ kind: 'conflict', version: 4 }, 'en')
    expect(conflictEn.role).toBe('alert')
    expect(conflictEn.live).toBe('assertive')
    expect(conflictEn.hint).toContain('4')
  })

  it('SimpleMode 在 saving 与 saved 状态下渲染 Figma 2279:154135 / 237:52170 保存状态卡片，且不传 saveStatus 时向后兼容', () => {
    const renderMode = (saveStatus?: Parameters<typeof describeMobileSaveState>[0]) =>
      renderToStaticMarkup(
        h(
          NextIntlClientProvider,
          { locale: 'zh-CN', timeZone: 'UTC', messages: MESSAGES['zh-CN'] } as unknown as Parameters<typeof NextIntlClientProvider>[0],
          h(SimpleMode, {
            page: samplePage,
            locale: 'zh-CN',
            requiredBlockIds: ['form-1'],
            onChange: () => {},
            saveStatus,
          }),
        ),
      )

    const savingHtml = renderMode({ kind: 'saving' })
    expect(savingHtml).toContain('正在保存')
    expect(savingHtml).toContain('保存中')
    expect(savingHtml).toContain('2 秒')
    expect(savingHtml).toContain('noindex')

    const savedHtml = renderMode({ kind: 'saved', version: 2, savedAt: '09:30' })
    expect(savedHtml).toContain('草稿已保存')
    expect(savedHtml).toContain('已保存')
    expect(savedHtml).toContain('09:30')
    expect(savedHtml).toContain('role="status"')

    const idleHtml = renderMode(undefined)
    expect(idleHtml).toContain('页面区块')
    expect(idleHtml).not.toContain('正在保存')
  })
})
