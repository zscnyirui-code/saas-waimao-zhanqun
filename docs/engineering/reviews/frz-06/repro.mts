// FRZ-06 交叉评审复现脚本（只读演示，不改数据）：node --experimental-strip-types docs/engineering/reviews/frz-06/repro.mts
const S = new URL('../../../../packages/adapters/src/', import.meta.url).href
const { createAdapterSuite } = await import(S+'index.ts')
const { hmacSha256Hex } = await import(S+'guards.ts')
const log=(k:string,...v:unknown[])=>console.log(k, ...v.map(x=>typeof x==='bigint'?String(x):JSON.stringify(x)))

process.env.APP_PROFILE='production'
const s0 = createAdapterSuite()
log('R1 env=production 无参 suite.profile', s0.profile)
log('R1 payment.impl', s0.payment.impl)
const otp = await s0.auth.issueEmailOtp('a@b.com')
log('R1 OTP 明文回传', !!otp.codeForLocalDevOnly)
const body = JSON.stringify({eventId:'e1',tenantId:'t1',requestId:'r1',status:'SUCCEEDED'})
await s0.payment.createHostedCheckout({tenantId:'t1',requestId:'r1',channel:'HYPERSWITCH_PAYPAL',amountMinor:10000,currency:'USD',idempotencyKey:'k1'})
const forged = hmacSha256Hex('local-dev-hmac-seed', body)
log('R1 伪造签名 webhook', (await s0.payment.handleWebhook({rawBody:body,signature:forged})).accepted)
const url = new URL('https://storage.local/read'); url.searchParams.set('tenantId','t2'); url.searchParams.set('path','a.pdf'); url.searchParams.set('exp','99999999999999')
url.searchParams.set('sig', hmacSha256Hex('local-dev-hmac-seed', 't2\na.pdf\n99999999999999'))
log('R1 伪造存储签名 URL', s0.storage.verifySignedReadUrl(url.toString()))
const st = createAdapterSuite({profile:'staging'})
log('R1b staging payment.impl', st.payment.impl)
delete process.env.APP_PROFILE

const s = createAdapterSuite({profile:'local', signingSecret: (await import('node:crypto')).randomBytes(32).toString('hex') })
await s.edgeKv.putRoute({hostname:'shop-a.com',tenantId:'A',releaseId:'ra',storagePrefix:'A/'})
await s.edgeKv.putRoute({hostname:'shop-a.com',tenantId:'B',releaseId:'rb',storagePrefix:'B/'})
log('R2 shop-a.com 解析到', await s.edgeKv.resolveHost('shop-a.com'))

const p = s.payment
await p.createHostedCheckout({tenantId:'A',requestId:'R',channel:'AIRWALLEX_DIRECT',amountMinor:10000,currency:'USD',idempotencyKey:'c1'})
const wh=async(o:object)=>{const b=JSON.stringify(o);return p.handleWebhook({rawBody:b,signature:p.signWebhookPayload(b)})}
await wh({eventId:'e1',tenantId:'A',requestId:'R',status:'SUCCEEDED'})
const r1 = await p.refundPayment({tenantId:'A',requestId:'R',amountMinor:10000,idempotencyKey:'f1'})
const r2 = await p.refundPayment({tenantId:'A',requestId:'R',amountMinor:10000,idempotencyKey:'f2'})
log('R3 两次全额退款均成功', [r1.refundId,r2.refundId])
await wh({eventId:'e0-late',tenantId:'A',requestId:'R',status:'PENDING'})
log('R3 迟到 PENDING 回调把 REFUNDED 倒退为', p.getSession('A','R')?.status)
await wh({eventId:'e2',tenantId:'A',requestId:'R',status:'SUCCEEDED'})
await p.createHostedCheckout({tenantId:'A',requestId:'R',channel:'AIRWALLEX_DIRECT',amountMinor:1,currency:'EUR',idempotencyKey:'c2'})
log('R4 覆盖后', p.getSession('A','R'))

await s.orchestrator.provisionAll('A','p1')
await s.orchestrator.suspendAll('A')
log('R5 停用后 sendMail 新发', (await s.mail.sendMail({tenantId:'A',to:'x@y.com',subject:'s',bodyText:'b',idempotencyKey:'m1'})).deduplicated===false)
log('R5 停用后 publishPost 新发', (await s.social.publishPost({tenantId:'A',platform:'x',text:'t',idempotencyKey:'s1'})).deduplicated===false)
log('R5 停用后 createSession', !!(await s.auth.createSession({tenantId:'A',userId:'u',ttlSec:60})).tokenHash)
log('R5 停用后 createHostedCheckout', (await p.createHostedCheckout({tenantId:'A',requestId:'R9',channel:'AIRWALLEX_DIRECT',amountMinor:5,currency:'USD',idempotencyKey:'c9'})).status)

const o = await s.auth.issueEmailOtp('v@w.com')
for(let i=0;i<1000;i++){ await s.auth.verifyEmailOtp(o.challengeId,String(100000+i)) }
log('R6 1000 次错码后正确码仍有效', (await s.auth.verifyEmailOtp(o.challengeId, o.codeForLocalDevOnly!)).verified)

const sess = await s.auth.createSession({tenantId:'B',userId:'u',ttlSec:60})
log('R7 用返回的 tokenHash 直接验证', await s.auth.verifySession(sess.tokenHash))

await s.storage.putObject({tenantId:' C ',path:'x.txt',body:'hi',contentType:'text/plain'})
log('R8 purge(" C ") deleted', (await s.storage.purgeTenantData(' C ')).deletedCount, 'hasData(C)', await s.storage.hasAnyTenantData('C'))
