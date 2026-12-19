// ADM-TOKENS-A11Y-FIX 独立验收测试（J2-03 测试先行）：
// 覆盖 2026-12-15 遗漏核查报告 §5：
//   1. 编辑器 Puck 覆盖层（fields.tsx / block-preview.tsx / editor-overrides.tsx / placeholder.tsx）清零硬编码 hex 色值，
//      全部使用 globals.css Tokens v2 CSS 变量（var(--color-*)）；
//   2. variant-picker.tsx 使用 var(--color-brand, #4f46e5) 兼容既有 c3-puck-dnd-canvas 锁测，其余色值全部使用 var(--color-*)；
//   3. 共享 Button 原语（components/ui/button.tsx）sm / default / icon 均满足 >=44px 触控目标（min-h-11 / size-11）。

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buttonVariants } from '@/components/ui/button'

const here = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = join(here, '../src')

/** 去掉单行/多行注释后再检查字面 hex 色值，避免注释里的色值说明误报 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('ADM-TOKENS-A11Y-FIX Tokens v2 色值变量与触控目标 >=44px', () => {
  it('1. 编辑器 4 个核心覆写文件（fields / block-preview / editor-overrides / placeholder）代码体零硬编码 hex 色值', () => {
    const files = ['editor/fields.tsx', 'editor/block-preview.tsx', 'editor/editor-overrides.tsx', 'editor/placeholder.tsx']
    for (const rel of files) {
      const codeOnly = stripComments(readFileSync(join(ADMIN_SRC, rel), 'utf8'))
      const hexMatches = codeOnly.match(/#[0-9a-fA-F]{3,6}\b/g) ?? []
      expect(hexMatches, `${rel} 不应包含硬编码 hex 色值`).toEqual([])
      expect(codeOnly, `${rel} 应使用 Tokens v2 CSS 变量`).toMatch(/var\(--color-/)
    }
  })

  it('2. variant-picker.tsx 所有样式均使用 var(--color-*)，仅允许 var(--color-brand, #4f46e5) 兼容既有锁测', () => {
    const codeOnly = stripComments(readFileSync(join(ADMIN_SRC, 'editor/variant-picker.tsx'), 'utf8'))
    const withoutFallback = codeOnly.replace(/var\(--color-brand,\s*#4f46e5\)/g, 'var(--color-brand)')
    const hexMatches = withoutFallback.match(/#[0-9a-fA-F]{3,6}\b/g) ?? []
    expect(hexMatches).toEqual([])
    expect(codeOnly).toContain('var(--color-brand, #4f46e5)')
  })

  it('3. Button 原语的 sm / default / icon 尺寸均满足 >=44px 最小触控目标', () => {
    expect(buttonVariants({ size: 'sm' })).toContain('min-h-11')
    expect(buttonVariants({ size: 'default' })).toContain('min-h-11')
    expect(buttonVariants({ size: 'icon' })).toMatch(/\b(size-11|min-h-11)\b/)
  })
})
