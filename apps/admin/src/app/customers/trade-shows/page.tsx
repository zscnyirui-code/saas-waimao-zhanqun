import { getLocale } from 'next-intl/server'
import { publishReason, TranslationMissing } from '@/app/marketing/publish-blocked'
import { AppShell } from '@/components/app-shell'
import { loadD6ShowsOperationsWorkspace } from '@/server/d6-f7-operations-pg'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

function formatSourceMethodLabel(method: string, isEn: boolean): string {
  if (method === 'CARD_OCR') return isEn ? 'Photo Card Scan' : '名片拍照识别'
  if (method === 'BOOTH_QR') return isEn ? 'Booth QR Check-In' : '展位二维码签到'
  return isEn ? 'Manual / File Intake' : '人工或文件导入'
}

function describeTradeShowNotice(
  notice: string | null,
  errorCode: string | null,
  isEn: boolean,
  reason: string,
): { readonly tone: 'info' | 'warn'; readonly text: string } | null {
  if (notice === 'publish_gate_blocked') {
    return {
      tone: 'warn',
      text: isEn
        ? `The show block and booth page drafts were saved but not published. ${reason || 'Publish your site from the editor to see why, then click Sync Show Block & Booth Page.'}`
        : `展会区块与展位签到页草稿已保存，但没有发布。${reason || '请在编辑器里发布网站查看原因，处理后点“同步并发布站点展会区块与落地页”。'}`,
    }
  }
  if (notice === 'vision_key_missing') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Business-card image recognition key not configured yet — please enter contacts manually below or upload vCard (.vcf) / CSV.'
        : '名片图像识别密钥尚未配置，请先手工录入或上传 vCard (.vcf) / CSV。',
    }
  }
  if (notice === 'vision_timeout' || notice === 'vision_failed') {
    return {
      tone: 'warn',
      text: isEn
        ? 'Business-card image recognition service timed out or returned an upstream error. No unverified records were saved; please retry or use manual / vCard / CSV intake.'
        : '名片图像识别服务超时或上游返回异常，系统未写入任何未核验记录；请稍后重试或改用手工 / vCard / CSV 录入。',
    }
  }
  if (errorCode) {
    return {
      tone: 'warn',
      text: isEn
        ? `Request could not be completed (${errorCode}). Please verify dates, email addresses, and required fields.`
        : `操作未通过校验（${errorCode}），请核对展期日期、邮箱格式及必填项。`,
    }
  }
  return null
}

/** The note is stored as the generator writes it (in English); recognised notes are worded in Chinese, anything else is shown as stored. */
function zhReminderNote(note: string): string {
  const m = /^(\[.*?\]) Follow up with (.*) \((.*?)\) — (Consented post-show|1:1 RFQ inbox reply only)[^.]*\.(?: Booth note: ([\s\S]*))?$/.exec(note)
  if (!m) return note
  const [, show, name, company, rule, boothNote] = m
  const channel = rule === 'Consented post-show' ? '已同意接收，可走展后跟进序列或一对一回复询盘' : '仅在收件箱一对一回复询盘（未同意接收营销邮件）'
  return `${show} 跟进 ${name}（${company}）：${channel}。${boothNote ? `展位备注：${boothNote}` : ''}`
}

