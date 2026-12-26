// A7-01: the help center ships task guides (domain, social, payments) in zh-CN and en, each with a screenshot of our own page.
import { statSync } from 'node:fs'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import en from '@/app/help/messages.en.json'
import zh from '@/app/help/messages.zh-CN.json'
import { TaskGuides } from '@/app/help/task-guides'

it.each([
  ['en', en],
  ['zh-CN', zh],
] as const)('shows each task guide with a small screenshot and alt text (%s)', (locale, messages) => {
  const html = renderToStaticMarkup(h(TaskGuides, { locale, copy: messages.taskGuides }))
  for (const key of ['domain', 'social', 'payments']) {
    const src = `/help-images/${key}-${locale === 'en' ? 'en' : 'zh'}.jpg`
    expect(html).toContain(`src="${src}"`)
    expect(statSync(new URL(`../public${src}`, import.meta.url)).size).toBeLessThan(120_000)
  }
  for (const guide of messages.taskGuides.guides) {
    expect(guide.alt.length).toBeGreaterThan(8)
    expect(guide.steps.length).toBeGreaterThan(1)
  }
})
