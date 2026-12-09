// FIX-C3-PUCK 独立验收测试（覆盖交叉评审 C3-PUCK-cross-review.md 发现 F1–F4）。
// 由非实现方编写并锁定，实现者不得修改。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppError } from '@platform/core'
import { MESSAGES } from '@platform/i18n'
import { type BlockDefinition, coreRegistry, createRegistry, defineBlock, type PageData, textOrFact } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { requiredBlockIdsOf } from '../src/app/editor/demo-page.ts'
import { SimpleMode } from '../src/app/editor/simple-mode.tsx'
import { applyInlineTextEdit } from '../src/editor/inline-edit.ts'
import { buildPuckConfig } from '../src/editor/puck-config.ts'
import { assertRequiredBlocksKept } from '../src/editor/puck-data.ts'

const ADMIN_ROOT = resolve(import.meta.dirname, '..')

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

function expectAppError(fn: () => unknown, code: string): AppError {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, `expected AppError(${code})`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
  return caught as AppError
}

// ================================================================ F1

describe('F1 插槽内必需询盘区块递归收集（requiredBlockIdsOf + assertRequiredBlocksKept）', () => {
  it('顶层 InquiryForm 正常收集（回归）', () => {
    const page: PageData = {
      root: { props: { title: 'Home' } },
      content: [block('Hero', 'hero-1'), block('InquiryForm', 'inq-top')],
    } as PageData
    expect(requiredBlockIdsOf(page)).toEqual(['inq-top'])
  })

  it('单层插槽（Section.props.children 内嵌 InquiryForm）被 requiredBlockIdsOf 收集', () => {
    const page: PageData = {
      root: { props: { title: 'Home' } },
      content: [block('Section', 'sec-1', { children: [block('Hero', 'hero-1'), block('InquiryForm', 'inq-nested')] })],
    } as PageData
    expect(requiredBlockIdsOf(page)).toEqual(['inq-nested'])
  })

  it('多层嵌套插槽与多个不同位置的 inquiryEntry 区块均被收集且不重复', () => {
    const page: PageData = {
      root: { props: { title: 'Home' } },
      content: [
        block('InquiryForm', 'inq-top'),
        block('Section', 'sec-outer', {
          children: [
            block('Section', 'sec-inner', {
              children: [block('InquiryForm', 'inq-deep')],
            }),
          ],
        }),
        block('Columns', 'cols-1', {
          first: [block('Spacer', 'sp-1')],
          second: [block('InquiryForm', 'inq-col')],
        }),
      ],
    } as PageData
    const ids = requiredBlockIdsOf(page)
    expect([...ids].sort()).toEqual(['inq-col', 'inq-deep', 'inq-top'])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('组合 assertRequiredBlocksKept：删除插槽内 InquiryForm、替换 type 或设为 hidden:true 均抛 validation_failed', () => {
    const before: PageData = {
      root: { props: { title: 'Home' } },
      content: [block('Section', 'sec-1', { children: [block('InquiryForm', 'inq-nested')] })],
    } as PageData
    const reqIds = requiredBlockIdsOf(before)
    expect(reqIds).toContain('inq-nested')

    // 1. 删除插槽内 InquiryForm
    const afterDeleted = structuredClone(before) as any
    afterDeleted.content[0].props.children = []
    expectAppError(() => assertRequiredBlocksKept(before, afterDeleted, reqIds), 'validation_failed')

    // 2. 替换插槽内 InquiryForm 的 type（保留 id）
    const afterReplaced = structuredClone(before) as any
    afterReplaced.content[0].props.children = [block('Spacer', 'inq-nested')]
    expectAppError(() => assertRequiredBlocksKept(before, afterReplaced, reqIds), 'validation_failed')

    // 3. 将插槽内 InquiryForm 设为 hidden: true
    const afterHidden = structuredClone(before) as any
    afterHidden.content[0].props.children[0].props.hidden = true
    expectAppError(() => assertRequiredBlocksKept(before, afterHidden, reqIds), 'validation_failed')
  })
})

// ================================================================ F2

type AnyField = { type: string; platformKind?: string; metadata?: { platformKind?: string } } & Record<string, unknown>
type AnyFields = Record<string, AnyField>
type ResolveFieldsFn = (
  data: { type?: string; props: Record<string, unknown> },
  params: {
    fields: AnyFields
    changed: Record<string, boolean>
    lastFields: AnyFields
    lastData: unknown
    appState: unknown
    parent: unknown
  },
) => AnyFields | Promise<AnyFields>

const kindOf = (f: AnyField | undefined): string | undefined => f?.platformKind ?? f?.metadata?.platformKind

const FACT_ID = '11111111-1111-4111-8111-111111111111'

const PlainDefaultBlock = defineBlock({
  type: 'PlainDefaultBlock',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '文本或事实（默认文本）', en: 'Text or Fact (plain default)' },
  props: z.strictObject({
    shortText: textOrFact(120),
    longText: textOrFact(300),
  }),
  defaults: {
    shortText: 'Plain short',
    longText: 'Plain long text',
  },
}) as unknown as BlockDefinition

const FactDefaultBlock = defineBlock({
  type: 'FactDefaultBlock',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '文本或事实（默认事实）', en: 'Text or Fact (fact default)' },
  props: z.strictObject({
    shortText: textOrFact(120),
    longText: textOrFact(300),
  }),
  defaults: {
    shortText: { $fact: FACT_ID },
    longText: { $fact: FACT_ID },
  },
}) as unknown as BlockDefinition

