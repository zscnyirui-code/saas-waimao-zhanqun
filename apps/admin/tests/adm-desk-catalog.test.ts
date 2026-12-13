// @vitest-environment happy-dom
// ADM-DESK-CATALOG 独立验收测试（Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D09 8:727 / D24 26:1777 / D10 8:971 / D36 46:4703 / D11 8:1205）。
// 覆盖：纯模块 helpers 与双语零假数、/products 只读主壳与 /products/catalog 交互工作台、/facts D10/D36 事实工作台、
// /assets D11 素材工作台、Radix 原语复用、与既有锁测边界兼容、零硬编码色值及路由挂载静态核查。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import { CATALOG_COPY, cycleSortDirection, formatStorageBytes, parseCatalogViewState } from '@/components/desktop/catalog-data'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { ProductsReadonlyShell } from '@/components/desktop/catalog-products-shell'

const here = dirname(fileURLToPath(import.meta.url))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
}

function queryRequired<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function findButton(label: RegExp, scope: ParentNode = container): HTMLButtonElement {
  const btn = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => label.test(b.textContent ?? ''))
  if (!btn) throw new Error(`Expected button matching ${label}`)
  return btn
}

describe('ADM-DESK-CATALOG · 纯函数模块与双语文案规范', () => {
  it('parseCatalogViewState / cycleSortDirection / formatStorageBytes 行为准确', () => {
    expect(parseCatalogViewState(undefined)).toBe('empty')
    expect(parseCatalogViewState('loading')).toBe('loading')
    expect(parseCatalogViewState('error')).toBe('error')
    expect(parseCatalogViewState(['loading', 'error'])).toBe('loading')
    expect(parseCatalogViewState('unknown')).toBe('empty')

    expect(cycleSortDirection('none')).toBe('asc')
    expect(cycleSortDirection('asc')).toBe('desc')
    expect(cycleSortDirection('desc')).toBe('none')

    expect(formatStorageBytes(0)).toBe('0 B')
    expect(formatStorageBytes(-10)).toBe('0 B')
    expect(formatStorageBytes(1024)).toBe('1.0 KB')
    expect(formatStorageBytes(1024 * 1024)).toBe('1.0 MB')
  })

  it('zh-CN 与 en 文案结构一致、英文无中文残留、零虚构 Figma 样例数字', () => {
    const flatten = (obj: unknown, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      if (!obj || typeof obj !== 'object') return out
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (Array.isArray(v)) {
          v.forEach((item, idx) => {
            if (typeof item === 'string') out[`${key}[${idx}]`] = item
            else Object.assign(out, flatten(item, `${key}[${idx}]`))
          })
        } else if (v && typeof v === 'object') {
          Object.assign(out, flatten(v, key))
        }
      }
      return out
    }
    const fz = flatten(CATALOG_COPY['zh-CN'])
    const fe = flatten(CATALOG_COPY.en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())

    const allZh = Object.values(fz).join('\n')
    const allEn = Object.values(fe).join('\n')
    expect(allEn).not.toMatch(/[\u4e00-\u9fff]/)
    for (const fake of ['3.2 GB', 'DL-12', 'LumenPro', '12,000 m²', 'US$ 3.20', 'PL-66']) {
      expect(allZh).not.toContain(fake)
      expect(allEn).not.toContain(fake)
    }
  })
})

