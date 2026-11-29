// 验收测试：常设授权的最长有效期 GRANT_MAX_DAYS（R-090，FRZ-04 统稿，所有者已确认默认值）。
// 期望值抄自 .eng/runtime/review/frz04-rulings-draft.md「### R-090」与 H6-02 的表，不取自实现：
//   - 常设授权只能签给 ACTION_AUTONOMY 中上限为 L2 的五个动作：site.publish_fact_sync、social.post、
//     inquiry.auto_receipt、article.publish、social.reply_comment；
//   - social.post 有效期不超过 90 天（F3-01），其余动作默认同样不超过 90 天；
//   - 库内镜像 app_grant_max_days() 由 packages/db/tests/core-alignment.test.ts 核对（两边一处出处）。
// 用命名空间导入：导出还没加时，这里报“没有导出”的断言失败，而不是整个文件加载失败。
import { describe, expect, it } from 'vitest'
import * as core from '../src/index.ts'

const 五个_L2_动作 = ['site.publish_fact_sync', 'social.post', 'inquiry.auto_receipt', 'article.publish', 'social.reply_comment'] as const

const 导出 = core as unknown as Record<string, unknown>
const 取上限表 = (): Record<string, unknown> => {
  const v = 导出.GRANT_MAX_DAYS
  expect(v, '@platform/core 应当导出 GRANT_MAX_DAYS（R-090）').toBeTypeOf('object')
  expect(v).not.toBeNull()
  return v as Record<string, unknown>
}
const 自主度 = core.ACTION_AUTONOMY as Record<string, { default: string; max: string }>

describe('常设授权的最长有效期 GRANT_MAX_DAYS（R-090）', () => {
  it('从 @platform/core 的入口导出，与 ACTION_AUTONOMY 并列', () => {
    expect(Object.hasOwn(导出, 'GRANT_MAX_DAYS'), 'index.ts 里没有导出 GRANT_MAX_DAYS').toBe(true)
    取上限表()
  })

  it('键集恰好是上限为 L2 的五个动作，不多不少', () => {
    expect(Object.keys(取上限表()).sort()).toEqual([...五个_L2_动作].sort())
  })

  it('每个动作的上限都是 90 天（整数）', () => {
    const 表 = 取上限表()
    for (const 动作 of 五个_L2_动作) {
      expect(表[动作], 动作).toBe(90)
      expect(Number.isInteger(表[动作]), 动作).toBe(true)
    }
  })

  it('每个键都是 ACTION_AUTONOMY 里 max 为 L2 的动作；反过来，max 为 L2 的动作也都在表里', () => {
    const 表 = 取上限表()
    for (const 动作 of Object.keys(表)) {
      expect(Object.hasOwn(自主度, 动作), `${动作} 不在 ACTION_AUTONOMY 里`).toBe(true)
      expect(自主度[动作]?.max, `${动作} 的自主度上限`).toBe('L2')
    }
    const L2动作 = Object.entries(自主度)
      .filter(([, cfg]) => cfg.max === 'L2')
      .map(([k]) => k)
      .sort()
    expect(L2动作).toEqual([...五个_L2_动作].sort())
    expect(Object.keys(表).sort()).toEqual(L2动作)
  })

  it('上限不到 L2 的动作不能签常设授权：TikTok 发帖（固定 L1）、确认事实、发报价、退款、改收款账户等都不在表里', () => {
    const 表 = 取上限表()
    for (const 动作 of [
      'social.post_tiktok',
      'site.publish',
      'fact.confirm',
      'quote.send',
      'inquiry.reply',
      'refund.create',
      'psp.change_payout',
      'domain.change',
      'data.delete',
      'data.export',
    ]) {
      expect(Object.hasOwn(表, 动作), 动作).toBe(false)
    }
  })

  it('对象原型上的名字（constructor、toString、__proto__）与写错的动作名都不算有上限', () => {
    const 表 = 取上限表()
    for (const 名字 of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'social.pos', 'social.post ', '*', '']) {
      expect(Object.hasOwn(表, 名字), JSON.stringify(名字)).toBe(false)
    }
  })
})
