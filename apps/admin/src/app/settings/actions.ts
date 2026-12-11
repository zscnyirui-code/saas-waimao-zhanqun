'use server'
// 设置页面的服务端动作：租户与用户只取会话；入参交给 server/settings.ts 校验。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import * as S from '@/server/settings'

/** 与营销页的表单状态同形（复用其 ActForm、ConfirmForm）；token 只在邀请成功时带回一次 */
export type SetFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; at?: number; count?: number; newId?: string; token?: string }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const intOrUndef = (fd: FormData, k: string): number | undefined => {
  const v = str(fd, k)
  if (v === '') return undefined
  return /^-?\d+$/.test(v) ? Number(v) : Number.NaN
}

type Db = Awaited<ReturnType<typeof getDb>>
async function run(fn: (db: Db, s: { tenantId: string; userId: string }) => Promise<unknown>): Promise<SetFormState> {
  const session = await requireSession()
  let out: unknown
  try {
    out = await fn(await getDb(), session)
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    console.error('[settings] action failed:', e instanceof Error ? e.message : e)
    return { error: 'unknown', at: Date.now() }
  }
  revalidatePath('/settings', 'layout')
  const r: SetFormState = { ok: true, at: Date.now() }
  if (out && typeof out === 'object' && 'unassignedInquiries' in out) r.count = Number((out as { unassignedInquiries: number }).unassignedInquiries)
  return r
}

// ---------------- 成员
export async function inviteAction(_p: SetFormState, fd: FormData): Promise<SetFormState> {
  const session = await requireSession()
  try {
    const r = await S.inviteMember(await getDb(), session, { email: str(fd, 'email'), role: str(fd, 'role') })
    revalidatePath('/settings', 'layout')
    return { ok: true, at: Date.now(), newId: r.id, token: r.token }
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    console.error('[settings] invite failed:', e instanceof Error ? e.message : e)
    return { error: 'unknown', at: Date.now() }
  }
}
export async function revokeInviteAction(_p: SetFormState, fd: FormData) {
  return run((db, s) => S.revokeInvite(db, s, str(fd, 'id')))
}
export async function changeRoleAction(_p: SetFormState, fd: FormData) {
  return run((db, s) => S.changeRole(db, s, str(fd, 'membershipId'), str(fd, 'role')))
}
export async function memberStatusAction(_p: SetFormState, fd: FormData) {
  return run((db, s) => S.setMemberStatus(db, s, str(fd, 'membershipId'), str(fd, 'status')))
}
export async function removeMemberAction(_p: SetFormState, fd: FormData) {
  return run((db, s) => S.removeMember(db, s, str(fd, 'membershipId')))
}
export async function grantAction(_p: SetFormState, fd: FormData) {
  const op = str(fd, 'op')
  return run((db, s) =>
    op === 'revoke'
      ? S.revokePermission(db, s, str(fd, 'membershipId'), str(fd, 'permission'))
      : S.grantPermission(db, s, str(fd, 'membershipId'), str(fd, 'permission')),
  )
}

// ---------------- 所有权转让
export async function transferAction(_p: SetFormState, fd: FormData) {
  const op = str(fd, 'op')
  const id = str(fd, 'id')
  return run((db, s) => {
    if (op === 'start') return S.startOwnershipTransfer(db, s, str(fd, 'membershipId'))
    if (op === 'accept') return S.acceptOwnershipTransfer(db, s, id)
    if (op === 'complete') return S.completeOwnershipTransfer(db, s, id)
    if (op === 'cancel') return S.cancelOwnershipTransfer(db, s, id)
    throw new AppError('invalid_input', 'unknown op')
  })
}

// ---------------- 支持人员代入
export async function supportAction(_p: SetFormState, fd: FormData) {
  const op = str(fd, 'op')
  const id = str(fd, 'id')
  return run((db, s) => {
    if (op === 'approve') return S.decideSupportAccess(db, s, id, 'APPROVE', { minutes: intOrUndef(fd, 'minutes') })
    if (op === 'deny') return S.decideSupportAccess(db, s, id, 'DENY')
    if (op === 'revoke') return S.revokeSupportAccess(db, s, id)
    throw new AppError('invalid_input', 'unknown op')
  })
}