describe('ADM-DESK-CATALOG · /products 只读主壳与 /products/catalog 完整交互工作台（D09/D24）', () => {
  it('ProductsReadonlyShell 按 D09/D24 还原只读布局且 100% 兼容 adm-prod-pack-preview 锁测红线', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      await mount(h(ProductsReadonlyShell, { locale }))
      expect(container.querySelector('h1.type-h1')).toBeTruthy()
      expect(container.querySelectorAll('table thead th').length).toBe(7)
      expect(container.querySelector('details summary')).toBeTruthy()
      expect(container.querySelector('[data-slot="stepper"]')).toBeTruthy()
      expect(container.querySelector('[data-slot="data-row"]')).toBeTruthy()

      // 与 adm-prod-pack-preview.test.ts L117-121 及 L177/179 严格零冲突
      expect(container.querySelector('form,input,textarea,select,[download],[contenteditable=true],iframe')).toBeNull()
      expect(container.querySelector('a')).toBeNull()
      expect(container.querySelector('button,[role="button"]')).toBeNull()
      expect(container.querySelector('time')).toBeNull()
      if (locale === 'en') {
        expect(container.textContent).not.toMatch(/loading|lighting|1\.0/i)
        expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('ProductsCatalogWorkbench 复用 Breadcrumb / SegmentedControl / MultiSelect / SortableHeader / SkeletonTable / Sheet / Stepper / UploadDropzone', async () => {
    await mount(h(ProductsCatalogWorkbench, { locale: 'zh-CN', initialState: 'loading' }))
    expect(queryRequired('[data-slot="breadcrumb"]')).toBeTruthy()
    expect(queryRequired('[data-slot="skeleton-table"]')).toBeTruthy()

    await mount(h(ProductsCatalogWorkbench, { locale: 'zh-CN', initialState: 'error' }))
    expect(queryRequired('[role="alert"]')).toBeTruthy()
    await act(async () => findButton(/重新加载/).click())
    expect(queryRequired('[data-catalog-state="empty"]')).toBeTruthy()

    // SegmentedControl 筛选切换
    const seg = queryRequired('[data-slot="segmented-control"]')
    const segItems = Array.from(seg.querySelectorAll<HTMLButtonElement>('[data-slot="segmented-control-item"]'))
    expect(segItems.length).toBeGreaterThanOrEqual(3)
    await act(async () => segItems[1]?.click())
    expect(segItems[1]?.getAttribute('data-state')).toBe('on')

    // MultiSelect 分类筛选存在
    expect(queryRequired('[data-slot="multi-select"]')).toBeTruthy()

    // SortableHeader 排序三态切换
    const firstHeader = queryRequired<HTMLTableCellElement>('[data-slot="sortable-header"]')
    const sortBtn = queryRequired<HTMLButtonElement>('button', firstHeader)
    expect(firstHeader.getAttribute('aria-sort')).toBeNull()
    await act(async () => sortBtn.click())
    expect(firstHeader.getAttribute('aria-sort')).toBe('ascending')
    await act(async () => sortBtn.click())
    expect(firstHeader.getAttribute('aria-sort')).toBe('descending')
    await act(async () => sortBtn.click())
    expect(firstHeader.getAttribute('aria-sort')).toBeNull()

    // 打开 D24 产品详情抽屉（Sheet）：含 7 项分段、DataRow 与 Stepper
    await act(async () => findButton(/新建产品/).click())
    const sheet = queryRequired('[data-slot="sheet-content"]', document.body)
    expect(sheet.querySelector('[data-slot="stepper"]')).toBeTruthy()
    expect(sheet.querySelector('[data-slot="data-row"]')).toBeTruthy()
    expect(sheet.querySelectorAll('[data-slot="segmented-control-item"]').length).toBe(7)
    await act(async () => findButton(/关闭/, sheet).click())

    // 打开批量导入抽屉：复用 UploadDropzone
    await act(async () => findButton(/批量导入/).click())
    const importSheet = queryRequired('[data-slot="sheet-content"]', document.body)
    expect(importSheet.querySelector('[data-slot="upload-dropzone"]')).toBeTruthy()
    await act(async () => findButton(/关闭/, importSheet).click())
  })
})

describe('ADM-DESK-CATALOG · /facts 资料与事实工作台（D10/D36）', () => {
  it('默认空态严格兼容 adm-fact-* 全部锁测（零 input/form、零「暂无」、保留 /facts/incoterms 入口）', async () => {
    await mount(h(FactsDesktopWorkbench, { locale: 'zh-CN', incotermsTitle: '常用贸易术语', initialState: 'empty' }))
    expect(container.querySelector('h1.type-h1')?.textContent).toContain('资料与事实')
    expect(container.querySelector('a[href="/facts/incoterms"]')?.textContent).toContain('常用贸易术语')
    expect(container.querySelector('form,input,textarea,select,[contenteditable=true]')).toBeNull()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('li bdi')).toBeNull()
    expect(container.textContent).not.toMatch(/暂无|没有.*待同步/)
    for (const action of container.querySelectorAll('button,a,[role="button"]')) {
      expect(`${action.textContent} ${action.getAttribute('aria-label') ?? ''}`).not.toMatch(/发布|重绑|立即同步|publish|rebind|sync now/i)
    }

    // 4 状态 SegmentedControl + 4 列 SortableHeader + D36 Stepper & DataRow
    const segItems = container.querySelectorAll('[data-slot="segmented-control-item"]')
    expect(segItems.length).toBe(4)
    expect(container.querySelectorAll('[data-slot="sortable-header"]').length).toBe(4)
    expect(container.querySelector('[data-slot="stepper"]')).toBeTruthy()
    expect(container.querySelector('[data-slot="data-row"]')).toBeTruthy()

    // 打开上传抽屉挂载 UploadDropzone（位于 Portal，不污染 main#main 初始态）
    await act(async () => findButton(/上传 \/ 导入资料/).click())
    const uploadSheet = queryRequired('[data-slot="sheet-content"]', document.body)
    expect(uploadSheet.querySelector('[data-slot="upload-dropzone"]')).toBeTruthy()
    await act(async () => findButton(/关闭/, uploadSheet).click())

    // 打开 D36 批量复核抽屉
    await act(async () => findButton(/查看批量复核/).click())
    const auditSheet = queryRequired('[data-slot="sheet-content"]', document.body)
    expect(auditSheet.querySelector('[data-slot="breadcrumb"]')).toBeTruthy()
    expect(auditSheet.textContent).toContain('人工')
    await act(async () => findButton(/关闭/, auditSheet).click())
  })

  it('英文模式零中文残留且不含 locked test 敏感词，支持 loading 骨架与 error 重试', async () => {
    await mount(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'Trade terms', initialState: 'empty' }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(container.textContent).not.toMatch(/no (?:pending|pages|drafts)|loading|checking/i)
    expect(container.querySelector('form,input,textarea,select')).toBeNull()

    await mount(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'Trade terms', initialState: 'loading' }))
    expect(queryRequired('[data-slot="skeleton-table"]')).toBeTruthy()

    await mount(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'Trade terms', initialState: 'error' }))
    expect(queryRequired('[role="alert"]')).toBeTruthy()
    await act(async () => findButton(/Reload/i).click())
    expect(queryRequired('[data-catalog-state="empty"]')).toBeTruthy()
  })
})

