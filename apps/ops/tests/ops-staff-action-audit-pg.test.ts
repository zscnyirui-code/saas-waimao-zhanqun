// @vitest-environment happy-dom
// OPS-STAFF-ACTION-AUDIT-PG 独立验收锁测（J2-03 TDD 先行红灯并一次性锁定 · P0）：
// 1. 服务端唯一写操作入口 submitStaffAction：必填原因（4..2000 字，缺原因或 <4 字抛 reason_required，>2000 字抛 reason_too_long，零落库）；
// 2. 幂等键防重：相同 (staffId, idempotencyKey) 重复提交两次严格只落库一行，第二次幂等返回首条记录（deduplicated: true）；
// 3. 高危动作自动分级：TENANT_FREEZE / EMERGENCY_OFFLINE / TENANT_DELETE / AUTOMATION_GLOBAL_PAUSE / WALLET_MANUAL_ADJUST / STAFF_ROLE_CHANGE
//    强制标记 riskLevel === 'HIGH'（无视客户端传入的低风险覆盖），常规动作设为 'MEDIUM' 或 'NORMAL'；
// 4. 不可篡改审计联动（同时验证注入仓储适配器与全量迁移 PGlite DB_ENTRY=ops 真库回退）：
//    按操作人/租户/动作类型/起止时间/请求编号游标分页查询，严禁泄露业务正文/隐私字段，36 位原始 UUID 脱敏，时间统一按 Asia/Kuala_Lumpur 展示；
// 5. 导出 CSV 留痕与防公式注入：exportStaffAuditCsv 缺原因同样拒绝报 reason_required 且不产出 CSV；合法原因先落 DATA_EXPORT 审计记录，
//    再产出对 = / + / - / @ 前缀安全转义的脱敏 CSV，且可在审计列表中查到该次导出记录；
// 6. 运营台 /staff-audit 专页无障碍与现代 Web 规范：<table> 含 <caption> 与 <th scope="col">，原生 <dialog> 使用 showModal() + aria-labelledby，
//    严禁冗余 role="dialog" 或 aria-modal；Tokens v2 零硬编码色值、全交互控件 min-h-11、1440 桌面与 390 窄屏零横向溢出；
// 7. 完整四态闭环（loading / empty「该时间段没有操作」| "No operations in this time range" / error 保留筛选条件原路重试且重试期不闪空态 /
//    403 forbidden 只读无权提示且隐藏导出写控件）及 messages.zh-CN.json 与 messages.en.json 100% 递归对称、零内部编号泄露。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import StaffAuditErrorBoundary from '../src/app/staff-audit/error'
import StaffAuditLoading from '../src/app/staff-audit/loading'
import enCopy from '../src/app/staff-audit/messages.en.json'
import zhCopy from '../src/app/staff-audit/messages.zh-CN.json'
import OpsStaffAuditPage from '../src/app/staff-audit/page'
import {
  classifyStaffActionRiskLevel,
  createStaffActionIdempotencyKey,
  escapeCsvCellSafe,
  formatMalaysiaAuditDateTime,
  type StaffAuditCursorPage,
  type StaffAuditFilterState,
  toShortEntityRef,
} from '../src/app/staff-audit/staff-audit-model'
import { StaffAuditWorkbench } from '../src/app/staff-audit/staff-audit-workbench'
import {
  createInMemoryStaffActionAuditAdapter,
  exportStaffAuditCsv,
  isStaffActionError,
  queryStaffAuditLogs,
  submitStaffAction,
} from '../src/server/staff-actions'

const { redirectMock, localeRef, cookieTokenRef } = vi.hoisted(() => ({
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  }),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
  cookieTokenRef: { value: undefined as string | undefined },
}))

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === OPS_SESSION_COOKIE && cookieTokenRef.value ? { name, value: cookieTokenRef.value } : undefined),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))

vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const HERE = dirname(fileURLToPath(import.meta.url))
const STAFF_AUDIT_APP_DIR = join(HERE, '../src/app/staff-audit')
const STAFF_ACTIONS_SERVER_FILE = join(HERE, '../src/server/staff-actions.ts')

