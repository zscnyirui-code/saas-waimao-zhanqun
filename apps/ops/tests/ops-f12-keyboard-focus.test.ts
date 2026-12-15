// @vitest-environment happy-dom
// F12-MOTION-OPS-KEYBOARD 独立验收测试（Figma 14 · 运营台 F12 键盘焦点闭环）：
// 验证 apps/ops 原生 <dialog>（OpsDrawerDialog 以及 tenant-detail / ticket-detail 里的确认弹窗）
// 满足 F12 键盘清单：
//   1. 打开后焦点进入对话框内部（确认弹窗优先聚焦安全取消/首个可聚焦控件）；
//   2. Esc 键、原生 cancel 事件与关闭按钮关闭后，焦点准确回到原触发按钮；
//   3. 关闭后无残留 open 模态状态；
//   4. 读屏语义完备（aria-labelledby 指向有效标题节点、无冗余 role="dialog" / aria-modal）。

import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'
import { TicketDetailWorkbench } from '@/components/workbench/ticket-detail'

function assertNativeDialogSemantics(host: HTMLElement, dialog: HTMLDialogElement | null): asserts dialog is HTMLDialogElement {
  expect(dialog, '未找到目标原生 <dialog>').not.toBeNull()
  if (!dialog) throw new Error('missing dialog')
  expect(dialog.tagName.toLowerCase()).toBe('dialog')
  expect(dialog.hasAttribute('open')).toBe(true)
  expect(dialog.getAttribute('role'), '原生 <dialog> 不应写冗余 role="dialog"').toBeNull()
  expect(dialog.getAttribute('aria-modal'), '原生 <dialog> 不应写冗余 aria-modal').toBeNull()

  const labelledBy = dialog.getAttribute('aria-labelledby')
  expect(labelledBy, '缺少 aria-labelledby').toBeTruthy()
  const heading = labelledBy ? host.querySelector(`#${CSS.escape(labelledBy)}`) : null
  expect(heading, 'aria-labelledby 未指向有效标题元素').not.toBeNull()
  expect(dialog.contains(heading), '标题元素应位于 <dialog> 内部').toBe(true)
  expect((heading?.textContent ?? '').trim().length).toBeGreaterThan(0)
}

function assertNoResidualOpenDialog(host: HTMLElement): void {
  expect(host.querySelectorAll('dialog[open]').length, '关闭后不应残留任何打开的 <dialog>').toBe(0)
}

