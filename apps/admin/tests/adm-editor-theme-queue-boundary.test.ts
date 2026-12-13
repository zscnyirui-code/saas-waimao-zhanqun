// @vitest-environment happy-dom
// C3-11：恢复全部、冲突重读都是旧预览队列的边界。只在本地模拟时序，
// 用真实合并、默认值和预览验证最终面板及下一次显式保存，绝不写入站点。
import { MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { loadThemeAction, saveThemeAction, ThemeEditActionResult, themeEditAction } from '@/app/editor/actions'
import { ThemePanel } from '@/app/editor/theme-panel'
import { applyThemeEdit, themePreview } from '@/editor/theme-edit'

const { load, edit, save } = vi.hoisted(() => ({
  load: vi.fn<typeof loadThemeAction>(),
  edit: vi.fn<typeof themeEditAction>(),
  save: vi.fn<typeof saveThemeAction>(),
}))
vi.mock('@/app/editor/actions', () => ({ loadThemeAction: load, themeEditAction: edit, saveThemeAction: save }))

const siteId = 'c3110004-0000-4000-8000-000000000001'
const revision = '2026-12-10T11:12:13.654321Z',
  nextRevision = '2026-12-10T11:12:14.654321Z'
const original = '#133457',
  first = '#145339',
  latest = '#452184'
const override = (primary: string) => ({ color: { primary } })
const words = MESSAGES.en.editor
const network = vi.fn(() => {
  throw Error('Unexpected request')
})
function view(overrides: ThemeOverrides) {
  const base = BUILTIN_THEMES[0]
  if (!base) throw Error('Missing fixture theme')
  const { tokens, contrast } = themePreview(base.tokens, overrides)
  return { ok: true as const, overrides, colors: tokens.color, fonts: tokens.font, contrast, themeId: base.id }
}
function ControlledPanel() {
  const [overrides, setOverrides] = useState<ThemeOverrides>({})
  return h(ThemePanel, { overrides, onChange: setOverrides })
}
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  network.mockClear()
  vi.stubGlobal('fetch', network)
  load.mockReset()
  edit.mockReset().mockImplementation(async (current, patch) => {
    const updated = applyThemeEdit(current as ThemeOverrides, patch)
    return updated.ok ? view(updated.overrides) : updated
  })
  save.mockReset().mockImplementation(async (_, values) => ({ ...view(values as ThemeOverrides), updatedAt: nextRevision }))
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
})
function button(label: string) {
  const el = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)
  if (!el) throw Error('Missing ' + label)
  return el
}
function field(key = 'primary') {
  const el = host.querySelector('#theme-color-' + key)?.parentElement?.querySelector<HTMLInputElement>('input[type=text]')
  if (!el) throw Error('Missing color input')
  return el
}
async function mount() {
  load.mockResolvedValueOnce({ ...view(override(original)), persisted: true, siteId, updatedAt: revision, canEdit: true })
  const children = h(ControlledPanel)
  await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children })))
  const panel = host.querySelector('details')
  if (!panel) throw Error('Missing theme panel')
  panel.open = true
  expect(load).toHaveBeenCalledTimes(1)
  expect(field().value).toBe(original)
  expect(button(words.themeSave).disabled).toBe(true)
}
async function type(key: string, value: string) {
  const input = field(key)
  expect(input.matches(':disabled')).toBe(false)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing setter')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(field(key).value).toBe(value)
}
async function advance(ms = 200) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
async function submit(expected: ThemeOverrides) {
  expect(save).not.toHaveBeenCalled()
  const trigger = button(words.themeSave)
  expect(trigger.disabled).toBe(false)
  await act(async () => trigger.click())
  expect(save.mock.calls).toStrictEqual([[siteId, expected, revision]])
}
function deferEdit() {
  let finish!: (result: ThemeEditActionResult) => void
  edit.mockReturnValueOnce(
    new Promise<ThemeEditActionResult>((resolve) => {
      finish = resolve
    }),
  )
  return async (result: ThemeEditActionResult) => act(async () => finish(result))
}

const accent = '#115287'
async function clickWhenAvailable(label: string, finishPreview: () => Promise<void>) {
  // 校验期间允许暂禁；可点时直接操作，故意让旧预览随后完成。两种策略结果应一致。
  const wait = button(label).disabled
  if (wait) await finishPreview()
  expect(button(label).disabled).toBe(false)
  await act(async () => button(label).click())
  if (!wait) await finishPreview()
  await advance(500)
}
async function pendingAccent(primary: string) {
  const settle = deferEdit()
  await type('accent', accent)
  await advance()
  expect(edit).toHaveBeenLastCalledWith(override(primary), { color: { accent } })
  return async () => {
    await settle(view({ color: { primary, accent } }))
  }
}
it('已有主色时增加强调色，恢复全部不能被稍后返回的强调色预览抵消', async () => {
  await mount()
  const finish = await pendingAccent(original)
  await clickWhenAvailable(words.themeResetAll, finish)
  expect(field().value).toBe(view({}).colors.primary)
  expect(field('accent').value).toBe(view({}).colors.accent)
  await submit({})
})
it.each(['#ab', accent])('未发校验的输入 %s 仍可全部恢复，不会遗留延迟预览', async (raw) => {
  await mount()
  await type('accent', raw)
  await advance(100)
  expect(edit).not.toHaveBeenCalled()
  expect(button(words.themeResetAll).disabled).toBe(false)
  await act(async () => button(words.themeResetAll).click())
  await advance(500)
  expect(field('accent').getAttribute('aria-invalid')).not.toBe('true')
  expect(field('accent').value).toBe(view({}).colors.accent)
  await submit({})
})
it.each(['在途', '尚未发出'])('版本冲突后重新读取，之前%s的预览不得覆盖新快照或进入下次保存', async (stage) => {
  await mount()
  await type('primary', first)
  await advance()
  save.mockResolvedValueOnce({ ok: false, conflict: true, currentUpdatedAt: nextRevision })
  await submit(override(first))
  expect(host.textContent).toContain(words.themeConflict)
  load.mockResolvedValueOnce({ ...view(override(latest)), persisted: true, siteId, updatedAt: nextRevision, canEdit: true })
  if (stage === '在途') {
    const finish = await pendingAccent(first)
    await clickWhenAvailable(words.themeReload, finish)
  } else {
    await type('accent', accent)
    await advance(100)
    expect(edit).toHaveBeenCalledTimes(1)
    await clickWhenAvailable(words.themeReload, async () => advance())
  }
  expect(load).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenCalledTimes(1)
  expect(field().value).toBe(latest)
  expect(field('accent').value).toBe(view({}).colors.accent)
  expect(button(words.themeSave).disabled).toBe(true)
  expect(host.textContent).not.toContain(words.themeConflict)
  await type('primary', original)
  await advance()
  expect(save).toHaveBeenCalledTimes(1)
  expect(button(words.themeSave).disabled).toBe(false)
  await act(async () => button(words.themeSave).click())
  expect(save.mock.calls).toStrictEqual([
    [siteId, override(first), revision],
    [siteId, override(original), nextRevision],
  ])
})
