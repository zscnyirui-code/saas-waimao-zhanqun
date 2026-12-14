import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  canRollbackRelease,
  MAX_RETAINED_RELEASES,
  validateScheduledPublishAt,
} from '../src/app/site/releases/release-controls'

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('SITE-DELIVERY-ROLLBACK-UI · D08 定时发布排期、版本回滚与质检报告工作台', () => {
  it('release-controls 不声明 use client，准确校验定时发布时间窗口与回滚资格', () => {
    const src = readFileSync(path.join(ADMIN_ROOT, 'src/app/site/releases/release-controls.ts'), 'utf8').trimStart()
    expect(src.startsWith("'use client'") || src.startsWith('"use client"')).toBe(false)
    expect(MAX_RETAINED_RELEASES).toBe(10)

    const nowMs = Date.parse('2026-12-14T12:00:00.000Z')
    expect(validateScheduledPublishAt('', nowMs)).toEqual({ ok: false, reasonCode: 'empty' })
    expect(validateScheduledPublishAt('not-a-date', nowMs)).toEqual({ ok: false, reasonCode: 'invalid' })
    expect(validateScheduledPublishAt('2026-12-14T12:02:00.000Z', nowMs)).toEqual({ ok: false, reasonCode: 'too_soon' })
    expect(validateScheduledPublishAt('2027-02-01T12:00:00.000Z', nowMs)).toEqual({ ok: false, reasonCode: 'too_far' })

    const okRes = validateScheduledPublishAt('2026-12-14T14:00:00.000Z', nowMs)
    expect(okRes.ok).toBe(true)

    expect(
      canRollbackRelease(
        { id: 'rel-2', status: 'PUBLISHED', scope: 'full', qaSummary: 'PASS', createdAt: '2026-12-14T10:00:00Z' },
        'rel-2',
      ),
    ).toBe(false)
    expect(
      canRollbackRelease(
        { id: 'rel-1', status: 'PUBLISHED', scope: 'full', qaSummary: 'PASS', createdAt: '2026-12-13T10:00:00Z' },
        'rel-2',
      ),
    ).toBe(true)
    expect(
      canRollbackRelease(
        { id: 'rel-0', status: 'FAILED', scope: 'full', qaSummary: 'BLOCKED', createdAt: '2026-12-12T10:00:00Z' },
        'rel-2',
      ),
    ).toBe(false)
  })

  it('SiteReleasesWorkbench 挂载在 /site/releases，支持定时发布、原生 dialog 回滚二次确认与 44px 触控区', () => {
    const pageSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/site/releases/page.tsx'), 'utf8')
    const wbSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/site/releases/releases-workbench.tsx'), 'utf8')

    expect(pageSrc).toContain('SiteReleasesWorkbench')
    expect(wbSrc).toContain('datetime-local')
    expect(wbSrc).toContain('<dialog')
    expect(wbSrc).toContain('showModal')
    expect(wbSrc).toContain('min-h-11')
    expect(wbSrc).toContain('role="alert"')
    expect(wbSrc).toContain('role="status"')
  })
})
