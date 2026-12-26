// E3-01 定金与尾款：弹窗里的文案与拆分算法。金额是最小货币单位整数，尾款 = 总额 - 定金，两者必然相加等于总额。

const COPY = {
  en: {
    label: 'Deposit percentage (optional)',
    hint: 'Leave empty to ask for the whole amount. Enter 1 to 99 to split the quote into a deposit and a balance. This cannot be changed after the first request.',
    invalid: 'Enter a whole number from 1 to 99 that leaves both a deposit and a balance, or leave the field empty.',
    preview: 'Deposit {deposit}, balance {balance}',
    planChanged: 'The payment plan for this quote has changed. Reload the page and try again.',
  },
  'zh-CN': {
    label: '定金比例（选填，%）',
    hint: '留空表示收全款。填 1 到 99，会把报价分成定金和尾款两笔。发起第一笔收款后不能再改。',
    invalid: '请输入 1 到 99 的整数，且定金和尾款都要大于零；或者留空。',
    preview: '定金 {deposit}，尾款 {balance}',
    planChanged: '这份报价的付款计划已经变了。请刷新页面后再试。',
  },
}

export const getDepositCopy = (locale: string) => (locale === 'en' ? COPY.en : COPY['zh-CN'])

/** 定金按比例四舍五入到最小单位。比例不合法或任一笔为零时返回 null。 */
export function splitDeposit(totalMinor: string, percentText: string) {
  if (!/^[1-9]\d?$/.test(percentText) || !/^\d+$/.test(totalMinor)) return null
  const total = BigInt(totalMinor)
  const deposit = (total * BigInt(percentText) + 50n) / 100n
  const balance = total - deposit
  if (deposit <= 0n || balance <= 0n) return null
  // 客户可见的里程碑名称沿用服务端默认的英文写法
  return [
    { seq: 1, kind: 'DEPOSIT', label: `${percentText}% deposit`, amountMinor: deposit.toString() },
    { seq: 2, kind: 'BALANCE', label: `${100 - Number(percentText)}% balance`, amountMinor: balance.toString() },
  ] as const
}