describe('ADM-DESK-CATALOG · /assets 素材库工作台（D11）', () => {
  it('挂载 UploadDropzone、7 项类型筛选、网格/列表 SegmentedControl、详情抽屉与 /assets/usage 入口，诚实显示 0 B', async () => {
    await mount(h(AssetsDesktopWorkbench, { locale: 'zh-CN', usageTitle: '存储用量', initialState: 'empty' }))
    expect(container.querySelector('h1.type-h1')?.textContent).toContain('素材库')
    expect(container.textContent).toContain('0 B')
    expect(container.textContent).not.toContain('3.2 GB')
    expect(container.querySelector('a[href="/assets/usage"]')?.textContent).toContain('存储用量')
    expect(queryRequired('[data-slot="upload-dropzone"]')).toBeTruthy()
    expect(queryRequired('[role="toolbar"]')).toBeTruthy()

    // 7 项素材筛选胶囊
    const filterButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-asset-filter]'))
    expect(filterButtons.length).toBe(7)
    expect(filterButtons[0]?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => filterButtons[2]?.click())
    expect(filterButtons[2]?.getAttribute('aria-pressed')).toBe('true')
    expect(filterButtons[0]?.getAttribute('aria-pressed')).toBe('false')

    // 网格 / 列表切换
    const viewSwitch = queryRequired('[data-slot="segmented-control"]')
    const viewButtons = Array.from(viewSwitch.querySelectorAll<HTMLButtonElement>('[data-slot="segmented-control-item"]'))
    expect(viewButtons.length).toBe(2)
    await act(async () => viewButtons[1]?.click())
    expect(container.querySelectorAll('[data-slot="sortable-header"]').length).toBeGreaterThanOrEqual(4)

    // 加载态（列表 SkeletonTable & 网格 SkeletonCard）
    await mount(h(AssetsDesktopWorkbench, { locale: 'zh-CN', usageTitle: '存储用量', initialState: 'loading' }))
    expect(queryRequired('[data-slot="skeleton-table"]')).toBeTruthy()
    await act(async () => viewButtons[0]?.click())
    expect(container.querySelectorAll('[data-slot="skeleton-card"]').length).toBeGreaterThanOrEqual(5)

    // 出错态与重试
    await mount(h(AssetsDesktopWorkbench, { locale: 'zh-CN', usageTitle: '存储用量', initialState: 'error' }))
    expect(queryRequired('[role="alert"]')).toBeTruthy()
    await act(async () => findButton(/重新加载/).click())
    expect(queryRequired('[data-catalog-state="empty"]')).toBeTruthy()

    // 详情抽屉与新建文件夹抽屉
    await act(async () => findButton(/查看素材规范/).click())
    const detailSheet = queryRequired('[data-slot="sheet-content"]', document.body)
    expect(detailSheet.querySelector('[data-slot="breadcrumb"]')).toBeTruthy()
    expect(detailSheet.querySelector('[data-slot="data-row"]')).toBeTruthy()
    await act(async () => findButton(/关闭/, detailSheet).click())

    await act(async () => findButton(/新建文件夹/).click())
    const folderSheet = queryRequired('[data-slot="sheet-content"]', document.body)
    expect(folderSheet.querySelector('input')).toBeTruthy()
    await act(async () => findButton(/关闭/, folderSheet).click())
  })
})

