// FU-C3-PUCK-D-GW-2G 第二批审查发现补测（规格 docs/engineering/FU-C3-PUCK-D-GW-2G-SPEC.md “第二批”§4、§5）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 目的：杀死“先转大写再校验 ASCII 字母”的变异。下列非 ASCII 字符经 toUpperCase 后会变成两个 ASCII 字母
// （ß→SS、ı→I、ſ→S、ﬀ→FF、ﬆ→ST），规整函数必须在原文上判定并返回 null。
// 网关是本文件里的记录型假 ModelGateway，不是真实模型集成。

import type { ModelGateway, ModelRequest, ModelResponse } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { demoHomePage } from '../src/app/editor/demo-page.ts'

type Normalize = (v: unknown) => string | null
interface Proposer {
  propose(args: { page: PageData; instruction: string; locale: 'zh-CN' | 'en' }): Promise<{ ops: unknown[]; summary: string }>
}
type CreateGatewayProposer = (gateway: ModelGateway, opts?: Record<string, unknown>) => Proposer

async function proposerExport<T>(name: string): Promise<T> {
  const m = (await import('../src/editor/ai-gateway-proposer.ts')) as unknown as Record<string, unknown>
  const f = m[name]
  if (typeof f !== 'function') throw new Error(`ai-gateway-proposer.ts 没有导出 ${name}`)
  return f as T
}

const MODEL_OUT = { ops: [{ op: 'replace', path: '/content/0/props/headline', value: 'Review headline' }], summary: 'Changed headline' }

function fakeGateway(): { gateway: ModelGateway; calls: ModelRequest[] } {
  const calls: ModelRequest[] = []
  const gateway: ModelGateway = {
    async invoke<T = unknown>(request: ModelRequest): Promise<ModelResponse<T>> {
      calls.push(structuredClone(request))
      return {
        output: structuredClone(MODEL_OUT) as T,
        endpointKey: 'fake-endpoint',
        usedFallback: false,
        usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0 },
        costMicrosUsd: 0,
        promptVersion: 'site.patch@test',
        callId: `call-${calls.length}`,
      }
    },
  }
  return { gateway, calls }
}

describe('2G-R1 normalizeInitiatorCountry：转大写后变成 ASCII 的非 ASCII 输入一律 null', () => {
  const bad: [string, string][] = [
    ['ß', 'ß（大写为 SS）'],
    ['ıt', 'ıt 无点 i（大写为 IT）'],
    ['ſe', 'ſe 长 s（大写为 SE）'],
    ['ﬀ', 'ﬀ 连字（大写为 FF）'],
    ['ﬆ', 'ﬆ 连字（大写为 ST）'],
    ['  ß  ', '首尾空格 + ß'],
    ['\tıt\n', '制表/换行 + ıt'],
    [' ſe ', '首尾空格 + ſe'],
    ['\r\nﬀ ', '回车换行 + ﬀ'],
    [' ﬆ\t', '空格/制表 + ﬆ'],
  ]
  for (const [input, label] of bad) {
    it(`${label} → null`, async () => {
      const normalize = await proposerExport<Normalize>('normalizeInitiatorCountry')
      expect(normalize(input)).toBeNull()
    })
  }

  it('对照组：it → IT，" se " → SE', async () => {
    const normalize = await proposerExport<Normalize>('normalizeInitiatorCountry')
    expect(normalize('it')).toBe('IT')
    expect(normalize(' se ')).toBe('SE')
  })
})

describe('2G-R2 createGatewayProposer：initiatorCountry 为 ıt 时网关收到 country null', () => {
  it('ıt → initiator { kind: MEMBER, country: null }；对照 it → IT', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const bad = fakeGateway()
    await create(bad.gateway, { initiatorCountry: 'ıt' }).propose({ page: demoHomePage('en'), instruction: 'Change headline', locale: 'en' })
    expect(bad.calls).toHaveLength(1)
    expect(bad.calls[0]?.initiator).toEqual({ kind: 'MEMBER', country: null })

    const good = fakeGateway()
    await create(good.gateway, { initiatorCountry: 'it' }).propose({ page: demoHomePage('en'), instruction: 'Change headline', locale: 'en' })
    expect(good.calls[0]?.initiator).toEqual({ kind: 'MEMBER', country: 'IT' })
  })
})
