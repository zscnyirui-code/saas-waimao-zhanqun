'use server'
// 营销页面的服务端动作：租户与用户只取会话；入参交给 server/marketing.ts 校验。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { getDb } from '@/server/db'
import {
  acceptSocialTerms,
  cancelPost,
  confirmPost,
  disconnectAccount,
  PLATFORMS,
  pauseAutomation,
  resumeAccount,
  resumeAutomation,
  revisePost,
  revokeGrant,
  savePlanSettings,
  setAutonomy,
  setTiktokMode,
  signGrant,
  updatePost,
} from '@/server/marketing'
import { requireSession } from '@/server/session'

export type MktFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; at?: number; count?: number; newId?: string }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const list = (s: string): string[] =>
  s
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
/** 空串不传；非数字传 NaN 让服务端按非法处理 */
const int = (s: string): number | undefined => (s === '' ? undefined : Number(s))

async function run(fn: (db: Awaited<ReturnType<typeof getDb>>, s: { tenantId: string; userId: string }) => Promise<unknown>): Promise<MktFormState> {
  const session = await requireSession()
  let out: unknown
  try {
    out = await fn(await getDb(), session)
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    console.error('[marketing] action failed:', e instanceof Error ? e.message : e)
    return { error: 'unknown', at: Date.now() }
  }
  revalidatePath('/marketing', 'layout')
  const r: MktFormState = { ok: true, at: Date.now() }
  if (typeof out === 'string') r.newId = out
  else if (out && typeof out === 'object' && 'cancelledPosts' in out) r.count = Number((out as { cancelledPosts: number }).cancelledPosts)
  return r
}

export async function tiktokModeAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => setTiktokMode(db, s, str(fd, 'id'), str(fd, 'mode')))
}
export async function disconnectAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => disconnectAccount(db, s, str(fd, 'id')))
}
export async function resumeAccountAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => resumeAccount(db, s, str(fd, 'id')))
}

export async function planSettingsAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  const weekly: Record<string, number> = {}
  for (const p of PLATFORMS) {
    const v = str(fd, `freq_${p}`)
    if (v !== '') weekly[p] = Number(v)
  }
  const patch: Record<string, unknown> = {
    weeklyFrequency: weekly,
    avoidTopics: list(str(fd, 'avoidTopics')),
    blackoutDates: list(str(fd, 'blackoutDates')),
  }
  if (fd.has('focus')) patch.focusProductIds = fd.getAll('focus').filter((x): x is string => typeof x === 'string' && x !== '')
  if (fd.has('initialConfirmCount')) patch.initialConfirmCount = Number(str(fd, 'initialConfirmCount'))
  return run((db, s) => savePlanSettings(db, s, patch))
}

function postPatch(fd: FormData): Record<string, unknown> {
  const p: Record<string, unknown> = {}
  if (fd.has('caption')) p.caption = str(fd, 'caption')
  if (fd.has('hashtags')) p.hashtags = list(str(fd, 'hashtags').replace(/\s+/g, ','))
  if (fd.has('linkUrl')) p.linkUrl = str(fd, 'linkUrl')
  if (fd.has('topic')) p.topic = str(fd, 'topic') || null
  // 页面在浏览器里把本地时间换成 ISO 再交上来，只在改动时才有这个字段
  if (fd.has('publishAt')) p.publishAt = str(fd, 'publishAt')
  if (fd.has('isPromotionalField')) p.isPromotional = fd.get('isPromotional') === 'on'
  return p
}

export async function updatePostAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => updatePost(db, s, str(fd, 'id'), postPatch(fd)))
}
export async function confirmPostAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => confirmPost(db, s, str(fd, 'id'), { consent: fd.get('consent') === 'on' }))
}
export async function cancelPostAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => cancelPost(db, s, str(fd, 'id')))
}
export async function revisePostAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => revisePost(db, s, str(fd, 'id'), postPatch(fd)))
}

export async function acceptTermsAction(_p: MktFormState, _fd: FormData): Promise<MktFormState> {
  return run((db, s) => acceptSocialTerms(db, s))
}
export async function signGrantAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  const promo = str(fd, 'promoSharePct')
  return run((db, s) =>
    signGrant(db, s, {
      platform: str(fd, 'platform'),
      days: Number(str(fd, 'days')),
      weeklyMax: int(str(fd, 'weeklyMax')),
      promoShareMax: promo === '' ? undefined : Number(promo) / 100,
      mediaTypes: fd.getAll('mediaTypes').length > 0 ? fd.getAll('mediaTypes') : undefined,
      languages: str(fd, 'languages') === '' ? undefined : list(str(fd, 'languages')),
      allowAiImages: fd.get('allowAiImages') === 'on',
    }),
  )
}
export async function revokeGrantAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => revokeGrant(db, s, str(fd, 'id'), str(fd, 'reason')))
}
export async function autonomyAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => setAutonomy(db, s, str(fd, 'action'), str(fd, 'level')))
}
export async function pauseAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => pauseAutomation(db, s, { scope: str(fd, 'scope'), reason: str(fd, 'reason') }))
}
export async function resumeAutomationAction(_p: MktFormState, fd: FormData): Promise<MktFormState> {
  return run((db, s) => resumeAutomation(db, s, str(fd, 'id')))
}
