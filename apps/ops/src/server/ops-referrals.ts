// 平台运营台 /referrals 服务端真库查询与权限校验：
// 1. 强制校验 PostgreSQL staff_account 真实角色（解决 FINANCE_OPS 在旧会话 role='OPS_READONLY' 下被误判只读，以及已降权员工的旧 Cookie 越权）；
// 2. 拦截带 qaTenantIds 的租户隔离 QA 会话跨租户读取全平台推荐关系或修改全局返利比例；
// 3. 支持按商户名/slug/推荐码筛选（?merchant=），并聚合每个推荐人的累计分成、已发放、待发放（美元 micros 与钱包币种）及每笔发放的参考汇率版本。

import { isAppError } from '@platform/core'
import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type { OpsReferralPayoutItem, OpsReferrerShareSummary } from '@/app/referrals/referrals-model'
import type { Db } from '../../../../packages/db/src/client.ts'
import { verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import type { OpsReferralItem } from '../../../../packages/db-repositories/src/referral.ts'

const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

function shortHashRef(rawId: string, prefix: 'REF' | 'PAY' | 'TNT'): string {
  const input = rawId.trim()
  if (!input) return `${prefix}-000000`
  if (prefix === 'TNT' && isRefUuid(input)) return toMerchantRef(input, 'TNT')
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${prefix}-${(hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)}`
}

function scrubUuids(value: string): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => shortHashRef(matched, 'TNT'))
}

function pickLocalizedTenantName(locale: string, row: { readonly legal_name: string; readonly display_name_zh: string | null; readonly slug: string }): string {
  const zh = row.display_name_zh?.trim() ?? ''
  const legal = row.legal_name.trim()
  const chosen = locale === 'en' ? legal || zh || row.slug : zh || legal || row.slug
  return scrubUuids(chosen)
}

function formatDateOnly(value: Date | string | null): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

export async function verifyReferralsStaffRoleInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly email: string
    readonly qaTenantIds?: readonly string[]
    readonly reason: string
  },
): Promise<{ readonly allowed: true; readonly staffRole: string } | { readonly allowed: false }> {
  if (input.qaTenantIds !== undefined) {
    return { allowed: false }
  }
  try {
    const verified = await verifyOpsPlatformStaffInDb(db, {
      staffId: input.staffId,
      email: input.email,
      reason: input.reason,
    })
    return { allowed: true, staffRole: verified.staffRole }
  } catch (error) {
    if (isAppError(error) && (error.code === 'forbidden' || error.code === 'unauthenticated')) {
      return { allowed: false }
    }
    throw error
  }
}

export interface OpsReferralsSupplement {
  readonly referrals: OpsReferralItem[]
  readonly referrerSummaries: OpsReferrerShareSummary[]
  readonly payouts: OpsReferralPayoutItem[]
}

export async function loadOpsReferralsSupplementInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly reason: string
    readonly locale: string
    readonly merchantQuery: string
    readonly baseReferrals: readonly OpsReferralItem[]
  },
): Promise<OpsReferralsSupplement> {
  const trimmedQuery = input.merchantQuery.trim()
  const likeParam = trimmedQuery ? `%${escapeIlikePattern(trimmedQuery)}%` : null

  return db.asPlatform({ staffId: input.staffId, reason: input.reason }, async (tx) => {
    const tenantIds = Array.from(new Set(input.baseReferrals.flatMap((r) => [r.referrerTenantId, r.referredTenantId])))
    const tenantMap = new Map<string, { slug: string; legal_name: string; display_name_zh: string | null }>()
    if (tenantIds.length > 0) {
      const { rows: tRows } = await tx.query<{
        id: string
        slug: string
        legal_name: string
        display_name_zh: string | null
      }>('SELECT id::text AS id, slug, legal_name, display_name_zh FROM tenant WHERE id = ANY($1::uuid[])', [tenantIds])
      for (const row of tRows) {
        tenantMap.set(row.id, row)
      }
    }

    const qLower = trimmedQuery.toLowerCase()
    const localizedReferrals: OpsReferralItem[] = []
    for (const item of input.baseReferrals) {
      const refT = tenantMap.get(item.referrerTenantId)
      const dstT = tenantMap.get(item.referredTenantId)
      const referrerName = refT ? pickLocalizedTenantName(input.locale, refT) : scrubUuids(item.referrerName)
      const referredName = dstT ? pickLocalizedTenantName(input.locale, dstT) : scrubUuids(item.referredName)
      if (qLower) {
        const haystack = [
          referrerName,
          referredName,
          refT?.legal_name ?? '',
          refT?.display_name_zh ?? '',
          refT?.slug ?? '',
          dstT?.legal_name ?? '',
          dstT?.display_name_zh ?? '',
          dstT?.slug ?? '',
          item.code,
        ]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(qLower)) continue
      }
      localizedReferrals.push({
        ...item,
        referrerName,
        referredName,
      })
    }

    const { rows: summaryRows } = await tx.query<{
      tenant_id: string
      slug: string
      legal_name: string
      display_name_zh: string | null
      referral_code: string | null
      referred_count: number
      wallet_currency: string | null
      accrued_usd_micros: string
      paid_usd_micros: string
      pending_usd_micros: string
      paid_wallet_micros: string | null
      pending_wallet_micros: string | null
      pending_fx_date: Date | string | null
    }>(
      `WITH referrer_ids AS (
         SELECT tenant_id FROM referral
         UNION
         SELECT tenant_id FROM referral_accrual
         UNION
         SELECT tenant_id FROM referral_payout
       ),
       base AS (
         SELECT rt.id AS tenant_id,
                rt.slug,
                rt.legal_name,
                rt.display_name_zh,
                rc.code AS referral_code,
                w.currency AS wallet_currency,
                (SELECT count(*)::int FROM referral r WHERE r.tenant_id = rt.id) AS referred_count,
                COALESCE((SELECT sum(a.amount_usd_micros) FROM referral_accrual a WHERE a.tenant_id = rt.id), 0) AS accrued_usd,
                COALESCE((SELECT sum(p.amount_usd_micros) FROM referral_payout p WHERE p.tenant_id = rt.id), 0) AS paid_usd,
                CASE
                  WHEN w.currency IS NULL THEN NULL
                  ELSE COALESCE((SELECT sum(p.amount_micros) FROM referral_payout p WHERE p.tenant_id = rt.id), 0)
                END AS paid_wallet
           FROM referrer_ids rid
           JOIN tenant rt ON rt.id = rid.tenant_id
           LEFT JOIN referral_code rc ON rc.tenant_id = rt.id
           LEFT JOIN wallet w ON w.tenant_id = rt.id
          WHERE ($1::text IS NULL
             OR rt.legal_name ILIKE $1 ESCAPE '\\'
             OR COALESCE(rt.display_name_zh, '') ILIKE $1 ESCAPE '\\'
             OR rt.slug ILIKE $1 ESCAPE '\\'
             OR COALESCE(rc.code, '') ILIKE $1 ESCAPE '\\'
             OR EXISTS (
                  SELECT 1
                    FROM referral r2
                    JOIN tenant dt2 ON dt2.id = r2.referred_tenant_id
                   WHERE r2.tenant_id = rt.id
                     AND (dt2.legal_name ILIKE $1 ESCAPE '\\'
                       OR COALESCE(dt2.display_name_zh, '') ILIKE $1 ESCAPE '\\'
                       OR dt2.slug ILIKE $1 ESCAPE '\\'
                       OR r2.code ILIKE $1 ESCAPE '\\')
                ))
       )
       SELECT b.tenant_id::text AS tenant_id,
              b.slug,
              b.legal_name,
              b.display_name_zh,
              b.referral_code,
              b.referred_count,
              b.wallet_currency,
              b.accrued_usd::text AS accrued_usd_micros,
              b.paid_usd::text AS paid_usd_micros,
              (b.accrued_usd - b.paid_usd)::text AS pending_usd_micros,
              b.paid_wallet::text AS paid_wallet_micros,
              CASE
                WHEN b.wallet_currency IS NULL THEN NULL
                WHEN b.wallet_currency = 'USD' THEN (b.accrued_usd - b.paid_usd)::text
                WHEN fx.rate IS NOT NULL THEN floor((b.accrued_usd - b.paid_usd)::numeric * fx.rate)::bigint::text
                ELSE NULL
              END AS pending_wallet_micros,
              fx.effective_date AS pending_fx_date
         FROM base b
         LEFT JOIN LATERAL (
           SELECT x.rate, x.effective_date
             FROM fx_rate x
            WHERE b.wallet_currency IS NOT NULL
              AND b.wallet_currency <> 'USD'
              AND x.quote_currency = b.wallet_currency
              AND x.effective_date <= (now() AT TIME ZONE 'UTC')::date
            ORDER BY x.effective_date DESC
            LIMIT 1
         ) fx ON true
        ORDER BY b.accrued_usd DESC, b.legal_name ASC
        LIMIT 200`,
      [likeParam],
    )

    const referrerSummaries: OpsReferrerShareSummary[] = summaryRows.map((row) => {
      const paidWallet = row.paid_wallet_micros
      const pendingWallet = row.pending_wallet_micros
      const accruedWallet =
        row.wallet_currency === 'USD'
          ? row.accrued_usd_micros
          : paidWallet !== null && pendingWallet !== null
            ? (BigInt(paidWallet) + BigInt(pendingWallet)).toString()
            : null
      return {
        referrerRef: shortHashRef(row.tenant_id, 'REF'),
        referrerName: pickLocalizedTenantName(input.locale, row),
        referralCode: row.referral_code,
        referredCount: row.referred_count,
        walletCurrency: row.wallet_currency,
        accruedUsdMicros: row.accrued_usd_micros,
        paidUsdMicros: row.paid_usd_micros,
        pendingUsdMicros: row.pending_usd_micros,
        accruedWalletMicros: accruedWallet,
        paidWalletMicros: paidWallet,
        pendingWalletMicros: pendingWallet,
        pendingFxEffectiveDate: formatDateOnly(row.pending_fx_date),
      }
    })

    const { rows: payoutRows } = await tx.query<{
      id: string
      slug: string
      legal_name: string
      display_name_zh: string | null
      currency: string
      amount_usd_micros: string
      amount_micros: string
      fx_rate: string | null
      fx_effective_date: Date | string | null
      fx_source: string | null
      created_at: Date | string
    }>(
      `SELECT p.id::text AS id,
              rt.slug,
              rt.legal_name,
              rt.display_name_zh,
              p.currency,
              p.amount_usd_micros::text AS amount_usd_micros,
              p.amount_micros::text AS amount_micros,
              p.fx_rate::text AS fx_rate,
              fx.effective_date AS fx_effective_date,
              fx.source AS fx_source,
              p.created_at
         FROM referral_payout p
         JOIN tenant rt ON rt.id = p.tenant_id
         LEFT JOIN referral_code rc ON rc.tenant_id = rt.id
         LEFT JOIN fx_rate fx ON fx.id = p.fx_rate_id
        WHERE ($1::text IS NULL
           OR rt.legal_name ILIKE $1 ESCAPE '\\'
           OR COALESCE(rt.display_name_zh, '') ILIKE $1 ESCAPE '\\'
           OR rt.slug ILIKE $1 ESCAPE '\\'
           OR COALESCE(rc.code, '') ILIKE $1 ESCAPE '\\'
           OR EXISTS (
                SELECT 1
                  FROM referral r2
                  JOIN tenant dt2 ON dt2.id = r2.referred_tenant_id
                 WHERE r2.tenant_id = rt.id
                   AND (dt2.legal_name ILIKE $1 ESCAPE '\\'
                     OR COALESCE(dt2.display_name_zh, '') ILIKE $1 ESCAPE '\\'
                     OR dt2.slug ILIKE $1 ESCAPE '\\'
                     OR r2.code ILIKE $1 ESCAPE '\\')
              ))
        ORDER BY p.created_at DESC, p.id
        LIMIT 200`,
      [likeParam],
    )

    const payouts: OpsReferralPayoutItem[] = payoutRows.map((row) => ({
      payoutRef: shortHashRef(row.id, 'PAY'),
      referrerName: pickLocalizedTenantName(input.locale, row),
      currency: row.currency,
      amountUsdMicros: row.amount_usd_micros,
      amountMicros: row.amount_micros,
      fxRate: row.fx_rate,
      fxEffectiveDate: formatDateOnly(row.fx_effective_date),
      fxSource: row.fx_source ? scrubUuids(row.fx_source) : null,
      createdAtIso: new Date(row.created_at).toISOString(),
    }))

    return {
      referrals: localizedReferrals,
      referrerSummaries,
      payouts,
    }
  })
}
