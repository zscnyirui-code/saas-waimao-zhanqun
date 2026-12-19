// @vitest-environment happy-dom
// Wave 4 Track-2 P1 ADM-EDITOR-TOKENS-V2 独立验收测试（J2-03）：
// 核验 apps/admin/src/editor/{block-preview,editor-overrides,fields,placeholder,variant-picker}.tsx
// 清理全部硬编码 rgb()/rgba()/hsl()/hsla()/#hex 色值，统一接入 @platform/design-tokens（Tokens v2 01 Slate Daylight）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHADOW_TOKENS } from '@platform/design-tokens'
import { coreRegistry } from '@platform/sitespec'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildCanvasStylesheet, buildCanvasThemeVars, defaultBaseTheme } from '@/editor/block-preview'
import { createEditorOverrides } from '@/editor/editor-overrides'

const HERE = dirname(fileURLToPath(import.meta.url))
const EDITOR_DIR = resolve(HERE, '../src/editor')

const STRICT_ZERO_HEX_FILES = ['block-preview.tsx', 'editor-overrides.tsx', 'fields.tsx', 'placeholder.tsx'] as const
const ALL_TARGET_EDITOR_FILES = [...STRICT_ZERO_HEX_FILES, 'variant-picker.tsx'] as const

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('ADM-EDITOR-TOKENS-V2 · Puck 编辑器覆盖层、字段控件与画布样式接入 Tokens v2 验收', () => {
  it('1. 目标编辑器源码剥离注释后零 rgb/rgba/hsl/hsla 字面量，且严禁残留未授权 #hex 硬编码色值', () => {
    for (const file of ALL_TARGET_EDITOR_FILES) {
      const code = stripComments(readFileSync(resolve(EDITOR_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 rgb/rgba/hsl/hsla 色值`).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i)
    }

    for (const file of STRICT_ZERO_HEX_FILES) {
      const code = stripComments(readFileSync(resolve(EDITOR_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 #hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    const variantPickerCode = stripComments(readFileSync(resolve(EDITOR_DIR, 'variant-picker.tsx'), 'utf8')).replace(
      /var\(--color-brand,\s*#4f46e5\)/gi,
      'var(--color-brand)',
    )
    expect(variantPickerCode, 'variant-picker.tsx 除 var(--color-brand, #4f46e5) 兜底外禁止硬编码 #hex 色值').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('2. buildCanvasThemeVars 复用 @platform/design-tokens 的 SHADOW_TOKENS 映射 none / soft / strong 阴影', () => {
    const baseTokens = defaultBaseTheme().tokens

    expect(buildCanvasThemeVars({ ...baseTokens, shadow: 'none' })['--shadow-card']).toBe('none')
    expect(buildCanvasThemeVars({ ...baseTokens, shadow: 'soft' })['--shadow-card']).toBe(SHADOW_TOKENS['--shadow-card'])
    expect(buildCanvasThemeVars({ ...baseTokens, shadow: 'strong' })['--shadow-card']).toBe(SHADOW_TOKENS['--shadow-floating'])
  })

  it('3. buildCanvasStylesheet 零硬编码色值，统一引用 Tokens v2 变量', () => {
    const css = buildCanvasStylesheet()

    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    expect(css).toContain('var(--color-focus-ring)')
    expect(css).toContain('var(--color-brand-soft)')
    expect(css).toContain('var(--color-brand)')
    expect(css).toContain('var(--color-ink)')
  })

  it('4. createEditorOverrides 选中与悬停态渲染 [data-overlay-badge]，背景与文字使用 --color-brand / --color-on-brand', () => {
    const overrides = createEditorOverrides({
      locale: 'zh-CN',
      requiredBlockIds: ['hero-1'],
      registry: coreRegistry,
    })
    const Overlay = overrides.componentOverlay
    expect(typeof Overlay).toBe('function')
    if (!Overlay) return

    const idleHtml = renderToStaticMarkup(
      h(
        Overlay,
        {
          hover: false,
          isSelected: false,
          componentId: 'hero-1',
          componentType: 'Hero',
        } as Parameters<typeof Overlay>[0],
        h('div', null, 'preview'),
      ),
    )
    expect(idleHtml).not.toContain('data-overlay-badge=')

    for (const state of [
      { hover: true, isSelected: false },
      { hover: false, isSelected: true },
    ]) {
      const activeHtml = renderToStaticMarkup(
        h(
          Overlay,
          {
            ...state,
            componentId: 'hero-1',
            componentType: 'Hero',
          } as Parameters<typeof Overlay>[0],
          h('div', null, 'preview'),
        ),
      )
      expect(activeHtml).toContain('data-overlay-badge="hero-1"')
      expect(activeHtml).toContain('var(--color-brand)')
      expect(activeHtml).toContain('var(--color-on-brand)')
    }
  })
})
