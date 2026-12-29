-- A7 help guides + changelog seed (content reviewed before landing).
-- Idempotent upsert keyed by UNIQUE(slug, locale); safe to re-run.
SET LOCAL ROLE app_platform;
INSERT INTO help_article (slug, locale, kind, title, body_md, context_keys, status, published_at)
VALUES
  ('run-your-day-from-home', 'en', 'GUIDE', 'Run your day from Home', '1. Open **Home** and start with **Needs your attention**. It lists unanswered inquiries, facts to confirm and failed quality checks.
2. Open **Inquiries**. Choose an inquiry, press **Claim inquiry**, then write your reply. Only the person who claimed an inquiry can reply to it.
3. Check **Analytics** for page views, inquiries and quotes over the last 7, 30 or 90 days, counted from stored records. The traffic sources list is visible to the workspace owner only.
4. To add a colleague, open **Settings**, go to team roles and invitations, enter their work email, choose a role and press **Send invitation**. The link is valid for 7 days.
5. Give each person the narrowest role that fits: Admin, Sales, Editor, Finance or Viewer. Sales can draft quotes, but needs a grant to send them. Editors can edit pages, but need a grant to publish.
6. To stop automated social replies and scheduled social posts at once, open **Automation**, press **Pause all automations** and type PAUSE. Your website and inquiries are not affected.
7. When you are ready, press **Resume automations**. Only an owner or admin can pause or resume.

**Common blocker: the reply box is closed**

The inquiry has not been claimed, or a colleague has claimed it. Press **Claim inquiry** if it is free. If a colleague has it, ask them to reply or to hand it over.', ARRAY['task:dashboard', 'task:account_support', 'task:manage_inquiries', 'task:view_analytics', 'task:connect_social']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('from-inquiry-to-bank-transfer', 'en', 'GUIDE', 'Take an inquiry to a paid bank transfer', '1. Before your first quote, the workspace owner opens **Settings**, then **Payments**, and adds the receiving bank account. This needs two-factor sign-in. The account can be turned on after a 24-hour waiting period.
2. Open the inquiry, claim it and press **Create quote**.
3. Add the products, quantities, unit prices, trade term and valid-until date, then press **Save draft**.
4. Check the total and press **Approve & create link**. The buyer link is shown once, so copy it and send it to the buyer yourself.
5. Open **Payment requests** and create a bank transfer request for that quote. The buyer pays your bank account directly. The platform never holds the money.
6. When the money reaches your bank, open the payment request, check the buyer''s slip against your bank statement and record the payment. An owner, admin or finance member can do this.

**Common blocker: the buyer cannot pay by bank transfer**

The quote has no active receiving account in its currency. Turn the account on under **Settings**, then **Payments**. If the buyer has not accepted yet, press **Revise** and send a new version. It opens under the same buyer link.', ARRAY['task:dashboard', 'task:connect_payments']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('sign-up-and-publish-your-first-site', 'en', 'GUIDE', 'Sign up and publish your first site', '1. Enter your work email, type the 6-digit code you receive and choose a workspace name and subdomain. Read and accept each agreement to create the workspace.
2. In onboarding, choose your industry, target markets and site languages.
3. Upload catalogs and spec sheets. Text can be read from PDF, Excel and CSV files. Images, scans and Word files are stored, but not read yet.
4. Open **Materials & facts**. Compare each candidate fact with its source, then confirm or reject it. Only confirmed facts reach your website.
5. Choose a site style, then open the page editor to adjust your pages. Press **Save draft** and check the preview.
6. Open the pre-publish checklist. It checks quality, agreements, domain routing and the inquiry form.
7. When all four checks are ready, press **Publish Storefront Live**. Your site opens on your platform subdomain. Building and publishing need no wallet balance.

**Common blocker: the publish button stays disabled**

One of the four checks says **Action Required**. Open the link beside it, fix the item and press **Re-verify All Four Checks**. If a fact is holding you up, remember that certificates, country of origin and other high-risk facts need a supporting file and its number before you can confirm them.', ARRAY['wizard:onboarding', 'wizard:FACTS', 'task:publish_site', 'task:edit_site', 'task:manage_products']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('connect-your-own-domain', 'en', 'GUIDE', 'Connect your own domain', '1. You can start on your platform subdomain. It works as soon as you publish, with no DNS changes.
2. To use your own domain, complete business verification first. The workspace owner does this under **Settings**. Filing needs one credited wallet top-up.
3. Open **Website**, then **Domains**. Enter a hostname such as `www.yourfactory.com` and confirm that your company owns the domain.
4. Press **Bind Domain & Generate TXT / CNAME Records**.
5. At your DNS provider, add the TXT and CNAME records exactly as shown. Leave your MX, SPF, DKIM and DMARC email records as they are.
6. Return to **Domains** and press **Verify TXT / CNAME**. DNS changes can take a while to appear.
7. Wait until the domain says **Active**, and HTTPS is shown active where certificate issuance is enabled, before you share the address. After business verification, publish your site again so that search engines may list it.

**Common blocker: the domain is not verified yet**

The page names the record that is missing or wrong, with the value it found and the value it expected. Correct that one record at your DNS provider and press **Verify TXT / CNAME** again. If your DNS panel adds your domain name by itself, enter only the part before it. If no CNAME target is shown, do not add a CNAME record yet.', ARRAY['blocker:domain', 'task:bind_domain', 'task:configure_seo']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('top-up-and-use-your-wallet', 'en', 'GUIDE', 'Top up and use your wallet', '1. Open **Wallet & usage**. Building, hosting and inquiries are free. The wallet pays for metered features when they are enabled for your workspace.
2. Choose the wallet currency. It is locked permanently at the first deposit, so choose with care.
3. Open the top-up page and choose bank transfer. The minimum is USD 10 or the equivalent in your currency.
4. Send the money to the account shown and put your remittance code in the payment memo.
5. Submit the transfer with its bank reference and the slip. The amount stays **Pending** until finance has checked it, then it joins your available balance.
6. Open the usage ledger to see each charge. You can also set a monthly budget cap.
7. On a test server, buttons marked **SANDBOX** make a test top-up or a test charge. No real money moves, and a test balance has no cash value.

**Common blocker: you sent the money, but the balance has not changed**

A bank transfer is added only after finance has checked it. Look for it under **Pending Verification**. Do not submit the same transfer twice. If it stays pending, open a support ticket with the bank reference and the receipt ID.', ARRAY['task:wallet', 'task:connect_payments']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('feat-quotes-revise-and-buyer-messages', 'en', 'CHANGELOG', '[Feature] Change a sent quote without sending a new link', '- Revise a quote you have already sent. The buyer keeps the same link and sees the new version once you send it.
- Read messages from the buyer on the quote.
- Issue a new buyer link if the old one is lost.
- Quotes can be prepared in the buyer''s language, and Chinese text in quote PDFs now shows on every computer.', ARRAY[]::text[], 'PUBLISHED', '2026-12-27T12:00:00.000Z'::timestamptz),
  ('feat-clearer-bank-transfer-payments', 'en', 'CHANGELOG', '[Feature] Clearer bank transfer payments for you and your buyers', '- Payment requests can be sent to buyers by email where mail delivery is configured.
- The quote page shows buyers what has been received, what is still due and whether a slip was rejected.
- A buyer who pays late can still see the bank details.
- Money you return no longer counts as paid, and you can ask for that payment again.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-first-site-setup', 'en', 'CHANGELOG', '[Improvement] A smoother path from sign-up to a published site', '- Setup now leads through to a published website, and each blocked step tells you what to fix.
- Publish warnings appear where you publish.
- A product that cannot go live yet says why and links to the place to fix it.
- Example text and unfinished languages stay off your public site.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-domain-setup', 'en', 'CHANGELOG', '[Improvement] Domain setup tells you which record is wrong', '- The Domains page names the DNS record that needs fixing and shows the expected value.
- Steps are included for several common DNS providers.
- Visitors to your other addresses can be sent to your preferred domain.', ARRAY[]::text[], 'PUBLISHED', '2026-12-27T12:00:00.000Z'::timestamptz),
  ('improv-facts-and-certificates', 'en', 'CHANGELOG', '[Improvement] Safer facts and certificates', '- Certificates and country-of-origin facts need a supporting file and its number before you confirm them.
- A certificate appears on your website only after a staff check.
- Expired certificates leave your live site by themselves.
- Costs, margins and supplier details stay private.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-business-verification', 'en', 'CHANGELOG', '[Improvement] Business verification keeps you informed', '- Verification now uses one form, and your draft is kept.
- You are told about every decision and what to do next.
- If a reviewer asks for one more document, you can send only that document.
- After approval, you are reminded to publish your site again.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-wallet-and-top-ups', 'en', 'CHANGELOG', '[Improvement] Clearer wallet and top-ups', '- The top-up page shows where to send the money and the minimum amount.
- Your bank slip is stored with the transfer.
- You see a notice when credits are low or used up.
- Refund requests are now reviewed and decided by the finance team.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-inquiry-inbox-and-team', 'en', 'CHANGELOG', '[Improvement] A clearer inquiry inbox for teams', '- Quarantine an inquiry from the inbox. It stays quarantined after you reload.
- Sales members who are limited to their own inquiries no longer see those of colleagues.
- You are warned when a buyer writes from a different address than the one on the inquiry.
- Buyers get a reference after sending a form, and can attach files.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('fix-drafts-stay-private-until-you-publish', 'en', 'CHANGELOG', '[Fix] Saved product edits wait until you publish', '- Publishing a campaign no longer puts unpublished product edits on your live site.
- Rolling back to an earlier release keeps your site style.
- Reaching the monthly article cap no longer affects your other drafts.', ARRAY[]::text[], 'PUBLISHED', '2026-12-27T12:00:00.000Z'::timestamptz),
  ('security-sign-in-alerts-and-photo-privacy', 'en', 'CHANGELOG', '[Security] Sign-in alerts and photo privacy', '- A sign-in alert is sent by email when your account signs in from a new device, where mail delivery is configured. This alert cannot be switched off.
- Location data is removed from uploaded photos and logos.', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz)
ON CONFLICT (slug, locale) DO UPDATE SET
  kind = EXCLUDED.kind, title = EXCLUDED.title, body_md = EXCLUDED.body_md,
  context_keys = EXCLUDED.context_keys, status = 'PUBLISHED', published_at = EXCLUDED.published_at;
-- A7 help guides + changelog seed, zh-CN rows (content reviewed before landing).
-- Idempotent upsert keyed by UNIQUE(slug, locale); safe to re-run.
INSERT INTO help_article (slug, locale, kind, title, body_md, context_keys, status, published_at)
VALUES
  ('run-your-day-from-home', 'zh-CN', 'GUIDE', '从 Home 开始安排一天的工作', '1. 打开 **Home**，先看 **Needs your attention**。这里会列出未回复的询盘、待确认的事实和未通过的质量检查。
2. 打开 **Inquiries**。选择一条询盘，点击 **Claim inquiry**，然后撰写回复。只有认领了询盘的人才能回复。
3. 在 **Analytics** 查看最近 7 天、30 天或 90 天的页面浏览量、询盘和报价。这些数字按已存储的记录统计。流量来源列表仅工作区所有者可见。
4. 如需添加同事，打开 **Settings**，进入团队角色与邀请页面，填写对方的工作邮箱，选择角色，然后点击 **Send invitation**。邀请链接的有效期为 7 天。
5. 为每个人选择够用且权限最小的角色：Admin、Sales、Editor、Finance 或 Viewer。Sales 可以起草报价，但需要授权才能发送。Editor 可以编辑页面，但需要授权才能发布。
6. 如需立即停止自动社媒回复和定时社媒帖子，打开 **Automation**，点击 **Pause all automations**，然后输入 PAUSE。你的网站和询盘不受影响。
7. 准备好后，点击 **Resume automations**。只有所有者或管理员可以暂停或恢复。

**常见阻碍：回复框无法使用**

这条询盘还没有人认领，或者已被同事认领。如果无人认领，点击 **Claim inquiry**。如果已由同事认领，请对方回复，或请对方转交给你。', ARRAY['task:dashboard', 'task:account_support', 'task:manage_inquiries', 'task:view_analytics', 'task:connect_social']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('from-inquiry-to-bank-transfer', 'zh-CN', 'GUIDE', '从询盘到收到银行转账', '1. 在发出第一份报价之前，由工作区所有者打开 **Settings**，再进入 **Payments**，添加收款银行账户。此操作需要双重验证登录。账户在 24 小时等待期结束后才能启用。
2. 打开询盘，认领后点击 **Create quote**。
3. 添加产品、数量、单价、贸易术语和有效期截止日，然后点击 **Save draft**。
4. 核对总额，点击 **Approve & create link**。买家链接只显示一次，请复制后自行发送给买家。
5. 打开 **Payment requests**，为这份报价创建银行转账收款请求。买家直接付款到你的银行账户，平台不会经手或保管这笔钱。
6. 款项到达你的银行后，打开收款请求，对照银行流水核对买家的转账凭证，然后登记收款。所有者、管理员或财务成员可以执行此操作。

**常见阻碍：买家无法通过银行转账付款**

这份报价没有对应币种的已启用收款账户。请在 **Settings** 的 **Payments** 中启用该账户。如果买家尚未接受报价，点击 **Revise** 并发送新版本。新版本仍通过原来的买家链接打开。', ARRAY['task:dashboard', 'task:connect_payments']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('sign-up-and-publish-your-first-site', 'zh-CN', 'GUIDE', '注册并发布你的第一个网站', '1. 填写工作邮箱，输入收到的 6 位验证码，然后设置工作区名称和子域名。阅读并接受每一份协议，即可创建工作区。
2. 在开通向导中选择行业、目标市场和网站语言。
3. 上传产品目录和规格书。系统可以读取 PDF、Excel 和 CSV 文件中的文字。图片、扫描件和 Word 文件会保存，但目前还不能读取。
4. 打开 **Materials & facts**。将每条候选事实与来源对照，然后确认或拒绝。只有已确认的事实才会出现在你的网站上。
5. 选择网站风格，然后打开页面编辑器调整页面。点击 **Save draft**，并查看预览。
6. 打开发布前检查清单。清单会检查质量、协议、域名路由和询盘表单。
7. 四项检查全部就绪后，点击 **Publish Storefront Live**。你的网站会在平台子域名上打开。建站和发布不需要钱包余额。

**常见阻碍：发布按钮一直无法点击**

四项检查中有一项显示 **Action Required**。打开旁边的链接，处理该问题，然后点击 **Re-verify All Four Checks**。如果卡在某条事实上，请注意：证书、原产地和其他高风险事实需要先提供证明文件及其编号，才能确认。', ARRAY['wizard:onboarding', 'wizard:FACTS', 'task:publish_site', 'task:edit_site', 'task:manage_products']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('connect-your-own-domain', 'zh-CN', 'GUIDE', '绑定自己的域名', '1. 你可以先使用平台子域名。发布后即可访问，无需修改 DNS。
2. 如需使用自己的域名，请先完成企业验证。由工作区所有者在 **Settings** 中办理。提交验证前，需要有一笔已入账的钱包充值。
3. 打开 **Website**，再进入 **Domains**。输入主机名，例如 `www.yourfactory.com`，并确认该域名归你的公司所有。
4. 点击 **Bind Domain & Generate TXT / CNAME Records**。
5. 在你的 DNS 服务商处，严格按照页面显示的内容添加 TXT 和 CNAME 记录。现有的 MX、SPF、DKIM 和 DMARC 邮件记录请保持不变。
6. 返回 **Domains**，点击 **Verify TXT / CNAME**。DNS 更改可能需要一段时间才会生效。
7. 请等到域名显示 **Active**，并且在已启用证书签发的环境中 HTTPS 也显示为已启用后，再对外分享网址。企业验证通过后，请重新发布网站，这样搜索引擎才可能收录。

**常见阻碍：域名尚未通过验证**

页面会指出缺失或有误的记录，并显示查到的值和应有的值。请在 DNS 服务商处更正这条记录，然后再次点击 **Verify TXT / CNAME**。如果你的 DNS 面板会自动补上域名，只需填写域名前面的部分。如果页面没有显示 CNAME 目标，请先不要添加 CNAME 记录。', ARRAY['blocker:domain', 'task:bind_domain', 'task:configure_seo']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('top-up-and-use-your-wallet', 'zh-CN', 'GUIDE', '为钱包充值并使用钱包', '1. 打开 **Wallet & usage**。建站、托管和询盘均免费。钱包用于支付按量计费的功能，前提是这些功能已在你的工作区启用。
2. 选择钱包币种。首次充值时币种会永久锁定，请谨慎选择。
3. 打开充值页面，选择银行转账。最低金额为 USD 10 或等值的钱包币种金额。
4. 将款项汇至页面显示的账户，并在付款附言中填写你的汇款识别码。
5. 提交转账信息，并附上银行参考号和转账凭证。在财务核对之前，该金额会一直显示为 **Pending**，核对后才计入可用余额。
6. 打开用量明细账，查看每一笔扣费。你也可以设置每月预算上限。
7. 在测试服务器上，标有 **SANDBOX** 的按钮用于测试充值或测试扣费。不会产生真实资金往来，测试余额也没有现金价值。

**常见阻碍：已经汇款，但余额没有变化**

银行转账只有在财务核对后才会入账。请在 **Pending Verification** 中查找这笔转账。不要重复提交同一笔转账。如果一直处于待处理状态，请提交支持工单，并附上银行参考号和回执编号。', ARRAY['task:wallet', 'task:connect_payments']::text[], 'PUBLISHED', '2026-12-29T05:00:00.000Z'::timestamptz),
  ('feat-quotes-revise-and-buyer-messages', 'zh-CN', 'CHANGELOG', '[Feature] 修改已发送的报价，无需发送新链接', '- 可以修订已经发送的报价。买家继续使用同一链接，在你发送新版本后即可看到新版本。
- 可以在报价中查看买家的留言。
- 如果原来的买家链接丢失，可以重新生成一个。
- 可以用买家的语言准备报价；报价 PDF 中的中文现在在每台电脑上都能显示。', ARRAY[]::text[], 'PUBLISHED', '2026-12-27T12:00:00.000Z'::timestamptz),
  ('feat-clearer-bank-transfer-payments', 'zh-CN', 'CHANGELOG', '[Feature] 银行转账收付款，双方都更清楚', '- 在已配置邮件发送的环境中，可以通过邮件向买家发送收款请求。
- 买家可以在报价页面看到已收金额、待付金额，以及转账凭证是否被退回。
- 逾期付款的买家仍然可以看到银行账户信息。
- 你退回的款项不再计为已付款，并且可以再次请求该笔付款。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-first-site-setup', 'zh-CN', 'CHANGELOG', '[Improvement] 从注册到网站发布，流程更顺畅', '- 现在，设置流程会一直引导到网站发布；如果某一步受阻，会告诉你需要处理什么。
- 发布提醒会显示在你执行发布的位置。
- 产品暂时无法上线时，会说明原因，并提供前往处理位置的链接。
- 示例文字和未完成的语言版本不会出现在你的公开网站上。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-domain-setup', 'zh-CN', 'CHANGELOG', '[Improvement] 域名设置会指出哪条记录有误', '- Domains 页面会指出需要更正的 DNS 记录，并显示应有的值。
- 页面提供了几家常见 DNS 服务商的操作步骤。
- 访问你其他网址的访客可以被转到你的首选域名。', ARRAY[]::text[], 'PUBLISHED', '2026-12-27T12:00:00.000Z'::timestamptz),
  ('improv-facts-and-certificates', 'zh-CN', 'CHANGELOG', '[Improvement] 事实与证书管理更稳妥', '- 证书和原产地事实需要先提供证明文件及其编号，才能确认。
- 证书只有在平台工作人员核查后，才会显示在你的网站上。
- 过期证书会自动从已上线的网站上撤下。
- 成本、利润率和供应商信息不会公开。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-business-verification', 'zh-CN', 'CHANGELOG', '[Improvement] 企业验证进展及时告知', '- 企业验证现在只需填写一份表单，草稿会保留。
- 每次审核决定都会通知你，并说明下一步怎么做。
- 如果审核人员要求再补一份文件，你可以只提交该文件。
- 验证通过后，系统会提醒你重新发布网站。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-wallet-and-top-ups', 'zh-CN', 'CHANGELOG', '[Improvement] 钱包与充值信息更清楚', '- 充值页面会显示汇款账户和最低金额。
- 你的银行转账凭证会与该笔转账一起保存。
- 余额偏低或用完时，你会看到提示。
- 退款申请现在由财务团队审核并作出决定。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('improv-inquiry-inbox-and-team', 'zh-CN', 'CHANGELOG', '[Improvement] 团队询盘收件箱更清晰', '- 可以在收件箱中隔离询盘。重新加载页面后，该询盘仍保持隔离状态。
- 仅限查看自己询盘的销售成员，不再看到同事的询盘。
- 如果买家来信的邮箱地址与询盘中的不同，系统会提醒你。
- 买家提交表单后会收到一个参考编号，并且可以添加附件。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz),
  ('fix-drafts-stay-private-until-you-publish', 'zh-CN', 'CHANGELOG', '[Fix] 已保存的产品修改会等到你发布后才上线', '- 发布营销活动时，不会再把尚未发布的产品修改带到已上线的网站。
- 回退到较早的发布版本时，会保留你的网站风格。
- 达到每月文章上限后，不再影响你的其他草稿。', ARRAY[]::text[], 'PUBLISHED', '2026-12-27T12:00:00.000Z'::timestamptz),
  ('security-sign-in-alerts-and-photo-privacy', 'zh-CN', 'CHANGELOG', '[Security] 登录提醒与照片隐私', '- 在已配置邮件发送的环境中，如果你的账户在新设备上登录，系统会通过邮件发送提醒。此提醒无法关闭。
- 上传的照片和标志图片中的位置信息会被移除。', ARRAY[]::text[], 'PUBLISHED', '2026-12-28T12:00:00.000Z'::timestamptz)
ON CONFLICT (slug, locale) DO UPDATE SET
  kind = EXCLUDED.kind, title = EXCLUDED.title, body_md = EXCLUDED.body_md,
  context_keys = EXCLUDED.context_keys, status = 'PUBLISHED', published_at = EXCLUDED.published_at;
RESET ROLE;
