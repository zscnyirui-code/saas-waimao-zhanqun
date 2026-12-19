// @vitest-environment happy-dom
// UI-OV-05 / ADM-MOBILE-BOTTOM-SHEETS 独立验收测试（J2-03 先锁后测）：
// 1. ActionSheet（ui/action-sheet.tsx）：原生 <dialog> 底部弹层、装饰性拖拽手柄 aria-hidden="true"、
//    >=44px 关闭/取消/选项按钮、danger 危险项样式、env(safe-area-inset-bottom) 安全区留白、
//    prefers-reduced-motion 无滑动动画、打开焦点入内与关闭精准归焦触发按钮；
// 2. MobileTopupActionSheet（OG08）：金额档位选择 + 诚实标注在线支付通道未接入与对公转账凭证说明；
// 3. MobileShareActionSheet（OG09）：剪贴板复制回执（不禁用按钮、按钮外 role="status"）、
//    navigator.share 能力检测与不支持时诚实降级、诚实二维码预览说明；
// 4. MobileInquiryMoreSheet（OG10）：分配、标为垃圾（danger）、导出、复制链接四项回调；
// 5. 严守目录隔离、Tokens v2 零硬编码色值、中英双语键集对称且英文零中文。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')

const actionSheetPath = '../src/components/ui/action-sheet.tsx'
const mobileSheetsPath = '../src/components/mobile/mobile-action-sheets.tsx'

interface ActionSheetOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly variant?: 'default' | 'danger'
  readonly disabled?: boolean
  readonly onSelect: () => void
}

interface ActionSheetModule {
  readonly ActionSheet: ComponentType<{
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly title: string
    readonly description?: string
    readonly closeLabel: string
    readonly cancelLabel: string
    readonly options?: readonly ActionSheetOption[]
  }>
}

interface MobileSheetsModule {
  readonly MobileTopupActionSheet: ComponentType<{
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly locale: string
    readonly onSelectAmount?: (amountMinor: number) => void
    readonly onContinueBankTransfer?: (amountMinor: number) => void
  }>
  readonly MobileShareActionSheet: ComponentType<{
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly locale: string
    readonly shareUrl: string
    readonly shareTitle: string
    readonly shareText?: string
  }>
  readonly MobileInquiryMoreSheet: ComponentType<{
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => void
    readonly locale: string
    readonly onAssign: () => void
    readonly onMarkSpam: () => void
    readonly onExport: () => void
    readonly onCopyLink: () => void
  }>
}

async function loadActionSheet(): Promise<ActionSheetModule> {
  return (await import(actionSheetPath)) as ActionSheetModule
}

