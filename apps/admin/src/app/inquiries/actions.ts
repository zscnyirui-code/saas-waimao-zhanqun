'use server'
// 询盘页面的服务端动作：一律从会话取租户与用户，入参只当作不可信输入交给 server/inquiries.ts 校验。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { startStepUp } from '@/server/auth'
import { getDb } from '@/server/db'
import { addInquiryNote, assignInquiry, changeInquiryStatus, setInquiryTags } from '@/server/inquiries'
import { cookieSecure } from '@/server/profile'
import { requireSession } from '@/server/session'
import { STEPUP_COOKIE } from './shared'

export type ActionState = { ok?: boolean; error?: ErrorCode | 'unknown'; at?: number }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v : ''
}

async function run(id: string, fn: () => Promise<unknown>): Promise<ActionState> {
  try {
    await fn()
    revalidatePath('/inquiries')
    revalidatePath(`/inquiries/${id}`)
    return { ok: true, at: Date.now() }
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    console.error('[inquiries] action failed:', e instanceof Error ? e.message : e)
    return { error: 'unknown', at: Date.now() }
  }
}

export async function changeStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(id, async () => changeInquiryStatus(await getDb(), session, id, str(fd, 'status')))
}

export async function assignAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  const assignee = str(fd, 'assignee')
  return run(id, async () => assignInquiry(await getDb(), session, id, assignee === '' ? null : assignee))
}

export async function tagsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  const tags = str(fd, 'tags').split(/[,，]/)
  return run(id, async () => setInquiryTags(await getDb(), session, id, tags))
}

export async function noteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  const mentions = fd.getAll('mentions').filter((v): v is string => typeof v === 'string' && v !== '')
  return run(id, async () => addInquiryNote(await getDb(), session, id, str(fd, 'text'), mentions))
}

export async function markSpamAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(id, async () => changeInquiryStatus(await getDb(), session, id, 'SPAM'))
}

export type StepUpState = { sent?: boolean; devCode?: string; error?: 'invalidEmail' | 'unavailable' }

/** 导出前的再次验证第一步：给本人邮箱发验证码，挑战号记在短期 Cookie 里 */
export async function sendExportCodeAction(_prev: StepUpState, fd: FormData): Promise<StepUpState> {
  const session = await requireSession()
  try {
    const { challengeId, devCode } = await startStepUp(str(fd, 'email'), session.userId)
    const store = await cookies()
    store.set(STEPUP_COOKIE, challengeId, { httpOnly: true, sameSite: 'strict', path: '/inquiries', secure: await cookieSecure(), maxAge: 600 })
    return devCode ? { sent: true, devCode } : { sent: true }
  } catch (e) {
    if (e instanceof AppError && e.code === 'invalid_input') return { error: 'invalidEmail' }
    if (e instanceof AppError && e.code === 'forbidden') return { error: 'unavailable' }
    throw e
  }
}