// ---------------- 询盘
export async function inquirySettingsAction(_p: SetFormState, fd: FormData) {
  return run(async (db, s) => {
    const cur = await S.getInquirySettings(db, s)
    const next = {
      firstResponseTargetMinutes: intOrUndef(fd, 'firstResponseTargetMinutes'),
      assignmentMode: str(fd, 'assignmentMode') || undefined,
      retentionMonths: intOrUndef(fd, 'retentionMonths'),
      chatRetentionDays: intOrUndef(fd, 'chatRetentionDays'),
      replyToEmail: str(fd, 'replyToEmail') || null,
    }
    // 只送改了的字段
    const patch: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(next)) if (v !== undefined && v !== (cur as unknown as Record<string, unknown>)[k]) patch[k] = v
    const salesOwn = fd.get('salesSeesOwnOnly') === 'on'
    let did = false
    if (Object.keys(patch).length > 0) {
      await S.updateInquirySettings(db, s, patch)
      did = true
    }
    if (salesOwn !== cur.salesSeesOwnOnly) {
      await S.setInquiryVisibility(db, s, salesOwn)
      did = true
    }
    if (!did) throw new AppError('invalid_transition', 'nothing changed')
  })
}
export async function ruleAction(_p: SetFormState, fd: FormData) {
  const op = str(fd, 'op')
  const id = str(fd, 'id')
  return run((db, s) => {
    if (op === 'create')
      return S.createAssignmentRule(db, s, {
        membershipId: str(fd, 'membershipId'),
        matchCountry: str(fd, 'matchCountry').toUpperCase() || null,
        matchCategoryId: str(fd, 'matchCategoryId') || null,
      })
    if (op === 'toggle') return S.updateAssignmentRule(db, s, id, { enabled: str(fd, 'enabled') === 'true' })
    if (op === 'position') return S.updateAssignmentRule(db, s, id, { position: intOrUndef(fd, 'position') })
    if (op === 'delete') return S.deleteAssignmentRule(db, s, id)
    throw new AppError('invalid_input', 'unknown op')
  })
}

// ---------------- 通知
export async function myNotificationsAction(_p: SetFormState, fd: FormData) {
  return run(async (db, s) => {
    const { prefs: previous, inherited } = await S.getMyNotificationForm(db, s)
    const channelsOf = (prefix: string) => S.R1_CHANNELS.filter((c) => fd.get(`${prefix}:${c}`) === 'on')
    // Only compare controls on this R1 form. An unchanged checkbox is not a
    // request to turn an inherited value into an explicit personal preference.
    const sameChannels = (a: string[], b: string[]) => S.R1_CHANNELS.every((c) => a.includes(c) === b.includes(c))
    const defChannels = channelsOf('def')
    const defDigest = fd.get('def:digest') === 'on'
    const qs = str(fd, 'quietStart')
    const qe = str(fd, 'quietEnd')
    const defaults = {
      ...(sameChannels(defChannels, previous.defaults.channels) ? {} : { channels: defChannels }),
      ...(defDigest === previous.defaults.digest ? {} : { digest: defDigest }),
      ...(qs === (previous.defaults.quiet?.start ?? '') && qe === (previous.defaults.quiet?.end ?? '')
        ? {}
        : { quiet: qs === '' && qe === '' ? null : { start: qs, end: qe } }),
    }
    const events = previous.events.flatMap((prev) => {
      const ch = channelsOf(`ev:${prev.eventType}`)
      const dg = fd.get(`ev:${prev.eventType}:digest`) === 'on'
      const channelsChanged = !sameChannels(ch, prev.channels ?? previous.defaults.channels)
      const digestChanged = dg !== (prev.digest ?? previous.defaults.digest)
      if (!channelsChanged && !digestChanged) return []
      const fallback = inherited.get(prev.eventType) ?? previous.defaults
      return [
        {
          eventType: prev.eventType,
          ...(channelsChanged ? { channels: sameChannels(ch, defaults.channels ?? fallback.channels) ? null : ch } : {}),
          ...(digestChanged ? { digest: dg === (defaults.digest ?? fallback.digest) ? null : dg } : {}),
        },
      ]
    })
    const tz = str(fd, 'timeZone')
    const changedZone = tz && tz !== previous.timeZone
    if (!Object.keys(defaults).length && !events.length && !changedZone) return
    await S.saveMyNotificationPrefs(db, s, {
      ...(Object.keys(defaults).length ? { defaults } : {}),
      events,
      ...(changedZone ? { timeZone: tz } : {}),
    })
  })
}
export async function tenantNotificationsAction(_p: SetFormState, fd: FormData) {
  return run((db, s) =>
    S.saveNotificationDefaults(db, s, {
      channels: S.R1_CHANNELS.filter((c) => fd.get(`tenant:${c}`) === 'on'),
      inquiryRemindMinutes: intOrUndef(fd, 'inquiryRemindMinutes') ?? null,
      inquiryEscalateMinutes: intOrUndef(fd, 'inquiryEscalateMinutes') ?? null,
    }),
  )
}
