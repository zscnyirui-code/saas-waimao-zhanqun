// Site editing by AI is metered (server/ai-credits.ts): the cost-cap page must not say metering is missing, and states what is enforced and what is only saved, while online card payment is not connected yet.
import { describe, expect, it } from 'vitest'
import en from '@/app/wallet/cost-cap/messages.en.json'
import zhCN from '@/app/wallet/cost-cap/messages.zh-CN.json'

describe('cost-cap notice', () => {
  it('says which part is not connected and that cost-cap policies are saved and which are enforced', () => {
    const [eTitle, eBody] = [en.notices.externalBillingTitle, en.notices.externalBillingBody]
    const [zTitle, zBody] = [zhCN.notices.externalBillingTitle, zhCN.notices.externalBillingBody]
    expect(`${eTitle} ${eBody}`).not.toMatch(/AI metering|Model Metering/)
    expect(`${zTitle}${zBody}`).not.toMatch(/(计量|计费)[^。，]*尚未(接入|接通)/)
    expect(eBody).toContain('AI site editing is metered and charged to your wallet')
    expect(zBody).toContain('AI 改站按用量计费并从钱包扣款')
    expect(eBody).toContain('saved to the server and recorded in the workspace audit log; no task runs from them')
    expect(zBody).toContain('保存至服务端并记入工作区审计日志，不会启动或停止任何任务')
    // D-48: what is really enforced, and what waits for its task to be charged
    expect(eBody).toContain('asks you to confirm before a model is called')
    expect(zBody).toContain('会在调用模型前请你确认')
    expect(eBody).toContain('apply once those tasks are charged')
    expect(zBody).toContain('待这两项任务开始计费后执行')
  })
})
