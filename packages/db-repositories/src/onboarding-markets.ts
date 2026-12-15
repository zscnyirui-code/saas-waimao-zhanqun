import { AppError, isCountryCode, isSiteLocale, SITE_LOCALES, type SiteLocale } from '@platform/core'
import type { Tx } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface OnboardingMarketsSelection {
  readonly sessionId: string
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
}

type IndustryPin = {
  readonly industry_pack: string | null
  readonly industry_pack_version: string | null
}

// ISO 3166-1 alpha-2 正式分配的 249 个国家与地区代码（不含 EU/EZ/UN/ZZ/XX 等区域或保留码，不从认证区域推断国家）。
const ISO_3166_1_ALPHA2_CODES: ReadonlySet<string> = new Set([
  'AD',
  'AE',
  'AF',
  'AG',
  'AI',
  'AL',
  'AM',
  'AO',
  'AQ',
  'AR',
  'AS',
  'AT',
  'AU',
  'AW',
  'AX',
  'AZ',
  'BA',
  'BB',
  'BD',
  'BE',
  'BF',
  'BG',
  'BH',
  'BI',
  'BJ',
  'BL',
  'BM',
  'BN',
  'BO',
  'BQ',
  'BR',
  'BS',
  'BT',
  'BV',
  'BW',
  'BY',
  'BZ',
  'CA',
  'CC',
  'CD',
  'CF',
  'CG',
  'CH',
  'CI',
  'CK',
  'CL',
  'CM',
  'CN',
  'CO',
  'CR',
  'CU',
  'CV',
  'CW',
  'CX',
  'CY',
  'CZ',
  'DE',
  'DJ',
  'DK',
  'DM',
  'DO',
  'DZ',
  'EC',
  'EE',
  'EG',
  'EH',
  'ER',
  'ES',
  'ET',
  'FI',
  'FJ',
  'FK',
  'FM',
  'FO',
  'FR',
  'GA',
  'GB',
  'GD',
  'GE',
  'GF',
  'GG',
  'GH',
  'GI',
  'GL',
  'GM',
  'GN',
  'GP',
  'GQ',
  'GR',
  'GS',
  'GT',
  'GU',
  'GW',
  'GY',
  'HK',
  'HM',
  'HN',
  'HR',
  'HT',
  'HU',
  'ID',
  'IE',
  'IL',
  'IM',
  'IN',
  'IO',
  'IQ',
  'IR',
  'IS',
  'IT',
  'JE',
  'JM',
  'JO',
  'JP',
  'KE',
  'KG',
  'KH',
  'KI',
  'KM',
  'KN',
  'KP',
  'KR',
  'KW',
  'KY',
  'KZ',
  'LA',
  'LB',
  'LC',
  'LI',
  'LK',
  'LR',
  'LS',
  'LT',
  'LU',
  'LV',
  'LY',
  'MA',
  'MC',
  'MD',
  'ME',
  'MF',
  'MG',
  'MH',
  'MK',
  'ML',
  'MM',
  'MN',
  'MO',
  'MP',
  'MQ',
  'MR',
  'MS',
  'MT',
  'MU',
  'MV',
  'MW',
  'MX',
  'MY',
  'MZ',
  'NA',
  'NC',
  'NE',
  'NF',
  'NG',
  'NI',
  'NL',
  'NO',
  'NP',
  'NR',
  'NU',
  'NZ',
  'OM',
  'PA',
  'PE',
  'PF',
  'PG',
  'PH',
  'PK',
  'PL',
  'PM',
  'PN',
  'PR',
  'PS',
  'PT',
  'PW',
  'PY',
  'QA',
  'RE',
  'RO',
  'RS',
  'RU',
  'RW',
  'SA',
  'SB',
  'SC',
  'SD',
  'SE',
  'SG',
  'SH',
  'SI',
  'SJ',
  'SK',
  'SL',
  'SM',
  'SN',
  'SO',
  'SR',
  'SS',
  'ST',
  'SV',
  'SX',
  'SY',
  'SZ',
  'TC',
  'TD',
  'TF',
  'TG',
  'TH',
  'TJ',
  'TK',
  'TL',
  'TM',
  'TN',
  'TO',
  'TR',
  'TT',
  'TV',
  'TW',
  'TZ',
  'UA',
  'UG',
  'UM',
  'US',
  'UY',
  'UZ',
  'VA',
  'VC',
  'VE',
  'VG',
  'VI',
  'VN',
  'VU',
  'WF',
  'WS',
  'YE',
  'YT',
  'ZA',
  'ZM',
  'ZW',
])

const MAX_TARGET_MARKETS = ISO_3166_1_ALPHA2_CODES.size

function parseTargetMarkets(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TARGET_MARKETS) {
    throw new AppError('invalid_input', 'targetMarkets 必须是非空的 ISO 3166-1 国家代码数组')
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (!isCountryCode(item) || !ISO_3166_1_ALPHA2_CODES.has(item) || seen.has(item)) {
      throw new AppError('invalid_input', 'targetMarkets 仅接受不重复的两位大写 ISO 3166-1 国家代码，不接受认证区域或未规范化输入')
    }
    seen.add(item)
    out.push(item)
  }
  return out
}