describe('ADM-DESK-CATALOG · 路由接线、移动端保留与令牌静态合规', () => {
  it('独占路由均已接线并保留既有组件与移动端锁测，零硬编码色值与非标字号', () => {
    const srcDir = join(here, '../src')
    const requiredFiles = [
      'app/products/page.tsx',
      'app/products/catalog/page.tsx',
      'app/facts/page.tsx',
      'app/assets/page.tsx',
      'components/desktop/catalog-data.ts',
      'components/desktop/catalog-products-shell.tsx',
      'components/desktop/catalog-products.tsx',
      'components/desktop/catalog-facts.tsx',
      'components/desktop/catalog-assets.tsx',
    ]
    for (const rel of requiredFiles) {
      const abs = join(srcDir, rel)
      expect(existsSync(abs), `缺少文件 ${rel}`).toBe(true)
      const source = readFileSync(abs, 'utf8')
      expect(source, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(source, `${rel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(source, `${rel} 禁止任意非标字号 text-[...]`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const productsPage = readFileSync(join(srcDir, 'app/products/page.tsx'), 'utf8')
    expect(productsPage).toContain('<PackPreview')

    const factsPage = readFileSync(join(srcDir, 'app/facts/page.tsx'), 'utf8')
    expect(factsPage).toContain('<PendingSyncPages key={randomUUID()} />')
    expect(factsPage).toContain('<DntInventory key={randomUUID()} />')

    const assetsPage = readFileSync(join(srcDir, 'app/assets/page.tsx'), 'utf8')
    expect(assetsPage).toContain('md:hidden')
    expect(assetsPage).toContain('<MobileCollectionView')
    expect(assetsPage).toContain('hidden md:block')
  })
})
