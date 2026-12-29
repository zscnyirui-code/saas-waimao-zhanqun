import { localTime } from './local-time'

// Why bank details are not ready yet, and from when. A new receiving account waits 24 hours before it can be turned on.
export function payoutReadyText(locale: string, currency: string, readyAtIso: string | null, now = Date.now()): string {
  const en = locale === 'en'
  if (!readyAtIso)
    return en
      ? `No ${currency} account has been added: a new one can be turned on 24 hours after you add it.`
      : `还没有添加 ${currency} 账户：新账户添加 24 小时后才能启用。`
  if (Date.parse(readyAtIso) <= now)
    return en
      ? `A ${currency} account has passed its waiting period but is not turned on: turn it on under Settings > Payments.`
      : `一个 ${currency} 账户已过等待期但尚未启用：请到“设置 > 收款”启用。`
  const when = localTime(readyAtIso, 'UTC')
  return en
    ? `A ${currency} account is in its 24-hour waiting period and can be turned on from ${when}.`
    : `一个 ${currency} 账户正在 24 小时等待期内，${when} 起可以启用。`
}
