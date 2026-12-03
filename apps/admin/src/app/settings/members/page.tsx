// /settings/members 成员与权限（D18 10:1580）：成员表、邀请、待接受邀请、单独授权、所有权转让、支持人员代入、角色权限一览。
// 权限在仓库里强制（server/settings.ts），这里只按能力显隐。
import { grantablePermissions, ROLES, type Role } from '@platform/core'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge, type Tone } from '@/components/ui/badge'
import { Card, Input, Select } from '@/components/ui/field'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { getOwnershipTransfer, INVITABLE_ROLES, listInvites, listMembers, listSupportAccess, permissionMatrix, settingsCapabilities } from '@/server/settings'
import { changeRoleAction, grantAction, memberStatusAction, removeMemberAction, revokeInviteAction, supportAction, transferAction } from '../actions'
import { ActForm, ConfirmForm, InviteForm } from '../forms'
import { PageError, SettingsLayout, SettingsNav } from '../shared'

export const dynamic = 'force-dynamic'

const ROLE_TONE: Record<string, Tone> = { OWNER: 'brand', ADMIN: 'info', EDITOR: 'neutral', SALES: 'neutral', FINANCE: 'neutral', VIEWER: 'neutral' }
const SUPPORT_TONE: Record<string, Tone> = { REQUESTED: 'warn', APPROVED: 'ok', DENIED: 'neutral', REVOKED: 'neutral', EXPIRED: 'neutral' }

