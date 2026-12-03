'use server'
// 事实页面的服务端动作：租户与用户只取会话；入参交给 server/facts.ts 校验（值的形状由 core 的 parseFactValue 把关）。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { getDb } from '@/server/db'
import { confirmFact, confirmFacts, createCertificate, createFact, rejectFact } from '@/server/facts'
import { requireSession } from '@/server/session'

export type FactFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; at?: number; confirmed?: number; failed?: number; id?: string }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const opt = (fd: FormData, k: string): string | null => str(fd, k) || null

function fail(e: unknown): FactFormState {
  if (e instanceof AppError) return { error: e.code, at: Date.now() }
  console.error('[facts] action failed:', e instanceof Error ? e.message : e)
  return { error: 'unknown', at: Date.now() }
}

function done(extra: Partial<FactFormState> = {}): FactFormState {
  revalidatePath('/facts')
  return { ok: true, at: Date.now(), ...extra }
}

const numberOf = (s: string): number | undefined => {
  if (s === '') return undefined
  const n = Number(s.replace(/,/g, ''))
  return Number.isFinite(n) ? n : Number.NaN
}

/** 表单里的值：按 vt（值类型）组装成带类型标签的对象，形状交给服务端校验 */
function valueFrom(fd: FormData): unknown {
  const vt = str(fd, 'vt')
  const unit = opt(fd, 'unit') ?? undefined
  switch (vt) {
    case 'text':
      return { t: 'text', text: str(fd, 'text') }
    case 'number':
      return { t: 'number', n: numberOf(str(fd, 'n')), ...(unit ? { unit } : {}) }
    case 'range': {
      const min = numberOf(str(fd, 'min'))
      const max = numberOf(str(fd, 'max'))
      return { t: 'range', ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...(unit ? { unit } : {}) }
    }
    case 'enum':
      return { t: 'enum', code: str(fd, 'code') }
    case 'date':
      return { t: 'date', date: str(fd, 'date') }
    case 'boolean':
      return { t: 'boolean', b: str(fd, 'b') === 'true' }
    case 'list':
      return {
        t: 'list',
        items: str(fd, 'items')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
      }
    default:
      return undefined
  }
}

export async function confirmFactAction(_prev: FactFormState, fd: FormData): Promise<FactFormState> {
  const session = await requireSession()
  try {
    // 只有改过值才带上新值（抽屉里的 edited 标记），免得把原值按表单重新组装后误记成人工更正
    const value = str(fd, 'edited') === '1' ? valueFrom(fd) : undefined
    // 表单里没有有效期字段（行内确认）就不碰有效期；传 null 会被当成“清空”（安全预审 C1）
    const validUntil = fd.has('validUntil') ? str(fd, 'validUntil') || null : undefined
    await confirmFact(await getDb(), session, str(fd, 'id'), { value, validUntil })
  } catch (e) {
    return fail(e)
  }
  return done({ id: str(fd, 'id') })
}

export async function rejectFactAction(_prev: FactFormState, fd: FormData): Promise<FactFormState> {
  const session = await requireSession()
  try {
    await rejectFact(await getDb(), session, str(fd, 'id'), opt(fd, 'reason'))
  } catch (e) {
    return fail(e)
  }
  return done({ id: str(fd, 'id') })
}

export async function confirmAllAction(_prev: FactFormState, fd: FormData): Promise<FactFormState> {
  const session = await requireSession()
  const ids = fd.getAll('ids').filter((x): x is string => typeof x === 'string' && x !== '')
  if (ids.length === 0) return { error: 'invalid_input', at: Date.now() }
  try {
    const r = await confirmFacts(await getDb(), session, ids)
    return done({ confirmed: r.confirmed.length, failed: r.failed.length })
  } catch (e) {
    return fail(e)
  }
}

export async function createFactAction(_prev: FactFormState, fd: FormData): Promise<FactFormState> {
  const session = await requireSession()
  try {
    const subjectType = str(fd, 'subjectType')
    const id = await createFact(await getDb(), session, {
      subjectType,
      subjectId: subjectType === 'COMPANY' ? null : opt(fd, subjectType === 'CERTIFICATE' ? 'certificateId' : 'productId'),
      attributeKey: str(fd, 'attributeKey') || str(fd, 'customKey'),
      value: valueFrom(fd),
      validUntil: opt(fd, 'validUntil'),
      confirm: str(fd, 'confirm') === 'on',
    })
    return done({ id })
  } catch (e) {
    return fail(e)
  }
}

export async function createCertificateAction(_prev: FactFormState, fd: FormData): Promise<FactFormState> {
  const session = await requireSession()
  try {
    await createCertificate(await getDb(), session, {
      schemeCode: str(fd, 'schemeCode').toUpperCase(),
      certNumber: str(fd, 'certNumber'),
      standard: opt(fd, 'standard'),
      issuer: opt(fd, 'issuer'),
      holderName: str(fd, 'holderName'),
      holderIsSelf: str(fd, 'holderIsSelf') === 'on',
      claimScope: str(fd, 'claimScope') || 'MADE_BY_HOLDER',
      applicableModels: str(fd, 'models')
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
      validFrom: opt(fd, 'validFrom'),
      validUntil: opt(fd, 'validUntil'),
    })
  } catch (e) {
    return fail(e)
  }
  return done()
}
