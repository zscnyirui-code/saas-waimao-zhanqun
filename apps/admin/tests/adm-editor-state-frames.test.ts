// @vitest-environment happy-dom
// ADM-EDITOR-STATE-FRAMES（P1-5 编辑器部分，对齐 Figma 116:254 站点交付 editConflict 237:52226 / mobSaved 237:52170 / editSave 237:52328）：
// 挂载实际 EditorClient + SimpleMode 与实际 AiPanel，状态全部由保存动作与版本对比的真实返回驱动；
// 只用内存合成页面与预制返回值，不发起任何真实保存、模型、预览、发布或外部请求。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProposeResult, SaveActionResult } from '@/app/editor/actions'
import { AiPanel } from '@/app/editor/ai-panel'
import { EditorClient } from '@/app/editor/editor-client'
import { toPuckData } from '@/editor/puck-data'

const { save, preview, publish, propose } = vi.hoisted(() => ({ save: vi.fn(), preview: vi.fn(), publish: vi.fn(), propose: vi.fn() }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: save, previewAction: preview, publishAction: publish, aiProposeAction: propose }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

const lifecycle = vi.hoisted(() => ({
  acquireLockAction: vi.fn(),
  releaseLockAction: vi.fn(),
  renewLockAction: vi.fn(),
  lockStatusAction: vi.fn(),
  versionHistoryAction: vi.fn(),
  listPagesAction: vi.fn(),
  restoreVersionAction: vi.fn(),
  versionDiffAction: vi.fn(),
  createPageAction: vi.fn(),
  duplicatePageAction: vi.fn(),
  deletePageAction: vi.fn(),
  renamePageRouteAction: vi.fn(),
}))
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)

const pageId = 'aabbccdd-1010-4020-8030-abcdef012345'
const A = 'A · First heading'
const B = 'B · Later heading'
function page(title: string): PageData {
  return {
    root: { props: { title: 'Synthetic page' } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'inquiry',
          title,
          extraFields: ['phone'],
          submitLabel: 'Request a quote',
          consentText: 'Reply to this request.',
          successMessage: 'Thank you.',
        },
      },
    ],
  }
}

let host: HTMLDivElement
let root: Root
const network = vi.fn<typeof fetch>()
beforeEach(() => {
  const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  display.happyDOM.setViewport({ width: 390, height: 844 })
  vi.useFakeTimers()
  vi.clearAllMocks()
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: true,
    holderUserId: 'fixture',
    holderName: 'Fixture',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.versionHistoryAction.mockResolvedValue({
    ok: true,
    currentDraftVersion: 22,
    versions: [
      { version: 22, authorType: 'USER', createdAt: '2026-12-13T10:42:00.000Z' },
      { version: 17, authorType: 'USER', createdAt: '2026-12-13T09:00:00.000Z' },
    ],
    nextBefore: null,
  })
  lifecycle.listPagesAction.mockResolvedValue({ ok: true, pages: [] })
  save.mockReset()
  network.mockReset().mockRejectedValue(new Error('Unexpected request'))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(preview).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
  for (const op of [
    lifecycle.restoreVersionAction,
    lifecycle.createPageAction,
    lifecycle.deletePageAction,
    lifecycle.duplicatePageAction,
    lifecycle.renamePageRouteAction,
  ])
    expect(op).not.toHaveBeenCalled()
})

function buttons() {
  return Array.from(host.querySelectorAll('button'))
}
function control(label: string, scope: ParentNode = host) {
  const button = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
  if (!button)
    throw Error(
      `Missing button: ${label} (have: ${buttons()
        .map((b) => b.textContent?.trim())
        .join(' | ')})`,
    )
  return button
}
async function click(label: string, scope: ParentNode = host) {
  const button = control(label, scope)
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
}
function titleInput() {
  const field = host.querySelector('#f-inquiry-title')
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw Error('Missing editable form title')
  return field
}
async function edit(title: string) {
  const field = titleInput()
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!set) throw Error('Missing native setter')
  await act(async () => {
    set.call(field, title)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(titleInput().value).toBe(title)
}
async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
async function start(locale: EnabledAdminLocale) {
  const messages = MESSAGES[locale]
  const t = createTranslator({ locale, messages, namespace: 'editor' })
  const children = h(EditorClient, { locale, initialPage: page('Original'), requiredBlockIds: ['inquiry'], persisted: { pageId, draftVersion: 17 } })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children })))
  await elapse(0)
  await click(t('editText'))
  await edit(A)
  return t
}
function conflictCard() {
  return host.querySelector<HTMLElement>('[data-edit-conflict]')
}

const COPY = {
  'zh-CN': {
    conflictTitle: '保存前发现更新的草稿',
    yours: '你的草稿',
    latest: '最新草稿',
    compare: '只读比较两个版本',
    reopen: '打开最新版本',
    member: '成员',
    applied: '已应用到草稿',
    savedTitle: '草稿已保存',
  },
  en: {
    conflictTitle: 'A newer draft was found before saving',
    yours: 'Your draft',
    latest: 'Latest draft',
    compare: 'Compare versions (read-only)',
    reopen: 'Open latest version',
    member: 'team member',
    applied: 'Applied to draft',
    savedTitle: 'Draft saved',
  },
} as const

