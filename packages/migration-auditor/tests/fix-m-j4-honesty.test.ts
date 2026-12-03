// FIX-M-J4 如实标注验收测试（J2-03：由独立测试作者编写，实现者不得修改）。
// 依据：docs/engineering/reviews/M-J4-cross-review.md 中级发现“预览与金丝雀只是内存模拟，文档写成已实现”。
//
// 约定：指南 docs/engineering/ENV-AND-RELEASE-GUIDE.md 中
//   - 描述 `preview` 环境的那一条（含 “`preview`” 的列表行）必须如实写出“内存模拟”或“未在真实环境验证”；
//   - “金丝雀发布与回滚演练”那一条必须如实写出“内存模拟”或“未在真实环境验证”；
//   - 全文须引用阻塞项编号（B-xxx）说明真实预览/金丝雀待何条件落地；
//   - 不得再出现“随每个 PR 自动派生”这类把未实现能力写成既成事实的说法，除非同一行带上述如实标注。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
const GUIDE = resolve(REPO_ROOT, 'docs/engineering/ENV-AND-RELEASE-GUIDE.md')
const HONEST = /内存模拟|未在真实环境验证/

const lines = (): string[] => readFileSync(GUIDE, 'utf8').split('\n')

describe('FIX-M-J4 环境与发布指南如实标注预览与金丝雀', () => {
  it('preview 环境条目写明“内存模拟”或“未在真实环境验证”', () => {
    const previewLines = lines().filter((l) => l.includes('`preview`'))
    expect(previewLines.length).toBeGreaterThan(0)
    for (const l of previewLines) expect(l).toMatch(HONEST)
  })

  it('金丝雀发布与回滚演练条目写明“内存模拟”或“未在真实环境验证”', () => {
    const canaryLines = lines().filter((l) => l.includes('金丝雀发布与回滚演练'))
    expect(canaryLines.length).toBeGreaterThan(0)
    for (const l of canaryLines) expect(l).toMatch(HONEST)
  })

  it('“随每个 PR 自动派生”之类的既成事实说法不得不加标注', () => {
    for (const l of lines()) {
      if (/随每个\s*PR\s*自动|自动派生|立即触发瞬时回滚/.test(l)) expect(l).toMatch(HONEST)
    }
  })

  it('指南引用阻塞项编号说明真实环境落地条件', () => {
    expect(readFileSync(GUIDE, 'utf8')).toMatch(/\bB-\d{3}\b/)
  })
})