function callResolveFields(comp: { fields?: AnyFields; resolveFields?: ResolveFieldsFn }, props: Record<string, unknown>) {
  const fields = (comp.fields ?? {}) as AnyFields
  return comp.resolveFields!(
    { props },
    {
      fields,
      changed: {},
      lastFields: fields,
      lastData: null,
      appState: {} as never,
      parent: null,
    },
  )
}

describe('F2 textOrFact 实例级 resolveFields 动态切换只读事实字段', () => {
  const reg = createRegistry([PlainDefaultBlock, FactDefaultBlock])
  const cfg = buildPuckConfig(reg, { locale: 'zh-CN', factValues: { [FACT_ID]: 'ISO 9001' } })

  it('包含 textOrFact 的组件配置存在 resolveFields 函数', () => {
    const plainComp = cfg.components.PlainDefaultBlock as { resolveFields?: ResolveFieldsFn } | undefined
    const factComp = cfg.components.FactDefaultBlock as { resolveFields?: ResolveFieldsFn } | undefined
    expect(typeof plainComp?.resolveFields).toBe('function')
    expect(typeof factComp?.resolveFields).toBe('function')
  })

  it('默认纯文本区块在实例 shortText 绑定事实时切为 custom/fact，longText 仍为 textarea', async () => {
    const comp = cfg.components.PlainDefaultBlock as { fields?: AnyFields; resolveFields?: ResolveFieldsFn }
    expect(typeof comp.resolveFields).toBe('function')
    const resolved = await callResolveFields(comp, {
      id: 'b-1',
      shortText: { $fact: FACT_ID },
      longText: 'Plain long text',
    })
    expect(resolved.shortText?.type).toBe('custom')
    expect(kindOf(resolved.shortText)).toBe('fact')
    expect(resolved.longText?.type).toBe('textarea')
    expect(kindOf(resolved.longText)).not.toBe('fact')
  })

  it('默认纯文本区块在实例 longText 绑定事实时切为 custom/fact，shortText 回到 text', async () => {
    const comp = cfg.components.PlainDefaultBlock as { fields?: AnyFields; resolveFields?: ResolveFieldsFn }
    expect(typeof comp.resolveFields).toBe('function')
    const resolved = await callResolveFields(comp, {
      id: 'b-2',
      shortText: 'plain',
      longText: { $fact: FACT_ID },
    })
    expect(resolved.shortText?.type).toBe('text')
    expect(kindOf(resolved.shortText)).not.toBe('fact')
    expect(resolved.longText?.type).toBe('custom')
    expect(kindOf(resolved.longText)).toBe('fact')
  })

  it('defaults 本身是事实引用但实例当前值改为普通字符串时，resolveFields 切回 text/textarea', async () => {
    const comp = cfg.components.FactDefaultBlock as { fields?: AnyFields; resolveFields?: ResolveFieldsFn }
    expect(typeof comp.resolveFields).toBe('function')
    const resolved = await callResolveFields(comp, {
      id: 'b-3',
      shortText: 'plain short',
      longText: 'plain long',
    })
    expect(resolved.shortText?.type).toBe('text')
    expect(kindOf(resolved.shortText)).not.toBe('fact')
    expect(resolved.longText?.type).toBe('textarea')
    expect(kindOf(resolved.longText)).not.toBe('fact')
  })
})

// ================================================================ F3

type InlineAssetsFn = (html: string, files: Readonly<Record<string, { content: string }>>) => string

async function loadInlineAssets(): Promise<InlineAssetsFn> {
  const modPath = '../src/editor/inline-assets.ts'
  const mod = (await import(modPath)) as { inlineAssets?: InlineAssetsFn }
  expect(typeof mod.inlineAssets).toBe('function')
  return mod.inlineAssets!
}

