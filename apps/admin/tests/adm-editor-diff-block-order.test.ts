// C3-08：仅提供合成的、已获准比较的两份快照。走实际 versionDiffAction、
// describeVersionDiff 和两个已有摘要视图；不连接数据库、不保存也不还原。
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditConflictCard } from '@/app/editor/edit-conflict-card'
import { versionDiffAction } from '@/app/editor/lifecycle-actions'
import { LifecyclePanel } from '@/app/editor/lifecycle-panel'

const { session, connect } = vi.hoisted(() => ({ session: vi.fn(), connect: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: session }))
vi.mock('@/server/db', () => ({ getDb: connect }))
const member = { tenantId: 'c3080000-0000-4000-8000-000000000001', userId: 'c3080000-0000-4000-8000-000000000002' }
const pageId = 'c3080000-0000-4000-8000-000000000003'
const network = vi.fn()
type Locale = 'zh-CN' | 'en'
type Node = { type: string; props: Record<string, unknown> }
const hero = (headline = 'OFFLINE_FIXTURE_A'): Node => ({ type: 'Hero', props: { id: 'top', headline, media: { kind: 'none' }, align: 'start' } })
const spacer = (id: string): Node => ({ type: 'Spacer', props: { id, size: 'md', divider: false } })
const section = (...children: Node[]): Node => ({
  type: 'Section',
  props: { id: 'grid', background: 'default', width: 'container', padding: 'normal', children },
})
const page = (content: Node[], title = 'OFFLINE_FIXTURE_TITLE') => ({ root: { props: { title } }, content })
const z = spacer('z-tail'),
  a = spacer('a-first'),
  m = spacer('m-mid')
const start = page([hero(), z, a, m])
const moved = page([hero(), a, z, m])
const versions = [
  { version: 8, authorType: 'USER', createdAt: '2026-12-02T02:00:00.000Z' },
  { version: 4, authorType: 'USER', createdAt: '2026-12-01T02:00:00.000Z' },
] as const

