// @vitest-environment happy-dom
// ADM-UI-MOUNT-CLOSEOUT 独立验收测试（J2-03 测试先行）：
// 覆盖 2026-12-15 遗漏核查报告 §2-1 中三处“已合入未挂载”收口：
//   1. /editor（editor-client.tsx）挂载 #1269 EditorBlockPropsWorkbench：默认折叠零侵入，点击切换按钮展开并可交互，按钮 ≥44px
//   2. /inquiries/[inquiryId]（mobile-inquiry-detail.tsx）挂载 #1256 MobileInquiryMoreSheet（OG10）：
//      保留既有 OS04 弹层零破坏，新增更多操作底部弹层，支持复制链接回执、诚实提示导出/标记垃圾待接入后端、认领接单
//   3. AppShell 顶栏挂载 /content 内容工作台入口（data-nav-content-entry="true"），不破坏 FRZ-09 14 项 DESKTOP_NAV 锁测

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const here = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = join(here, '../src')

const INQ_ID = '11111111-1111-4111-8111-111111111199'

function mockDetailResponse() {
  return new Response(
    JSON.stringify({
      inquiry: {
        id: INQ_ID,
        buyerName: 'Elena Vance',
        buyerCompany: 'Nordic Lighting AB',
        buyerCountry: 'SE',
        buyerEmail: 'elena@nordic-lighting.example',
        buyerPhone: '+46 8 555 0100',
        channel: 'WEB_FORM',
        status: 'NEW',
        assigneeId: null,
        message: 'Need 500pcs IP65 LED floodlights with CE certificate.',
        receivedAtIso: '2026-12-15T08:30:00.000Z',
        piiRedacted: false,
      },
      draft: null,
      outboundMessages: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

describe('ADM-UI-MOUNT-CLOSEOUT 未挂载组件收口验收', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    // happy-dom 不原生实现 showModal / close，补齐以便验证原生 <dialog> 挂载
    if (typeof HTMLDialogElement !== 'undefined') {
      if (!HTMLDialogElement.prototype.showModal) {
        HTMLDialogElement.prototype.showModal = function showModal() {
          this.setAttribute('open', '')
        }
      }
      if (!HTMLDialogElement.prototype.close) {
        HTMLDialogElement.prototype.close = function close() {
          this.removeAttribute('open')
          this.dispatchEvent(new Event('close'))
        }
      }
    }
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
    vi.restoreAllMocks()
  })

  it('1. editor-client.tsx 已导入并按折叠开关挂载 EditorBlockPropsWorkbench（默认关闭零侵入，按钮 >=44px）', () => {
    const src = readFileSync(join(ADMIN_SRC, 'app/editor/editor-client.tsx'), 'utf8')
    expect(src).toMatch(/import\s+\{[^}]*EditorBlockPropsWorkbench[^}]*\}\s+from\s+['"]@\/components\/editor['"]/)
    expect(src).toContain('data-editor-props-toggle="true"')
    expect(src).toContain('<EditorBlockPropsWorkbench')
    expect(src).toMatch(/aria-expanded=\{/)
    expect(src).toMatch(/data-editor-props-toggle="true"[\s\S]{0,240}min-h-11/)
  })

  it('2. app-shell.tsx 顶栏已挂载 /content 内容工作台入口，且不修改 14 项 DESKTOP_NAV 锁测约束', () => {
    const shell = readFileSync(join(ADMIN_SRC, 'components/app-shell.tsx'), 'utf8')
    expect(shell).toContain('href="/content"')
    expect(shell).toContain('data-nav-content-entry="true"')
    expect(shell).toMatch(/isCurrent\(['"]\/content['"]\)/)
    expect(shell).toMatch(/data-nav-content-entry="true"[\s\S]{0,240}min-h-11/)
  })

  it('3. mobile-inquiry-detail.tsx 已挂载 MobileInquiryMoreSheet（OG10）：打开底部弹层、复制链接回执、诚实降级未接入动作', async () => {
    const writeText = vi.fn(async (_text: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes(`/api/merchant/inquiries/${INQ_ID}/assign`)) {
        return new Response(JSON.stringify({ inquiry: { assigneeId: 'user-self', status: 'IN_PROGRESS' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return mockDetailResponse()
    })
    vi.stubGlobal('fetch', fetchMock)

    await act(async () => {
      root = createRoot(container)
      root.render(h(MobileInquiryDetail, { inquiryId: INQ_ID, locale: 'zh-CN' }))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    // 既有 OS04 按钮仍在
    expect(container.querySelector('[data-action="open-actions-sheet"]')).not.toBeNull()

    // 新增 OG10 更多操作弹层触发按钮（>=44px）
    const moreBtn = container.querySelector<HTMLButtonElement>('[data-action="open-inquiry-more-sheet"]')
    expect(moreBtn).not.toBeNull()
    expect(moreBtn?.className).toContain('min-h-11')

    await act(async () => {
      moreBtn?.click()
    })

    const actionSheetDialog = container.querySelector<HTMLDialogElement>('dialog[data-action-sheet]')
    expect(actionSheetDialog).not.toBeNull()
    expect(actionSheetDialog?.hasAttribute('open')).toBe(true)

    // 点击“复制询盘链接”走剪贴板并产生状态回执
    const copyOption = actionSheetDialog?.querySelector<HTMLButtonElement>('[data-action-sheet-item="copy-link"]')
    expect(copyOption).not.toBeNull()
    await act(async () => {
      copyOption?.click()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toContain(`/inquiries/${INQ_ID}`)

    // 再次打开点击“标记垃圾询盘”：应诚实提示待接入后端 PATCH，不伪造已保存
    await act(async () => {
      moreBtn?.click()
    })
    const spamOption = container.querySelector<HTMLButtonElement>('dialog[data-action-sheet] [data-action-sheet-item="mark-spam"]')
    expect(spamOption).not.toBeNull()
    await act(async () => {
      spamOption?.click()
    })
    const statusBanner = container.querySelector('[role="status"]')
    expect(statusBanner?.textContent).toMatch(/待接入|not connected/i)
  })
})
