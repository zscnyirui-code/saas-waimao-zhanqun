// FU-C3-PUCK-D-GW 第一批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §5.2、§8、§9；§12 E 32、F 33–34、G 36–37）：
// 不连库的部分——错误文案映射、文案键、数据级别判定、提议器选项、环境变量判定与 getModelGateway。
// 由非实现方编写并锁定，实现者不得修改。新模块用动态 import，让每条用例各自失败。
//
// 假设（规格没写死的地方）：
// - publicAiErrorMessage(e, uiLocale) 返回一个字符串（文案本身）。
// - readModelGatewayEnv 不合格时 missing 里列出出问题的变量名（缺失、取值不对、地址不合格都按变量名列）；空串按缺失。
// - LITELLM_BASE_URL 的 http 例外只在 APP_PROFILE 明确为 local 时成立；baseUrl 与输入相同，只容许多一个末尾斜杠（按 URL 规范化）。
// - 新增文案键在同一语言里两两不同，且中英文不同。
// - classifyAiEditDataLevel 只返回 'INTERNAL' 或 'PERSONAL'。

import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError, ERROR_CODES, type ErrorCode, type ModelGateway, type ModelRequest, type ModelResponse } from '@platform/core'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterEach, describe, expect, it } from 'vitest'
import { createGatewayProposer, type ResolvedAiProposer, resolveAiProposer } from '../src/editor/ai-gateway-proposer.ts'
import * as mg from '../src/server/model-gateway.ts'

type Ui = 'zh-CN' | 'en'
const UIS: Ui[] = ['zh-CN', 'en']

const NEW_KEYS = [
  'aiErrInsufficientBalance',
  'aiErrBudgetExceeded',
  'aiErrConsentRequired',
  'aiErrEligibilityRequired',
  'aiErrDataLevelForbidden',
  'aiErrModelNotReady',
  'aiErrDuplicateRequest',
  'aiErrRateLimited',
  'aiErrTryAgain',
  'aiErrUnavailable',
  'aiErrMissingRequestKey',
] as const

const editor = (ui: Ui): Record<string, unknown> => MESSAGES[ui].editor as unknown as Record<string, unknown>

// ---------------------------------------------------------------- E32 文案键

describe('GW-E32 新增文案键', () => {
  for (const ui of UIS) {
    it(`${ui}：11 个键都存在、非空，且两两不同`, () => {
      const vals = NEW_KEYS.map((k) => editor(ui)[k])
      for (const [i, v] of vals.entries()) {
        expect(typeof v, `${ui} editor.${NEW_KEYS[i]}`).toBe('string')
        expect((v as string).trim().length, `${ui} editor.${NEW_KEYS[i]}`).toBeGreaterThan(0)
      }
      expect(new Set(vals).size).toBe(NEW_KEYS.length)
    })
  }

  it('中英文各不相同', () => {
    for (const k of NEW_KEYS) expect(editor('zh-CN')[k], k).not.toBe(editor('en')[k])
  })

  it('文案里不出现端点、供应商、模型的名字', () => {
    for (const ui of UIS) {
      for (const k of NEW_KEYS) {
        const v = String(editor(ui)[k]).toLowerCase()
        for (const bad of ['deepseek', 'qwen', 'openai', 'anthropic', 'claude', 'gpt', 'litellm', 'dashscope']) expect(v, `${ui} ${k}`).not.toContain(bad)
      }
    }
  })
})

// ---------------------------------------------------------------- E30 的纯函数部分：publicAiErrorMessage

const MAPPED: Partial<Record<ErrorCode, string>> = {
  insufficient_balance: 'aiErrInsufficientBalance',
  budget_exceeded: 'aiErrBudgetExceeded',
  consent_required: 'aiErrConsentRequired',
  eligibility_required: 'aiErrEligibilityRequired',
  data_level_forbidden: 'aiErrDataLevelForbidden',
  not_found: 'aiErrModelNotReady',
  precondition_failed: 'aiErrModelNotReady',
  forbidden: 'aiErrModelNotReady',
  conflict: 'aiErrDuplicateRequest',
  idempotency_conflict: 'aiErrDuplicateRequest',
  rate_limited: 'aiErrRateLimited',
}

async function errorsMod(): Promise<{ publicAiErrorMessage: (e: unknown, ui: Ui) => string }> {
  const m = (await import('../src/editor/ai-errors.ts')) as unknown as { publicAiErrorMessage?: (e: unknown, ui: Ui) => string }
  if (typeof m.publicAiErrorMessage !== 'function') throw new Error('ai-errors.ts 没有导出 publicAiErrorMessage')
  return m as { publicAiErrorMessage: (e: unknown, ui: Ui) => string }
}

