// 商户后台 /settings/referral 纯模型（服务端与测试共用，不声明 use client）。

/** 官网地址。部署环境没有配置 WWW_URL：生产构建回落到正式官网（与 signup-pg 的协议链接一致），否则分享链接会指向 localhost */
export function referralWwwOrigin(env: Readonly<Record<string, string | undefined>>): string {
  return env.WWW_URL?.trim() || env.WWW_PUBLIC_URL?.trim() || (env.NODE_ENV === 'production' ? 'https://residential-agent.com' : 'http://localhost:3200')
}

/** 拼官网分享链接：只接受 http/https 官网地址，路径必须是站内相对路径（以单个 / 开头） */
export function buildReferralShareUrl(wwwOrigin: string, sharePath: string | null): string | null {
  if (!sharePath?.startsWith('/') || sharePath.startsWith('//')) return null
  let origin: URL
  try {
    origin = new URL(wwwOrigin.trim())
  } catch {
    return null
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return null
  return `${origin.origin}${sharePath}`
}

function microsToCents(micros: string): { negative: boolean; cents: bigint } {
  let n: bigint
  try {
    n = BigInt(micros)
  } catch {
    n = 0n
  }
  const negative = n < 0n
  return { negative, cents: (negative ? -n : n) / 10_000n }
}

function centsText(cents: bigint): string {
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${whole}.${(cents % 100n).toString().padStart(2, '0')}`
}

/** 美元 micros → "$1.23"（按分向下取整） */
export function formatUsdMicros(micros: string): string {
  const { negative, cents } = microsToCents(micros)
  return `${negative ? '-' : ''}$${centsText(cents)}`
}

/** 钱包币种 micros → "MYR 4.47"（按分向下取整） */
export function formatMicros(micros: string, currency: string): string {
  const { negative, cents } = microsToCents(micros)
  return `${currency} ${negative ? '-' : ''}${centsText(cents)}`
}

/** 万分比 → 百分比文本 */
export function formatBpsAsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100)
  const frac = String(Math.abs(bps % 100))
    .padStart(2, '0')
    .replace(/0+$/, '')
  return frac ? `${whole}.${frac}%` : `${whole}%`
}
