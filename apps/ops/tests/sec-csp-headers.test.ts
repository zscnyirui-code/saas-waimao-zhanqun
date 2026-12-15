import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const APPS = [
  { name: 'admin', configPath: 'apps/admin/next.config.ts', allowBlobFrame: true },
  { name: 'www', configPath: 'apps/www/next.config.ts', allowBlobFrame: false },
  { name: 'ops', configPath: 'apps/ops/next.config.ts', allowBlobFrame: false },
] as const

describe('SEC-CSP-HEADERS · 三端 Next 应用补齐 Content-Security-Policy 安全响应头', () => {
  for (const app of APPS) {
    it(`${app.name} next.config.ts 配置了完整的 Content-Security-Policy 且保留核心防劫持指令`, () => {
      const src = readFileSync(path.join(REPO_ROOT, app.configPath), 'utf8')
      expect(src).toMatch(/key:\s*['"]Content-Security-Policy['"]/)
      expect(src).toContain("default-src 'self'")
      expect(src).toContain("frame-ancestors 'none'")
      expect(src).toContain("object-src 'none'")
      expect(src).toContain("base-uri 'self'")
      expect(src).toContain("form-action 'self'")
      expect(src).not.toContain("'unsafe-eval'")
      if (app.allowBlobFrame) {
        expect(src).toContain("frame-src 'self' blob:")
      } else {
        expect(src).toContain("frame-src 'none'")
      }
    })
  }
})