describe('GW-E30a publicAiErrorMessage：按错误码查文案，不用 message 与 details', () => {
  for (const code of Object.keys(ERROR_CODES) as ErrorCode[]) {
    it(`${code} → ${MAPPED[code] ?? 'aiErrTryAgain'}（中英文）`, async () => {
      const { publicAiErrorMessage } = await errorsMod()
      for (const ui of UIS) {
        const e = new AppError(code, 'model endpoint not found: deepseek-chat-cn', { provider: 'deepseek', mark: 'DETAIL-MARK-1' })
        const msg = publicAiErrorMessage(e, ui)
        expect(msg).toBe(editor(ui)[MAPPED[code] ?? 'aiErrTryAgain'])
        expect(msg).not.toContain('deepseek')
        expect(msg).not.toContain('DETAIL-MARK-1')
      }
    })
  }

  it('非 AppError（普通 Error、字符串、null、伪装成有 code 的对象）一律 aiErrTryAgain', async () => {
    const { publicAiErrorMessage } = await errorsMod()
    for (const ui of UIS) {
      for (const e of [new Error('secret internal path /srv'), 'boom', null, undefined, { code: 'insufficient_balance', message: 'fake' }]) {
        expect(publicAiErrorMessage(e, ui)).toBe(editor(ui).aiErrTryAgain)
      }
    }
  })
})

// ---------------------------------------------------------------- F33 classifyAiEditDataLevel

async function classify(input: { page: PageData; instruction: string }): Promise<string> {
  const m = (await import('../src/editor/ai-data-level.ts')) as unknown as { classifyAiEditDataLevel?: (i: { page: PageData; instruction: string }) => string }
  if (typeof m.classifyAiEditDataLevel !== 'function') throw new Error('ai-data-level.ts 没有导出 classifyAiEditDataLevel')
  return m.classifyAiEditDataLevel(input)
}

function page(headline: string, sub = 'Model VALVE-304, 220V 50Hz, since 2001'): PageData {
  return {
    root: { props: { title: 'Home', description: 'Factory direct LED lamps' } },
    content: [{ type: 'Hero', props: { id: 'h1', headline, subheadline: sub } }],
  } as unknown as PageData
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v)
    Object.freeze(o)
  }
  return o
}

describe('GW-F33 classifyAiEditDataLevel', () => {
  it('页面与指令都没有联系方式：INTERNAL（下限不是 PUBLIC）', async () => {
    expect(await classify({ page: page('Quality lamps'), instruction: 'make the headline bolder' })).toBe('INTERNAL')
    expect(await classify({ page: page('优质灯具'), instruction: '把标题改得更醒目' })).toBe('INTERNAL')
  })

  for (const [name, input] of [
    ['页面里有邮箱', { page: page('Contact sales@lamp-factory.example'), instruction: 'make it shorter' }],
    ['指令里有国际格式手机号', { page: page('Quality lamps'), instruction: 'add our hotline +84 912 345 678' }],
    ['指令里有国内手机号', { page: page('Quality lamps'), instruction: '加上电话 13812345678' }],
    ['页面里有带标签的微信号', { page: page('Quality lamps', '微信: wxid_lamp2024'), instruction: 'translate it' }],
  ] as const) {
    it(`${name}：PERSONAL`, async () => {
      expect(await classify(input as { page: PageData; instruction: string })).toBe('PERSONAL')
    })
  }

  it('不改入参（冻结的入参照样能判，判完内容不变）', async () => {
    const p = page('Contact sales@lamp-factory.example')
    const before = structuredClone(p)
    const input = deepFreeze({ page: p, instruction: 'call +84 912 345 678' })
    expect(await classify(input)).toBe('PERSONAL')
    expect(input.page).toEqual(before)
    expect(input.instruction).toBe('call +84 912 345 678')
  })
})

// ---------------------------------------------------------------- F34 提议器选项

function recordingGateway(): { gateway: ModelGateway; calls: ModelRequest[] } {
  const calls: ModelRequest[] = []
  return {
    calls,
    gateway: {
      async invoke<T = unknown>(req: ModelRequest): Promise<ModelResponse<T>> {
        calls.push(structuredClone(req))
        return {
          output: { ops: [], summary: 'ok' } as T,
          endpointKey: 'fake',
          usedFallback: false,
          usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
          costMicrosUsd: 0,
          promptVersion: 'site.patch@1',
          callId: 'c1',
        }
      },
    },
  }
}

