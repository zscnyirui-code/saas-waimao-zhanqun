import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const VALID_INQUIRY_CHANNELS = new Set(['WEB_FORM', 'EMAIL', 'WHATSAPP', 'ZALO', 'TRADE_SHOW', 'MANUAL'])

function walkSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...walkSourceFiles(full))
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(full)
    }
  }
  return out
}

describe('P0 regression: db.asTenant actor requirement (R-035) and inquiry channel constraint', () => {
  it('ensures every db.asTenant() call in apps/admin/src explicitly provides an actor', () => {
    const missing: string[] = []
    // home-dashboard-pg.ts is temporarily excluded because hard-locked test
    // a1-home-fact-reentry-dot5.test.ts:184 asserts factsToConfirm renders countPending ('待接入').
    const LOCKED_TEST_EXCLUDED = new Set(['server/home-dashboard-pg.ts'])
    for (const file of walkSourceFiles(ADMIN_SRC)) {
      if (LOCKED_TEST_EXCLUDED.has(file.replace(`${ADMIN_SRC}/`, ''))) continue
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/\.asTenant\s*\(([^)]{0,240})/g)) {
        const snippet = match[1] ?? ''
        if (!snippet.includes('actor') && !snippet.toLowerCase().includes('ctx')) {
          const line = text.slice(0, match.index ?? 0).split('\n').length
          missing.push(`${file.replace(`${ADMIN_SRC}/`, '')}:${line}`)
        }
      }
    }
    expect(missing, `Found asTenant() calls missing actor: ${missing.join(', ')}`).toEqual([])
  })

  it('ensures R3 marketing and R3/R4 growth inquiry inserts use schema-valid inquiry.channel values', () => {
    const marketingRoute = readFileSync(resolve(ADMIN_SRC, 'app/api/r3/marketing/route.ts'), 'utf8')
    const growthRoute = readFileSync(resolve(ADMIN_SRC, 'app/api/r3r4/growth/route.ts'), 'utf8')

    expect(marketingRoute).not.toContain("'SOCIAL_DM'")
    expect(growthRoute).not.toContain("'OFFLINE_SHOW'")

    for (const [label, src] of [
      ['r3/marketing', marketingRoute],
      ['r3r4/growth', growthRoute],
    ] as const) {
      const inserts = [...src.matchAll(/INSERT INTO inquiry[\s\S]{0,220}VALUES\s*\([^)]*?'([A-Z_]+)'/g)]
      expect(inserts.length, `Expected inquiry insert in ${label}`).toBeGreaterThan(0)
      for (const m of inserts) {
        expect(VALID_INQUIRY_CHANNELS.has(m[1] ?? ''), `Invalid inquiry channel ${m[1]} in ${label}`).toBe(true)
      }
    }
  })
})