async function loadMobileSheets(): Promise<MobileSheetsModule> {
  return (await import(mobileSheetsPath)) as MobileSheetsModule
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function ActionSheetHarness({ ActionSheet, onDanger }: { readonly ActionSheet: ActionSheetModule['ActionSheet']; readonly onDanger: () => void }) {
  const [open, setOpen] = useState(false)
  return h(
    'div',
    null,
    h('button', { type: 'button', 'data-trigger': 'open', onClick: () => setOpen(true) }, 'Open Sheet'),
    h(ActionSheet, {
      open,
      onOpenChange: setOpen,
      title: 'Actions',
      description: 'Pick an action',
      closeLabel: 'Close sheet',
      cancelLabel: 'Cancel',
      options: [
        { id: 'normal', label: 'Normal Action', onSelect: () => setOpen(false) },
        { id: 'danger', label: 'Delete Item', variant: 'danger', onSelect: onDanger },
      ],
    }),
  )
}

describe('UI-OV-05 / ADM-MOBILE-BOTTOM-SHEETS：通用 ActionSheet 与 OG08/OG09/OG10 手机底部弹层', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('源码与双语合规：safe-area-inset-bottom、motion-reduce、零硬编码色值、双语键集对称且英文零中文', () => {
    const actionSheetSrc = readFileSync(resolve(adminRoot, 'src/components/ui/action-sheet.tsx'), 'utf8')
    const mobileSheetsSrc = readFileSync(resolve(adminRoot, 'src/components/mobile/mobile-action-sheets.tsx'), 'utf8')
    const zhMsg = JSON.parse(readFileSync(resolve(adminRoot, 'src/components/mobile/messages/action-sheets.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enMsg = JSON.parse(readFileSync(resolve(adminRoot, 'src/components/mobile/messages/action-sheets.en.json'), 'utf8')) as Record<string, unknown>

    expect(actionSheetSrc).toContain('env(safe-area-inset-bottom)')
    expect(actionSheetSrc).toContain('motion-reduce:')
    expect(actionSheetSrc).toContain('aria-hidden="true"')
    expect(actionSheetSrc).toContain('min-h-11')
    expect(actionSheetSrc).not.toMatch(/role="dialog"|aria-modal/)

    for (const [name, src] of [
      ['action-sheet.tsx', actionSheetSrc],
      ['mobile-action-sheets.tsx', mobileSheetsSrc],
    ] as const) {
      expect(src, `${name} 不含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 不含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }

    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const zhFlat = flatten(zhMsg)
    const enFlat = flatten(enMsg)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), key).not.toBe('')
      expect(val, `英文文案不应含中文：${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('ActionSheet 打开后焦点进入弹层，含装饰手柄与 44px 触控选项，关闭后焦点回到触发按钮', async () => {
    const { ActionSheet } = await loadActionSheet()
    const onDanger = vi.fn()

    await act(async () => {
      root.render(h(ActionSheetHarness, { ActionSheet, onDanger }))
    })

    const trigger = host.querySelector<HTMLButtonElement>('[data-trigger="open"]')
    if (!trigger) throw new Error('Missing trigger')
    await act(async () => {
      trigger.focus()
      trigger.click()
    })
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-action-sheet]')
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('open')).toBe(true)
    expect(dialog?.querySelector('[data-action-sheet-handle]')?.getAttribute('aria-hidden')).toBe('true')
    expect(dialog?.contains(document.activeElement)).toBe(true)

    const dangerBtn = dialog?.querySelector<HTMLButtonElement>('[data-action-sheet-item="danger"]')
    expect(dangerBtn?.getAttribute('data-variant')).toBe('danger')
    expect(dangerBtn?.className).toContain('min-h-11')
    expect(dangerBtn?.className).toContain('text-danger')
    await act(async () => dangerBtn?.click())
    expect(onDanger).toHaveBeenCalledTimes(1)

    const cancelBtn = dialog?.querySelector<HTMLButtonElement>('[data-action-sheet-cancel]')
    expect(cancelBtn?.className).toContain('min-h-11')
    await act(async () => cancelBtn?.click())
    await flushUi()

    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  for (const lang of ['zh-CN', 'en'] as const) {
    const en = lang === 'en'

    it(`${lang}：OG08 充值金额档位选择 + 诚实对公转账说明；OG10 询盘四项操作回调`, async () => {
      const { MobileTopupActionSheet, MobileInquiryMoreSheet } = await loadMobileSheets()
      const onSelectAmount = vi.fn()
      const onContinueBankTransfer = vi.fn()

      await act(async () => {
        root.render(
          h(MobileTopupActionSheet, {
            open: true,
            onOpenChange: vi.fn(),
            locale: lang,
            onSelectAmount,
            onContinueBankTransfer,
          }),
        )
      })

      const tierBtn = host.querySelector<HTMLButtonElement>('[data-topup-tier="30000"]')
      expect(tierBtn).not.toBeNull()
      expect(tierBtn?.className).toContain('min-h-11')
      await act(async () => tierBtn?.click())
      expect(onSelectAmount).toHaveBeenCalledWith(30000)

      const notice = host.querySelector('[data-topup-channel-notice]')
      expect(notice?.textContent).toMatch(en ? /bank transfer|not.*connected|unavailable/i : /对公转账|未接入/)

      const transferBtn = host.querySelector<HTMLButtonElement>('[data-topup-action="bank-transfer"]')
      expect(transferBtn?.className).toContain('min-h-11')
      await act(async () => transferBtn?.click())
      expect(onContinueBankTransfer).toHaveBeenCalledWith(30000)
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      // OG10 询盘更多操作四项回调
      const onAssign = vi.fn()
      const onMarkSpam = vi.fn()
      const onExport = vi.fn()
      const onCopyLink = vi.fn()

      await act(async () => {
        root.render(
          h(MobileInquiryMoreSheet, {
            open: true,
            onOpenChange: vi.fn(),
            locale: lang,
            onAssign,
            onMarkSpam,
            onExport,
            onCopyLink,
          }),
        )
      })

      const assignBtn = host.querySelector<HTMLButtonElement>('[data-action-sheet-item="assign"]')
      const copyBtn = host.querySelector<HTMLButtonElement>('[data-action-sheet-item="copy-link"]')
      const exportBtn = host.querySelector<HTMLButtonElement>('[data-action-sheet-item="export"]')
      const spamBtn = host.querySelector<HTMLButtonElement>('[data-action-sheet-item="mark-spam"]')
      expect(spamBtn?.getAttribute('data-variant')).toBe('danger')

      await act(async () => {
        assignBtn?.click()
        copyBtn?.click()
        exportBtn?.click()
        spamBtn?.click()
      })
      expect(onAssign).toHaveBeenCalledTimes(1)
      expect(onCopyLink).toHaveBeenCalledTimes(1)
      expect(onExport).toHaveBeenCalledTimes(1)
      expect(onMarkSpam).toHaveBeenCalledTimes(1)
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })
  }

  it('OG09 分享弹层：复制链接剪贴板回执（不禁用按钮）、navigator.share 能力检测与不支持降级、诚实二维码说明', async () => {
    const { MobileShareActionSheet } = await loadMobileSheets()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })

    await act(async () => {
      root.render(
        h(MobileShareActionSheet, {
          open: true,
          onOpenChange: vi.fn(),
          locale: 'zh-CN',
          shareUrl: 'https://shop.example.com/products/led-200w',
          shareTitle: 'LED High Bay 200W',
        }),
      )
    })

    // 不支持 navigator.share 时不渲染系统分享按钮并显示诚实降级说明
    expect(host.querySelector('[data-share-action="native-share"]')).toBeNull()
    expect(host.querySelector('[data-share-native-unsupported]')).not.toBeNull()
    expect(host.querySelector('[data-share-qr-notice]')).not.toBeNull()

    const copyBtn = host.querySelector<HTMLButtonElement>('[data-share-action="copy"]')
    expect(copyBtn).not.toBeNull()
    expect(copyBtn?.className).toContain('min-h-11')
    await act(async () => copyBtn?.click())
    await flushUi()
    expect(writeText).toHaveBeenCalledWith('https://shop.example.com/products/led-200w')
    expect(copyBtn?.disabled).toBe(false)
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/已复制/)

    // 支持 navigator.share 时展示并调用系统分享
    const shareSpy = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'share', { value: shareSpy, configurable: true })
    await act(async () => {
      root.render(
        h(MobileShareActionSheet, {
          open: true,
          onOpenChange: vi.fn(),
          locale: 'en',
          shareUrl: 'https://shop.example.com/products/led-200w',
          shareTitle: 'LED High Bay 200W',
          shareText: 'Factory direct quote',
        }),
      )
    })
    const nativeShareBtn = host.querySelector<HTMLButtonElement>('[data-share-action="native-share"]')
    expect(nativeShareBtn).not.toBeNull()
    expect(nativeShareBtn?.className).toContain('min-h-11')
    await act(async () => nativeShareBtn?.click())
    await flushUi()
    expect(shareSpy).toHaveBeenCalledWith({
      title: 'LED High Bay 200W',
      text: 'Factory direct quote',
      url: 'https://shop.example.com/products/led-200w',
    })
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