const STAFF_ALPHA_UUID = 'e2000000-0000-4000-8000-000000000101'
const STAFF_BETA_UUID = 'e2000000-0000-4000-8000-000000000102'
const STAFF_READONLY_UUID = 'e2000000-0000-4000-8000-000000000103'
const TENANT_ONE_UUID = 'a3000000-0000-4000-8000-000000000201'
const TENANT_TWO_UUID = 'b4000000-0000-4000-8000-000000000202'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_SPEC_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O12|O01|O02|O05|O14|I1-\d+|I2-\d+|I3-\d+|I6-\d+|R-\d+|OPS-UI-RETRY-STATE|OPS-STAFF-ACTION-AUDIT-PG)\b|决策\s*\d+|Decision\s*\d+|模拟|假数据|联调原型/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_ALPHA_UUID,
    email: 'ops.auditor@platform.local',
    role: 'OPS_RISK',
    mfaVerified: true,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    ...overrides,
  }
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' })
  if (!secret) throw new Error('expected local session secret')
  return signOpsSession(session, secret)
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function mustQuery<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected selector to match element: ${selector}`)
  return el
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function collectKeyPaths(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  const keys: string[] = []
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeyPaths(v, path))
    } else {
      keys.push(path)
    }
  }
  return keys.sort()
}

function collectStringValues(obj: unknown): string[] {
  if (typeof obj === 'string') return [obj]
  if (Array.isArray(obj)) return obj.flatMap((v) => collectStringValues(v))
  if (obj && typeof obj === 'object') {
    return Object.values(obj as Record<string, unknown>).flatMap((v) => collectStringValues(v))
  }
  return []
}

describe('OPS-STAFF-ACTION-AUDIT-PG · 静态代码规范、Tokens v2 与中英文案对称门禁', () => {
  it('messages.zh-CN.json 与 messages.en.json 键结构 100% 递归对称、英文零中文残留且全量文案零内部规格编号泄露', () => {
    const zhKeys = collectKeyPaths(zhCopy)
    const enKeys = collectKeyPaths(enCopy)
    expect(zhKeys.length).toBeGreaterThan(25)
    expect(enKeys).toEqual(zhKeys)

    expect(zhCopy.states.emptyTitle).toBe('该时间段没有操作')
    expect(enCopy.states.emptyTitle).toBe('No operations in this time range')

    for (const val of collectStringValues(zhCopy)) {
      expect(val).not.toMatch(FORBIDDEN_SPEC_CODE_RE)
    }
    for (const val of collectStringValues(enCopy)) {
      expect(val).not.toMatch(FORBIDDEN_SPEC_CODE_RE)
      expect(val).not.toMatch(CJK_RE)
    }
  })

  it('staff-audit 源码遵循 Tokens v2（零 hex/rgb/hsl、零原始色板、零 100vw/100vh）、纯净 RSC 边界与原生 <dialog> 零冗余 role/aria-modal', () => {
    expect(existsSync(STAFF_ACTIONS_SERVER_FILE)).toBe(true)
    expect(existsSync(STAFF_AUDIT_APP_DIR)).toBe(true)

    const serverSrc = readFileSync(STAFF_ACTIONS_SERVER_FILE, 'utf8')
    expect(serverSrc).not.toMatch(/['"]use client['"]/)

    const files = readdirSync(STAFF_AUDIT_APP_DIR)
    expect(files).toEqual(
      expect.arrayContaining([
        'page.tsx',
        'loading.tsx',
        'error.tsx',
        'ops-route-session.ts',
        'staff-audit-model.ts',
        'staff-audit-export-dialog.tsx',
        'staff-audit-workbench.tsx',
        'messages.zh-CN.json',
        'messages.en.json',
      ]),
    )

    for (const pureRscFile of ['page.tsx', 'loading.tsx', 'ops-route-session.ts', 'staff-audit-model.ts']) {
      const content = readFileSync(join(STAFF_AUDIT_APP_DIR, pureRscFile), 'utf8')
      expect(content).not.toMatch(/['"]use client['"]/)
    }

    for (const name of files) {
      if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue
      const src = readFileSync(join(STAFF_AUDIT_APP_DIR, name), 'utf8')
      expect(src).not.toMatch(HEX_COLOR_RE)
      expect(src).not.toMatch(RGB_HSL_RE)
      expect(src).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(src).not.toMatch(/\b100v[wh]\b/)
      expect(src).not.toMatch(/role\s*=\s*["']dialog["']/)
      expect(src).not.toMatch(/aria-modal/)
    }
  })
})

describe('OPS-STAFF-ACTION-AUDIT-PG · submitStaffAction / queryStaffAuditLogs / exportStaffAuditCsv 核心业务门禁', () => {
  it('① 必填原因校验：空串、纯空白或不足 4 字符立即报 reason_required，超 2000 字符报 reason_too_long，严格零落库', async () => {
    const adapter = createInMemoryStaffActionAuditAdapter({
      now: () => Date.parse('2026-12-17T02:15:00.000Z'),
    })

    for (const invalidReason of ['', '   ', 'abc', '  短  ', '\n\t 123 \t']) {
      await expect(
        submitStaffAction(
          { adapter },
          {
            staffId: STAFF_ALPHA_UUID,
            actionType: 'TENANT_FREEZE',
            tenantId: TENANT_ONE_UUID,
            targetType: 'tenant',
            targetId: TENANT_ONE_UUID,
            reason: invalidReason,
            idempotencyKey: createStaffActionIdempotencyKey('freeze-invalid'),
          },
        ),
      ).rejects.toSatisfy((err: unknown) => isStaffActionError(err) && err.code === 'reason_required')
    }

    await expect(
      submitStaffAction(
        { adapter },
        {
          staffId: STAFF_ALPHA_UUID,
          actionType: 'TICKET_NOTE',
          tenantId: TENANT_ONE_UUID,
          targetType: 'ticket',
          targetId: 'tkt_9001',
          reason: '理'.repeat(2001),
          idempotencyKey: createStaffActionIdempotencyKey('too-long'),
        },
      ),
    ).rejects.toSatisfy((err: unknown) => isStaffActionError(err) && err.code === 'reason_too_long')

    const queried = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID })
    expect(queried.items).toHaveLength(0)
  })

  it('② 幂等键防重与 ③ 高危动作自动分级：相同 (staffId, idempotencyKey) 提交两次只落一行且强制覆盖高危 riskLevel=HIGH', async () => {
    let clockMs = Date.parse('2026-12-17T03:00:00.000Z') // 2026-12-17 11:00:00 UTC+8
    const adapter = createInMemoryStaffActionAuditAdapter({
      now: () => {
        clockMs += 1000
        return clockMs
      },
    })

    for (const highRiskType of [
      'TENANT_FREEZE',
      'EMERGENCY_OFFLINE',
      'TENANT_DELETE',
      'AUTOMATION_GLOBAL_PAUSE',
      'WALLET_MANUAL_ADJUST',
      'STAFF_ROLE_CHANGE',
    ]) {
      expect(classifyStaffActionRiskLevel(highRiskType)).toBe('HIGH')
    }
    expect(classifyStaffActionRiskLevel('DATA_EXPORT')).toBe('MEDIUM')
    expect(classifyStaffActionRiskLevel('TICKET_NOTE')).toBe('NORMAL')

    const idemKey = createStaffActionIdempotencyKey('freeze-idem')
    const first = await submitStaffAction(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'TENANT_FREEZE',
        tenantId: TENANT_ONE_UUID,
        targetType: 'tenant',
        targetId: TENANT_ONE_UUID,
        // 故意传入低风险覆盖与业务隐私正文，验证服务端强制 HIGH 且剥离隐私正文
        riskLevel: 'NORMAL',
        params: {
          freezeScope: 'ALL_DOMAINS',
          ticketCount: 3,
          inquiryBody: 'BUYER SECRET RFQ TEXT MUST NEVER BE PERSISTED',
          customerEmail: 'buyer.secret@private-import.de',
          contactPhone: '+60-12-3456789',
        },
        reason: '核实司法协查函件后执行整站冻结保护',
        idempotencyKey: idemKey,
        requestId: 'req_freeze_20261217_01',
      },
    )

    expect(first.deduplicated).toBe(false)
    expect(first.staffAction.riskLevel).toBe('HIGH')
    expect(first.auditEntry.riskLevel).toBe('HIGH')
    expect(first.auditEntry.requestId).toBe('req_freeze_20261217_01')
    expect(first.auditEntry.occurredAtMalaysia).toBe('2026-12-17 11:00:01 UTC+8')
    expect(JSON.stringify(first)).not.toContain('BUYER SECRET RFQ TEXT')
    expect(JSON.stringify(first)).not.toContain('buyer.secret@private-import.de')
    expect(JSON.stringify(first)).not.toContain('+60-12-3456789')
    expect(JSON.stringify(first.auditEntry)).not.toMatch(RAW_UUID_RE)

    const second = await submitStaffAction(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'TENANT_FREEZE',
        tenantId: TENANT_ONE_UUID,
        targetType: 'tenant',
        targetId: TENANT_ONE_UUID,
        reason: '重复点击提交的第二次请求应当幂等返回首条记录',
        idempotencyKey: idemKey,
        requestId: 'req_freeze_20261217_02_ignored',
      },
    )

    expect(second.deduplicated).toBe(true)
    expect(second.staffAction.id).toBe(first.staffAction.id)
    expect(second.auditEntry.auditShortRef).toBe(first.auditEntry.auditShortRef)
    expect(second.auditEntry.requestId).toBe('req_freeze_20261217_01')
    expect(second.auditEntry.reason).toBe('核实司法协查函件后执行整站冻结保护')

    const list = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID })
    expect(list.items).toHaveLength(1)
  })

  it('④ 多维筛选、游标分页与 ⑤ 带 DATA_EXPORT 留痕的防公式注入 CSV 导出', async () => {
    const timestamps = [
      Date.parse('2026-12-17T01:00:00.000Z'), // 09:00:00 UTC+8
      Date.parse('2026-12-17T04:00:00.000Z'), // 12:00:00 UTC+8
      Date.parse('2026-12-17T07:30:00.000Z'), // 15:30:00 UTC+8
      Date.parse('2026-12-17T08:45:00.000Z'), // 16:45:00 UTC+8
    ]
    let idx = 0
    const adapter = createInMemoryStaffActionAuditAdapter({
      now: () => timestamps[Math.min(idx++, timestamps.length - 1)] ?? Date.now(),
    })

    await submitStaffAction(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'TICKET_NOTE',
        tenantId: TENANT_ONE_UUID,
        targetType: 'ticket',
        targetId: 'tkt_101',
        reason: '=CMD|"/C calc"!A0 核查工单备注防公式注入',
        idempotencyKey: createStaffActionIdempotencyKey('act-1'),
        requestId: 'req_audit_001',
      },
    )

    await submitStaffAction(
      { adapter },
      {
        staffId: STAFF_BETA_UUID,
        actionType: 'EMERGENCY_OFFLINE',
        tenantId: TENANT_TWO_UUID,
        targetType: 'site',
        targetId: TENANT_TWO_UUID,
        reason: '@SUM(1,2) 紧急下线涉诈钓鱼站点',
        idempotencyKey: createStaffActionIdempotencyKey('act-2'),
        requestId: 'req_audit_002',
      },
    )

    await submitStaffAction(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'WALLET_MANUAL_ADJUST',
        tenantId: TENANT_ONE_UUID,
        targetType: 'wallet',
        targetId: 'wlt_303',
        reason: '+10000 人工冲正重复扣减账单差额',
        idempotencyKey: createStaffActionIdempotencyKey('act-3'),
        requestId: 'req_audit_003',
      },
    )

    // 游标分页：每页 2 条，第 1 页返回最新 2 条 + nextCursor，第 2 页返回最旧 1 条
    const page1 = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, limit: 2 })
    expect(page1.items).toHaveLength(2)
    expect(page1.hasMore).toBe(true)
    expect(page1.nextCursor).toBeTruthy()
    expect(page1.items[0]?.requestId).toBe('req_audit_003')
    expect(page1.items[1]?.requestId).toBe('req_audit_002')

    const page2 = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, cursor: page1.nextCursor, limit: 2 })
    expect(page2.items).toHaveLength(1)
    expect(page2.hasMore).toBe(false)
    expect(page2.nextCursor).toBeNull()
    expect(page2.items[0]?.requestId).toBe('req_audit_001')

    // 按操作人脱敏短码、租户短码、动作类型、马来西亚起止时间、请求编号精确筛选
    const alphaShort = toShortEntityRef(STAFF_ALPHA_UUID, 'STF')
    const tenantTwoShort = toShortEntityRef(TENANT_TWO_UUID, 'TNT')

    const byOperator = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, operatorQuery: alphaShort })
    expect(byOperator.items.map((i) => i.requestId)).toEqual(['req_audit_003', 'req_audit_001'])

    const byTenant = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, tenantId: tenantTwoShort })
    expect(byTenant.items.map((i) => i.requestId)).toEqual(['req_audit_002'])

    const byAction = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, actionType: 'EMERGENCY_OFFLINE' })
    expect(byAction.items.map((i) => i.requestId)).toEqual(['req_audit_002'])

    const byTimeWindow = await queryStaffAuditLogs(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        startTime: '2026-12-17T11:00',
        endTime: '2026-12-17T14:00',
      },
    )
    expect(byTimeWindow.items.map((i) => i.requestId)).toEqual(['req_audit_002'])

    const byRequestId = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, requestId: 'req_audit_003' })
    expect(byRequestId.items).toHaveLength(1)
    expect(byRequestId.items[0]?.occurredAtMalaysia).toBe('2026-12-17 15:30:00 UTC+8')

    // CSV 导出：缺原因报 reason_required 且不写 DATA_EXPORT
    await expect(
      exportStaffAuditCsv(
        { adapter },
        {
          staffId: STAFF_ALPHA_UUID,
          reason: 'no',
          idempotencyKey: createStaffActionIdempotencyKey('csv-invalid'),
        },
      ),
    ).rejects.toSatisfy((err: unknown) => isStaffActionError(err) && err.code === 'reason_required')

    expect((await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, actionType: 'DATA_EXPORT' })).items).toHaveLength(0)

    // CSV 公式注入单元测试覆盖 = / + / - / @
    expect(escapeCsvCellSafe('=1+1')).toContain("'=1+1")
    expect(escapeCsvCellSafe('+cmd')).toContain("'+cmd")
    expect(escapeCsvCellSafe('-SUM(A1:A2)')).toContain("'-SUM(A1:A2)")
    expect(escapeCsvCellSafe('@IMPORTXML("http://evil.test")')).toContain("'@IMPORTXML")

    // 合法原因导出 CSV：落一条 DATA_EXPORT，防连点幂等，且 CSV 零 UUID、带前缀防公式转义
    const exportIdemKey = createStaffActionIdempotencyKey('csv-valid')
    const exported1 = await exportStaffAuditCsv(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        reason: '-季度合规外审归档导出核对账单与风控留痕',
        idempotencyKey: exportIdemKey,
        requestId: 'req_export_csv_01',
      },
    )
    expect(exported1.deduplicated).toBe(false)
    expect(exported1.exportAction.actionType).toBe('DATA_EXPORT')
    expect(exported1.csv).toContain('occurred_at_malaysia,operator_ref,tenant_ref,target_ref,action_type,risk_level,reason,request_id')
    expect(exported1.csv).toContain("'=CMD|")
    expect(exported1.csv).toContain("'@SUM(1,2)")
    expect(exported1.csv).toContain("'+10000")
    expect(exported1.csv).toContain("'-季度合规外审归档导出核对账单与风控留痕")
    expect(exported1.csv).not.toMatch(RAW_UUID_RE)

    const exported2 = await exportStaffAuditCsv(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        reason: '-季度合规外审归档导出核对账单与风控留痕',
        idempotencyKey: exportIdemKey,
      },
    )
    expect(exported2.deduplicated).toBe(true)

    const exportLogs = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, actionType: 'DATA_EXPORT' })
    expect(exportLogs.items).toHaveLength(1)
    expect(exportLogs.items[0]?.requestId).toBe('req_export_csv_01')
  })

  it('只读角色（OPS_READONLY）调用 submitStaffAction 或 exportStaffAuditCsv 一律 403 forbidden 拒绝且零落库', async () => {
    const adapter = createInMemoryStaffActionAuditAdapter()
    await expect(
      submitStaffAction(
        { adapter, staffRole: 'OPS_READONLY' },
        {
          staffId: STAFF_READONLY_UUID,
          actionType: 'TENANT_FREEZE',
          tenantId: TENANT_ONE_UUID,
          reason: '只读角色尝试执行冻结应当被服务端拒绝',
          idempotencyKey: createStaffActionIdempotencyKey('ro-write'),
        },
      ),
    ).rejects.toSatisfy((err: unknown) => isStaffActionError(err) && err.code === 'forbidden' && err.status === 403)

    await expect(
      exportStaffAuditCsv(
        { adapter, staffRole: 'OPS_READONLY' },
        {
          staffId: STAFF_READONLY_UUID,
          reason: '只读角色尝试导出审计归档应当被服务端拒绝',
          idempotencyKey: createStaffActionIdempotencyKey('ro-export'),
        },
      ),
    ).rejects.toSatisfy((err: unknown) => isStaffActionError(err) && err.code === 'forbidden' && err.status === 403)

    const logs = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID })
    expect(logs.items).toHaveLength(0)
  })
})

describe('OPS-STAFF-ACTION-AUDIT-PG · PGlite 真库（DB_ENTRY=ops）落库、幂等、导出留痕与不可篡改验证', () => {
  let testDb: TestDb
  let opsDb: Db

  beforeAll(async () => {
    testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    opsDb = createEntryDb(testDb.appDriver, 'ops')

    await testDb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at, erased_at) VALUES
           ($1::uuid, 'alpha.ops@platform.example', '陈巡检', now(), NULL),
           ($2::uuid, 'readonly.ops@platform.example', '林财务只读', now(), NULL)`,
        [STAFF_ALPHA_UUID, STAFF_READONLY_UUID],
      )
      await tx.query(
        `INSERT INTO staff_account (user_id, role) VALUES
           ($1::uuid, 'OPERATIONS'),
           ($2::uuid, 'FINANCE_OPS')`,
        [STAFF_ALPHA_UUID, STAFF_READONLY_UUID],
      )
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'johor-valves', 'Johor Industrial Valves Sdn Bhd', '柔佛工业阀门', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_ONE_UUID],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await testDb.close()
  })

  it('真库 submitStaffAction 幂等写 staff_action + audit_log、exportStaffAuditCsv 写 DATA_EXPORT，且数据库级拒绝篡改删除 audit_log', async () => {
    const freezeKey = createStaffActionIdempotencyKey('pg-freeze-01')
    const res1 = await submitStaffAction(
      { db: opsDb },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'TENANT_FREEZE',
        tenantId: TENANT_ONE_UUID,
        targetType: 'tenant',
        targetId: TENANT_ONE_UUID,
        riskLevel: 'NORMAL',
        params: {
          scope: 'TENANT_ALL',
          inquiryBody: 'PRIVATE_INQUIRY_BODY_NEVER_IN_PG_AUDIT',
        },
        reason: '真库复核涉嫌违禁品出口执行租户高危冻结申请',
        idempotencyKey: freezeKey,
        requestId: 'req_pg_freeze_001',
      },
    )
    expect(res1.deduplicated).toBe(false)
    expect(res1.staffAction.riskLevel).toBe('HIGH')

    const res2 = await submitStaffAction(
      { db: opsDb },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'TENANT_FREEZE',
        tenantId: TENANT_ONE_UUID,
        targetType: 'tenant',
        targetId: TENANT_ONE_UUID,
        reason: '真库重复幂等键第二次调用应直接复用首条记录',
        idempotencyKey: freezeKey,
        requestId: 'req_pg_freeze_002_ignored',
      },
    )
    expect(res2.deduplicated).toBe(true)
    expect(res2.staffAction.id).toBe(res1.staffAction.id)
    expect(res2.auditEntry.requestId).toBe('req_pg_freeze_001')

    // 真库核实 staff_action 表中该幂等键严格只有 1 行且 risk_level = 'HIGH'
    const pgCount = await opsDb.asPlatform({ staffId: STAFF_ALPHA_UUID, reason: '核查真库员工操作幂等唯一行数' }, async (tx) => {
      const r = await tx.query<{ cnt: number; risk_level: string }>(
        `SELECT count(*)::int AS cnt, max(risk_level) AS risk_level FROM staff_action WHERE idempotency_key = $1`,
        [freezeKey],
      )
      return r.rows[0]
    })
    expect(pgCount?.cnt).toBe(1)
    expect(pgCount?.risk_level).toBe('HIGH')

    // 真库只读角色 FINANCE_OPS（映射 OPS_READONLY）写操作被拒绝
    await expect(
      exportStaffAuditCsv(
        { db: opsDb },
        {
          staffId: STAFF_READONLY_UUID,
          reason: '财务只读员工尝试在真库导出平台审计日志',
          idempotencyKey: createStaffActionIdempotencyKey('pg-ro-export'),
        },
      ),
    ).rejects.toSatisfy((err: unknown) => isStaffActionError(err) && err.code === 'forbidden')

    // 真库合法员工导出 CSV（无单租户限制的跨平台导出）落 DATA_EXPORT 且可被 queryStaffAuditLogs 检索到
    const csvExport = await exportStaffAuditCsv(
      { db: opsDb },
      {
        staffId: STAFF_ALPHA_UUID,
        filters: { requestId: 'req_pg_freeze_001' },
        reason: '导出真库高危冻结操作审计凭证供月度安全复盘',
        idempotencyKey: createStaffActionIdempotencyKey('pg-csv-export-01'),
        requestId: 'req_pg_export_001',
      },
    )
    expect(csvExport.exportAction.actionType).toBe('DATA_EXPORT')
    expect(csvExport.csv).toContain('req_pg_freeze_001')
    expect(csvExport.csv).not.toContain('PRIVATE_INQUIRY_BODY_NEVER_IN_PG_AUDIT')
    expect(csvExport.csv).not.toMatch(RAW_UUID_RE)

    const queriedExport = await queryStaffAuditLogs({ db: opsDb }, { staffId: STAFF_ALPHA_UUID, requestId: 'req_pg_export_001' })
    expect(queriedExport.items).toHaveLength(1)
    expect(queriedExport.items[0]?.actionType).toBe('DATA_EXPORT')
    expect(queriedExport.items[0]?.occurredAtMalaysia).toContain('UTC+8')

    // 真库不可篡改验证：UPDATE 与 DELETE audit_log 均被数据库触发器/权限硬拦截
    await expect(
      opsDb.asPlatform({ staffId: STAFF_ALPHA_UUID, reason: '验证审计日志表拒绝更新篡改' }, async (tx) => {
        await tx.query(`UPDATE audit_log SET access_reason = '篡改后的理由' WHERE request_id = 'req_pg_freeze_001'`)
      }),
    ).rejects.toThrow()

    await expect(
      opsDb.asPlatform({ staffId: STAFF_ALPHA_UUID, reason: '验证审计日志表拒绝删除销毁' }, async (tx) => {
        await tx.query(`DELETE FROM audit_log WHERE request_id = 'req_pg_freeze_001'`)
      }),
    ).rejects.toThrow()
  })
})

