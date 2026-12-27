/** What the emergency switch changes and what it leaves blocked. */
export function emergencySwitchNotice(
  tenant: { readonly status: string; readonly siteStatus: string; readonly siteFreezeActive?: boolean },
  isEn: boolean,
): string {
  if (tenant.siteStatus !== 'OFFLINE') {
    return isEn
      ? 'Takes the public site (platform subdomain and own domains) offline within seconds: pages, the inquiry form and its other endpoints. Owners and admins are notified, and the action is written to the audit log.'
      : '公开站点（平台子域名和自有域名）在几秒内下线：页面、询盘表单及站点的其他接口。所有者和管理员会收到通知，操作写入审计日志。'
  }
  if (tenant.status === 'SUSPENDED') {
    return isEn
      ? 'This restores the site status only. The tenant stays SUSPENDED: the public site stays offline and members cannot sign in. Unfreeze the tenant to reopen it.'
      : '这里只恢复站点状态。租户仍处于暂停（SUSPENDED）状态：公开站点继续下线，成员也无法登录。要重新开放，请解冻租户。'
  }
  if (tenant.siteFreezeActive) {
    return isEn
      ? 'This lifts the emergency takedown only. A site freeze is still active: the site goes back to FROZEN and stays unavailable until the freeze is lifted.'
      : '这里只解除应急下线。站点冻结仍在生效：站点将回到已冻结（FROZEN）状态，在冻结解除前继续无法访问。'
  }
  return isEn
    ? 'Restores the site status: public pages and forms come back within seconds, without the merchant publishing again. Enforcement records and paused automation are not changed.'
    : '恢复站点状态：公开页面和表单在几秒内恢复，商户无需重新发布。处置记录和已暂停的自动化不受影响。'
}

/** Shown after a restore that did not bring the site back. */
export function restoredStillFrozenNotice(isEn: boolean): string {
  return isEn
    ? 'Takedown lifted, but a site freeze is still active: the site is FROZEN and stays unavailable until the freeze is lifted.'
    : '应急下线已解除，但站点冻结仍在生效：站点处于已冻结（FROZEN）状态，冻结解除前继续无法访问。'
}
