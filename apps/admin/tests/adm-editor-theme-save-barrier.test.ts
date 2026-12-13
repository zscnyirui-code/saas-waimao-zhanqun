// @vitest-environment happy-dom
// C3-11：真实受控 ThemePanel + 原样式合并、预览和对比度。仅模拟操作的返回时序，
// 不连接站点或数据库。虚拟时钟区分 200ms 去抖、在途校验、后续编辑和显式保存。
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
function field() {
  const el = host.querySelector('#theme-color-primary')?.parentElement?.querySelector<HTMLInputElement>('input[type=text]')
  if (!el) throw Error('Missing primary hex input')
  return el
}
async function mount(canEdit = true) {
  load.mockResolvedValueOnce({ ...view(override(original)), persisted: true, siteId, updatedAt: revision, canEdit })
  const children = h(ControlledPanel)
  await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children })))
  const panel = host.querySelector('details')
  if (!panel) throw Error('Missing theme panel')
  panel.open = true
  expect(load).toHaveBeenCalledTimes(1)
  expect(field().value).toBe(original)
  if (canEdit) expect(button(words.themeSave).disabled).toBe(true)
}
async function type(value: string) {
  const input = field()
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing setter')
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(field().value).toBe(value)
}
async function advance(ms = 200) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
async function blocked() {
  const trigger = button(words.themeSave)
  await act(async () => trigger.click())
  expect(save).not.toHaveBeenCalled()
  expect(trigger.disabled).toBe(true)
}
async function submit(expected: ThemeOverrides, base = revision) {
  expect(save).not.toHaveBeenCalled()
  const trigger = button(words.themeSave)
  expect(trigger.disabled).toBe(false)
  await act(async () => trigger.click())
  expect(save.mock.calls).toStrictEqual([[siteId, expected, base]])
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
it('去抖中提前点保存不会写入已加载的旧颜色；最后输入通过后只在手动点击时发一次', async () => {
  await mount()
  await type(first)
  await advance(120)
  await type(latest)
  await advance(199)
  expect(edit).not.toHaveBeenCalled()
  await blocked()
  await advance(1)
  expect(edit.mock.calls).toStrictEqual([[override(original), override(latest)]])
  await submit(override(latest))
  expect(host.textContent).toContain(words.themeSaved)
})
it('校验尚未返回时的点击不能排队为稍后的自动保存', async () => {
  await mount()
  const settle = deferEdit()
  await type(first)
  await advance()
  expect(edit).toHaveBeenCalledTimes(1)
  await blocked()
  await settle(view(override(first)))
  await submit(override(first))
})
it.each([latest, '#ab', first])('旧响应不能冲掉同一颜色的新草稿 %s 或提前放行', async (next) => {
  await mount()
  const settle = deferEdit()
  await type(first)
  await advance()
  expect(edit).toHaveBeenCalledTimes(1)
  if (next === first) await type(latest)
  await type(next)
  await settle(view(override(first)))
  expect(field().value).toBe(next)
  await blocked()
  if (next === '#ab') {
    expect(field().getAttribute('aria-invalid')).toBe('true')
    await type(latest)
  }
  await advance()
  const accepted = next === '#ab' ? latest : next
  expect(field().value).toBe(accepted)
  await submit(override(accepted))
})
it('已有有效未存颜色时继续输入不完整的值，不能保存上一个有效值', async () => {
  await mount()
  await type(first)
  await advance()
  await type('#bad')
  await advance()
  expect(field().getAttribute('aria-invalid')).toBe('true')
  await blocked()
})
it('校验服务拒绝不能把之前的颜色当作当前输入保存；修正并校验成功后可以保存', async () => {
  await mount()
  await type(first)
  await advance()
  edit.mockResolvedValueOnce({ ok: false, issues: ['fixture validation'] })
  await type(latest)
  await advance()
  expect(host.querySelector('[role=alert]')?.textContent).toContain('fixture validation')
  await blocked()
  await type('#113355')
  await advance()
  await submit(override('#113355'))
})
it('恢复单项默认色后，不把已清除的草稿当作待校验输入，显式保存删除覆盖项', async () => {
  await mount()
  await type('#bad')
  const reset = field().parentElement?.querySelector('button')
  if (!reset) throw Error('Missing reset')
  await act(async () => reset.click())
  expect(edit.mock.calls).toStrictEqual([[override(original), { color: { primary: null } }]])
  expect(field().getAttribute('aria-invalid')).not.toBe('true')
  await submit({})
})
it('通过格式校验但对比度不合格仍禁止保存', async () => {
  await mount()
  await type('#ffffff')
  await advance()
  expect(host.textContent).toContain(words.themeContrastWarn)
  await blocked()
})
it('只读角色没有保存入口，也不触发保存', async () => {
  await mount(false)
  expect(host.textContent).toContain(words.themeReadOnly)
  expect(Array.from(host.querySelectorAll('button'), (el) => el.textContent)).not.toContain(words.themeSave)
  expect(save).not.toHaveBeenCalled()
})
it('版本冲突不覆盖、不自动重放；手动重读后使用新版本', async () => {
  await mount()
  await type(latest)
  await advance()
  save.mockResolvedValueOnce({ ok: false, conflict: true, currentUpdatedAt: nextRevision })
  await submit(override(latest))
  expect(host.textContent).toContain(words.themeConflict)
  expect(button(words.themeSave).disabled).toBe(true)
  await advance(1000)
  expect(save).toHaveBeenCalledTimes(1)
  load.mockResolvedValueOnce({ ...view(override(first)), persisted: true, siteId, updatedAt: nextRevision, canEdit: true })
  await act(async () => button(words.themeReload).click())
  expect(load).toHaveBeenCalledTimes(2)
  expect(field().value).toBe(first)
  expect(save).toHaveBeenCalledTimes(1)
  save.mockClear()
  await type(latest)
  await advance()
  await submit(override(latest), nextRevision)
})
it('一次保存失败不自动重试，也不显示已保存', async () => {
  await mount()
  await type(first)
  await advance()
  save.mockResolvedValueOnce({ ok: false, issues: ['fixture failed'] })
  await submit(override(first))
  await advance(1000)
  expect(save).toHaveBeenCalledTimes(1)
  expect(host.textContent).not.toContain(words.themeSaved)
  expect(host.querySelector('[role=alert]')?.textContent).toContain('fixture failed')
})
