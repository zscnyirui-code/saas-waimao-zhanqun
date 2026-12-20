// @vitest-environment happy-dom
// ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY 独立事前验收锁测（J2-03）：
// 1. 常规页面缺少服务端成员进度时显示未接通/暂无可核验记录（0 / 0, 0%），绝不将样例成员或样例进度显示为真实；
// 2. 仅按服务端快照中同一成员、当前版本（v1.3）与有效 ISO 确认时间的记录显示已确认并计入进度（同成员重复记录去重，缺时间/非法时间/旧版本不计入）；
// 3. 所有者签署回执（applyAuthoritativeSignedConsent / POST 签署流）不得代替成员确认、不得向成员写入签署时间或增加已确认人数；
// 4. 本地点击成员确认按钮不发送新请求、不改写确认状态或时间、不增加已确认人数、不提示成功，仅无障碍说明暂不可确认（zh-CN / en 双语验收）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/ui/toast-viewport'
import {
  type AiConsentMemberEntry,
  applyAuthoritativeSignedConsent,
  buildDefaultAiConsentSnapshot,
  confirmMemberVersionSnapshot,
  normalizeRemoteAiConsentSnapshot,
  summarizeMemberConfirmations,
} from '../src/app/settings/ai/consent/ai-consent-model'
import { AiConsentWorkbench } from '../src/app/settings/ai/consent/ai-consent-workbench'

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_FILE = resolve(HERE, '../src/app/settings/ai/consent/page.tsx')

type Locale = 'zh-CN' | 'en'

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function scrollReaderToBottom(viewport: HTMLElement): void {
  Object.defineProperty(viewport, 'scrollTop', { value: 660, configurable: true })
  Object.defineProperty(viewport, 'clientHeight', { value: 260, configurable: true })
  Object.defineProperty(viewport, 'scrollHeight', { value: 900, configurable: true })
  viewport.dispatchEvent(new Event('scroll', { bubbles: true }))
}