describe('editConflict：保存遇到更新版本时展示只读对比与打开最新版本', () => {
  it.each(['zh-CN', 'en'] as const)('%s：手动保存返回冲突 → 冲突卡片列出两边版本，比较走真实版本对比，成功保存后卡片消失', async (locale) => {
    const t = await start(locale)
    const c = COPY[locale]
    expect(conflictCard()).toBeNull()
    save.mockResolvedValueOnce({ ok: false, conflict: true, currentVersion: 22 } satisfies SaveActionResult)
    await click(t('saveDraft'))
    const card = conflictCard()
    expect(card, '冲突卡片').not.toBeNull()
    if (!card) return
    const heading = card.querySelector('h2, h3')
    expect(heading?.textContent).toBe(c.conflictTitle)
    expect(card.getAttribute('aria-labelledby')).toBe(heading?.id)
    const text = card.textContent ?? ''
    expect(text).toContain(c.yours)
    expect(text).toContain(c.latest)
    expect(text).toMatch(locale === 'en' ? /v17/ : /第 17 版/)
    expect(text).toMatch(locale === 'en' ? /v22/ : /第 22 版/)
    expect(text).toContain(c.member)
    // 原有的冲突告警保留，卡片不新增第二个告警区域
    expect(Array.from(host.querySelectorAll('[role=alert]'), (el) => el.textContent)).toContain(t('saveConflict', { version: 22 }))
    expect(card.querySelector('[role=alert]')).toBeNull()
    expect(titleInput().value).toBe(A)
    expect(control(c.reopen, card).disabled).toBe(false)

    lifecycle.versionDiffAction.mockResolvedValueOnce({
      ok: true,
      diff: {
        fromVersion: 17,
        toVersion: 22,
        locale,
        addedBlocks: [],
        removedBlocks: [],
        changedBlocks: ['inquiry'],
        rootChanged: false,
        summaryLines: ['Changed block: inquiry'],
      },
    })
    await click(c.compare, card)
    expect(lifecycle.versionDiffAction).toHaveBeenCalledWith(pageId, 17, 22, locale, locale)
    expect(conflictCard()?.textContent).toContain('Changed block: inquiry')

    save.mockResolvedValueOnce({ ok: true, draftVersion: 23 } satisfies SaveActionResult)
    await click(t('saveDraft'))
    expect(conflictCard()).toBeNull()
    expect(titleInput().value).toBe(A)
  })

  it('en：自动保存返回冲突 → 同一冲突卡片按自动保存的基线与服务器版本显示，不自动重试', async () => {
    await start('en')
    save.mockResolvedValueOnce({ ok: false, conflict: true, currentVersion: 26 } satisfies SaveActionResult)
    await elapse(2000)
    await elapse(0)
    const card = conflictCard()
    expect(card).not.toBeNull()
    expect(card?.textContent).toMatch(/v17/)
    expect(card?.textContent).toMatch(/v26/)
    await edit(B)
    await elapse(4500)
    expect(save).toHaveBeenCalledTimes(1)
    expect(conflictCard()).not.toBeNull()
  })
})

describe('mobSaved：手机简易模式的保存反馈由真实自动保存驱动', () => {
  it.each(['zh-CN', 'en'] as const)('%s：自动保存进行中与成功后显示对应状态，再次修改后不再声称已保存', async (locale) => {
    await start(locale)
    let resolve!: (value: SaveActionResult) => void
    save.mockReturnValueOnce(new Promise<SaveActionResult>((ok) => (resolve = ok)))
    expect(host.querySelector('[data-mobile-save-state]')).toBeNull()
    await elapse(2000)
    expect(host.querySelector('[data-mobile-save-state]')?.getAttribute('data-mobile-save-state')).toBe('saving')
    await act(async () => resolve({ ok: true, draftVersion: 18 }))
    const saved = host.querySelector('[data-mobile-save-state="saved"]')
    expect(saved).not.toBeNull()
    expect(saved?.textContent).toContain(COPY[locale].savedTitle)
    await edit(B)
    expect(host.querySelector('[data-mobile-save-state="saved"]')).toBeNull()
  })
})

describe('editSave：AI 修改应用后说明已应用到草稿及应用范围', () => {
  function proposal(title: string): AiProposeResult {
    return {
      ok: true,
      mode: 'sandbox',
      sandbox: true,
      data: toPuckData(page(title)),
      summary: title,
      changed: [{ id: 'inquiry', type: 'InquiryForm', label: 'Inquiry form' }],
      removed: [],
      rootChanged: true,
    }
  }
  it.each(['zh-CN', 'en'] as const)('%s：应用后显示已应用到草稿与修改处数，撤销后卡片消失', async (locale) => {
    vi.useRealTimers()
    const messages = MESSAGES[locale]
    const t = createTranslator({ locale, messages, namespace: 'editor' })
    let data = toPuckData(page(A))
    const onReplace = vi.fn((next) => {
      data = next
      render()
    })
    const render = () => {
      const children = h(AiPanel, { data, locale, onReplace }) as ReactElement
      root.render(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC', children }))
    }
    await act(async () => render())
    const field = host.querySelector('#ai-instruction') as HTMLInputElement
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      set?.call(field, 'Change the headline')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    propose.mockResolvedValueOnce(proposal(B))
    await click(t('aiSubmit'))
    expect(host.querySelector('[data-ai-applied]')).toBeNull()
    await click(t('aiApply'))
    expect(onReplace).toHaveBeenCalledTimes(1)
    const card = host.querySelector<HTMLElement>('[data-ai-applied]')
    expect(card).not.toBeNull()
    expect(card?.querySelector('h3')?.textContent).toBe(COPY[locale].applied)
    expect(card?.textContent).toMatch(locale === 'en' ? /2 changes/ : /2 处修改/)
    expect(card?.querySelector('[role=status],[role=alert]')).toBeNull()
    expect(Array.from(host.querySelectorAll('[role=status]'), (el) => el.textContent)).toContain(t('aiApplied'))
    await click(t('aiUndo'))
    expect(host.querySelector('[data-ai-applied]')).toBeNull()
  })
})
