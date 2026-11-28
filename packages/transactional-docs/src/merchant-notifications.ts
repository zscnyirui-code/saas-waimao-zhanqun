// 商户侧双语（zh-CN / en，兼容 vi）安全、账务与经营周报邮件模板渲染器。

import type { AdminLocale } from '@platform/core'
import { escapeHtml, formatIntegerWithCommas, sanitizeHeaderLine } from './sanitize.ts'
import type { MerchantNotificationTemplateKind, RenderedTransactionalMail } from './types.ts'

function wrapMerchantMailHtml(lang: string, heading: string, paragraphsHtml: readonly string[]): string {
  const bodyItems = paragraphsHtml.map((p) => `    ${p}`).join('\n')
  return [
    `<div lang="${escapeHtml(lang)}" style="font-family: system-ui, -apple-system, sans-serif; color: #111827; max-width: 640px; line-height: 1.6;">`,
    `  <h2 style="margin-bottom: 12px;">${escapeHtml(heading)}</h2>`,
    bodyItems,
    '</div>',
  ].join('\n')
}

export function renderMerchantNotificationMail(
  locale: AdminLocale,
  payload: MerchantNotificationTemplateKind,
): RenderedTransactionalMail {
  const isZh = locale === 'zh-CN'

  switch (payload.kind) {
    case 'OTP_VERIFICATION': {
      const safeCodeHtml = escapeHtml(payload.code)
      const minutesStr = formatIntegerWithCommas(payload.expiresMinutes)
      if (isZh) {
        const subject = sanitizeHeaderLine(`【安全验证】您的操作验证码为 ${payload.code}`)
        const htmlBody = wrapMerchantMailHtml('zh-CN', '安全操作验证码', [
          `<p>您正在执行账户安全或敏感操作验证，本次一次性验证码为：<strong style="font-size: 1.25rem; letter-spacing: 0.1em;">${safeCodeHtml}</strong></p>`,
          `<p>该验证码将在 <strong>${escapeHtml(minutesStr)}</strong> 分钟后失效。切勿将验证码透露给任何人。</p>`,
        ])
        const textBody = [
          '【安全操作验证码】',
          `您的验证码：${payload.code}`,
          `有效期：${minutesStr} 分钟。切勿将验证码透露给任何人。`,
        ].join('\n')
        return { subject, htmlBody, textBody }
      }

      const subject = sanitizeHeaderLine(`[Security] Your verification code is ${payload.code}`)
      const htmlBody = wrapMerchantMailHtml(locale, 'Security Verification Code', [
        `<p>Your one-time verification code is: <strong style="font-size: 1.25rem; letter-spacing: 0.1em;">${safeCodeHtml}</strong></p>`,
        `<p>This code expires in <strong>${escapeHtml(minutesStr)}</strong> minutes. Never share this code with anyone.</p>`,
      ])
      const textBody = [
        '[Security Verification Code]',
        `Verification code: ${payload.code}`,
        `Expires in: ${minutesStr} minutes. Never share this code with anyone.`,
      ].join('\n')
      return { subject, htmlBody, textBody }
    }

    case 'PAYOUT_ACCOUNT_COOLDOWN_ALERT': {
      const safeAccountHtml = escapeHtml(payload.maskedAccount)
      const safeEffectiveHtml = escapeHtml(payload.effectiveAtIso)
      if (isZh) {
        const subject = sanitizeHeaderLine(`【安全告警】收款账户变更已进入 24 小时冷静期（${payload.maskedAccount}）`)
        const htmlBody = wrapMerchantMailHtml('zh-CN', '收款账户变更 24 小时安全冷静期提醒', [
          `<p>您的商户收款账户已提交变更申请，目标收款户：<strong>${safeAccountHtml}</strong>。</p>`,
          `<p>为防范外贸改户诈骗，新收款账户处于 24 小时安全冷静期，预计生效时间：<strong>${safeEffectiveHtml}</strong>。若非本人授权操作，请立即登录后台冻结并撤销变更。</p>`,
        ])
        const textBody = [
          '【收款账户变更 24 小时安全冷静期提醒】',
          `目标收款账户：${payload.maskedAccount}`,
          `预计生效时间：${payload.effectiveAtIso}`,
          '在冷静期结束前，任何正式形式发票将阻断使用未生效收款户。若非本人操作，请立即撤销。',
        ].join('\n')
        return { subject, htmlBody, textBody }
      }

      const subject = sanitizeHeaderLine(`[Security Alert] Payout account change entered 24h cooling-off period (${payload.maskedAccount})`)
      const htmlBody = wrapMerchantMailHtml(locale, 'Payout Account Change — 24h Security Cooling-Off Alert', [
        `<p>A change to your payout beneficiary account has been requested: <strong>${safeAccountHtml}</strong>.</p>`,
        `<p>To protect against wire-fraud hijacking, this payout account is locked in a 24-hour cooling-off period until <strong>${safeEffectiveHtml}</strong>. If you did not authorize this change, revoke it immediately.</p>`,
      ])
      const textBody = [
        '[Payout Account Change — 24h Security Cooling-Off Alert]',
        `Proposed beneficiary account: ${payload.maskedAccount}`,
        `Effective at: ${payload.effectiveAtIso}`,
        'Official proforma generation using this payout account remains blocked until the cooling-off period completes.',
      ].join('\n')
      return { subject, htmlBody, textBody }
    }

    case 'OWNERSHIP_TRANSFER_COOLDOWN_ALERT': {
      const safeEmailHtml = escapeHtml(payload.targetUserEmail)
      const safeEffectiveHtml = escapeHtml(payload.effectiveAtIso)
      if (isZh) {
        const subject = sanitizeHeaderLine(`【安全告警】商户所有者权限转让冷静期通知（接收人：${payload.targetUserEmail}）`)
        const htmlBody = wrapMerchantMailHtml('zh-CN', '商户所有者权限转让安全冷静期提醒', [
          `<p>系统检测到您的租户发起了所有者权限转让请求，目标接收邮箱：<strong>${safeEmailHtml}</strong>。</p>`,
          `<p>本次转让将在冷静期结束后于 <strong>${safeEffectiveHtml}</strong> 正式生效。冷静期内您随时可登录后台取消该转让。</p>`,
        ])
        const textBody = [
          '【商户所有者权限转让安全冷静期提醒】',
          `目标接收人邮箱：${payload.targetUserEmail}`,
          `冷静期结束及生效时间：${payload.effectiveAtIso}`,
          '若非您本人发起，请立即登录后台撤销转让并修改安全凭证。',
        ].join('\n')
        return { subject, htmlBody, textBody }
      }

      const subject = sanitizeHeaderLine(`[Security Alert] Workspace ownership transfer initiated to ${payload.targetUserEmail}`)
      const htmlBody = wrapMerchantMailHtml(locale, 'Ownership Transfer Cooldown Alert', [
        `<p>An ownership transfer has been initiated for your merchant workspace to <strong>${safeEmailHtml}</strong>.</p>`,
        `<p>This transfer is held in a security cooldown period and will take effect at <strong>${safeEffectiveHtml}</strong>. Cancel immediately in Admin Settings if this was unexpected.</p>`,
      ])
      const textBody = [
        '[Ownership Transfer Cooldown Alert]',
        `Target owner email: ${payload.targetUserEmail}`,
        `Effective at: ${payload.effectiveAtIso}`,
        'You may cancel this transfer anytime before the cooldown timestamp.',
      ].join('\n')
      return { subject, htmlBody, textBody }
    }

    case 'FREE_FALLBACK_INQUIRY_ALERT': {
      const safeBuyerHtml = escapeHtml(payload.buyerName)
      const safeSummaryHtml = escapeHtml(payload.inquirySummary)
      if (isZh) {
        const subject = sanitizeHeaderLine(
          payload.walletDepleted
            ? `【新买家询盘 · 免费保底投递】来自 ${payload.buyerName} 的询盘（账户余额不足提醒）`
            : `【新买家询盘】来自 ${payload.buyerName} 的询盘通知`,
        )
        const walletNoticeHtml = payload.walletDepleted
          ? '<p style="color: #991b1b;"><strong>余额提醒：</strong>您的钱包余额不足（欠费保护已暂停付费 AI 自动助手），系统已自动启用<strong>免费邮件保底通道</strong>为您实时投递本条询盘，绝不漏单。请及时充值以恢复 AI 辅助跟进。</p>'
          : '<p>本通知通过系统标准邮件通道送达，请登录商户后台查看完整询盘线索。</p>'
        const walletNoticeText = payload.walletDepleted
          ? '【余额提醒】您的钱包余额不足，系统已自动通过免费邮件保底通道投递本条买家询盘（不扣费、不漏单），请及时充值以恢复 AI 自动服务。'
          : '请登录商户后台查看完整询盘线索并及时跟进。'
        const htmlBody = wrapMerchantMailHtml('zh-CN', '收到新买家询盘', [
          `<p><strong>买家姓名：</strong>${safeBuyerHtml}</p>`,
          `<p><strong>询盘摘要：</strong>${safeSummaryHtml}</p>`,
          walletNoticeHtml,
        ])
        const textBody = [
          '【收到新买家询盘】',
          `买家姓名：${payload.buyerName}`,
          `询盘摘要：${payload.inquirySummary}`,
          walletNoticeText,
        ].join('\n')
        return { subject, htmlBody, textBody }
      }

      const subject = sanitizeHeaderLine(
        payload.walletDepleted
          ? `[New Inquiry · Free Fallback] Buyer lead from ${payload.buyerName} (Wallet balance depleted)`
          : `[New Inquiry] Buyer lead from ${payload.buyerName}`,
      )
      const walletNoticeHtml = payload.walletDepleted
        ? '<p style="color: #991b1b;"><strong>Wallet Notice:</strong> Your AI wallet balance is depleted. We delivered this lead via our <strong>free email fallback</strong> channel so you never lose a buyer inquiry. Please top up / recharge your wallet to resume AI drafting features.</p>'
        : '<p>Sign in to your merchant admin dashboard to review and respond to this inquiry.</p>'
      const walletNoticeText = payload.walletDepleted
        ? '[Wallet Notice] Your wallet balance is depleted. This inquiry was delivered via our free email fallback channel — please recharge / top up your balance to resume AI features.'
        : 'Sign in to your merchant admin dashboard to review and respond to this inquiry.'
      const htmlBody = wrapMerchantMailHtml(locale, 'New Buyer Inquiry Received', [
        `<p><strong>Buyer:</strong> ${safeBuyerHtml}</p>`,
        `<p><strong>Inquiry Summary:</strong> ${safeSummaryHtml}</p>`,
        walletNoticeHtml,
      ])
      const textBody = [
        '[New Buyer Inquiry Received]',
        `Buyer: ${payload.buyerName}`,
        `Inquiry Summary: ${payload.inquirySummary}`,
        walletNoticeText,
      ].join('\n')
      return { subject, htmlBody, textBody }
    }

    case 'WEEKLY_BUSINESS_DIGEST': {
      const safeCompanyHtml = escapeHtml(payload.companyName)
      const { digest } = payload
      const visitsStr = formatIntegerWithCommas(digest.totalVisits)
      const botsStr = formatIntegerWithCommas(digest.botFilteredCount)
      const inquiriesStr = formatIntegerWithCommas(digest.totalInquiries)
      const socialVisitsStr = formatIntegerWithCommas(digest.socialAttributedVisits)
      const socialInquiriesStr = formatIntegerWithCommas(digest.socialAttributedInquiries)
      const conversionPct = `${(digest.conversionRateBps / 100).toFixed(2)}%`

      if (isZh) {
        const subject = sanitizeHeaderLine(`【经营周报】${payload.companyName} 本周有效访问 ${visitsStr} 次 · 询盘 ${inquiriesStr} 条`)
        const htmlBody = wrapMerchantMailHtml('zh-CN', `${payload.companyName} — 外贸独立站经营周报`, [
          `<p>企业名称：<strong>${safeCompanyHtml}</strong></p>`,
          '<ul>',
          `  <li>有效访客访问量：<strong>${escapeHtml(visitsStr)}</strong>（已过滤爬虫噪音 ${escapeHtml(botsStr)} 次）</li>`,
          `  <li>买家询盘总量：<strong>${escapeHtml(inquiriesStr)}</strong>（转化率 ${escapeHtml(conversionPct)}）</li>`,
          `  <li>社媒归因访问量：<strong>${escapeHtml(socialVisitsStr)}</strong> · 社媒归因询盘：<strong>${escapeHtml(socialInquiriesStr)}</strong></li>`,
          '</ul>',
        ])
        const textBody = [
          `【经营周报】${payload.companyName}`,
          `有效访客访问量：${visitsStr}（已过滤爬虫 ${botsStr} 次）`,
          `买家询盘总量：${inquiriesStr}（转化率 ${conversionPct}）`,
          `社媒归因访问量：${socialVisitsStr} | 社媒归因询盘：${socialInquiriesStr}`,
        ].join('\n')
        return { subject, htmlBody, textBody }
      }

      const subject = sanitizeHeaderLine(`[Weekly Business Digest] ${payload.companyName}: ${visitsStr} visits & ${inquiriesStr} inquiries`)
      const htmlBody = wrapMerchantMailHtml(locale, `${payload.companyName} — Weekly Business Digest`, [
        `<p>Merchant: <strong>${safeCompanyHtml}</strong></p>`,
        '<ul>',
        `  <li>Total Human Visits: <strong>${escapeHtml(visitsStr)}</strong> (Bot traffic filtered: ${escapeHtml(botsStr)})</li>`,
        `  <li>Total Buyer Inquiries: <strong>${escapeHtml(inquiriesStr)}</strong> (Conversion rate: ${escapeHtml(conversionPct)})</li>`,
        `  <li>Social Attributed Visits: <strong>${escapeHtml(socialVisitsStr)}</strong> · Social Attributed Inquiries: <strong>${escapeHtml(socialInquiriesStr)}</strong></li>`,
        '</ul>',
      ])
      const textBody = [
        `[Weekly Business Digest] ${payload.companyName}`,
        `Total Human Visits: ${visitsStr} (Bot traffic filtered: ${botsStr})`,
        `Total Buyer Inquiries: ${inquiriesStr} (Conversion rate: ${conversionPct})`,
        `Social Attributed Visits: ${socialVisitsStr} | Social Attributed Inquiries: ${socialInquiriesStr}`,
      ].join('\n')
      return { subject, htmlBody, textBody }
    }
  }
}