const samplePage = page('Quality lamps')
type ProposerOpts = { newIdempotencyKey?: () => string; dataLevel?: 'INTERNAL' | 'PERSONAL' }
const createProposer = createGatewayProposer as unknown as (g: ModelGateway, o?: ProposerOpts) => ReturnType<typeof createGatewayProposer>
const resolve3 = resolveAiProposer as unknown as (
  g: ModelGateway | null,
  ui?: Ui,
  o?: { idempotencyKey: string; dataLevel: 'INTERNAL' | 'PERSONAL' },
) => ResolvedAiProposer

describe('GW-F34 createGatewayProposer / resolveAiProposer 的数据级别与幂等键', () => {
  it('dataLevel: PERSONAL 时请求的 dataLevel 为 PERSONAL；不传仍为 INTERNAL', async () => {
    const g = recordingGateway()
    await createProposer(g.gateway, { dataLevel: 'PERSONAL' }).propose({ page: samplePage, instruction: 'x', locale: 'en' })
    await createProposer(g.gateway).propose({ page: samplePage, instruction: 'x', locale: 'en' })
    await createProposer(g.gateway, { dataLevel: 'INTERNAL' }).propose({ page: samplePage, instruction: 'x', locale: 'en' })
    expect(g.calls.map((c) => c.dataLevel)).toEqual(['PERSONAL', 'INTERNAL', 'INTERNAL'])
  })

  it('resolveAiProposer 的第三个参数：幂等键固定为登记出来的键、数据级别照传', async () => {
    const g = recordingGateway()
    const r = resolve3(g.gateway, 'zh-CN', { idempotencyKey: 'wf:00000000-0000-4000-8000-000000000001:propose', dataLevel: 'PERSONAL' })
    expect(r.mode).toBe('model')
    await r.proposer.propose({ page: samplePage, instruction: 'x', locale: 'en' })
    await r.proposer.propose({ page: samplePage, instruction: 'y', locale: 'en' })
    expect(g.calls.map((c) => c.idempotencyKey)).toEqual(['wf:00000000-0000-4000-8000-000000000001:propose', 'wf:00000000-0000-4000-8000-000000000001:propose'])
    expect(g.calls.map((c) => c.dataLevel)).toEqual(['PERSONAL', 'PERSONAL'])
  })

  it('不传第三个参数时行为不变：每次新 UUID、INTERNAL', async () => {
    const g = recordingGateway()
    const r = resolveAiProposer(g.gateway, 'zh-CN')
    await r.proposer.propose({ page: samplePage, instruction: 'x', locale: 'en' })
    await r.proposer.propose({ page: samplePage, instruction: 'x', locale: 'en' })
    const [k1, k2] = g.calls.map((c) => c.idempotencyKey)
    expect(k1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    expect(k1).not.toBe(k2)
    expect(g.calls.map((c) => c.dataLevel)).toEqual(['INTERNAL', 'INTERNAL'])
  })
})

// ---------------------------------------------------------------- G36 环境变量与 getModelGateway

type EnvResult = { ok: true; baseUrl: string } | { ok: false; missing: string[] }
function readEnv(env: Record<string, string | undefined>): EnvResult {
  const fn = (mg as unknown as { readModelGatewayEnv?: (e: Record<string, string | undefined>) => EnvResult }).readModelGatewayEnv
  if (typeof fn !== 'function') throw new Error('model-gateway.ts 没有导出 readModelGatewayEnv')
  return fn(env)
}

const ENC_KEY = 'FIELD-ENC-KEY-SECRET-3b9d0c7e1a2f4d5e6f708192a3b4c5d6'
const FULL = { ADAPTER_MODE: 'live', LITELLM_BASE_URL: 'https://litellm.internal.example', FIELD_ENCRYPTION_KEY: ENC_KEY, APP_PROFILE: 'production' }

function expectOk(r: EnvResult, url: string): void {
  expect(r.ok).toBe(true)
  expect(Object.keys(r).sort()).toEqual(['baseUrl', 'ok'])
  expect(String((r as { baseUrl?: unknown }).baseUrl).replace(/\/$/, '')).toBe(url)
}

function expectNotOk(r: EnvResult, ...names: string[]): void {
  expect(r.ok).toBe(false)
  const missing = (r as { missing?: unknown }).missing
  expect(Array.isArray(missing)).toBe(true)
  for (const n of names) expect(missing as string[], `missing 应当列出 ${n}`).toContain(n)
}

describe('GW-G36 readModelGatewayEnv', () => {
  it('三个变量齐全：ok，baseUrl 原样；结果里不带加密密钥', () => {
    const r = readEnv({ ...FULL })
    expectOk(r, 'https://litellm.internal.example')
    expect(JSON.stringify(r)).not.toContain(ENC_KEY)
  })

  for (const name of ['ADAPTER_MODE', 'LITELLM_BASE_URL', 'FIELD_ENCRYPTION_KEY'] as const) {
    it(`缺 ${name}（未设或空串）：ok: false 并列出 ${name}`, () => {
      const env: Record<string, string | undefined> = { ...FULL }
      delete env[name]
      expectNotOk(readEnv(env), name)
      expectNotOk(readEnv({ ...FULL, [name]: '' }), name)
    })
  }

  it('全都没有：三个都列出', () => {
    expectNotOk(readEnv({}), 'ADAPTER_MODE', 'LITELLM_BASE_URL', 'FIELD_ENCRYPTION_KEY')
  })

  it('ADAPTER_MODE 不是 live（sandbox 或别的值）：ok: false 并列出 ADAPTER_MODE', () => {
    expectNotOk(readEnv({ ...FULL, ADAPTER_MODE: 'sandbox' }), 'ADAPTER_MODE')
    expectNotOk(readEnv({ ...FULL, ADAPTER_MODE: 'mock' }), 'ADAPTER_MODE')
  })

  it('地址不是 https：ok: false 并列出 LITELLM_BASE_URL', () => {
    expectNotOk(readEnv({ ...FULL, LITELLM_BASE_URL: 'http://litellm.internal.example' }), 'LITELLM_BASE_URL')
    expectNotOk(readEnv({ ...FULL, LITELLM_BASE_URL: 'ftp://litellm.internal.example' }), 'LITELLM_BASE_URL')
    expectNotOk(readEnv({ ...FULL, LITELLM_BASE_URL: 'not a url' }), 'LITELLM_BASE_URL')
  })

  it('非 local 档位下回环地址的 http 也不行', () => {
    expectNotOk(readEnv({ ...FULL, LITELLM_BASE_URL: 'http://127.0.0.1:4000' }), 'LITELLM_BASE_URL')
    expectNotOk(readEnv({ ...FULL, APP_PROFILE: 'staging', LITELLM_BASE_URL: 'http://localhost:4000' }), 'LITELLM_BASE_URL')
  })

  it('local 档位：http://127.0.0.1 与 http://localhost 可以，别的 http 地址不行', () => {
    expectOk(readEnv({ ...FULL, APP_PROFILE: 'local', LITELLM_BASE_URL: 'http://127.0.0.1:4000' }), 'http://127.0.0.1:4000')
    expectOk(readEnv({ ...FULL, APP_PROFILE: 'local', LITELLM_BASE_URL: 'http://localhost:4000' }), 'http://localhost:4000')
    expectNotOk(readEnv({ ...FULL, APP_PROFILE: 'local', LITELLM_BASE_URL: 'http://litellm.internal.example' }), 'LITELLM_BASE_URL')
  })

  it('地址带用户名口令：ok: false 并列出 LITELLM_BASE_URL', () => {
    expectNotOk(readEnv({ ...FULL, LITELLM_BASE_URL: 'https://admin:hunter2@litellm.internal.example' }), 'LITELLM_BASE_URL')
    expectNotOk(readEnv({ ...FULL, APP_PROFILE: 'local', LITELLM_BASE_URL: 'http://u:p@127.0.0.1:4000' }), 'LITELLM_BASE_URL')
  })
})

describe('GW-G36 getModelGateway', () => {
  const saved: Record<string, string | undefined> = {}
  const KEYS = ['ADAPTER_MODE', 'LITELLM_BASE_URL', 'FIELD_ENCRYPTION_KEY', 'APP_PROFILE'] as const
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  const session = { tenantId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222' }

  it('同步返回；环境变量缺任何一个时为 null', () => {
    for (const k of KEYS) saved[k] = process.env[k]
    for (const drop of ['ADAPTER_MODE', 'LITELLM_BASE_URL', 'FIELD_ENCRYPTION_KEY'] as const) {
      for (const [k, v] of Object.entries(FULL)) process.env[k] = v
      delete process.env[drop]
      const g = mg.getModelGateway(session)
      expect(g).toBeNull()
    }
  })

  it('第一批没有真实传输：环境变量齐全也返回 null（同步，不是 Promise）', () => {
    for (const k of KEYS) saved[k] = process.env[k]
    for (const [k, v] of Object.entries(FULL)) process.env[k] = v
    const g = mg.getModelGateway(session) as unknown
    expect(g instanceof Promise).toBe(false)
    expect(g).toBeNull()
  })
})

// ---------------------------------------------------------------- G37 不加迁移

describe('GW-G37 迁移目录没有新增文件', () => {
  it('packages/db/migrations 仍是 72 份 .sql', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'db', 'migrations')
    expect(readdirSync(dir).filter((f) => f.endsWith('.sql'))).toHaveLength(72)
  })
})
