/** Scope labels say what the membership really allows (packages/core PERMISSION_MATRIX, role EDITOR) */
export const scopeLabel = (scope: string, isEn: boolean): string =>
  scope === 'CONTENT_ONLY'
    ? isEn
      ? 'Editor: company facts, products, pages and content plan (cannot publish)'
      : '编辑：公司资料、产品、页面与内容计划（不能发布）'
    : isEn
      ? 'Editor + publish website (no inquiries, wallet, payouts, members or ownership)'
      : '编辑 + 发布网站（不含询盘、钱包、收款账户、成员与所有权）'

export const errorText = (code: string, isEn: boolean): string => {
  const texts: Record<string, [string, string]> = {
    already_member: ['That person is already a member of this workspace; their role was not changed.', '对方已经是该工作区成员，原有角色未改动。'],
    not_found: ['This request is no longer open.', '这条请求已经失效。'],
    no_access: ['You no longer have access to that workspace.', '你已无权访问该工作区。'],
    invalid_clients: ['Enter 1 to 20 lines, each as: company name, owner email.', '请填 1 到 20 行，每行：公司名称, 所有者邮箱。'],
    invalid_agency_name: ['Enter your agency name (2 to 160 characters).', '请填代理机构名称（2 到 160 字）。'],
    invalid_scope: ['Choose an access scope.', '请选择授权范围。'],
    forbidden: ['Only the owner or an admin can change agency access.', '只有所有者或管理员可以更改代理商授权。'],
    partner_link_exists: [
      'This email already has an open or active grant. Revoke it before granting again.',
      '这个邮箱已有待接受或生效中的授权。要重新授权请先撤销。',
    ],
    invalid_agency_email: ['Enter a valid agency email address.', '请填有效的代理机构邮箱。'],
    invalid_revenue_share_bps: ['Revenue share must be between 0 and 50%.', '分润比例须在 0 到 50% 之间。'],
    partner_link_not_found: ['This grant no longer exists.', '这条授权已经不存在。'],
    invalid_partner_link_id: ['Invalid agency grant identifier.', '代理商授权标识无效。'],
    invalid_white_label_domain: [
      'Enter a valid public hostname (for example portal.agency.example, without http:// or localhost), or leave it blank.',
      '请输入有效的公网域名（例如 portal.agency.example，不要带 http:// 或 localhost），或留空清除。',
    ],
    invalid_share: ['Revenue share must be between 0 and 50%.', '分润比例须在 0 到 50% 之间。'],
    mail_failed: [
      'Some invitation emails were not accepted by the mail service (see the list). Try them again.',
      '部分邀请邮件未被邮件服务接收（见列表），请重发。',
    ],
    mail_not_set_up: [
      'Email is not set up on this platform, so no invitation was emailed. The invitations are saved, but clients cannot sign up until email is set up.',
      '本平台尚未设置邮件发送，邀请邮件没有发出。邀请已保存，但在平台设置好邮件之前，客户无法注册。',
    ],
    admin_address_missing: [
      'No invitation was emailed because no admin address is configured on this platform. The invitations are saved: pass these on to each client.',
      '本平台尚未配置后台地址，邀请邮件没有发出。邀请已保存，请把下面的地址转给客户。',
    ],
  }
  const t = texts[code]
  return t ? t[isEn ? 0 : 1] : isEn ? 'The action failed.' : '操作失败。'
}

export const field = 'block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink'
export const primaryButton =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong'
export const secondaryButton =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover'
export const card = 'min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
