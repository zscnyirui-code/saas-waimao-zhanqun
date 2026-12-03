'use server'
// 钱包页面的服务端动作：租户与用户只取会话；入参交给 server/wallet.ts 校验。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { declareTransfer, openWallet, requestRefund, setBudget, updateWalletSettings } from '@/server/wallet'

export type WalletFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; at?: number }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}

async function run(fn: (db: Awaited<ReturnType<typeof getDb>>, s: { tenantId: string; userId: string }) => Promise<unknown>): Promise<WalletFormState> {
  const session = await requireSession()
  try {
    await fn(await getDb(), session)
  } catch (e) {
    if (e instanceof AppError) return { error: e.code, at: Date.now() }
    console.error('[wallet] action failed:', e instanceof Error ? e.message : e)
    return { error: 'unknown', at: Date.now() }
  }
  revalidatePath('/wallet', 'layout')
  return { ok: true, at: Date.now() }
}

export async function openWalletAction(_p: WalletFormState, fd: FormData): Promise<WalletFormState> {
  return run((db, s) => openWallet(db, s, str(fd, 'currency')))
}
export async function walletSettingsAction(_p: WalletFormState, fd: FormData): Promise<WalletFormState> {
  return run((db, s) =>
    updateWalletSettings(db, s, {
      lowBalanceThreshold: str(fd, 'lowBalanceThreshold') || '0',
      estimateConfirmThreshold: str(fd, 'estimateConfirmThreshold') || null,
    }),
  )
}
export async function declareTransferAction(_p: WalletFormState, fd: FormData): Promise<WalletFormState> {
  return run((db, s) => declareTransfer(db, s, { amount: str(fd, 'amount'), note: str(fd, 'note') || undefined }))
}
export async function refundAction(_p: WalletFormState, fd: FormData): Promise<WalletFormState> {
  return run((db, s) => requestRefund(db, s, { amount: str(fd, 'amount'), reason: str(fd, 'reason') || undefined, topupId: str(fd, 'topupId') || undefined }))
}
export async function budgetAction(_p: WalletFormState, fd: FormData): Promise<WalletFormState> {
  const v = str(fd, 'limit')
  return run((db, s) => setBudget(db, s, { scope: str(fd, 'scope'), period: str(fd, 'period'), limit: v === '' ? null : v }))
}
