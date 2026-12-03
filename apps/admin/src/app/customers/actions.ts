'use server'
// 客户页面的服务端动作：租户与用户只取会话；入参交给 server/crm.ts 校验。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { addCompanyNote, createCompany, createContact, createDeal, createTask, setTaskStatus, updateCompany, updateDealStage } from '@/server/crm'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { parseMoney } from './shared'

export type FormState = { ok?: boolean; error?: ErrorCode | 'unknown'; field?: string; at?: number }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const opt = (fd: FormData, k: string): string | null => str(fd, k) || null
const tagsOf = (fd: FormData): string[] => str(fd, 'tags').split(/[,，]/)

async function run(path: string, fn: () => Promise<unknown>): Promise<FormState> {
  try {
    await fn()
    revalidatePath('/customers')
    revalidatePath(path)
    return { ok: true, at: Date.now() }
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    console.error('[customers] action failed:', e instanceof Error ? e.message : e)
    return { error: 'unknown', at: Date.now() }
  }
}

/** 新增客户：公司必填，可同时建主要联系人；成功后进详情页 */
export async function createCustomerAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  let id: string
  try {
    const db = await getDb()
    id = await createCompany(db, session, {
      name: str(fd, 'name'),
      emailDomain: opt(fd, 'emailDomain'),
      country: opt(fd, 'country')?.toUpperCase() ?? null,
      tags: tagsOf(fd),
    })
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    throw e
  }
  // 公司已建好：联系人失败时也进详情页并提示，免得重试再建一家重复公司（预审 P3）
  let contactError: string | null = null
  if (opt(fd, 'contactName') || opt(fd, 'contactEmail') || opt(fd, 'contactPhone')) {
    try {
      await createContact(await getDb(), session, {
        companyId: id,
        name: opt(fd, 'contactName'),
        email: opt(fd, 'contactEmail'),
        phone: opt(fd, 'contactPhone'),
      })
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      contactError = e.code
    }
  }
  revalidatePath('/customers')
  redirect(contactError ? `/customers/${id}?contact_error=${contactError}` : `/customers/${id}`)
}

export async function updateCompanyAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(`/customers/${id}`, async () =>
    updateCompany(await getDb(), session, id, {
      name: str(fd, 'name'),
      emailDomain: opt(fd, 'emailDomain'),
      website: opt(fd, 'website'),
      country: opt(fd, 'country')?.toUpperCase() ?? null,
      tags: tagsOf(fd),
    }),
  )
}

export async function addContactAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  const companyId = str(fd, 'companyId')
  return run(`/customers/${companyId}`, async () =>
    createContact(await getDb(), session, {
      companyId,
      name: opt(fd, 'name'),
      email: opt(fd, 'email'),
      phone: opt(fd, 'phone'),
      language: opt(fd, 'language'),
    }),
  )
}

export async function addNoteAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  const companyId = str(fd, 'companyId')
  return run(`/customers/${companyId}`, async () => addCompanyNote(await getDb(), session, companyId, str(fd, 'note')))
}

export async function createDealAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  const companyId = str(fd, 'companyId')
  const currency = opt(fd, 'currency')
  const amountText = str(fd, 'amount')
  let amountMinor: number | null = null
  if (amountText !== '') {
    if (!currency) return { error: 'invalid_input', field: 'currency', at: Date.now() }
    amountMinor = parseMoney(amountText, currency)
    if (amountMinor === null) return { error: 'invalid_input', field: 'amount', at: Date.now() }
  }
  return run(`/customers/${companyId}`, async () =>
    createDeal(await getDb(), session, {
      companyId,
      title: str(fd, 'title'),
      amountMinor,
      currency: amountMinor === null ? null : currency,
      nextFollowUpOn: opt(fd, 'nextFollowUpOn'),
      ownerUserId: opt(fd, 'ownerUserId'),
    }),
  )
}

export async function dealStageAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  const companyId = str(fd, 'companyId')
  return run(`/customers/${companyId}`, async () => updateDealStage(await getDb(), session, str(fd, 'dealId'), str(fd, 'stage'), opt(fd, 'closeReason')))
}

export async function createTaskAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const session = await requireSession()
  const companyId = str(fd, 'companyId')
  const due = opt(fd, 'dueAt')
  return run(`/customers/${companyId}`, async () =>
    createTask(await getDb(), session, {
      title: str(fd, 'title'),
      dueAt: due ? new Date(`${due}T09:00:00Z`) : null,
      assigneeUserId: opt(fd, 'assigneeUserId'),
      contactId: opt(fd, 'contactId'),
      dealId: opt(fd, 'dealId'),
    }),
  )
}

export async function taskStatusAction(fd: FormData): Promise<void> {
  const session = await requireSession()
  const companyId = str(fd, 'companyId')
  await run(`/customers/${companyId}`, async () => setTaskStatus(await getDb(), session, str(fd, 'taskId'), str(fd, 'status')))
}