function parseSiteLocales(raw: unknown): SiteLocale[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SITE_LOCALES.length) {
    throw new AppError('invalid_input', 'siteLocales 必须是非空的受支持站点语言数组')
  }
  const seen = new Set<SiteLocale>()
  const out: SiteLocale[] = []
  for (const item of raw) {
    if (!isSiteLocale(item) || seen.has(item)) {
      throw new AppError('invalid_input', 'siteLocales 仅接受不重复的 SITE_LOCALES 语言代码')
    }
    seen.add(item)
    out.push(item)
  }
  return out
}

/**
 * A3-01 / A3-02 / A3-14：在原 MEMBER 事务内显式确认目标市场（ISO 国家代码）与支持的站点语言，
 * 保留已绑定行业包版本并推进向导至 MATERIALS，记录 STEP_COMPLETED(MARKETS) 与 STEP_ENTERED(MATERIALS) 各一次。
 * 首次保存返回 true；同值重放返回 false 且不触发行重写或重复事件。
 */
export async function confirmOnboardingMarkets(tx: Tx, input: OnboardingMarketsSelection): Promise<boolean> {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', '需要已认证的成员事务')
  }
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== 3 ||
    Object.keys(input).some((k) => !['sessionId', 'targetMarkets', 'siteLocales'].includes(k))
  ) {
    throw new AppError('invalid_input', '只接受向导编号、目标市场国家代码与站点语言')
  }

  const sessionId = assertUuidInput(input.sessionId, 'sessionId')
  const targetMarkets = parseTargetMarkets(input.targetMarkets)
  const siteLocales = parseSiteLocales(input.siteLocales)

  // 锁序与 startOrResumeOnboarding / confirmOnboardingIndustry 一致：先锁租户，再锁成员，独立复核写权限。
  const tenant = (
    await tx.query<IndustryPin>(
      `SELECT industry_pack, industry_pack_version FROM tenant
       WHERE id = app_tenant_id() AND app_initiator() = 'MEMBER' AND status IN ('ONBOARDING', 'ACTIVE')
       FOR UPDATE`,
    )
  ).rows[0]
  if (!tenant) throw new AppError('forbidden', '当前租户不可用')

  const member = await tx.query(
    `SELECT 1 FROM membership
     WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND status = 'ACTIVE'
     FOR SHARE`,
  )
  if (!member.rows.length) throw new AppError('forbidden', '需要在任成员')

  const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed")
  if (!permission.rows[0]?.allowed) throw new AppError('forbidden', '无权确认目标市场与站点语言')

  const progress = (
    await tx.query<IndustryPin & { initial: boolean; replay: boolean }>(
      `SELECT industry_pack, industry_pack_version,
              status = 'IN_PROGRESS'
                AND current_step = 'MARKETS'
                AND completed_steps = ARRAY['INDUSTRY']::text[]
                AND cardinality(target_markets) = 0
                AND cardinality(site_locales) = 0 AS initial,
              current_step <> 'MARKETS'
                AND 'INDUSTRY' = ANY(completed_steps)
                AND 'MARKETS' = ANY(completed_steps)
                AND target_markets = $2::text[]
                AND site_locales = $3::text[] AS replay
         FROM onboarding_session
        WHERE tenant_id = app_tenant_id() AND id = $1
          FOR UPDATE`,
      [sessionId, targetMarkets, siteLocales],
    )
  ).rows[0]
  if (!progress) throw new AppError('not_found', '向导不存在')

  const hasConsistentIndustryPin =
    tenant.industry_pack !== null &&
    tenant.industry_pack_version !== null &&
    progress.industry_pack === tenant.industry_pack &&
    progress.industry_pack_version === tenant.industry_pack_version
  if (!hasConsistentIndustryPin) {
    throw new AppError('conflict', '尚未完成行业绑定或行业绑定不一致，请重新读取向导')
  }
  if (progress.replay) {
    return false
  }
  if (!progress.initial) {
    throw new AppError('conflict', '目标市场与站点语言已保存或向导进度已变更，请重新读取向导')
  }

  const events = await tx.query(
    `WITH advanced AS (
       UPDATE onboarding_session s
          SET target_markets = $2::text[],
              site_locales = $3::text[],
              current_step = 'MATERIALS',
              completed_steps = array_append(s.completed_steps, 'MARKETS'),
              last_activity_at = statement_timestamp()
        WHERE s.tenant_id = app_tenant_id() AND s.id = $1
        RETURNING s.tenant_id, s.id
     )
     INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
     SELECT a.tenant_id, a.id, app_user_id(), e.event, e.step
       FROM advanced a
      CROSS JOIN (VALUES ('STEP_COMPLETED', 'MARKETS'), ('STEP_ENTERED', 'MATERIALS')) AS e(event, step)`,
    [sessionId, targetMarkets, siteLocales],
  )
  if (events.rowCount !== 2) {
    throw new AppError('conflict', '未能保存目标市场与站点语言向导进度')
  }
  return true
}
