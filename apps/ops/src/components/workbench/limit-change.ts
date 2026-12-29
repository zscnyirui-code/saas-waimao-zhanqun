// How a changed member or storage limit is written for staff.

export type LimitChangeView = {
  readonly limit: 'members' | 'storageBytes'
  /** null stands for the platform default */
  readonly from: number | null
  readonly to: number | null
  readonly reason: string
}

/** Binary units, two decimals at most, never rounded up. */
export function sizeText(bytes: string | number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let step = 0
  while (step < units.length - 1 && Number(bytes) >= 1024 ** (step + 1)) step++
  return `${Math.floor((Number(bytes) * 100) / 1024 ** step) / 100} ${units[step]}`
}

export function limitChangeText(locale: string, change: LimitChangeView): string {
  const en = locale === 'en'
  const value = (v: number | null) => (v === null ? (en ? 'platform default' : '平台默认') : change.limit === 'storageBytes' ? sizeText(v) : String(v))
  const name = change.limit === 'storageBytes' ? (en ? 'Storage' : '存储空间') : en ? 'Members' : '成员数'
  return en
    ? `${name}: ${value(change.from)} → ${value(change.to)}. Reason: ${change.reason}`
    : `${name}：${value(change.from)} → ${value(change.to)}。原因：${change.reason}`
}