beforeEach(() => {
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(Error('Offline')))
  session.mockReset().mockResolvedValue(member)
  connect.mockReset()
})
afterEach(() => {
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

for (const ui of ['zh-CN', 'en'] as const) {
  const zh = ui === 'zh-CN'
  const order = zh ? /顺序|重排|重新排|调序|次序|位置.*(?:变化|调整|变更)/ : /\b(?:re-?order(?:ed|ing)?|order(?:ing)?|rearrang(?:ed|ement)|sequence|moved)\b/i
  const same = zh ? '该语言内容无差异' : 'No differences in this locale'
  const added = zh ? /新增区块/ : /Added block/
  const removed = zh ? /删除区块/ : /Removed block/
  const updated = zh ? /修改区块/ : /Updated block/
  type Locales = Partial<Record<Locale, ReturnType<typeof page>>>
  async function compare(before: Locales, after: Locales, locale: Locale = ui) {
    // 行的返回次序不等于比较次序；每条记录都具有独立对象，不能依赖实例身份。
    const rows = structuredClone([
      { version: 8, data: { schemaVersion: 1, locales: after } },
      { version: 4, data: { schemaVersion: 1, locales: before } },
    ])
    const original = structuredClone(rows)
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ allowed: true }] })
      .mockResolvedValueOnce({ rows })
    const asTenant = vi.fn((_ctx: unknown, run: (tx: { query: typeof query }) => Promise<unknown>) => run({ query }))
    connect.mockResolvedValue({ asTenant })
    const result = await versionDiffAction(pageId, 4, 8, locale, ui)
    expect(asTenant).toHaveBeenCalledWith({ ...member, actor: 'MEMBER', readOnly: true }, expect.any(Function))
    expect(query).toHaveBeenCalledTimes(2)
    for (const [sql] of query.mock.calls) expect(sql).toMatch(/^\s*SELECT\b/i)
    expect(rows).toStrictEqual(original)
    if (!result.ok) throw Error('Expected comparison')
    expect(result).toStrictEqual({
      ok: true,
      diff: {
        fromVersion: 4,
        toVersion: 8,
        locale,
        addedBlocks: expect.any(Array),
        removedBlocks: expect.any(Array),
        changedBlocks: expect.any(Array),
        rootChanged: expect.any(Boolean),
        summaryLines: expect.any(Array),
      },
    })
    expect(JSON.stringify(result)).not.toContain('OFFLINE_FIXTURE')
    return result.diff
  }
  function local(before: ReturnType<typeof page>, after: ReturnType<typeof page>) {
    return compare({ [ui]: before }, { [ui]: after })
  }
  function reordered(lines: string[]) {
    expect(lines).not.toContain(same)
    expect(lines.filter((line) => order.test(line))).toHaveLength(1)
    expect(lines.find((line) => order.test(line))).toMatch(zh ? /区块|模块|板块/ : /\bblocks?\b/i)
  }

  it(ui + ' · 首尾不变，仅中间同类区块按 ID 对调，原历史栏与冲突卡都要报告顺序', async () => {
    const diff = await local(start, moved)
    expect(diff).toMatchObject({ addedBlocks: [], removedBlocks: [], changedBlocks: [], rootChanged: false })
    const history = renderToStaticMarkup(
      h(LifecyclePanel, {
        locale: ui,
        currentPageId: pageId,
        autosave: { kind: 'idle', version: 8 },
        lock: { locked: false },
        pages: [],
        versions,
        historyStatus: 'ready',
        diff,
      }),
    )
    const conflict = renderToStaticMarkup(
      h(EditConflictCard, {
        locale: ui,
        baseVersion: 4,
        currentVersion: 8,
        versions,
        canCompare: true,
        comparing: false,
        diff,
        diffError: null,
        onCompare: vi.fn(),
        onOpenLatest: vi.fn(),
      }),
    )
    reordered(diff.summaryLines)
    for (const html of [history, conflict]) {
      expect(html).toMatch(order)
      expect(html).not.toContain(same)
      expect(html).not.toContain('OFFLINE_FIXTURE')
    }
  })

  it(ui + ' · 插删、内容修改、根设置和公共区块重排同时发生，不吞掉任何原有类别', async () => {
    const diff = await local(start, page([a, spacer('new'), hero('OFFLINE_FIXTURE_B'), z], 'OFFLINE_FIXTURE_RENAMED'))
    expect(diff).toMatchObject({ addedBlocks: ['new'], removedBlocks: ['m-mid'], changedBlocks: ['top'], rootChanged: true })
    const text = diff.summaryLines.join('\n')
    for (const label of [added, removed, updated, /headline/, zh ? /页面基础设置/ : /Page metadata/]) expect(text).toMatch(label)
    reordered(diff.summaryLines)
  })

  it(ui + ' · 内容语种与界面语种独立；只按选中的另一语种识别非字典序移动', async () => {
    const other = zh ? 'en' : 'zh-CN'
    const diff = await compare({ [ui]: start, [other]: moved }, { [ui]: start, [other]: start }, other)
    expect(diff.changedBlocks).toStrictEqual([])
    reordered(diff.summaryLines)
  })

  it(ui + ' · 相同的非字典序内容仍无差异，不混入另一语种的排序', async () => {
    const other = zh ? 'en' : 'zh-CN'
    const diff = await compare({ [ui]: start, [other]: start }, { [ui]: start, [other]: moved })
    expect(diff.summaryLines).toStrictEqual([same])
  })

  it(ui + ' · 前方插入和中间删除导致位置偏移，但共有区块相对顺序未变', async () => {
    const diff = await local(start, page([spacer('new'), hero(), z, m]))
    expect(diff).toMatchObject({ addedBlocks: ['new'], removedBlocks: ['a-first'], changedBlocks: [], rootChanged: false })
    expect(diff.summaryLines).toHaveLength(2)
    expect(diff.summaryLines.join('\n')).not.toMatch(order)
    expect(diff.summaryLines.join('\n')).toMatch(added)
    expect(diff.summaryLines.join('\n')).toMatch(removed)
  })

  it(ui + ' · 仅改插槽内部次序保留父区块 children 字段提示，不报告顶层重排', async () => {
    const diff = await local(page([hero(), section(z, a), m]), page([hero(), section(a, z), m]))
    expect(diff).toMatchObject({ addedBlocks: [], removedBlocks: [], changedBlocks: ['grid'], rootChanged: false })
    expect(diff.summaryLines).toHaveLength(1)
    expect(diff.summaryLines[0]).toMatch(/children/)
    expect(diff.summaryLines[0]).not.toMatch(order)
  })

  it(ui + ' · 新增整个语言不与其他语言比较，只有新增与原基础设置差异', async () => {
    const other = zh ? 'en' : 'zh-CN'
    const diff = await compare({ [other]: moved }, { [other]: moved, [ui]: start })
    expect(diff).toMatchObject({ addedBlocks: ['top', 'z-tail', 'a-first', 'm-mid'], removedBlocks: [], changedBlocks: [], rootChanged: true })
    expect(diff.summaryLines.join('\n')).not.toMatch(order)
    expect(diff.summaryLines).toHaveLength(5)
  })
}