export default async function TradeShowsPage(props?: { readonly searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession()
  const [locale, data, resolvedParams] = await Promise.all([
    getLocale(),
    loadD6ShowsOperationsWorkspace(session),
    props?.searchParams ? props.searchParams : Promise.resolve(undefined),
  ])
  const isEn = locale === 'en'
  const todayIso = new Date().toISOString().slice(0, 10)
  const batchImported = typeof resolvedParams?.batchImported === 'string' ? Number(resolvedParams.batchImported) : null
  const batchDuplicates = typeof resolvedParams?.batchDuplicates === 'string' ? Number(resolvedParams.batchDuplicates) : 0
  const batchRejected = typeof resolvedParams?.batchRejected === 'string' ? Number(resolvedParams.batchRejected) : 0
  const noticeParam = typeof resolvedParams?.notice === 'string' ? resolvedParams.notice : null
  const errorParam = typeof resolvedParams?.error === 'string' ? resolvedParams.error : null
  const banner = describeTradeShowNotice(noticeParam, errorParam, isEn, publishReason(resolvedParams))

  return (
    <AppShell current="/customers" title={isEn ? 'Trade Shows & Booth Lead Capture' : '展会线下获客与名片归因'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn
              ? 'Offline Exhibitions · Live Site Block Sync · Booth QR & Post-Show Follow-Ups'
              : '展会站点区块同步发布、展位专属二维码统计、名片批量识别与会后跟进'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Trade Shows & Booth Lead Attribution' : '展会与线下获客工作台'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEn
              ? 'Register exhibitions with exact dates & booth numbers, publish schedule blocks and dedicated booth QR landing pages to your storefront, batch-recognize business cards tagged by show, and track post-show follow-up reminders.'
              : '登记展会名称、展期与展位号并同步发布至站点展会区块与专属签到落地页（独立统计展位访问与询盘），支持按展会批量识别名片入客户库并生成会后跟进提醒清单。'}
          </p>
        </header>

        {noticeParam === 'translation_missing' ? (
          <div role="alert" className="rounded-[var(--radius-control)] border border-line bg-warn-soft px-4 py-3 text-sm text-warn">
            <TranslationMissing params={resolvedParams} isEn={isEn} />
          </div>
        ) : null}

        {banner ? (
          <div
            role={banner.tone === 'warn' ? 'alert' : 'status'}
            className={`rounded-[var(--radius-control)] border border-line px-4 py-3 text-sm ${
              banner.tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-brand-soft text-ink'
            }`}
          >
            {banner.text}
          </div>
        ) : null}

        {batchImported !== null && Number.isFinite(batchImported) ? (
          <div role="status" className="rounded-[var(--radius-control)] border border-line bg-brand-soft px-4 py-3 text-sm text-ink">
            {isEn
              ? `Batch card recognition finished: ${batchImported} card(s) imported into CRM & RFQ Inbox, ${batchDuplicates} duplicate(s) skipped, ${batchRejected} invalid/no-email item(s) rejected.`
              : `名片批量识别完成：新入库并同步客户与询盘 ${batchImported} 张，幂等跳过重复 ${batchDuplicates} 张，拒绝无邮箱/无效项 ${batchRejected} 项。`}
          </div>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Register Exhibition & Sync Site Block (D6-01 / D6-02)' : '新建参展活动并同步发布站点展会区块（D6-01 / D6-02）'}
            </h2>
            <form method="POST" action="/api/r3r4/d6-f7" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="create_show" />
              <input type="hidden" name="returnTo" value="/customers/trade-shows" />
              <label className="block space-y-1 text-xs font-medium text-ink">
                <span>{isEn ? 'Exhibition Name' : '展会名称'}</span>
                <input
                  name="showName"
                  required
                  placeholder={isEn ? 'e.g. Hannover Messe 2026' : '例如：汉诺威工业展 2026'}
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Venue City / Country' : '举办城市与国家'}</span>
                  <input
                    name="cityCountry"
                    required
                    placeholder={isEn ? 'Hannover, Germany' : 'Hannover, Germany'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Booth Number' : '展位号'}</span>
                  <input
                    name="boothNo"
                    required
                    placeholder={isEn ? 'Hall 11 · B42' : 'Hall 11 · B42'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Starts On (YYYY-MM-DD)' : '开展日期'}</span>
                  <input
                    name="startsOn"
                    type="date"
                    defaultValue={todayIso}
                    required
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-ink">
                  <span>{isEn ? 'Ends On (YYYY-MM-DD)' : '闭展日期'}</span>
                  <input
                    name="endsOn"
                    type="date"
                    defaultValue={todayIso}
                    required
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                  />
                </label>
              </div>
              <label className="block space-y-1 text-xs font-medium text-ink">
                <span>{isEn ? 'Booth Budget (USD)' : '展位预算（USD）'}</span>
                <input
                  name="costUsd"
                  type="number"
                  min="0"
                  defaultValue="0"
                  required
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                />
              </label>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Create Show, Publish Site Block & Generate Booth QR' : '创建展会、同步发布站点区块并生成专属展位二维码'}
              </button>
            </form>

            {data.shows.length > 0 ? (
              <ul className="mt-5 divide-y divide-line">
                {data.shows.map((s) => (
                  <li key={s.id} className="space-y-3 py-4 text-sm">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <p className="font-semibold text-ink">
                          {s.showName} ({s.boothNo})
                        </p>
                        <p className="text-xs text-ink-muted">
                          {s.cityCountry} · {s.startsOn} → {s.endsOn} · /checkin/{s.checkinSlug}
                        </p>
                        <p className="break-all text-xs text-ink-muted">{s.boothLandingUrl}</p>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                            {isEn ? 'Booth Visits' : '专属落地页来访'}: {s.boothVisitsCount}
                          </span>
                          <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand-strong">
                            {isEn ? 'Booth Inquiries' : '展位专属询盘'}: {s.boothInquiriesCount}
                          </span>
                          <span className="rounded-full bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                            {s.leadsCount} {isEn ? 'card leads' : '条名片'} · {s.currency} {(s.boothCostMinor / 100).toFixed(0)}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${s.syncedToSiteAt ? 'bg-ok-soft text-ok' : 'bg-canvas text-ink-muted'}`}
                          >
                            {s.syncedToSiteAt
                              ? isEn
                                ? 'Synced & Published Live'
                                : '已同步并发布上线'
                              : s.boothPageId
                                ? isEn
                                  ? 'Draft Saved · Pending Site Publish Gate'
                                  : '草稿已存 · 待通过站点发布门禁'
                                : isEn
                                  ? 'Pending Site Sync'
                                  : '待同步站点'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-2">
                        <svg
                          viewBox={`0 0 ${s.qrViewBoxSize} ${s.qrViewBoxSize}`}
                          width="96"
                          height="96"
                          shapeRendering="crispEdges"
                          role="img"
                          aria-label={`Booth QR ${s.showName}`}
                          className="rounded bg-white"
                        >
                          <rect width={s.qrViewBoxSize} height={s.qrViewBoxSize} fill="#ffffff" />
                          <path d={s.qrSvgPath} fill="#111827" />
                        </svg>
                        <a
                          href={`/api/r3r4/d6-f7?qr=${encodeURIComponent(s.id)}`}
                          download={`booth-qr-${s.checkinSlug}.svg`}
                          className="text-xs font-medium text-brand hover:underline"
                        >
                          {isEn ? 'Download QR SVG' : '下载展位二维码 SVG'}
                        </a>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <form method="POST" action="/api/r3r4/d6-f7">
                        <input type="hidden" name="action" value="sync_show_to_site" />
                        <input type="hidden" name="showId" value={s.id} />
                        <input type="hidden" name="returnTo" value="/customers/trade-shows" />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isEn ? 'Sync Show Block & Booth Page' : '同步并发布站点展会区块与落地页'}
                        </button>
                      </form>

                      <form method="POST" action="/api/r3r4/d6-f7">
                        <input type="hidden" name="action" value="generate_show_followups" />
                        <input type="hidden" name="showId" value={s.id} />
                        <input type="hidden" name="daysAfterShow" value="2" />
                        <input type="hidden" name="returnTo" value="/customers/trade-shows" />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isEn ? 'Generate Post-Show Follow-Up Checklist' : '生成本场会后跟进清单与提醒'}
                        </button>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">
                {isEn ? 'Batch Business Card Recognition (D6-03)' : '名片批量识别入库（拍照/vCard/CSV，自动标注展会，D6-03）'}
              </h2>
              {!data.visionConfigured ? (
                <p className="mt-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
                  {isEn
                    ? 'Business-card image recognition key not configured yet — vCard (.vcf), CSV, and manual entry work now; photo uploads activate once Google Vision is configured.'
                    : '名片图像识别密钥尚未配置，当前可直接上传 vCard (.vcf) / CSV 或手工录入；配置 Google Vision 密钥后即可批量拍照识别。'}
                </p>
              ) : null}
              {data.shows.length > 0 ? (
                <form method="POST" action="/api/r3r4/d6-f7" encType="multipart/form-data" className="mt-4 space-y-3">
                  <input type="hidden" name="action" value="batch_scan_cards" />
                  <input type="hidden" name="returnTo" value="/customers/trade-shows" />
                  <label className="block space-y-1 text-xs font-medium text-ink">
                    <span>{isEn ? 'Tag Source Exhibition' : '标注来自哪场展会'}</span>
                    <select
                      name="showId"
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm font-normal text-ink"
                    >
                      {data.shows.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.showName} ({s.boothNo} · {s.startsOn})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1 text-xs font-medium text-ink">
                    <span>{isEn ? 'Upload Business Card Photos / vCard (.vcf) / CSV' : '上传多张名片照片 / vCard (.vcf) / CSV 文件'}</span>
                    <input
                      type="file"
                      name="cardFiles"
                      multiple
                      accept="image/*,.vcf,.csv,.txt"
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-normal text-ink"
                    />
                  </label>
                  <label className="block space-y-1 text-xs font-medium text-ink">
                    <span>{isEn ? 'Or Paste Multi-Card Text / vCard Blocks' : '或粘贴批量名片文本 / vCard 内容（支持一次识别多张）'}</span>
                    <textarea
                      name="cardBatchText"
                      rows={3}
                      placeholder={
                        isEn
                          ? 'Klara Hoffmann | Hoffmann GmbH | klara@hoffmann.example | Country: DE | Note: IP67 valves'
                          : 'Klara Hoffmann | Hoffmann GmbH | klara@hoffmann.example | Country: DE | Note: IP67 阀门询价'
                      }
                      className="block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-2.5 text-xs font-normal text-ink"
                    />
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="countryVerified" value="true" className="h-4 w-4" />
                    <span>
                      {isEn ? 'Country codes on uploaded cards were verified from physical cards' : '名片上的国家代码已按实体名片核实（未勾选则记为“未核实”）'}
                    </span>
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="outreachConsent" value="true" className="h-4 w-4" />
                    <span>{isEn ? 'Buyers in this batch explicitly opted in to post-show email sequences' : '该批名片买家现场已明确同意接收会后跟进序列'}</span>
                  </label>
                  <button
                    type="submit"
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {isEn ? 'Recognize Batch Cards & Tag to Exhibition' : '批量识别名片并归因至所选展会'}
                  </button>
                </form>
              ) : (
                <p className="mt-3 text-sm text-ink-muted">
                  {isEn ? 'Create an exhibition first to batch-recognize business cards.' : '请先在左侧创建参展活动后再批量导入与识别名片。'}
                </p>
              )}
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Single Booth Contact Intake' : '单张展位名片手工补录'}</h2>
              {data.shows.length > 0 ? (
                <form method="POST" action="/api/r3r4/d6-f7" className="mt-4 space-y-3">
                  <input type="hidden" name="action" value="create_show_lead" />
                  <input type="hidden" name="returnTo" value="/customers/trade-shows" />
                  <select
                    name="showId"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    {data.shows.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.showName} ({s.boothNo})
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      name="buyerName"
                      required
                      autoComplete="name"
                      placeholder={isEn ? 'Buyer full name' : '买家姓名'}
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                    <input
                      name="buyerCompany"
                      required
                      autoComplete="organization"
                      placeholder={isEn ? 'Company name' : '买家公司名称'}
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </div>
                  <input
                    name="buyerEmail"
                    type="email"
                    required
                    autoComplete="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="buyer@company.example"
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      name="sourceMethod"
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="MANUAL_IMPORT">{isEn ? 'Manual Intake' : '人工补录'}</option>
                      <option value="BOOTH_QR">{isEn ? 'Booth QR Check-In' : '展位二维码买家自助签到'}</option>
                    </select>
                    <input
                      name="buyerCountry"
                      maxLength={2}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder={isEn ? 'Buyer ISO-2 (optional)' : '买家国别 ISO-2（未核实留空）'}
                      className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm uppercase text-ink"
                    />
                  </div>
                  <input
                    name="interestNote"
                    placeholder={isEn ? 'Product interest / MOQ note (optional)' : '意向品类 / 规格备注（选填）'}
                    className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                  <label className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="countryVerified" value="true" className="h-4 w-4" />
                    <span>
                      {isEn ? 'Buyer country explicitly verified from card/company record' : '已根据名片或工商信息核实买家所属国别（未勾选记为“未核实”）'}
                    </span>
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-xs text-ink">
                    <input type="checkbox" name="outreachConsent" value="true" className="h-4 w-4" />
                    <span>
                      {isEn ? 'Explicit buyer opt-in recorded for follow-up sequence' : '买家已明确同意接收展后邮件跟进（未勾选不可进入主动开发序列）'}
                    </span>
                  </label>
                  <button
                    type="submit"
                    className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                  >
                    {isEn ? 'Save Single Contact & Sync to RFQ Inbox' : '入库单张名片并同步至询盘收件箱'}
                  </button>
                </form>
              ) : null}
            </section>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Post-Exhibition Follow-Up Checklist & Reminders (D6-04)' : '会后跟进清单与到期提醒（按展会生成，D6-04）'}
            </h2>
            {data.followupTasks.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {data.followupTasks.map((t) => (
                  <li key={t.id} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-medium text-ink">
                          {t.buyerName} · {t.buyerCompany}
                        </p>
                        <p className="text-xs text-ink-muted">
                          {t.showName} ({t.boothNo}) · {isEn ? 'Due' : '截止'}: {t.dueOn} · {isEn ? t.priority : t.priority === 'HIGH' ? '高优先' : '常规'}
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          t.urgency === 'OVERDUE'
                            ? 'bg-danger-soft text-danger'
                            : t.urgency === 'DUE_SOON'
                              ? 'bg-warn-soft text-warn'
                              : t.urgency === 'COMPLETED'
                                ? 'bg-ok-soft text-ok'
                                : 'bg-canvas text-ink-muted'
                        }`}
                      >
                        {t.urgency === 'OVERDUE'
                          ? isEn
                            ? 'OVERDUE REMINDER'
                            : '已逾期提醒'
                          : t.urgency === 'DUE_SOON'
                            ? isEn
                              ? 'DUE SOON'
                              : '即将到期'
                            : t.urgency === 'COMPLETED'
                              ? isEn
                                ? 'COMPLETED'
                                : '已完成跟进'
                              : isEn
                                ? 'SCHEDULED'
                                : '待跟进'}
                      </span>
                    </div>
                    <p className="text-xs text-ink-muted">{isEn ? t.reminderNote : zhReminderNote(t.reminderNote)}</p>
                    {t.status === 'PENDING' ? (
                      <form method="POST" action="/api/r3r4/d6-f7">
                        <input type="hidden" name="action" value="complete_followup_task" />
                        <input type="hidden" name="taskId" value={t.id} />
                        <input type="hidden" name="returnTo" value="/customers/trade-shows" />
                        <button
                          type="submit"
                          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isEn ? 'Mark Follow-Up Completed' : '标记已完成会后跟进'}
                        </button>
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-ink-muted">
                {isEn
                  ? 'No post-show follow-up tasks generated yet. Click "Generate Post-Show Follow-Up Checklist" on any exhibition above.'
                  : '尚未生成会后跟进任务；点击上方任意展会的“生成本场会后跟进清单与提醒”即可按展会汇总待跟进买家与到期提醒。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Exhibition-Attributed Booth & Card Leads' : '已归因展会线索台账（标注来源展会与核实状态）'}
            </h2>
            {data.leads.length > 0 ? (
              <ul className="mt-4 divide-y divide-line text-sm">
                {data.leads.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="space-y-0.5">
                      <p className="font-medium text-ink">
                        {l.buyerName} · {l.buyerCompany}
                      </p>
                      <p className="text-xs font-medium text-brand">
                        {isEn ? 'Show' : '来源展会'}: {l.showName} ({l.boothNo}) · {formatSourceMethodLabel(l.sourceMethod, isEn)}
                      </p>
                      <p className="text-xs text-ink-muted">
                        {l.buyerEmail} · {isEn ? 'Country' : '国别'}: {!isEn && l.buyerCountry === 'Unknown' ? '未核实' : l.buyerCountry} ·{' '}
                        {l.outreachConsent ? (isEn ? 'Opt-In' : '已同意接收邮件') : isEn ? 'No Outreach Consent' : '未同意接收开发邮件'}
                        {l.interestNote ? ` · ${l.interestNote}` : ''}
                      </p>
                    </div>
                    <span className="rounded-full bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                      {l.followupSent ? (isEn ? 'Followed Up' : '已跟进') : isEn ? 'Inbox Synced · Follow-up Not Sent' : '已入收件箱 · 未自动外发'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-ink-muted">{isEn ? 'No exhibition leads recorded yet.' : '当前暂无展会名片或扫码线索记录。'}</p>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  )
}
