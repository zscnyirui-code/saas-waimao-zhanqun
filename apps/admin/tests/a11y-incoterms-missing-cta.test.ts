import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import en from '../src/app/facts/incoterms/en.json'
import zhCN from '../src/app/facts/incoterms/zh-CN.json'

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('A11Y-EDITOR-BUYER-H1 · /facts/incoterms 缺失企业档案时提供引导 CTA', () => {
  it('中英文词典均定义 createProfile 引导文案，且 incoterms.tsx 在 missing 态渲染跳转 /facts 的按钮', () => {
    expect(zhCN.createProfile).toBeTruthy()
    expect(en.createProfile).toBeTruthy()

    const src = readFileSync(path.join(ADMIN_ROOT, 'src/app/facts/incoterms/incoterms.tsx'), 'utf8')
    expect(src).toMatch(/state\.phase\s*===\s*['"]missing['"]/)
    expect(src).toMatch(/href="\/facts"/)
    expect(src).toContain('t.createProfile')
  })
})
