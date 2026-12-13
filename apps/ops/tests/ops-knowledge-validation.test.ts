// @vitest-environment happy-dom
// O42：实际运营工作台和新建条目抽屉，仅验证未接接口的本地反馈。
// 合成占位文字，拦截网络，使用可取消事件验证表单不会触发浏览器原生提交。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/components/messages/en.json'
import zh from '@/components/messages/zh-CN.json'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'

const name = '  Sample label  '
const source = '  Sample reference  '
const network = vi.fn<typeof fetch>()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(sessionStorage.length).toBe(0)
  expect(localStorage.length).toBe(0)
})
function get<T extends HTMLElement>(parent: ParentNode, selector: string): T {
  const element = parent.querySelector<T>(selector)
  if (!element) throw Error('Missing ' + selector)
  return element
}
async function edit(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!set) throw Error('Missing native setter')
  input.focus()
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe(value)
}

for (const locale of ['zh-CN', 'en'] as const) {
  const wb = locale === 'en' ? en.workbench : zh.workbench
  const copy = wb.knowledge.drawer
  async function open() {
    await act(async () => root.render(h(StrictMode, null, h(OpsConsoleWorkbench, { section: 'knowledge', locale }))))
    const trigger = get<HTMLButtonElement>(host, '[data-ops-drawer-trigger="knowledge-new-entry"]')
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    await act(async () => trigger.click())
    const dialog = get<HTMLDialogElement>(host, 'dialog[data-ops-drawer="knowledge-new-entry"][open]')
    const form = get<HTMLFormElement>(dialog, 'form')
    function input(label: string) {
      const id = Array.from(form.querySelectorAll('label')).find((el) => el.textContent === label)?.htmlFor
      const control = Array.from(form.querySelectorAll('input')).find((el) => el.id === id)
      if (!id || !control) throw Error('Missing field: ' + label)
      expect(control.required).toBe(true)
      return control
    }
    const title = input(copy.entryLabel)
    const ref = input(copy.sourceLabel)
    const cycle = get<HTMLSelectElement>(form, 'select')
    expect(cycle.value).toBe('180d')
    expect(Array.from(cycle.options, (option) => option.value)).toEqual(['90d', '180d', '365d'])
    const button = get<HTMLButtonElement>(form, 'button[type="submit"]')
    expect(button.textContent).toBe(copy.submitButton)
    const check = async () => {
      button.focus()
      expect(document.activeElement).toBe(button)
      expect(button.disabled).toBe(false)
      const event = new Event('submit', { bubbles: true, cancelable: true })
      await act(async () => {
        form.dispatchEvent(event)
      })
      expect(event.defaultPrevented).toBe(true)
      expect(dialog.open).toBe(true)
    }
    const error = () => form.querySelector('[role=alert]')
    const result = () => form.querySelector('[role=status]')?.textContent
    const neutral = () => {
      expect(error()).toBeNull()
      expect(form.textContent).not.toContain(wb.common.pendingSubmitNotice)
    }
    const valid = () => {
      expect(error()).toBeNull()
      expect(result()).toContain(wb.common.pendingSubmitNotice)
    }
    const invalid = () => {
      expect(error()?.textContent?.trim()).toBeTruthy()
      expect(form.textContent).not.toContain(wb.common.pendingSubmitNotice)
    }
    neutral()
    return { title, ref, check, neutral, valid, invalid, form, trigger }
  }
  it(locale + '：仅两项去空白后都有文字且明确校验才提示接口未接入，不清除输入', async () => {
    const { title, ref, neutral, check, valid } = await open()
    await edit(title, name)
    await edit(ref, source)
    neutral()
    await check()
    valid()
    expect([title.value, ref.value]).toEqual([name, source])
  })
  it.each(['', '   '])(locale + '：校验后把来源改为空值 %j，撤销原通过提示，再次校验仍拒绝', async (value) => {
    const { title, ref, check, valid, invalid, form } = await open()
    await edit(title, name)
    await edit(ref, source)
    await check()
    valid()
    await edit(ref, value)
    expect(form.textContent).not.toContain(wb.common.pendingSubmitNotice)
    expect(title.value).toBe(name)
    await check()
    invalid()
  })
  it.each(['title', 'source'] as const)(locale + '：校验后修订 %s 仍非空，须再次显式校验，改回也不恢复旧通过提示', async (which) => {
    const { title, ref, check, valid, neutral } = await open()
    await edit(title, name)
    await edit(ref, source)
    await check()
    valid()
    const target = which === 'title' ? title : ref
    const previous = target.value
    await edit(target, 'Sample revised')
    neutral()
    await edit(target, previous)
    neutral()
    await check()
    valid()
  })
  it.each(['title', 'source'] as const)(locale + '：补上 %s 后另一项仍缺则继续提示，两项均有效后不再留旧错误，不自动通过', async (first) => {
    const { title, ref, check, invalid, neutral, valid } = await open()
    await edit(title, '  ')
    await edit(ref, '   ')
    await check()
    invalid()
    if (first === 'title') await edit(title, name)
    else await edit(ref, source)
    invalid()
    if (first === 'title') await edit(ref, source)
    else await edit(title, name)
    neutral()
    await check()
    valid()
  })
  it(locale + '：取消再打开不重放旧通过提示，仍是原本地表单', async () => {
    const { title, ref, check, valid, form, trigger } = await open()
    await edit(title, name)
    await edit(ref, source)
    await check()
    valid()
    const cancel = get<HTMLButtonElement>(form, 'button[type=button]')
    expect(cancel.textContent).toBe(wb.common.cancel)
    await act(async () => cancel.click())
    await act(async () => trigger.click())
    const reopened = get<HTMLFormElement>(host, 'dialog[open] form')
    expect(reopened.textContent).not.toContain(wb.common.pendingSubmitNotice)
    expect(reopened.querySelector('[role=alert]')).toBeNull()
  })
}
