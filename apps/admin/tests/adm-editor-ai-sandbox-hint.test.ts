// ADM-EDITOR-AI-SANDBOX-HINT（C3-14、c3-puck-c-spec §B.4）：验收真实面板，既不调用提议器也不写入页面。
// development 是 next-intl 的包导出条件，仅设 NODE_ENV 仍可能走生产版。用仓库已有的 tsx 在独立进程
// 同时加载 Provider 与组件，避免 Vitest 已缓存的默认导出或全局配置影响其他测试。
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'

const renderPanels = `
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import { MESSAGES } from '@platform/i18n'
import { AiPanel } from './src/app/editor/ai-panel.tsx'

// tsx 在 jsx: preserve 的项目使用经典 JSX 运行时。
globalThis.React = React
const h = React.createElement
const results = ['en', 'zh-CN'].map(locale => {
  const errors = []
  const html = renderToStaticMarkup(
    h(NextIntlClientProvider, {
      locale, timeZone: 'UTC', messages: MESSAGES[locale], onError(error) { errors.push(error.message) }
    }, h(AiPanel, { data: { content: [], root: {} }, locale, onReplace() { throw Error('unexpected edit') } }))
  )
  return { locale, errors, html }
})
process.stdout.write(JSON.stringify(results))
`
const notes = {
  en: 'This is the sandbox proposer (fixed rules, not a real model). It only understands "change the headline to X" and "hide <block name>". Proposals are previewed first; the page changes only after you apply.',
  'zh-CN': '当前是沙盒提议器（固定规则，不是真实模型），目前只认“把标题改成 X”和“隐藏 区块名”。提议先预览，应用后才改页面。',
}

describe('C3-14 · 沙盒说明是完整的纯文本，不是 ICU 标签', () => {
  let panels: { locale: string; errors: string[]; html: string }[]
  beforeAll(() => {
    panels = JSON.parse(
      execFileSync(process.execPath, ['--conditions=development', '--import', 'tsx', '--input-type=module'], {
        cwd: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
        env: { NODE_ENV: 'development' },
        input: renderPanels,
        encoding: 'utf8',
        timeout: 20000,
      }),
    )
  }, 25000)

  it.each(Object.entries(notes))('%s 显示原文和先预览再应用规则，无翻译错误', (locale, note) => {
    const panel = panels.find((item) => item.locale === locale)
    if (!panel) throw new Error('未渲染：' + locale)
    expect.soft(panel.errors).toEqual([])
    expect.soft(panel.html).not.toContain('editor.aiSandboxNote')
    expect(panel.html).not.toMatch(/<block\b/i)
    expect(panel.html).toContain('>' + renderToStaticMarkup(note) + '<')
  })
})
