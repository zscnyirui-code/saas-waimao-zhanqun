import fs from 'node:fs'
import path from 'node:path'
import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type NotificationChannelKind } from '../src/index.ts'

function createHarness() {
  const deliveries: Array<{ channel: NotificationChannelKind; recipient: string }> = []
  let nowMs = Date.parse('2026-12-21T10:00:00.000Z')
  const unused = (): never => {
    throw new Error('unexpected dependency')
  }
  const deps = {
    mail: createAdapterSuite({ profile: 'local' }).mail,
    audit: { record: async () => undefined },
    walletForTenant: unused,
    factsForTenant: unused,
    now: () => new Date(nowMs),
  }
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm: createCrmInquiriesService(deps),
    channelSender: async (channel, recipient) => {
      deliveries.push({ channel, recipient })
      return { ok: true }
    },
  })
  return {
    hub,
    deliveries,
    advanceMs: (delta: number) => {
      nowMs += delta
    },
  }
}

describe('A6-13: Telegram channel binding persistence and rebind verification reset', () => {
  it('blocks delivery until initial Telegram binding is verified and delivers to bound chatId once verified', async () => {
    const { hub, deliveries } = createHarness()
    hub.setMemberNotificationPreference({
      tenantId: 'tenant-a',
      userId: 'user-1',
      locale: 'en',
      timeZone: 'UTC',
      preferredChannels: ['TELEGRAM', 'EMAIL'],
    })

    const initial = hub.bindTelegramChannel({
      tenantId: 'tenant-a',
      userId: 'user-1',
      chatId: 'tg-1',
      handle: '@shop_owner',
      verificationCode: 'code-1',
    })
    expect(initial.status).toBe('PENDING_VERIFICATION')
    expect(initial.verifiedAtIso).toBeNull()
    expect(hub.getTelegramBinding('tenant-a', 'user-1')?.chatId).toBe('tg-1')

    // 未验证前不允许投递到 Telegram，应回退到 EMAIL
    const beforeVerify = await hub.dispatchNotification({
      tenantId: 'tenant-a',
      recipientUserId: 'user-1',
      recipientEmail: 'owner@shop.test',
      eventCode: 'INQUIRY_NEW_RECEIVED',
      rawSubjectName: 'LED inquiry',
    })
    expect(beforeVerify.status).toBe('FALLBACK_DELIVERED')
    expect(beforeVerify.deliveredChannel).toBe('EMAIL')
    expect(deliveries.map((d) => d.channel)).toEqual(['EMAIL'])

    // 错误验证码拒绝通过，保持 PENDING_VERIFICATION
    expect(() =>
      hub.verifyTelegramBinding({
        tenantId: 'tenant-a',
        userId: 'user-1',
        verificationCode: 'wrong-code',
      }),
    ).toThrow(/不匹配/)
    expect(hub.getTelegramBinding('tenant-a', 'user-1')?.status).toBe('PENDING_VERIFICATION')

    // 正确验证码通过后允许投递到绑定 chatId
    const verified = hub.verifyTelegramBinding({
      tenantId: 'tenant-a',
      userId: 'user-1',
      verificationCode: 'code-1',
    })
    expect(verified.status).toBe('VERIFIED')
    expect(verified.verifiedAtIso).not.toBeNull()

    deliveries.length = 0
    const afterVerify = await hub.dispatchNotification({
      tenantId: 'tenant-a',
      recipientUserId: 'user-1',
      recipientEmail: 'owner@shop.test',
      eventCode: 'INQUIRY_NEW_RECEIVED',
      rawSubjectName: 'LED inquiry 2',
    })
    expect(afterVerify.status).toBe('DELIVERED')
    expect(afterVerify.deliveredChannel).toBe('TELEGRAM')
    expect(deliveries).toEqual([{ channel: 'TELEGRAM', recipient: 'tg-1' }])
  })

  it('resets verification status when rebinding chatId or handle so old verification cannot be reused', async () => {
    const { hub, deliveries, advanceMs } = createHarness()
    hub.setMemberNotificationPreference({
      tenantId: 'tenant-a',
      userId: 'user-1',
      locale: 'en',
      timeZone: 'UTC',
      preferredChannels: ['TELEGRAM', 'EMAIL'],
    })

    hub.bindTelegramChannel({
      tenantId: 'tenant-a',
      userId: 'user-1',
      chatId: 'tg-1',
      handle: '@old_bot',
      verificationCode: 'code-1',
    })
    const firstVerified = hub.verifyTelegramBinding({
      tenantId: 'tenant-a',
      userId: 'user-1',
      verificationCode: 'code-1',
    })
    expect(firstVerified.status).toBe('VERIFIED')

    // 同目标重复绑定保持已验证状态（幂等）
    advanceMs(1_000)
    const sameBind = hub.bindTelegramChannel({
      tenantId: 'tenant-a',
      userId: 'user-1',
      chatId: 'tg-1',
      handle: '@old_bot',
      verificationCode: 'code-x',
    })
    expect(sameBind.status).toBe('VERIFIED')
    expect(sameBind.verifiedAtIso).toBe(firstVerified.verifiedAtIso)

    // 换绑 chatId 必须重置为未验证并清空 verifiedAtIso
    advanceMs(1_000)
    const reboundChat = hub.bindTelegramChannel({
      tenantId: 'tenant-a',
      userId: 'user-1',
      chatId: 'tg-2',
      handle: '@old_bot',
      verificationCode: 'code-2',
    })
    expect(reboundChat.status).toBe('PENDING_VERIFICATION')
    expect(reboundChat.verifiedAtIso).toBeNull()
    expect(reboundChat.chatId).toBe('tg-2')

    const blocked = await hub.dispatchNotification({
      tenantId: 'tenant-a',
      recipientUserId: 'user-1',
      recipientEmail: 'owner@shop.test',
      eventCode: 'INQUIRY_NEW_RECEIVED',
    })
    expect(blocked.status).toBe('FALLBACK_DELIVERED')
    expect(blocked.deliveredChannel).toBe('EMAIL')
    expect(deliveries.some((d) => d.recipient === 'tg-2')).toBe(false)

    // 重新完成验证码核验后才恢复 Telegram 投递
    const reVerified = hub.verifyTelegramBinding({
      tenantId: 'tenant-a',
      userId: 'user-1',
      verificationCode: 'code-2',
    })
    expect(reVerified.status).toBe('VERIFIED')

    // 仅更换 handle 也必须重置验证状态
    const reboundHandle = hub.bindTelegramChannel({
      tenantId: 'tenant-a',
      userId: 'user-1',
      chatId: 'tg-2',
      handle: '@new_bot',
      verificationCode: 'code-3',
    })
    expect(reboundHandle.status).toBe('PENDING_VERIFICATION')
    expect(reboundHandle.verifiedAtIso).toBeNull()
  })

  it('isolates bindings across tenants and supports unbind', () => {
    const { hub } = createHarness()
    hub.bindTelegramChannel({
      tenantId: 'tenant-a',
      userId: 'user-1',
      chatId: 'tg-a',
      verificationCode: 'code-a',
    })

    expect(hub.getTelegramBinding('tenant-b', 'user-1')).toBeNull()
    expect(() =>
      hub.verifyTelegramBinding({
        tenantId: 'tenant-b',
        userId: 'user-1',
        verificationCode: 'code-a',
      }),
    ).toThrow(/未找到/)

    hub.unbindTelegramChannel('tenant-a', 'user-1')
    expect(hub.getTelegramBinding('tenant-a', 'user-1')).toBeNull()
  })

  it('persists TELEGRAM channel support and clears verified_at on address change in db-repositories SQL', () => {
    const repoPath = path.resolve(import.meta.dirname, '../../db-repositories/src/extended-ops-and-workflow-repo.ts')
    const typesPath = path.resolve(import.meta.dirname, '../../db-repositories/src/extended-sql-repos.ts')
    const repoSrc = fs.readFileSync(repoPath, 'utf8')
    const typesSrc = fs.readFileSync(typesPath, 'utf8')

    expect(typesSrc).toContain("'TELEGRAM'")
    expect(typesSrc).toContain('verifiedAt: string | null')
    expect(repoSrc).toContain('notification_binding.address IS DISTINCT FROM EXCLUDED.address')
    expect(repoSrc).toContain('THEN NULL')
    expect(repoSrc).toContain('RETURNING id, channel, address, verified_at')
  })
})
