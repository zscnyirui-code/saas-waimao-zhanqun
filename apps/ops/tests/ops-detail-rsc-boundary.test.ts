import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseJitState, parseTicketStatus } from '../src/components/workbench/detail-state'

const OPS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OPS_SRC = path.join(OPS_ROOT, 'src')

function collectPageFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectPageFiles(full))
    } else if (entry.isFile() && entry.name === 'page.tsx') {
      out.push(full)
    }
  }
  return out
}

function resolveAliasedModule(specifier: string): string | null {
  if (!specifier.startsWith('@/')) return null
  const base = path.join(OPS_SRC, specifier.slice(2))
  for (const ext of ['.ts', '.tsx']) {
    try {
      readFileSync(`${base}${ext}`, 'utf8')
      return `${base}${ext}`
    } catch {
      // try next extension
    }
  }
  return null
}

function isUseClientModule(filePath: string): boolean {
  const src = readFileSync(filePath, 'utf8').trimStart()
  return src.startsWith("'use client'") || src.startsWith('"use client"')
}

describe('FIX-OPS-DETAIL-RSC-BOUNDARY · 运营台详情页服务端渲染边界', () => {
  it('detail-state 模块不得声明 use client，且状态解析函数覆盖所有合法与非法输入', () => {
    const stateFile = path.join(OPS_SRC, 'components/workbench/detail-state.ts')
    expect(isUseClientModule(stateFile)).toBe(false)

    expect(parseJitState(undefined)).toBe('unrequested')
    expect(parseJitState('')).toBe('unrequested')
    expect(parseJitState('unknown')).toBe('unrequested')
    expect(parseJitState('pending_approval')).toBe('pending_approval')
    expect(parseJitState('authorized')).toBe('authorized')
    expect(parseJitState(['authorized', 'unrequested'])).toBe('authorized')

    expect(parseTicketStatus(undefined)).toBe('unassigned')
    expect(parseTicketStatus('')).toBe('unassigned')
    expect(parseTicketStatus('invalid')).toBe('unassigned')
    expect(parseTicketStatus('in_progress')).toBe('in_progress')
    expect(parseTicketStatus('replied')).toBe('replied')
    expect(parseTicketStatus('email_failed_degraded')).toBe('email_failed_degraded')
    expect(parseTicketStatus(['replied', 'unassigned'])).toBe('replied')
  })

  it('apps/ops 所有服务端 page.tsx 均不得从 use client 模块导入小写工具/解析函数', () => {
    const pageFiles = collectPageFiles(path.join(OPS_SRC, 'app'))
    expect(pageFiles.length).toBeGreaterThanOrEqual(4)

    const importRe = /import\s+\{([^}]+)\}\s+from\s+['"](@\/[^'"]+)['"]/g
    for (const pageFile of pageFiles) {
      if (isUseClientModule(pageFile)) continue
      const content = readFileSync(pageFile, 'utf8')
      for (const match of content.matchAll(importRe)) {
        const rawSpec = match[1] ?? ''
        const modPath = match[2] ?? ''
        const names = rawSpec
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== '' && !part.startsWith('type '))
          .map((part) => (part.split(/\s+as\s+/)[0] ?? '').trim())
          .filter((name) => name !== '')
        const target = resolveAliasedModule(modPath)
        if (!target || !isUseClientModule(target)) continue

        for (const name of names) {
          expect(
            name,
            `${path.relative(OPS_ROOT, pageFile)} 不得从 client 模块 ${modPath} 导入非组件函数 ${name}`,
          ).toMatch(/^[A-Z]/)
        }
      }
    }
  })

  it('租户详情页与工单详情页显式从 detail-state 导入解析函数', () => {
    const tenantPage = readFileSync(path.join(OPS_SRC, 'app/tenants/[tenantId]/page.tsx'), 'utf8')
    const ticketPage = readFileSync(path.join(OPS_SRC, 'app/tickets/[ticketId]/page.tsx'), 'utf8')

    expect(tenantPage).toMatch(/import\s+\{\s*parseJitState\s*\}\s+from\s+['"]@\/components\/workbench\/detail-state['"]/)
    expect(ticketPage).toMatch(/import\s+\{\s*parseTicketStatus\s*\}\s+from\s+['"]@\/components\/workbench\/detail-state['"]/)
  })
})
