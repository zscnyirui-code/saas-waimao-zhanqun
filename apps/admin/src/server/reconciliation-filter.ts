// 结算报表筛选条件：周期、币种、账期（年、年月或真实存在的日期），列表与导出共用。
import { z } from 'zod'

function isBillingPeriod(value: string): boolean {
  if (value === '') return true
  if (!/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/.test(value)) return false
  return value.length < 10 || new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
}

export const settlementFilterSchema = z.object({
  periodType: z.enum(['all', 'daily', 'monthly']).default('all'),
  currency: z
    .string()
    .regex(/^(ALL|[A-Z]{3})$/)
    .default('ALL'),
  billingPeriod: z.string().trim().refine(isBillingPeriod).default(''),
})