describe('OPS-STAFF-ACTION-AUDIT-PG · /staff-audit 页面会话守卫、无障碍表格、原生 <dialog> 与四态交互闭环', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
    redirectMock.mockClear()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('未登录访问 /staff-audit 时 fail-closed 重定向至 /login?next=%2Fstaff-audit；已登录渲染 OpsShell 且顶栏与正文零 UUID/邮箱外泄', async () => {
    await expect(OpsStaffAuditPage({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fstaff-audit')

    cookieTokenRef.value = await createSignedOpsToken()
    const pageElement = await OpsStaffAuditPage({ searchParams: Promise.resolve({ state: 'empty' }) })
    const html = renderToStaticMarkup(pageElement)
    expect(html).toContain('该时间段没有操作')
    expect(html).not.toMatch(RAW_UUID_RE)
    expect(html).not.toMatch(EMAIL_RE)
    expect(html).not.toMatch(FORBIDDEN_SPEC_CODE_RE)

    const loadingHtml = renderToStaticMarkup(h(StaffAuditLoading))
    expect(loadingHtml).toContain('data-staff-audit-state="loading"')
    const errorHtml = renderToStaticMarkup(h(StaffAuditErrorBoundary, { error: new Error('boom'), reset: () => {} }))
    expect(errorHtml).toContain('data-staff-audit-state="error"')
  })

  it('⑥ 语义表格含 <caption> 与 <th scope="col">、Asia/Kuala_Lumpur 时间、原生 <dialog> 零冗余 role/aria-modal 与导出留痕闭环', async () => {
    const adapter = createInMemoryStaffActionAuditAdapter({
      now: () => Date.parse('2026-12-17T06:20:00.000Z'), // 2026-12-17 14:20:00 UTC+8
    })
    await submitStaffAction(
      { adapter },
      {
        staffId: STAFF_ALPHA_UUID,
        actionType: 'TENANT_FREEZE',
        tenantId: TENANT_ONE_UUID,
        targetType: 'tenant',
        targetId: TENANT_ONE_UUID,
        params: { inquiryBody: 'DO_NOT_RENDER_BUYER_MESSAGE' },
        reason: '风控核实违规仿牌商品后执行租户冻结',
        idempotencyKey: createStaffActionIdempotencyKey('ui-freeze-1'),
        requestId: 'req_ui_001',
      },
    )

    const initialPage = await queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID })
    expect(formatMalaysiaAuditDateTime('2026-12-17T06:20:00.000Z')).toBe('2026-12-17 14:20:00 UTC+8')

    let showModalCalls = 0
    const origShowModal = HTMLDialogElement.prototype.showModal
    const origClose = HTMLDialogElement.prototype.close
    HTMLDialogElement.prototype.showModal = function mockShowModal() {
      showModalCalls += 1
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function mockClose() {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }

    try {
      await act(async () => {
        root.render(
          h(
            StrictMode,
            null,
            h(StaffAuditWorkbench, {
              locale: 'zh-CN',
              currentStaffId: STAFF_ALPHA_UUID,
              currentStaffRole: 'OPS_RISK',
              initialPage,
              viewportMode: 'desktop',
              onQueryAudit: async ({ filters, cursor, limit }) => queryStaffAuditLogs({ adapter }, { staffId: STAFF_ALPHA_UUID, ...filters, cursor, limit }),
              onExportCsv: async ({ filters, reason, idempotencyKey }) =>
                exportStaffAuditCsv({ adapter }, { staffId: STAFF_ALPHA_UUID, filters, reason, idempotencyKey }),
            }),
          ),
        )
      })
      await flushUi()

      const table = mustQuery<HTMLTableElement>(host, 'table')
      const caption = mustQuery<HTMLTableCaptionElement>(table, 'caption')
      expect(caption.textContent?.trim().length).toBeGreaterThan(2)
      const thList = Array.from(table.querySelectorAll('thead th'))
      expect(thList.length).toBe(6)
      for (const th of thList) {
        expect(th.getAttribute('scope')).toBe('col')
      }

      expect(table.textContent).toContain('2026-12-17 14:20:00 UTC+8')
      expect(table.textContent).toContain('req_ui_001')
      expect(table.textContent).toContain('风控核实违规仿牌商品后执行租户冻结')
      expect(host.textContent).not.toContain('DO_NOT_RENDER_BUYER_MESSAGE')
      expect(host.textContent).not.toMatch(RAW_UUID_RE)

      // 所有按钮、输入框、下拉框均具备 min-h-11（>=44px 触控目标）
      for (const control of Array.from(host.querySelectorAll('button, input, select, textarea'))) {
        expect(control.className).toContain('min-h-11')
      }

      // 打开导出 CSV 原生 <dialog>：核验 showModal()、aria-labelledby，且绝无冗余 role="dialog" 或 aria-modal
      const openExportBtn = mustQuery<HTMLButtonElement>(host, 'button[data-staff-audit-action="open-export"]')
      await act(async () => {
        openExportBtn.click()
      })
      await flushUi()

      const dialog = mustQuery<HTMLDialogElement>(host, 'dialog')
      expect(showModalCalls).toBe(1)
      expect(dialog.hasAttribute('open')).toBe(true)
      const labelledBy = dialog.getAttribute('aria-labelledby')
      expect(labelledBy).toBeTruthy()
      expect(dialog.querySelector(`[id="${labelledBy}"]`)?.textContent?.trim().length).toBeGreaterThan(2)
      expect(dialog.hasAttribute('role')).toBe(false)
      expect(dialog.hasAttribute('aria-modal')).toBe(false)

      // 原因 < 4 字符时前端与服务端双重拦截，报提醒且不落 DATA_EXPORT
      const reasonInput = mustQuery<HTMLTextAreaElement>(dialog, 'textarea[data-audit-export-reason]')
      const exportForm = mustQuery<HTMLFormElement>(dialog, 'form[data-audit-export-form]')
      await act(async () => {
        setControlValue(reasonInput, '短')
        submitForm(exportForm)
      })
      await flushUi()

      expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
      expect(mustQuery(dialog, '[data-audit-export-error]').getAttribute('role')).toBe('alert')

      // 输入合法原因后提交导出，自动写入 DATA_EXPORT 并刷新表格展示该导出审计行
      await act(async () => {
        setControlValue(reasonInput, '月度合规抽检导出平台写操作审计凭证')
        submitForm(exportForm)
      })
      await flushUi()

      expect(host.querySelector('[data-audit-export-receipt]')).not.toBeNull()
      expect(host.textContent).toContain('月度合规抽检导出平台写操作审计凭证')
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal
      HTMLDialogElement.prototype.close = origClose
    }
  })

  it('⑦ 四态闭环（loading / empty 中英文 / error 保留全部筛选条件一键重试且重试期不闪空态 / 403 无权隐藏写与导出控件）及 390 窄屏适配', async () => {
    const querySpy =
      vi.fn<(params: { readonly filters: StaffAuditFilterState; readonly cursor: string | null; readonly limit: number }) => Promise<StaffAuditCursorPage>>()

    let resolveRetry: ((page: StaffAuditCursorPage) => void) | undefined
    querySpy.mockRejectedValueOnce(new Error('upstream_timeout')).mockImplementationOnce(
      () =>
        new Promise<StaffAuditCursorPage>((resolve) => {
          resolveRetry = resolve
        }),
    )

    await act(async () => {
      root.render(
        h(StaffAuditWorkbench, {
          locale: 'en',
          currentStaffId: STAFF_ALPHA_UUID,
          currentStaffRole: 'OPS_SUPER_ADMIN',
          initialFilters: {
            operatorQuery: 'STF-ALPHA1',
            tenantId: 'TNT-ONE001',
            actionType: 'TENANT_FREEZE',
            startTime: '2026-12-17T08:00',
            endTime: '2026-12-17T18:00',
            requestId: 'req_keep_filter_99',
          },
          autoFetchOnMount: true,
          viewportMode: 'mobile',
          onQueryAudit: querySpy,
        }),
      )
    })
    await flushUi()

    // 首次请求失败进入 error 态，完整保留全部 6 项筛选条件，且英文界面零中文字符残留
    expect(host.querySelector('[data-staff-audit-state="error"]')).not.toBeNull()
    expect(host.querySelector('[data-staff-audit-state="empty"]')).toBeNull()
    expect(host.textContent).not.toContain('No operations in this time range')
    expect(host.textContent).not.toMatch(CJK_RE)
    expect(mustQuery<HTMLInputElement>(host, 'input[name="operatorQuery"]').value).toBe('STF-ALPHA1')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="tenantId"]').value).toBe('TNT-ONE001')
    expect(mustQuery<HTMLSelectElement>(host, 'select[name="actionType"]').value).toBe('TENANT_FREEZE')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="startTime"]').value).toBe('2026-12-17T08:00')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="endTime"]').value).toBe('2026-12-17T18:00')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="requestId"]').value).toBe('req_keep_filter_99')

    // 点击按原筛选一键重试：重试挂起期间处于 loading，绝不误闪 empty 空态，且传入完全一致的原筛选参数
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-staff-audit-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    expect(host.querySelector('[data-staff-audit-state="loading"]')).not.toBeNull()
    expect(host.querySelector('[data-staff-audit-state="empty"]')).toBeNull()
    expect(host.textContent).not.toContain('No operations in this time range')
    expect(querySpy).toHaveBeenCalledTimes(2)
    expect(querySpy.mock.calls[1]?.[0].filters).toEqual({
      operatorQuery: 'STF-ALPHA1',
      tenantId: 'TNT-ONE001',
      actionType: 'TENANT_FREEZE',
      startTime: '2026-12-17T08:00',
      endTime: '2026-12-17T18:00',
      requestId: 'req_keep_filter_99',
    })

    // 重试返回空页时展示英文精确空态 "No operations in this time range"
    await act(async () => {
      resolveRetry?.({ items: [], nextCursor: null, hasMore: false })
    })
    await flushUi()
    expect(host.querySelector('[data-staff-audit-state="empty"]')).not.toBeNull()
    expect(host.textContent).toContain('No operations in this time range')
    expect(host.textContent).not.toMatch(CJK_RE)

    // 403 forbidden 无权限态：展示只读无权提示且彻底隐藏导出/提交写控件
    await act(async () => {
      root.render(
        h(StaffAuditWorkbench, {
          locale: 'zh-CN',
          currentStaffId: STAFF_READONLY_UUID,
          currentStaffRole: 'OPS_READONLY',
          viewState: 'forbidden',
        }),
      )
    })
    await flushUi()
    expect(host.querySelector('[data-staff-audit-state="forbidden"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('button[data-staff-audit-action="open-export"]')).toBeNull()
    expect(host.querySelector('dialog')).toBeNull()
  })
})