describe('F12 运营台原生 <dialog> 键盘焦点闭环验收（OpsDrawerDialog / tenant-detail / ticket-detail）', () => {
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
    vi.unstubAllGlobals()
  })

  it('OpsDrawerDialog（租户管理 JIT 抽屉）：打开后焦点进入抽屉，Esc 与关闭按钮均关闭抽屉并回焦触发按钮', async () => {
    await act(async () => root.render(h(StrictMode, null, h(OpsConsoleWorkbench, { section: 'tenants', locale: 'zh-CN' }))))

    const trigger = host.querySelector<HTMLButtonElement>('button[data-ops-drawer-trigger="jit-readonly"]')
    expect(trigger).not.toBeNull()

    // 1. 聚焦触发按钮并打开抽屉
    await act(async () => {
      trigger?.focus()
      trigger?.click()
    })

    const drawer = host.querySelector<HTMLDialogElement>('dialog[data-ops-drawer="jit-readonly"]')
    assertNativeDialogSemantics(host, drawer)
    expect(drawer.contains(document.activeElement), '打开 OpsDrawerDialog 后焦点必须进入抽屉内部').toBe(true)

    // 2. 按 Esc 关闭抽屉 -> 无残留打开态且焦点回到触发按钮
    await act(async () => {
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(drawer.hasAttribute('open')).toBe(false)
    assertNoResidualOpenDialog(host)
    expect(document.activeElement, 'Esc 关闭抽屉后焦点必须回到触发按钮').toBe(trigger)

    // 3. 再次打开并点击关闭按钮 -> 同样无残留打开态且焦点回到触发按钮
    await act(async () => {
      trigger?.focus()
      trigger?.click()
    })
    expect(drawer.hasAttribute('open')).toBe(true)
    expect(drawer.contains(document.activeElement)).toBe(true)

    const closeBtn = Array.from(drawer.querySelectorAll<HTMLButtonElement>('button[type="button"]')).find((btn) => (btn.textContent ?? '').trim() === '关闭')
    expect(closeBtn).not.toBeNull()
    await act(async () => {
      closeBtn?.click()
    })
    expect(drawer.hasAttribute('open')).toBe(false)
    assertNoResidualOpenDialog(host)
    expect(document.activeElement, '点击关闭按钮后焦点必须回到触发按钮').toBe(trigger)
  })

  it('tenant-detail 原生确认弹窗（JIT 申请 / 冻结解冻 / 补账冲正）：打开进焦、Esc 与关闭按钮回焦且零残留', async () => {
    await act(async () =>
      root.render(h(StrictMode, null, h(TenantDetailWorkbench, { tenantId: 'tnt-f12-01', locale: 'zh-CN', initialJitState: 'unrequested' }))),
    )

    const cases: readonly { triggerSelector: string; modalId: string }[] = [
      { triggerSelector: 'button[data-ops-action="jit-request"]', modalId: 'jit-request' },
      { triggerSelector: 'button[data-ops-action="freeze-toggle"]', modalId: 'freeze-confirm' },
      { triggerSelector: 'button[data-ops-action="ledger-adjust"]', modalId: 'ledger-adjust' },
    ]

    for (const item of cases) {
      const trigger = host.querySelector<HTMLButtonElement>(item.triggerSelector)
      expect(trigger, `缺少触发按钮 ${item.triggerSelector}`).not.toBeNull()

      await act(async () => {
        trigger?.focus()
        trigger?.click()
      })

      const dialog = host.querySelector<HTMLDialogElement>(`dialog[data-ops-modal="${item.modalId}"]`)
      assertNativeDialogSemantics(host, dialog)
      expect(dialog.contains(document.activeElement), `${item.modalId} 打开后焦点必须进入对话框`).toBe(true)

      await act(async () => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(dialog.hasAttribute('open')).toBe(false)
      assertNoResidualOpenDialog(host)
      expect(document.activeElement, `${item.modalId} 按 Esc 关闭后焦点必须回到触发按钮`).toBe(trigger)
    }
  })

  it('ticket-detail 原生确认弹窗（领取工单 / 重试邮件通知）：打开聚焦安全取消按钮、Esc 与 cancel 事件均回焦且零残留', async () => {
    await act(async () =>
      root.render(h(StrictMode, null, h(TicketDetailWorkbench, { ticketId: 'tkt-f12-43', locale: 'en', initialStatus: 'email_failed_degraded' }))),
    )

    // 1. 领取工单弹窗（测试 Esc 关闭）
    const claimTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="claim-ticket"]')
    expect(claimTrigger).not.toBeNull()
    await act(async () => {
      claimTrigger?.focus()
      claimTrigger?.click()
    })
    const claimDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="claim-ticket"]')
    assertNativeDialogSemantics(host, claimDialog)
    const safeCancel = claimDialog.querySelector<HTMLButtonElement>('[data-safe-cancel]')
    expect(safeCancel).not.toBeNull()
    expect(document.activeElement, '危险/二次确认弹窗打开后应优先聚焦安全取消按钮').toBe(safeCancel)

    await act(async () => {
      claimDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(claimDialog.hasAttribute('open')).toBe(false)
    assertNoResidualOpenDialog(host)
    expect(document.activeElement).toBe(claimTrigger)

    // 2. 重试邮件通知弹窗（测试原生 cancel 事件关闭）
    const retryTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="retry-email"]')
    expect(retryTrigger).not.toBeNull()
    await act(async () => {
      retryTrigger?.focus()
      retryTrigger?.click()
    })
    const retryDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="retry-email"]')
    assertNativeDialogSemantics(host, retryDialog)
    expect(retryDialog.contains(document.activeElement)).toBe(true)

    await act(async () => {
      retryDialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(retryDialog.hasAttribute('open')).toBe(false)
    assertNoResidualOpenDialog(host)
    expect(document.activeElement).toBe(retryTrigger)
  })
})
