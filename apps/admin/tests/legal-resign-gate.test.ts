import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ALL_LEGAL_DOC_KINDS,
  canSubmitLegalReconsent,
  parseLegalHoldDocs,
  sanitizeReturnPath,
} from '../src/app/legal-hold/legal-hold-model'

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('LEGAL-RESIGN-GATE · L08 / A1-09 协议重大更新重签拦截与确认页', () => {
  it('legal-hold-model 不声明 use client，覆盖全部 5 类必签协议且严格清洗重定向路径', () => {
    const modelSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/legal-hold/legal-hold-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    expect(ALL_LEGAL_DOC_KINDS).toEqual(['TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'ACCEPTABLE_USE'])

    expect(parseLegalHoldDocs('TERMS,DPA,INVALID,TERMS')).toEqual(['TERMS', 'DPA'])
    expect(parseLegalHoldDocs(undefined)).toEqual(['TERMS', 'DPA', 'PRIVACY'])
    expect(parseLegalHoldDocs('')).toEqual(['TERMS', 'DPA', 'PRIVACY'])

    expect(sanitizeReturnPath('/editor?page=home')).toBe('/editor?page=home')
    expect(sanitizeReturnPath('https://evil.example')).toBe('/')
    expect(sanitizeReturnPath('//evil.example')).toBe('/')
    expect(sanitizeReturnPath('/\\evil.example')).toBe('/')
    expect(sanitizeReturnPath('/legal-hold?next=/')).toBe('/')
  })

  it('canSubmitLegalReconsent 要求全部待重签协议均被显式勾选', () => {
    const required = ['TERMS', 'DPA'] as const
    expect(canSubmitLegalReconsent(required, new Set())).toBe(false)
    expect(canSubmitLegalReconsent(required, new Set(['TERMS']))).toBe(false)
    expect(canSubmitLegalReconsent(required, new Set(['TERMS', 'DPA']))).toBe(true)
  })

  it('L08 页面与客户端组件具备逐项勾选、无默认预选、错误提示与 44px 触控区', () => {
    const pageSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/legal-hold/page.tsx'), 'utf8')
    const clientSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/legal-hold/legal-hold-client.tsx'), 'utf8')
    const actionsSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/legal-hold/actions.ts'), 'utf8')

    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('LegalHoldClient')
    expect(clientSrc).toContain('role="alert"')
    expect(clientSrc).toContain('min-h-11')
    expect(clientSrc).not.toContain('defaultChecked')
    expect(actionsSrc).toContain("'use server'")
    expect(actionsSrc).toContain('requireSession')
    expect(actionsSrc).toContain('sanitizeReturnPath')
  })
})