describe('F3 预览内联 <style> 安全转义 </style', () => {
  it('转义 CSS 中的 </style、</STYLE>、</StYlE>，关闭标签仅出现一次且在样式末尾', async () => {
    const inlineAssets = await loadInlineAssets()
    const html = '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body>ok</body></html>'
    const css = 'body{color:red}/* </style><script>alert(1)</script> </STYLE> </StYlE> */.a{display:block}'
    const out = inlineAssets(html, { 'assets/app.css': { content: css } })

    const styleMatch = /<style>([\s\S]*)<\/style>/i.exec(out)
    expect(styleMatch).not.toBeNull()
    // 整个输出中 </style（不区分大小写）只允许出现 1 次（即闭合标签本身）
    const closingMatches = out.match(/<\/style/gi) ?? []
    expect(closingMatches).toHaveLength(1)
    expect(out).toContain('</style></head>')
    // 样式内部不再存在未转义的 </style
    expect(styleMatch![1]).not.toMatch(/<\/style/i)
    // 正常 CSS 规则仍被保留
    expect(styleMatch![1]).toContain('body{color:red}')
    expect(styleMatch![1]).toContain('.a{display:block}')
  })

  it('保留对 <script> 中 </script（不区分大小写）的安全转义回归', async () => {
    const inlineAssets = await loadInlineAssets()
    const html = '<html><body><script src="/assets/app.js"></script></body></html>'
    const js = 'const x = "</script></SCRIPT></ScRiPt>"; console.log(x);'
    const out = inlineAssets(html, { 'assets/app.js': { content: js } })

    const scriptMatch = /<script>([\s\S]*)<\/script>/i.exec(out)
    expect(scriptMatch).not.toBeNull()
    const closingMatches = out.match(/<\/script/gi) ?? []
    expect(closingMatches).toHaveLength(1)
    expect(scriptMatch![1]).not.toMatch(/<\/script/i)
    expect(scriptMatch![1]).toContain('console.log(x)')
  })

  it('actions.ts 复用 inlineAssets 且不再存在未转义的 `<style>${f.content}</style>` 拼接', () => {
    const actionsSrc = readFileSync(resolve(ADMIN_ROOT, 'src/app/editor/actions.ts'), 'utf8')
    expect(actionsSrc).toMatch(/import\s*\{[^}]*\binlineAssets\b[^}]*\}\s*from\s*['"][^'"]*inline-assets(?:\.ts)?['"]/)
    expect(actionsSrc).not.toContain('`<style>${f.content}</style>`')
  })
})

// ================================================================ F4

describe('F4 手机简易模式行内输入与外部状态同步（simple-mode.tsx）', () => {
  it('静态核验：simple-mode.tsx 不再使用非受控 defaultValue，改用受控 value + onChange 实时同步', () => {
    const src = readFileSync(resolve(ADMIN_ROOT, 'src/app/editor/simple-mode.tsx'), 'utf8')
    expect(src).not.toMatch(/\bdefaultValue\b/)
    // 行内输入需绑定受控 value（prop 或 common 对象字段）与 onChange，并调用 applyInlineTextEdit
    expect(src).toMatch(/\bvalue\s*[:{,]|\bvalue\s*\}/)
    expect(src).toMatch(/\bonChange\s*[:=]/)
    expect(src).toContain('applyInlineTextEdit')
  })

  it('行为核验：SimpleMode 可正常渲染，且外部更新 page（如 AI 改写）后行内编辑基于最新状态', () => {
    const page1: PageData = {
      root: { props: { title: 'Home' } },
      content: [block('Hero', 'hero-1', { headline: 'Initial headline' }), block('InquiryForm', 'inq-1')],
    } as PageData
    const intlProps = { locale: 'zh-CN', timeZone: 'UTC', messages: MESSAGES['zh-CN'] } as unknown as Parameters<typeof NextIntlClientProvider>[0]
    const html1 = renderToStaticMarkup(
      h(NextIntlClientProvider, intlProps, h(SimpleMode, { page: page1, locale: 'zh-CN', requiredBlockIds: ['inq-1'], onChange: () => {} })),
    )
    expect(html1).toContain('hero-1')
    expect(html1).toContain('inq-1')

    // 模拟外部更新（如 AI 改写）后继续行内受控编辑，基于最新 page 产出结果
    const aiUpdated = applyInlineTextEdit(page1, 'hero-1', 'headline', 'AI rewritten headline')
    const userEdited = applyInlineTextEdit(aiUpdated, 'hero-1', 'headline', 'AI rewritten headline!')
    expect((userEdited.content as unknown as { props: { headline: string } }[])[0]!.props.headline).toBe('AI rewritten headline!')
  })
})