export default async function MembersPage() {
  const session = await requireSession()
  const t = await getTranslations('settings')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const caps = await settingsCapabilities(db, session)
    const transfer = await getOwnershipTransfer(db, session)
    if (!caps.canManageMembers) return { caps, transfer, members: null, invites: [], support: [] }
    const [members, invites, support] = await Promise.all([listMembers(db, session), listInvites(db, session), listSupportAccess(db, session)])
    return { caps, transfer, members, invites, support }
  })
  const title = t('members.title')
  if (!res.ok)
    return (
      <AppShell current="/settings" title={title}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { caps, transfer, members, invites, support } = res.data
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const fmtTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const roleLabel = (r: string) => t(`role.${r}`)
  const permLabel = (p: string) => t(`perm.${p.replace('.', '_')}`)
  const assignable = (INVITABLE_ROLES as readonly string[]).filter((r) => caps.isOwner || r !== 'ADMIN')
  const roleLabels = Object.fromEntries(ROLES.map((r) => [r, roleLabel(r)]))
  const matrix = permissionMatrix()
  const markText: Record<string, string> = { W: '✓', R: '○', G: t('matrix.grantable'), '-': '' }

  const transferCard = transfer ? (
    <Card className="grid gap-3 p-5">
      <h2 className="text-base font-semibold">{t('transfer.title')}</h2>
      <p className="text-sm">
        {t(transfer.status === 'PENDING' ? 'transfer.pending' : 'transfer.cooling', {
          from: transfer.from.name,
          to: transfer.to.name,
          until: transfer.coolingOffUntil ? fmtTime.format(transfer.coolingOffUntil) : '',
        })}
      </p>
      <div className="flex flex-wrap gap-2">
        {transfer.canAccept ? (
          <ConfirmForm
            action={transferAction}
            hidden={{ op: 'accept', id: transfer.id }}
            trigger={t('transfer.accept')}
            triggerVariant="default"
            title={t('transfer.acceptTitle')}
            description={t('transfer.acceptDesc')}
            submitLabel={t('transfer.accept')}
          />
        ) : null}
        {transfer.canComplete ? (
          <ActForm action={transferAction} hidden={{ op: 'complete', id: transfer.id }} label={t('transfer.complete')} variant="default" okText={t('saved')} />
        ) : null}
        {transfer.canCancel ? (
          <ConfirmForm
            action={transferAction}
            hidden={{ op: 'cancel', id: transfer.id }}
            trigger={t('transfer.cancel')}
            title={t('transfer.cancelTitle')}
            description={t('transfer.cancelDesc')}
            submitLabel={t('transfer.cancel')}
          />
        ) : null}
      </div>
    </Card>
  ) : null

  return (
    <AppShell current="/settings" title={title}>
      <h1 className="mb-4 text-2xl font-semibold">{t('title')}</h1>
      <SettingsLayout nav={<SettingsNav current="members" />}>
        {transferCard}
        {!members ? (
          <Card className="p-5 text-sm text-ink-muted">{t('needManager')}</Card>
        ) : (
          <>
            <Card className="grid min-w-0 gap-4 p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold">{t('members.heading', { used: members.used, limit: members.limit })}</h2>
                <span className="text-xs text-ink-muted">{t('members.limitNote')}</span>
              </div>
              <ul className="grid gap-2">
                {members.items.map((m) => {
                  const locked = m.isSelf || m.role === 'OWNER' || (!caps.isOwner && m.role === 'ADMIN')
                  const grantable = grantablePermissions(m.role as Role)
                  return (
                    <li
                      key={m.membershipId}
                      className="grid gap-3 rounded-[var(--radius-control)] border border-line p-3 text-sm md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_auto] md:items-center"
                    >
                      <div className="grid min-w-0 gap-0.5">
                        <span className="flex flex-wrap items-center gap-1.5 font-medium">
                          {m.name}
                          {m.isSelf ? <span className="text-xs text-ink-subtle">{t('members.you')}</span> : null}
                        </span>
                        <span className="truncate text-xs text-ink-muted">{m.email}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={ROLE_TONE[m.role] ?? 'neutral'}>{roleLabel(m.role)}</Badge>
                        <Badge tone={m.status === 'ACTIVE' ? 'ok' : 'warn'}>{t(`status.${m.status}`)}</Badge>
                        <span className="text-xs text-ink-subtle">{t('members.joined', { date: fmt.format(m.joinedAt) })}</span>
                        {m.grants.map((g) => (
                          <Badge key={g} tone="info" dot={false}>
                            {permLabel(g)}
                          </Badge>
                        ))}
                      </div>
                      {locked ? (
                        <span className="text-xs text-ink-subtle md:text-right">
                          {m.role === 'OWNER' ? t('members.ownerLocked') : m.isSelf ? '' : t('members.adminLocked')}
                        </span>
                      ) : (
                        <div className="flex flex-wrap items-start gap-2 md:justify-end">
                          <ActForm
                            action={changeRoleAction}
                            hidden={{ membershipId: m.membershipId }}
                            label={t('members.changeRole')}
                            okText={t('saved')}
                            className="flex items-start gap-1.5"
                          >
                            <Select name="role" defaultValue={m.role} aria-label={t('members.roleFor', { name: m.name })} className="h-8 w-28 py-0 text-xs">
                              {assignable.map((r) => (
                                <option key={r} value={r}>
                                  {roleLabel(r)}
                                </option>
                              ))}
                            </Select>
                          </ActForm>
                          <ConfirmForm
                            action={memberStatusAction}
                            hidden={{ membershipId: m.membershipId, status: m.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' }}
                            trigger={m.status === 'ACTIVE' ? t('members.suspend') : t('members.reactivate')}
                            title={t(m.status === 'ACTIVE' ? 'members.suspendTitle' : 'members.reactivateTitle', { name: m.name })}
                            description={t(m.status === 'ACTIVE' ? 'members.suspendDesc' : 'members.reactivateDesc')}
                            submitLabel={m.status === 'ACTIVE' ? t('members.suspend') : t('members.reactivate')}
                          />
                          <ConfirmForm
                            action={removeMemberAction}
                            hidden={{ membershipId: m.membershipId }}
                            trigger={t('members.remove')}
                            triggerVariant="danger"
                            title={t('members.removeTitle', { name: m.name })}
                            description={t('members.removeDesc')}
                            submitLabel={t('members.remove')}
                            okText={t('members.removed', { n: '{n}' })}
                          />
                          {grantable.length > 0 && m.status === 'ACTIVE'
                            ? grantable.map((p) => {
                                const has = m.grants.includes(p)
                                return (
                                  <ActForm
                                    key={p}
                                    action={grantAction}
                                    hidden={{ membershipId: m.membershipId, permission: p, op: has ? 'revoke' : 'grant' }}
                                    label={has ? t('members.revokeGrant', { perm: permLabel(p) }) : t('members.grant', { perm: permLabel(p) })}
                                    variant={has ? 'ghost' : 'outline'}
                                    okText={t('saved')}
                                  />
                                )
                              })
                            : null}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </Card>

            <Card className="grid gap-3 p-5">
              <h2 className="text-base font-semibold">{t('members.invite')}</h2>
              <p className="text-xs text-ink-subtle">{t('members.inviteNote')}</p>
              <InviteForm roles={assignable} roleLabels={roleLabels} />
              {invites.length > 0 ? (
                <ul className="grid gap-2 border-t border-line pt-3">
                  {invites.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="grid min-w-0 gap-0.5">
                        <span className="truncate">{i.email}</span>
                        <span className="text-xs text-ink-muted">
                          {roleLabel(i.role)} · {i.expired ? t('members.inviteExpired') : t('members.inviteExpires', { date: fmtTime.format(i.expiresAt) })}
                          {i.invitedBy ? ` · ${t('members.invitedBy', { name: i.invitedBy.name })}` : ''}
                        </span>
                      </span>
                      <ActForm action={revokeInviteAction} hidden={{ id: i.id }} label={t('members.revokeInvite')} okText={t('saved')} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>

            {caps.isOwner && !transfer ? (
              <Card className="grid gap-3 p-5">
                <h2 className="text-base font-semibold">{t('transfer.title')}</h2>
                <p className="text-xs text-ink-subtle">{t('transfer.rule')}</p>
                {members.items.some((m) => !m.isSelf && m.status === 'ACTIVE') ? (
                  <div className="flex">
                    <ConfirmForm
                      action={transferAction}
                      hidden={{ op: 'start' }}
                      trigger={t('transfer.start')}
                      triggerVariant="danger"
                      title={t('transfer.startTitle')}
                      description={t('transfer.rule')}
                      submitLabel={t('transfer.start')}
                    >
                      <Select name="membershipId" aria-label={t('transfer.to')} required defaultValue="">
                        <option value="" disabled>
                          {t('transfer.to')}
                        </option>
                        {members.items
                          .filter((m) => !m.isSelf && m.status === 'ACTIVE')
                          .map((m) => (
                            <option key={m.membershipId} value={m.membershipId}>
                              {m.name} · {roleLabel(m.role)}
                            </option>
                          ))}
                      </Select>
                    </ConfirmForm>
                  </div>
                ) : (
                  <p className="text-sm text-ink-muted">{t('transfer.noCandidate')}</p>
                )}
              </Card>
            ) : null}

            <Card className="grid gap-3 p-5">
              <h2 className="text-base font-semibold">{t('support.title')}</h2>
              <p className="text-xs text-ink-subtle">{t('support.rule')}</p>
              {support.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('support.none')}</p>
              ) : (
                <ul className="grid gap-2">
                  {support.map((g) => (
                    <li
                      key={g.id}
                      className="grid gap-2 rounded-[var(--radius-control)] border border-line p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                    >
                      <span className="grid min-w-0 gap-0.5">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{g.staffName}</span>
                          <Badge tone={g.active ? 'ok' : (SUPPORT_TONE[g.status] ?? 'neutral')}>
                            {g.active ? t('support.active') : t(`support.status.${g.status}`)}
                          </Badge>
                          <span className="text-xs text-ink-muted">{t(`support.mode.${g.accessMode}`)}</span>
                        </span>
                        <span className="text-xs text-ink-muted">{g.reason}</span>
                        <span className="text-xs text-ink-subtle">
                          {fmtTime.format(g.requestedAt)}
                          {g.expiresAt ? ` · ${t('support.until', { time: fmtTime.format(g.expiresAt) })}` : ''}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-start gap-2">
                        {g.status === 'REQUESTED' ? (
                          <>
                            <ConfirmForm
                              action={supportAction}
                              hidden={{ op: 'approve', id: g.id }}
                              trigger={t('support.approve')}
                              triggerVariant="default"
                              title={t('support.approveTitle', { name: g.staffName })}
                              description={t('support.approveDesc')}
                              submitLabel={t('support.approve')}
                            >
                              <label className="grid gap-1 text-sm" htmlFor={`min-${g.id}`}>
                                {t('support.minutes')}
                                <Input id={`min-${g.id}`} name="minutes" type="number" min={1} max={120} defaultValue={120} className="w-28" />
                              </label>
                            </ConfirmForm>
                            <ActForm action={supportAction} hidden={{ op: 'deny', id: g.id }} label={t('support.deny')} okText={t('saved')} />
                          </>
                        ) : null}
                        {g.status === 'REQUESTED' || g.active ? (
                          <ActForm action={supportAction} hidden={{ op: 'revoke', id: g.id }} label={t('support.revoke')} variant="ghost" okText={t('saved')} />
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="grid min-w-0 gap-3 p-5">
              <h2 className="text-base font-semibold">{t('matrix.title')}</h2>
              <div className="relative min-w-0 overflow-x-auto">
                <table className="w-full min-w-[38rem] text-sm">
                  <caption className="sr-only">{t('matrix.title')}</caption>
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {t('matrix.resource')}
                      </th>
                      {ROLES.map((r) => (
                        <th key={r} scope="col" className="px-2 py-2 text-center font-medium">
                          {roleLabel(r)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.map((row) => (
                      <tr key={row.permission} className="border-t border-line">
                        <th scope="row" className="px-3 py-2 text-left font-normal">
                          {permLabel(row.permission)}
                        </th>
                        {ROLES.map((r) => (
                          <td key={r} className="px-2 py-2 text-center text-ink-muted">
                            <span aria-hidden="true">{markText[row.marks[r]]}</span>
                            <span className="sr-only">{t(`matrix.mark.${row.marks[r] === '-' ? 'none' : row.marks[r]}`)}</span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-ink-subtle">{t('matrix.legend')}</p>
            </Card>
          </>
        )}
      </SettingsLayout>
    </AppShell>
  )
}