describe('ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY · 成员确认进度仅采信服务端权威记录', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
  })

  afterEach(async () => {
    if (root) {
      const active = root
      root = null
      await act(async () => active.unmount())
    }
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(locale: Locale, node: ReactNode) {
    if (root) {
      const prev = root
      root = null
      await act(async () => prev.unmount())
    }
    host.innerHTML = ''
    root = createRoot(host)
    const active = root
    await act(async () =>
      active.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Asia/Shanghai' }, h(ToastProvider, { locale }, node))),
    )
  }

  it('1. 常规页面无服务端成员进度时显示未接通/暂无可核验记录，不展示样例成员或样例进度（双语）', async () => {
    const pageSource = readFileSync(PAGE_FILE, 'utf8')
    expect(pageSource).toContain('members: []')
    expect(pageSource).toContain('memberProgressConnected: false')

    for (const locale of ['zh-CN', 'en'] as const) {
      const regularPageSnapshot = buildDefaultAiConsentSnapshot({
        rawTenantId: '11111111-2222-4333-8444-555555555555',
        rawUserId: '22222222-3333-4444-8555-666666666666',
        legalTemplateFinalized: false,
        members: [],
        memberProgressConnected: false,
      })

      await mountWorkbench(locale, h(AiConsentWorkbench, { locale, initialSnapshot: regularPageSnapshot, autoFetch: false }))

      const memberSection = host.querySelector<HTMLElement>('[data-section="member-progress"]')
      expect(memberSection).not.toBeNull()
      expect(memberSection?.querySelector('[data-slot="progress"]')).not.toBeNull()

      const unavailable = memberSection?.querySelector<HTMLElement>('[data-member-progress-state="unavailable"]')
      expect(unavailable).not.toBeNull()
      expect(unavailable?.getAttribute('role')).toBe('status')
      expect(memberSection?.querySelectorAll('li[data-member-code]').length).toBe(0)
      expect(memberSection?.textContent).not.toContain('Workspace Owner')
      expect(memberSection?.textContent).not.toContain('Export Sales Lead')
      expect(memberSection?.textContent).not.toContain('Catalog Specialist')
      expect(memberSection?.textContent).toContain('0')

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('2. 服务端快照仅将同一成员、当前版本 v1.3 与有效确认时间的记录计入已确认（同成员去重、伪造状态降级）', () => {
    const normalized = normalizeRemoteAiConsentSnapshot({
      status: 'SIGNED',
      legalTemplateFinalized: true,
      receipt: {
        receiptCode: 'RCP-AUTH-101',
        version: 'v1.3',
        signedAt: '2026-12-18T08:00:00.000Z',
      },
      members: [
        {
          code: 'MBR-A',
          displayName: 'Alice',
          role: 'ADMIN',
          confirmationState: 'CONFIRMED_V13',
          confirmedVersion: 'v1.3',
          confirmedAt: '2026-12-18T09:30:00.000Z',
        },
        // 同一成员重复记录不得重复计入人数
        {
          code: 'MBR-A',
          displayName: 'Alice Duplicate',
          role: 'ADMIN',
          confirmationState: 'CONFIRMED_V13',
          confirmedVersion: 'v1.3',
          confirmedAt: '2026-12-18T09:30:00.000Z',
        },
        // 声称 CONFIRMED_V13 但缺失确认时间：不计入已确认
        {
          code: 'MBR-B',
          displayName: 'Bob NoTime',
          role: 'MEMBER',
          confirmationState: 'CONFIRMED_V13',
          confirmedVersion: 'v1.3',
          confirmedAt: null,
        },
        // 声称 CONFIRMED_V13 但确认时间非法：不计入已确认
        {
          code: 'MBR-C',
          displayName: 'Carol BadTime',
          role: 'MEMBER',
          confirmationState: 'CONFIRMED_V13',
          confirmedVersion: 'v1.3',
          confirmedAt: '2026-02-30T99:00:00Z',
        },
        // 声称 CONFIRMED_V13 但版本为旧版 v1.2：降级为 OUTDATED_V12，不计入 v1.3 已确认
        {
          code: 'MBR-D',
          displayName: 'Dave OldVer',
          role: 'MEMBER',
          confirmationState: 'CONFIRMED_V13',
          confirmedVersion: 'v1.2',
          confirmedAt: '2026-10-12T09:15:00.000Z',
        },
      ],
    })

    expect(normalized.memberProgressConnected).toBe(true)
    expect(normalized.members).toHaveLength(4)
    const summary = summarizeMemberConfirmations(normalized.members, normalized.currentVersion)
    expect(summary).toEqual({
      confirmedCount: 1,
      totalCount: 4,
      percent: 25,
      isComplete: false,
    })

    const byCode = new Map<string, AiConsentMemberEntry>(normalized.members.map((m) => [m.code, m]))
    expect(byCode.get('MBR-A')?.confirmationState).toBe('CONFIRMED_V13')
    expect(byCode.get('MBR-B')?.confirmationState).toBe('PENDING')
    expect(byCode.get('MBR-B')?.confirmedAt).toBeNull()
    expect(byCode.get('MBR-C')?.confirmationState).toBe('PENDING')
    expect(byCode.get('MBR-D')?.confirmationState).toBe('OUTDATED_V12')
  })

  it('3. 所有者签署回执不得代替成员确认、写入成员确认时间或增加已确认人数', async () => {
    const preSign = buildDefaultAiConsentSnapshot({
      legalTemplateFinalized: true,
      status: 'UPGRADE_REQUIRED',
      isOwner: true,
      memberProgressConnected: true,
      members: [
        {
          code: 'MBR-OWNER',
          displayName: 'Owner Lin',
          role: 'OWNER',
          confirmationState: 'PENDING',
          confirmedVersion: null,
          confirmedAt: null,
        },
        {
          code: 'MBR-STAFF',
          displayName: 'Sales Chen',
          role: 'MEMBER',
          confirmationState: 'PENDING',
          confirmedVersion: null,
          confirmedAt: null,
        },
      ],
    })

    const afterModelSign = applyAuthoritativeSignedConsent(preSign, {
      locale: 'zh-CN',
      remotePayload: {
        receipt: {
          receiptCode: 'RCP-SIGN-7788',
          version: 'v1.3',
          signedAt: '2026-12-19T11:00:00.000Z',
          tenantTimeZone: 'Asia/Shanghai',
          signerDisplayName: 'Owner Lin',
        },
      },
    })

    expect(afterModelSign).not.toBeNull()
    expect(afterModelSign?.status).toBe('SIGNED')
    expect(afterModelSign?.members[0]?.confirmationState).toBe('PENDING')
    expect(afterModelSign?.members[0]?.confirmedAt).toBeNull()
    expect(summarizeMemberConfirmations(afterModelSign?.members ?? []).confirmedCount).toBe(0)

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          receipt: {
            receiptCode: 'RCP-SIGN-7788',
            version: 'v1.3',
            signedAt: '2026-12-19T11:00:00.000Z',
            tenantTimeZone: 'Asia/Shanghai',
            signerDisplayName: 'Owner Lin',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWorkbench('zh-CN', h(AiConsentWorkbench, { locale: 'zh-CN', initialSnapshot: preSign, autoFetch: false }))
    const viewport = host.querySelector<HTMLElement>('[data-consent-reader="viewport"]')
    await act(async () => {
      if (viewport) scrollReaderToBottom(viewport)
    })
    await act(async () => host.querySelector<HTMLInputElement>('input[data-field="consent-acknowledge"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-sign-stepup"]')?.click())

    const stepUpDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    const totpInput = stepUpDlg?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '123456')
      stepUpDlg?.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(host.querySelector('[data-consent-receipt="signed"]')).not.toBeNull()
    const memberSection = host.querySelector<HTMLElement>('[data-section="member-progress"]')
    expect(memberSection?.textContent).toContain('已确认 0 / 2 人（0%）')
  })

  it('4. 本地点击成员确认入口不发新请求、不改确认时间或人数、不提示成功，仅无障碍说明暂不可确认（双语）', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)

      const signedWithMembers = buildDefaultAiConsentSnapshot({
        legalTemplateFinalized: true,
        status: 'SIGNED',
        isOwner: true,
        memberProgressConnected: true,
        receipt: {
          receiptCode: 'RCP-SIGNED-2026',
          version: 'v1.3',
          signedAt: '2026-12-18T10:00:00.000Z',
          formattedSignedAt: '2026-12-18 18:00',
          tenantTimeZone: 'Asia/Shanghai',
          signerDisplayName: 'Owner Lin',
        },
        members: [
          {
            code: 'MBR-CONF',
            displayName: 'Confirmed Member',
            role: 'ADMIN',
            confirmationState: 'CONFIRMED_V13',
            confirmedVersion: 'v1.3',
            confirmedAt: '2026-12-18T10:05:00.000Z',
          },
          {
            code: 'MBR-PEND',
            displayName: 'Pending Member',
            role: 'MEMBER',
            confirmationState: 'PENDING',
            confirmedVersion: null,
            confirmedAt: null,
          },
        ],
      })

      expect(confirmMemberVersionSnapshot(signedWithMembers, 'MBR-PEND', '2026-12-19T00:00:00.000Z')).toEqual(signedWithMembers)

      await mountWorkbench(locale, h(AiConsentWorkbench, { locale, initialSnapshot: signedWithMembers, autoFetch: false }))

      const memberSection = host.querySelector<HTMLElement>('[data-section="member-progress"]')
      const confirmBtn = memberSection?.querySelector<HTMLButtonElement>('button[data-action="confirm-member-v13"]')
      expect(confirmBtn).not.toBeNull()
      expect(confirmBtn?.disabled).toBe(false)

      await act(async () => confirmBtn?.click())

      expect(fetchMock).not.toHaveBeenCalled()
      const notice = memberSection?.querySelector<HTMLElement>('[data-member-confirm-notice="unpersisted"]')
      expect(notice).not.toBeNull()
      expect(notice?.getAttribute('role')).toBe('status')

      if (locale === 'zh-CN') {
        expect(memberSection?.textContent).toContain('已确认 1 / 2 人（50%）')
        expect(host.textContent).not.toContain('已更新成员 v1.3 知悉确认进度')
      } else {
        expect(memberSection?.textContent).toContain('1 of 2 confirmed (50%)')
        expect(host.textContent).not.toContain('Updated workspace member v1.3 acknowledgment progress')
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })
})
