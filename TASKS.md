# 任务清单

> 本文件由 `node tools/eng/cli.mjs render` 生成，不要手工编辑；要改任务用 `eng task …` 命令。

项目：外贸 AI 建站与经营平台 · 阶段：foundation · 需求基线：V4.4 · 共 2378 个任务

| 状态 | 数量 |
|---|---|
| 等待依赖（pending） | 4 |
| 就绪（ready） | 573 |
| 进行中（in_progress） | 2 |
| 已中断（interrupted） | 0 |
| 待审查（under_review） | 0 |
| 测试中（testing） | 0 |
| 失败（failed） | 0 |
| 外部阻塞（blocked） | 0 |
| 已通过（passed） | 0 |
| 已完成（completed） | 1799 |

## 进行中（in_progress）· 2

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| TRACK4-MARKETING-EVIDENCE-GATES | Track 4: marketing publish, lead capture and activation need confirmed facts and the live release | fix | P0 |  | F6 | claude.zvjfn2 |  |  |
| TRACK5-GROWTH-BLOCKED-FIXES | Track 5: growth eligibility, search provenance, API key scope and capture retry fixes | fix | P0 |  | D6 | claude.track5 |  |  |

## 就绪（ready）· 573

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| A1-INDUSTRY-ASKED-AND-CHANGEABLE | Owner can change the industry while nothing is built on it | feature | P0 |  | A1 |  |  |  |
| A1-JOIN-INDUSTRY-CARRIED | The industry chosen on the website sets up the new workspace | feature | P0 |  | A1 |  |  |  |
| A1-NEW-DEVICE-ALERT | People are told about a sign-in from a new device | feature | P0 |  | A1 |  |  |  |
| A1-RECOVERY-AND-SIGNIN-CLARITY | Recovery codes replace a lost authenticator, and sign-in tells the real reason | fix | P0 |  | A1-08 |  |  |  |
| A1-SIGNUP-AGREEMENT-NEW-TAB | Opening an agreement keeps the sign-up form | feature | P0 |  | A1 |  |  |  |
| A2-ASSIGNED-ONLY-EVERYWHERE | Assigned-only sales members see nothing of colleagues' inquiries | feature | P0 |  | A2 |  |  |  |
| A2-LAST-SIGNIN-OWN-MEMBERSHIP | Last Sign-in counts only sign-ins during this membership | feature | P0 |  | A2 |  |  |  |
| A2-MEMBER-REMOVE-AND-LIMIT | Remove a member from the members page, staff raise the limit | feature | P0 |  | A2 |  |  |  |
| A2-REMOVE-MEMBER-WITH-CODE | An owner with two-factor sign-in can remove a member from every team page | feature | P0 |  | A2 |  |  |  |
| A2-RESTORE-MEMBER-ACCESS | Restore access for a removed member | feature | P0 |  | A2 |  |  |  |
| A2-TEAM-DELETE-MEMBER-STEP-UP | Require TOTP step-up verification on DELETE /api/team/members/[memberId] and reject wrong or missing codes | fix | P0 |  | A2 |  |  |  |
| A2-TEN-MEMBER-SEATS | Ten members can really join a workspace | feature | P0 |  | A2 |  |  |  |
| A3-FIRST-SITE-WITHOUT-DEAD-ENDS | A new merchant publishes a first site without dead ends | feature | P0 |  | A3 |  |  |  |
| A3-SETUP-TO-PUBLISHED-SITE | Setup leads to a published website | feature | P0 |  | A3 |  |  |  |
| A4-DOCUMENT-CHECKLIST-STATUS | The document checklist shows the stored status per item | feature | P0 |  | A4 |  |  |  |
| A4-EVERY-DECISION-ANNOUNCED | Merchants hear about every verification decision | feature | P0 |  | A4 |  |  |  |
| A4-KYB-LICENCE-STORED-AND-DECIDED | Business licence stored encrypted and decided by two staff members in Ops (items 96, 115) | feature | P0 |  | A4 |  |  |  |
| A4-KYB-ONE-FORM | One company verification form, with drafts kept and the top-up rule stated first | feature | P0 |  | A4 |  |  |  |
| A4-KYB-RESUBMIT-AND-REOPEN | Business verification can be sent again and reopened | feature | P0 |  | A4 |  |  |  |
| A4-ONE-SCAN-SEVERAL-DOCUMENTS | One scan can answer several requested documents | feature | P0 |  | A4 |  |  |  |
| A5-AI-CREDITS-REAL-USE | Credits are reserved, charged for actual use and released on failure | feature | P0 |  | A5 |  |  |  |
| A5-AI-STATED-MAXIMUM | The up-to price of an AI request is a maximum | feature | P0 |  | A5 |  |  |  |
| A5-CREDITS-TRUE-BEFORE-AND-AFTER | AI price shown before the first click, equal amounts on every page | feature | P0 |  | A5 |  |  |  |
| A5-DEFAULT-LOW-CREDIT-LINE | Merchants are warned before their credits run out | feature | P0 |  | A5 |  |  |  |
| A5-MIGRATION-ORDER-DEPLOY | Renumber the budget warning migration so deployments run again | feature | P0 |  | A5 |  |  |  |
| A5-MONEY-DUTY-ROLES | Money duties in Ops follow the staff roles of decision R-046 | feature | P0 |  | A5 |  |  |  |
| A5-MONEY-PAGES-TRUE | Wallet and deposit pages state real prices, tasks and balances | feature | P0 |  | A5 |  |  |  |
| A5-PRICE-LIST-REAL-CODES | Ops price list: copy the version in force, offer the charged code, confirm publishing | feature | P0 |  | A5 |  |  |  |
| A5-PUBLISHED-PRICE-LIST | Published prices are the ones charged and shown on the public site | feature | P0 |  | A5 |  |  |  |
| A5-REFUND-DECISIONS | Finance decides refund requests in Ops | feature | P0 |  | A5 |  |  |  |
| A5-REFUSE-BANK-TOPUP | Staff can refuse a waiting bank top-up | feature | P0 |  | A5 |  |  |  |
| A5-STORAGE-LIMIT-ENFORCED | The 10 GB storage limit holds for real uploads | feature | P0 |  | A5 |  |  |  |
| A5-TOPUP-SAYS-WHERE-TO-PAY | 充值页写明打款去向，到账发通知 | feature | P0 |  | A5 |  |  |  |
| A5-TOPUP-SLIP-KEPT | The bank slip a merchant sends is stored on every top-up page | feature | P0 |  | A5 |  |  |  |
| A5-TRUE-WALLET-TEXTS | Wallet, certificate and schedule texts say what is true | feature | P0 |  | A5 |  |  |  |
| A5-USAGE-CHARGE-OWN-PRICE-AND-ROLE | 用量扣费只按本项价格，核验免费不扣费 | feature | P0 |  | A5 |  |  |  |
| A5-WALLET-AND-SLIP-FACTS-SHOWN | The wallet shows the real receiving account and warning line, and Ops can open the transfer slip | feature | P0 |  | A5 |  |  |  |
| A5-WALLET-CURRENCY-CHOICE | The wallet currency is chosen knowingly and the minimum top-up is enforced | feature | P0 |  | A5 |  |  |  |
| A6-ASSIGNEE-AND-UNREAD-NOTICES | Assignment notices, honest reminders and home count | feature | P0 |  | A6 |  |  |  |
| A6-CATALOGUE-EVENT-NOTICES | Notices for the remaining catalogue events | feature | P0 |  | A6-03 |  |  |  |
| A6-NOTICES-SAY-WHAT-HAPPENED | Notices say what happened | feature | P0 |  | A6 |  |  |  |
| A7-HELP-TICKETS-ONE-REFERENCE | One ticket reference everywhere and readable help articles | feature | P0 |  | A7 |  |  |  |
| ADM-ACCOUNT-RECOVERY-REAL | Account recovery request reaches support and alerts the workspace | feature | P0 |  | A1 |  |  |  |
| ADM-AGENCY-NO-WALLET | An agency or editor cannot see the client's wallet anywhere | feature | P0 |  | I8 |  |  |  |
| ADM-AI-CONSENT-MOBILE-REAL | The AI consent page is readable on a phone | feature | P0 |  | H4 |  |  |  |
| ADM-AI-CREDITS | Billing totals sum every AI charge of a held amount | feature | P0 |  | A5 |  |  |  |
| ADM-AI-CREDITS-REAL | The editor AI needs wallet credits and charges them | feature | P0 |  | A5 |  |  |  |
| ADM-AI-PREFS-SUMMARY-REAL | AI preferences are stored and the summary counts real posts | feature | P0 |  | J1 |  |  |  |
| ADM-AI-RESULT-FEEDBACK | Not satisfied button with a reason on every AI proposal | feature | P0 |  | A7 |  |  |  |
| ADM-ANALYTICS | Analytics count form drop-offs, visitor countries and conversion series | feature | P0 |  | G1 |  |  |  |
| ADM-ANALYTICS-FIGURES-REAL | Analytics figures match stored records for the chosen period | feature | P0 |  | G1 |  |  |  |
| ADM-APPROVALS-GRANTS-MEMBERS-REAL | Approvals, automation grants and members audit work on stored records | feature | P0 |  | H2 |  |  |  |
| ADM-ASSET-FOLDER-UPLOAD-REAL | Upload into asset folders and keep the folder | feature | P0 |  | B1 |  |  |  |
| ADM-ASSET-FOLDERS-STORED | Asset library folders are stored with uploads and survive a reload | feature | P0 |  | B5 |  |  |  |
| ADM-ASSET-LIBRARY-REAL | The asset library lists, previews and keeps uploaded files | feature | P0 |  | B2 |  |  |  |
| ADM-ASSET-SEARCH | Search assets by name, type, tag and product, and save a product's main photo | feature | P0 |  | B5 |  |  |  |
| ADM-AUDIT-EXPORT-OWNERSHIP-REAL | Audit export downloads and ownership can be transferred | feature | P0 |  | A2 |  |  |  |
| ADM-AUDIT-EXPORTS-REAL | Step-up verified CSV audit log export for merchant workspace owners and admins | feature | P0 |  | A7 |  |  |  |
| ADM-AUDIT-LOG-ALL-ENTRIES | Audit log filters, pages and exports all stored entries | feature | P0 |  | I3 |  |  |  |
| ADM-AUTOMATION-STOP-GRANTS-FACTS-REAL | Stop switch, marketing grants and fact rejection work on stored records | feature | P0 |  | H2 |  |  |  |
| ADM-BANK-TRANSFER-REFUND-RECORD | Record refunds of bank transfers and keep settlement exports after a reload | feature | P0 |  | E4 |  |  |  |
| ADM-BANK-TRANSFER-REQUEST-REAL | Bank transfer payment requests can be created from a sent quote | feature | P0 |  | E1 |  |  |  |
| ADM-BRAND-VISIBILITY-REAL | Brand page visibility choices are stored and followed on publish | feature | P0 |  | B3 |  |  |  |
| ADM-CAMPAIGN-CONTENT-NARROW-LAYOUT | Campaigns and content hub fit a phone screen | feature | P0 |  | F8 |  |  |  |
| ADM-COMPANY-TERMS-REAL | Company minimum order and lead time are stored; report recipients are picked by name | feature | P0 |  | B3 |  |  |  |
| ADM-CONTACT-IMPORT-COLUMNS-REAL | Contact import shows phone and names bad rows | feature | P0 |  | D4 |  |  |  |
| ADM-CONTENT-BRAND-PERSIST-REAL | Brand profile and brand archive saves persist | feature | P0 |  | B3 |  |  |  |
| ADM-CONTENT-HUB-COUNTS-REAL | The content overview shows real counts | feature | P0 |  | B2 |  |  |  |
| ADM-CONTENT-HUB-ENGLISH | Content hub English page shows no Chinese text or internal codes | feature | P0 |  | F6 |  |  |  |
| ADM-CONTENT-HUB-LINKS | Content hub links to the brand, company story and glossary pages | feature | P0 |  | B3 |  |  |  |
| ADM-CONTENT-PAGES-REAL-DATA | Company terms say what a cleared field keeps, phone product page claims no consent | feature | P0 |  | B3 |  |  |  |
| ADM-CRM-HANDOVER-PRIVACY-REAL | Customer handover, privacy requests and import failures are stored | feature | P0 |  | D4 |  |  |  |
| ADM-CUSTOMER-DRAWER-AND-IMPORT-REAL | Customer drawer export and erasure are recorded, and imports keep company, country and phone | feature | P0 |  | D4 |  |  |  |
| ADM-CUSTOMER-LIST-REAL | The customers page lists saved contacts and adds new ones | feature | P0 |  | D4 |  |  |  |
| ADM-CUSTOMER-TIMELINE-GROUPS | Customer timeline shows replies, payments and notes, with groups and tags | feature | P0 |  | D4 |  |  |  |
| ADM-DEAL-CREATE-REAL | Merchants can add deals, so open deals and follow-ups have records | feature | P0 |  | D4 |  |  |  |
| ADM-DEVICES-SESSIONS-REAL | Device pages use real sessions and real passkeys | feature | P0 |  | A1 |  |  |  |
| ADM-DIALOGS-SENDER-BLOCK-REAL | Blocked senders and domains go straight to Spam in that workspace | feature | P0 |  | D2 |  |  |  |
| ADM-DRAFT-QUOTE-VALIDITY-BUDGET | Bilingual inquiry reply draft generation, quote validity & sent line viewing, payment refusal reasons, and wallet budget persistence (D-52, D-30, D-31, D-32, D-13) | feature | P0 |  | D3 |  |  |  |
| ADM-EDITOR-AI-CHARGE-SHOWN | The editor shows what an AI edit was charged | feature | P0 |  | C3 |  |  |  |
| ADM-EDITOR-PANEL-EDITS-SAVED | Text typed in the editor side panel is saved and published | feature | P0 |  | C3 |  |  |  |
| ADM-EDITOR-ROLE-DESIGNER-LOCALE | Only roles that may edit pages can create or save the home draft; form designer reads the site language | feature | P0 |  | C3 |  |  |  |
| ADM-EDITOR-ROLE-READONLY | Roles that may not edit see the editor read-only | feature | P0 |  | C3 |  |  |  |
| ADM-ENFORCEMENT-NOTICE-REAL | Merchants see platform actions and appeal once; staff decide appeals | feature | P0 |  | I2 |  |  |  |
| ADM-FACT-CHOICE-TERMS-REAL | Fact choices are stored and quotes offer the workspace's trade terms | feature | P0 |  | B3 |  |  |  |
| ADM-FACT-EDIT-REJECT-REAL | Owners can edit and reject extracted facts and see their source | feature | P0 |  | B3 |  |  |  |
| ADM-FACT-INTAKE-REVIEW-STORED | Rejecting a candidate fact is stored and evidence counts are real | feature | P0 |  | B1 |  |  |  |
| ADM-FACT-REJECT-REAL | Rejecting an extraction on the comparison page is stored | feature | P0 |  | B3 |  |  |  |
| ADM-FINANCE-DISPUTES-REAL | Disputes, refunds and bank slips work on stored records | feature | P0 |  | E3 |  |  |  |
| ADM-FINANCE-EXPORTS-REAL | Statement currency filter offers quote and wallet currencies | feature | P0 |  | E4 |  |  |  |
| ADM-FIRST-FUND-CURRENCY-LOCK-REAL | Confirming the first top-up currency is stored | feature | P0 |  | A5 |  |  |  |
| ADM-FORM-DESIGNER-PUBLISH-REAL | The inquiry form a merchant designs is the form buyers see | feature | P0 |  | C3 |  |  |  |
| ADM-GRANTS-NO-INVENTED-ADVICE | The authorization workbench shows no invented recommendation | feature | P0 |  | H6 |  |  |  |
| ADM-GRANTS-PHONE-HEADING | Automation authorizations heading stays readable on phones | feature | P0 |  | F2 |  |  |  |
| ADM-HELP-TICKET-SUBJECT | The help page names stored tickets correctly after a reload | feature | P0 |  | A2 |  |  |  |
| ADM-HOME-QUOTES-SENT-REAL | The home summary counts quotes sent in the last 7 days | feature | P0 |  | G1 |  |  |  |
| ADM-HOME-REAL-FIGURES | Home page shows each merchant's real figures | feature | P0 |  | A1 |  |  |  |
| ADM-INQUIRY-BUYER-INSIGHT | Inquiry inbox shows buyer website, country, language and quality level | feature | P0 |  | D1 |  |  |  |
| ADM-INQUIRY-FOLLOW-UPS | Follow-up reminders for unanswered replies and a daily send limit | feature | P0 |  | D3 |  |  |  |
| ADM-INQUIRY-INBOX-STATUS-SAVE | Inbox status changes are saved and lead to the secure export | feature | P0 |  | D2 |  |  |  |
| ADM-INQUIRY-MAIL-SEND-REAL | Inquiry replies and resends are really sent | feature | P0 |  | D3 |  |  |  |
| ADM-INQUIRY-NEGOTIATING-STORED | Mark negotiating saves to the inquiry | feature | P0 |  | D2 |  |  |  |
| ADM-INQUIRY-NOTES-TEST-ALERTS | Team-notes test accounts for the new-inquiry alert | feature | P0 |  | D2 |  |  |  |
| ADM-INQUIRY-RULES-APPLY-REAL | Saved routing rules assign new website inquiries | feature | P0 |  | D2 |  |  |  |
| ADM-INQUIRY-SPAM-DELIVERY-REAL | Inquiry quarantine, spam, resend and export work on stored records | feature | P0 |  | D1 |  |  |  |
| ADM-INQUIRY-TEAM-NOTES | Store team notes, mentions and tags on an inquiry | feature | P0 |  | D2 |  |  |  |
| ADM-INVITE-JOIN-LEGAL-CLEARED | Invited people join the inviting workspace; legal hold clears once accepted | feature | P0 |  | A2 |  |  |  |
| ADM-INVITE-MAIL-PROVIDER-ID | Invitation mails keep the provider's message id | feature | P0 |  | A2 |  |  |  |
| ADM-LAUNCH-FIRST-PUBLISH-REAL | A new owner publishes the first site from the onboarding preflight (items 67, 68) | feature | P0 |  | A3 |  |  |  |
| ADM-LAUNCH-WIZARD-STATE-REAL | Onboarding shows the real state of every launch step | feature | P0 |  | A3 |  |  |  |
| ADM-LEGAL-HOLD-OWNER-SIGNS | Only the workspace owner can sign new agreements for the organization | feature | P0 |  | I5 |  |  |  |
| ADM-LEGAL-PAGES-REAL | Onboarding check names the stored agreement versions waiting for a signature | feature | P0 |  | A1 |  |  |  |
| ADM-LISTS-REACH-OLD-RECORDS | Lists reach records older than the first page | feature | P0 |  | D2 |  |  |  |
| ADM-LOGIN-SIGNUP-HANDOFF | Unknown emails at sign-in are led to sign-up | feature | P0 |  | A1 |  |  |  |
| ADM-MARKETING-CAP-CLAIMS-OUTREACH | Fix cap-held article leak (D-100), unbacked campaign landing claims (D-88), outreach unsubscribe host & statutory footer provenance (D-95/D-96), and article social post splitting (D-93) | feature | P0 |  | F6 |  |  |  |
| ADM-MARKETING-KILL-SWITCH-REAL | Marketing kill switch really pauses automation | feature | P0 |  | F3 |  |  |  |
| ADM-MARKETING-PLAN-ACCOUNTS-REAL | Posting plan is stored and the accounts page shows only stored accounts | feature | P0 |  | F2 |  |  |  |
| ADM-MARKETING-POST-DRAFTS | Marketing overview and post drafts work on stored data | feature | P0 |  | F2 |  |  |  |
| ADM-MARKETING-WRITE-ROLES | Only members with the right can change articles, campaigns, search data and inbox rules | feature | P0 |  | F6 |  |  |  |
| ADM-MEMBER-PRIVATE-FIELDS | Only member managers see invitations and sign-in times | feature | P0 |  | A2 |  |  |  |
| ADM-MEMBER-REMOVAL-CODE-CHECKED | Member removal and wallet refund requests check the two-factor code | feature | P0 |  | A2 |  |  |  |
| ADM-MOBILE-ANALYTICS-REAL | Mobile analytics shows the workspace's stored numbers | feature | P0 |  | G1 |  |  |  |
| ADM-MOBILE-FUNNEL-PRODUCTS-REAL | Mobile funnel and product list use stored data | feature | P0 |  | G1 |  |  |  |
| ADM-MOBILE-INQUIRY-SPAM-REAL | Mark as spam and export work on the mobile inquiry page | feature | P0 |  | D2 |  |  |  |
| ADM-MOBILE-PAGE-VIEWS-REAL | Count stored page views on mobile analytics | feature | P0 |  | G1 |  |  |  |
| ADM-MOBILE-QA-ARCHIVE-ACCESS | The mobile QA archive tells members without access so | feature | P0 |  | C4 |  |  |  |
| ADM-MOBILE-QUOTE-REFUSAL-REAL | Quote approval says why a quote cannot be issued | feature | P0 |  | H2 |  |  |  |
| ADM-MOBILE-REAL-CONTROLS | Mobile pages store the automation pause and show real identity and permissions | feature | P0 |  | A2 |  |  |  |
| ADM-MODEL-CHOICE-USED | The merchant's model choice decides which AI model is used | feature | P0 |  | H1 |  |  |  |
| ADM-MODEL-CONSENT-REAL | Owners can sign and withdraw the domestic data-processing consent | feature | P0 |  | H1 |  |  |  |
| ADM-MODEL-OVERVIEW-CONSENT-REAL | Model overview shows the real consent status | feature | P0 |  | H1 |  |  |  |
| ADM-MODEL-OVERVIEW-REAL | The model settings page shows the workspace's real models and consent | feature | P0 |  | H4 |  |  |  |
| ADM-MODEL-ROUTING-REAL | Model routing saves real choices; one AI consent page | feature | P0 |  | H1 |  |  |  |
| ADM-MORE-HELP-BATCH-PRODUCTS | Batch publish stores the products; the More page opens the help center | feature | P0 |  | B4 |  |  |  |
| ADM-NARROW-HEADINGS-AND-VARIANT-AUDIT | Page headings fit a phone and variant changes are audited | feature | P0 |  | B4 |  |  |  |
| ADM-NEW-INQUIRY-NOTIFICATION | Notify the team when a new inquiry arrives | feature | P0 |  | A6 |  |  |  |
| ADM-NO-INVENTED-PRICE-LIST | Never charge from an invented price list; staff record exchange rates | feature | P0 |  | A5 |  |  |  |
| ADM-NOTIFY-PREFS-HONEST | Fix the notification settings page error and saved message | feature | P0 |  | A6 |  |  |  |
| ADM-ONBOARDING-PERSIST-REAL | Save every onboarding step and estimate from published prices | feature | P0 |  | A5 |  |  |  |
| ADM-ONBOARDING-SAVED-CHOICES | Onboarding keeps the chosen style and languages and reads stored agreements | feature | P0 |  | A3 |  |  |  |
| ADM-ONBOARDING-STEPS-REAL | Onboarding steps show what is stored and missing, and the first step no longer locks | feature | P0 |  | A3 |  |  |  |
| ADM-ORDER-TRACKING | Track accepted quotes as orders with unpaid balance check before shipping | feature | P0 |  | E3 |  |  |  |
| ADM-OUTREACH-BATCH-ONCE | Outreach batches never repeat a recipient and keep the daily send limit | feature | P0 |  | F7 |  |  |  |
| ADM-OUTREACH-SHOWS-REAL | Outreach and trade show records are stored and stay after a reload | feature | P0 |  | F7 |  |  |  |
| ADM-PARTNER-GRANT-READABLE-ERRORS | Agency access form shows a readable message when a grant is refused | feature | P0 |  | I8 |  |  |  |
| ADM-PASSKEYS-LOADING-HONEST | Passkey settings say Checking while loading instead of not connected | feature | P0 |  | A1 |  |  |  |
| ADM-PAYMENT-REQUEST-DETAIL-REAL | The payment request page shows the stored request | feature | P0 |  | E3 |  |  |  |
| ADM-PLATFORM-NAMES-WALLET-CURRENCY | Platform names and wallet currency are shown correctly | feature | P0 |  | A5 |  |  |  |
| ADM-PREFLIGHT-CHANNELS-REAL | Inquiry alert choices on the onboarding check page are saved | feature | P0 |  | H1 |  |  |  |
| ADM-PRIVACY-SUPPORT-REPLY | Members can read support's answer to their privacy request | feature | P0 |  | H1 |  |  |  |
| ADM-PRODUCT-ARCHIVE-IMPACT-REAL | Archive dialog shows real linked quotes and inquiries, and draft replies stay hidden from read-only members | feature | P0 |  | B4 |  |  |  |
| ADM-PRODUCT-CATEGORIES-AND-PRICE-DISPLAY-REAL | Manage product categories and choose how prices are shown | feature | P0 |  | B4 |  |  |  |
| ADM-PRODUCT-COPY-LISTED-BATCH-FACTS | Save copy on listed products and keep specs from batch import | feature | P0 |  | B4 |  |  |  |
| ADM-PRODUCT-EDITS-PERSIST | Product edits keep the product live and restores, imports and messages do what they say | feature | P0 |  | B4 |  |  |  |
| ADM-PRODUCT-PAGES-REAL-DATA | Product list, content states and new SKU pages use the workspace's own products | feature | P0 |  | B2 |  |  |  |
| ADM-PRODUCT-PHOTOS-AND-EDIT | Product photos and edits stay after a reload | feature | P0 |  | B5 |  |  |  |
| ADM-PRODUCT-PRICING-UPLOAD-REAL | Product prices and direct uploads are stored | feature | P0 |  | B4 |  |  |  |
| ADM-PSP-CONNECT-REAL | Payment provider connection is stored encrypted and shown honestly | feature | P0 |  | E2 |  |  |  |
| ADM-QUOTE-EDITOR-BUYER | Quote editor shows the inquiry's buyer and keeps the sent version | feature | P0 |  | E1 |  |  |  |
| ADM-QUOTE-EDITOR-REAL | Quote editor saves, sends and prints the stored quote | feature | P0 |  | E1 |  |  |  |
| ADM-QUOTE-EDITOR-STORED-LIST | The quote editor page lists and sends stored quotes | feature | P0 |  | E1 |  |  |  |
| ADM-QUOTE-LINK-LANGUAGE-REAL | Buyer quote links open even when the site is not published in the quote's language | feature | P0 |  | E1 |  |  |  |
| ADM-QUOTE-LIST-REAL | The quote list shows buyers and true status, with duplicate and withdraw | feature | P0 |  | E1 |  |  |  |
| ADM-QUOTE-SEND-LINK-REAL | Sent quotes hand over the buyer link and show their true status | feature | P0 |  | E1 |  |  |  |
| ADM-RECONCILIATION-REAL | Reconciliation and settlement exports work on stored records | feature | P0 |  | E3 |  |  |  |
| ADM-REFERRAL-DOMAIN-TARGETS-REAL | No invented CNAME target or referral address | feature | P0 |  | C8 |  |  |  |
| ADM-REFERRAL-LINK-DIAGNOSTICS-REAL | Referral links use the public site; the health page claims no drafts | feature | P0 |  | I2 |  |  |  |
| ADM-REFUND-CODE-AND-OWN-REQUESTS | Refund request asks for the authenticator code and sent requests stay listed | feature | P0 |  | A5 |  |  |  |
| ADM-REFUND-PAYOUT-REAL | Refunds, bank slips and collection accounts work on stored records | feature | P0 |  | E3 |  |  |  |
| ADM-RELEASE-PUBLISH-SAFE-SWITCH | Publishing from the releases page needs a writable site and switches back on failure | feature | P0 |  | C6 |  |  |  |
| ADM-RELEASE-PUBLISH-WRITES-SITE | Publishing from the releases page updates the public site; the live page list is real | feature | P0 |  | C3 |  |  |  |
| ADM-RELEASE-ROLLBACK-REAL | Rolling back a release changes the public site, and console publishing keeps redirects | feature | P0 |  | C6 |  |  |  |
| ADM-REPLY-TEMPLATES-RECEIPT | Reply templates, buyer confirmation email, one webhook per stored inquiry | feature | P0 |  | D3 |  |  |  |
| ADM-RESPONSE-TIME-WEEKLY-TODOS | Response times against win rate, and to-dos in the weekly report | feature | P0 |  | G2 |  |  |  |
| ADM-RETEST-D100-CAP-ARTICLE | Prevent cap-held and unpublished Content Hub article pages from leaking during site or single-page publishes | feature | P0 |  | F6 |  |  |  |
| ADM-RETEST-D22-ROLLBACK-STYLE | D-22 站点历史版本回滚同步恢复商户主题样式覆盖项与品牌徽标状态 | fix | P0 |  | C6 |  |  |  |
| ADM-RETEST-D60-MOBILE-QUOTE-BUYER | Fix mobile pending quote approvals buyer identity end-to-end across /api/merchant/quotes and MobileApprovalWorkbench | fix | P0 |  | admin |  |  |  |
| ADM-RETEST-D84-QUEUE-PARITY | Retest D-84: enforce exact parity between todos.unrepliedInquiries count and unreplied queue across API, SSR preload, and client filter | fix | P0 |  | admin |  |  |  |
| ADM-ROLE-GATED-CONTROLS | Each role sees only the controls it may use | feature | P0 |  | A2 |  |  |  |
| ADM-ROUTING-PREFS-CALLABLE-REAL | Model preferences offer only models that can be called | feature | P0 |  | H4 |  |  |  |
| ADM-SALES-VISIBILITY-SWITCH-REAL | Owners can limit sales members to their own inquiries | feature | P0 |  | A2 |  |  |  |
| ADM-SECURITY-SESSIONS-REAL | Security settings lists real devices and sign-ins, signs devices out and removes members | feature | P0 |  | A1 |  |  |  |
| ADM-SEO-META-FORBIDDEN-STATE | Search metadata page says when the role has no access | feature | P0 |  | G5 |  |  |  |
| ADM-SEO-REDIRECTS-REAL | SEO settings and redirects are stored and reach the public site | feature | P0 |  | C4 |  |  |  |
| ADM-SEO-SAVE-PUBLISH-REAL | Saving search text no longer blocks publishing | feature | P0 |  | B7 |  |  |  |
| ADM-SETTINGS-AI-REAL | Name only registered models on the data processing consent page | feature | P0 |  | H1 |  |  |  |
| ADM-SETTINGS-OVERVIEW-REAL | Settings overview shows the workspace's stored values | feature | P0 |  | A2 |  |  |  |
| ADM-SETUP-SELF-CHECK | Setup self-check with live DNS and a real form delivery test | feature | P0 |  | A7 |  |  |  |
| ADM-SIGNUP-CAMPAIGN-REF | Campaign links no longer break referral codes at sign-up | feature | P0 |  | I7 |  |  |  |
| ADM-SIGNUP-MEMBER-SITE-HOME | Existing members are sent to sign in, and the site page shows real status | feature | P0 |  | I7 |  |  |  |
| ADM-SITE-DOMAINS-DNS-REAL | Show the platform address and check DNS records for custom domains | feature | P0 |  | C8 |  |  |  |
| ADM-SITE-PREVIEW-LINK-REAL | Merchants can share a temporary preview of their site | feature | P0 |  | C4 |  |  |  |
| ADM-SITE-STYLE-SEO-REAL | Merchants set site colours, fonts and logo; the SEO home shows real pages | feature | P0 |  | C4 |  |  |  |
| ADM-SITE-TEMPLATE-SWITCH-REAL | Template switch saves, shows in the editor and publishes | feature | P0 |  | C3 |  |  |  |
| ADM-SITE-TOOLS-REAL | Honest release checks and a true published preview link | feature | P0 |  | C6 |  |  |  |
| ADM-SITE-TRANSLATION-OUT-OF-DATE | Translations show as out of date when the original text changes | feature | P0 |  | C5 |  |  |  |
| ADM-SOCIAL-INBOX-LABELS | Social interaction inbox shows Chinese labels and keeps approved items approved | feature | P0 |  | F5 |  |  |  |
| ADM-SOCIAL-POST-RESULTS | Track visits and inquiries per social post and label missing platform metrics | feature | P0 |  | G3 |  |  |  |
| ADM-SOURCE-READ-REAL | Uploaded price lists and catalogues are read into facts to confirm | feature | P0 |  | B1 |  |  |  |
| ADM-STARTER-HOME-OWN-NAME | A new workspace's home page carries its own name, not sample content | feature | P0 |  | C5 |  |  |  |
| ADM-STEP-UP-NOT-ENROLLED-LOCKOUT-REAL | Members without two-factor are not locked out of signing in | feature | P0 |  | A2 |  |  |  |
| ADM-SUPPORT-ACCESS-CONSENT-REAL | Support access requests need the workspace owner's consent | feature | P0 |  | A2 |  |  |  |
| ADM-SWITCH-WORKSPACE-REAL | Switch workspace lists the account's real workspaces and opens the chosen one | feature | P0 |  | A2 |  |  |  |
| ADM-TEAM-INVITE-MAIL-REAL | Invitations from the team roles page reach the invitee | feature | P0 |  | A2 |  |  |  |
| ADM-TEAM-OWNER-GUARD-REAL | Choosing Owner for a member never hands over ownership at once | feature | P0 |  | A2 |  |  |  |
| ADM-TICKET-THREAD-PRIVACY-REAL | Merchants read and answer their support tickets and file privacy requests | feature | P0 |  | A7 |  |  |  |
| ADM-TWO-FACTOR-REAL | Two-factor authentication can be turned on, is required at sign-in and can be turned off | feature | P0 |  | A1 |  |  |  |
| ADM-VARIANT-WRITE-REAL | Merchants can add, edit and delete product variants | feature | P0 |  | B2 |  |  |  |
| ADM-WALLET-BILLING-REAL | Wallet billing shows the real ledger and budget pages stay honest | feature | P0 |  | G4 |  |  |  |
| ADM-WALLET-DISPUTE-OUTCOME | The merchant sees how a charge dispute ended and the support reply | feature | P0 |  | A5 |  |  |  |
| ADM-WALLET-DISPUTE-SLIP-PERSIST | A charge dispute and a transfer slip are still shown after reload | feature | P0 |  | A5 |  |  |  |
| ADM-WALLET-HOLD-DECISION | Owner and finance decide on wallet holds | feature | P0 |  | A5 |  |  |  |
| ADM-WALLET-HOME-REAL-STATE | Wallet and top-up pages show the real state to every role | feature | P0 |  | A5 |  |  |  |
| ADM-WALLET-PRICES-REAL | Wallet pages charge nothing by themselves and show real prices | feature | P0 |  | A5 |  |  |  |
| ADM-WALLET-REFUND-SLIP-REAL | Refund, invoice and transfer slip pages use stored wallet data | feature | P0 |  | G4 |  |  |  |
| ADM-WALLET-SANDBOX-ROLE-CONTROLS | Wallet sandbox controls match what each role may do | feature | P0 |  | G4 |  |  |  |
| ADM-WALLET-TAX-PROFILE-CURRENCY | Billing page saves the tax profile and wallet pages use the wallet currency | feature | P0 |  | H1 |  |  |  |
| ADM-WALLET-VND-WHOLE-AMOUNTS | VND budgets, caps and auto top-up amounts are stored as typed | feature | P0 |  | A5 |  |  |  |
| ADM-WEB-INQUIRY-CONTACT | Website inquiries create the customer contact | feature | P0 |  | D4 |  |  |  |
| ADM-WEEKLY-RECIPIENT-REMOVE-REAL | Weekly report recipients can be removed | feature | P0 |  | G4 |  |  |  |
| ADM-WEEKLY-SUGGESTIONS | Weekly report gives up to three suggestions with the data behind them | feature | P0 |  | G4 |  |  |  |
| ADM-WOFF2-BRAND-FONT-UPLOAD-REAL | Persist self-hosted .woff2 brand font uploads in asset and brand.design_tokens on /settings/profile-brand | fix | P0 |  | B3 |  |  |  |
| ADM-WORKSPACE-SEARCH-REAL | Workspace search finds the merchant's own records | feature | P0 |  | A1 |  |  |  |
| ADM-WORKSPACE-SWITCH-AND-SIGNINS | Workspace switcher, sales visibility counts and sign-ins in the audit log | feature | P0 |  | A2 |  |  |  |
| B1-PHOTO-LOCATION-REMOVED | Location data is removed from uploaded photos and logos | feature | P0 |  | B1 |  |  |  |
| B1-WORKBOOK-READ-ONE-PASS | Read workbooks in one pass, with a time limit | fix | P0 |  | B1 |  |  |  |
| B2-ARCHIVED-PRODUCT-NOT-IN-QUOTES | Archived products cannot be added to new quotes | feature | P0 |  | E1 |  |  |  |
| B2-CERTIFICATE-CHECK | Certificates go public only after a staff check | feature | P0 |  | B2 |  |  |  |
| B2-CERTIFICATE-EMPTY-PAGE | A factory page that held only ended certificates leaves the menu | feature | P0 |  | B2 |  |  |  |
| B2-CERTIFICATE-EXPIRY | An expired certificate leaves the live site by itself | feature | P0 |  | B2 |  |  |  |
| B2-INTAKE-IMPACT-AND-REASON | Rejecting a fact shows where it is used, and the reason stays after reload | feature | P0 |  | B2 |  |  |  |
| B2-INTERNAL-FACTS-PRIVATE | Costs, margins, commissions and suppliers never reach buyers or the public | feature | P0 |  | B2 |  |  |  |
| B2-YESNO-FACT-LANGUAGE | Yes and no facts appear in the reader's language | feature | P0 |  | B2 |  |  |  |
| B4-AI-PRODUCT-TEXT | AI product text, selling points and applications | feature | P0 |  | B4 |  |  |  |
| B4-ATTRIBUTES-BY-NAME | Attributes and certificates are picked by name | feature | P0 |  | B4 |  |  |  |
| B4-BATCH-IMPORT-NAMES-ROWS | Batch import names existing rows and keeps the evidence reference | feature | P0 |  | B4 |  |  |  |
| B4-CONTENT-VERSION-RESTORE | Restore an earlier version of product content (B4-13) | feature | P0 |  | B4 |  |  |  |
| B4-GO-LIVE-EXPLAINED | Saving a product that cannot go live yet says what happened and where to fix it | feature | P0 |  | B4 |  |  |  |
| B4-NO-SPECS-NOT-LISTED | A product with no confirmed specs cannot go live | feature | P0 |  | B4 |  |  |  |
| B4-PHONE-LISTS-AND-WORDS | Lists open from their first cell on phones, words instead of stored codes | feature | P0 |  | B4 |  |  |  |
| B4-TRADE-VALUES-AWAIT-CONFIRMATION | Changed MOQ, carton and weight say they await confirmation | feature | P0 |  | B4 |  |  |  |
| B4-UNCONFIRMED-SPECS-NOT-LISTED | A product with unconfirmed specs cannot be put live from any page | feature | P0 |  | B4 |  |  |  |
| B4-VARIANTS-OWN-PRODUCTS-ONLY | Variants page shows only the workspace's own products | feature | P0 |  | B4 |  |  |  |
| B48-COMPANY-PAGE-STORY | Company page: typed names and the confirmed story | feature | P0 |  | C1 |  |  |  |
| B48-EDITOR-COLOURS | Colours that follow background and text in the page editor | feature | P0 |  | C3 |  |  |  |
| B48-FIRST-DAY-FILES | A merchant's first files | feature | P0 |  | A3 |  |  |  |
| B48-PAYOUT-AFTER-ACCEPTANCE | Bank account after a quote was accepted | feature | P0 |  | E1 |  |  |  |
| B48-PICTURE-NOTICES | Pictures left out of a site are named | feature | P0 |  | C6 |  |  |  |
| B48-RESTORE-MAIL-LINKS | Mail for restored members and links with the configured address | feature | P0 |  | A2 |  |  |  |
| B49-APPROVAL-CARD | Quote approval shows what would be issued and says why it was refused | feature | P0 |  | H2 |  |  |  |
| B49-ENGLISH-COMPANY-NAME | English company name for foreign buyers | feature | P0 |  | A3 |  |  |  |
| B49-FIRST-DAY-ZH | First day in Chinese: setup wording and times in the reader's zone | feature | P0 |  | A3 |  |  |  |
| B49-MONEY-DISPLAY | One money form on merchant screens and safe slip amounts | feature | P0 |  | E1 |  |  |  |
| B49-PAYMENT-DIALOG | Payment request dialog says why it cannot send | feature | P0 |  | E3 |  |  |  |
| B5-ASSET-LIMITS-AND-FOLDER-FILTER | Asset library shows its limits and filters by folder | feature | P0 |  | B5 |  |  |  |
| B5-LIBRARY-DELETE-UNUSED | Delete unused library files, refuse files in use | feature | P0 |  | B5 |  |  |  |
| B5-LIBRARY-HONEST-NAMES | File library says why a file is kept and shows real names | feature | P0 |  | B5 |  |  |  |
| B5-PAGE-PHOTO-PICK-AND-PUBLISH | Uploaded photos can be chosen in the page editor and are served on the site | feature | P0 |  | B5 |  |  |  |
| B50-BALANCE-REQUEST | A payment request takes the lowest unpaid instalment | feature | P0 |  | E3 |  |  |  |
| B50-BUYER-NOTICES | Buyer message mail and approval receipt tell the truth | feature | P0 |  | A6 |  |  |  |
| B50-CUSTOMER-HISTORY | Customer page shows the whole history and real totals | feature | P0 |  | D4 |  |  |  |
| B50-LOST-AND-LEAVERS | Reopen a lost inquiry; clear hand-over when a member leaves | feature | P0 |  | D2 |  |  |  |
| B50-ROLLBACK-TRUTH | Going back to an earlier site version says and does what it promises | feature | P0 |  | C6 |  |  |  |
| C1-BUYER-PAGES-ONLY-REAL-CONTENT | Buyer pages show only confirmed content, translate system labels, readable header links, basket cleared after confirmed send | feature | P0 |  | C1 |  |  |  |
| C1-CATALOG-PHOTO-CHINESE-NAMES | Normal photo size in the product list and chosen Chinese product names | feature | P0 |  | C1 |  |  |  |
| C1-COMPANY-NAME-FOLLOWS-BRAND | The company's brand name reaches headings, titles and buyer mails | feature | P0 |  | C1 |  |  |  |
| C1-EDITOR-ALL-BLOCKS | The home editor handles every block type | feature | P0 |  | C1 |  |  |  |
| C1-HOME-PRODUCTS-LOGO-LABELS | Home page shows products, a sensible logo size and readable specs | feature | P0 |  | C1 |  |  |  |
| C1-QUOTE-LANGUAGE-KEEPS-LINK | Buyer keeps the quote when changing language; Arabic wording; articles listed | feature | P0 |  | C1 |  |  |  |
| C1-REPUBLISH-AFTER-APPROVAL | The merchant learns that an approved site must be published again | feature | P0 |  | C1 |  |  |  |
| C1-SAMPLE-HEADER-COMPANY-NAME | The public sample site shows its company name in the header | feature | P0 |  | C1 |  |  |  |
| C1-SITE-FONTS-SERVED | The fonts a merchant chooses are served from the published site | feature | P0 |  | C1 |  |  |  |
| C1-TEMPLATE-TRUE-PAGES | Template examples, menu links and site search lead to real pages | feature | P0 |  | C1 |  |  |  |
| C2-MATERIAL-GAPS | The home editor reports missing material | feature | P0 |  | C1 |  |  |  |
| C3-ATOMIC-BLOCKS | Heading, button, icon and text row blocks in the storefront editor | feature | P0 |  | M-C3 |  |  |  |
| C3-BEGINNER-TEMPLATE-START | Start a shop from an industry picture and change its look in one click | feature | P0 |  | M-C3 |  |  |  |
| C3-BLOCK-PER-DEVICE | Hide or move a block per device in the storefront editor | feature | P0 |  | M-C3 |  |  |  |
| C3-BLOCK-TEXT-STYLE | Per-block text color, font and font size in the storefront editor | feature | P0 |  | M-C3 |  |  |  |
| C3-CANVAS-REAL-LOOK | The editor canvas shows all 63 blocks as the website does | feature | P0 |  | M-C3 |  |  |  |
| C3-COLUMN-WIDTHS | Draggable column widths in the storefront editor | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-BEGINNER-E2E | Browser acceptance of the easy editor: drag, copy, edit, publish, buyer page, demo data restored | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-CLICK-TO-EDIT | Edit words, pictures and products of the page by clicking them | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-DUPLICATE-PERSIST | Fix block duplicate persistence in storefront editor | fix | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-EASY-WINDOW | Easy page editor in a window of its own, with a true publish result | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-FIELD-EDITORS | Edit the products, columns, lists, plans and videos of a block in the page editor | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-FIELD-ID | One input per id in the page editor's side panel | fix | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-MOTION | Built-in animation for every section and three motion themes for the whole site | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-OPENS-SITE-LANGUAGE | The editor opens the site's default language, and a quote can be created from an inquiry | feature | P0 |  | C3 |  |  |  |
| C3-EDITOR-PAGES-SAVE | Every page the editor opens can be saved and published; unfinished languages and example texts never reach the public site | feature | P0 |  | C3 |  |  |  |
| C3-EDITOR-SECTION-LIBRARY | Choose a section by its real look, add it with one press, and publish it as it is | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-SECTION-TOOLBAR | Big buttons on a selected section: move, copy, delete, looks, columns and space | feature | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-SITE-MENUS | Edit the website's real header and footer menus in the page editor | fix | P0 |  | M-C3 |  |  |  |
| C3-EDITOR-TYPING-KEEPS-FOCUS | Typing in the editor keeps the cursor in the field | feature | P0 |  | C3 |  |  |  |
| C5-AI-PRODUCT-TRANSLATION | AI translation of product text | feature | P0 |  | C5 |  |  |  |
| C5-ARABIC-BUYER-QUOTE-PAGES | Right-to-left buyer quote pages and currency decimals | feature | P0 |  | C5-07 |  |  |  |
| C5-RTL-MIXED-TEXT | English text, numbers and punctuation in order on Arabic pages | feature | P0 |  | C5 |  |  |  |
| C5-TRADITIONAL-CHINESE-BUILT-INS | Traditional Chinese sites show Traditional built-in texts | feature | P0 |  | C5 |  |  |  |
| C6-HONEST-PUBLISH-CHECK | The publish check tells the truth about contacts and the inquiry form | feature | P0 |  | C6 |  |  |  |
| C6-PUBLISH-NOTICES | Publish warnings appear where people publish | feature | P0 |  | C6 |  |  |  |
| C6-PUBLISH-REASON-AND-DRAFTS | Publishing an article or trade show names the missing translations | feature | P0 |  | C6 |  |  |  |
| C6-REPUBLISH-ON-PG16 | A second publish works on PostgreSQL 16 and 17 | feature | P0 |  | C6 |  |  |  |
| C7-TAKEDOWN-TAKES-SITE-DOWN | Freeze, suspension and takedown take the public site down at once | feature | P0 |  | C7 |  |  |  |
| C8-DOMAIN-PAGE-BY-ROLE | Domains page follows the role of the member | feature | P0 |  | C8-06 |  |  |  |
| C8-DOMAIN-REDIRECT-AND-PROVIDER-STEPS | Custom domains: redirect to the preferred domain and clear DNS steps per provider | feature | P0 |  | C8 |  |  |  |
| C8-DOMAIN-STATE-AND-MAIL-LANGUAGE | Domain page names the wrong record; code and invitation mails follow the page language | feature | P0 |  | C8 |  |  |  |
| C8-REDIRECT-ROOT-DOMAIN | Merchant address redirects to the preferred domain on the deployed storefront | feature | P0 |  | C8 |  |  |  |
| CI-SELF-HOSTED-RUNNER-INSTALL | Install script for CI runners on the test server | feature | P0 |  | J4 |  |  |  |
| CI-WORKFLOW-APPROVAL-DROP | Workflow changes no longer need the owner's personal approval | feature | P0 |  | J2 |  |  |  |
| D1-BASKET-FILES-COUNTRY-REFERENCE | Basket files, typed country and the buyer's reference reach the merchant | feature | P0 |  | D1 |  |  |  |
| D1-BUYER-FORMS-CONFIRM-AND-FILES | Buyer forms confirm with a reference and can take files | feature | P0 |  | D1 |  |  |  |
| D1-QUARANTINE-IS-NOT-SPAM | A quarantined inquiry is not filed as spam and is not deleted after 30 days | feature | P0 |  | D1 |  |  |  |
| D1-REPLY-SENDER-NAME-CONSISTENT | Replies use the sender name the buyer already saw | feature | P0 |  | D3 |  |  |  |
| D1-WHATSAPP-CLICK-RECORDED | WhatsApp button clicks are recorded and shown in the inbox | feature | P0 |  | D1 |  |  |  |
| D100-CAP-KEEPS-DRAFTS | Reaching the monthly article cap keeps other drafts and their translations | feature | P0 |  | F7 |  |  |  |
| D2-CLAIM-AND-QUOTE | A quote can be created from a free inquiry in one step | feature | P0 |  | D2 |  |  |  |
| D2-CUSTOMER-TIMELINE-AND-LOST | Customer timeline, not spam, mark lost, search in the thread | feature | P0 |  | D2 |  |  |  |
| D2-DIFFERENT-SENDER-NOTICE | Mail from another address than the inquiry is marked | feature | P0 |  | D2 |  |  |  |
| D2-DRAFT-NAMES-ONLY-ASKED-PRODUCTS | Reply drafts quote only the products the buyer named, and the first inbox view is complete | feature | P0 |  | D2 |  |  |  |
| D2-INBOX-PHONE-AND-ERASED | Inbox loads on the phone, erased buyers get no reply controls | feature | P0 |  | D2 |  |  |  |
| D2-INBOX-SAYS-WHAT-IS-STORED | Inbox, studio and recovery show stored states and respect inquiry access | feature | P0 |  | D2 |  |  |  |
| D2-INQUIRY-WON-ON-ACCEPT-OR-PAID | An inquiry becomes Won when the buyer accepts the quote or the money arrives | feature | P0 |  | D2 |  |  |  |
| D2-MANUAL-INQUIRY-AND-COLLEAGUE-TRANSFER | Type in an inquiry by hand and hand an inquiry to a colleague | feature | P0 |  | D2 |  |  |  |
| D2-PHONE-STATUS-FILTER-AND-EXPORT | Phone inquiry list: filter by each stored status and lead to the export | feature | P0 |  | D2 |  |  |  |
| D2-SAVED-REPLY-SURVIVES-RELOAD | Saved inquiry replies come back after a reload and an empty reply is never sent | feature | P0 |  | D2 |  |  |  |
| D3-AI-REPLY-DRAFT | AI reply draft from confirmed facts, and replies send what is on screen | feature | P0 |  | D3 |  |  |  |
| D3-BUYER-MAIL-LANGUAGE | Unsubscribe page, outreach footer and payment mails in the buyer's language | feature | P0 |  | D3 |  |  |  |
| D3-OPS-RESUMES-PAUSED-SENDING | 运营台解除商户的代发暂停（D3-10） | feature | P0 |  | D3 |  |  |  |
| D3-QUOTE-APPROVAL-REACHES-APPROVER | Quote approval reaches whoever may approve | feature | P0 |  | E1 |  |  |  |
| D3-STUDIO-SHOWS-QUARANTINED | The studio and the inbox agree on quarantined inquiries, and the inbox can quarantine and restore | feature | P0 |  | D3 |  |  |  |
| D4-07-GOOGLE-VISION-OCR | Wire Google Cloud Vision DOCUMENT_TEXT_DETECTION for D4-07 business-card scan with strict CARD_OCR vs MANUAL provenance | feature | P0 |  | D4 |  |  |  |
| D4-CUSTOMER-AND-HOME-FIGURES-TRUE | Customer deal counts and the inquiry rate are true | feature | P0 |  | D4 |  |  |  |
| D4-CUSTOMER-MERGE | Duplicate customers can be merged | feature | P0 |  | D4 |  |  |  |
| D4-QUOTE-FROM-CUSTOMER | Start a quote from a customer, stored sources and country names on import | feature | P0 |  | D4 |  |  |  |
| D5-WEB-CHAT-REAL | Website chat stored and handled by the merchant | feature | P0 |  | D5 |  |  |  |
| D6-F7-FOLLOWUP-AND-LIST-FILE | Mark followed-up leads and read own-list files as spreadsheets write them | feature | P0 |  | D6 |  |  |  |
| DEPLOY-STACK-NO-APPS | A deploy to the test server cannot take the merchant console's port | feature | P0 |  | J4 |  |  |  |
| E1-APPROVE-WHAT-WAS-SHOWN | An approver issues only the quote version they saw | feature | P0 |  | E1 |  |  |  |
| E1-BUYER-NOTE-AND-LONG-LINES | No internal remark in the buyer's quote, and no lost text in its PDF | feature | P0 |  | E1 |  |  |  |
| E1-BUYER-NOTE-VERSION | An older buyer note no longer replaces a newer one | feature | P0 |  | E1 |  |  |  |
| E1-PDF-EMBEDDED-FONTS | Quote PDFs show Chinese text on every computer | feature | P0 |  | E1 |  |  |  |
| E1-QUOTE-AND-PAYMENT-STATES-TRUE | Quote and payment lists show the real state | feature | P0 |  | E1 |  |  |  |
| E1-QUOTE-BUYER-LANGUAGE-AND-LINK | Quotes in the buyer's language, a bank account warning and a new buyer link | feature | P0 |  | E1 |  |  |  |
| E1-QUOTE-LEGAL-SELLER-NAME | Quotes show the saved company legal name as seller | feature | P0 |  | E1 |  |  |  |
| E1-QUOTE-PRICE-WORDS | Quote prices are read back in words before they are sent | feature | P0 |  | E1 |  |  |  |
| E1-REVISE-SENT-QUOTE | Revise a sent quote under the same buyer link, with buyer messages | feature | P0 |  | E1 |  |  |  |
| E2-BUYER-SEES-RECEIVED-AND-REJECTED | Buyer quote page shows money received, still due and a rejected slip | feature | P0 |  | E2 |  |  |  |
| E2-MERCHANT-PAYOUT-ACCOUNT | Merchant bank account for bank transfer payments | feature | P0 |  | E2 |  |  |  |
| E2-PAYMENT-LINK-REFUSAL-SAYS-WHY | Payment link refusal says why; phone inquiry sources in words; cost-cap wording | feature | P0 |  | E2 |  |  |  |
| E3-BUYER-BANK-SLIP-UPLOAD | Buyers upload a bank transfer slip | feature | P0 |  | E3 |  |  |  |
| E3-BUYER-OPENS-STORED-PAYMENT-LINK | Buyers can open the merchant's stored payment link, and quotes move their inquiry to Quoted | feature | P0 |  | E3 |  |  |  |
| E3-BUYER-SLIP-STATE | Bank slip state survives a reload and covers part payments | feature | P0 |  | E3 |  |  |  |
| E3-OVERDUE-TRANSFER-PAYABLE | A late buyer can still see and pay a bank transfer | feature | P0 |  | E3 |  |  |  |
| E3-PAYMENT-PAGE-WORDS | Payment pages and mails name stages, amounts and fees correctly | feature | P0 |  | E3 |  |  |  |
| E3-PAYMENT-RECEIVED-NOTICE-AND-LINKS | Payment received: notice, buyer receipt and links to the payment record | feature | P0 |  | E3 |  |  |  |
| E3-PAYMENT-REMINDER-REALLY-SENT | Payment reminders are really e-mailed and an edited request opens | feature | P0 |  | E3 |  |  |  |
| E3-PAYMENT-REQUEST-MAIL | The buyer gets the payment request by mail | feature | P0 |  | E3 |  |  |  |
| E3-QUOTE-TO-PAYMENT-WALK | From quote to bank payment without a dead end | feature | P0 |  | E3 |  |  |  |
| E3-SELLER-NAME-RULE | One seller name for quotes, payment mails and the inquiry receipt | feature | P0 |  | E3 |  |  |  |
| E4-REQUEST-AGAIN-AFTER-RETURN | A payment returned in full can be requested again | feature | P0 |  | E4 |  |  |  |
| E4-RETURNED-MONEY-NOT-PAID | Money sent back no longer counts as paid | feature | P0 |  | E3 |  |  |  |
| F1-FIRST-REPLY-STATE-AND-PAUSED-SENDING | True buyer-receipt state on the grants workbench; paused sending named on reply send | feature | P0 |  | D3 |  |  |  |
| F5-DRAFT-AND-LEAD-REAL | Reply suggestions use real product facts and converted leads keep company, contact and owner | feature | P0 |  | F5 |  |  |  |
| F6-03-ONBOARDING-CONTENT-POLICY-V2 | Pre-select One-Click Confirm publish mode and default monthly cap 4 in onboarding wizard | fix | P0 |  | F6 |  |  |  |
| F6-CONTENT-HUB-SOURCES | Content hub keeps the sources the merchant ticked and publishes them | feature | P0 |  | F6 |  |  |  |
| F7-IMPORT-NO-ASSUMED-CONSENT | An imported outreach list is stored as not opted in unless the merchant says otherwise | feature | P0 |  | F7 |  |  |  |
| F7-OUTREACH-NEEDS-POSTAL-ADDRESS | Outreach is refused without a company postal address and landing templates claim nothing unconfirmed (F7-02, F8-02) | feature | P0 |  | F7 |  |  |  |
| F7-OUTREACH-SUBJECT-SENDER | Outreach mails have a subject the merchant sees and a real sender | feature | P0 |  | F7 |  |  |  |
| F8-CAMPAIGN-KEEPS-LIVE-CATALOG | A campaign publish works on multilingual sites and leaves live products and company details as they are | feature | P0 |  | F8 |  |  |  |
| F8-CAMPAIGN-PUBLISHES-LANDING-ONLY | Creating a campaign publishes its landing page only | feature | P0 |  | F8 |  |  |  |
| FACT-EXPIRY-USAGE-TRACKING | Show where facts are used and remind before they expire | feature | P0 |  | B2 |  |  |  |
| FIX-CHANCE-FAILING-LOCKED-TESTS | Replace three chance-failing locked tests with stronger versions (owner exception) | feature | P0 |  | J2 |  |  |  |
| FIX-CI-LOCKED-ONCE | Run each locked test once per commit and fail the final CI gate when a needed job did not succeed | feature | P0 |  | J2 |  |  |  |
| FIX-RECONCILIATION-UNPAID-SHOWN-SETTLED | Unpaid payment requests are no longer shown as settled or refundable | feature | P0 |  | E4 |  |  |  |
| FIX-SCHEDULED-REPORT-TIMERS | Run the daily analytics rollup and the Monday report on a schedule | feature | P0 |  | G4 |  |  |  |
| FIX-TRACK5-MILESTONE-WALLET-CURRENCY | Offer only planned milestones and ask for the first wallet currency | feature | P0 |  | E5 |  |  |  |
| G1-CRAWLER-VISITS-REAL | Crawler and script visits are not counted as page views | feature | P0 |  | G1 |  |  |  |
| G1-PRODUCT-VIEWS-AND-VISITORS-REAL | Product views, visitors and first reply time come from stored records | feature | P0 |  | G1 |  |  |  |
| G1-VISITOR-COUNT-REAL | Visitor counts count browsers, not pages | feature | P0 |  | G1 |  |  |  |
| G5-SEARCH-EXPORT-IMPORT-REAL | Search Console exports import completely and problems stay visible | feature | P0 |  | G5 |  |  |  |
| G6-EXPORT-AND-WEBHOOK-RETRY | Owner export holds the workspace; failed webhooks are sent again | feature | P0 |  | G6 |  |  |  |
| G6-EXPORT-API-WEBHOOK-REAL | Complete exports, full open API datasets and webhook retry | feature | P0 |  | G6 |  |  |  |
| G6-KEY-LIST-LAST-USED | Show when an API key was last used and list every active key | feature | P0 |  | G6 |  |  |  |
| G6-PUBLISH-WEBHOOK-EVERY-PATH | Every real publish sends the site.published webhook | feature | P0 |  | G6 |  |  |  |
| G6-WEBHOOK-MANAGE-AND-CONSOLE-PUBLISH | Publishing from the release page sends the webhook, and endpoints can be deleted or get a new secret | feature | P0 |  | G6 |  |  |  |
| G6-WEBHOOK-TEST-WAITS-FOR-ALL | Webhook flow test waits for every delivery before checking them | feature | P0 |  | G6 |  |  |  |
| H1-EDITOR-AI-PLACEHOLDERS-AND-FAILOVER | Send placeholders instead of personal data to the editor AI | fix | P0 |  | H1 |  |  |  |
| H2-QUOTE-APPROVAL-NOTICES | Deciders and authors are told about quote approvals | feature | P0 |  | H2-06 |  |  |  |
| I3-OPS-LIVE-CONTROLS-HONEST | Ops /trust-safety and /tenants offer only controls that write and that the role may use | feature | P0 |  | J4 |  |  |  |
| I5-BUYER-REQUEST-REACHES-MERCHANT | Buyer data requests, support answers and withdrawn notices reach the merchant | feature | P0 |  | I5 |  |  |  |
| I5-PRIVACY-REQUESTS-END-TO-END | Privacy requests from filing to export and erasure | feature | P0 |  | I5 |  |  |  |
| I8-01-SANDBOX-FEATURE-DEBIT | QA-only weekly analytics result with atomic sandbox debit | feature | P0 |  | I8 |  |  |  |
| I8-01-SANDBOX-SPLIT | Sandbox test charges stay out of the agency commission split | feature | P0 |  | I8 |  |  |  |
| I8-AGENCY-GRANT-VISIBILITY-REAL | Agency grants are visible only to the owner and admins | feature | P0 |  | I8 |  |  |  |
| J4-ADMIN-PUBLIC-ADDRESS | The merchant admin knows its own public address on the test server | feature | P0 |  | J4 |  |  |  |
| J4-DEPLOY-NAMES-FAILED-STEP | A failed deployment names the step it stopped at | feature | P0 |  | J4 |  |  |  |
| J4-OPS-ADDS-SECOND-STAFF | Ops: a platform administrator adds and deactivates staff | feature | P0 |  | J4 |  |  |  |
| J4-OPS-DAY-ONE | Staff can do the first-day setup and daily work in Ops | feature | P0 |  | J4 |  |  |  |
| J4-OPS-STORAGE-LIMIT | Staff can set a merchant's storage limit and see limit history | feature | P0 |  | J4 |  |  |  |
| J4-STAFF-AUDIT-STAFF-ONLY | Staff audit lists staff actions with names, and buttons follow roles | feature | P0 |  | J4 |  |  |  |
| J4-UPLOAD-LIMITS-MATCH | Uploads and long texts are accepted up to the stated limit | feature | P0 |  | B5 |  |  |  |
| LAUNCH-CHAIN-TWO-TENANTS | End-to-end launch chain test for two tenants | feature | P0 |  | A1 |  |  |  |
| LAUNCH-MAINLINE-SIGNUP-WALLET-MEMBERS | Auto-publish legal v2 versions on deploy, SSR finalized /signup legal links, wire /wallet/topup transfer & summary/topups contracts, and add /api/members/invites mutations (#98) | fix | P0 |  | A1 |  |  |  |
| LAUNCH-PUBLIC-ACCESS-401 | Open the deployed buyer site, merchant sign-in and signup to the public without exposing codes | fix | P0 |  | J4 |  |  |  |
| LEGAL-TEXTS-V2 | Final legal texts and one-command version publishing so signup can open | fix | P0 |  | I5 |  |  |  |
| MKT-ARTICLE-UNIQUENESS-CAMPAIGN-ROLE | Keyword-swapped copies stay drafts and campaign refusals are readable | feature | P0 |  | F8 |  |  |  |
| ONBOARDING-SOURCES-STYLE-ANALYTICS-REAL | Onboarding materials, starter pages, analytics card and weekly report settings are stored | feature | P0 |  | B1 |  |  |  |
| OPS-ALL-PAGES-LIVE-PG | All Ops pages read live data | feature | P0 |  | J4 |  |  |  |
| OPS-AUTOMATION-ENFORCEMENT-REAL | Automation pause and resume in ops really stop and start automation | feature | P0 |  | I6 |  |  |  |
| OPS-AUTOMATION-QUEUE-SLOTS-REAL | Automation control snapshot and resume endpoints enforce stored slot counts, eligibility blocks, and uncapped resume queue | fix | P0 |  | I1 |  |  |  |
| OPS-BACKUP-RESTORE-FIRST-STAFF | Test server backup and restore, first staff account, safe builds, upload scan and bot check | feature | P0 |  | J4 |  |  |  |
| OPS-BANK-TOPUP-CONFIRM-REAL | Ops staff can confirm a merchant's bank-transfer top-up | feature | P0 |  | I1 |  |  |  |
| OPS-CHARGEBACK-RBAC-ISOLATION-REAL | Chargeback cases enforces RBAC, QA tenant isolation, short case refs, and zero raw UUIDs in SSR HTML | fix | P0 |  | I2 |  |  |  |
| OPS-COMMISSIONS-DEV-STATUS | Operations commissions and system status show real data | feature | P0 |  | I8 |  |  |  |
| OPS-COMPLIANCE-CATEGORY-NAMES | Compliance registry form names the accepted data categories | feature | P0 |  | I5 |  |  |  |
| OPS-COMPLIANCE-MAP-REAL | The compliance map shows stored records only | feature | P0 |  | I2 |  |  |  |
| OPS-COMPLIANCE-NOTICE-REAL | Compliance registry and notice authority routes load persisted PostgreSQL records, enforce QA isolation, and preserve idempotent writes | fix | P0 |  | I5 |  |  |  |
| OPS-DEV-STATUS-AUTH-HEADER-REAL | Engineering status page displays signed-in staff identity and Malaysia UTC+8 timestamp | fix | P0 |  | I1 |  |  |  |
| OPS-DISPUTE-AMOUNT-CURRENCY-SCALE | Ops shows dispute amounts in the currency's own scale | feature | P0 |  | E3 |  |  |  |
| OPS-DSAR-RBAC-ISOLATION-REAL | DSAR cases snapshot aligns canWrite with DSAR_WRITE_ROLES and blocks QA-scoped cross-tenant reads | fix | P0 |  | I5 |  |  |  |
| OPS-DSAR-REAL-REQUESTS | Ops data requests work on what members actually file | feature | P0 |  | I5 |  |  |  |
| OPS-DSAR-WORKFLOW-PERSIST-NO-SAMPLE | Ops DSAR workflow persists storefront buyer forwarding and closure, redacts raw UUIDs, and removes sample fallback | fix | P0 |  | I5 |  |  |  |
| OPS-ENFORCEMENT-REMOVE-UNUSED-ROUTES | Remove the unused second enforcement write path (reverts PR 2075) | feature | P0 |  | I2 |  |  |  |
| OPS-ENFORCEMENT-SNAPSHOT-ENDPOINTS-REAL | Enforcement snapshot aligns with parser schema and persists triage, action, review, and closure endpoints | fix | P0 |  | I2 |  |  |  |
| OPS-HELP-ARTICLES-WRITE | Ops staff can write, publish and withdraw help centre articles | feature | P0 |  | A7 |  |  |  |
| OPS-HOME-SIGNOUT-REAL | Operations home counts match their queues and staff can sign out | feature | P0 |  | I1 |  |  |  |
| OPS-KYB-SECOND-REVIEW-REAL | A second staff member can confirm a company verification decision | feature | P0 |  | I2 |  |  |  |
| OPS-KYB-SHORTKEY-FILTER-REAL | KYB review routes resolve short case keys and apply queueStatus and keyword filters | fix | P0 |  | I1 |  |  |  |
| OPS-LOGIN-PROXY-TOTP-REAL | Ops login proxy uses public origin behind nginx, disables production fallback TOTP, and handles QA sessions cleanly | fix | P0 |  | I1 |  |  |  |
| OPS-NOTICE-INTAKE-REAL | Ops staff can register incoming notices and official letters | feature | P0 |  | I1 |  |  |  |
| OPS-PRICE-LIST-PUBLISH | Operations staff can create and publish price lists | feature | P0 |  | A5 |  |  |  |
| OPS-QUEUES-EXPORT-REAL | Staff audit export: a reused key with another reason or filter is refused | feature | P0 |  | I1 |  |  |  |
| OPS-QUEUES-PAGINATION-REAL | Operations home queues paginate beyond the 20-row cap across SSR, API, and workbench tables | fix | P0 |  | I1 |  |  |  |
| OPS-SECTION-ALL-LIVE-PG-REAL | All /[section] core and extended modules load stored PostgreSQL records with QA tenant scoping and zero pending placeholders | fix | P0 |  | I1 |  |  |  |
| OPS-SECTION-HONEST-CONTROLS | Ops pages show no control that saves nothing and use one case code | feature | P0 |  | I1 |  |  |  |
| OPS-SECTION-REAL-FIGURES | Operations sections show stored figures or say none is recorded | feature | P0 |  | I5 |  |  |  |
| OPS-SECTION-ZERO-PENDING-REAL | Operations sections display stored model routes, purpose costs, and signed-in extended headers without pending badges | fix | P0 |  | I1 |  |  |  |
| OPS-SESSION-KEY-DERIVED | Ops signs sessions with a key derived from the server secret | feature | P0 |  | I6 |  |  |  |
| OPS-SHORT-CODES-NO-UUID | Ops ticket and tenant pages show short codes instead of full ids | feature | P0 |  | J2 |  |  |  |
| OPS-SHORTREF-SHARED-CODE | Do not act on a merchant short code shared by two merchants | feature | P0 |  | I4 |  |  |  |
| OPS-STAFF-AUDIT-ACTIONS-EXPORT-REAL | Staff audit maps stored governance actions, paginates full CSV exports, and redacts QA tenant filters | fix | P0 |  | I3 |  |  |  |
| OPS-STAFF-AUTHENTICATOR-ENROL | Server script to enrol a staff authenticator for Ops sign-in | feature | P0 |  | I1 |  |  |  |
| OPS-TENANT-DETAIL-REDACT-SHORTREF-REAL | Ops tenant detail page resolves short codes, enforces QA tenant scope, and redacts raw UUIDs in HTML | fix | P0 |  | I1 |  |  |  |
| OPS-TENANT-DETAIL-STORED-REAL | Ops tenant page and staff audit export use only stored actions | feature | P0 |  | I1 |  |  |  |
| OPS-TENANT-DIRECTORY-360-REAL | Tenant directory and 360 inspection resolve short codes and return stored model eligibility | fix | P0 |  | I1 |  |  |  |
| OPS-TENANT-DIRECTORY-REAL | Tenant directory opens the real 360 view and shows wallet balances | feature | P0 |  | I1 |  |  |  |
| OPS-TENANT-OFFBOARD-PURGE-REAL | Tenant offboard snapshot and purge endpoints use stored PostgreSQL records | fix | P0 |  | I5 |  |  |  |
| OPS-TICKET-CHARGEBACK-ENFORCEMENT-REAL | Ops tickets, chargebacks and enforcement work on stored records | feature | P0 |  | I1 |  |  |  |
| OPS-TICKET-DETAIL-RESOLVE-REAL | Support ticket detail shows signed-in staff status and persists resolve and close transitions | fix | P0 |  | I1 |  |  |  |
| OPS-WALLET-METERING-FEES-FILTER-REAL | Wallet metering snapshot returns stored monthly third-party fee recovery, QA tenant isolation, and filters | fix | P0 |  | I4 |  |  |  |
| OPS-WALLET-NOTICE-ACTIONS-REAL | Wallet adjustments and notices in ops work on stored records | feature | P0 |  | I6 |  |  |  |
| OPS-WALLET-REFERRALS-REAL | Ops referrals and wallet-metering enforce PostgreSQL staff roles, merchant filtering, referrer payout FX versions, and live top-up sync | fix | P0 |  | I1 |  |  |  |
| POLICY-HOME-FIGURES-LOCKED-TEST | Let agents-policy accept the owner-approved locked test replacement of PR 1920 | feature | P0 |  | J4 |  |  |  |
| POLICY-THREE-LOCKED-TESTS | Let agents-policy accept the three owner-approved locked test replacements | feature | P0 |  | J2 |  |  |  |
| QA-SYNTHETIC-TENANTS-SANDBOX | Prepare two synthetic QA workspaces through the real signup | feature | P0 |  | A5 |  |  |  |
| RETEST-D22-D100-COMBINED | Seven failed retest items fixed together on top of batch 30 | feature | P0 |  | C6 |  |  |  |
| SIGNUP-LEGAL-LINKS | Signup page links the published agreements from the start | fix | P0 |  | A1 |  |  |  |
| SIGNUP-NAME-RULES | Refuse reserved, brand and look-alike workspace names at sign-up | feature | P0 |  | C8 |  |  |  |
| SITE-BUYER-QUOTE-RESPOND-REAL | Buyers can view and accept a quote, and the merchant sees it | feature | P0 |  | E1 |  |  |  |
| SITE-HEADER-FOOTER-REAL | Published header and footer use saved navigation, company name and public contacts only | feature | P0 |  | C1 |  |  |  |
| SITE-INQUIRY-RECEIPT-REAL | Buyers see a receipt after sending the site's inquiry form | feature | P0 |  | D1 |  |  |  |
| SITE-PRIVACY-REQUEST-REAL | Buyer privacy requests, cookie choice, basket and OEM forms reach the merchant | feature | P0 |  | C6 |  |  |  |
| SITE-SEO-TAGS-PUBLISH | Tags typed in SEO fields no longer block publishing | feature | P0 |  | C9 |  |  |  |
| STOREFRONT-INVOICE-VERIFY-PG | Storefront invoice verification endpoint verifies quotes from PostgreSQL edge DB with tenant isolation | fix | P0 |  | C7 |  |  |  |
| STOREFRONT-SAMPLE-HOME | The public storefront home is a labelled sample with a sign-up link | feature | P0 |  | I7 |  |  |  |
| STOREFRONT-TURNSTILE-INQUIRY-PERSIST-PG | Storefront three-step inquiry flow mounts Turnstile and edge server persists resolved site_id | fix | P0 |  | D1 |  |  |  |
| TENANT-SITE-HTTPS | Serve tenant sites over HTTPS on one-level platform addresses | fix | P0 |  | J4 |  |  |  |
| TRACK1-TRACK6-REAL-FLOW-FIXES | Track 1 + Track 6: sign-in and signup mail, manual card leads, unconnected extensions, agency revoke | fix | P0 |  | A1 |  |  |  |
| TRACK1-TRACK6-WHOLE-ITEMS | Track 1 and Track 6 whole items: public pages, signup, card scan, voice, Arabic sites, brands, agencies | feature | P0 |  | I8 |  |  |  |
| TRACK2-020-IMPORT-PREFLIGHT | Wire contact import preview to tenant-scoped dry run | fix | P0 |  |  |  |  |  |
| TRACK2-024-CONVERSION-COVERAGE | Require complete UTC-day coverage for dashboard conversion | fix | P0 |  | G1 |  |  |  |
| TRACK2-094-AUDIT-DATE-VALIDATION | Reject invalid audit event date ranges without broadening reads | fix | P0 |  |  |  |  |  |
| TRACK2-120-PAGE-META-VERSION | Wire live page metadata inventory and versioned draft save | fix | P0 |  |  |  |  |  |
| TRACK2-130-AUTOTOPUP-READBACK | Restore authoritative wallet auto-top-up readback | fix | P0 |  |  |  |  |  |
| TRACK2-138-TRANSFER-RECEIPT-AUTHORITY | Track 2 #138 authoritative manual transfer receipt and honest attachment state | fix | P0 |  | A5 |  |  |  |
| TRACK2-139-EXACT-MICROS | Track 2 #139 preserve exact wallet ledger micros and sub-cent display | fix | P0 |  | A5 |  |  |  |
| TRACK2-FIRST-FUND-AND-WALLET-TRANSFER-WIRING | Align /onboarding/first-fund (#065) transfer schema with live /api/wallet/transfers & /api/wallet/first-fund and wire /wallet/transfer (#138) SSR + transfer/budget persistence | fix | P0 |  | A5 |  |  |  |
| TRACK2-LAUNCH-SPEND-INVITE-GOVERNANCE | Close Track 2 launch blockers across #098 member invites, #136/#133 metered wallet spend, #065 first-fund, and #138 budget overrun governance | feature | P0 |  | A5 |  |  |  |
| TRACK2-TEAM-OFFBOARD-AND-INVITATIONS | Implement real DB member-offboard open-work/offboard APIs (#127) and roles-invite pending invitations/mutations (#128) | fix | P0 |  | A2 |  |  |  |
| TRACK2-TEAM-USER-ACCOUNT-TABLE | Fix team SSR queries to join real user_account table instead of nonexistent app_user | fix | P0 |  | A2 |  |  |  |
| TRACK3-COMPLIANCE-REGISTRY-LIVE | Track 3 #7 real processing registry workbench DTO and persisted readback | fix | P0 |  | I5 |  |  |  |
| TRACK3-OPS-AUDIT-TENANT-READ-CONTRACT | Fix Track 3 #16 staff audit and #17 tenant directory read contracts | fix | P0 |  |  |  |  |  |
| TRACK3-OPS-AVAILABILITY-UNKNOWN | Track 3 #14 show unmeasured availability and P0 health honestly | fix | P0 |  |  |  |  |  |
| TRACK3-OPS-DSAR-REAL-TABLE | Fix ops workbench compliance-dsar queue to query real data_subject_request table and received_at | fix | P0 |  | I5 |  |  |  |
| TRACK3-OPS-DSAR-UNCAPPED-AND-HONEST-QUEUE | Fix Ops DSAR uncapped queue counts, unmasked query_failed states, live /dsar-workflow DB snapshot, and kyb_case IN_REVIEW/NEEDS_INFO filter | fix | P0 |  | I5 |  |  |  |
| TRACK3-OPS-KYB-REAL-REVIEW | Track 3 #11 connect real case and decision readback | fix | P0 |  |  |  |  |  |
| TRACK3-QA-READONLY-SESSION | Legitimate QA access-gate and real MFA read-only Ops session | fix | P0 |  | I1 |  |  |  |
| TRACK4-F5-INTERACTIONS-REAL-FLOWS | F5 unified social inbox, editable AI reply approval, spam filter & FAQ auto-reply grant | feature | P0 |  | F5 |  |  |  |
| TRACK4-F5-REAL-FLOW-FIXES | Fix F5-02 product-aware bilingual reply draft & form UX, F5-03 CRM contact/assignee linkage, and F5-05 H6 kill-switch & YouTube DM guard | fix | P0 |  | F5 |  |  |  |
| TRACK4-F6-F8-REAL-FLOW-FIXES | Fix F6-01/06 published article storefront URLs & social links and F8-02 full UTM URLs & auto-publish | fix | P0 |  | F6 |  |  |  |
| TRACK4-F6-F8-REAL-FLOWS | F6 KB citations, dual publish modes & uniqueness + F8 campaign types & asset packs | feature | P0 |  | F6 |  |  |  |
| TRACK5-D6-F7-REAL-FLOW-FIXES | Track 5: D6 live storefront publish & Google Vision batch card scan + F7 public 1-click unsubscribe, statutory disclosures & Resend dispatch | fix | P0 |  | D6 |  |  |  |
| TRACK5-D6-F7-REAL-FLOWS | Track 5: D6 show site sync, booth QR page, batch card OCR & followups + F7 country rules & sender protection | feature | P0 |  | D6 |  |  |  |
| TRACK5-G5-G6-REAL-FLOW-FIXES | Track 5 v8 fixes: F8-03 edge pageview & UTM landing_url, G6-03 live SSRF-safe webhook dispatch & event hooks, G5-01..03 GSC/Bing CSV+JSON & catalog/404 binding | fix | P0 |  | G6 |  |  |  |
| TRACK5-G5-G6-REAL-FLOWS | Track 5: G6 5-dataset exports, Nginx-safe read-only Open API v1, webhook events & G5 indexing diagnostics | feature | P0 |  | G6 |  |  |  |
| TURNSTILE-LIVE-INQUIRIES | Accept buyer inquiries with a live Turnstile check | fix | P0 |  | D1 |  |  |  |
| UI-DATE-PICKER-AND-DROP-AREA | Date picker and direct upload use maintained libraries | feature | P0 |  | C1 |  |  |  |
| UI-DATE-PICKER-IN-DRAWER | Arrow keys work when the date picker opens in a drawer | feature | P0 |  | E1 |  |  |  |
| UI-OTP | One-time code fields accept paste and phone autofill | feature | P0 |  | A1 |  |  |  |
| UI-RECENT-VISITS-PER-WORKSPACE | Recent visits in the command menu and pickers on Radix Popover | feature | P0 |  | C1 |  |  |  |
| UI-TABLES-SORTING | Table sorting on TanStack Table | feature | P0 |  | C1 |  |  |  |
| UI-TOAST-AND-COMMAND-LIBRARIES | Use sonner for notices and cmdk for the command menu | feature | P0 |  | A6 |  |  |  |
| WALLET-SANDBOX-TOPUP | Wallet top-up through a clearly labelled sandbox payment, off by default | feature | P0 |  | A5 |  |  |  |
| WALLET-USAGE-LEDGER | Usage ledger page loads the workspace's real wallet data | feature | P0 |  | A5 |  |  |  |
| WALLET-ZERO-DECIMAL-AMOUNTS | Currencies without decimals show correct amounts | feature | P0 |  | A5 |  |  |  |
| WAVE13-BRAND-PROFILE-PATCH-500 | Export PATCH directly on /api/company/profile to eliminate Next.js 16 standalone body-rewrite 500 | fix | P0 |  | B3 |  |  |  |
| WWW-CLAIMS-MATCH-PRODUCT | The public website describes only what the product does today | feature | P0 |  | I7 |  |  |  |
| WWW-HELP-CLAIMS-TRUE | Help and status pages describe only what the product does today | feature | P0 |  | I7 |  |  |  |
| WWW-HELP-GUIDE-LINKS-REAL | The help page links to its three guides | feature | P0 |  | I7 |  |  |  |
| WWW-JOIN-CODE-CHECK | The join page checks codes before sign-up and keeps them | feature | P0 |  | I7 |  |  |  |
| WWW-JOIN-SIGNUP-LANDS | Signup from the join page keeps its language and opens the new workspace | feature | P0 |  | I7 |  |  |  |
| WWW-LEGAL-NOT-FOUND-REAL | Unknown legal pages answer 404 | feature | P0 |  | I7 |  |  |  |
| WWW-QUICK-ACTION-NO-FALSE-SUCCESS | A quick link never reports an action that did not happen | feature | P0 |  | I7 |  |  |  |
| WWW-TEMPLATE-REAL-PREVIEWS | Public template pages show real site screenshots and pages drop promises the product does not keep | feature | P0 |  | I7 |  |  |  |
| WWW-TEMPLATE-SIGNUP-PATH | Template pages lead to sign-up with the industry chosen | feature | P0 |  | I7 |  |  |  |
| WWW-TRUE-SITE-CLAIMS | Public website claims match what the product does | feature | P0 |  | I7 |  |  |  |
| A1-SIGN-IN-PAUSE-JUDGED-ONCE | Judge and record sign-in attempts in one step and store the pause | fix | P1 |  | A1 |  |  |  |
| A1-SIGNUP-INDUSTRY-AND-AGREEMENTS | Carry the company name through website sign-up and explain changed agreements | fix | P1 |  | A1-03 |  |  |  |
| A1-SIGNUP-KEEPS-PICKED-TEMPLATE | Keep the industry template picked on the public site through login and sign-up | fix | P1 |  | A1 |  |  |  |
| A2-MEMBER-ROLE-CHANGE | Let owners and admins change an existing member's role | fix | P1 |  | A2-01 |  |  |  |
| A6-QUIET-HOURS-ZONE-AND-HELD-MAIL-STATUS | Quiet hours follow the member's time zone and held mail says so | fix | P1 |  | A6-04 |  |  |  |
| A7-OPS-TICKET-LIST-AND-QUEUE-LINKS | List all support tickets and open each queue row in Ops | fix | P1 |  | A7-02 |  |  |  |
| A7-PUBLIC-HELP-ARTICLES | Show published Ops help articles in the public help center | fix | P1 |  | A7-01 |  |  |  |
| ADM-ANALYTICS-WEEKLY-APPROVALS-SUMMARY | Fix UB3 D-19 pageviews live+rollup merge, D-83 weekly report human member selection, D-59 approvals pause scope copy, and D-84 summary cards count parity & filtered queue panel | feature | P1 |  |  |  |  |  |
| ADM-AUTH-KYB-ROLES-ACTION-LINKS | Fix English login/recovery CJK, verified pending-MFA banner gate, KYB dual-page sync, canonical role labels, and honest action-link copy | feature | P1 |  | A1 |  |  |  |
| ADM-BRAND-PAGES-PREVIEW-SEO-REDIRECTS | 修复品牌预览与线上快照对比、页面菜单真实页面清单、分享预览顶栏标志、SEO 站点级禁收状态及重定向 UTM 参数保留（D-37/D-64/D-66/D-39/D-40） | feature | P1 |  | C3 |  |  |  |
| ADM-DEALS-MOBILE-TRACK6-CONNECTORS | UB-3 Wave 3 lane1: D-33 open deals buyer/company, D-63 mobile funnel consistency, D-60 mobile quote buyer, D-62 mobile contact companies, D-98 white-label & D-106 outside connectors | fix | P1 |  | admin |  |  |  |
| ADM-PRODUCTS-FACTS-INBOX-CHATWOOT-HELP | Permanent product deletion, packaging/MOQ persistence, Verify Later fact persistence, SSR inquiry inbox hydration, honest Chatwoot live-chat connection readiness, and Help Center guides + TKT reference lookup | feature | P1 |  | B4 |  |  |  |
| ADM-RETEST-D44-CANONICAL-ROLES | Unify canonical role codes and bilingual display names across /settings/members-audit and /team/roles-invite (D-44) | fix | P1 |  | A2 |  |  |  |
| ADM-RETEST-D50-D48-COPY | Update D-50 routing-prefs and D-48 cost-cap bilingual copy to reflect enforced per-task caps and persisted hold policies | fix | P1 |  | A5 |  |  |  |
| ADM-SITE-PREVIEW-MOBILE-ROLLBACK-TEMPLATES | Fix merchant editor preview, simple mobile block hide/unhide, release visual rollback, and template suite draft materialization | fix | P1 |  | C3 |  |  |  |
| ADM-WALLET-BUDGETS-COSTCAP-REFUND-SLIP | Enforce AI category budgets (D-50), persist PostgreSQL cost-cap thresholds & holds (D-48), align wallet refundable balance (D-15), and wire real transfer-slip file upload (D-49) | fix | P1 |  | A5 |  |  |  |
| ADM-WALLET-DOMAIN-HONESTY | Fix wallet budget/transfer/unopened currency honesty (#131/#137/#138/#139) and show platform subdomain on /site/domains (#117) | fix | P1 |  | A5 |  |  |  |
| B1-EVERY-SOURCE-FILE-SHOWS-ITS-STATE | Show every uploaded file with its real state and refuse disguised files | fix | P1 |  | B1-12 |  |  |  |
| B1-UPLOADED-FILES-CHECKED | Reopen misnamed files, keep refused pictures out of brand logos and say when the scan refused a file | fix | P1 |  | B1 |  |  |  |
| B2-FACT-EVIDENCE-BEFORE-CONFIRM | Require an evidence file and number before origin and certificate facts are confirmed | fix | P1 |  | B2 |  |  |  |
| B2-FACT-TYPES-AND-SKIPPED-FACTS | Keep fact value types and skipped facts in the fact ledger | fix | P1 |  | B2 |  |  |  |
| B3-BRAND-SITES-FOLLOW-RELEASES | Update brand sites when a release is published or rolled back | fix | P1 |  | B3-09 |  |  |  |
| B3-BRAND-SITES-REFRESH-REPORTS-FAILURES | Refresh brand sites in the workspace of the release and name failures | fix | P1 |  | B3-09 |  |  |  |
| B3-PUBLIC-BRAND-NAME-ON-SITE | Show the public brand name on the published site | fix | P1 |  | B3-01 |  |  |  |
| B5-ASSET-RETRY-FOLDER-AND-FULL-LIST | Keep the folder on upload retry and show libraries over 200 files | fix | P1 |  | B5-07 |  |  |  |
| C1-BLOCKS-FILLED-AND-HIDDEN-FIGURES | Fill product and certificate blocks and keep hidden company figures off published sites | fix | P1 |  | C1-02 |  |  |  |
| C10-DEFAULT-LEGAL-PAGES | Default legal pages name the company and link to the data request form | fix | P1 |  | C10 |  |  |  |
| C5-THIRD-LANGUAGE-KEPT-AND-ARABIC-STATUS | Keep the third site language and mark outdated Arabic pages | fix | P1 |  | C5-01 |  |  |  |
| D1-PG-INQUIRY-RATELIMIT-G1-UV | Enforce proxy-aware IP rate limiting on PG inquiry path and fix G1-02 unique-visitors API today/pageview accounting | fix | P1 |  | D1 |  |  |  |
| D3-MAIL-BOUNCE-AND-COMPLAINT-EVENTS | Record bounces and complaints of platform mail and pause over the rate | fix | P1 |  | D3 |  |  |  |
| D4-07-SINGLE-USE-OCR | Consume single-use photo OCR receipt atomically with contact save | fix | P1 |  | D4 |  |  |  |
| E3-DEPOSIT-BALANCE-AND-ORDER-CANCEL | Request a deposit and balance, cancel an order, show the tax note | fix | P1 |  | E3-01 |  |  |  |
| F5-RULE-KEYWORDS-AND-REVOKED-REPLIES | Match rule keywords with Chinese separators and withdraw undelivered auto-replies | fix | P1 |  | F5-05 |  |  |  |
| G4-MONDAY-REPORT-COMPLETE-AND-BY-ROLE | Complete the Monday report and show each recipient their own figures | fix | P1 |  | G4-03 |  |  |  |
| G6-01-FULL-CSV | G6-01 complete deterministic merchant CSV export | fix | P1 |  |  |  |  |  |
| G6-F7-PAYMENT-EVENT-AND-CONTACT-IMPORT | Send the payment event for bank slips and read import files by their titles | fix | P1 |  | G6 |  |  |  |
| H1-12-MODEL-RESET | Let a merchant go back to the platform's standard model | fix | P1 |  | H1-12 |  |  |  |
| H1-MORE-CONTACT-SPELLINGS-MASKED | Replace more spellings of contact data in AI requests | fix | P1 |  | H1 |  |  |  |
| H5-ARTICLE-AND-AUTO-REPLY-CLAIM-CHECK | Check claims and links in articles and automatic replies | fix | P1 |  | H5 |  |  |  |
| H6-STOP-SWITCH-BY-ROLE | Show the automation stop switch only to roles that can use it | fix | P1 |  | H6-04 |  |  |  |
| I3-AUDIT-EXPORT-COMPLETE-AND-OPS-SEARCH | Export every audit entry, log sign-in protection changes and search all Ops rows | fix | P1 |  | I3 |  |  |  |
| I7-SECURITY-TXT-PUBLIC-ADDRESS | security.txt names the public address behind the proxy | fix | P1 |  | I7 |  |  |  |
| I8-AGENCY-REINVITE-AFTER-REVOKE | Let a revoked agency invite again and align the Ops commission figures | fix | P1 |  | I8-04 |  |  |  |
| OPS-SERVER-TIMERS-CERTS | Server timers for scheduled publishing, verification file retention and merchant domain certificates | feature | P1 |  | J4 |  |  |  |
| XR-A3-MARKETS-CHECKPOINT-PG | 独立交叉评审 A3-MARKETS-CHECKPOINT-PG（PR #1152） | review | P1 |  | A3 |  |  |  |
| XR-ADM-SETTINGS-COMPANY-NUMBERS | 独立交叉评审 ADM-SETTINGS-COMPANY-NUMBERS（PR #1233） | review | P1 |  | B3 |  |  |  |
| XR-ADM-SUPPORT-TICKET-PROGRESS | 独立交叉评审 ADM-SUPPORT-TICKET-PROGRESS（PR #1231） | review | P1 |  | A7 |  |  |  |
| XR-C3-PREVIEW-SITE-LOCALES | 独立交叉评审 C3-PREVIEW-SITE-LOCALES（PR #1232） | review | P1 |  | C3 |  |  |  |
| A3-PREVIEW-SAVED-STYLE | Open the style preview with the saved style and correct template claims | fix | P2 |  | A3-09 |  |  |  |
| A6-INQUIRY-FIRST-NOTIFIED-AT-PG | Backfill and maintain inquiry.first_notified_at when inquiry notification_delivery reaches SENT | fix | P2 |  | A6 |  |  |  |
| A7-HELP-CENTER-REACHABLE | Make the help center and self-check reachable and show guide pictures | fix | P2 |  | A7-01 |  |  |  |
| B6-B7-ATTRIBUTE-NAMES-AND-STANDARD-TERMS | Publish attribute names and manage standard translations | fix | P2 |  | B6-07 |  |  |  |
| F2-DRAFT-FORM-KEPT-AND-DEFAULTS | Keep the post being written when another draft is withdrawn and show default frequencies | fix | P2 |  | F2-04 |  |  |  |
| F2-PLAN-FOCUS-PRODUCTS | Choose the focus products of the posting plan | fix | P2 |  | F2 |  |  |  |
| F6-F8-ARTICLE-FORMAT-AND-CAMPAIGN-FIGURES | Publish formatted articles and count each campaign on its own | fix | P2 |  | F6-01 |  |  |  |
| I1-PACK-LIST-SHOWS-PUBLISHED-VERSION | Show the published version of each industry pack and give it to new merchants | fix | P2 |  | I1 |  |  |  |
| OPS-LIVE-APPEALS-NOTICES-OFFBOARDING | Replace /appeals, /notices, and /offboarding OpsStatementPage placeholders with live PostgreSQL SSR & APIs | fix | P2 |  | I1 |  |  |  |
| OPS-TENANT-DIRECTORY-SSR-LIVE | Hydrate Ops /tenant-directory SSR overview and tenant rows from PostgreSQL instead of placeholder state | fix | P2 |  | I2 |  |  |  |

## 等待依赖（pending）· 4

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| A5-PUBLIC-PRICE-LIST-FOLLOWUP | Public price list shows the provider list price and leaves out the self-published tariff | feature | P0 | A5-PUBLISHED-PRICE-LIST | A5 |  |  |  |
| C3-DEAD-VARIANTS | Block styles, related products and category columns that changed nothing now work | feature | P0 | C3-CANVAS-REAL-LOOK | M-C3 |  |  |  |
| C3-EDITOR-COMBINATIONS | Save a combination of blocks and use it on other pages | feature | P0 | C3-EDITOR-FIELD-ID | M-C3 |  |  |  |
| TRACK2-MIGRATION-1150-RENUMBER | Renumber unapplied A2 offboard migration from 1080 to 1150 (> 1140) to unblock live deploy.yml | fix | P0 | TRACK2-TEAM-OFFBOARD-AND-INVITATIONS | A2 |  |  |  |

## 已完成（completed）· 1799

| ID | 标题 | 类型 | 优先级 | 依赖 | 模块 | 认领者 | 证据 | 检查点 |
|---|---|---|---|---|---|---|---|---|
| A1-HOME-FACT-REENTRY-DOT5 | 锁定商户重登后从首页待办找回跨批次待同步草稿（主线已合入交付（commit 5cc967027）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A1 |  | TR-000462 | CP-000388 |
| A1-PROVISION-OWNER-RETRY-DOT5 | 验收开户合成事务中断后重试与店主状态回读（主线已合入交付（commit c86d131d8）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A1 |  | TR-000463 | CP-000388 |
| A1-TERMS-VERSION-RECEIPT-PG-DOT5 | 锁定工作区协议版本更新后的历史回执与重读（主线已合入交付（commit 577a6eda8）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A1 |  | TR-000464 | CP-000388 |
| A2-COMPANY-FIGURES-INTAKE-DOT5 | 核验已确认员工人数在设置页仍显示空白（主线已合入交付（commit 60bf13399）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-30 | A2 |  | TR-000466 | CP-000388 |
| A2-DELEGATED-FACT-RPC-DOT5 | 锁定管理员代邀编辑后的商品事实协作与操作归属（主线已合入交付（commit 8d30c6bc9）） | review | P1 | PKG-04、PKG-08、PKG-15、PKG-27 | A2 |  | TR-000467 | CP-000388 |
| A2-DUAL-INVITE-ROLE-DOT5 | 锁定同一协作者在两店独立受邀时的岗位与原邀请归属（主线已合入交付（commit 78a6d0ccd）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-04、PKG-18 | A2 |  | TR-000468 | CP-000388 |
| A2-INVITE-SEAT-RETRY-DOT5 | 锁定团队末位名额占满后的原邀请恢复与审计（主线已合入交付（commit 3179ca73c）） | review | P1 | PKG-04、PKG-13、PKG-15、PKG-27 | A2 |  | TR-000469 | CP-000388 |
| A2-MEMBER-INVITE-ISSUE-PG | 由获授权的商户成员在 PostgreSQL 签发普通邮箱邀请（Dot2）（主线已合入交付（commit e2e283144）） | feature | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-04、PKG-18 | A2 |  | TR-000470 | CP-000388 |
| A2-MEMBER-TENANT-STATE-PG | A2：在已认证的成员事务内只读核对当前租户生命周期（主线已合入交付（commit 789f24689）） | feature | P2 | FRZ-03、FRZ-04、PKG-18 | A2 |  | TR-000471 | CP-000388 |
| A2-OWNER-PROFILE-PUBLISH-DOT5 | 锁定工作区交接后新店主确认公司人数到买家页的独立切换（主线已合入交付（commit 2977f7188）） | review | P1 | PKG-04、PKG-08、PKG-25 | A2 |  | TR-000472 | CP-000388 |
| A2-OWNERSHIP-HANDOFF-AUDIT-DOT5 | 锁定工作区所有权正常交割与审计记录（主线已合入交付（commit 700df3348）） | review | P1 | PKG-04、PKG-12、PKG-13 | A2 |  | TR-000473 | CP-000388 |
| A2-REINVITE-SALES-INBOX-DOT5 | 锁定七天后重邀业务员、跨工作区切换与分单回读（主线已合入交付（commit 100de3546）） | review | P1 | PKG-04、PKG-10、PKG-13、PKG-15、PKG-27 | A2 |  | TR-000474 | CP-000388 |
| A2-STORY-TEAM-RETURN-DOT5 | 锁定入驻团队多语故事确认后换成员回读与审计归属（主线已合入交付（commit 5c90ae908）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A2 |  | TR-000475 | CP-000388 |
| A2-TERMS-DRAFT-HANDOFF-DOT5 | 锁定团队贸易术语草稿遇同事先保存后的重读与接续（主线已合入交付（commit 32458ca98）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A2 |  | TR-000476 | CP-000388 |
| A2-VIEWER-LOGO-REFRESH-DOT5 | 锁定只读成员从公司与品牌设置回读店主换标及取消选择（主线已合入交付（commit b34944ce0）） | review | P1 | FRZ-04、FRZ-09、PKG-34 | A2 |  | TR-000477 | CP-000388 |
| A2-WORKSPACE-ROSTER-RPC-DOT5 | 锁定成员邀请和移除后的实际工作区清单（主线已合入交付（commit bbada763f）） | review | P1 | PKG-04、PKG-13、PKG-15、PKG-27 | A2 |  | TR-000478 | CP-000388 |
| A3-CHURN-LATE-WINDOW-DEDUPE | A3-12 首次评估已到 72 小时的向导提醒去重（主线已合入交付（lock .eng/test-locks/a3-churn-late-window-dedupe-tests.json）） | fix | P2 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-19 | A3 |  | TR-000479 | CP-000388 |
| A3-CHURN-PUBLISH-CUTOFF-DOT5 | A3 发布或退订后的两次向导提醒资格独立验收（主线已合入交付（commit 73d71bc82）） | review | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-19 | A3 |  | TR-000480 | CP-000388 |
| A3-FIRST-ROLLBACK-WIZARD | 首发冒烟回滚后，向导不再记为已发布并保留提醒资格（主线已合入交付（commit 943dd8a3a）） | fix | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16、PKG-19、PKG-25、PKG-31 | A3 |  | TR-000481 | CP-000388 |
| A3-FIRST-STEP-INTAKE-DOT5 | 核对开通向导首步持久化断点并登记行业确认（主线已合入交付（commit 1a37c8705）） | review | P1 | FRZ-04、FRZ-09、PKG-13、PKG-18 | A3 |  | TR-000482 | CP-000388 |
| A3-FOLLOWUP-ATTRIBUTE-RETURN-DOT5 | 锁定完成向导后从产品待办补录双语规格并返回（主线已合入交付（commit fa88ed4fe）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-01、PKG-18、PKG-30 | A3 |  | TR-000483 | CP-000388 |
| A3-INDUSTRY-CHECKPOINT-PG | 确认行业和业务类型后续做目标市场（主线已合入交付（commit a1d94bf59）） | feature | P1 | FRZ-04、FRZ-09、PKG-01、PKG-18 | A3 |  | TR-000484 | CP-000388 |
| A3-INDUSTRY-CONFIRM-HTTP | 商户经后台提交行业和业务类型并从目标市场续做（主线已合入交付（commit 1318479ab）） | feature | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  | TR-000485 | CP-000388 |
| A3-INDUSTRY-CONFIRM-HTTP-INTAKE-DOT5 | 复核向导行业确认的 HTTP 断点并登记后台适配（主线已合入交付（commit c839b06aa）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  | TR-000486 | CP-000388 |
| A3-MARKETS-CHECKPOINT-PG | Dot2：持久化目标市场与站点语言并续做上传资料（主线已合入交付（commit 6a1d3984b）） | feature | P1 | FRZ-04、FRZ-09、PKG-01、PKG-18 | A3 |  | TR-000487 | CP-000388 |
| A3-MARKETS-INTAKE-DOT5 | 核验确认行业后目标市场和站点语言没有可续做的服务端断点（主线已合入交付（commit 1debb63be）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-34 | A3 |  | TR-000488 | CP-000388 |
| A3-ONBOARDING-START-RESUME | 商户开通向导的数据库开始与续读（PR #160 补登）（主线已合入交付（commit efb3b7bdf）） | feature | P2 |  | A3 |  | TR-000489 | CP-000388 |
| A3-PACK-UPGRADE-READBACK-DOT5 | 锁定向导首次选择行业后再次打开与升级差异同版（主线已合入交付（commit ebb1caaff）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  | TR-000490 | CP-000388 |
| A3-PROGRESS-RECEIPT-RETRY-DOT5 | 锁定商户向导首次进度回执丢失后的双语续读（主线已合入交付（commit 00efb2003）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A3 |  | TR-000491 | CP-000388 |
| A3-READINESS-CONTACT-VALUE | 开通向导只将已填写的联系方式计入最低资料（PR #272 补登）（主线已合入交付（commit ba4c21482）） | feature | P2 |  | A3 |  | TR-000492 | CP-000388 |
| A3-RPC-CONTACT-EXPIRY-ACCEPT-DOT5 | 独立验收：商户续做保留进度，联系方式过期后重新核验（主线已合入交付（commit 80d5db564）） | review | P1 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-15 | A3 |  | TR-000493 | CP-000388 |
| A3-SAMPLE-PREVIEW-CLEAR-DOT5 | 锁定重新打开向导与独立清除示例预览（主线已合入交付（commit 46b4c1ab7）） | review | P1 | PKG-04、PKG-13、PKG-15 | A3 |  | TR-000494 | CP-000388 |
| A3-TEAM-RESUME-RPC-DOT5 | 锁定业主与受邀编辑接力续做向导及逐步操作记录（主线已合入交付（commit 49ed1bee9）） | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15 | A3 |  | TR-000495 | CP-000388 |
| A3-WIZARD-BOOT-RETRY-DOT5 | 锁定开店向导首次进入失败后的重试与换会话恢复（主线已合入交付（commit b7ac6f60a）） | review | P1 | FRZ-04、FRZ-09 | A3 |  | TR-000496 | CP-000388 |
| A3-WIZARD-FIRST-RELEASE-DOT5 | 锁定两个向导分时续做后首发版本与买家页一致（主线已合入交付（commit d705f9f64）） | review | P1 | PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | A3 |  | TR-000497 | CP-000388 |
| A3-WIZARD-QUIET-RESUME-DOT5 | 锁定通知设置后本人免打扰与团队向导断点分别恢复（主线已合入交付（commit fd0e83c4d）） | review | P1 | FRZ-04、PKG-18、PKG-34 | A3 |  | TR-000498 | CP-000388 |
| A4-KYB-APPEAL-REPLAY-DOT5 | 锁定企业补件申诉各阶段的正常重放（主线已合入交付（commit cf479da31）） | review | P1 | FRZ-05、PKG-03、PKG-04 | A4 |  | TR-000499 | CP-000388 |
| A4-KYB-CASE-STATUS-READ | 企业所有者验证进度查询（PR #195 补登）（主线已合入交付（commit b2bfa5fe8）） | feature | P2 |  | A4 |  | TR-000500 | CP-000388 |
| A4-KYB-COUNTRY-CODE-SHAPE | A4-05 企业验证提交前统一核对注册国、受益人国籍与常住地的国家代码格式（主线已合入交付（commit 68119db99）） | fix | P2 | FRZ-05、PKG-03、PKG-04 | A4 |  | TR-000501 | CP-000388 |
| A4-KYB-INBOX-RECEIPT-DOT5 | 锁定企业补件状态与双语站内消息已读回执相互独立（主线已合入交付（commit f206a2271）） | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | A4 |  | TR-000502 | CP-000388 |
| A4-KYB-RETENTION-CALENDAR-DATE | A4-11 企业验证提交前拒绝证明文件保留截止的不存在日期（主线已合入交付（lock .eng/test-locks/a4-kyb-retention-calendar-date-tests.json）） | fix | P2 | FRZ-05、PKG-03、PKG-04 | A4 |  | TR-000503 | CP-000388 |
| A4-KYB-REVIEW-STATUS-DOT5 | 锁定企业复核轮次到商户状态回读（主线已合入交付（commit 172d13a55）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | A4 |  | TR-000504 | CP-000388 |
| A4-KYB-SETTINGS-INTAKE-DOT5 | 核对企业验证已通过但设置仍显示未提交（主线已合入交付（commit 788a6c946）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18 | A4 |  | TR-000505 | CP-000388 |
| A4-KYB-UBO-EXACT-TOTAL | A4-05 企业验证按十进制精确核对最终受益人持股总额（主线已合入交付（commit 8f6fddc91）） | fix | P2 | FRZ-05、PKG-03、PKG-04 | A4 |  | TR-000506 | CP-000388 |
| A4-T1-DOMAIN-HANDOFF-DOT5 | 锁定企业复核通过后原商户会话开启自有域名申请（主线已合入交付（commit 8e49416b1）） | review | P1 | PKG-04、PKG-09、PKG-13、PKG-15、PKG-27 | A4 |  | TR-000507 | CP-000388 |
| A4-TRUST-REBUILD-WORKER-DOT5 | 锁定企业核验升级后重发站点的收录指令切换（主线已合入交付（commit 66c312f34）） | review | P1 | FRZ-05、PKG-04、PKG-09、PKG-13、PKG-14、PKG-31 | A4 |  | TR-000508 | CP-000388 |
| A5-ASSET-UNLINK-USAGE-PG-DOT5 | 锁定共享商品图解除关联与清理后商户用量页的差异（主线已合入交付（commit f2889ad89）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A5 |  | TR-000509 | CP-000388 |
| A5-ASSET-USAGE-ROUNDTRIP-DOT5 | 锁定素材元数据写入到后台用量汇总（主线已合入交付（commit 6ce7f6167）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A5 |  | TR-000510 | CP-000388 |
| A5-DISPUTE-SNAPSHOT-RPC-DOT5 | 锁定有在途预留时同工单冲正重放与商户可用余额（主线已合入交付（commit dfc5c5045）） | review | P1 | PKG-05、PKG-15、PKG-25 | A5 |  | TR-000511 | CP-000388 |
| A5-HOLD-BUDGET-RETURN-DOT5 | 锁定在途冻结、取消与按实结算后的可用预算（主线已合入交付（commit 6f1e7b544）） | review | P1 | FRZ-05、PKG-03、PKG-05 | A5 |  | TR-000512 | CP-000388 |
| A5-INVOICE-HISTORY-INTAKE-DOT5 | 核对已有票据引用时商户历史表仍显示空白（主线已合入交付（commit 538b51032）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18 | A5 |  | TR-000513 | CP-000388 |
| A5-INVOICE-REF-READ-PG | Dot2：只读列出本店已有票据引用（主线已合入交付（commit 12d081181）） | feature | P1 | FRZ-04、PKG-18 | A5 |  | TR-000514 | CP-000388 |
| A5-ZERO-INBOX-RPC-DOT5 | 锁定未充值商户手工改站前后可持续收取原文询盘（主线已合入交付（commit 8c0d7a42b）） | review | P1 | PKG-05、PKG-10、PKG-14、PKG-15、PKG-25 | A5 |  | TR-000515 | CP-000388 |
| A6-13 | 持久化 Telegram 渠道绑定，换绑后重新验证（PR #175 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | A6 |  | TR-001755 | CP-000389 |
| A6-ALL-CHANNELS-FAILED-OPS-ALERT | 全渠道失败通知接入运营告警与恢复（主线已合入交付（commit 68c730a70）） | feature | P1 | FRZ-04、PKG-15、PKG-18、PKG-34 | A6 |  | TR-000516 | CP-000388 |
| A6-ALL-FAILED-COUNT-PG | 按租户只读统计全部渠道均失败的通知（PR #303 补登）（主线已合入交付（commit 8f832bcc1）） | feature | P2 |  | A6 |  | TR-000517 | CP-000388 |
| A6-CHANNEL-CHAIN-UNIQUE | 单次通知不重复尝试同一渠道（PR #225 补登）（主线已合入交付（commit 9a276b82a）） | feature | P2 |  | A6 |  | TR-000518 | CP-000388 |
| A6-COALESCE-WINDOW-BOUNDARY | 通知摘要仅合并同一时间窗内的通知（主线已合入交付（commit f88efbaa2）） | feature | P2 |  | A6 |  | TR-000519 | CP-000388 |
| A6-D1-MERCHANT-NOTIFICATION-RECEIPT | 确认询盘通知成功与计费语义（PR #236 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | A6 |  | TR-001756 | CP-000389 |
| A6-DELIVERY-STATUS-PG | 读取本人通知的分渠道送达状态（PR #135 补登）（主线已合入交付（commit 73d30909e）） | feature | P2 |  | A6 |  | TR-000520 | CP-000388 |
| A6-DEVICE-RECEIPT-RETENTION-DOT5 | 锁定停用推送设备后原通知和备用邮件的回执历史（主线已合入交付（commit bdd0a9875）） | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | A6 |  | TR-000521 | CP-000388 |
| A6-DIGEST-ROUTING-ISOLATION-QA | 锁定同一成员跨租户询盘摘要的静默、撤销外发与推送回退隔离（主线已合入交付（commit eba3b76ab）） | feature | P1 |  | A6 |  | TR-000522 | CP-000388 |
| A6-DND-MINUTE-DISPATCH | 通知派送按收件人本地分钟执行免打扰（PR #311 补登）（主线已合入交付（commit 198f22254）） | feature | P2 |  | A6 |  | TR-000523 | CP-000388 |
| A6-DUAL-PUSH-READ-DOT5 | 锁定发布通知双设备分批送达与站内已读互不干扰（主线已合入交付（commit 9f2280165）） | review | P1 | FRZ-04、PKG-18、PKG-34 | A6 |  | TR-000524 | CP-000388 |
| A6-EFFECTIVE-PREF-PG | 读取商户生效通知偏好（PostgreSQL）（主线已合入交付（commit ae023edf5）） | feature | P2 |  | A6 |  | TR-000525 | CP-000388 |
| A6-EFFECTIVE-PREF-READ-API | 商户按事件读取本人有效通知偏好（PR #270 补登）（主线已合入交付（lock .eng/test-locks/a6-effective-pref-read-api-tests.json）） | feature | P2 |  | A6 |  | TR-000526 | CP-000388 |
| A6-ESCALATION-FORM-PG-DOT5 | 锁定询盘提醒表单保存成功但回执丢失时只读恢复（主线已合入交付（commit f81f43e71）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A6 |  | TR-000527 | CP-000388 |
| A6-ESCALATION-TEAM-REBASE-DOT5 | 锁定店主与管理员分改询盘提醒和升级分钟后的重读接续（主线已合入交付（commit b18229966）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A6 |  | TR-000528 | CP-000388 |
| A6-FAILED-COUNT-ACCEPT-DOT5 | 锁定 A6 全渠道失败计数的独立验收（主线已合入交付（commit afee1440f）） | fix | P2 |  | A6 |  | TR-000529 | CP-000388 |
| A6-FAILURE-ALERT-INTAKE-DOT5 | 核对全渠道失败计数与运营告警缺口并登记后续（主线已合入交付（commit 631b20211）） | review | P1 | FRZ-04、PKG-18、PKG-34 | A6 |  | TR-000530 | CP-000388 |
| A6-INBOX-EVENT-INTAKE-DOT5 | 核对站内消息中网站发布成功与失败为何都只显示通知（主线已合入交付（commit b10a9fd7d）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-34 | A6 |  | TR-000531 | CP-000388 |
| A6-INBOX-EVENT-KIND-PG | Dot2：站内消息入库可显式保留可通知事件类型（主线已合入交付（commit a2428d266）） | feature | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A6 |  | TR-000532 | CP-000388 |
| A6-INBOX-HTTP-REPLAY-DOT5 | 锁定站内信已读后重投仍只留一条且不复亮（主线已合入交付（commit 046433bdb）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A6 |  | TR-000533 | CP-000388 |
| A6-INBOX-MARK-READ | 记录成员首次阅读通知（PR #152 补登）（主线已合入交付（commit 51aaecf5b）） | feature | P2 |  | A6 |  | TR-000534 | CP-000388 |
| A6-INBOX-READ | 商户站内通知的持久化只读接口（PR #120 补登）（主线已合入交付（commit 3d85719c3）） | feature | P2 |  | A6 |  | TR-000535 | CP-000388 |
| A6-INBOX-UNREAD-INDICATOR | 判断当前成员是否有未读站内通知（PR #253 补登）（主线已合入交付（commit 0680a36d0）） | feature | P2 |  | A6 |  | TR-000536 | CP-000388 |
| A6-INBOX-WINDOW-ACK-DOT5 | 锁定站内信滑出最近五十条后的延迟已读与未读点（主线已合入交付（commit 2d7b7062a）） | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | A6 |  | TR-000537 | CP-000388 |
| A6-INQUIRY-CLOCK-SPLIT-DOT5 | 锁定商户调整提醒和升级时限不改首响逾期数（主线已合入交付（commit 78ed414a7）） | review | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A6 |  | TR-000538 | CP-000388 |
| A6-INQUIRY-ESCALATION-READ-PG | 商户读取本租户生效的询盘未读提醒和未处理升级分钟数（主线已合入交付（lock .eng/test-locks/a6-inquiry-escalation-read-pg-tests.json）） | feature | P2 | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | A6 |  | TR-000539 | CP-000388 |
| A6-INQUIRY-ESCALATION-THRESHOLDS-PG | 保存租户询盘提醒与升级时限（PR #267 补登）（主线已合入交付（commit d4a064084）） | feature | P2 |  | A6 |  | TR-000288、TR-000289 | CP-000388 |
| A6-INQUIRY-PREF-VIEW-PG-DOT5 | 锁定设置页两类询盘摘要与个人免打扰的实际回读（主线已合入交付（commit 363f6caa7）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | A6 |  | TR-000540 | CP-000388 |
| A6-MAIL-SUBJECT-LOCALE | 邮件通知使用已渲染的本地化标题（PR #220 补登）（主线已合入交付（commit 87a1ded73）） | feature | P2 |  | A6 |  | TR-000285 | CP-000388 |
| A6-MEMBER-BINDING-STATUS-READ-PG | 商户本人只读列出已绑定的通知渠道及验证记录状态（主线已合入交付（lock .eng/test-locks/a6-member-binding-status-read-pg-tests.json）） | feature | P2 |  | A6 |  | TR-000541 | CP-000388 |
| A6-MEMBER-QUIET-HOURS-WRITE-PG | 保存或清除成员本人的免打扰时段（PR #288 补登）（主线已合入交付（commit fe17a3508）） | feature | P2 |  | A6 |  | TR-000542 | CP-000388 |
| A6-MERCHANT-MAIL-RENDERED-LANGUAGE | 修复英文回退邮件的语言标签（PR #249 补登）（主线已合入交付（commit 5832eafb4）） | feature | P2 |  | A6 |  | TR-000543 | CP-000388 |
| A6-PREF-COMPOSITION-ACCEPT-DOT5 | 独立验收：租户询盘阈值、成员静默与有效偏好读取（主线已合入交付（commit 8b7b5c9f8）） | review | P1 | FRZ-04、FRZ-05、PKG-34 | A6 |  | TR-000544 | CP-000388 |
| A6-PUSH-DEVICE-PREF-ROUNDTRIP-DOT5 | 锁定停用单台推送设备后的网站发布偏好和站内未读（主线已合入交付（commit 878a5e408）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | A6 |  | TR-000545 | CP-000388 |
| A7-CHANGELOG-READ | 商户已发布更新日志只读 API（PR #118 补登）（主线已合入交付（commit 9974298fc）） | feature | P2 |  | A7 |  | TR-000546 | CP-000388 |
| A7-CHANGELOG-RECALL-DOT5 | 锁定商户刷新已撤回中文更新说明和更正重发后的双语读回（主线已合入交付（commit ed8ed9ff4）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18 | A7 |  | TR-000547 | CP-000388 |
| A7-FIRST-RELEASE-RETRY-DOT5 | 锁定商户首发上传中断后的自助指引和重试恢复（主线已合入交付（commit ede52e581）） | review | P1 | PKG-09、PKG-13、PKG-14、PKG-15、PKG-25 | A7 |  | TR-000548 | CP-000388 |
| A7-FORM-PROBE-RETRY-DOT5 | 锁定一键诊断表单暂时失败后的指引和重试恢复（主线已合入交付（commit 946fa55dd）） | review | P1 | PKG-10、PKG-13、PKG-15 | A7 |  | TR-000549 | CP-000388 |
| A7-GUIDES-BY-CONTEXT | 按任务、向导步骤和阻断项读取商户帮助指南（PR #217 补登）（主线已合入交付（commit 37fbeecd6）） | feature | P2 |  | A7 |  | TR-000550 | CP-000388 |
| A7-MERCHANT-TICKET-CREATE-PG | 普通商户工单和本人首条消息一起保存（主线已合入交付（commit d118334f7）） | feature | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A7 |  | TR-000551 | CP-000388 |
| A7-OWN-TICKET-LIST-READ-PG | 商户按当前身份查看本人已提交的普通工单列表（主线已合入交付（commit 1ae12425f）） | feature | P1 |  | A7 |  | TR-000552 | CP-000388 |
| A7-OWN-TICKET-STATUS-READ-PG | 商户读取本人已提交工单的进展（PR #302 补登）（主线已合入交付（commit c64e85273）） | feature | P2 |  | A7 |  | TR-000553 | CP-000388 |
| A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX | A7-03 平台子域的默认诊断与点名诊断均以本租户已挂接路由为准（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-15 | A7 |  | TR-001757 | CP-000389 |
| A7-RELEASE-FACT-GUIDE-DOT5 | 锁定站点发布受阻后的双语事实指引与修复复查（主线已合入交付（commit a4c9a79a3）） | review | P1 | FRZ-03、FRZ-04、FRZ-09、PKG-18 | A7 |  | TR-000554 | CP-000388 |
| A7-SAME-SUBJECT-LIFECYCLE-DOT5 | 锁定商户同题普通工单和网站工单各自的办结、关闭与重开进度（主线已合入交付（commit c56de8e1b）） | review | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A7 |  | TR-000555 | CP-000388 |
| A7-SOCIAL-DIAGNOSTIC-EXPIRY-DOT5 | 锁定社媒连接到期和断开后的自助诊断（主线已合入交付（commit 5d19bac0f）） | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15 | A7 |  | TR-000556 | CP-000388 |
| A7-SUPPORT-SNAPSHOT-AUDIT-DOT5 | 锁定工单升级时的分租户诊断快照与审计（主线已合入交付（commit cb0daa0f5）） | review | P1 | PKG-03、PKG-04、PKG-09、PKG-10、PKG-12、PKG-13 | A7 |  | TR-000557 | CP-000388 |
| A7-TICKET-FIRST-DUE-PG | Dot2：按工作日历为普通工单写入首次响应期限（主线已合入交付（commit e1782331f）） | feature | P1 | FRZ-04、PKG-15、PKG-18 | A7 |  | TR-000558 | CP-000388 |
| A7-TICKET-SAVE-INTAKE-DOT5 | 核对商户普通工单与首条消息的保存入口并登记缺口（主线已合入交付（commit 94a757f83）） | review | P1 | FRZ-04、PKG-13、PKG-18 | A7 |  | TR-000559 | CP-000388 |
| A7-TICKET-SCREENSHOT-INTAKE-DOT5 | 核对商户普通工单是否能关联已验证的截图（主线已合入交付（commit fcdd95569）） | review | P1 | FRZ-04、FRZ-09、PKG-13、PKG-15、PKG-18 | A7 |  | TR-000560 | CP-000388 |
| A7-TICKET-SCREENSHOT-PG | Dot2：普通工单首条消息关联已验证截图（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | feature | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | A7 |  | TR-001866 | CP-000390 |
| A7-TICKET-SLA-INTAKE-DOT5 | 核对商户普通工单首响期限的计算与回读来源（主线已合入交付（commit 529dfc9d3）） | review | P1 | FRZ-04、FRZ-09、PKG-13、PKG-15、PKG-18 | A7 |  | TR-000561 | CP-000388 |
| A7-WIZARD-HELP-LOCALES-DOT5 | 锁定商户恢复向导后十一步中英文帮助与单语换版（主线已合入交付（commit a7fd2b7cd）） | review | P1 | FRZ-03、FRZ-04、FRZ-09 | A7 |  | TR-000562 | CP-000388 |
| A11Y-EDITOR-BUYER-H1 | 补齐买家站联系/隐私/条款/404 语义 H1 及贸易术语缺失企业档案引导 CTA（主线已合入交付（commit b627e6a7b）） | feature | P2 |  |  |  | TR-000465 | CP-000388 |
| ADM-ADMIN-PLAYWRIGHT-AUDIT | 商户后台 1440x900 与 390x844 真实 Chromium Playwright 全路由审计与静态资源/CSP 修复（主线已合入交付（commit b5b4ece18）） | fix | P1 | ADM-UI、ADM-DESK-OPS、ADM-DESK-CATALOG、ADM-DESK-SALES | ADM |  | TR-000567 | CP-000388 |
| ADM-AI-CONSENT | 商户后台 /settings/ai/consent 数据处理同意书 v1.3 签署阅读门禁、B-010 草案水印拦截、撤回影响矩阵与成员确认进度（UI-DK-23b / P1）（主线已合入交付（commit a69d8a99a）） | feature | P1 |  | H1 |  | TR-000568 | CP-000388 |
| ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT | 签署或撤回 AI 处理同意书后只展示服务端确认结果（主线已合入交付（commit d6dcd0603）） | fix | P1 |  | H1 |  | TR-000569 | CP-000388 |
| ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY | 商户 AI 同意书成员进度不得把本地操作显示为已确认（主线已合入交付（commit f84ae3a94）） | fix | P1 |  | H1 |  | TR-000570 | CP-000388 |
| ADM-AI-ROUTING-PREFS | 商户后台：模型路由偏好矩阵、单任务月预算上限与超预算拦截/降级工作台（P1）（主线已合入交付（commit c68afee42）） | feature | P1 |  | H1 |  | TR-000571 | CP-000388 |
| ADM-ANALYTICS-OVERVIEW-LIVE | 商户后台数据分析经营表现总览：每日浏览量时间窗、Top 10 商品排行与桌面转化漏斗（UI-DK-16 / P1）（主线已合入交付（commit 431588c9e）） | feature | P1 |  | G1 |  | TR-000572 | CP-000388 |
| ADM-ANALYTICS-TRAFFIC-SOURCES | 商户后台：展示已记录的流量来源和浏览量（主线已合入交付（commit 3421e2df0）） | feature | P2 | ADM-UI、PKG-33 | G1 |  | TR-000573 | CP-000388 |
| ADM-ANALYTICS-WEEKLY-UI | 商户后台数据分析趋势、热门商品与周报收件人真接口工作台闭环（UI-DK-16 / P1）（主线已合入交付（commit 9fba41bee）） | feature | P1 |  |  |  | TR-000574 | CP-000388 |
| ADM-ASSET | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-asset-drag-feedback-tests.json）） | feature | P2 |  |  |  | TR-000575 | CP-000388 |
| ADM-ASSET-DRAG-FEEDBACK | 桌面素材投放区拖入时显示既有拖拽反馈，离开时恢复原选择状态（主线已合入交付（commit 134bb458b）） | fix | P2 | FRZ-09、ADM-UI | B5 |  | TR-000576 | CP-000388 |
| ADM-ASSET-FILE-PICKER | 桌面素材库按钮打开既有原生文件选择器（主线已合入交付（commit ab5f9c655）） | fix | P1 | FRZ-09、ADM-UI | B5 |  | TR-000577 | CP-000388 |
| ADM-ASSET-IMAGE-ALT-GET | 商户后台：按开放语种读取本租户单张图片的已存替代文本（主线已合入交付（commit 6272efc68）） | feature | P1 | FRZ-09、PKG-18、PKG-34 | B5 |  | TR-000578 | CP-000388 |
| ADM-ASSET-STORAGE-USAGE | 商户后台：从素材页查看素材与派生文件的逻辑存储用量（主线已合入交付（commit d50af9543）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B5 |  | TR-000579 | CP-000388 |
| ADM-ASSET-STORAGE-USAGE-GET | 商户后台：只读查询本租户素材与派生文件的逻辑存储字节数（主线已合入交付（commit 2c49c8404）） | feature | P1 | FRZ-09、PKG-04、PKG-08 | B5 |  | TR-000580 | CP-000388 |
| ADM-ASSET-UNCONNECTED-STATES | 桌面素材库未读目录时不再误报零项、空库或零引用（主线已合入交付（commit cad28fece）） | fix | P1 | FRZ-09、ADM-UI | B5 |  | TR-000581 | CP-000388 |
| ADM-ASSET-UPLOAD-LIVE | 商户后台：素材签名直传进度入库、失败单条重试、多语种替代文本弹窗与实拍位硬边界专页（UI-DK-13a / P1）（主线已合入交付（commit 42cf55fc9）） | feature | P1 |  | B5 |  | TR-000582 | CP-000388 |
| ADM-ASSETS-STORAGE-LIVE | 素材工作台直连存储用量 API、上传预检去重、失败重试与分组筛选闭环（UI-CT-05a / P1）（主线已合入交付（commit 2d1963b65）） | feature | P1 |  | B5 |  | TR-000583 | CP-000388 |
| ADM-AUDIT-LOG-UI | 商户后台 /settings/audit 审计日志多维筛选、403 无权态与二次验证导出工作台（UI-MB-08 / P1）（主线已合入交付（commit d78342e59）） | feature | P1 |  | A2 |  | TR-000584 | CP-000388 |
| ADM-AUTOMATION-APPROVALS-UI | 商户后台 /automation/approvals 自动化授权与审批中心（UI-DK-15 / P1）（主线已合入交付（commit f3b2d9595）） | feature | P1 |  | G1 |  | TR-000585 | CP-000388 |
| ADM-AUTOMATION-GRANTS | 商户后台：常设自动化授权签署续签撤销、四档自主度分级升级评估与工作流人工审批工作台（UI-DK-15 / P1）（主线已合入交付（commit 34118597a）） | feature | P1 |  | H6 |  | TR-000586 | CP-000388 |
| ADM-AUTOMATION-KILL-SWITCH | 商户后台：一键暂停全部或社媒自动化、失败防误报已暂停、顶栏常驻暂停横幅与二次确认恢复专页（P1）（主线已合入交付（commit 0a0972218）） | feature | P1 |  | H6 |  | TR-000587 | CP-000388 |
| ADM-AUTOMATION-KILL-SWITCH-UI | 全局自动化一键停止开关与询盘提醒启用回执（UI-DX-22 / GALL·GKEEP·GALLOFF·EAON）（主线已合入交付（commit be8c6d40c）） | feature | P1 | ADM-DESK-OPS、ADM-INQUIRY-ESCALATION | H6 |  | TR-000589 | CP-000388 |
| ADM-AUTOMATION-PAUSE-API | 自动化一键暂停读写接口 GET/PUT /api/automation/pause（主线已合入交付（commit 2f0e65e40）） | feature | P1 |  |  |  | TR-000590 | CP-000388 |
| ADM-BUTTON-SM-TOUCH-TARGET | admin 按钮 sm 尺寸点击区补到 44px（主线已合入交付（commit dead2c3ad）） | fix | P2 |  |  |  | TR-000591 | CP-000388 |
| ADM-COMMAND-PALETTE-WORKBENCH | 商户后台：全局快捷搜索命令面板、键盘上下键焦点闭环与跨模块直达专页（P1）（主线已合入交付（commit 14f297d4d）） | feature | P1 |  | I3 |  | TR-000592 | CP-000388 |
| ADM-COMPANY-STORY-TRADETERMS-UI | 企业故事乐观基线、国际贸易条款与收款方式及数字事实待同步页面工作台（UI-DK-19 / P1）（主线已合入交付（commit c7bf0ebcb）） | feature | P1 |  | B3 |  | TR-000593 | CP-000388 |
| ADM-CONTENT-F04-MOUNT | 商户后台按需挂载 F04 询盘通知恢复 8 态面板与 CT 产品内容工作台 6 态面板（主线已合入交付（commit aa64f78ee）） | feature | P1 | ADM-CONTENT-F04-STATES | D3 |  | TR-000595 | CP-000388 |
| ADM-CONTENT-F04-STATES | 补齐商户内容工作台与 F04 询盘通知恢复状态画框（主线已合入交付（commit b35de8d52）） | fix | P1 |  |  |  | TR-000594 | CP-000388 |
| ADM-COST-CAP-DIALOG | 额度 1.5x 成本上限确认弹窗、暂停/恢复与放行回执（UI-OV-11a / P1）（主线已合入交付（commit 7a6411429）） | feature | P1 |  | A5 |  | TR-000596 | CP-000388 |
| ADM-CRM | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-crm-calendar-handoff-qa-tests.json）） | feature | P2 |  |  |  | TR-000597 | CP-000388 |
| ADM-CRM-CALENDAR-HANDOFF-QA | 后台商机 API 跨时区交接跳过日的改期、重放及冲突验收（主线已合入交付（commit 94e12d0f7）） | review | P2 | FRZ-09、PKG-18 | D4 |  | TR-000598 | CP-000388 |
| ADM-CRM-CONTACT-IMPORT | 商户在客户页选择 CSV 并填写来源后明确导入联系人（主线已合入交付（commit f0e4d4944）） | feature | P1 | FRZ-09、ADM-UI、PKG-10 | D4 |  | TR-000599 | CP-000388 |
| ADM-CRM-CONTACTS-LIVE | 商户后台客户名录分页检索、详情抽屉、隐私二次验证导出删除、导入失败行下载与跟进移交专页（主线已合入交付（commit ffc6cb6e3）） | feature | P1 |  | D3 |  | TR-000600 | CP-000388 |
| ADM-CRM-DEAL-BASELINES | 商户按页读取本人未关闭商机的跟进日期和预计金额编辑基线（主线已合入交付（commit fca990bc8）） | feature | P1 | FRZ-09、PKG-04、PKG-10、PKG-34 | D4 |  | TR-000601 | CP-000388 |
| ADM-CRM-DEAL-RESCHEDULE | 商户为本人未关闭商机显式调整跟进日期（主线已合入交付（commit 7ab4973ed）） | feature | P1 | FRZ-09、ADM-UI、PKG-18 | D4 |  | TR-000602 | CP-000388 |
| ADM-CRM-DRAWER-FOCUS | 桌面客户列表关闭新增说明与详情抽屉时归焦至本次触发按钮（主线已合入交付（commit 5b49772f6）） | fix | P1 | FRZ-09、ADM-UI | D4 |  | TR-000603 | CP-000388 |
| ADM-CRM-DUE-FOLLOWUPS | D4 商户端读取本人截至指定日期最早到期的商机跟进（主线已合入交付（commit 5bcdd875b）） | feature | P1 | FRZ-09、PKG-04、PKG-10、PKG-34 | D4 |  | TR-000604 | CP-000388 |
| ADM-CRM-DUE-FOLLOWUPS-VIEW | D4 在客户页按所选截止日查看本人最早到期的商机跟进（主线已合入交付（commit ad610a8e5）） | feature | P1 | FRZ-09、ADM-UI | D4 |  | TR-000605 | CP-000388 |
| ADM-CRM-IMPORT-AGGREGATE-RECEIPT | 联系人导入只把已确认的结果归到具体行（主线已合入交付（commit 069f30990）） | fix | P2 |  | D4 |  | TR-000606 | CP-000388 |
| ADM-CRM-IMPORT-PREVIEW | 客户 CSV 导入前 20 行预览、列映射、逐行结果与失败行单独重试专页工作台（UI-MB-11a）（主线已合入交付（commit 8229861d9）） | feature | P1 |  | D4 |  | TR-000607 | CP-000388 |
| ADM-CRM-OPEN-DEALS | 客户页按需查看本人未关闭商机、跟进日和内部预计金额（主线已合入交付（commit fc1c348f1）） | feature | P1 | FRZ-09、ADM-UI、PKG-10 | D4 |  | TR-000608 | CP-000388 |
| ADM-CUSTOMERS-CRM-LIVE | 客户工作台直连 CRM 随访与商机基线 API、详情抽屉与隐私导出删除确认闭环（UI-DK-03 / P1）（主线已合入交付（commit 170fe203f）） | feature | P1 |  | D4 |  | TR-000609 | CP-000388 |
| ADM-DELIVERY-RECEIPTS | 站点交付冒烟回执、历史只读质检报告抽屉与手机发布质检归档页（UI-OV-12 / MOBILE-QA-ARCHIVE）（主线已合入交付（commit 56dc16d33）） | feature | P1 |  | C6 |  | TR-000610 | CP-000388 |
| ADM-DESK-CATALOG | 商户后台桌面业务页第 2 组：产品（D09/D24）、资料与事实（D10/D36）、素材（D11）（主线已合入交付（commit 6c40d42bb）） | feature | P1 | ADM-UI-PRIMITIVES | B4 |  | TR-000565 | CP-000388 |
| ADM-DESK-OPS | 商户后台桌面业务页第 3 组：营销（D12–D15）、钱包与用量（D17/D30）与设置（D18–D20/D27/D28）（主线已合入交付（commit 429ba8e93）） | feature | P1 | ADM-UI-PRIMITIVES |  |  | TR-000564 | CP-000388 |
| ADM-DESK-SALES | 商户后台桌面销售组 3 页（询盘 D02/D33、客户 D03/D25、报价与收款 D04/D23）（主线已合入交付（commit 5e25b3fb9）） | feature | P2 | ADM-UI-PRIMITIVES |  |  | TR-000566 | CP-000388 |
| ADM-DEVICES-PASSKEYS-UI | 商户后台 /settings/devices 设备会话与通行密钥管理工作台（UI-DK-20 / P1）（已合入并通过 XR #1574） | feature | P1 |  | I1 |  | TR-000291 | CP-000387 |
| ADM-DIALOGS-EXPORT-SPAM-PRODUCT | 客户数据导出隐私脱敏、垃圾询盘归档/永久拉黑、新建产品与商品上下架/归档/删除生命周期确认工作台（UI-OV-09a）（主线已合入交付（commit dc0207594）） | feature | P1 |  | G6 |  | TR-000611 | CP-000388 |
| ADM-DISPUTE-BANKSLIP | 拒付举证、水单流水匹配与退款授权检查工作台（UI-MB-13b / P1）（主线已合入交付（commit f2cdc0a9b）） | feature | P1 |  | E4 |  | TR-000612 | CP-000388 |
| ADM-EDITOR-AI-SANDBOX-HINT | 修复英文编辑器开发模式下沙盒指令提示误显示为翻译键（主线已合入交付（commit efdcd4d07）） | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-C | C3 |  | TR-000613 | CP-000388 |
| ADM-EDITOR-AI-STALE-PROPOSAL | 编辑器应用 AI 提案前核对草稿，避免覆盖后续手工修改（主线已合入交付（commit 13b3a0981）） | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-C | C3 |  | TR-000614 | CP-000388 |
| ADM-EDITOR-AUTOSAVE-PENDING | 编辑器自动保存回执不得把仍在排队的更新显示为已保存（主线已合入交付（commit e95a4af3e）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000615 | CP-000388 |
| ADM-EDITOR-BLOCK-PROPS-I18N-UI | 站点可视化编辑器区块属性面板、事实选择器绑定与多语种预览对比闭环（P1）（主线已合入交付（commit aaf52969b）） | feature | P1 |  | C3 |  | TR-000616 | CP-000388 |
| ADM-EDITOR-CREATE-FORM | 编辑器新建页面未成功时保留输入并拦截重复提交（主线已合入交付（commit c08e92aab）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000617 | CP-000388 |
| ADM-EDITOR-CREATE-SCOPE | 编辑器新建页面：切页或切换语言后丢弃旧回执，避免误跳转（主线已合入交付（commit 4b4959186）） | fix | P2 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000618 | CP-000388 |
| ADM-EDITOR-CUSTOM-DRAFT | 编辑器可保存已选择的自定义页现有语种草稿（主线已合入交付（commit f2f180199）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000619 | CP-000388 |
| ADM-EDITOR-DIFF-BLOCK-ORDER | 后台版本摘要识别顶层区块相对顺序变化，不误报无差异（主线已合入交付（commit 4bce50ea2）） | fix | P2 | C3-PUCK-B、FRZ-09、PKG-18 | C3 |  | TR-000620 | CP-000388 |
| ADM-EDITOR-DUPLICATE-PENDING | 编辑器复制页面待回执期间防重复触发与冲突反馈（主线已合入交付（commit e92073b30）） | fix | P2 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000621 | CP-000388 |
| ADM-EDITOR-FORM-DESIGNER | 商户后台编辑器：询价表单字段设计器、三语标签校验与 390 买家实时预览专页（P1）（主线已合入交付（commit b127d3002）） | feature | P1 |  | C3 |  | TR-000622 | CP-000388 |
| ADM-EDITOR-FORM-INVENTORY | 编辑器按需核对当前页已存草稿的询价表单可选字段（主线已合入交付（commit 674987882）） | feature | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  | TR-000623 | CP-000388 |
| ADM-EDITOR-HISTORY-READ-STATE | 编辑器读取版本历史失败时撤下旧列表并提示重新展开（主线已合入交付（commit cc68278fe）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000624 | CP-000388 |
| ADM-EDITOR-LOCALE-COVERAGE | 商户首页编辑器：只读核对已存英简繁草稿与翻译状态（主线已合入交付（commit cfb797d9f）） | feature | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C5 |  | TR-000625 | CP-000388 |
| ADM-EDITOR-MISSING-PAGE | 编辑器按指定页面读取为空时不再改开首页（主线已合入交付（commit 4d2c52ba9）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000626 | CP-000388 |
| ADM-EDITOR-MOVE-FEEDBACK | 简易编辑器仅在区块确实重排时播报移动成功（主线已合入交付（commit 50a93f1c5）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000627 | CP-000388 |
| ADM-EDITOR-NEUTRAL-COPY | 编辑器未接站点数据时改用面向商户的中性措辞（离线草稿 / 示例图片）（主线已合入交付（commit 6ab12f912）） | fix | P1 | FRZ-09、ADM-UI | C3 |  | TR-000628 | CP-000388 |
| ADM-EDITOR-PAGES-READ-STATE | 编辑器页面清单读取失败时不伪造单页数量、类型和操作（主线已合入交付（commit 1c72452cb）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000629 | CP-000388 |
| ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD | 编辑器发布准备必须匹配当前页面与已保存草稿版本（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-09、ADM-UI、PKG-18 | C6 |  | TR-000306 | CP-000387 |
| ADM-EDITOR-PUBLISH-RELEASE | 修复后台编辑器发布按钮未真实落库（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | C3 |  | TR-000307 | CP-000387 |
| ADM-EDITOR-RENAME-RECEIPT | 编辑器改路由保留失败输入并按实际回执显示 301 结果（主线已合入交付（commit fdb2940c8）） | fix | P1 | FRZ-09、ADM-UI | C3 |  | TR-000630 | CP-000388 |
| ADM-EDITOR-SAVE-FEEDBACK | 编辑器继续修改草稿后不误报当前内容已保存（主线已合入交付（commit 213b21772）） | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  | TR-000631 | CP-000388 |
| ADM-EDITOR-SAVED-VERSIONS | 商户编辑器：只读展示当前首页已保存的草稿版本列表（主线已合入交付（commit 548deac1e）） | feature | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  | TR-000632 | CP-000388 |
| ADM-EDITOR-SITE-BASE-THEME | 编辑画布按当前页面所属站点读取已保存基础主题（主线已合入交付（commit 066ff55f5）） | fix | P1 | FRZ-09、ADM-UI、PKG-18 | C3 |  | TR-000633 | CP-000388 |
| ADM-EDITOR-STALE-DIFF | 编辑器版本对比仅保留当前选择的差异或错误（主线已合入交付（commit 559c33d94）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000634 | CP-000388 |
| ADM-EDITOR-STALE-PREVIEW | 编辑器当前内容预览不再弹出已过期的结果或错误（主线已合入交付（commit 5c7116b81）） | fix | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000635 | CP-000388 |
| ADM-EDITOR-STATE-FRAMES | 编辑器补齐 Figma 116:254 状态画框（editConflict / mobSaved / editSave）（主线已合入交付（commit 00f9487ef）） | fix | P1 | FRZ-09、ADM-UI | C3 |  | TR-000636 | CP-000388 |
| ADM-EDITOR-THEME-SAVE-BARRIER | 编辑器样式保存等待当前颜色校验，防止旧结果误清新输入（主线已合入交付（commit 54e9681b9）） | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-C | C3 |  | TR-000637 | CP-000388 |
| ADM-EDITOR-TOKENS-V2 | Puck 编辑器覆盖层硬编码色值改用设计令牌变量（主线已合入交付（commit eafc88118）） | fix | P2 | DS-DESIGN-TOKENS-PKG |  |  | TR-000639 | CP-000388 |
| ADM-EDITOR-UNSAVED-LEAVE-GUARD | 页面编辑器未保存离开守卫与共用确认弹窗接线（UI-OV-01）（主线已合入交付（commit 713666139）） | feature | P1 | ADM-OVERLAY-CONFIRM-DIALOG | C3 |  | TR-000640 | CP-000388 |
| ADM-EDITOR-VERSION-SCOPE | 编辑器双语保存历史范围与当前选中页面一致（主线已合入交付（commit 1c49d5b3a）） | fix | P1 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  | TR-000641 | CP-000388 |
| ADM-FACT | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-fact-company-ports-tests.json）） | feature | P2 |  |  |  | TR-000642 | CP-000388 |
| ADM-FACT-COMPANY-PORTS | 在常用贸易术语查看态按需读取企业档案中的常用港口原文（主线已合入交付（commit ce4a82d2d）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  | TR-000643 | CP-000388 |
| ADM-FACT-DNT-INVENTORY | 商户在事实账本按语言对查看禁译词清单（主线已合入交付（commit 6a0cd7138）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B7 |  | TR-000644 | CP-000388 |
| ADM-FACT-DRAWER-FOCUS | 资料与事实抽屉关闭后键盘焦点回到本次实际入口（主线已合入交付（commit bb1991011）） | fix | P2 | FRZ-09、ADM-UI | B2 |  | TR-000645 | CP-000388 |
| ADM-FACT-EVIDENCE-RECEIPT-COPY | 区分裁决回执中的本次输入单证号与台账事实状态（主线已合入交付（commit 05d5cfb54）） | fix | P2 |  | B2 |  | TR-000646 | CP-000388 |
| ADM-FACT-INCOTERMS | 商户后台：查看和按选择顺序调整企业档案中的常用贸易术语（主线已合入交付（commit 0c9de180d）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  | TR-000647 | CP-000388 |
| ADM-FACT-INTAKE-SELECTION | D10 资料进件抽屉区分本地选择与进件状态并在关闭时清空数量（主线已合入交付（commit 5e96827ba）） | fix | P1 | FRZ-09、ADM-UI | B1 |  | TR-000648 | CP-000388 |
| ADM-FACT-PENDING-SESSION | 资料与事实页重新取得会话后从首页刷新待同步草稿（主线已合入交付（commit 2173bedd1）） | fix | P1 | FRZ-09、ADM-UI、PKG-04 | B3 |  | TR-000649 | CP-000388 |
| ADM-FACT-PENDING-SYNC | 商户事实账本：列出企业数字变动后待同步的草稿页面（主线已合入交付（commit ac1d4df2e）） | feature | P2 | FRZ-09、ADM-UI | B3 |  | TR-000650 | CP-000388 |
| ADM-FACT-PENDING-TIMEOUT | 待同步页面清单：首批或续查超时后恢复手动重试（主线已合入交付（commit b3a9b955f）） | fix | P2 | FRZ-09、ADM-UI | B3 |  | TR-000651 | CP-000388 |
| ADM-FACT-REVIEW-QUEUE-UI | D36 事实复核队列工作台：按风险与到期日排序、原生二次确认、驳回枚举、证书范围与临期影响（主线已合入交付（commit 1dc5d023a）） | feature | P1 |  | B2 |  | TR-000652 | CP-000388 |
| ADM-FACT-SOURCE-ADJUDICATE | 商户后台事实来源对照与冲突裁决：来源 A/B 左右并排核验、原产地高风险强制证据门禁与确认回读一致性（UI-OV-09b / P1）（主线已合入交付（commit 9987de5e6）） | feature | P1 |  | B2 |  | TR-000653 | CP-000388 |
| ADM-FACT-STORY-BASELINE | 商户后台：企业故事编辑者只读核对同一快照的原文和版本（主线已合入交付（commit d9b40b912）） | feature | P1 | FRZ-09、PKG-30、PKG-34 | B3 |  | TR-000654 | CP-000388 |
| ADM-FACT-STORY-VIEW | 商户后台：企业档案编辑者按需查看已存公司故事的各语言原文（主线已合入交付（commit 565421289）） | feature | P1 | FRZ-09、ADM-UI | B3 |  | TR-000655 | CP-000388 |
| ADM-FACT-TRADE-POLICIES | 商户按需查看企业样品、质保和售后条款原文（主线已合入交付（commit 633fbb369）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  | TR-000656 | CP-000388 |
| ADM-FACT-UNCONNECTED-STATES | 资料与事实：进件、待人工确认与即将到期证书三项缺数据时不报空或零（主线已合入交付（commit 19fecfda7）） | fix | P1 | FRZ-09、ADM-UI |  |  | TR-000657 | CP-000388 |
| ADM-FACTS-COPY-2FA-UI | 修复 /facts 演示文案并补齐 /settings 两步验证 TOTP 与恢复码交互 UI（主线已合入交付（commit cc5bc2571）） | feature | P1 | ADM-DESK-OPS、ADM-DESK-CATALOG |  |  | TR-000658 | CP-000388 |
| ADM-FACTS-INTAKE-PARSE | 商户后台：资料进件解析预览、列映射修正重提、批量候选复核与唯一证据影响专页（P1）（主线已合入交付（commit 1da431712）） | feature | P1 |  | B2 |  | TR-000659 | CP-000388 |
| ADM-FINANCE-RECON-EXPORTS | 财务日结月结对账报表预览、无损 BigInt 金额汇总、五态导出回执与财务角色门禁专页（主线已合入交付（commit aa51b76a9）） | feature | P1 |  | D4 |  | TR-000660 | CP-000388 |
| ADM-FORM-INVENTORY-HANDOFF-QA | 双语询价表单字段盘点：核验已存多页草稿至当前页的跨批读取（主线已合入交付（commit 21dcc4e3e）） | review | P2 | FRZ-09、ADM-UI、C3-PUCK-B | C3 |  | TR-000661 | CP-000388 |
| ADM-GLOBAL-OVERLAYS-CMDK | 商户后台全局弹层（原生 dialog ⌘K 命令面板与快捷分享弹层）（主线已合入交付（commit 2632ed8a2）） | feature | P1 |  | B1 |  | TR-000662 | CP-000388 |
| ADM-GLOSSARY-PARSEJOBS-UI | 专有名词禁译表管理与文档资料解析任务诊断重试工作台（UI-DX-11 / UI-DK-12, P1）（主线已合入交付（commit 0e72b37ee）） | feature | P1 |  | B7 |  | TR-000663 | CP-000388 |
| ADM-HELP-CHANGELOG-SUPPORT-UI | 商户后台帮助中心指南检索、产品更新日志流与支持工单进度追踪工作台（UI-DK-21 + UI-AU-12 / P1）（主线已合入交付（commit ddcbc6e2f）） | feature | P1 |  | A7 |  | TR-000664 | CP-000388 |
| ADM-HELP-DRAWER-TICKETS | 帮助中心抽屉、回答反馈、D48 自动脱敏预览与 /settings/tickets 工单跟踪（UI-AU-12）（主线已合入交付（commit 609d43796）） | feature | P1 |  | A7 |  | TR-000665 | CP-000388 |
| ADM-HOME-SUMMARY-API | 商户首页汇总接口 GET /api/merchant/home/summary（主线已合入交付（commit be053c8d6）） | feature | P1 |  |  |  | TR-000666 | CP-000388 |
| ADM-HOME-SUMMARY-COUNTS | 商户后台：经营概览五类实时待办动态计数、七天经营统计诚实未接入态与单卡容错重试专页（P1）（主线已合入交付（commit c29739fc1）） | feature | P1 |  | I3 |  | TR-000667 | CP-000388 |
| ADM-HOME-UNCONNECTED-STATES | 商户首页对未接入的自动化、网站与询盘不再误报空状态（主线已合入交付（commit 17ded0923）） | fix | P1 | FRZ-09、ADM-UI |  |  | TR-000668 | CP-000388 |
| ADM-INQ | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-inq-drawer-focus-tests.json）） | feature | P2 |  |  |  | TR-000669 | CP-000388 |
| ADM-INQ-DRAWER-FOCUS | 桌面询盘抽屉关闭后回到实际触发按钮（主线已合入交付（commit 6de2c7e02）） | fix | P1 | FRZ-09、ADM-UI | D2 |  | TR-000670 | CP-000388 |
| ADM-INQ-OWN-ASSIGNED-PAGE | 把商户询盘页的「仅看我的」接到真实分页（Dot4）（主线已合入交付（commit 80bf04e6b）） | feature | P1 | FRZ-09、ADM-UI、PKG-10、PKG-18 | D2 |  | TR-000671 | CP-000388 |
| ADM-INQ-OWN-MESSAGE-PAGE | 商户询盘页按需查看本人接单的询盘原文（Dot4）（主线已合入交付（commit 98641eadf）） | feature | P1 | FRZ-09、ADM-UI、PKG-10、PKG-18 | D2 |  | TR-000672 | CP-000388 |
| ADM-INQ-OWN-READ-HANDOFF-QA | 本人询盘摘要跨页到原文的后台只读动作隔离库联验（主线已合入交付（commit bf2ad9796）） | review | P2 | FRZ-09、PKG-10、PKG-18 | D2 |  | TR-000673 | CP-000388 |
| ADM-INQ-OWN-STATUS-FILTER | Dot4：桌面询盘仅看我的按状态筛选与同态分页（主线已合入交付（commit 959a4ae17）） | feature | P1 | FRZ-09、ADM-UI、PKG-10、PKG-18 | D2 |  | TR-000674 | CP-000388 |
| ADM-INQ-PATCH-EVENTS-API | 商户询盘状态与备注 PATCH 接口及投递记录、事件时间线只读接口（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000308 | CP-000387 |
| ADM-INQ-QUARANTINE-SOURCE-GUARD | 询盘隔离箱只展示已被后端确认为隔离的记录（主线已合入交付（commit 1e548f0b9）） | fix | P1 |  | D2 |  | TR-000675 | CP-000388 |
| ADM-INQ-REPLY-TEMPLATES | D3 在原询盘页按需查看本商户回复模板清单（主线已合入交付（commit 4eb85187c）） | feature | P1 | FRZ-09、ADM-UI | D3 |  | TR-000676 | CP-000388 |
| ADM-INQ-RULES | 商户后台：询盘隔离箱、地区/品类自动分配规则与退信抑制名单工作台（UI-DK-26 / D49）（主线已合入交付（commit 1c9f915b5）） | feature | P1 |  | D2 |  | TR-000677 | CP-000388 |
| ADM-INQ-STUDIO-STATES | 商户后台：询盘双语回复工作台十子状态、三大真实业务动作闭环与分渠道送达恢复专页（UI-DK-02 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | D3 |  | TR-000309 | CP-000387 |
| ADM-INQ-UNCONNECTED-STATES | 桌面询盘总列表尚未读取时不再把筛选、收件箱或导出误报为空（主线已合入交付（commit af19f8486）） | fix | P2 | FRZ-09、ADM-UI | D2 |  | TR-000678 | CP-000388 |
| ADM-INQUIRY-CATALOG-ACTIONS-WIRE | 询盘详情底部跟进动作、产品规格同步与报价单 PDF 预览实装（UI-DX-08/11 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | D2 |  | TR-000310 | CP-000387 |
| ADM-INQUIRY-ESCALATION | 商户后台：从询盘页查看和调整本企业未读提醒与未处理升级时限（主线已合入交付（commit 140ba52db）） | feature | P1 | FRZ-09、ADM-UI、PKG-10 | A6 |  | TR-000588 | CP-000388 |
| ADM-INQUIRY-ESCALATION-GET | 商户后台：读取本租户生效的询盘未读提醒和未处理升级时限（主线已合入交付（commit e9ba00a46）） | feature | P1 | FRZ-09、PKG-04、PKG-10 | A6 |  | TR-000679 | CP-000388 |
| ADM-INQUIRY-FORM-SAVE-QA | 商户询价表单：核对保存草稿、盘点与本地编译预览字段一致（主线已合入交付（commit 465f32d79）） | review | P1 | FRZ-09、C3-PUCK-B、C3-PUCK-C | D1 |  | TR-000680 | CP-000388 |
| ADM-KYB-CASE-SCREENS | 企业验证 KYB 专页五阶段状态与 T0/T1/T2 能力对照工作台（UI-AU-11）（主线已合入交付（commit bdfe99e30）） | feature | P1 |  | A4 |  | TR-000681 | CP-000388 |
| ADM-KYB-SUBMIT-PAGE | 商户后台企业验证 KYB 专页、T0/T1 进度清单与材料提交补件闭环（UI-AU-11 / P1）（主线已合入交付（commit b145a7b8a）） | feature | P1 |  | A4 |  | TR-000682 | CP-000388 |
| ADM-LOGIN-FACTOR-RECOVERY | 商户后台：登录第二因素动态码、一次性恢复码核验与 72 小时安全冷静期恢复申诉工作台（UI-AU-03 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000311 | CP-000387 |
| ADM-LOGIN-LIMITED-TIMEOUT | 商户后台登录限次锁定倒计时、会话过期横幅与短信降级状态（UI-AU-01 / P1）（主线已合入交付（commit c1a1e280e）） | feature | P1 |  | I1 |  | TR-000683 | CP-000388 |
| ADM-MEMBER-OFFBOARD-UI | 商户后台：成员离任交接、未完询盘原首次响应截止时间防重置保护与活跃登录会话即时吊销专页（UI-DX-12 / P1）（主线已合入交付（commit 5d9e7df2a）） | feature | P1 |  | A2 |  | TR-000684 | CP-000388 |
| ADM-MEMBERS-INVITE-UI | 商户成员名录、角色邀请弹窗与邀请接受五态工作台（UI-AU-07 / P1）（主线已合入交付（commit 9c138fbab）） | feature | P1 |  | A2 |  | TR-000685 | CP-000388 |
| ADM-MKT | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  |  |  | TR-001758 | CP-000389 |
| ADM-MOBILE-ANALYTICS-WIRE | 商户移动端转化漏斗与经营指标专页接真工作台（UI-MB-05a / P1）（主线已合入交付（commit 2387ae6dc）） | feature | P1 |  | G1 |  | TR-000686 | CP-000388 |
| ADM-MOBILE-APPROVAL-AUTH-LOOP | 商户移动工作台审批流、站点状态快捷动作与登录态闭环（UI-MB-03..05 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I3 |  | TR-000312 | CP-000387 |
| ADM-MOBILE-BOTTOM-SHEETS | 手机底部操作弹层原语 ActionSheet 与 OG08/OG09/OG10 业务弹层（UI-OV-05）（主线已合入交付（commit 7797a947d）） | feature | P1 | ADM-UI、ADM-MOBILE-M06-M13 | C5 |  | TR-000688 | CP-000388 |
| ADM-MOBILE-CHAT-PREVIEW | M07 本地回复预览与发送区分，新输入不沿用上条成功提示（主线已合入交付（commit 5db2eb53a）） | fix | P1 | FRZ-09、ADM-UI | D5 |  | TR-000689 | CP-000388 |
| ADM-MOBILE-DRAFT-CONSENT | M08 本地草稿修改展会区块可见性后清除先前的预览确认（主线已合入交付（commit 210ebe57d）） | fix | P1 | FRZ-09、ADM-UI | C3 |  | TR-000690 | CP-000388 |
| ADM-MOBILE-HOME-WIRE | 商户首页实时待办计数、网站发布状态与单卡故障隔离（UI-MB-01，补登 #1244 已合入成果）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I3 |  | TR-000313 | CP-000387 |
| ADM-MOBILE-INQUIRY-DETAIL | 手机端 M02 真实询盘列表与 M03 询盘详情/双语回复/原生弹层认领（UI-MB-02）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | D2 |  | TR-000314 | CP-000387 |
| ADM-MOBILE-LISTS-WIRE | 商户移动端客户 / 产品 / 素材三栏名录接真、原生客户交接弹窗与到期商机跟进工作台（UI-MB-03 / P1）（主线已合入交付（commit 8214cff9e）） | feature | P1 |  | D4 |  | TR-000691 | CP-000388 |
| ADM-MOBILE-M06-M13 | 补齐手机后台 M06 更多分组卡片、M10–M13 页面与 M02 三态（主线已合入交付（commit 06e348d94）） | feature | P1 | FRZ-09 |  |  | TR-000687 | CP-000388 |
| ADM-MOBILE-QUOTE-SEND | 手机报价审批、OS02 发送确认弹层、无权角色原因与版本修订草稿闭环（UI-MB-04 / P1）（主线已合入交付（commit 960520472）） | feature | P1 |  | E1 |  | TR-000692 | CP-000388 |
| ADM-MOBILE-SAMPLE-PREVIEW | 手机样品单：编辑后撤下已失效的本地预览摘要（主线已合入交付（commit 35ee76dd3）） | fix | P2 | FRZ-09、ADM-UI | E1 |  | TR-000693 | CP-000388 |
| ADM-MOBILE-SEO-ONBOARDING | 商户后台 SEO 工作台 + 开通向导 + 数据概览升级 + 手机核心页切片（主线已合入交付（commit 5f61a7250）） | feature | P1 | FRZ-09 | ADM |  | TR-000694 | CP-000388 |
| ADM-MOBILE-SHEETS-ONBOARDING-WIRE | 手机更多导航 /content 入口、OG08/OG09 移动底部弹层挂载与开通向导真库接口贯通（主线已合入交付（commit cc20f38d0）） | feature | P1 |  |  |  | TR-000695 | CP-000388 |
| ADM-MODEL-CONSENT-UI | 商户后台：境内数据处理同意书签署、版本升级重签门禁、成员只读视角与撤回影响清单专页（UI-DX-05 / P1）（主线已合入交付（commit 71c65fce5）） | feature | P1 |  | H1 |  | TR-000696 | CP-000388 |
| ADM-MODEL-ROUTING-OVERVIEW-UI | 商户后台 /settings/model 模型路由只读总览、版本化价目表、境内处理同意书门禁与供应商资格 A-D 卡片（UI-DX-06a + UI-DX-05 / P1）（主线已合入交付（commit 65a3da0e4）） | feature | P1 |  | H1 |  | TR-000697 | CP-000388 |
| ADM-MODEL-ROUTING-TASK-EDIT-UI | 商户后台 /settings/model/routing 七类任务模型路由编辑矩阵（UI-DX-06b / P1）（主线已合入交付（commit d0c3f8c2d）） | feature | P1 |  |  |  | TR-000698 | CP-000388 |
| ADM-NOTIFICATION-DRAWER | 商户后台通知中心抽屉与顶栏未读铃铛（UI-OV-03 / OG01）（主线已合入交付（commit 408cc6eb4）） | feature | P1 |  | A6 |  | TR-000699 | CP-000388 |
| ADM-NOTIFY-PREFS-EDIT-UI | 商户后台个人免打扰编辑器与 14 项通知事件渠道矩阵（UI-DX-07）（主线已合入交付（commit de951a48c）） | feature | P1 | ADM-SETTINGS-INQUIRY-PREFS | A6 |  | TR-000701 | CP-000388 |
| ADM-NOTIFY-PREFS-MOBILE | 个人通知偏好矩阵编辑、免打扰时区窗口与 iPhone 主屏幕网页推送四步引导专页工作台（UI-MB-09）（主线已合入交付（commit afce0f5c7）） | feature | P1 |  | A6 |  | TR-000702 | CP-000388 |
| ADM-NOTIFY-PREFS-PUT-API | 通知偏好按事件类型保存接口 PUT /api/notifications/preferences/[eventType]（主线已合入交付（commit 6a0532f5b）） | feature | P1 |  |  |  | TR-000703 | CP-000388 |
| ADM-ONBOARDING-CONFIRM-INDUSTRY | 开通向导显式保存已发布行业和业务类型（主线已合入交付（commit 4b39bd92a）） | feature | P1 | FRZ-09、ADM-UI、PKG-13、PKG-18 | A3 |  | TR-000704 | CP-000388 |
| ADM-ONBOARDING-ERROR-FOCUS | 开通向导点击下一步受阻时定位到站点语言或旧址错误字段（主线已合入交付（commit e65ea6e54）） | fix | P1 | FRZ-09、ADM-UI | A3 |  | TR-000705 | CP-000388 |
| ADM-ONBOARDING-FACT-SWIPE | 开通向导免费版面解析结果预览与逐条确认事实工作台（UI-AU-15 / P1）（已合入并通过 XR #1559） | feature | P1 |  | I1 |  | TR-000292 | CP-000387 |
| ADM-ONBOARDING-FIRST-FUND | 开通向导费用预估、首充币种锁定与对公转账待核对工作台（UI-AU-16）（主线已合入交付（commit 6d5ef9f27）） | feature | P1 |  | A3 |  | TR-000706 | CP-000388 |
| ADM-ONBOARDING-INDUSTRY-DIRECTORY | 开通向导首步按需查看已启用且有发布版的行业目录（主线已合入交付（commit 29e5fd2ee）） | feature | P1 | FRZ-09、ADM-UI | A3 |  | TR-000707 | CP-000388 |
| ADM-ONBOARDING-PLAN-ESTIMATE | 商户后台 /onboarding/plan-estimate 建站向导汇总条、B-005 标准费率费用预估与 RD42 候选事实风险分级门禁（UI-DK-22a / P1）（主线已合入交付（commit 985586f56）） | feature | P1 |  | A3 |  | TR-000708 | CP-000388 |
| ADM-ONBOARDING-PREFLIGHT-DONE | 开通向导询盘渠道选择、发布前四项检查与阻断修复及发布后待办工作台（UI-AU-17b）（主线已合入交付（commit e6e309da9）） | feature | P1 |  | A3 |  | TR-000709 | CP-000388 |
| ADM-ONBOARDING-RESUME | 开通向导：显式开始或续读并显示服务端断点（主线已合入交付（commit bb5fbf7ae）） | feature | P1 | FRZ-09、ADM-UI、PKG-13 | A3 |  | TR-000710 | CP-000388 |
| ADM-ONBOARDING-RESUME-IMPORT | 开通向导断点续办、来源导入失败恢复与语种选择（UI-AU-14）（已合入并通过 XR #1552） | feature | P1 |  | A3 |  | TR-000293 | CP-000387 |
| ADM-ONBOARDING-STEP-FOCUS | 开通向导前进或返回成功后将键盘焦点移到当前步骤标题（主线已合入交付（commit 29e8ad34c）） | fix | P2 | FRZ-09、ADM-UI | A3 |  | TR-000711 | CP-000388 |
| ADM-ONBOARDING-STYLE-PREVIEW | 开通向导风格预览（A/B/C 方案、水印预览与版式切换，UI-AU-17a）（已合入并通过 XR #1553） | feature | P1 |  | A3 |  | TR-000294 | CP-000387 |
| ADM-ORG-SWITCH-MENU | 商户后台：多租户工作区切换、会话权限即时重载、跨租户前端残留清零与账号安全菜单专页（UI-AU-09 / P1）（主线已合入交付（commit 14833ba29）） | feature | P1 |  | A2 |  | TR-000712 | CP-000388 |
| ADM-OVERLAY-CONFIRM-DIALOG | 商户后台共用高危确认对话框原语与未保存离页/401守卫（UI-OV-01）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 | ADM-UI-PRIMITIVES | I3 |  | TR-000315 | CP-000387 |
| ADM-OVERLAY-TOAST-STEPUP | 商户后台全局 Toast 通知与高危动作二次验证弹窗原语（OG05 + OX01，对应 PR #1216）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I3 |  | TR-000316 | CP-000387 |
| ADM-OWNERSHIP-SUPPORT-GRANT | 所有权转让 24 小时冷静期与客服临时只读授权工作台（UI-AU-10）（主线已合入交付（commit 4a2705dc8）） | feature | P1 |  | A2 |  | TR-000713 | CP-000388 |
| ADM-PARSE-JOB-PROGRESS-UI | 开通向导资料抽取进度与仅重试失败页工作台（UI-DX-11 / W1–W8）（主线已合入交付（commit efd0c9f8a）） | feature | P1 | ADM-MOBILE-SEO-ONBOARDING、ADM-ONBOARDING-RESUME | B1 |  | TR-000714 | CP-000388 |
| ADM-PAYMENT-REFUND-DIALOGS | 收款原路退款、OX01 6位TOTP二次验证门禁、线下水单二步对账、24h冷静期与PSP诚实态工作台（UI-OV-09c）（主线已合入交付（commit 9b9058a93）） | feature | P1 |  | E3 |  | TR-000715 | CP-000388 |
| ADM-PAYMENT-REQUEST-DETAIL | 商户 D26 收款单详情、6×4=24 操作态矩阵、角色/OX01 二次验证门禁与 RD26/B-008 诚实态工作台（UI-PAY-07 / UI-DK-04b）（主线已合入交付（commit 7ca6236d4）） | feature | P1 |  | E3 |  | TR-000716 | CP-000388 |
| ADM-PAYMENT-REQUEST-DETAIL-API | 收款单详情接口：水单、退款、争议四态（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000317 | CP-000387 |
| ADM-PAYMENTS-LIST-DRAWER-UI | 商户后台收款请求列表、状态筛选与详情抽屉闭环（UI-DX-14 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | E3 |  | TR-000318 | CP-000387 |
| ADM-PRIVACY-DSAR-UI | 商户后台：数据主体请求 DSAR（查阅 / 可携带导出 / 资料更正 / 账户删除）、二次验证与法律保留阻断专页（UI-DX-04 / P1）（主线已合入交付（commit 36416d73b）） | feature | P1 |  | I5 |  | TR-000717 | CP-000388 |
| ADM-PROD | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-prod-asset-links-tests.json）） | feature | P2 |  |  |  | TR-000718 | CP-000388 |
| ADM-PROD-ASSET-LINKS | 商户后台：按商品分页读取已关联的媒体与文件（主线已合入交付（commit 5e2367789）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B4 |  | TR-000719 | CP-000388 |
| ADM-PROD-ATTRIBUTE-ENTRY | 产品桌面工作台直达既有自定义属性页并按固定来源返回（主线已合入交付（commit eb2d1d6be）） | feature | P1 | FRZ-09、ADM-UI | B6 |  | TR-000720 | CP-000388 |
| ADM-PROD-COPY-GET | 商户后台按商品编号及指定语言读取已存文案（主线已合入交付（commit cd26cdd79）） | feature | P1 | FRZ-09、PKG-04、PKG-08、PKG-34 | B4 |  | TR-000721 | CP-000388 |
| ADM-PROD-COPY-PUT | 商户后台：按已读基线保存草稿商品单种语言文案的 PUT 接口（主线已合入交付（commit f4f27f7b6）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B4 |  | TR-000722 | CP-000388 |
| ADM-PROD-CUSTOM-ATTRIBUTE | 商户后台：从 M11 进入并确认创建商品和变体的自定义属性定义（主线已合入交付（commit b3819b698）） | feature | P1 | FRZ-09、ADM-UI、PKG-01 | B6 |  | TR-000723 | CP-000388 |
| ADM-PROD-DETAIL-GET | 商户后台：按商品编号读取本租户单件商品的七项主数据（主线已合入交付（commit 195b03131）） | feature | P1 | FRZ-09、PKG-18、PKG-34 | B4 |  | TR-000724 | CP-000388 |
| ADM-PROD-DETAIL-TABS | 产品详情抽屉依据实际选中分区显示内容，不跨区复用参数面板（主线已合入交付（commit 427221f9a）） | fix | P2 | FRZ-09、ADM-UI | B4 |  | TR-000725 | CP-000388 |
| ADM-PROD-DRAFT-SAVE-GUARD | 目录新建产品抽屉未接草稿保存时不能用关闭假代保存（主线已合入交付（commit aaf1be583）） | fix | P1 | FRZ-09、ADM-UI | B4 |  | TR-000726 | CP-000388 |
| ADM-PROD-DRAWER-FOCUS | 产品工作台关闭详情或导入抽屉后将键盘焦点还给本次实际入口（主线已合入交付（commit 6b20df9c4）） | fix | P2 | FRZ-09、ADM-UI | B4 |  | TR-000727 | CP-000388 |
| ADM-PROD-IMPORT-SELECTION | 产品目录导入抽屉只显示本次选取数量，关闭再开不沿用旧选择（主线已合入交付（commit c97ee69d0）） | fix | P1 | FRZ-09、ADM-UI | B4 |  | TR-000728 | CP-000388 |
| ADM-PROD-PACK-PREVIEW | 产品页只读查看行业包锁定版本及候选品类差异（主线已合入交付（commit f51a1eae3）） | feature | P1 | FRZ-09、ADM-UI | B6 |  | TR-000729 | CP-000388 |
| ADM-PROD-PACK-SESSION | 商品页重新取得会话并生成视图后不沿用旧行业包预览（主线已合入交付（commit f33b1b2f1）） | fix | P1 | FRZ-09、ADM-UI、PKG-04 | B6 |  | TR-000730 | CP-000388 |
| ADM-PROD-RELATION-SWITCH-QA | 商户后台：锁定同账号切换租户后商品关联的读写权限（主线已合入交付（lock .eng/test-locks/adm-prod-relation-switch-qa-tests.json）） | review | P1 | FRZ-09、PKG-04、PKG-08 | B4 |  | TR-000731 | CP-000388 |
| ADM-PROD-VARIANT-ASSET-QA | 商户商品规格与素材关联的独立分页联验（主线已合入交付（commit bb058c0a9）） | review | P1 | FRZ-09、PKG-18 | B4 |  | TR-000732 | CP-000388 |
| ADM-PRODUCT-CONTENT-STATES | 商户后台商品内容来源核验、包装规格、有效期到期、不公开隔离与版本对比专页（主线已合入交付（commit a1a80c54e）） | feature | P1 |  | B2 |  | TR-000733 | CP-000388 |
| ADM-PSP-ONBOARDING | 收款渠道只写掩码凭据、沙箱 Webhook 完整性诊断、RD45 三项门禁与 OX01 切正式工作台（UI-DK-06）（主线已合入交付（commit 2ee98201b）） | feature | P1 |  | E3 |  | TR-000734 | CP-000388 |
| ADM-PUSH-DEVICES-ESCALATION-UI | 推送设备管理、询盘超时升级路由与个人免打扰设置专页闭环（UI-MB-09 + UI-DK-26 / P1）（主线已合入交付（commit 2c2373aa2）） | feature | P1 |  | A6 |  | TR-000735 | CP-000388 |
| ADM-QUOTE | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-quote-dispute-evidence-tests.json）） | feature | P2 |  |  |  | TR-000736 | CP-000388 |
| ADM-QUOTE-DISPUTE-EVIDENCE | 商户报价与收款：中英文只读核对已记录的争议举证清单及截止时间（主线已合入交付（commit 66047b939）） | feature | P1 | ADM-UI、PKG-11 | E4 |  | TR-000737 | CP-000388 |
| ADM-QUOTE-EDITOR-STATES | 商户后台：报价单详情编辑器无损 BigInt 计价、PDF 双类预览失败保留重试、409 版本冲突弹窗、旧版已替代台账与权限发送门禁（UI-DK-04a / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | E1 |  | TR-000319 | CP-000387 |
| ADM-QUOTE-PRICE-SOURCE-GUARD | 报价草稿价格来源守卫（F04）与移除硬编码贸易条款（UI-DX-13）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | LAUNCH-P0-ADMIN-CORE-WIRING、ADM-DESK-SALES | E1 |  | TR-000321 | CP-000387 |
| ADM-RECON-REFUNDS | 对账流水主工作台、水单核销三态、无损 BigInt 退款上限校验、OX01 二次验证与机构回执时间线（UI-DK-05）（主线已合入交付（commit 7f1be9f71）） | feature | P1 |  | E3 |  | TR-000738 | CP-000388 |
| ADM-RECONCILE-REFUND-DISPUTE | 商户水单核销财务门禁、二次验证全额部分退款与争议举证倒计时三回执专页（主线已合入交付（commit 38f1e7b05）） | feature | P1 |  | E3 |  | TR-000739 | CP-000388 |
| ADM-RELEASE-QA-ROLLBACK-UI | 商户后台版本质检四维差距检视与原生 <dialog> 安全回滚工作台（UI-DK-09 + UI-OV-12 / P1）（主线已合入交付（commit 75b250897）） | feature | P1 |  | C6 |  | TR-000740 | CP-000388 |
| ADM-ROLES-DEVICES-UI | 角色权限矩阵、全局无权说明与移除成员会话吊销工作台（UI-AU-08）（主线已合入交付（commit c0f1a029f）） | feature | P1 |  | A2 |  | TR-000741 | CP-000388 |
| ADM-ROUTE-STATE-BOUNDARIES | 商户后台通用路由加载/出错边界原语（RouteSkeleton / RouteError）及 6 核心路由分段挂载（主线已合入交付（commit 51516f9fd）） | feature | P1 |  | I3 |  | TR-000742 | CP-000388 |
| ADM-SELF-DIAGNOSTICS-UI | 商户后台 /help/diagnostics 一键自助诊断工作台（UI-AU-13 / P1）（主线已合入交付（commit 4022f9594）） | feature | P1 |  | A7 |  | TR-000743 | CP-000388 |
| ADM-SEO-LOCALIZED-META | SEO 逐页编辑按页面与语种隔离本地标题、描述及预览反馈（主线已合入交付（commit a126c945e）） | fix | P1 | FRZ-09、ADM-UI | C9 |  | TR-000744 | CP-000388 |
| ADM-SEO-META-REDIRECT-API | SEO 逐页 meta 与 301 重定向读写接口（主线已合入交付（commit 88984c9ee）） | feature | P1 |  |  |  | TR-000745 | CP-000388 |
| ADM-SEO-PAGE-META | 页面级 SEO Meta 与站点标题模板配置专页工作台（UI-SEO-01）（主线已合入交付（commit dfde076b1）） | feature | P1 |  | C9 |  | TR-000746 | CP-000388 |
| ADM-SEO-REDIRECT-CHAINS | SEO 工作台手填 301 草稿阻止多跳成环并预览最终目标（主线已合入交付（commit b09f02eef）） | fix | P1 | FRZ-09、ADM-UI | C9 |  | TR-000747 | CP-000388 |
| ADM-SEO-REDIRECTS | 301/302 重定向规则配置、有向图环路校验、批量 CSV 预检与在线路径解析模拟器工作台（UI-SEO-02）（主线已合入交付（commit 1011c2bb0）） | feature | P1 |  | C9 |  | TR-000748 | CP-000388 |
| ADM-SEO-STATE-FRAMES | 补齐 SEO 工作台状态画框与校验反馈（主线已合入交付（commit 07e885202）） | fix | P1 |  | C9 |  | TR-000749 | CP-000388 |
| ADM-SEO-TABS-KEYBOARD | SEO 工作台四个横排标签支持左右键循环切换与单个 Tab 停靠点（主线已合入交付（commit 54d28e270）） | fix | P1 | FRZ-09、ADM-UI | C9 |  | TR-000750 | CP-000388 |
| ADM-SET | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（review docs/engineering/reviews/ADM-SETTINGS-MEMBERS-AUDIT-cross-review.md）） | feature | P2 |  |  |  | TR-000751 | CP-000388 |
| ADM-SETTINGS-CHANGELOG | A7 商户在设置中查看当前后台语言的已发布更新日志（主线已合入交付（commit 2a1a17204）） | feature | P1 | FRZ-09、ADM-UI | A7 |  | TR-000752 | CP-000388 |
| ADM-SETTINGS-COMPANY-NUMBERS | Dot4：公司资料显示已确认的员工人数（主线已合入交付（commit 8b5f08524）） | fix | P1 | FRZ-04、FRZ-09、ADM-UI | B3 |  | TR-000753 | CP-000388 |
| ADM-SETTINGS-INBOX | 设置页按需只读本人的最近站内消息摘要（主线已合入交付（commit 078730d9e）） | feature | P1 | FRZ-09、ADM-UI | A6 |  | TR-000754 | CP-000388 |
| ADM-SETTINGS-INQUIRY-PREFS | A6 商户在设置中按需查看本人两类询盘的摘要和免打扰偏好（主线已合入交付（commit 71b489901）） | feature | P1 | FRZ-09、ADM-UI | A6 |  | TR-000700 | CP-000388 |
| ADM-SETTINGS-KYB-STATUS | Dot4：设置页企业验证进度与店主查询结果一致（主线已合入交付（commit ed6609902）） | fix | P1 | FRZ-04、FRZ-09、ADM-UI | A4 |  | TR-000755 | CP-000388 |
| ADM-SETTINGS-LOGO-PREFLIGHT | 商户设置按需预检当前品牌标志的像素尺寸与派生记录（主线已合入交付（commit b3b888e09）） | feature | P1 | FRZ-09、ADM-UI、PKG-08 | B3 |  | TR-000756 | CP-000388 |
| ADM-SETTINGS-MEMBERS-AUDIT | 商户后台成员与权限管理、企业验证提交与审计日志受控导出专页（主线已合入交付（commit 0d4de189c）） | feature | P1 |  | A1 |  | TR-000757 | CP-000388 |
| ADM-SETTINGS-PROFILE-SAVE | 商户端设置：企业基本资料保存四态、通知偏好矩阵与免打扰窗口、品牌色对比度硬门禁与自托管字体专页（UI-DK-19 / P1）（主线已合入交付（commit b2d90dc16）） | feature | P1 |  | B3 |  | TR-000758 | CP-000388 |
| ADM-SETTINGS-SECURITY | 商户后台登录设备会话管理、通行密钥（WebAuthn）能力降级与一键全脱敏自助诊断工单专页（主线已合入交付（commit fcde169e9）） | feature | P1 |  | A1 |  | TR-000759 | CP-000388 |
| ADM-SETTINGS-TOTP-RECOVERY | 商户后台：两步验证（TOTP）真实绑定、纯本地 SVG 二维码与 10 个一次性恢复码专页（UI-AU-02 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000322 | CP-000387 |
| ADM-SHARE-PREVIEW-WEEKLY | 商户后台：网站限时预览分享链接生成吊销与经营周报收件人发送专页（P1）（主线已合入交付（commit 177beb4d1）） | feature | P1 |  | C1 |  | TR-000760 | CP-000388 |
| ADM-SIGNUP-VERIFY-TENANT | 商户后台：公开开户邮箱 6 位码核验、协议逐份勾选与建租户工作台（UI-AU-05b）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000323 | CP-000387 |
| ADM-SITE-MAINTENANCE-CONSOLE-UI | 商户后台站点维护台：运行交付总览、单页语种覆盖检视与已保存版本差异对比工作台（UI-DK-07 / P1）（主线已合入交付（commit f6d490ebc）） | feature | P1 |  | C3 |  | TR-000761 | CP-000388 |
| ADM-SITE-PAGE-SLOT-GUARD | 站点页面管理：防止静态页面槽位的去编辑误开首页（主线已合入交付（commit 9be8dd1dc）） | fix | P1 | FRZ-09、ADM-UI | C3 |  | TR-000762 | CP-000388 |
| ADM-SITE-PAGES-LIVE | 商户后台：站点真实页面清单、主题深链、页面级 Meta 乐观锁保存与隐私同意统计联动工作台（UI-DK-07 / P1）（主线已合入交付（commit cf9c89df8）） | feature | P1 |  | C3 |  | TR-000763 | CP-000388 |
| ADM-SITE-TEMPLATE-CENTER | 商户后台：站点模板中心十行业 × 明暗双维筛选、询盘强调配色切换、八页套件预览与原生 dialog 换用草稿确认专页（P1）（主线已合入交付（commit 7e6261ae5）） | feature | P1 |  | C1 |  | TR-000764 | CP-000388 |
| ADM-STYLE-PREVIEW-GENERATION-RECEIPT | 开通风格预览只展示有证据的 AI 草稿回执（主线已合入交付（commit 683d26103）） | fix | P2 |  | A3 |  | TR-000765 | CP-000388 |
| ADM-SUPPORT-TICKET-PROGRESS | Dot4：从普通工单回执手动刷新本人处理进展（主线已合入交付（commit 8ed5e78be）） | feature | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-15、PKG-18 | A7 |  | TR-000766 | CP-000388 |
| ADM-SUPPORT-TICKET-PROGRESS-INTAKE-DOT5 | 核对商户能否从工单回执按原编号刷新进展（主线已合入交付（commit be243cb9d）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-15、PKG-18 | A7 |  | TR-000767 | CP-000388 |
| ADM-SUPPORT-TICKET-RECEIPT-TIMEOUT | Dot4：普通工单的提交等待时限覆盖回执正文读取（主线已合入交付（commit ca8caa57f）） | fix | P1 | FRZ-09、ADM-UI、PKG-18 | A7 |  | TR-000768 | CP-000388 |
| ADM-SUPPORT-TICKET-SUBMIT | 商户后台提交普通工单并显示真实回执（主线已合入交付（commit 75196c81a）） | feature | P1 | FRZ-09、ADM-UI、PKG-18 | A7 |  | TR-000769 | CP-000388 |
| ADM-TEAM-ROLES-INVITE | 商户后台：团队成员角色权限矩阵、最后一位所有者防锁定硬保护与邮箱邀请撤销重发工作台（UI-DK-10 / P1）（主线已合入交付（commit 0cc497856）） | feature | P1 |  | A2 |  | TR-000770 | CP-000388 |
| ADM-THEMES-EDITGUARD | 后台主题接入 T03-T10 与编辑器实拍位素材守卫（主线已合入交付（commit 956ed4c23）） | feature | P1 |  |  |  | TR-000771 | CP-000388 |
| ADM-TOKENS-A11Y-FIX | 编辑器 Tokens v2 色值变量统一、Button 触控目标 >=44px 与官网事件详情 404 状态码核验（主线已合入交付（commit cede861cc）） | fix | P1 |  |  |  | TR-000772 | CP-000388 |
| ADM-UI | 后台接 shadcn/ui + Magic UI + motion，替换手写外壳组件 | feature | P2 | FRZ-09 | A2 |  | TR-000241、TR-000242 | CP-000374 |
| ADM-UI-BUTTON-PRESSED | 商户后台：登录、语言切换与退出按钮按下态（主线已合入交付（commit 418955eee）） | fix | P2 | FRZ-09、ADM-UI |  |  | TR-000773 | CP-000388 |
| ADM-UI-FORM-PROGRESS | 补齐 radix-ui 通用表单原语与四态 Progress（UI-DS-02）（主线已合入交付（commit 73407068b）） | feature | P1 |  | C5 |  | TR-000774 | CP-000388 |
| ADM-UI-MOUNT-CLOSEOUT | 未挂载 UI 组件收口：编辑器区块属性面板、手机询盘更多底部弹层与内容工作台入口（主线已合入交付（commit 8fa861f34）） | feature | P1 |  |  |  | TR-000775 | CP-000388 |
| ADM-UI-PRIMITIVES | 商户后台补齐 Figma 2286:261 共用原语与 DataRow（基于 radix-ui）（主线已合入交付（commit 9c6b23975）） | feature | P2 | FRZ-09、ADM-UI |  |  | TR-000563 | CP-000388 |
| ADM-UI-TOKENS-SYNC | 三端令牌/7档字号/浮层动效统一、全站 Button 按下态与 Edge instrumentation 守卫（主线已合入交付（commit f3f6fc34e）） | fix | P2 | FRZ-09、ADM-UI、ADM-UI-BUTTON-PRESSED |  |  | TR-000776 | CP-000388 |
| ADM-WALLET | 商户后台业务页面：询盘、客户、报价、产品、事实、素材、营销、钱包、设置（接真实库）（PR #73 补登）（主线已合入交付（lock .eng/test-locks/adm-wallet-billing-invoices-ui-tests.json）） | feature | P2 |  |  |  | TR-000777 | CP-000388 |
| ADM-WALLET-BILLING-INVOICES-UI | 商户后台 /wallet/billing 钱包账单明细、发票历史与样票核对工作台（UI-DK-17 / P1）（主线已合入交付（commit d927acf3a）） | feature | P1 |  | A5 |  | TR-000778 | CP-000388 |
| ADM-WALLET-BUDGET-INVOICE | 月度预算上限与零余额提醒联动、自动充值阈值与支付未接入诚实守卫、税务开票抬头与版本价目表工作台（UI-OV-06b）（主线已合入交付（commit f4a8514bb）） | feature | P1 |  | A5 |  | TR-000779 | CP-000388 |
| ADM-WALLET-BUDGET-OVERRUN-UI | 商户后台：钱包总分项预算、超额停顿二次确认续跑、任务前八态估价与自动充值工作台（P1）（主线已合入交付（commit d6fca2a16）） | feature | P1 |  | A5 |  | TR-000780 | CP-000388 |
| ADM-WALLET-INVOICE-UNCONNECTED | 钱包账单页区分未读取历史与真实空表，开票入口仅显示说明（主线已合入交付（commit 64dbcf75c）） | fix | P1 | FRZ-09、ADM-UI | A5 |  | TR-000781 | CP-000388 |
| ADM-WALLET-LIVE | 商户钱包用量流水分页单笔详情、零余额可用功能引导、开票税号校验申请与账单争议调整分录专页（主线已合入交付（commit bcfc0816d）） | feature | P1 |  | A5 |  | TR-000782 | CP-000388 |
| ADM-WALLET-REFUND-DISPUTE | 钱包未用余额原路退回、单笔消耗账单争议、任务超额授权与高敏二次验证工作台（UI-OV-06c）（主线已合入交付（commit 44d5edad7）） | feature | P1 |  | A5 |  | TR-000783 | CP-000388 |
| ADM-WALLET-REFUND-INVOICE-API | 钱包退款、争议与开票接口（主线已合入交付（commit 416c6a48c）） | feature | P1 |  |  |  | TR-000784 | CP-000388 |
| ADM-WALLET-REFUND-INVOICE-UI | 未用余额退款、单笔消耗争议回执、开票申请与已开具样票安全预览工作台（主线已合入交付（commit dcec165f7）） | feature | P1 |  | A5 |  | TR-000785 | CP-000388 |
| ADM-WALLET-TOPUP | 钱包充值支付全状态工作台、对公银行转账水单核对队列、待到账余额隔离与 B-007 诚实守卫（UI-OV-06a）（主线已合入交付（commit 7565272cc）） | feature | P1 |  | A5 |  | TR-000786 | CP-000388 |
| ADM-WALLET-TRANSFER-BUDGET-UI | 商户后台钱包转账水单凭证预检、月度预算冻结阈值与超额授权闭环（UI-DX-01..02 / P1）（主线已合入交付（commit d75ecb819）） | feature | P1 |  | A5 |  | TR-000787 | CP-000388 |
| ADM-WALLET-TRANSFER-SLIP-UI | 商户后台：钱包概览未连接诚实展示、对公转账凭证三态回执与版本化价目表专页（P1）（主线已合入交付（commit 042af325c）） | feature | P1 |  | A5 |  | TR-000788 | CP-000388 |
| AUTH-MERCHANT-SESSION-FACTOR-PG | M-A1 商户真实身份会话、0105 auth_factor、恢复码与 login_event 接入 PG 仓储（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000324 | CP-000387 |
| B1-APPLIANCE-CSV-QA-DOT5 | 锁定家电目录 CSV 导入规范化与来源保留（主线已合入交付（commit 6f2627c69）） | review | P1 | PKG-01、PKG-07 | B1 |  | TR-000789 | CP-000388 |
| B1-CANDIDATE-SUBJECT-FILTER | 候选事实过滤未定义的主体类型，保留后续有效商品行（主线已合入交付（lock .eng/test-locks/b1-candidate-subject-filter-tests.json）） | fix | P2 | PKG-07 | B1 |  | TR-000790 | CP-000388 |
| B1-CSV-ENUM-OPTION | 产品表按行业包中英文选项还原灯具安装方式（主线已合入交付（commit 9870793bd）） | fix | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  | TR-000791 | CP-000388 |
| B1-CSV-ENUM-OPTION-INTAKE-DOT5 | 核验并登记商品表安装方式中英文枚举导入缺口（主线已合入交付（commit 58ce2680f）） | review | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  | TR-000792 | CP-000388 |
| B1-CSV-LEAD-TIME-INTAKE-DOT5 | 核验并登记商品表标准交期区间丢失周天单位（主线已合入交付（commit 1fe7f44ff）） | review | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  | TR-000793 | CP-000388 |
| B1-CSV-LEAD-TIME-RANGE | 商品表导入时将以周或天表示的交期区间统一为天（主线已合入交付（lock .eng/test-locks/b1-csv-lead-time-range-tests.json）） | fix | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  | TR-000794 | CP-000388 |
| B1-LEAD-TIME-BUYER-DOT5 | 验收同名交期表只改周天表头后来源与买家承诺同步换版（主线已合入交付（commit f4a4afa15）） | review | P1 | FRZ-04、FRZ-05、PKG-01、PKG-03、PKG-07、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B1 |  | TR-000795 | CP-000388 |
| B1-MIXED-SOURCE-REPLY-DOT5 | 验收同款灯具从旧站与商户导出表各选一项参数后，询盘草稿只引用已确认版本（主线已合入交付（commit 3ff16cdc4）） | review | P1 | PKG-04、PKG-07、PKG-08、PKG-10、PKG-13、PKG-15、PKG-27 | B1 |  | TR-000796 | CP-000388 |
| B1-MODEL-IDENTIFIER-TEXT | 向导与外部资料导入按文本保留产品型号和前导零（主线已合入交付（lock .eng/test-locks/b1-model-identifier-text-tests.json）） | fix | P2 | PKG-07、PKG-08、PKG-13 | B1 |  | TR-000797 | CP-000388 |
| B1-MODEL-SPEC-PUBLISH-DOT5 | 锁定表格型号文本从向导到买家规格页（主线已合入交付（commit e8c2dee4a）） | review | P1 | FRZ-05、PKG-07、PKG-08、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25 | B1 |  | TR-000798 | CP-000388 |
| B1-MULTIMODEL-SOURCE-INTAKE-DOT5 | 核验同一外部资料内两款商品的型号、功率与起订量归属（主线已合入交付（commit cddfbe5c2）） | review | P1 | PKG-07 | B1 |  | TR-000799 | CP-000388 |
| B1-MULTIMODEL-SOURCE-SCOPE | 外部资料按显式型号分段归属商品候选事实（主线已合入交付（commit f79b9ec80）） | fix | P1 | PKG-07 | B1 |  | TR-000800 | CP-000388 |
| B1-OEM-BOOLEAN | 商品表区分支持定制、不支持和待确认（主线已合入交付（commit 48ed9fcab）） | fix | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  | TR-000801 | CP-000388 |
| B1-OEM-BOOLEAN-INTAKE-DOT5 | 核对产品表中定制能力的肯定、否定与待确认值（主线已合入交付（commit b25c91e55）） | review | P1 | FRZ-05、PKG-01、PKG-07 | B1 |  | TR-000802 | CP-000388 |
| B1-PARSE-RETRY-QUEUE | 失败解析的数据库重试排队（PR #177 补登）（主线已合入交付（commit 51f320f37）） | feature | P2 |  | B1 |  | TR-000803 | CP-000388 |
| B1-PARSER-CUSTOMER-LIST-CLASSIFICATION | 进件客户名单保持个人数据级别（PR #318 补登）（主线已合入交付（commit 3f62843b2）） | feature | P2 |  | B1 |  | TR-000804 | CP-000388 |
| B1-PRODUCT-CSV | 产品 CSV 原文导入后端（PR #117 补登）（主线已合入交付（commit 9235439e1）） | feature | P2 |  | B1 |  | TR-000805 | CP-000388 |
| B1-WIZARD-CANDIDATE-IDENTITY-FIX | B1-15 向导导入候选过滤后按原始行绑定事实主体（主线已合入交付（commit ee5cf4400）） | fix | P1 | PKG-07、PKG-08、PKG-13 | B1 |  | TR-000806 | CP-000388 |
| B1-WIZARD-CONTACT-TEXT | 开通向导按文本保留公司联系电话和 WhatsApp 的前导零（主线已合入交付（lock .eng/test-locks/b1-wizard-contact-text-tests.json）） | fix | P2 | PKG-07、PKG-08、PKG-13 | B1 |  | TR-000807 | CP-000388 |
| B1-WIZARD-ROW-TRACE | 向导导入后保留同文件候选的原始条目位置（主线已合入交付（commit 28cf3db27）） | fix | P1 | FRZ-05、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B1 |  | TR-000808 | CP-000388 |
| B1-WIZARD-ROW-TRACE-INTAKE-DOT5 | 核验同一导出表内材质冲突的原始条目定位能否随商户确认保留（主线已合入交付（commit 82417242a）） | review | P1 | FRZ-05、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B1 |  | TR-000809 | CP-000388 |
| B2-CERT-EDITOR-EXPIRY-ACCEPT-DOT5 | 独立验收：证书到期联动已确认事实和编辑器预检（主线已合入交付（commit cc1110aaf）） | review | P1 | FRZ-04、FRZ-05、PKG-08、PKG-34 | B2 |  | TR-000810 | CP-000388 |
| B2-CERT-LIVE-WITHDRAW | 巡检后自动撤下已发布的过期证书徽章并重发（主线已合入交付（commit 052e32fcb）） | fix | P1 | FRZ-05、PKG-08、PKG-09、PKG-12、PKG-13、PKG-14、PKG-16、PKG-19、PKG-22、PKG-25 | B2 |  | TR-000811 | CP-000388 |
| B2-CERT-LIVE-WITHDRAW-INTAKE-DOT5 | 核验已发布证书到期巡检后买家徽章能否自动撤下（主线已合入交付（commit 4efe5a2c3）） | review | P1 | FRZ-05、PKG-08、PKG-09、PKG-12、PKG-13、PKG-14、PKG-16、PKG-19、PKG-22、PKG-25 | B2 |  | TR-000812 | CP-000388 |
| B2-CSV-SPEC-HANDOFF-DOT5 | 验收灯具原始 CSV 规格换算、商户确认与买家页交接（主线已合入交付（commit 48e7aa667）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-09、PKG-13、PKG-15、PKG-16、PKG-22、PKG-25 | B2 |  | TR-000813 | CP-000388 |
| B2-EDITOR-FACT-EXPIRY-GATE | 首页编辑器对齐事实有效期（PR #206 补登）（主线已合入交付（commit f37468bbc）） | feature | P2 |  | B2 |  | TR-000814 | CP-000388 |
| B2-FACT-CHINESE-RANK-CLAIMS | 将明确的全球、世界、全国及行业第一或最大中文声明纳入候选事实高风险下限（主线已合入交付（lock .eng/test-locks/b2-fact-chinese-rank-claims-tests.json）） | fix | P2 | FRZ-05、PKG-08 | B2 |  | TR-000815 | CP-000388 |
| B2-FACT-CONFIRM-CALENDAR-DATE | 确认商户事实前校验确认时间的原始日历日期（主线已合入交付（lock .eng/test-locks/b2-fact-confirm-calendar-date-tests.json）） | fix | P2 | FRZ-05、PKG-08 | B2 |  | TR-000816 | CP-000388 |
| B2-FACT-CONFIRM-RPC-TIME | 商户事实确认只在省略时间时使用默认值（主线已合入交付（lock .eng/test-locks/b2-fact-confirm-rpc-time-tests.json）） | fix | P2 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-15 | B2 |  | TR-000817 | CP-000388 |
| B2-FACT-EVIDENCE-BOOLEAN-SHAPE | 商户事实证据已提供的一致性与授权标志只接受布尔值（主线已合入交付（commit d1f04e874）） | fix | P2 | PKG-08 | B2 |  | TR-000818 | CP-000388 |
| B2-FACT-HASH-RANK | Correct standalone #1 ranking in candidate facts（PR #252 补登）（主线已合入交付（commit 342884f3a）） | feature | P2 |  | B2 |  | TR-000819 | CP-000388 |
| B2-FACT-READER-TENANT-DAY-PG | 按租户当地日期筛掉已到期的 PostgreSQL 已确认事实（主线已合入交付（lock .eng/test-locks/b2-fact-reader-tenant-day-pg-tests.json）） | fix | P2 | FRZ-04、PKG-18 | B2 |  | TR-000820 | CP-000388 |
| B2-FACT-RISK-READ | 以数据库为事实风险等级来源（PR #133 补登）（主线已合入交付（commit 3b862db66）） | feature | P2 |  | B2 |  | TR-000821 | CP-000388 |
| B2-FACT-TRADITIONAL-CLAIMS | 识别繁体中文候选事实中的原产地与第一名声明（主线已合入交付（lock .eng/test-locks/b2-fact-traditional-claims-tests.json）） | fix | P2 | PKG-08 | B2 |  | TR-000822 | CP-000388 |
| B2-FACT-USAGE-SQL | 记录报价、回复、帖子对事实的引用（PR #125 补登）（主线已合入交付（commit f8584112c）） | feature | P2 |  | B2 |  | TR-000277 | CP-000388 |
| B2-FOUNDING-EVIDENCE-READBACK-DOT5 | 验收成立年份更正时登记证据、商户确认与企业档案读回一致（主线已合入交付（commit 3fac688a5）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | B2 |  | TR-000823 | CP-000388 |
| B2-HOLDER-STATEMENT-RPC-DOT5 | 锁定自持与代工证书的声明口径从登记到事实导出（主线已合入交付（commit 5d37a09cf）） | review | P1 | PKG-04、PKG-08、PKG-15、PKG-27 | B2 |  | TR-000824 | CP-000388 |
| B2-IMPORT-CHOICE-RPC-DOT5 | 锁定两款商品冲突规格按来源分别确认与导出（主线已合入交付（commit 0aad6aaaa）） | review | P1 | FRZ-05、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B2 |  | TR-000825 | CP-000388 |
| B2-MOQ-UNIT-CONSENSUS-DOT5 | 验收起订量只改单位时保留已确认箱规和其他商品（主线已合入交付（commit 9f53ca2ac）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B2 |  | TR-000826 | CP-000388 |
| B2-MOUNTING-CONSENSUS-DOT5 | 核验双语目录中同义安装方式不误报冲突、异义仅归对应型号（主线已合入交付（commit 7cf121f00）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B2 |  | TR-000827 | CP-000388 |
| B2-ORIGIN-EVIDENCE-REVISION-DOT5 | 验收同批两款商品仅一款修订原产地时证据与确认历史逐版留存（主线已合入交付（commit 462c46ecb）） | review | P1 | PKG-04、PKG-08、PKG-15、PKG-27 | B2 |  | TR-000828 | CP-000388 |
| B2-POWER-RISK-FLOOR | B2 商户候选事实采用内置额定功率属性的风险下限（主线已合入交付（commit 4da7a0565）） | fix | P2 | FRZ-05、PKG-01、PKG-08 | B2 |  | TR-000829 | CP-000388 |
| B2-PRODUCT-IMPACT-RELEASE-DOT5 | 验收家电净重修订的引用清单与双语买家实际变更对账（主线已合入交付（commit 4773db693）） | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-07、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | B2 |  | TR-000830 | CP-000388 |
| B2-RANGE-RECEIPT-PUBLISH-DOT5 | 验收商品区间与日期从确认回执到双语买家详情和站内索引（主线已合入交付（commit ec1297fdb）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B2 |  | TR-000831 | CP-000388 |
| B2-WIZARD-REIMPORT-QA-DOT5 | 锁定向导二次导入事实需要确认才生效（主线已合入交付（commit 8568c1da8）） | review | P1 | PKG-08、PKG-13 | B2 |  | TR-000832 | CP-000388 |
| B2-WIZARD-SPEC-PUBLISH-QA-DOT5 | 锁定商品确认事实替换时旧发布保留、修复引用后再切换（主线已合入交付（commit b1767408e）） | review | P1 | FRZ-05、PKG-07、PKG-08、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25 | B2 |  | TR-000833 | CP-000388 |
| B3-AFTERSALES-RECEIPT-DOT5 | 验收质保与售后审计失败时整对回滚、重试后商户读回一致（主线已合入交付（commit fd872e6cf）） | review | P1 | FRZ-04、PKG-18、ADM-UI | B3 |  | TR-000834 | CP-000388 |
| B3-BILINGUAL-PENDING-RETIRE-DOT5 | 锁定中英首页逐语种撤下过期资料后待同步清单才清零（主线已合入交付（commit 3919e8535）） | review | P1 | FRZ-04、FRZ-09、ADM-UI、PKG-18、PKG-30 | B3 |  | TR-000835 | CP-000388 |
| B3-BRAND-FONT-CHOICE-PG | 商户独立保存品牌标题和正文字体（PR #297 补登）（主线已合入交付（commit e1ec922e2）） | feature | P2 |  | B3 |  | TR-000836 | CP-000388 |
| B3-BRAND-LOGO-ASSET-KIND-PG | 企业标志不接受视频或普通文件（PR #243 补登）（主线已合入交付（commit 06d994a72）） | feature | P2 |  | B3 |  | TR-000837 | CP-000388 |
| B3-BRAND-VOICE-PG | 企业品牌语气 PostgreSQL 仓储（PR #124 补登）（已合入并通过 XR #1533） | feature | P2 |  | B3 |  | TR-000276 | CP-000387 |
| B3-COMPANY-IDENTITY-PG | 企业身份字段持久化（PR #153 补登）（主线已合入交付（commit 4c10b6a77）） | feature | P2 |  | B3 |  | TR-000838 | CP-000388 |
| B3-COMPANY-INCOTERMS-EDIT | 企业档案常用贸易术语读写（PR #204 补登）（主线已合入交付（commit 641b03f37）） | feature | P2 |  | B3 |  | TR-000839 | CP-000388 |
| B3-COMPANY-NUMERIC-PROFILE-READ | 商户读取已确认有效的企业档案数字（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | B3 |  | TR-001759 | CP-000389 |
| B3-COMPANY-PORTS-PG | 商户企业档案独立保存常用港口（PR #240 补登）（主线已合入交付（commit 2c7e97f4c）） | feature | P2 |  | B3 |  | TR-000840 | CP-000388 |
| B3-COMPANY-SAMPLE-POLICY-PG | 企业样品政策独立保存（PR #239 补登）（主线已合入交付（commit 732b840e9）） | feature | P2 |  | B3 |  | TR-000841 | CP-000388 |
| B3-COMPANY-STORY-CONFIRM-PG | B3-07 商户公司故事确认写入口（主线已合入交付（commit fb979d9a9）） | feature | P2 | FRZ-04、PKG-34、PKG-30 | B3 |  | TR-000842 | CP-000388 |
| B3-COMPANY-STORY-EDIT-BASELINE-PG | 同一快照读取可编辑的企业故事原文与版本（主线已合入交付（lock .eng/test-locks/b3-company-story-edit-baseline-pg-tests.json）） | feature | P2 | FRZ-04、PKG-30、PKG-34 | B3 |  | TR-000843 | CP-000388 |
| B3-COMPANY-STORY-REVIEW-READ | 商户读取企业故事及确认时间（PR #237 补登）（主线已合入交付（commit df58c0eff）） | feature | P2 |  | B3 |  | TR-000278 | CP-000388 |
| B3-COMPANY-STORY-ZH-TW-LABELS | 繁体中文企业故事使用繁体事实标签（PR #284 补登）（主线已合入交付（commit 34c710965）） | feature | P2 |  | B3 |  | TR-000844 | CP-000388 |
| B3-COMPANY-WARRANTY-AFTER-SALES-PG | 原子保存质保与售后条款（PR #242 补登）（已合入并通过 XR #1551） | feature | P2 |  | B3 |  | TR-000280、TR-000281、TR-000282 | CP-000387 |
| B3-CONTACTS-PG | 企业联系人持久化与公开字段筛选（PR #130 补登）（主线已合入交付（commit 00ae0bc70）） | feature | P2 |  | B3 |  | TR-000845 | CP-000388 |
| B3-FACTORY-GALLERY-DELETE-CLEANUP | 素材删除后移出工厂相册（PR #286 补登）（主线已合入交付（commit 105b18ccb）） | feature | P2 |  | B3 |  | TR-000846 | CP-000388 |
| B3-FACTORY-GALLERY-REASSIGN | 工厂相册照片改组后移出原组（PR #256 补登）（主线已合入交付（commit ff66da442）） | feature | P2 |  | B3 |  | TR-000847 | CP-000388 |
| B3-FACTORY-GALLERY-RELEASE-DOT5 | 验收工厂实拍重新分组后双语买家图集的发布边界（主线已合入交付（commit 0a57bdefe）） | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30 | B3 |  | TR-000848 | CP-000388 |
| B3-LOGO-LIGHT-MONOGRAM-CONTRAST | 浅底品牌标志不再白字叠白底（PR #263 补登）（主线已合入交付（lock .eng/test-locks/b3-logo-light-monogram-contrast-tests.json）） | feature | P2 |  | B3 |  | TR-000849 | CP-000388 |
| B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 | 独立验收：企业数字替代确认联动档案、待同步清单和编辑器预检（主线已合入交付（commit 70e8ee7e4）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-08、PKG-34 | B3 |  | TR-000850 | CP-000388 |
| B3-PALETTE-FONT-HANDOFF-DOT5 | 验收品牌配色校正后编辑选字体不回退对比度（主线已合入交付（commit c5a4db4b5）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-34 | B3 |  | TR-000851 | CP-000388 |
| B3-PHONE-DISCLOSURE-RELEASE-DOT5 | 验收向导确认的业务电话按商户逐项公开选择进入和退出双语页脚（主线已合入交付（commit a853bcb35）） | review | P1 | FRZ-04、FRZ-05、PKG-03、PKG-04、PKG-07、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B3 |  | TR-000852 | CP-000388 |
| B3-PROFILE-DISCRETE-COUNTS | 企业档案年份与产线数仅接受整数（PR #221 补登）（主线已合入交付（commit 9b138b98f）） | feature | P2 |  | B3 |  | TR-000853 | CP-000388 |
| B3-PROFILE-PENDING-SYNC-CONFIRMED-ONLY | 企业数字仅在确认替代后提示页面待同步（PR #282 补登）（主线已合入交付（commit 6bd53013d）） | feature | P2 |  | B3 |  | TR-000854 | CP-000388 |
| B3-PROFILE-STORY-FRESHNESS-DOT5 | 验收企业数字更正经确认后才进入三语公司故事草稿（主线已合入交付（commit e23507a74）） | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | B3 |  | TR-000855 | CP-000388 |
| B3-STORED-BRAND-COLOR-CONTRAST-READ | 检查企业已保存品牌色对的文字对比度（PR #313 补登）（主线已合入交付（commit be30080e1）） | feature | P2 |  | B3 |  | TR-000856 | CP-000388 |
| B3-TERMS-CROSS-EDIT-DOT5 | 锁定企业贸易术语和付款方式交替保存后的整档回读（主线已合入交付（commit 7de6ebc71）） | review | P1 | FRZ-04、FRZ-05、PKG-30、PKG-34 | B3 |  | TR-000857 | CP-000388 |
| B4-ARCHIVE-CATALOG-RESTORE-DOT5 | 验收归档恢复后的商品目录、变体和双语规格书沿用最新确认事实（主线已合入交付（commit 89996b7da）） | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | B4 |  | TR-000858 | CP-000388 |
| B4-BULK-ACTIVATION-COMPLETENESS | 批量上架沿用单件完整度校验（PR #208 补登）（主线已合入交付（commit c4c415969）） | feature | P2 |  | B4 |  | TR-000859 | CP-000388 |
| B4-CARTON-COUNT | 整柜预估在容积整除时不漏掉最后一箱（主线已合入交付（commit 35655b7e8）） | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000860 | CP-000388 |
| B4-CARTON-COUNT-INTAKE-DOT5 | 核验外箱体积恰好整除时的整柜预估件数（主线已合入交付（commit 0b3137c9f）） | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000861 | CP-000388 |
| B4-CATALOG-200-HANDOFF-DOT5 | 验收两百款商品表显式入库后批量移类不串型号、货号与来源（主线已合入交付（commit 15107bb53）） | review | P1 | PKG-01、PKG-07、PKG-08、PKG-30 | B4 |  | TR-000862 | CP-000388 |
| B4-CATEGORY-COPY-SNAPSHOT-DOT5 | 验收三级商品分类译名与草稿文案交错保存后的归属和版本（主线已合入交付（commit 43573f95b）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-18、PKG-34 | B4 |  | TR-000863 | CP-000388 |
| B4-CATEGORY-LOCALIZED-LABELS | 产品分类英简繁名称读写（PR #205 补登）（主线已合入交付（commit 468248ae1）） | feature | P2 |  | B4 |  | TR-000864 | CP-000388 |
| B4-CATEGORY-REPARENT-TREE | 修复产品分类移动后的子树层级（PR #298 补登）（主线已合入交付（commit 8bb911346）） | feature | P2 |  | B4 |  | TR-000865 | CP-000388 |
| B4-CATEGORY-TREE-READ-PG | B4-01 商户只读查询本租户产品分类树层级及顺序（主线已合入交付（commit f6ca8aab0）） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  | TR-000866 | CP-000388 |
| B4-COPY-REVISION-HANDOFF-DOT5 | 验收双人分语言交接商品文案并保留主数据和主图（主线已合入交付（commit 75cd42fc1）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、ADM-UI、PKG-04、PKG-08、PKG-18、PKG-34 | B4 |  | TR-000867 | CP-000388 |
| B4-DRAFT-COPY-REVISION-PG | 保存草稿商品文案时按实质变更追加产品版本（主线已合入交付（lock .eng/test-locks/b4-draft-copy-revision-pg-tests.json）） | fix | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  | TR-000868 | CP-000388 |
| B4-IMAGE-PRESERVE-RPC-DOT5 | 锁定修改商品型号不清除原主图和就绪状态（主线已合入交付（commit 9f2b1258b）） | review | P1 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-15、PKG-27 | B4 |  | TR-000869 | CP-000388 |
| B4-LADDER-EXPIRY-PUBLISH-DOT5 | 验收阶梯价单档到期阻断及换价后双语发布（主线已合入交付（commit 3a5178a45）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B4 |  | TR-000870 | CP-000388 |
| B4-LOCALE-REFRESH-DATASHEET-DOT5 | 验收商品中文改名后英繁文案分批采纳与双语规格书逐版读回（主线已合入交付（commit 4df929b31）） | review | P1 | PKG-08、PKG-30 | B4 |  | TR-000871 | CP-000388 |
| B4-MARKET-CERT-HINTS-READ | B4-11 产品目标市场认证提示只读查询（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-04、PKG-01、PKG-18、PKG-30、PKG-34 | B4 |  | TR-001760 | CP-000389 |
| B4-MERCHANT-DRAFT-COPY-WRITE-PG | B4-07 商户按已读内容保存草稿商品的单种语言文案（主线已合入交付（lock .eng/test-locks/b4-merchant-draft-copy-write-pg-tests.json）） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  | TR-000872 | CP-000388 |
| B4-MERCHANT-PRODUCT-COPY-READ-PG | B4-07 商户精确读取本租户单个商品已存的指定语言文案（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  | TR-001761 | CP-000389 |
| B4-MERCHANT-PRODUCT-DETAIL-PG | B4-02 商户按商品 ID 只读本租户商品主数据（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  | TR-001762 | CP-000389 |
| B4-PG-SPEC-PRECISION-DOT5 | 验收商品功率因数末位修订从数据库到规格表和站内索引不被舍入（主线已合入交付（commit 3b59bb0fc）） | review | P1 | FRZ-04、FRZ-05、PKG-01、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B4 |  | TR-000873 | CP-000388 |
| B4-PHOTO-READINESS-QA-DOT5 | 锁定商品实拍变更后建站向导就绪状态（主线已合入交付（commit 1712dd804）） | review | P1 | PKG-04、PKG-08、PKG-13、PKG-15、PKG-27 | B4 |  | TR-000874 | CP-000388 |
| B4-PRICE-CURRENCY-EXPONENT | 目录阶梯起价和区间两端按各币种最小单位展示（主线已合入交付（commit 4dc011fe9）） | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000875 | CP-000388 |
| B4-PRICE-DISPLAY-INTAKE-DOT5 | 核验商品阶梯价和区间价按币种展示的金额（主线已合入交付（commit f0f05a110）） | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000876 | CP-000388 |
| B4-PRICE-POLICY-CALENDAR-DATE | 商品价格策略在保存前拒绝不存在的有效期日期（主线已合入交付（lock .eng/test-locks/b4-price-policy-calendar-date-tests.json）） | fix | P2 | PKG-30 | B4 |  | TR-000877 | CP-000388 |
| B4-PRIMARY-IMAGE-EDIT-PRESERVE | B4-06 编辑商品型号或规格时未指定主图则保留原图（主线已合入交付（lock .eng/test-locks/b4-primary-image-edit-preserve-tests.json）） | fix | P2 | FRZ-05、PKG-08、PKG-13、PKG-15、PKG-27 | B4 |  | TR-000878 | CP-000388 |
| B4-PRIMARY-IMAGE-MERCHANT-ONLY | B4 商品主图写入仅允许已登记来源中的商户实拍（主线已合入交付（commit f9d634b4a）） | fix | P2 | FRZ-05、PKG-08 | B4 |  | TR-000879 | CP-000388 |
| B4-PRODUCT-ASSET-LINKS-PG | B4-06 商户只读查询本租户商品已关联的媒体与文件（主线已合入交付（commit 6a5ad2729）） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B4 |  | TR-000880 | CP-000388 |
| B4-PRODUCT-RELATIONS-PG | 产品配件、替代型号与相关产品持久化（PR #194 补登）（主线已合入交付（commit b5b1a7ab3）） | feature | P2 |  | B4 |  | TR-000881 | CP-000388 |
| B4-PRODUCT-SKU-TENANT-UNIQUE | B4 产品新建和编辑时拒绝占用本租户其他产品的规格 SKU（主线已合入交付（commit 823696a3c）） | fix | P2 | FRZ-05、PKG-08 | B4 |  | TR-000882 | CP-000388 |
| B4-PRODUCT-VARIANT-OPTIONS-SHAPE | B4-03 商户保存商品时拒绝非对象的变体属性表（主线已合入交付（commit b5db1b484）） | fix | P2 | FRZ-05、PKG-08 | B4 |  | TR-000883 | CP-000388 |
| B4-PRODUCT-VARIANT-OPTIONS-UNIQUE | B4-03 同一产品新建或修改时拒绝重复的非空变体规格组合（主线已合入交付（commit 08d03d510）） | fix | P2 | FRZ-05、PKG-08 | B4 |  | TR-000884 | CP-000388 |
| B4-PRODUCT-VARIANT-READ-PG | B4-03 商户只读查询本租户产品已保存的规格变体（主线已合入交付（commit 39f7ffae5）） | feature | P2 | FRZ-04、FRZ-05、PKG-18 | B4 |  | TR-000885 | CP-000388 |
| B4-PRODUCT-VARIANTS-ARRAY-SHAPE-RPC | 商品保存入口拒绝显式非数组的变体清单，避免清空旧规格（Dot3）（主线已合入交付（commit d43845b30）） | fix | P1 |  | B4 |  | TR-000886 | CP-000388 |
| B4-QUOTE-TIER-MINIMUM | 报价草稿未达到最低数量时不套阶梯价（PR #207 补登）（主线已合入交付（commit 82f6d8894）） | feature | P2 |  | B4 |  | TR-000887 | CP-000388 |
| B4-RESTORE-PHOTO | 恢复商品历史版本时保持在架状态与主图完整度一致（主线已合入交付（commit 5bf91387c）） | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000888 | CP-000388 |
| B4-RESTORE-PHOTO-INTAKE-DOT5 | 核验旧主图清理后恢复在架商品版本的目录与完整度（主线已合入交付（commit e4853a8f5）） | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000889 | CP-000388 |
| B4-RESTORE-SKU | 恢复商品历史版本前校验同店变体货号占用（主线已合入交付（lock .eng/test-locks/b4-restore-sku-tests.json）） | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000890 | CP-000388 |
| B4-RESTORE-SKU-INTAKE-DOT5 | 核验商品恢复历史版本时已转用的货号能否保持唯一（主线已合入交付（commit e8fe7a82c）） | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000891 | CP-000388 |
| B4-SHARED-ACCESSORY-ID-DOT5 | 验收两款商品共用配件改号后原关联不误指复用旧号的新件（主线已合入交付（commit a1d681f31）） | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | B4 |  | TR-000892 | CP-000388 |
| B4-SHEET-FACT-INTAKE-DOT5 | 核验产品规格书同一参数的旧父属性与最新确认值是否并列（主线已合入交付（commit f47b365f2）） | review | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000893 | CP-000388 |
| B4-SHEET-FACT-PRECEDENCE | 规格书同名参数只采用当前已确认的产品事实（主线已合入交付（commit 0681ab946）） | fix | P1 | FRZ-05、PKG-08、PKG-30 | B4 |  | TR-000894 | CP-000388 |
| B4-SKU-SELECTOR-RELEASE-DOT5 | 验收同页两款灯具的 SKU 功率选项与重发切换（主线已合入交付（commit ca6f6a3c7）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B4 |  | TR-000895 | CP-000388 |
| B4-VARIANT-PAGE-REVISION-DOT5 | 验收商户跨页规格与商品文案留版快照一致（主线已合入交付（commit edc640e52）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、ADM-UI、PKG-04、PKG-08、PKG-18、PKG-34 | B4 |  | TR-000896 | CP-000388 |
| B5-ALT-NONPHOTO-NEUTRAL | B5-03 非商户实拍来源缺少可用事实时使用中性简繁图像说明（主线已合入交付（commit c01fc42e6）） | fix | P2 | FRZ-05、PKG-08、PKG-30 | B5 |  | TR-000897 | CP-000388 |
| B5-ALT-PRESERVE-CONFIRMED | 重新生成草稿时保留商户已确认的图片替代文本（PR #271 补登）（主线已合入交付（commit dd3a6931d）） | feature | P2 |  | B5 |  | TR-000898 | CP-000388 |
| B5-ASSET-STORAGE-USAGE-PG | B5-09 商户只读汇总本租户素材与派生文件的逻辑存储用量（主线已合入交付（commit 6a97eb07f）） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B5 |  | TR-000899 | CP-000388 |
| B5-MERCHANT-IMAGE-ALT-READ-PG | B5-03 商户精确读取指定图片单个已开放语言的替代文本（主线已合入交付（commit 2d55de0a0）） | feature | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | B5 |  | TR-000900 | CP-000388 |
| B5-PG-PHOTO-ROLE-READBACK-DOT5 | 验收同店两款商品共用图片时单款主图与图集换位后的关联和图注（主线已合入交付（commit 7bb362187）） | review | P1 | FRZ-04、FRZ-09、PKG-18、PKG-34 | B5 |  | TR-000901 | CP-000388 |
| B5-PHOTO-DIGEST-ALT-DOT5 | 验收同图改名重传复用双语说明，换图重发不沿用旧说明（主线已合入交付（commit 658126948）） | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-26、PKG-30 | B5 |  | TR-000902 | CP-000388 |
| B5-PREVIEW-ALT-QA-DOT5 | 锁定多语言素材替代文本的真实预览和撤销重做（主线已合入交付（commit 2daff0373）） | review | P1 | FRZ-05、PKG-16、PKG-22 | B5 |  | TR-000903 | CP-000388 |
| B5-SCENE-REAL-SOURCE-ONLY | 场景合成只接受商户实拍产品作前景（PR #300 补登）（主线已合入交付（lock .eng/test-locks/b5-scene-real-source-only-tests.json）） | feature | P2 |  | B5 |  | TR-000904 | CP-000388 |
| B5-SHARED-PHOTO-RETIRE-DOT5 | 验收两款在架商品共享实拍主图的换图与清理（主线已合入交付（commit a88b260f2）） | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | B5 |  | TR-000905 | CP-000388 |
| B5-SUBTITLE-CUE-ORDER | 生成字幕时按开始时间稳定排序（PR #269 补登）（主线已合入交付（commit ef077d6b9）） | feature | P2 |  | B5 |  | TR-000906 | CP-000388 |
| B6-APPLIANCE-FAMILY-RISK-FLOOR | 小家电额定电压与频率、安全保护和能效声明沿用行业包高风险下限（主线已合入交付（lock .eng/test-locks/b6-appliance-family-risk-floor-tests.json）） | fix | P2 | FRZ-05、PKG-01、PKG-08 | B6 |  | TR-000907 | CP-000388 |
| B6-APPLIANCE-SPEC-PUBLISH-DOT5 | 锁定小家电规格分级确认及买家页分次发布（主线已合入交付（commit 64d30ec47）） | review | P1 | FRZ-05、PKG-01、PKG-07、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B6 |  | TR-000908 | CP-000388 |
| B6-APPLIANCE-SUCTION-INTAKE-DOT5 | 核验清洁电器导入表的吸力数值、单位和逐行出处（主线已合入交付（commit 20f2f8c3c）） | review | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  | TR-000909 | CP-000388 |
| B6-APPLIANCE-SUCTION-UNIT | 清洁电器吸力导入区分 Pa、kPa 与 AW（主线已合入交付（commit 2c5ae76bb）） | fix | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  | TR-000910 | CP-000388 |
| B6-APPLIANCE-VOLUME-INTAKE-DOT5 | 核验家电产品表容量单位与候选值的千倍偏差（主线已合入交付（commit 7dc80121e）） | review | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  | TR-000911 | CP-000388 |
| B6-APPLIANCE-VOLUME-UNIT | 按家电行业包识别容量表头并双向换算升与毫升（主线已合入交付（commit 70ca7b038）） | fix | P1 | FRZ-05、PKG-01、PKG-07 | B6 |  | TR-000912 | CP-000388 |
| B6-CUSTOM-ATTRIBUTE-CREATE-PG | B6-07 商户创建自定义属性（主线已合入交付（commit 66768752d）） | feature | P2 | FRZ-04、PKG-01、PKG-18、PKG-30 | B6 |  | TR-000913 | CP-000388 |
| B6-CUSTOM-FACT-READBACK-DOT5 | 验收商户自定义参数从后台建档到商品与两种规格各自确认修订（主线已合入交付（commit c41076f50）） | review | P1 | FRZ-04、FRZ-05、PKG-01、PKG-18、PKG-30、PKG-34 | B6 |  | TR-000914 | CP-000388 |
| B6-EIGHT-INDUSTRY-PACKS | 补齐 packages/industry-packs 缺失的 8 个外贸行业包并纳入默认注册表（主线已合入交付（commit fed408d83）） | feature | P1 |  | B6 |  | TR-000915 | CP-000388 |
| B6-GLOBAL-TRADE-RISK-FLOOR | B6 通用属性材质、起订量与交期风险下限对齐 B2-04（主线已合入交付（commit 39c686bf2）） | fix | P2 | FRZ-05、PKG-01、PKG-08 | B6 |  | TR-000916 | CP-000388 |
| B6-KITCHEN-VARIANT-REVIEW-DOT5 | 验收同款不同货号的主体材质与食品接触材质分开更正和确认（主线已合入交付（commit b63a18dbd）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B6 |  | TR-000917 | CP-000388 |
| B6-PINNED-CONTENT-PILLARS-READ | 未完成：商户锁定版本内容支柱的只读验收（PR #287 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | B6 |  | TR-001763 | CP-000389 |
| B6-PINNED-PACK-UPGRADE-PREVIEW | 行业包锁定版本和候选预览（PR #198 补登）（主线已合入交付（commit 42401d02a）） | feature | P2 |  | B6 |  | TR-000918 | CP-000388 |
| B6-PUBLISHED-INDUSTRY-DIRECTORY | 未完成：已发布行业目录（等待 A 域租户状态读取）（PR #315 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | B6 |  | TR-001764 | CP-000389 |
| B6-SENSITIVE-CLAIM-RISK-FLOOR | 商户录入无线协议和食品接触材质声明时使用内置行业包高风险下限（主线已合入交付（lock .eng/test-locks/b6-sensitive-claim-risk-floor-tests.json）） | fix | P2 | FRZ-05、PKG-01、PKG-08 | B6 |  | TR-000919 | CP-000388 |
| B6-SUCTION-THREE-SOURCE-REVIEW-DOT5 | 核验同款吸力三份来源在商户选源前后的读回（主线已合入交付（commit 24e2882d3）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-07、PKG-08、PKG-13、PKG-15、PKG-27 | B6 |  | TR-000920 | CP-000388 |
| B7-DNT-CASE-TIE | 同一原词大小写匹配冲突时保留禁译品牌（PR #258 补登）（主线已合入交付（commit c4c8a370d）） | feature | P2 |  | B7 |  | TR-000921 | CP-000388 |
| B7-DNT-CURSOR-RECLASSIFY-DOT5 | 锁定禁译术语游标词重分类前后的真实续页与刷新（主线已合入交付（commit 35d6b86e9）） | review | P1 | FRZ-04、PKG-18、ADM-UI | B7 |  | TR-000922 | CP-000388 |
| B7-DNT-LOOKUP | 按语言对读取禁译词（PR #132 补登）（主线已合入交付（commit a47b5e509）） | feature | P2 |  | B7 |  | TR-000923 | CP-000388 |
| B7-DNT-MERCHANT-HTTP | 草稿：禁译写入拒绝停用租户，HTTP 尚未接线（PR #296 补登）（主线已合入交付（commit a492477c0）） | feature | P2 |  | B7 |  | TR-000924 | CP-000388 |
| B7-DNT-PACK-ROUNDTRIP-QA-DOT5 | 独立验收：行业包术语的禁译锁定和解锁联动（主线已合入交付（commit 2282e2324）） | review | P1 | FRZ-04、PKG-18 | B7 |  | TR-000925 | CP-000388 |
| B7-DNT-PAIR-INVENTORY | 商户按语言对分页查看禁译词（PR #275 补登）（主线已合入交付（commit ec7fcb898）） | feature | P2 |  | B7 |  | TR-000926 | CP-000388 |
| B7-GLOSSARY-LATIN-WORD-BOUNDARY | 修复重音术语的词边界（PR #248 补登）（主线已合入交付（commit af1b99f47）） | feature | P2 |  | B7 |  | TR-000927 | CP-000388 |
| B7-GLOSSARY-PUBLISH-DOT5 | 锁定禁译品牌与标准译法进入双语买家标题（主线已合入交付（commit d24230ec7）） | review | P1 | FRZ-05、PKG-08、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | B7 |  | TR-000928 | CP-000388 |
| B7-GLOSSARY-TARGET-LOCALE-CASE | 术语匹配不因语言标签大小写漏检（PR #283 补登）（主线已合入交付（commit 3d982d001）） | feature | P2 |  | B7 |  | TR-000929 | CP-000388 |
| B7-MERCHANT-TERM-PAIR-LIST | 商户按语言对读取普通术语（PR #224 补登）（主线已合入交付（commit 9a8b382cc）） | feature | P2 |  | B7 |  | TR-000930 | CP-000388 |
| B7-MERCHANT-TERM-PAIR-UPSERT | 商户按语言对新增和更新普通术语（PR #223 补登）（主线已合入交付（commit 108c90d71）） | feature | P2 |  | B7 |  | TR-000931 | CP-000388 |
| B7-PG-TM-RELEASE-DOT5 | 验收同一商品句段在两页复用翻译记忆，重发时只更新已改语种（主线已合入交付（commit fdfadbd32）） | review | P1 | FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-18、PKG-34 | B7 |  | TR-000932 | CP-000388 |
| B7-STALE-TERM-WORD-BOUNDARY | 英文旧译法报告不匹配其他单词的一部分（PR #235 补登）（主线已合入交付（commit c26f2042e）） | feature | P2 |  | B7 |  | TR-000933 | CP-000388 |
| B7-TERM-FACT-PROVENANCE-RPC | 商户术语仅关联已确认且有效的来源事实（PR #290 补登）（主线已合入交付（commit 3f1a388ca）） | feature | P2 |  | B7 |  | TR-000934 | CP-000388 |
| B7-TERM-REVISION-PREVIEW-DOT5 | 验收商品术语更正后旧译文复核与编辑器预览（主线已合入交付（commit 684cf9e14）） | review | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-13、PKG-15、PKG-16、PKG-22、PKG-27 | B7 |  | TR-000935 | CP-000388 |
| B7-TERM-UPGRADE-READBACK-DOT5 | 验收旧版中文商品术语带数据升级后按语言对更正与回读（主线已合入交付（commit d38f98666）） | review | P1 | FRZ-04、PKG-18、PKG-34 | B7 |  | TR-000936 | CP-000388 |
| B7-TM-PG | PostgreSQL 翻译记忆确认与复用（PR #121 补登）（主线已合入交付（commit 16fb5edc0）） | feature | P2 |  | B7 |  | TR-000937 | CP-000388 |
| B7-TM-SITE-LOCALE-PAIR | 翻译记忆读写统一校验站点语言对（PR #251 补登）（主线已合入交付（commit aa09b385d）） | feature | P2 |  | B7 |  | TR-000938 | CP-000388 |
| BUYER-BASKET-FLOW-STATES | 买家站询盘车多品五态状态机、5 秒无障碍删除撤销、同品去重原生对话框确认与来源型号归因链路独立渲染模块（主线已合入交付（commit 22c8b44ea）） | feature | P1 |  | C5 |  | TR-000939 | CP-000388 |
| BUYER-COOKIE-CONSENT-PANEL | 买家站：一方 Cookie 偏好横幅、原生 dialog 偏好设置弹窗、拒绝零追踪守卫、隐私中心状态与三语页脚合规导航独立渲染模块（P1）（主线已合入交付（commit 5e30da66d）） | feature | P1 |  | I5 |  | TR-000940 | CP-000388 |
| BUYER-DSAR-IMPRINT | 买家站点：DSAR 分类型表单与脱敏回执、/legal 站点政策汇总页及 /imprint 法定披露模块化渲染器（UI-BY-03b / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C10 |  | TR-000325 | CP-000387 |
| BUYER-FOOTER-I18N | 买家站页脚 Legal / Privacy / Report this site 按页面语言输出并指向 GET 举报页（UI-BY-04 收尾）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000326 | CP-000387 |
| BUYER-PAGES-PUBLISH-WIRE | 商户发布编译链路接入 buyerPages 买家功能页生成（主线已合入交付（commit 5a8baf5a6）） | feature | P2 |  |  |  | TR-000941 | CP-000388 |
| BUYER-PAGES-REAL-DATA | 买家站：供应商信息页 /supplier、空态路由与 Sitemap 自动裁剪、三语 QC/OEM 文案与 OEM 三步复核回执模块化渲染器（P1）（主线已合入交付（commit 6b186a6dd）） | feature | P1 |  | C2 |  | TR-000942 | CP-000388 |
| BUYER-QUOTE-CHECKOUT-PG | 买家端 /_api/quote/:token 改读真库 PG 只读仓储并打通发布编译报价页闭环（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | E1 |  | TR-000327 | CP-000387 |
| BUYER-REPORT-FORM-RECEIPT | 买家站：三语 /report 合规举报表单、同源人机验证槽位、脱敏回执与零 /_api/* 死链守卫模块化渲染器（UI-BY-04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C10 |  | TR-000328 | CP-000387 |
| BUYER-SITE-TEMPLATES-SLICE | 买家站点三套主题模板、全页面切片与移动端响应式（apps/renderer）（主线已合入交付（commit b438129c5）） | feature | P1 | FRZ-04 | C1 |  | TR-000943 | CP-000388 |
| BUYER-WORKER-PUBLIC-ENDPOINTS-PG | 买家站 Worker 补齐 /_api/dsar、/_api/subscribe、/_api/payments/wire-slip 真库落表并修复页脚举报 GET 405（UI-BY-01..04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C10 |  | TR-000329 | CP-000387 |
| BUYER-ZH-DEMO-WORDING | 买家站简中页面去掉“演示”字样并经 agents:manual 同步更新 3 份锁定测试（所有者已批准）（主线已合入交付（commit dcdfc35f9）） | fix | P1 |  |  |  | TR-000944 | CP-000388 |
| C1-ARTICLE-BODY-STATIC-RENDER | 买家页显示已保存的文章正文而不只显示标题（PR #325 补登）（主线已合入交付（commit f59baff64）） | feature | P2 |  | C1 |  | TR-000945 | CP-000388 |
| C1-ARTICLE-PUBLISH-CUTOVER-QA-DOT5 | C1 已发布文章正文只在重新发布后切换的独立验收（主线已合入交付（commit e6e60898d）） | review | P1 | FRZ-04、PKG-14、PKG-16、PKG-22、PKG-25 | C1 |  | TR-000946 | CP-000388 |
| C1-BLK2 | 按设计稿补齐区块与样式：社媒、订阅、公告条、价格与合作、案例、功能页等新类型，各区块样式扩到设计稿数量（主线已合入交付（commit 313ea4fd5）） | feature | P1 | C1-VAR | C1 |  | TR-000947 | CP-000388 |
| C1-BUYER-ZHTW-COVERAGE | 补齐买家站繁体中文（zh-TW）文案覆盖（主线已合入交付（commit e4802e87e）） | feature | P1 | FRZ-05 | C1 |  | TR-000948 | CP-000388 |
| C1-CATALOG-RESET-DETAIL-QA-DOT5 | 验收双语筛选侧栏重置到目录及反序商品行逐项落点（主线已合入交付（commit 4962a8f01）） | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  | TR-000949 | CP-000388 |
| C1-CERT-SELECTION-PUBLISH-DOT5 | 锁定商户证书墙多证书选取与更换后的买家可见范围（主线已合入交付（commit 022dd167e）） | review | P1 | FRZ-05、PKG-08、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25 | C1 |  | TR-000950 | CP-000388 |
| C1-FEATURED-PRODUCT-SWAP-QA-DOT5 | 验收首页主推商品切换后新旧型号与规格各归其页（主线已合入交付（commit e294f5173）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  | TR-000951 | CP-000388 |
| C1-FOOTER-SOCIAL-PROFILES | 显示商家配置的站点页脚社交账号（PR #323 补登）（主线已合入交付（lock .eng/test-locks/locks-c1-footer-social-profiles-tests.json）） | feature | P2 |  | C1 |  | TR-000952 | CP-000388 |
| C1-HEADER-INQUIRY-INTAKE-DOT5 | 核对并登记无表单页页头询盘按钮空跳转（主线已合入交付（commit 63e753acf）） | review | P1 | FRZ-05、PKG-16 | C1 |  | TR-000953 | CP-000388 |
| C1-HEADER-INQUIRY-TARGET | 让无表单页的页头询盘按钮指向同语种可达表单（主线已合入交付（commit 925449dcd）） | fix | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  | TR-000954 | CP-000388 |
| C1-HEADER-LOGO-HOME-NAME | 装饰性品牌标志不再让首页链接失去名称（PR #301 补登）（主线已合入交付（lock .eng/test-locks/c1-header-logo-home-name-tests.json）） | feature | P2 |  | C1 |  | TR-000955 | CP-000388 |
| C1-MOTION | 买家站动效层：Site Motion 变量与 8 个动效预设落 CSS，motion/embla/photoswipe/countup 接入渲染器，减少动态效果兜底；预算按 C7-08 两级（首屏 70 KB + 延迟动效层 120 KB）（主线已合入交付（commit 94afe7046）） | feature | P1 | C1-BLK2 | C1 |  | TR-000956 | CP-000388 |
| C1-MOTION-LAYER | 买家站动效层（C1-MOTION 交付）：Site Motion 变量、8 大动效预设、减少动态效果兜底与 C7-08 120KB 延迟预算（主线已合入交付（commit 37f96dc32）） | feature | P1 | C1-VAR | C1 |  | TR-000957 | CP-000388 |
| C1-QUICK-VIEW-OPTIONS-QA-DOT5 | 验收买家在同页快览两款样品时，起订量与选项互不串用（主线已合入交付（commit 70b3c8653）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  | TR-000958 | CP-000388 |
| C1-SITE-ROW-DEFAULT-PG | C1 初始站点创建由数据库赋默认状态，兼容 0400 列级权限（主线已合入交付（commit 7c51ed191）） | fix | P2 | FRZ-04、FRZ-05、PKG-18、PKG-34 | C1 |  | TR-000959 | CP-000388 |
| C1-TABS-PRODUCT-WORKER-QA-DOT5 | 验收买家产品页两组选项卡独立切换及重发后的说明顺序（主线已合入交付（commit 2acda439d）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C1 |  | TR-000960 | CP-000388 |
| C1-THEME-HEADING-FONT-SCALE | 买家站标题使用主题指定的字号比例（PR #312 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | C1 |  | TR-001765 | CP-000389 |
| C1-TPL-T03-T10-THEMES | 补齐 T03–T10 八个行业内置主题与 8 页模板组合（对齐 Figma 112:254）（主线已合入交付（commit fc2fa207d）） | feature | P1 | DSN-BLK、C1-VAR | C1 |  | TR-000961 | CP-000388 |
| C1-VAR | 区块实例级样式 _variant：每个区块可单独换样式，AI 补丁可改样式（换样式与 AI 改样式的底座）（XR-C1-VAR APPROVED（docs/engineering/reviews/C1-VAR-cross-review.md，TR-000202）） | feature | P1 |  | C1 |  | TR-000191、TR-000192、TR-000193 | CP-000268 |
| C1-WHATSAPP-BUTTON-PREFILL | 保留商户给 WhatsApp 联系按钮配置的预填消息（PR #316 补登）（主线已合入交付（lock .eng/test-locks/locks-c1-whatsapp-button-prefill-tests.json）） | feature | P2 |  | C1 |  | TR-000962 | CP-000388 |
| C1-WHATSAPP-FALLBACK-RELEASE-QA-DOT5 | 验收商户更替联系号码时双语买家页保留询盘入口（主线已合入交付（commit 6bb2a30cc）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C1 |  | TR-000963 | CP-000388 |
| C2-FACTORY-PRESET-WORKER-QA-DOT5 | 验收制造商采用工厂模板后导航和已确认产线数据随独立发布更新（主线已合入交付（commit 846bac22a）） | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C2 |  | TR-000969 | CP-000388 |
| C2-PRODUCT-SLOT-WORKER-DOT5 | 验收商品实拍缺口不冒用图库或生成图，补图重发后买家可见（主线已合入交付（commit fcc87f773）） | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C2 |  | TR-000970 | CP-000388 |
| C3-ABOUT-COPY-PUBLISH-QA-DOT5 | 验收已发布双语企业介绍复制成展厅页，独立改稿后保留同语联系入口（主线已合入交付（commit 36520f212）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000971 | CP-000388 |
| C3-AUTOSAVE-LOCALE-STALENESS | 避免商户重复自动保存误改译文过期状态（主线已合入交付（lock .eng/test-locks/c3-autosave-locale-staleness-tests.json）） | fix | P2 | PKG-22 | C3 |  | TR-000972 | CP-000388 |
| C3-AUTOSAVE-UNDO-STACK | C3-06/08 相同内容的自动保存保留上次真实编辑的撤销与重做（主线已合入交付（commit 8479a45d4）） | fix | P2 | PKG-22 | C3 |  | TR-000973 | CP-000388 |
| C3-BLOCK-FIELD-VALUE-INPUT | C3-02 商户区块隐藏和文字编辑的字段类型检查（主线已合入交付（commit 023e822f2）） | fix | P2 | PKG-22 | C3 |  | TR-000974 | CP-000388 |
| C3-BLOCK-ORDER-RELEASE-QA-DOT5 | 验收桌面拖拽和手机移动区块后的预览与买家阅读顺序（主线已合入交付（commit 7382ae62e）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000975 | CP-000388 |
| C3-BLOCK-POSITION-INPUT | C3-01/02 编辑区块前校验插入、拖拽位置与移动方向（主线已合入交付（commit d619eed66）） | fix | P2 | PKG-22 | C3 |  | TR-000976 | CP-000388 |
| C3-CAMPAIGN-REMOVAL-QA-DOT5 | 验收撤下英文活动专区后询价入口与双语目录摘要（主线已合入交付（commit ecc556628）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000977 | CP-000388 |
| C3-COMMAND-LOCALE-STALENESS | 编辑命令没有改动页面内容时保持译文原状态（主线已合入交付（lock .eng/test-locks/c3-command-locale-staleness-tests.json）） | fix | P2 | PKG-22 | C3 |  | TR-000978 | CP-000388 |
| C3-COMMAND-UNDO-STACK | C3-08 保留内容未变的编辑命令前最后一次有效撤销或重做（主线已合入交付（commit 0760b395d）） | fix | P2 | PKG-22 | C3 |  | TR-000979 | CP-000388 |
| C3-DELETE-NESTED-REQUIRED | C3-05 删除布局前保留已登记的必需子区块（主线已合入交付（commit ded3c7240）） | fix | P2 | PKG-22 | C3 |  | TR-000980 | CP-000388 |
| C3-DUPLICATE-NESTED-GUARD | C3-05 避免复制嵌套区块时重复子区块编号（主线已合入交付（commit 74ad0628d）） | fix | P2 | PKG-22 | C3 |  | TR-000981 | CP-000388 |
| C3-EDITOR-DIFF-KEY-ORDER | C3-06/08 版本摘要和自动保存冲突不再误报仅对象键顺序变化（主线已合入交付（commit 2f2aa43cc）） | fix | P2 | PKG-22、PKG-27 | C3 |  | TR-000982 | CP-000388 |
| C3-EDITOR-HANDOFF-DOT5 | 验收店主交接首页编辑后，两人改动在草稿与逐版差异中各自保留（主线已合入交付（commit b600a9387）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、C3-PUCK-C、PKG-04 | C3 |  | TR-000983 | CP-000388 |
| C3-EDITOR-LIFECYCLE | 编辑器生命周期套件：2 秒自动保存（C3-06）、编辑锁与心跳（C3-07）、版本差异与回滚（C3-08）及多页管理与 301 重定向（C3-10）（主线已合入交付（commit a6570db35）） | feature | P2 | C3-PUCK-B | C3 |  | TR-000984 | CP-000388 |
| C3-EDITOR-LIFECYCLE-WIRE | 统一挂载编辑器生命周期套件（2 秒自动保存、编辑锁、版本差异回滚与多页切换）到可视化画布外壳（主线已合入交付（commit 61ecda71e）） | feature | P1 | C3-PUCK-B、C3-PUCK-C | C3 |  | TR-000985 | CP-000388 |
| C3-FORM-SETTINGS-INTAKE-DOT5 | 核对询价表单设置能否进入双语预览和已发布页面（主线已合入交付（commit c7014ef70）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000986 | CP-000388 |
| C3-HISTORY-REPUBLISH-QA-DOT5 | 验收恢复从未上线的中间草稿时预览、撤销栈与独立再发布（主线已合入交付（commit f002f44ec）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000987 | CP-000388 |
| C3-INLINE-PROPOSAL-RELEASE-QA-DOT5 | 验收行内缩短提案的采纳、撤销与双语重发（主线已合入交付（commit 7fc0d1e2d）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000988 | CP-000388 |
| C3-INQUIRY-RPC-REVISION-DOT5 | 锁定询价表单经管理 RPC 二次调整后双语预览与重发结果（主线已合入交付（commit aabf9fc3f）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000989 | CP-000388 |
| C3-INQUIRY-SETTINGS-PG | 持久化商户询价表单必填设置并供预览和发布编译共用（主线已合入交付（commit ea7bea224）） | feature | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、C3-PUCK-B、PKG-16、PKG-18、PKG-22 | C3 |  | TR-000990 | CP-000388 |
| C3-INQUIRY-SETTINGS-PG-INTAKE-DOT5 | 复核商户后台询价表单必填配置的持久化与预览、发布编译路径（主线已合入交付（commit cca0629b9）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、C3-PUCK-B、PKG-16、PKG-18、PKG-22 | C3 |  | TR-000991 | CP-000388 |
| C3-INQUIRY-SETTINGS-PUBLISH | 让询价表单设置进入双语预览和发布快照（主线已合入交付（commit b28cdf7cb）） | fix | P1 | FRZ-05、PKG-14、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000992 | CP-000388 |
| C3-INSERT-SUBTREE-UNIQUE | C3-01 插入布局前校验新树与当前页面区块编号唯一（主线已合入交付（commit 48147497b）） | fix | P2 | PKG-22 | C3 |  | TR-000993 | CP-000388 |
| C3-MOBILE-AUTOSAVE-READBACK-DOT5 | 验收手机编辑首屏标题不失焦自动保存后重开草稿与版本读回（主线已合入交付（commit ba62d9ea8）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、ADM-UI、C3-PUCK-B、C3-PUCK-C、PKG-04、PKG-18 | C3 |  | TR-000994 | CP-000388 |
| C3-NESTED-CARDS-RELEASE-QA-DOT5 | 验收双语嵌套导购卡片独立编辑与发布后跳转（主线已合入交付（commit 406ec15d5）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000995 | CP-000388 |
| C3-OEM-DRAFT-REPLACE-QA-DOT5 | 验收商户撤掉从未发布的 OEM 草稿后，同址新页只展示正式流程（主线已合入交付（commit 5dc283e43）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000996 | CP-000388 |
| C3-PAGE-SAVED-VERSION-HISTORY | 页面保存历史与版本比较（PR #202 补登）（主线已合入交付（commit b7b99efe2）） | feature | P2 |  | C3 |  | TR-000997 | CP-000388 |
| C3-PHOTO-SLOT-PUBLISH-QA-DOT5 | 验收手机编辑单个实拍图位后的预览和发布（主线已合入交付（commit 3ed60f764）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000998 | CP-000388 |
| C3-PREVIEW-RENEW-BRAND-QA-DOT5 | 验收七天预览到期重开后新品牌样式与双语买家页显式发布一致（主线已合入交付（commit c50e50017）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C3 |  | TR-000999 | CP-000388 |
| C3-PREVIEW-SITE-LOCALES | 首页整页预览按主站语言列表和默认语言生成切换入口（主线已合入交付（commit c1322dfec）） | fix | P1 | FRZ-04、FRZ-05、C3-PUCK-B、C3-PUCK-C、PKG-16、PKG-18、PKG-31 | C3 |  | TR-001000 | CP-000388 |
| C3-PREVIEW-SITE-LOCALES-INTAKE-DOT5 | 核对主站首页整页预览的语种入口与默认语言路径（主线已合入交付（commit 41e151b0f）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、C3-PUCK-C、PKG-16、PKG-18、PKG-31 | C3 |  | TR-001001 | CP-000388 |
| C3-PUCK | 编辑器接 Puck（@puckeditor/core，MIT）：桌面三栏、换样式、整站样式、手机简易模式、AI 一句话修改预览与撤销（主线已合入交付（commit 01dbdd957）） | feature | P1 | C1-VAR | C3 |  | TR-000219 | CP-000388 |
| C3-PUCK-B | 编辑器第二刀：整站样式面板（主题变量实时预览）、AI 一句话修改（经 ai-gateway，预览后应用、可撤销）、Puck 自带界面文字本地化（overrides）、页面草稿入库并按会话租户读写、事实绑定从事实账本取（先由非实现方补锁定测试） | feature | P1 | C3-PUCK |  |  | TR-000220 | CP-000346 |
| C3-PUCK-C | 编辑器第三刀：整站样式面板（主题变量实时预览）、AI 一句话修改（经 ai-gateway，预览后应用、可撤销）、Puck 自带界面文字本地化（overrides）（先由非实现方补锁定测试） | feature | P1 | C3-PUCK-B |  |  | TR-000221 | CP-000347 |
| C3-PUCK-D | 编辑器第四刀：AI 一句话修改接真实模型（经 ai-gateway 结构化输出、成本计到租户、提示注入防护）、整站样式覆盖项入库（站点设置）、预览用库里站点主题（先由非实现方补锁定测试；真实模型凭据由所有者配置）（主线已合入交付（commit 411f53a3e）） | feature | P2 | C3-PUCK-C |  |  | TR-001002 | CP-000388 |
| C3-PUCK-DND-CANVAS | 可视化编辑器组件化拖拽排版画布：真区块所见即所得、嵌套插槽守卫、可视化样式卡片与复杂字段编辑器（主线已合入交付（commit 213a1026a）） | feature | P1 | C3-PUCK、C3-PUCK-C | C3 |  | TR-001003 | CP-000388 |
| C3-REAL-PHOTO-STOCK-REJECT | C3-04 商户编辑命令拒绝将授权图库图片选作商品实拍（主线已合入交付（commit 73f173108）） | fix | P2 | PKG-22 | C3 |  | TR-001004 | CP-000388 |
| C3-ROUTE-RETURN-INTAKE-DOT5 | 核对商户把已发布页面改回原址时买家能否打开（主线已合入交付（commit 9684ce360）） | review | P1 | FRZ-05、PKG-09、PKG-14、PKG-22、PKG-25 | C3 |  | TR-001005 | CP-000388 |
| C3-ROUTE-RETURN-REDIRECT | 页面改回原址后不再被旧 301 规则挡住（主线已合入交付（commit 2d7310f98）） | fix | P1 | FRZ-05、PKG-09、PKG-14、PKG-22、PKG-25 | C3 |  | TR-001006 | CP-000388 |
| C3-ROUTE-RETURN-WORKER-QA | 复测商户将地址改回后发布的页面和旧址跳转（主线已合入交付（commit d423f6d28）） | review | P1 | FRZ-05、PKG-09、PKG-14、PKG-22、PKG-25 |  |  | TR-001007 | CP-000388 |
| C3-THEME-PREVIEW-BASE | 整页预览使用站点基础主题而非演示主题（主线已合入交付（commit 46be317d2）） | fix | P1 | FRZ-04、FRZ-05、PKG-16、PKG-18、C3-PUCK-C | C3 |  | TR-001008 | CP-000388 |
| C3-THEME-PREVIEW-BASE-INTAKE-DOT5 | 核对编辑器整页预览与站点已保存主题（主线已合入交付（commit ad9c1583c）） | review | P1 | FRZ-04、FRZ-05、PKG-16、PKG-18、C3-PUCK-C | C3 |  | TR-001009 | CP-000388 |
| C4-BATCH-COPY-PUBLISH-QA-DOT5 | 验收多页英文文案整批确认与独立发布（主线已合入交付（commit 8642b131d）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C4 |  | TR-001010 | CP-000388 |
| C4-PATCH-OPERATIONS-SHAPE | C4-03/08 商户对话改站先校验补丁操作列表格式（主线已合入交付（commit 7d1ea2ab3）） | fix | P2 | FRZ-05、PKG-09、PKG-27 | C4 |  | TR-001011 | CP-000388 |
| C4-SPEC-LABEL-WORKER-QA-DOT5 | 验收对话补丁改双语规格标签时保留已确认事实且不自动发布（主线已合入交付（commit d5765475b）） | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16 | C4 |  | TR-001012 | CP-000388 |
| C5-BUYER-LOCALE-RETURN | 让买家模板的语言切换器能回到同页默认语种（主线已合入交付（commit 75e30a2e3）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C5 |  | TR-001013 | CP-000388 |
| C5-BUYER-LOCALE-RETURN-INTAKE-DOT5 | 核验买家从繁中工程方案页切回英文时仍停在原语种（主线已合入交付（commit 3caa15fe9）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C5 |  | TR-001014 | CP-000388 |
| C5-CASE-SEARCH-HANDOFF-QA-DOT5 | 验收繁中案例调序后，三语静态索引、摘要和详情落点一致（主线已合入交付（commit dc8de48a1）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C5 |  | TR-001015 | CP-000388 |
| C5-EDITOR-LOCALE-COVERAGE-DOT5 | 独立验收：同页保存与三语覆盖状态读回（主线已合入交付（commit ff54f5861）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-04 | C5 |  | TR-001016 | CP-000388 |
| C5-EMPTY-CATALOG-ROLLBACK-QA-DOT5 | 验收空目录建议词和替代选型入口随默认语切换及回滚恢复（主线已合入交付（commit 17222d771）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C5 |  | TR-001017 | CP-000388 |
| C5-HREFLANG-INDEXABLE-SIBLINGS | 搜索语言对应链接排除 noindex 目标（PR #212 补登）（主线已合入交付（commit 370672a3a）） | feature | P2 |  | C5 |  | TR-001018 | CP-000388 |
| C5-LOCALIZED-MISSING-PAGE | 买家站缺页优先使用当前语言的已发布 404（PR #299 补登）（主线已合入交付（lock .eng/test-locks/c5-localized-missing-page-tests.json）） | feature | P2 |  | C5 |  | TR-001019 | CP-000388 |
| C5-PAGE-LOCALE-COVERAGE | 页面三语覆盖只读查询（PR #196 补登）（主线已合入交付（commit aa60c9fca）） | feature | P2 |  | C5 |  | TR-001020 | CP-000388 |
| C5-PUBLISHER-LOCALE-MIRROR | 发布时不再生成双重语言目录（PR #310 补登）（主线已合入交付（commit 57b538c26）） | feature | P2 |  | C5 |  | TR-001021 | CP-000388 |
| C5-RENDERER-TERMS-LINK-LOCALE | 静态买家站页脚条款入口使用当前语言（PR #292 补登）（主线已合入交付（lock .eng/test-locks/locks-c5-renderer-terms-link-locale-tests.json）） | feature | P2 |  | C5 |  | TR-001022 | CP-000388 |
| C5-SOURCE-EDIT-STALE | 草稿保存源内容变更时，标记直接译文过期（PR #309 补登）（主线已合入交付（commit 86419528c）） | feature | P2 |  | C5 |  | TR-001023 | CP-000388 |
| C5-TERMS-PUBLISHED-LINK-QA-DOT5 | C5 买家站条款链接跨语言别名可达验收（主线已合入交付（commit 4878c7f53）） | review | P1 | PKG-14、PKG-16、PKG-22、PKG-25 | C5 |  | TR-001024 | CP-000388 |
| C5-TRADITIONAL-NAV-ROUNDTRIP-QA-DOT5 | 验收默认繁中站点从首页进入深层指南后切换语言仍在同页（主线已合入交付（commit 08b0d6490）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C5 |  | TR-001025 | CP-000388 |
| C5-TRILINGUAL-WORKER-ALTERNATES-DOT5 | 锁定三语买家联系页语言互链与发布档位（主线已合入交付（commit 0ea3ce0a3）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-14、PKG-16、PKG-31 | C5 |  | TR-001026 | CP-000388 |
| C6-COLD-START-CUTOVER-REVIEW-DOT5 | 复核商户发布冷启动接线与买家版本切换顺序（主线已合入交付（commit 40d0606ac）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31 | C6 |  | TR-001027 | CP-000388 |
| C6-EDITOR-LOCALE-SNAPSHOT | 编辑器换语发布时保留其他已发布的有效首页语言（主线已合入交付（commit 7b5a03790）） | fix | P1 | FRZ-04、FRZ-05、PKG-18、C3-PUCK-B | C6 |  | TR-001028 | CP-000388 |
| C6-EDITOR-LOCALE-SNAPSHOT-INTAKE-DOT5 | 核对编辑器跨语言发布后的当前首页快照（主线已合入交付（commit fa12648a0）） | review | P1 | FRZ-04、FRZ-05、PKG-18、C3-PUCK-B | C6 |  | TR-001029 | CP-000388 |
| C6-FACT-QA-LOCATION-PG | 受控发布时将未确认事实阻断项定位到候选页、语言和文档位置（主线已合入交付（commit ac7275e79）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18 | C6 |  | TR-001030 | CP-000388 |
| C6-FACTORY-ROUTE-HANDOFF-DOT5 | 验收工厂开放日专页接管模板原址、撤下及历史恢复（主线已合入交付（commit 6e1960a4b）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  | TR-001031 | CP-000388 |
| C6-LIVE-DIFF-WORKER-QA-DOT5 | 核对发布前差异清单与买家实际增删改页面一致（主线已合入交付（commit 43be96068）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  | TR-001032 | CP-000388 |
| C6-MANUAL-PDF-ROLLBACK-QA-DOT5 | 验收站点回滚后英简同名 PDF 说明书与下载链接一起复原（主线已合入交付（commit 40564793a）） | review | P1 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30、PKG-31 | C6 |  | TR-001033 | CP-000388 |
| C6-MERCHANT-PUBLISH-PG | 接通商户显式发布与买家同版读回（主线已合入交付（commit 2dc962062）） | feature | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31 | C6 |  | TR-001034 | CP-000388 |
| C6-MERCHANT-PUBLISH-PG-INTAKE-DOT5 | 登记显式商户发布到买家同版本读回的验收缺口（主线已合入交付（commit b9d9da84d）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31 | C6 |  | TR-001035 | CP-000388 |
| C6-PG-PUBLISH-CONTRACT | 明确旧 PostgreSQL 发布仓储的退役或接入合同（主线已合入交付（commit eb3b46d46）） | fix | P2 | FRZ-04、PKG-04、PKG-08、PKG-16 | C6 |  | TR-001036 | CP-000388 |
| C6-PG-PUBLISH-CONTRACT-INTAKE-DOT5 | 登记全量 PostgreSQL 发布仓储的旧接口合同缺口（主线已合入交付（commit 964e62505）） | review | P1 | FRZ-04、PKG-04、PKG-08、PKG-16 | C6 |  | TR-001037 | CP-000388 |
| C6-PRODUCT-COPY-RELEASE-DOT5 | 验收商户补存单款商品译文后买家目录、详情与搜索随发布切换（主线已合入交付（commit 2afe0d284）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-16、PKG-18、PKG-31、PKG-34 | C6 |  | TR-001038 | CP-000388 |
| C6-PRODUCT-MAIN-PHOTO | 显式发布时为自动生成的商品目录和详情绑定合格主图（主线已合入交付（commit eed4dd166）） | feature | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31、PKG-34 | C6 |  | TR-001039 | CP-000388 |
| C6-PRODUCT-MAIN-PHOTO-INTAKE-DOT5 | 核对商户发布时在架商品主图是否进入买家目录与详情（主线已合入交付（commit 84811a89f）） | review | P1 | FRZ-04、FRZ-05、C3-PUCK-B、PKG-14、PKG-15、PKG-16、PKG-18、PKG-31、PKG-34 | C6 |  | TR-001040 | CP-000388 |
| C6-PUBLISH-EXPIRY-ACCEPT-DOT5 | C6 证书到期拒绝发布时保留买家原版本的独立验收（主线已合入交付（commit aa832d1aa）） | review | P1 | FRZ-05、PKG-08、PKG-14、PKG-16、PKG-22、PKG-25 | C6 |  | TR-001041 | CP-000388 |
| C6-PUBLISH-FACT-EXPIRY-UTC | 让数据库发布质检与编辑器使用同一 UTC 事实到期规则（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-03、FRZ-04、FRZ-05 | C6 |  | TR-000330 | CP-000387 |
| C6-QA-REPORT-READ | 读取发布版本的已存质检报告（PR #165 补登）（主线已合入交付（commit 88f673603）） | feature | P2 |  | C6 |  | TR-001042 | CP-000388 |
| C6-ROLLBACK-REASON-COPY | 纠正质检回滚对话框对原因留存的双语提示（主线已合入交付（commit abdbf8004）） | fix | P2 |  | C6 |  | TR-001043 | CP-000388 |
| C6-ROUTE-DEPENDENTS-WORKER-QA-DOT5 | 验收内页改址后的增量发布与双语买家入口（主线已合入交付（commit ba8b5c206）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  | TR-001044 | CP-000388 |
| C6-STALE-REPORT-INTAKE-DOT5 | 登记过期译文到同版候选质检报告的接线缺口（主线已合入交付（commit 5a3d4f481）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | C6 |  | TR-001045 | CP-000388 |
| C6-STALE-TRANSLATION-FINDING-PG | 冻结候选页时将过期译文写入同版本质检警告（主线已合入交付（commit 83b541246）） | feature | P1 | FRZ-04、FRZ-05、PKG-01、PKG-18、C3-PUCK-B | C6 |  | TR-001046 | CP-000388 |
| C6-UPLOAD-INTERRUPT-QA-DOT5 | 验收二次发布上传中断后买家仍读完整旧版并可显式重试（主线已合入交付（commit e1062e454）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C6 |  | TR-001047 | CP-000388 |
| C6-WORKER-REDIRECT-ROLLBACK-DOT5 | 锁定买家旧链接随发布历史回滚恢复（主线已合入交付（commit 641419dbf）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C6 |  | TR-001048 | CP-000388 |
| C7-BASKET-ADD | 从目录加入询盘车后保留买家所选型号和每行数量（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001768 | CP-000389 |
| C7-BASKET-ADD-INTAKE-DOT5 | 核验买家从目录加入两个型号后询盘车仍为空（主线已合入交付（commit 136e3a1bf）） | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001049 | CP-000388 |
| C7-CAROUSEL-CYCLE-DOT5 | 验收买家翻看主视觉到首尾时双向循环且当前图片与说明一致（主线已合入交付（commit 42caaf330）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001050 | CP-000388 |
| C7-CATALOG-FILTER-DETAIL-DOT5 | 验收买家在商品目录组合筛选后进入对应型号的规格与询价位置（主线已合入交付（commit a8522e8b7）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001051 | CP-000388 |
| C7-CATEGORY-MATCH | 买家筛选分类按所属分支匹配，不按商品标题匹配（主线已合入交付（commit 74abc70b1）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30 | C7 |  | TR-001052 | CP-000388 |
| C7-CATEGORY-MATCH-INTAKE-DOT5 | 核验商品标题含灯具分类名时配件是否混入灯具分类（主线已合入交付（commit c9b57ae0a）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-30 | C7 |  | TR-001053 | CP-000388 |
| C7-CERT-SEARCH-REPUBLISH-QA | 验收商户调整双语证书墙后静态搜索与买家正文同步切换（主线已合入交付（commit 6be1a4ac0）） | review | P2 | FRZ-05、PKG-03、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-22、PKG-25、PKG-31 |  |  | TR-001054 | CP-000388 |
| C7-COMPARE-CATALOG-CUTOVER-DOT5 | 验收买家对比表、反序目录与两款详情的起订量同步切换（主线已合入交付（commit 6cc6c9e37）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C7 |  | TR-001055 | CP-000388 |
| C7-DOWNLOAD-FILE | 让技术下载页返回同版公开资料而非询价网页（主线已合入交付（commit 96e4fef0a）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001056 | CP-000388 |
| C7-DOWNLOAD-FILE-INTAKE-DOT5 | 核验买家技术下载按钮能否取回同版配光文件（主线已合入交付（commit 7fcb72088）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001057 | CP-000388 |
| C7-FREEZE-INBOX-CONTINUITY-DOT5 | 锁定站点冻结前已收询盘、在途表单与另一商户的连续性（主线已合入交付（commit 283fda3e4）） | review | P1 | PKG-09、PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | C7 |  | TR-001058 | CP-000388 |
| C7-HERO-PRIORITY-WORKER-QA-DOT5 | 验收三套内置照明主题换首图后的买家图片优先级与脚本预算（主线已合入交付（commit 76fbbfbc2）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001059 | CP-000388 |
| C7-IES-DOWNLOAD-REVISION-DOT5 | 验收双语下载中心替换灯具光度资料后，买家取得正确版本（主线已合入交付（commit fb69e8bb6）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C7 |  | TR-001060 | CP-000388 |
| C7-INQUIRY-REVIEW-EDIT-DOT5 | 验收买家询盘预览前的校验恢复与返回修改（主线已合入交付（commit 3f415fd9a）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001061 | CP-000388 |
| C7-MARQUEE-STATIC-CONTROL | 消除静止跑马灯误导性的英文播放开关（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001769 | CP-000389 |
| C7-MARQUEE-STATIC-CONTROL-INTAKE-DOT5 | 核验减弱动效时买家跑马灯的三语静态提示（主线已合入交付（commit ca272d606）） | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001062 | CP-000388 |
| C7-MISSING-CONTACT-PATH-QA-DOT5 | 验收买家从多语言缺页找回联系表单（主线已合入交付（commit e4d445c07）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001063 | CP-000388 |
| C7-MOTION-LOADER-WORKER-QA-DOT5 | 验收减少动画偏好不加载动效包及重发后的延迟加载（主线已合入交付（commit 6084dd438）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001064 | CP-000388 |
| C7-OFFLINE-RESUME-WORKER-DOT5 | 锁定买家站点临时下线与恢复的 Worker 验收（主线已合入交付（commit 1d46dbdde）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001065 | CP-000388 |
| C7-PRODUCT-GRID | 首页手选商品网格按同版公开目录显示商品和可达入口（主线已合入交付（commit cc99dcb4c）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001066 | CP-000388 |
| C7-PRODUCT-GRID-INTAKE-DOT5 | 核验首页手选商品网格缺少商品卡与询盘入口（主线已合入交付（commit a1d7acdd7）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001067 | CP-000388 |
| C7-PRODUCT-SPEC | 按商品绑定的规格表展示该商品已确认的公开参数（主线已合入交付（commit affb5a112）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001068 | CP-000388 |
| C7-PRODUCT-SPEC-INTAKE-DOT5 | 核验按商品绑定的规格表丢失已确认功率（主线已合入交付（commit a61532412）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001069 | CP-000388 |
| C7-PUBLISHED-ASSET-CACHE-DOT5 | 锁定两套主题发布切换的买家静态资源指纹与缓存（主线已合入交付（commit a6e3ace4d）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001070 | CP-000388 |
| C7-QUOTE-VERIFY-RETURN-DOT5 | 验收两份同额报价核对收款信息后分别返回原单（主线已合入交付（commit d5dded804）） | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001071 | CP-000388 |
| C7-SEARCH-CERTIFICATE-WALL | C7 静态站内搜索按证书墙展示顺序收录买家可见的证书文字（主线已合入交付（commit 6ffcb06f3）） | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  | TR-001072 | CP-000388 |
| C7-SEARCH-CLIENT | 买家在浏览器内按关键词查找本站已索引商品（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001770 | CP-000389 |
| C7-SEARCH-EXCERPT-UNICODE | C7 静态搜索摘要截断时保留完整 Unicode 字符边界（主线已合入交付（commit 5532e2e8a）） | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  | TR-001073 | CP-000388 |
| C7-SEARCH-OEM-PROCESS | 静态搜索按页面顺序收录已公开的 OEM 步骤标题和说明（主线已合入交付（commit 2538871de）） | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  | TR-001074 | CP-000388 |
| C7-SEARCH-PRICING-CASE-TEXT | C7 静态站内搜索补入公开套餐名和案例摘要（主线已合入交付（commit 16fe42352）） | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  | TR-001075 | CP-000388 |
| C7-SEARCH-PRODUCT-TABLE-TEXT | C7 站内静态搜索补入商品对比表与数据表的公开文字（主线已合入交付（commit 7c58d2b6f）） | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  | TR-001076 | CP-000388 |
| C7-SEARCH-RESULTS-INTAKE-DOT5 | 核验本地搜索入口查不到已有索引的商品（主线已合入交付（commit 90173de4c）） | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001077 | CP-000388 |
| C7-SEARCH-VARIANT-LABELS | C7 站内静态搜索收录买家可见的商品变体属性与选项标签（主线已合入交付（commit 1c61a0220）） | fix | P2 | FRZ-05、PKG-09、PKG-16、PKG-31 | C7 |  | TR-001078 | CP-000388 |
| C7-SEARCH-WORKER-ACCEPT-DOT5 | 独立验收：买家搜索索引、目标页与按语言停止索引（主线已合入交付（commit b3113e6b7）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-14 | C7 |  | TR-001079 | CP-000388 |
| C7-SUBDOMAIN-ROLLBACK-QA-DOT5 | 验收回滚到仅平台子域版时，买家页面与收录指令一同恢复（主线已合入交付（commit 15e185c43）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C7 |  | TR-001080 | CP-000388 |
| C7-VIDEO-ENTRY | 为买家主视觉和正文视频接入已有的点击播放控件（主线已合入交付（commit 78638aafb）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001081 | CP-000388 |
| C7-VIDEO-ENTRY-INTAKE-DOT5 | 核验买家主视觉与正文视频是否提供可操作的播放入口（主线已合入交付（commit 4be0c7d4a）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C7 |  | TR-001082 | CP-000388 |
| C8-CUSTOM-DOMAIN-DEFAULT-LIMIT | 对齐站点引擎和数据库的自有域名默认上限（主线已合入交付（lock .eng/test-locks/c8-custom-domain-default-limit-tests.json）） | fix | P2 | PKG-09 | C8 |  | TR-001083 | CP-000388 |
| C8-CUSTOM-DOMAIN-DIAGNOSTIC-SWEEP | C8-08 商户自定义域清退后同步诊断缓存（主线已合入交付（lock .eng/test-locks/c8-custom-domain-diagnostic-sweep-tests.json）） | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-15 | C8 |  | TR-001084 | CP-000388 |
| C8-DOMAIN-BIND-PENDING-PG | C8 已建站点域名待验证绑定兼容未解绑唯一索引（主线已合入交付（commit 600908680）） | fix | P2 | FRZ-04、FRZ-05、PKG-09、PKG-18、PKG-34 | C8 |  | TR-001085 | CP-000388 |
| C8-DOMAIN-DIAGNOSTIC-FQDN | C8-06 商户点名诊断带 DNS 根点的完整域名时匹配已登记主机（主线已合入交付（lock .eng/test-locks/c8-domain-diagnostic-fqdn-tests.json）） | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-15 | C8 |  | TR-001086 | CP-000388 |
| C8-DUAL-PRIMARY-HANDOFF-QA-DOT5 | 验收已发布双自定义域往返切换时两站买家入口与版本一致（主线已合入交付（commit 48a9fc2f9）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C8 |  | TR-001087 | CP-000388 |
| C8-LEGACY-BOOKMARK-WORKER-QA-DOT5 | 验收旧站目录书签迁移后相近型号与联系页准确落地（主线已合入交付（commit 3e43f1cc5）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C8 |  | TR-001088 | CP-000388 |
| C8-TXT-WORKER-CUTOVER-ACCEPT-DOT5 | 独立验收：TXT 验证前后买家 Worker 切换与网站收尾（主线已合入交付（commit 3b822ee15）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14 | C8 |  | TR-001089 | CP-000388 |
| C9-BREADCRUMB-STRUCTURED-DATA | 为公开买家页的可见面包屑输出结构化数据（PR #319 补登）（主线已合入交付（commit f9ea1b5bd）） | feature | P2 |  | C9 |  | TR-001090 | CP-000388 |
| C9-CATALOG-TRAIL-ROLLBACK-QA-DOT5 | 验收产品目录退出索引及回滚时，型号页面包屑仍可往返且只标注可索引路径（主线已合入交付（commit 429249883）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C9 |  | TR-001091 | CP-000388 |
| C9-FAQ-FACT-RELEASE-QA-DOT5 | 验收双语 FAQ 使用已确认事实后买家问答、结构化标注和站内搜索一致（主线已合入交付（commit f34775285）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-05、PKG-08、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C9 |  | TR-001092 | CP-000388 |
| C9-FAQ-PAGE-STRUCTURED-DATA | 公开买家 FAQ 页输出可见问答的结构化数据（PR #322 补登）（主线已合入交付（commit 7cf59ee5f）） | feature | P2 |  | C9 |  | TR-001093 | CP-000388 |
| C9-LOCALE-SHARE-META-QA-DOT5 | 验收逐页分享摘要撤销后仅该语言恢复站点默认（主线已合入交付（commit 683312e22）） | review | P1 | FRZ-05、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25、PKG-31 | C9 |  | TR-001094 | CP-000388 |
| C9-PRIMARY-SITEMAP-WORKER-DOT5 | 锁定首选域名、旧链接和站点地图的一致性（主线已合入交付（commit 1e54ca522）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-36 | C9 |  | TR-001095 | CP-000388 |
| C9-RENAME-MARKET-RELEASE-QA-DOT5 | 验收英文指南改址并新增简繁版后旧书签与三语入口同步切换（主线已合入交付（commit d35f41728）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-05、PKG-09、PKG-13、PKG-14、PKG-15、PKG-16、PKG-22、PKG-25 | C9 |  | TR-001096 | CP-000388 |
| C9-SHARE-CARD-WORKER-DOT5 | 验收买家沿原有型号分享链接读取当前分享图与站点默认图（主线已合入交付（commit 72d570196）） | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C9 |  | TR-001097 | CP-000388 |
| C10-ANALYTICS-REMOVAL-QA-DOT5 | 验收分步停用第三方统计时买家页同意横幅与脚本同步切换（主线已合入交付（commit 9e01781bd）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16、PKG-31 | C10 |  | TR-000964 | CP-000388 |
| C10-CONSENT-RUNTIME-ACCEPT-DOT5 | C10 已编译站点同意或拒绝后的统计脚本独立验收（主线已合入交付（commit 755e083c7）） | review | P1 | FRZ-05、PKG-16、PKG-31 | C10 |  | TR-000965 | CP-000388 |
| C10-FORM-PRIVACY-POLICY-LINKS | 买家表单链接到本站本语言的隐私政策（PR #324 补登）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 |  | C10 |  | TR-001766 | CP-000389 |
| C10-PRIVACY-PANEL | 让买家从页脚直达已生成的 Cookie 设置和数据权利区块（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  | TR-001767 | CP-000389 |
| C10-PRIVACY-PANEL-INTAKE-DOT5 | 核验买家页脚的 Cookie 设置与数据权利链接能否定位面板（主线已合入交付（commit 09084128f）） | review | P2 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  | TR-000966 | CP-000388 |
| C10-REPORT-ENTRY | 让买家从页脚打开本站同语种的举报说明并能返回（主线已合入交付（file apps/renderer/src/buyer-report-entry.ts (c8bd3ae53)）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  | TR-000967 | CP-000388 |
| C10-REPORT-ENTRY-INTAKE-DOT5 | 复核买家页脚举报链接能否打开本站说明页（主线已合入交付（commit e9d70b6de）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-03、PKG-09、PKG-13、PKG-14、PKG-16 | C10 |  | TR-000968 | CP-000388 |
| CH-1 | 主链路 1：注册到发布（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A1、M-A2、M-A3、M-A4、M-A5、M-A7、M-B1、M-B2、M-B3、M-B4、M-B5、M-B6、M-B7、M-C1、M-C2、M-C3、M-C4、M-C5、M-C6、M-C7、M-C8、M-C9、M-C10、M-H1、M-H2、M-H3、M-H4、M-H5、M-H6、M-I3、M-I4、M-J3 |  |  | TR-000456 | CP-000387 |
| CH-2 | 主链路 2：入账到扣费到对账（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A5、M-G1、M-H1、M-H5、M-I1、M-I2、M-I4、M-I5、M-I6、M-I7、M-J3 |  |  | TR-000457 | CP-000387 |
| CH-3 | 主链路 3：询盘到通知到回复（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A6、M-C5、M-C6、M-C7、M-C8、M-C9、M-C10、M-D1、M-D2、M-D3、M-D5、M-H1、M-H5、M-J3 |  |  | TR-000458 | CP-000387 |
| CH-4 | 主链路 4：导入到确认到建站（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A3、M-A4、M-A7、M-B1、M-B2、M-B3、M-B4、M-B5、M-B6、M-B7、M-C1、M-C2、M-C4、M-H1、M-H3、M-H4、M-H5、M-J3 |  |  | TR-000459 | CP-000387 |
| CH-5 | 主链路 5：停用一个租户，九个系统里的数据全部删除（端到端）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | M-A1、M-A2、M-A5、M-A6、M-D1、M-D2、M-D3、M-E1、M-E2、M-E3、M-E4、M-G1、M-H1、M-H2、M-H5、M-H6、M-I1、M-I2、M-I3、M-I4、M-I5、M-I6、M-I7、M-J3 |  |  | TR-000460 | CP-000387 |
| CH-6 | 主链路 6：签授权到内容计划到过闸门到发帖（沙箱）（端到端）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | chain | P2 | M-B2、M-B3、M-B4、M-B5、M-B6、M-B7、M-F1、M-F2、M-F3、M-F4、M-H1、M-H2、M-H5、M-H6、M-I3、M-J3 |  |  | TR-001771 | CP-000389 |
| CH-7 | 主链路 7：报价到收款到对账到退款（沙箱）（端到端）（主线已合入交付（commit 54721db11）） | chain | P2 | M-A6、M-D1、M-D2、M-D3、M-E1、M-E2、M-E3、M-E4、M-J3 |  |  | TR-001098 | CP-000388 |
| COMPILE-MERCHANT-FACTS-FULL-INPUT | 商户静态站点编译输入补齐真库分类、已确认证书、下载附件与 FAQ 完整映射（P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | C6 |  | TR-000331 | CP-000387 |
| CT-ASSET-UPLOAD-FOLDERS | 素材上传、内容指纹去重、单条失败重试、分组归类与 B5-01 来源标记工作台（UI-CT-05a）（主线已合入交付（commit 42afaf67b）） | feature | P1 |  | B5 |  | TR-001099 | CP-000388 |
| CT-BRAND-PROFILE-VISIBILITY | 企业与品牌档案、公开范围与品牌变更复核工作台（UI-CT-04a / P1）（主线已合入交付（commit e58ddc117）） | feature | P1 |  | B3 |  | TR-001100 | CP-000388 |
| CT-NEW-SKU-BATCH-GATE | 新建产品完整度评分门禁、批量预检过滤与三语文案编辑专页工作台（UI-CT-03）（主线已合入交付（commit cb3c65730）） | feature | P1 |  | B4 |  | TR-001101 | CP-000388 |
| CT-VARIANT-PRICE-VALIDITY | 按型号核对规格来源、公开价格有效期与跨品类样例工作台（UI-CT-02b / P1）（主线已合入交付（commit d2f6c3537）） | feature | P1 |  | B4 |  | TR-001102 | CP-000388 |
| CT-WORKBENCH-SHELL | 商户内容工作台 /content 总览壳与 4 张诚实入口卡（UI-CT-01）（主线已合入交付（commit 8c64d428f）） | feature | P1 |  | B4 |  | TR-001103 | CP-000388 |
| D1-BUYER-COMPANY-CRM | 保留买家明填的公司名供商户按询盘号查阅（Dot3）（主线已合入交付（commit e72471a05）） | fix | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001104 | CP-000388 |
| D1-BUYER-COMPANY-INTAKE-DOT5 | 核对买家明填公司名能否随同号询盘交给商户（主线已合入交付（commit d9daa5cb4）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001105 | CP-000388 |
| D1-CART-LINK-HANDOFF-DOT5 | 锁定买家从双语商品链接组建询盘车后的商户收件与摘要（主线已合入交付（commit 804063a4a）） | review | P1 | PKG-08、PKG-09、PKG-10、PKG-13、PKG-14、PKG-16、PKG-32 | D1 |  | TR-001106 | CP-000388 |
| D1-COMPANY-SUPPLEMENT-DOT5 | 核验同一买家补填公司名后按询盘分别读回，下一次询价不沿用旧名（主线已合入交付（commit b70015023）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001107 | CP-000388 |
| D1-CONTACT-FIRST-TOUCH-CRM | 保留无商品联系询盘的首次来源（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001772 | CP-000389 |
| D1-CONTACT-FIRST-TOUCH-INTAKE-DOT5 | 核对先联系后选品的询盘首次推广来源（主线已合入交付（commit 63d91e847）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001108 | CP-000388 |
| D1-D2-ASSIGN-INBOX-ACCEPT-DOT5 | 独立验收：买家询盘入库、自动分配与商户销售收件箱（主线已合入交付（commit c6ba48b60）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001109 | CP-000388 |
| D1-D2-CSV-HANDOFF-DOT5 | 锁定买家询盘合并到商户收件箱和导出（主线已合入交付（commit 45c11ad2a）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-13、PKG-14、PKG-15、PKG-25 | D2 |  | TR-001110 | CP-000388 |
| D1-D2-OPEN-WINDOW-RPC-DOT5 | 锁定买家首笔询盘合并边界与新会话的产品归属（主线已合入交付（commit 2af4cc1e3）） | review | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D2 |  | TR-001111 | CP-000388 |
| D1-D3-FACT-REFRESH-RPC-DOT5 | 锁定买家询盘在产品规格更正后重新起草的事实版本（主线已合入交付（commit e6bd20688）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-14、PKG-15、PKG-25 | D3 |  | TR-001112 | CP-000388 |
| D1-D3-MERGED-TERMS-DOT5 | 锁定买家同号补选第二款后重新起草不混用单价与交期（主线已合入交付（commit c74011f5f）） | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-14、PKG-15、PKG-25 | D3 |  | TR-001113 | CP-000388 |
| D1-DETAIL-PRODUCT-CONTEXT | 让商户能识别买家在商品详情页询价的具体商品（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P1 | D1-PUBLIC-INQUIRY-TARGET-READ-PG、PKG-10、PKG-14、PKG-16 | D1 |  | TR-001773 | CP-000389 |
| D1-DETAIL-PRODUCT-INTAKE-DOT5 | 核对买家从商品详情询价后商户能否辨认所询商品（主线已合入交付（commit 3ed784ab7）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-15、PKG-16、PKG-18 | D1 |  | TR-001114 | CP-000388 |
| D1-DURABLE-RECEIPT-CONTRACT | 联验三步询盘经同源 Worker 落库后的隐私保护回执（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P1 | D1-PUBLIC-INQUIRY-TARGET-READ-PG、D1-PUBLIC-INQUIRY-INSERT-PG、D1-INQUIRY-FLOW-RECEIPT-UI | D1 |  | TR-001774 | CP-000389 |
| D1-DURABLE-RECEIPT-CONTRACT-INTAKE-DOT5 | 核对三步询盘页与持久化受理的回执契约（主线已合入交付（commit dceef4bd0）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-16、PKG-18 | D1 |  | TR-001115 | CP-000388 |
| D1-E1-DRAFT-RETENTION-DOT5 | 锁定关联报价草稿后的询盘留存预览（主线已合入交付（commit e5849b5ef）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-11、PKG-18、PKG-34 | D1 |  | TR-001116 | CP-000388 |
| D1-FORM-QUANTITY-CONTEXT-CRM | 单独保留未选品联系表单的采购数量（主线已合入交付（commit 51b02a22f）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-15、PKG-16、PKG-25 | D1 |  | TR-001117 | CP-000388 |
| D1-FORM-QUANTITY-CONTEXT-INTAKE-DOT5 | 核对未选品联系表单的明填采购数量是否可回读（主线已合入交付（commit 72e0b12a6）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-10、PKG-14、PKG-15、PKG-16、PKG-25 | D1 |  | TR-001118 | CP-000388 |
| D1-FORM-TURNSTILE-WIDGET | 买家询盘表单接入 Cloudflare Turnstile 容器、CSP 放行与错误文案本地化（主线已合入交付（commit 266cfe2af）） | feature | P2 |  |  |  | TR-001119 | CP-000388 |
| D1-INQUIRY-FLOW-RECEIPT-UI | 三步询盘仅在服务端回执可核实时显示已送出（Dot3）（主线已合入交付（commit fb6ecf2d6）） | fix | P1 | FRZ-05、PKG-14、PKG-16 | D1 |  | TR-001120 | CP-000388 |
| D1-INQUIRY-FORM-FIELD-INVENTORY | 询价表单可选字段盘点（PR #197 补登）（主线已合入交付（commit b691f9ddc）） | feature | P2 |  | D1 |  | TR-001121 | CP-000388 |
| D1-INTENT-NONEMPTY-PRODUCTS | 询盘意向只计入保留的非空产品 ID（PR #295 补登）（主线已合入交付（commit 6acb9c18f）） | feature | P2 |  | D1 |  | TR-001122 | CP-000388 |
| D1-PLAIN-FORM-RECEIPT-UI | 普通买家询盘表单按可核实回执展示受理状态（主线已合入交付（commit 928863b8a）） | fix | P1 |  | D1 |  | TR-001123 | CP-000388 |
| D1-PUBLIC-INQUIRY-INSERT-PG | 为已验证买家表单提供仅写的持久询盘仓储（Dot3）（主线已合入交付（commit 37a3bc74d）） | feature | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-18 | D1 |  | TR-001124 | CP-000388 |
| D1-PUBLIC-INQUIRY-TARGET-READ-PG | 校验公开询盘请求对应的已发布站点（主线已合入交付（commit 91ac5091b）） | feature | P1 | FRZ-04、FRZ-05、PKG-18 | D1 |  | TR-001125 | CP-000388 |
| D1-PUBLIC-OWNER-INBOX-DOT5 | 锁定公开询盘受理后店主收件箱新增与正常重试不重记（主线已合入交付（commit d11ee3128）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D1 |  | TR-001126 | CP-000388 |
| D1-QUOTE-ATTRIBUTION-REPLAY-QA | 锁定单品询价数量与推广归因从 Worker 到商户收件箱的联合重放（主线已合入交付（commit 432450230）） | chain | P1 |  |  |  | TR-001127 | CP-000388 |
| D1-QUOTE-SCOPE-MERGE-QA | 锁定补充询价从单款到多款时商户收件箱的数量归属（主线已合入交付（commit 0931f87fa）） | chain | P1 |  |  |  | TR-001128 | CP-000388 |
| D1-RECEIPT-SUPPRESSION-ACCEPT-DOT5 | 独立验收：买家回执受抑制时仍保留商户询盘（主线已合入交付（commit 2ac8663c3）） | review | P1 | FRZ-04、FRZ-05、PKG-10、PKG-32 | D1 |  | TR-001129 | CP-000388 |
| D1-SKU-QUANTITY-CRM | 保留单品询价的结构化数量供商户跟进（主线已合入交付（commit fa3197298）） | fix | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001130 | CP-000388 |
| D1-SKU-QUANTITY-INTAKE-DOT5 | 核对单品询价数量从买家表单到商户收件箱的传递（主线已合入交付（commit 74530701f）） | review | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001131 | CP-000388 |
| D1-SOURCE-FIELDS-CRM | 商户收件箱保留商品询盘的推广来源与落地页（主线已合入交付（commit d00c44175）） | fix | P2 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001132 | CP-000388 |
| D1-SOURCE-FIELDS-INTAKE-DOT5 | 核对并登记买家商品询盘的推广来源与落地页传递（主线已合入交付（commit a1098f992）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D1 |  | TR-001133 | CP-000388 |
| D1-STOREFRONT-FORM-TRANSPORT | 对齐买家站普通联系表单与 Worker 的安全提交格式（Dot3）（主线已合入交付（commit 581379b43）） | fix | P1 | FRZ-03、FRZ-04、FRZ-05、PKG-14、PKG-15 | D1 |  | TR-001134 | CP-000388 |
| D2-ASSIGNED-INBOX-COUNTRY-PG | D2 本人已分配询盘按买家国家与状态组合分页筛选（主线已合入交付（commit 8c4bb19f9）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  | TR-001135 | CP-000388 |
| D2-ASSIGNED-INBOX-STATUS-PG | D2 本人已分配询盘按状态有界分页筛选（主线已合入交付（commit a2a5923c5）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  | TR-001136 | CP-000388 |
| D2-AUTO-ASSIGN-SQL | PostgreSQL 收件箱自动分配（PR #126 补登）（已合入并通过 XR #1628） | feature | P2 |  | D2 |  | TR-000283、TR-000284 | CP-000387 |
| D2-CATEGORY-DESK-HANDOFF-DOT5 | 锁定混合品类询盘按完整选品分给专员并读回命中明细（主线已合入交付（commit 8995a2845）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001137 | CP-000388 |
| D2-CLOSED-RETURN-ACCEPT-DOT5 | 锁定已成交或流失的客户再次询盘独立分配（主线已合入交付（commit 1c1fef3ba）） | review | P1 | PKG-10 | D2 |  | TR-001138 | CP-000388 |
| D2-D3-BILINGUAL-NOTE-HANDOFF-DOT5 | 锁定买家补充询盘后内部协作备注与双语草拟的交接（主线已合入交付（commit bd7448206）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  | TR-001139 | CP-000388 |
| D2-D3-UNIT-DRAFT-RETURN-DOT5 | 锁定销售放弃一单最新回复后按原单位恢复两单手稿（主线已合入交付（commit a574ea1bd）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D3 |  | TR-001140 | CP-000388 |
| D2-D4-RETURN-CASEBOOK-DOT5 | 锁定老买家再次询盘时销售从联系人历史找回原单协作记录（主线已合入交付（commit e28183c23）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001141 | CP-000388 |
| D2-E1-ASSIGNED-RECEIPTS-DOT5 | 锁定同一买家两次询盘交给不同销售时各自的内部报价草稿回执（主线已合入交付（commit 4ba576727）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-11、PKG-18、PKG-34 | E1 |  | TR-001142 | CP-000388 |
| D2-E1-LAST-LINK-PREVIEW-DOT5 | 锁定两份报价草稿分次改挂时的询盘留存预览（主线已合入交付（commit 19b3b1d0a）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-11、PKG-18、PKG-34 | D2 |  | TR-001143 | CP-000388 |
| D2-FIRST-RESPONSE-PREVIEW | 只读预检询盘首次响应超时（PR #150 补登）（主线已合入交付（commit d515eadb8）） | feature | P2 |  | D2 |  | TR-001144 | CP-000388 |
| D2-GROUPED-QTY-INTAKE-DOT5 | 核对高意向询盘摘要是否截短买家明确数量（主线已合入交付（commit 77aa14a99）） | review | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  | TR-001145 | CP-000388 |
| D2-GROUPED-QTY-SUMMARY | 询盘摘要保留带分组符的完整数量和原单位（Dot3）（主线已合入交付（commit f5f6ab9b2）） | fix | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  | TR-001146 | CP-000388 |
| D2-INBOX-ARRIVAL-CURSOR-DOT5 | 锁定两名销售翻页间新到询盘的续页与刷新归属（主线已合入交付（commit 923f3cc05）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001147 | CP-000388 |
| D2-INQUIRY-LAST-ACTIVITY-RETENTION | 按买家最后一次有效补充计算合并询盘保留期（主线已合入交付（commit c9836494b）） | fix | P1 | PKG-10、PKG-14、PKG-15、PKG-19、PKG-25 | D2 |  | TR-001148 | CP-000388 |
| D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG | 为商户收件箱提供分配给本人的有界分页查询（Dot3）（主线已合入交付（commit e9c3fd808）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  | TR-001149 | CP-000388 |
| D2-MEMBER-INBOX-PG | D2 成员询盘收件箱：按 PostgreSQL 权限与分配范围读取最小摘要（主线已合入交付（commit 45eff6405）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  | TR-001150 | CP-000388 |
| D2-MEMBER-INQUIRY-TIMELINE-PG | D2 按成员询盘可见范围读取最近二十条事件摘要（主线已合入交付（commit 45dfd4127）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001151 | CP-000388 |
| D2-NEGOTIATING-RETURN-RPC-DOT5 | 锁定流失询盘由原销售重开洽谈后买家补充的归属与首响（主线已合入交付（commit 1b9fe5332）） | review | P1 | PKG-10、PKG-14、PKG-15、PKG-25 | D2 |  | TR-001152 | CP-000388 |
| D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG | 商户询盘详情读回未选品联系表单的采购数量（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P1 |  | D2 |  | TR-001775 | CP-000389 |
| D2-OWN-INQUIRY-ITEMS-PG | D2：按本人已分配询盘分页读回买家明确选择的产品与数量（Dot3）（主线已合入交付（commit f9333733d）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  | TR-001153 | CP-000388 |
| D2-OWN-INQUIRY-MESSAGE-PG | D2：按已分配询盘编号读回本人待回复的原文（Dot3）（主线已合入交付（commit 5b49dbe70）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D2 |  | TR-001154 | CP-000388 |
| D2-OWN-INQUIRY-NOTES-PG | 持久化本人当前接单询盘的内部备注并按事件编号读回（主线已合入交付（commit 9ecc1d2f3）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | M-D2 |  | TR-001155 | CP-000388 |
| D2-OWN-INQUIRY-TAGS-PG | D2-06 本人接单的询盘内部标签读取与条件更新（PostgreSQL）（主线已合入交付（commit fa90224b3）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001156 | CP-000388 |
| D2-PLATFORM-FIRST-REPLY | D2-05 正式平台回复交给发信方后记录询盘首响（主线已合入交付（commit 13bae6e29）） | feature | P2 | FRZ-04、PKG-10、PKG-18 | D2 |  | TR-000274 | CP-000388 |
| D2-REGION-ROUTING-TIMELINE-DOT5 | 锁定询盘地区规则调整前后的归属、收件箱与分配时间线（主线已合入交付（commit b8037e0b9）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001157 | CP-000388 |
| D2-REPLY-SLA-ROUNDTRIP-DOT5 | 锁定已确认的首次回复写入和逾期预览之间的数据库往返（主线已合入交付（commit d28ee0abe）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D2 |  | TR-001158 | CP-000388 |
| D2-RESTORE-CONTACT-COUNT | 捞回询盘时不重复增加联系人的询盘数（PR #304 补登）（主线已合入交付（commit 61d6dc05f）） | feature | P2 |  | D2 |  | TR-001159 | CP-000388 |
| D2-RESTORE-SLA-RETENTION-DOT5 | 锁定商户捞回误标询盘后的首响计时与留存（主线已合入交付（commit 7f4f894a1）） | review | P1 | FRZ-05、PKG-03、PKG-10 | D2 |  | TR-001160 | CP-000388 |
| D2-RETENTION-PREVIEW | 查看待清理询盘（只读）（PR #131 补登）（已合入并通过 XR #1640） | feature | P2 |  | D2 |  | TR-000295 | CP-000387 |
| D2-SQL-MERCHANT-HIDE-PROBES | SQL 商户询盘列表隐藏每日自测（PR #257 补登）（主线已合入交付（lock .eng/test-locks/d2-sql-merchant-hide-probes-tests.json）） | feature | P2 |  | D2 |  | TR-001161 | CP-000388 |
| D2-SUMMARY-SKU-QUANTITY | D2 单品询盘摘要优先保留明填数量而非无关裸数字（主线已合入交付（commit d97b58186）） | fix | P2 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  | TR-001162 | CP-000388 |
| D2-ZH-GROUPED-QTY-REGRESSION | Dot3：修复中文紧贴分组数量时询盘摘要截尾或漏项（主线已合入交付（commit 0a907a843）） | fix | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  | TR-001163 | CP-000388 |
| D2-ZH-GROUPED-QTY-REGRESSION-INTAKE-DOT5 | 复核中文询盘紧贴分组数量时摘要丢单位或截尾（主线已合入交付（commit b20083d76）） | review | P1 | FRZ-05、PKG-04、PKG-10、PKG-13、PKG-32 | D2 |  | TR-001164 | CP-000388 |
| D3-BILINGUAL-ATTACHMENT-RECHECK | D3 双语草稿重拟时剔除失效附件并核对审计（主线已合入交付（commit b8185f3c8）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  | TR-001165 | CP-000388 |
| D3-BILINGUAL-FACT-LOCALE | D3 双语回复草稿按实际买家语言无损格式化已核实事实（主线已合入交付（commit 2de8d8e45）） | fix | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  | TR-001166 | CP-000388 |
| D3-BILINGUAL-PREVIEW-RPC | Dot2 商户 RPC 接入 Dot3 现有双语询盘草稿预览（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-15、PKG-32 | D3 |  | TR-001776 | CP-000389 |
| D3-BILINGUAL-PREVIEW-RPC-INTAKE-DOT5 | 核对商户起草入口能否显式选择买家语言并取得中文对照（主线已合入交付（commit 9eb129c20）） | review | P1 | FRZ-05、PKG-01、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-15、PKG-32 | D3 |  | TR-001167 | CP-000388 |
| D3-BILINGUAL-TRADITIONAL-ZH | 双语回复草稿的繁中买家正文与选定语言一致（主线已合入交付（commit 07c04b6e9）） | fix | P1 | FRZ-05、PKG-03、PKG-04、PKG-08、PKG-10、PKG-13、PKG-32 | D3 |  | TR-001168 | CP-000388 |
| D3-DAY14-FOLLOWUP | 为无后续的报价补齐第十四天跟进草稿（主线已合入交付（commit dc185414c）） | fix | P1 | FRZ-05、PKG-03、PKG-10、PKG-32 | D3 |  | TR-001169 | CP-000388 |
| D3-DAY14-FOLLOWUP-INTAKE-DOT5 | 核对报价跟进草稿第十四天的独立提醒阶段（主线已合入交付（commit 9cdf387aa）） | review | P1 | FRZ-05、PKG-03、PKG-10、PKG-32 | D3 |  | TR-001170 | CP-000388 |
| D3-DRAFT-COMMERCIAL-PENDING | D3 询盘草稿将无依据的英文商业承诺替换为明确待填项（主线已合入交付（commit a967b4b99）） | fix | P1 | FRZ-05、PKG-01、PKG-04、PKG-08、PKG-10、PKG-13、PKG-15、PKG-32 | D3 |  | TR-001171 | CP-000388 |
| D3-E1-DUAL-DRAFT-DOT5 | 锁定同一询盘的手写回复与内部报价草稿独立恢复和放弃（主线已合入交付（commit a0e4f26d6）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-11、PKG-18 | D3 |  | TR-001172 | CP-000388 |
| D3-LATEST-REPLY-HANDOFF-DOT5 | 锁定同一询盘两次回复的最新投递与首次响应（主线已合入交付（commit 3cf6f2199）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001173 | CP-000388 |
| D3-OWN-MANUAL-DRAFT-CONTEXT-PG | D3 同一快照核对本人指定手写草稿与当前接单询盘原文（主线已合入交付（commit 3bc2b3efe）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001174 | CP-000388 |
| D3-OWN-MANUAL-DRAFT-DISCARD-PG | 按已读原文安全放弃本人接单的未发送手写回复草稿（主线已合入交付（commit e58964b3b）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001175 | CP-000388 |
| D3-OWN-MANUAL-DRAFT-READ-PG | 读取本人当前接单询盘的手写未发送回复草稿（Dot3）（主线已合入交付（commit 3865ed84f）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001176 | CP-000388 |
| D3-OWN-MANUAL-DRAFT-RESUME-PG | D3 按本人接单的询盘恢复最近一份未发手写草稿（主线已合入交付（commit df4fa6686）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001177 | CP-000388 |
| D3-OWN-MANUAL-DRAFT-SAVE-PG | 为本人接单的询盘保存一份手写未发送回复草稿（Dot3）（主线已合入交付（commit d58f8d83d）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001178 | CP-000388 |
| D3-OWN-REPLY-DELIVERY-PG | D3 读取可见询盘上本人最近批准的平台回复投递状态（主线已合入交付（commit 7d7a683fc）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001179 | CP-000388 |
| D3-REPLY-FAILED-HANDOFF-DOT5 | 锁定销售与店主两次回复失败时各自的交接回执和询盘首响（主线已合入交付（commit 1197d7b43）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001180 | CP-000388 |
| D3-REPLY-TEMPLATE-CONTENT-PG | D3 管理员读取与按原文校验更新回复模板主题和正文（主线已合入交付（commit ba80e7a49）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001181 | CP-000388 |
| D3-REPLY-TEMPLATE-CREATE-PG | D3 管理员创建租户共享回复模板并原子审计（主线已合入交付（commit 78f77e4e0）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001182 | CP-000388 |
| D3-REPLY-TEMPLATE-INVENTORY-PG | 商户查看已存回复模板清单（PR #293 补登）（主线已合入交付（merged PR #293）） | feature | P2 |  | D3 |  | TR-001183 | CP-000388 |
| D3-REPLY-TEMPLATE-RENAME-PG | D3 管理员按原名并发校验重命名租户共享回复模板（主线已合入交付（commit 0957779ca）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001184 | CP-000388 |
| D3-REPLY-TEMPLATE-ROUNDTRIP-DOT5 | 锁定管理员创建及改名后销售端回复模板清单读回（主线已合入交付（commit 8d78c9090）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001185 | CP-000388 |
| D3-TEMPLATE-REUSE-DRAFT-DOT5 | 锁定回复模板旧名复用后销售草稿的原始归属（主线已合入交付（commit 84d6ccacf）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001186 | CP-000388 |
| D3-TEMPLATE-SPLIT-EDIT-DOT5 | 锁定店主改名与管理员修文后销售所见仍对应同一回复模板（主线已合入交付（commit c511405d2）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D3 |  | TR-001187 | CP-000388 |
| D4-BASELINE-CURSOR-HANDOFF-QA | D4 商机编辑基线续页按当前改派、角色和租户重新授权（主线已合入交付（commit a6a571acd）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  | TR-001188 | CP-000388 |
| D4-BUYER-CONTACT-CSV-IMPORT-PG | D4-06 导入买家联系人 CSV 并记录来源（主线已合入交付（commit 6bd77f47f）） | feature | P2 | FRZ-04、PKG-10、PKG-18、PKG-32 | D4 |  | TR-001189 | CP-000388 |
| D4-COMPANY-PRETAG-HANDOFF-DOT5 | 锁定已分级企业联系人首次询盘后的公司视图与历史原文（主线已合入交付（commit ac73c6f3c）） | review | P1 | PKG-10、PKG-13、PKG-14、PKG-32 | D4 |  | TR-001190 | CP-000388 |
| D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG | D4 从可见询盘续读同一联系人的其他可见询盘摘要（主线已合入交付（commit 6790e54ab）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  | TR-001191 | CP-000388 |
| D4-CONTACT-INQUIRY-HISTORY-PG | D4 从可见询盘读取同一联系人最近的其他可见询盘摘要（主线已合入交付（commit e9ae5b995）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001192 | CP-000388 |
| D4-DEAL-BASELINE-CALENDAR-DAY | D4 本人未关闭商机列表按原始日历日读取下次跟进日期（主线已合入交付（commit ee0ef18d4）） | fix | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001193 | CP-000388 |
| D4-DEAL-DUAL-EDIT-REPLAY-DOT5 | 锁定销售从同一商机快照分别改期和改预计金额后的重放（主线已合入交付（commit 15e0dc79f）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  | TR-001194 | CP-000388 |
| D4-DEAL-RESCHEDULE-CALENDAR-DAY | 商机改期按原始日历日比较现值、目标和重试（主线已合入交付（commit cc4556fd7）） | fix | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001195 | CP-000388 |
| D4-DUE-INFLIGHT-SNAPSHOT-DOT5 | 锁定商机改期过程中旧快照晚到不覆盖新清单（主线已合入交付（commit 2e0d6dd7d）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34、ADM-UI | D4 |  | TR-001196 | CP-000388 |
| D4-DUE-WINDOW-REFILL-DOT5 | 锁定销售清除与恢复跟进日期时到期清单第 50 位的补位（主线已合入交付（commit 4918221c1）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  | TR-001197 | CP-000388 |
| D4-FORECAST-READBACK-DOT5 | 锁定销售更正两笔相邻大额商机后清空与零值的真实刷新（主线已合入交付（commit 43f95bff9）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34、ADM-UI | D4 |  | TR-001198 | CP-000388 |
| D4-HISTORY-SPAM-REFILL-QA | D4 联系人最近历史在询盘标垃圾后按可见范围补位（主线已合入交付（commit 9cc28eef2）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001199 | CP-000388 |
| D4-IMPORT-COMMIT-RECEIPT-DOT5 | 锁定联系人导入已提交却丢回执时的核实提示与补录（主线已合入交付（commit 8464a8e52）） | review | P1 | FRZ-04、FRZ-09、PKG-10、PKG-18、PKG-32 | D4 |  | TR-001200 | CP-000388 |
| D4-INQUIRY-CONTACT-LINK-PG | 新询盘入库时关联本租户买家联系人（PR #285 补登）（主线已合入交付（merged PR #285）） | feature | P2 |  | D4 |  | TR-001201 | CP-000388 |
| D4-INQUIRY-CSV-PROVENANCE-QA-DOT5 | D4 首次询盘建联系人和 CSV 导入来源保留的独立验收（主线已合入交付（commit e911ca8b4）） | review | P1 | FRZ-04、PKG-10、PKG-18、PKG-32 | D4 |  | TR-001202 | CP-000388 |
| D4-INQUIRY-HISTORY-ROUNDTRIP-DOT5 | 锁定同一买家跨渠道询盘与联系人历史回读（主线已合入交付（commit c559db0b2）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001203 | CP-000388 |
| D4-OWN-DEAL-EDIT-BASELINES-PG | D4 本人未关闭商机的跟进日期与预计金额编辑基线分页读取（主线已合入交付（commit 84bc91979）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001204 | CP-000388 |
| D4-OWN-DEAL-FOLLOWUP-DUE-PG | D4 按到期日读取本人最早待跟进的未关闭商机（主线已合入交付（commit 3c1037072）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001205 | CP-000388 |
| D4-OWN-DEAL-FOLLOWUP-RESCHEDULE-PG | 调整本人未关闭商机的下次跟进日期（PR #308 补登）（主线已合入交付（merged PR #308）） | feature | P2 |  | D4 |  | TR-001206 | CP-000388 |
| D4-OWN-DEAL-FOLLOWUP-ROUNDTRIP-DOT5 | 独立验收：销售本人商机的跟进日期读取、修改与换负责人（主线已合入交付（commit ff34fd705）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-34 | D4 |  | TR-001207 | CP-000388 |
| D4-OWN-DEAL-FORECAST-AMOUNT-PG | 更正本人未关闭商机的内部预计金额（PR #317 补登）（主线已合入交付（lock .eng/test-locks/locks-d4-own-deal-forecast-amount-pg-tests.json）） | feature | P2 |  | D4 |  | TR-001208 | CP-000388 |
| D4-OWN-DEAL-STAGE-PG | D4 按商机编号只读本人负责商机的当前阶段（含已成交和已流失）（主线已合入交付（commit b3e0d5b2b）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18 | D4 |  | TR-001209 | CP-000388 |
| D4-REOPEN-DUE-HANDOFF-DOT5 | 锁定商机成交或流失后退出待跟进、重开后按原日期恢复并可改期（主线已合入交付（commit 1bf72f539）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-10、PKG-18、PKG-34 | D4 |  | TR-001210 | CP-000388 |
| D4-TIER-EXPORT-RECONCILE-DOT5 | 锁定采购联系人换岗后企业视图与分级导出名单同步（主线已合入交付（commit 422de1a30）） | review | P1 | PKG-10、PKG-32 | D4 |  | TR-001211 | CP-000388 |
| D5-BUYER-CHAT-WIDGET | 买家站 Chat 站内 AI 客服区块与浮窗（对接 /_api/chat 与 /_api/inquiry，三语与 D5-01 披露）（主线已合入交付（commit 71447dbe4）） | feature | P1 |  |  |  | TR-001212 | CP-000388 |
| D5-CHAT-EN-HOW-MUCH | 识别英语买家 How much for 批量询价并引导留资（主线已合入交付（commit 37bc1b3c7）） | fix | P1 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001213 | CP-000388 |
| D5-CHAT-EN-LEAD-VARIANTS | D5 站点客服识别英文价格复数、交期复数及连字符和英式定制用语（主线已合入交付（commit 7fd27a79f）） | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001214 | CP-000388 |
| D5-CHAT-EXPLICIT-MODEL-MATCH | D5 客服明确单一型号时不以普通词重合引用其他型号的规格（主线已合入交付（commit 172c634c0）） | fix | P1 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001215 | CP-000388 |
| D5-CHAT-FACT-TOKEN-BOUNDARIES | D5 站点客服按完整型号和功率词匹配事实，避免相近型号串答（主线已合入交付（commit e93c6bfac）） | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001216 | CP-000388 |
| D5-CHAT-HANDOFF-INBOX-ACCEPT-DOT5 | 独立验收：买家聊天显式转询盘与商户收件箱（主线已合入交付（commit cf18f4d98）） | review | P1 | PKG-10、PKG-13、PKG-14 | D5 |  | TR-001217 | CP-000388 |
| D5-CHAT-INCREMENTAL | 按客服开关刷新增量页面和资源（主线已合入交付（commit 2482f5adb）） | fix | P1 | FRZ-05、PKG-09、PKG-16、PKG-31 | D5 |  | TR-001218 | CP-000388 |
| D5-CHAT-INCREMENTAL-INTAKE-DOT5 | 核验客服浮窗开关切换后的增量页面和同版静态资源（主线已合入交付（commit 8b00910f7）） | review | P1 | FRZ-05、PKG-09、PKG-16、PKG-31 | D5 |  | TR-001219 | CP-000388 |
| D5-CHAT-MESSAGE-ROUTING-DOT5 | 锁定英文咨询转留言后两名销售的收件箱轮派（主线已合入交付（commit b34f4d1eb）） | review | P1 | PKG-04、PKG-10、PKG-14、PKG-15、PKG-25 | D5 |  | TR-001220 | CP-000388 |
| D5-CHAT-MODEL-SUFFIX | 客服明确单一后缀型号时不混答同系列其他款（Dot3）（主线已合入交付（commit 4376bc8c7）） | fix | P1 | FRZ-05、PKG-10、PKG-13、PKG-14 | D5 |  | TR-001221 | CP-000388 |
| D5-CHAT-MODEL-SUFFIX-INTAKE-DOT5 | 核对客服按同系列不同后缀型号回答商品规格（主线已合入交付（commit 2b4e43bb7）） | review | P1 | FRZ-05、PKG-10、PKG-13、PKG-14 | D5 |  | TR-001222 | CP-000388 |
| D5-CHAT-WIDGET-LEAD-BRIDGE | 接通客服浮窗明确同意留资后的询盘受理与回执（主线已合入交付（commit 28642bca7）） | fix | P1 | PKG-03、PKG-10、PKG-13、PKG-14、PKG-16 | D5 |  | TR-001223 | CP-000388 |
| D5-CHAT-WIDGET-LEAD-INTAKE-DOT5 | 核对客服浮窗明确同意留资后的询盘受理回执（主线已合入交付（commit 04e8afc29）） | review | P1 | PKG-03、PKG-10、PKG-13、PKG-14、PKG-16 | D5 |  | TR-001224 | CP-000388 |
| D5-CHAT-ZH-CN-LEAD-BOUNDARIES | D5 站点客服区分简体中文制造日期、退换货期限问答与真实商务需求（主线已合入交付（commit 47a655b63）） | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001225 | CP-000388 |
| D5-CHAT-ZH-TW-LEAD-CAPTURE | D5 站点客服识别繁体中文询价、交期、起订量及定制需求（主线已合入交付（commit 8cc1f9609）） | fix | P2 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001226 | CP-000388 |
| D5-HOW-MUCH-INTAKE-DOT5 | 核对英文买家直接问总价时能否进入留资引导（主线已合入交付（commit a2c85ec75）） | review | P1 | FRZ-05、PKG-10、PKG-14 | D5 |  | TR-001227 | CP-000388 |
| DEPLOY-ACCESS-GATE-PAGE | 测试服官网去掉访问密码；admin./ops. 用访问密码网页替代浏览器 Basic Auth 弹窗（所有者 2026-12-18）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | J4 |  | TR-000332 | CP-000387 |
| DEPLOY-ADMIN-PROFILE | 测试服后台启动时必须显式指定档位（主线已合入交付（commit 922a8b094）） | fix | P2 |  |  |  | TR-001228 | CP-000388 |
| DEPLOY-AUTOMERGE-HANDOFF-TEST | 接通自动合并后主线版本的受控测试服部署触发（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-04、PKG-25 | J4 |  | TR-000333 | CP-000387 |
| DEPLOY-B024-STOREFRONT-MOUNT | 测试服无损挂载 waimao-storefront.service、三段式域名分流与运行版本页面实测回执（B-024 / INIT_VERSION=6）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J4 |  | TR-000334 | CP-000387 |
| DEPLOY-MULTI-APP-DOMAIN | 测试服部署支持 admin/www/ops 三端与 residential-agent.com 域名反代（主线已合入交付（commit 26b830f19）） | feature | P2 |  |  |  | TR-001229 | CP-000388 |
| DOCS-UI-AUDIT-ROUND3-HANDOVER | 归档第三轮前端 UI 审计报告、Figma 逐帧覆盖表与 UI 移交单（主线已合入交付（commit 3a477f7c4）） | feature | P2 |  |  |  | TR-001230 | CP-000388 |
| DOCS-UI-GAP-AUDIT | 前端 UI 遗漏核查报告（对照 #1237 197 WP 与 main 源码）（主线已合入交付（commit dbe0996a9）） | ops | P1 |  |  |  | TR-001231 | CP-000388 |
| DOCS-UI-LAUNCH-DISPATCH | 前端 UI 上线派工清单：记录所有者 2026-12-15 裁定并按工位拆分待领任务（主线已合入交付（commit 7dddd6d77）） | feature | P1 |  |  |  | TR-001232 | CP-000388 |
| DOCS-UI-LAUNCH-REQUIREMENTS | 前端 UI 上线全量需求报告（Figma 4428 帧复核，197 个工作包基线，对应 PR #1237）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | I3 |  | TR-000335 | CP-000387 |
| DOMAIN-C8-UI | 商户后台自定义域名管理工作台（D07 / F03-C8 / OX14）（主线已合入交付（commit 1946cce56）） | feature | P2 |  |  |  | TR-001233 | CP-000388 |
| DOMAIN-C8-UI-WIRE | 域名工作台接真实 C8 后端接口、KYB T0/T1 门禁与 OX14 解绑回执闭环（UI-DK-08 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000336 | CP-000387 |
| DS-DESIGN-TOKENS-PKG | 新建 packages/design-tokens 统一 admin、www、ops 三端设计令牌（UI-DS-01，所有者已批准）（主线已合入交付（commit 86caefaa2）） | feature | P1 |  |  |  | TR-000638 | CP-000388 |
| DSN-AUTO | Figma：自动化配方库与流程画布、询价表单字段设计器（主线已合入交付（commit f42fac7e3）） | feature | P1 |  | H6 |  | TR-001234 | CP-000388 |
| DSN-BLK | 网站组件库设计稿：39 类 172 种区块样式、6 套主题、10 行业 × 8 页模板、编辑器 6 屏、交互与动效（Figma） | feature | P1 |  | C1 |  | TR-000194 | CP-000260 |
| DSN-BLK3 | Figma：外贸特有买家站组件 B1–B18、缺的流程页（报价单查看、经销商审核、邮件模板）、阿拉伯语 RTL 版式、动效预设 | feature | P1 | DSN-BLK | C1 |  | TR-000209 | CP-000272 |
| DSN-SEO | Figma：后台 SEO 工作台（逐页标题描述与搜索预览、301、站点地图、结构化数据与 hreflang 状态、站长工具与收录数据、分享卡片、图片 alt 与性能体检、AI 搜索可见性） | feature | P1 |  | C9 |  | TR-000208 | CP-000272 |
| E1-BUYER-AMEND-DRAFT-DOT5 | 锁定买家两次变更需求后的报价草稿修订链（主线已合入交付（commit 5dce4f43f）） | review | P1 | PKG-10、PKG-11、PKG-14、PKG-15、PKG-25 | E1 |  | TR-001235 | CP-000388 |
| E1-D1-RELIST-SNAPSHOT-DOT5 | 锁定商品换代复用原链接名后询盘与未发报价的历史快照（主线已合入交付（commit b87f505ee）） | review | P1 | FRZ-04、PKG-18、PKG-34 | E1 |  | TR-001236 | CP-000388 |
| E1-DRAFT-UNIT-ROUNDTRIP-DOT5 | 锁定报价草稿混合计量、逐行舍入与备注包装回读（主线已合入交付（commit f3939c541）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-11 | E1 |  | TR-001237 | CP-000388 |
| E1-E2-BUYER-INVOICE-READ-DOT5 | 锁定买家已审报价到形式发票收款信息核验（主线已合入交付（commit 4c2292944）） | review | P1 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  | TR-001238 | CP-000388 |
| E1-EQUAL-TOTAL-DRAFT-PREVIEW-DOT5 | 锁定同额换行报价草稿修订后的双语量价预览（主线已合入交付（commit 3860309ef）） | review | P1 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  | TR-001239 | CP-000388 |
| E1-OWN-INQUIRY-QUOTE-DRAFT-CREATE-PG | 为本人当前接单询盘保存内部报价草稿（主线已合入交付（commit 921803ee0）） | feature | P1 | FRZ-04、FRZ-05、PKG-04、PKG-11、PKG-18 | E1 |  | TR-001240 | CP-000388 |
| E1-OWN-INQUIRY-QUOTE-DRAFT-HTTP | 为本人接单的询盘提供内部报价草稿接口（主线已合入交付（commit b2f1dd288）） | feature | P1 | FRZ-04、FRZ-09、PKG-18 | E1 |  | TR-001241 | CP-000388 |
| E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG | 商户按询盘和报价编号读取本人未发送草稿（主线已合入交付（commit 80f04e4b1）） | feature | P1 |  | E1 |  | TR-001242 | CP-000388 |
| E1-PREFILL-CURRENCY | 为目录报价预填提供可核对来源币种的兼容契约（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-05、PKG-01、PKG-08、PKG-30 | E1 |  | TR-001777 | CP-000389 |
| E1-PREFILL-CURRENCY-INTAKE-DOT5 | 核对同一商品重定价后目录预填能否区分币种（主线已合入交付（commit 7e8791c70）） | review | P2 | FRZ-05、PKG-01、PKG-08、PKG-30 | E1 |  | TR-001243 | CP-000388 |
| E1-PROFORMA-EMPTY-LINES | E1 拒绝生成已批准但无行项目的正式单据，保留免费样品零元单（主线已合入交付（commit 4dbef873e）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-28 | E1 |  | TR-001244 | CP-000388 |
| E1-PROFORMA-EXPIRY-BOUNDARY | E1 形式发票已发送和已查看报价在有效期截止瞬间起标记过期（主线已合入交付（commit d49a62e77）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-28 | E1 |  | TR-001245 | CP-000388 |
| E1-PROFORMA-TAX-LOCALE | 英文形式发票按语言显示平台默认贸易术语责任提示（主线已合入交付（commit f75659091）） | fix | P2 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  | TR-001246 | CP-000388 |
| E1-PROFORMA-TAX-LOCALE-INTAKE-DOT5 | 核对并登记英文形式发票默认税费提示的语言缺口（主线已合入交付（commit 0ce3f1097）） | review | P1 | FRZ-05、PKG-03、PKG-11、PKG-28 | E1 |  | TR-001247 | CP-000388 |
| E1-PROFORMA-TOTAL-CONSISTENCY | E1 形式发票生成时核对行项目小计之和与报价总额（主线已合入交付（commit 37f0e1b02）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-28 | E1 |  | TR-001248 | CP-000388 |
| E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY | E1 人工批准报价严格校验有效期并在到期拒绝时保留原草稿（主线已合入交付（commit 23e39717d）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  | TR-001249 | CP-000388 |
| E1-QUOTE-DRAFT-CALENDAR-DATE | E1 创建报价草稿时拒绝不存在的有效期日历日（主线已合入交付（commit 01b569731）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  | TR-001250 | CP-000388 |
| E1-QUOTE-DRAFT-SESSION-RETRY-QA | 锁定同一商户成员重新登录后重试只保留一份内部报价草稿（主线已合入交付（commit ab04b5355）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | E1 |  | TR-001251 | CP-000388 |
| E1-QUOTE-INCOTERM-PLACE | 报价草稿修订和双语预览保留贸易术语指定地点（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-04、FRZ-05、PKG-03、PKG-11、PKG-15、PKG-28 | E1 |  | TR-001778 | CP-000389 |
| E1-QUOTE-INCOTERMS | E1 报价草稿支持企业档案中的其余六个贸易术语并提供双语进口责任提示（主线已合入交付（commit ab4021a57）） | fix | P1 | FRZ-04、FRZ-05、PKG-03、PKG-11、PKG-15、PKG-28 | E1 |  | TR-001252 | CP-000388 |
| E1-QUOTE-LINE-BOUNDS | E1 报价草稿及修订统一限制行描述长度与整数数量（主线已合入交付（commit ef893335d）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  | TR-001253 | CP-000388 |
| E1-QUOTE-LINE-UNIT | E1 报价草稿、修订和双语单据逐行保留计量单位（主线已合入交付（commit 747965e5b）） | fix | P1 | FRZ-04、FRZ-05、PKG-11、PKG-15、PKG-28 | E1 |  | TR-001254 | CP-000388 |
| E1-QUOTE-PLACE-INTAKE-DOT5 | 核对未发报价草稿能否保留贸易术语指定地点（主线已合入交付（commit af629c00d）） | review | P1 | FRZ-04、FRZ-05、PKG-03、PKG-11、PKG-15、PKG-28 | E1 |  | TR-001255 | CP-000388 |
| E1-QUOTE-REVISION-LIMIT | E1 报价修订达到第 999 版后保持原稿并拒绝越界（主线已合入交付（commit b84b2a84d）） | fix | P2 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  | TR-001256 | CP-000388 |
| E1-QUOTE-REVISION-TOTAL-ACCEPT-DOT5 | 独立验收：报价修订合计边界与买家审批快照（主线已合入交付（commit 2d5cd3c32）） | review | P1 | FRZ-04、FRZ-05、PKG-11、PKG-15 | E1 |  | TR-001257 | CP-000388 |
| E1-RESTORED-CATALOG-PREFILL-DOT5 | 核对旧商品版本恢复后报价预填不复活到期价（主线已合入交付（commit cbd109c3f）） | review | P1 | FRZ-05、PKG-01、PKG-08、PKG-30 | E1 |  | TR-001258 | CP-000388 |
| E1-SALES-OWNER-REVIEW-DOT5 | 锁定销售接单起草、店主逐版确认与买家重复查看的角色交接（主线已合入交付（commit 4ba159531）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-11、PKG-13、PKG-14、PKG-15、PKG-25 | E1 |  | TR-001259 | CP-000388 |
| E1-SAMPLE-FREIGHT-DRAFT-DOT5 | 锁定样品草稿运费修改、回滚、重加后的总额（主线已合入交付（commit d6679a1c6）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-11 | E1 |  | TR-001260 | CP-000388 |
| E1-YEAR-TURN-QUOTE-RPC-DOT5 | 锁定跨年重试报价草稿后买家看到的原单与新年度连续编号（主线已合入交付（commit d815de688）） | review | P1 | FRZ-05、PKG-03、PKG-04、PKG-10、PKG-11、PKG-13、PKG-14、PKG-15、PKG-25 | E1 |  | TR-001261 | CP-000388 |
| E2-E3-DISPUTE-READ-QA-DOT5 | 独立验收：TEST 支付记录、商户状态与待举证队列的一致读回（主线已合入交付（commit 0dc21c8c1）） | review | P1 | FRZ-04、PKG-11、PKG-18 | E3 |  | TR-001262 | CP-000388 |
| E2-SANDBOX-EVIDENCE | 收款连接沙箱成功记录只读预检（PR #191 补登）（主线已合入交付（commit 835da0c1a）） | feature | P2 |  | E2 |  | TR-001263 | CP-000388 |
| E3-PAYMENT-STATUS-READ | 商户只读已存收款请求状态（PR #184 补登）（主线已合入交付（commit 75902291d）） | feature | P2 |  | E3 |  | TR-001264 | CP-000388 |
| E4-DISPUTE-EVIDENCE-QUEUE | 已记录争议的待举证清单（PR #203 补登）（主线已合入交付（commit de538cfd2）） | feature | P2 |  | E4 |  | TR-001265 | CP-000388 |
| E4-DISPUTE-STATUS-READ-PG | E4 按已知争议编号只读核对举证与结案状态（主线已合入交付（commit 53a34722e）） | feature | P2 | FRZ-04、FRZ-05、PKG-04、PKG-11、PKG-18 | E4 |  | TR-001266 | CP-000388 |
| E4-EVIDENCE-REFRESH-DOT5 | 锁定商户按争议编号刷新截止顺序与同类证据准备进度（主线已合入交付（commit efaf6e7d6）） | review | P1 | FRZ-04、FRZ-05、FRZ-09、PKG-04、PKG-11、PKG-18、ADM-UI | E4 |  | TR-001267 | CP-000388 |
| ENG-01 | 工程状态系统 CLI（tools/eng）：事件日志、任务与锁、证据、检查点、恢复、备份 | infra | P0 |  |  |  | TR-000044、TR-000110、TR-000111 | CP-000161 |
| ENG-02 | 恢复能力验收：十二个中断场景实测通过 | infra | P0 | ENG-01 |  |  | TR-000112、TR-000113 | CP-000164 |
| ENG-03 | 项目级恢复 Skills（八个） | infra | P0 | ENG-01 |  |  | TR-000008、TR-000048、TR-000114 | CP-000164 |
| ENG-04 | 会话 Hooks：启动时状态与恢复提示、压缩前与结束时自动检查点 | infra | P0 | ENG-01 |  |  | TR-000009、TR-000049、TR-000115 | CP-000164 |
| ENG-05 | 开发服务栈与本机 PostgreSQL 18（Preview 通道）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  |  |  | TR-000010、TR-000020、TR-000149 | CP-000387 |
| ENG-06 | 本地备份与恢复演练 | infra | P0 | ENG-01 |  |  | TR-000050、TR-000117、TR-000118 | CP-000164 |
| ENG-07 | 可复用的项目级 Workflows 与 Agent 规程 | infra | P1 | ENG-01 |  |  | TR-000045、TR-000116 | CP-000164 |
| ENG-08 | 统一验收脚本 tools/accept | infra | P1 | ENG-01 |  |  | TR-000051、TR-000119 | CP-000164 |
| ENG-09 | 持久化工程文档：PRD、ARCHITECTURE、API、DATABASE、SECURITY、TESTING、DEPLOYMENT、ACCEPTANCE | infra | P1 |  |  |  | TR-000046、TR-000055、TR-000057 | CP-000033 |
| ENG-10 | Figma 项目文件、设计令牌与状态登记（主线已合入交付（commit 045d62443）） | infra | P2 | ENG-01 |  |  | TR-000138、TR-000176 | CP-000388 |
| ENG-11 | 多 Agent 交接一致性：注入全员实时进度、Gemini 钩子读真实状态、提交署名、测试锁入库 | infra | P0 |  |  |  | TR-000107、TR-000108、TR-000109 | CP-000157 |
| ENG-12 | 会话注入加文件级动态：未提交改动（文件、最后修改时间、任务锁持有者）与最近提交（谁改了哪些文件） | infra | P0 |  |  |  | TR-000128、TR-000129、TR-000130 | CP-000190 |
| ENG-13 | 云端为主的多AI调度器（conductor）：路由、额度冷却等重置、看门狗、每任务工作区、合并队列、四个模型驱动 | infra | P0 |  |  |  | TR-000131、TR-000132、TR-000133 | CP-000217 |
| ENG-14 | 调度器 v2：各自分支传输（云端会话只推自己的分支、本地机器推 worker/ 分支）与本地顶替总控（主线已合入交付（commit fecf03233）） | feature | P1 |  |  |  | TR-001268 | CP-000388 |
| ENG-15 | 多模型协作改走 GitHub 原生：任务同步成 Issue 并分派、PR 策略检查与 CI、合并后写回 .eng、Claude 定时任务与 Codex/Gemini Action 接入 | feature | P0 | ENG-13 |  |  | TR-000134、TR-000135 | CP-000217 |
| ENG-16 | 测试服务器自动部署：合并到 main 后经 GitHub Actions SSH 部署后台与数据库（主线已合入交付（commit 7f983d469）） | infra | P1 |  |  |  | TR-000179、TR-001269 | CP-000388 |
| ENG-17 | 工位自驱 PR：策略检查认 agents-auto 标记，不再要求所有者贴 agents:manual（全部自动合并） | feature | P0 | ENG-15 |  |  | TR-000152 | CP-000260 |
| ENG-18 | 跨分支领取锁：eng-claims 分支原子领取、next 过滤已领与已开 PR、领取过期（主线已合入交付（commit 90beafadc）） | infra | P1 |  | ENG |  | TR-000180、TR-001270 | CP-000388 |
| ENG-18-LEGACY-STATUS-NOTE-DOT5 | 为 ENG-18 主线旧阻塞补登记 Git-v2 生效及未结评审证据（主线已合入交付（commit 90beafadc）） | review | P1 | FIX-ENG-18、XR-FIX-ENG-18 | ENG |  | TR-001271 | CP-000388 |
| ENG-19 | 多人多 Claude 云端自动化：agents-policy 按仓库写权限放行、受保护路径分级、要求 eng-claims 领取记录、允许另一 Claude 会话做交叉评审（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | ENG-18 |  |  | TR-000181、TR-000304 | CP-000387 |
| ENG-21 | PR 门禁：会话自贴 agents:manual（3.17）与同 PR 登记新任务（3.18）（主线已合入交付（commit e9e07c4ef）） | infra | P1 |  |  |  | TR-000273 | CP-000388 |
| ENG-22 | 无人值守自动化底座：分片台账 .eng/inbox/、main 自动归并与事件驱动自动合并（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  |  |  | TR-000290 | CP-000387 |
| ENG-23 | 防停工自愈层：PR 自动同步主线、失败诊断评论、24h 停滞标记与 Dot 熔断切轨规程（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | ENG-22 |  |  | TR-000337 | CP-000387 |
| ENG-24 | 制定 Mac Gemini App (carbon) 蜂群与服务器隔离工作区协同上线手册（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  |  |  | TR-000338 | CP-000387 |
| ENG-25 | Git 自动下发上线作战令（agy1/swarm 双 carbon 蜂群主攻 P0、dot1-5 收敛低难度）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 | FRZ-05 |  |  | TR-000339 | CP-000387 |
| ENG-25-AGY2-UI-DIRECTIVE | 新增无限额度 UI 前端总攻工位 agy2 的作战令、上岗手册与 ENG-25 档位 A 门禁路由（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  |  |  | TR-000340 | CP-000387 |
| ENG-27-DIRECTIVE-MULTI-AI-ROUTING | 升级 directive.mjs 角色路由与档位 A 门禁以支持多路扩容 agy3..N / swarm2+ / claude 无限并发蜂群（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J2 |  | TR-000341 | CP-000387 |
| ENG-CONNECTOR-INBOX-DOCS | 统一连接器普通交付与根工位的分片和自动合并说明（主线已合入交付（commit 630d0167c）） | fix | P1 | ENG-09、ENG-15 | ENG |  | TR-001272 | CP-000388 |
| ENG-CONNECTOR-INBOX-DOCS-INTAKE-DOT5 | 核对连接器工位的旧交付指令并交总控统一（主线已合入交付（commit 80e81e5b4）） | review | P1 | ENG-09、ENG-15 | ENG |  | TR-001273 | CP-000388 |
| ENG-DEPLOY-RECEIPT | 测试服部署回执：未执行不报成功，按目标提交核对迁移与健康结果（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | XR-ENG-16 | J4 |  | TR-000287 | CP-000387 |
| ENG-GITV2-AUDIT-RECONCILE | 总控逐项核对 Git-v2 租约、历史任务和工位状态（全量 Git-v2 台账对账与审计异常清零完成） | fix | P1 | FRZ-04、PKG-25 | J4 |  | TR-000461 | CP-000387 |
| ENG-LAUNCH-WAVE1-DISPATCH | 总控下发 P0→P1 全量任务池、多 AI 无限并发 carbon 蜂群作战令与新进 AI 接入矩阵（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | J2 |  | TR-000342 | CP-000387 |
| ENG-WAVE4-6X-CARBON-DIRECTIVE | 升级总控作战令为 6 路 carbon 蜂群终局收口矩阵并开启部署五服务默认全探活（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | J4 |  | TR-000343 | CP-000387 |
| ENG-WAVE4-LAUNCH-PLAN | 刷新 Wave 4 上线总控任务计划与六赛道作战令（对齐 bb865b03 源码真况）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | ops | P0 |  | J2 |  | TR-000344 | CP-000387 |
| F1-DISCONNECT-METRIC-HISTORY-DOT5 | 锁定社媒断开只撤待发帖、已发指标仍可查（主线已合入交付（commit f1fa72018）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | F1 |  | TR-001274 | CP-000388 |
| F2-CERT-SWEEP-REPLAN-DOT5 | 核对证书分批到期后双平台新排期仅引用有效来源（主线已合入交付（commit 215a310a6）） | review | P1 | PKG-08、PKG-12、PKG-19、PKG-27 | F2 |  | TR-001276 | CP-000388 |
| F2-FACT-PLAN-RPC-DOT5 | 锁定内容计划只引用当前已确认的商品事实（主线已合入交付（commit c0232c455）） | review | P1 | PKG-04、PKG-08、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  | TR-001277 | CP-000388 |
| F2-MEDIA-REPLAN-DOT5 | 锁定商品主图更换后四周排期与补拍清单同步变化（主线已合入交付（commit d3dbd1d64）） | review | P1 | PKG-08、PKG-12、PKG-13、PKG-33 | F2 |  | TR-001278 | CP-000388 |
| F2-PLAN-CALENDAR-DATE | 社媒周计划拒绝不存在的起始日，避免自动排至下月（主线已合入交付（commit 11cc677be）） | fix | P2 | FRZ-04、FRZ-05、PKG-08、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  | TR-001279 | CP-000388 |
| F2-PLAN-FACT-VALIDITY | F2 生成社媒周计划时不再引用当天已失效的事实（主线已合入交付（commit cc933f111）） | fix | P1 | FRZ-05、PKG-08、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  | TR-001280 | CP-000388 |
| F2-PLAN-RPC-IDEMPOTENCY | F2 社媒周计划带幂等键重试时复用已成功的创建回执（主线已合入交付（commit f4d5c3247）） | fix | P1 | FRZ-04、FRZ-05、PKG-12、PKG-13、PKG-15、PKG-27 | F2 |  | TR-001281 | CP-000388 |
| F2-PLAN-TIME-BUDGET-DOT5 | 锁定跨夏令时调频后四周排期与首周双语预算预告（主线已合入交付（commit 035a33aba）） | review | P1 | PKG-04、PKG-05、PKG-08、PKG-12、PKG-13、PKG-15、PKG-33 | F2 |  | TR-001282 | CP-000388 |
| F2-SHOT-ACK-RECOVERY-DOT5 | 锁定拍摄任务标记不拍遇相同错误后的重连判定和重试（主线已合入交付（commit f15bae75f）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | F2 |  | TR-001283 | CP-000388 |
| F2-SHOT-LIST | 商户拍摄清单读取与标记不拍（PR #188 补登）（主线已合入交付（commit eebf13c0b）） | feature | P2 |  | F2 |  | TR-001284 | CP-000388 |
| F2-UTM-CUTOVER-WORKER-DOT5 | 验收主域切换后四周社媒计划逐槽直达正确商品并保留追踪（主线已合入交付（commit ca7553a56）） | review | P1 | PKG-08、PKG-09、PKG-13、PKG-14、PKG-16、PKG-33 | F2 |  | TR-001285 | CP-000388 |
| F3-LOCALE-REPLACEMENT-DOT5 | 核验双语营销计划只换一份文案时的复核记录与事实版本（主线已合入交付（commit 63e92d7b7）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | F3 |  | TR-001286 | CP-000388 |
| F3-PHOTO-DRAFT-REVIEW-DOT5 | 验收营销草稿补齐实拍派生图后仍需商户确认（主线已合入交付（commit 63122f702）） | review | P1 | PKG-01、PKG-08、PKG-12、PKG-13、PKG-30 | F3 |  | TR-001287 | CP-000388 |
| F3-SLOT-FACT-EXPIRY-DOT5 | 锁定跨越规格到期日的社媒排期复核与更正影响清单（主线已合入交付（commit 37e5be095）） | review | P1 | PKG-01、PKG-08、PKG-12、PKG-13 | F3 |  | TR-001288 | CP-000388 |
| F4-CARD-FACT-TEXT-DOT5 | 锁定四比例社媒卡片与已确认商品事实逐字一致（主线已合入交付（commit 0bcf9e45a）） | review | P1 | FRZ-05、PKG-04、PKG-08、PKG-13、PKG-37 | F4 |  | TR-001289 | CP-000388 |
| F4-CAROUSEL-TIMELINE-DOT5 | 锁定商品轮播图重排后的已确认字幕与竖版分镜逐帧一致（主线已合入交付（commit 44d87f043）） | review | P1 | PKG-08、PKG-13、PKG-37 | F4 |  | TR-001290 | CP-000388 |
| F12-MOTION-OPS-KEYBOARD | Renderer 轮播/跑马灯显式播放暂停控制（Figma 12）与运营台 F12 键盘焦点闭环（Figma 14）（主线已合入交付（commit fd0d8db1a）） | feature | P2 |  |  |  | TR-001275 | CP-000388 |
| FIX-A6-CHANNEL-FALLBACK | 渠道传输异常时继续通知降级（PR #123 补登）（主线已合入交付（commit 30210f50d）） | fix | P2 |  | A6 |  | TR-000275 | CP-000388 |
| FIX-A6-INBOX-DEDUPE | 修复站内通知落库与按收件人去重（PR #122 补登）（主线已合入交付（commit 2e24423f2）） | fix | P2 |  | A6 |  | TR-001291 | CP-000388 |
| FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY | 修复商户移动审批登录态的后台生产构建边界（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | I3 |  | TR-000345 | CP-000387 |
| FIX-AUTOMERGE-CONCURRENCY-CATCHUP | 修复 agents-automerge 并发队列取消导致双绿 PR 滞留的 GraphQL 补合机制（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000346 | CP-000387 |
| FIX-B3-05-PALETTE | 按品牌颜色样本频次提取主辅色（PR #128 补登）（主线已合入交付（commit 77c428c30）） | fix | P2 |  | B3 |  | TR-001292 | CP-000388 |
| FIX-B5-ASSET-ORIGIN-CONTRACT | 补齐素材仓储的图库来源类型（PR #129 补登）（主线已合入交付（commit f046c13b7）） | fix | P2 |  | B5 |  | TR-001293 | CP-000388 |
| FIX-B7-GLOSSARY-SCHEMA | 修复 PostgreSQL 迁移后的术语读取与保存（PR #119 补登）（主线已合入交付（commit a0fc96469）） | fix | P2 |  | B7 |  | TR-001294 | CP-000388 |
| FIX-BUYER-PAGES-INQUIRY | 买家模板接入站点产物、三步询盘与演示站修正（P0-2/P0-3/P1-3）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-03、FRZ-04、FRZ-05 | C1 |  | TR-000347 | CP-000387 |
| FIX-C3-PUCK | 修复 C3-PUCK 交叉评审问题：插槽必需区块递归收集、textOrFact 实例级 resolveFields、inlineAssets 样式转义与简易模式受控同步（主线已合入交付（commit 9acefb8ac）） | feature | P1 |  | C3 |  | TR-000261 | CP-000388 |
| FIX-C6-PUBLISH-LOCAL-SEED | 商户发布走 0440 状态机并在真库可用；本机演示租户种子数据（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-03、FRZ-04 | C6 |  | TR-000348 | CP-000387 |
| FIX-C6-PUBLISH-SPEC-PAGES | 修复商户发布落库快照混入编译期兜底 404 页导致 i3 发布回执锁测失败（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | C6 |  | TR-000349 | CP-000387 |
| FIX-CI-SHARDING-AND-POLICY-LEASE | agents-ci 锁测 3 分片并行提速并放宽开放 PR 同分支过期租约误拦（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000350 | CP-000387 |
| FIX-CLAIMS-GIT-V2-TIMEOUT | 修复 Git-v2 领取远端核对超时、bridge 写后回读延迟与 checkMany 串行拉取瓶颈（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000351 | CP-000387 |
| FIX-CLAIMS-MAILBOX-TIMEOUT | 提升 GitHub 连接器 mailbox 与 bridgeWrite 超时窗口（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000352 | CP-000387 |
| FIX-CLAIMS-V2-FALLBACK-LEASE-TREE | Git v2 策略的只读 Git 后备：按既有协议核对租约提交的单文件根树（主线已合入交付（commit 08ebcea55）） | fix | P2 | FIX-GITHUB-API-RATELIMIT | ENG |  | TR-001295 | CP-000388 |
| FIX-D1-ATTRIBUTION-TYPE-IMPORT | 恢复询盘归因类型导入，解除 CRM 主线类型检查回归（Dot3）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-08、PKG-12 | D1 |  | TR-000353 | CP-000387 |
| FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT | 收紧公开询盘的服务端核验与明确同意要求（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | D1 |  | TR-000354 | CP-000387 |
| FIX-DB-ENTRY | 修 connectFromEnv 未传入口参数：生产进程的 Db 入口守卫退化为 all，admin/ops/edge 进程也能开程序会话与 asSystem（主线已合入交付（commit 5a7eb1cd6）） | fix | P1 |  | A1 |  | TR-001296 | CP-000388 |
| FIX-ENG-10 | 修复 ENG-10 交叉评审发现（2 中）：令牌源文件哈希与 recover 漂移检测、如实描述同步方式（主线已合入交付（commit f396af6eb）） | fix | P2 |  |  |  | TR-000175 | CP-000388 |
| FIX-ENG-16 | 修复 XR-ENG-16 发现：部署密钥放进只允许 main 的 Environment、初始化与日常部署分权（日常部署用户不可 sudo bash）、503 不再算部署成功、测试服禁放真实数据并随 B-017 调整档位（改 .github/ 与 infra/deploy/ 需所有者贴 agents:manual，sudoers 与 Environment 需所有者操作）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-ENG-16 |  |  | TR-000253 | CP-000387 |
| FIX-ENG-18 | 修复 XR-ENG-18 发现：eng-claims 的 claims.json 解析失败时拒绝写入（claims_corrupt）、坏记录不让 next 报错、按 ID 只看自有属性（先由非实现方补锁定测试；改 tools/ 需所有者贴 agents:manual） | fix | P1 | XR-ENG-18 |  |  | TR-000237 | CP-000368 |
| FIX-ENG-19 | 修复 XR-ENG-19 发现：策略按真实合并树判路径（拒交叉合并）、保护 .npmrc/pnpm-workspace.yaml/pnpm-lock.yaml/.pnpmfile.cjs、验收确认锁定测试被执行、XR PR 只许改评审报告且编号须存在（先由非实现方补锁定测试；改 tools/ 与 .github/ 需所有者贴 agents:manual）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-ENG-19 |  |  | TR-000252 | CP-000387 |
| FIX-ENG-22-ROLLUP-ATOMICITY | 修复 inbox-rollup 多操作分片半写入未回滚与工作流提交前缺 verify（XR-ENG-22）（主线已合入交付（commit 8ae127b7b）） | infra | P1 |  |  |  | TR-001297 | CP-000388 |
| FIX-ENG-25-POLICY-GATE | 修复 ENG-25 档位 A 硬门禁未在 github/cli.mjs policy() 实际调用的问题（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-05 | J1 |  | TR-000355 | CP-000387 |
| FIX-ENG-26-XR-GIT-V2-POLICY | 补齐 Git-v2 下 XR 交叉评审独立身份核验门禁（解锁 XR-* 评审 PR）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J2 |  | TR-000356 | CP-000387 |
| FIX-ENG-DEPLOY-RECEIPT | 测试服部署回执绑定目标提交实际迁移集合并统一两层健康判据（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | ENG-DEPLOY-RECEIPT | J4 |  | TR-000305 | CP-000387 |
| FIX-FRZ-06 | 修复 FRZ-06 交叉评审发现：档位默认 fail-open、staging 沙盒与默认键、跨租户写路由、退款与回调状态机、停用不生效、OTP 不限次（先由非实现方补锁定测试）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-FRZ-06 |  |  | TR-000155、TR-000299 | CP-000387 |
| FIX-FRZ-06-AMT | 收款成功回调必须带金额和币种，缺失或不符一律拒收不入账（所有者 2026-12-03 裁定）：改已锁定旧用例 E3、CH-7 并启用 fix-frz06-round2 的 3 条跳过断言 | fix | P1 | FIX-FRZ-06 |  |  | TR-000184、TR-000185、TR-000188 | CP-000288 |
| FIX-FRZ-06-AMT-B | 收款金额裁定余项：适配器接口加实收金额币种并据此对账；对账 REFUNDED 分支核对金额币种且要求先成功；payment_event 库层要求成功事件带金额并比对（需真库验证） | fix | P2 | FIX-FRZ-06-AMT |  |  | TR-000243 | CP-000367 |
| FIX-FRZ-06-B | 修复 XR-FIX-FRZ-06 发现：未设 APP_PROFILE 时部署入口失败关闭（按 B-017 裁定）、建单 requestId 规范化、staging/production 拒公开种子与过短密钥（先由非实现方补锁定测试） | fix | P0 | XR-FIX-FRZ-06 |  |  | TR-000227 | CP-000349 |
| FIX-FRZ-07 | 修复 FRZ-07 交叉评审发现（6 中）：验收器校验原始输出、hyperswitch 复跑、加固参数拉起、按产品接口删除、子资源残留断言、独立测试（主线已合入交付（commit 39c4f9243）） | fix | P2 |  |  |  | TR-000249 | CP-000388 |
| FIX-FRZ-09 | 修 FRZ-09 交叉评审 H1：生产构建漏设 APP_PROFILE 时商户后台按本机档位放开登录（改为启动即拒绝，失败关闭） | fix | P0 | FRZ-09 | A1 |  | TR-000210、TR-000211、TR-000212 | CP-000274 |
| FIX-G4-03-EVIDENCE | 周报数据不足时不编造建议（PR #127 补登）（主线已合入交付（commit a0aa5b58a）） | fix | P2 |  | G4 |  | TR-000297 | CP-000388 |
| FIX-GITHUB-API-RATELIMIT | 修复 GitHub Actions 速率耗尽风暴、错误掩盖与 Git-v2 兜底读取（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000357 | CP-000387 |
| FIX-HEALER-SHARDED-CI | 修复 agents-pr-healer 未识别分片 agents-ci.yml 子作业失败的诊断盲区（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000358 | CP-000387 |
| FIX-HEALER-STALE-TAKEOVER | 修复 agents-pr-healer 停滞草稿自刷 updated_at 秒摘除及 30 PR 截断漏洞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000359 | CP-000387 |
| FIX-IMG-CVE | 升级 infra/selfhosted 自托管镜像摘要，修掉 Trivy 报出的有修复版本的严重级漏洞（logto、litellm、lago、novu、chatwoot、trigger.dev、umami 等；按 J5 延迟升级并在所有者云主机验证）（主线已合入交付（commit 2a5bc0238）） | fix | P1 | FIX-M-I6-CI |  |  | TR-000248 | CP-000388 |
| FIX-INBOX-BLOCKER-OWNER-GUARD | 保留所有者专属阻塞项的销项授权（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | J2 |  | TR-000360 | CP-000387 |
| FIX-INBOX-BLOCKER-RESOLVE | 分片台账 .eng/inbox/ 支持 blocker_resolve 阻塞项销项，避免直接修改全局台账冲突（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | J2 |  | TR-000361 | CP-000387 |
| FIX-INBOX-C3-PUCK-DND | 清理 .eng/inbox-rejected/C3-PUCK-DND-CANVAS.json 残留、补登变更记录并拦截分片台账越级 task_set passed（主线已合入交付（commit 0e6dfa2c2）） | fix | P1 |  | J2 |  | TR-001298 | CP-000388 |
| FIX-INBOX-D1-FORM-TRANSPORT | 清理 .eng/inbox-rejected/D1-STOREFRONT-FORM-TRANSPORT.json 残留、补登变更记录并拦截分片非法 task_set 状态流转（主线已合入交付（commit 154012c39）） | fix | P1 |  | J2 |  | TR-001299 | CP-000388 |
| FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY | 修复 storefront-worker server-runtime B-017 签名密钥透传与 production 沙盒绕过（XR #1218 M1 + L1..L3）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  | J4 |  | TR-000362 | CP-000387 |
| FIX-LOCKED-TESTS-CI-STABILITY | 将 CI 锁定测试分片内并发降为 1 并补齐 GitHub 失败摘要与注解诊断（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000363 | CP-000387 |
| FIX-M-I6 | 修复 M-I6 交叉评审发现：日志脱敏改白名单与凭据检测、上传与 SSRF 防护接入真实路径并防绕过、SLO 与限速拒绝非法输入、供应链扫描进 CI（先由非实现方补锁定测试）（主线已合入交付（commit b07ef0630）） | fix | P1 | XR-M-I6 |  |  | TR-000165、TR-000166、TR-001300 | CP-000388 |
| FIX-M-I6-B | M-I6 修复后安全审查低级余项：多语言文件（PNG/PDF 夹 HTML/JS）、未知类型嗅探 HTML 覆盖不全、少量保留地址段（::ffff:0:/96、3fff::/20、5f00::/16、2001:2::/48、2001:10::/28、192.88.99.0/24）、Webhook 重复判定按规范化地址、拒绝明文 http 投递个人数据、投递被拦留审计、订单号与 00 开头数字被误遮、UUID 占位符注入、告警分级零宽与全角 | fix | P2 | FIX-M-I6 |  |  | TR-000170、TR-000171、TR-000172 | CP-000288 |
| FIX-M-I6-C | M-I6 余项：未注入解析器时 CRM Webhook 默认解析复核（需所有者批准解锁 pkg32 锁定测试）、growth-ops 带固定 IP 的出站 fetch、PDF 压缩对象流里的 /JS 检测（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | fix | P3 | FIX-M-I6-B |  |  | TR-000189、TR-001867 | CP-000390 |
| FIX-M-I6-C-R2 | 修复 XR-FIX-M-I6-C 发现（高3 中3）：PDF 预测器逐变体预算前置防 4GiB OOM、残行还原、防 % 吞噬解码参数、/DecodeParms 字典边界与 /Fl 失败关闭；fetchPublicUrlPinned IPv6/::ffff: 规范化比对（先由非实现方补锁定测试）（主线已合入交付（commit 1d8adc0ec）） | fix | P1 | XR-FIX-M-I6-C |  |  | TR-000250 | CP-000388 |
| FIX-M-I6-CI | M-I6 余项：供应链扫描（依赖与镜像漏洞、许可）接入 agents-ci，合规审计改为实际执行而非只查文件存在；改 .github/ 需所有者批准的 PR | fix | P2 | FIX-M-I6 |  |  | TR-000187 | CP-000288 |
| FIX-M-I6-CI-B | 供应链 CI 余项：Semgrep 与 Trivy 扫描器镜像改为 @sha256 锁定、Semgrep 规则 vendor 进仓库；合规审计接线核对加固（shell 注释、字符串、\|\| true、continue-on-error、if: false、--skip、gate:audit required:false 等绕过），当前仅为启发式核对 | fix | P2 | FIX-M-I6-CI |  |  | TR-000245 | CP-000369 |
| FIX-M-I6-DNS | CRM 出站 Webhook 未注入解析器时默认经 8.8.8.8 做 DNS 解析复核、解析失败或空即拒（所有者 2026-12-03 裁定并批准解锁 pkg32-a6-d2-d3-d4 测试注入解析器后重锁） | fix | P1 | FIX-M-I6 |  |  | TR-000186 | CP-000288 |
| FIX-M-I6-DNS-B | Webhook DNS 复核低级余项：setServers 失败后不缓存解析器实例；Resolver 设 timeout/tries 并给投递整体 deadline、每租户 Webhook 数量上限；NAT64 自定义前缀可配置拒绝；发送器契约写明只连 pinnedIps 且按原主机名做 SNI 与证书校验（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P3 | FIX-M-I6-DNS |  |  | TR-001779 | CP-000389 |
| FIX-M-I6-E | 修复 XR-FIX-M-I6 发现：日志脱敏改白名单（姓名、地址、证件号、IBAN 等不进日志）、对象键名与 requestId/traceId 等字段清洗、第二个 security.txt 生成函数防注入（先由非实现方补锁定测试） | fix | P1 | XR-FIX-M-I6 |  |  | TR-000214、TR-000216 | CP-000308 |
| FIX-M-I6-F | FIX-M-I6-E 安全预审低级余项：Date 与 Error.name 绕过白名单、requestId/traceId 只校验格式不脱敏、日志函数抛错可能打断业务（tenantId 大小写不统一）、白名单键下数值与数组带出个人数据、非白名单对象标识符形键名保留、白名单字符串无总预算、Buffer/TypedArray 处理代价、renderWellKnownSecurityTxt 复用已加固的 renderSecurityTxt（先由非实现方补锁定测试） | fix | P3 | FIX-M-I6-E |  |  | TR-000244 | CP-000371 |
| FIX-M-J3 | 修复 M-J3 交叉评审发现：视觉回归加入库基线、模型评估与注入层去恒真、模块覆盖按验收条目对账、如实标注内存实现（先由非实现方补锁定测试）（主线已合入交付（commit c1a9c90a9）） | fix | P1 | XR-M-J3 |  |  | TR-000177、TR-001301 | CP-000388 |
| FIX-M-J3-B | 修复 XR-FIX-M-J3 发现：guards 新增注入规则误报严重（删单词级中文规则、收紧英文共现条件、补正常外贸语料误报锁定测试，处理策略对齐 H5-02）、模型评估默认规则桩不得计为通过（判未验证并标注）、注入门禁改用留出语料并设误报率上限（先由非实现方补锁定测试） | fix | P0 | XR-FIX-M-J3 |  |  | TR-000246 | CP-000333 |
| FIX-M-J3-C | FIX-M-J3-B 余项：模型评估未验证时 modelEvalPassed 与 passed 不得为 true（需所有者批准并贴 agents:manual 替换锁定 m-j3 第 6 条）；注入门禁的留出攻击与正常语料由非实现方编写并锁定；正则对改写攻击泛化差，接模型分类器或回放评估；隐藏标签里的中文载荷检出（先由非实现方补锁定测试）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | fix | P1 | FIX-M-J3-B |  |  | TR-001868 | CP-000390 |
| FIX-M-J4 | 修复 M-J4 交叉评审发现：金丝雀状态机与遥测校验、三步变更校验去自报、启动守卫接入启动入口、如实标注内存模拟与 PGlite（先由非实现方补锁定测试）（主线已合入交付（commit b95a5c9ee）） | fix | P1 | XR-M-J4 |  |  | TR-000178 | CP-000388 |
| FIX-M-J4-BOOT-B | 修复 XR-FU-M-J4-BOOT 发现：NODE_ENV=production 必须显式设 APP_PROFILE 并放进共用守卫，admin/www/ops 统一（中-1）；守卫失败后 Node 运行时记日志并退出进程、补回指南说明（低-1）；ADAPTER_MODE 去首尾空白与 APP_PROFILE 口径一致（低-2）；环境配置篡改统一抛 precondition_failed（低-3）（先由非实现方补锁定测试） | fix | P1 | XR-FU-M-J4-BOOT |  |  | TR-000236 | CP-000364 |
| FIX-M-J5 | 修复 M-J5 交叉评审发现：开户、停用、删除按租户和动作核对已有步骤（跨租户串用删除凭证）、删除逐系统复核、外部副作用改工作流、补导出与保留期清理、14 天闸门用真实发布时间（先由非实现方补锁定测试）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | XR-M-J5 |  |  | TR-000160、TR-000302 | CP-000387 |
| FIX-M-J5-B | 补 M-J5 余项：J5-09 导出与保留期到期清理逐系统执行留记录（适配器加导出接口），J5-05 的 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（先由非实现方补锁定测试） | fix | P1 |  |  |  | TR-000204 | CP-000298 |
| FIX-M-J5-C | M-J5 修复后安全审查余项：编排步骤加租约防并发重复调外部（RUNNING 可原样再进）、组件非 ADOPTED 时删除记失败继续而非中途抛错、重复开户外部返回新对象时映射与孤儿处理、assertRequestScope 与插入之间的并发窗口（真库验证）、审计去重限定系统写入方（主线已合入交付（commit e7272c6a4）） | fix | P2 | FIX-M-J5 |  |  | TR-001302 | CP-000388 |
| FIX-M-J5-D | 补 M-J5 余项：J5-09 保留期到期清理逐系统执行留记录；J5-05 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（主线已合入交付（commit b5d25b922）） | fix | P1 | FIX-M-J5-B |  |  | TR-000205、TR-001303 | CP-000388 |
| FIX-M-J5-E | J5-05 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（需要 9 个上游版本的发布页与发布时间）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P1 | FIX-M-J5-B |  |  | TR-001780 | CP-000389 |
| FIX-M-J5-F | 修复 XR-FIX-M-J5 发现：开户遇已停用租户拒绝（须显式 RESUME）、停用取租户锁并拒绝进行中的开户与恢复、重放已完成删除也复核外部状态（先由非实现方补锁定测试） | fix | P0 | XR-FIX-M-J5 |  |  | TR-000213、TR-000215 | CP-000294 |
| FIX-M-J5-G | 修复 XR-FIX-M-J5-F 低级发现：停用结果路径补作废检查（A）、先后判断改用取锁后的 clock_timestamp 或单调序列（B）、补停失败留审计与可区分返回（C）、重放删除复核补删写 provision_run 与审计（F）（先由非实现方补锁定测试） | fix | P2 | XR-FIX-M-J5-F |  |  | TR-000232 | CP-000363 |
| FIX-OPS-DETAIL-RSC-BOUNDARY | 修复运营台租户/工单详情页 RSC 服务端边界 500（主线已合入交付（commit 4f6929c9c）） | feature | P2 |  |  |  | TR-001304 | CP-000388 |
| FIX-POLICY-CONCURRENCY | 为 agents-policy.yml 按 PR 编号配置 concurrency 并发去重，消除同 PR 重复排队（主线已合入交付（commit f6258303d）） | fix | P1 |  | J2 |  | TR-001305 | CP-000388 |
| FIX-UI-PR-POLICY-GATE | 放宽纯 UI 与 UI 文档 PR 的门禁误拦（缺失 Git-v2 租约与后端 P0 硬门禁）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 |  |  |  | TR-000364 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-BATCH-SIZE | 缩小 verify:locked-tests 单批分片规模（80→30），解除 P0 PR #1222 45m 批次超时阻塞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000365 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-BUDGET | 提升 verify:locked-tests 步骤与单批超时预算，解除 P0 与主干 PR 的 CI 35m/15m 超时阻塞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000366 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-REPORT | 补齐 verify:locked-tests 非零退出实际失败文件与断言详情报告（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  | J3 |  | TR-000367 | CP-000387 |
| FIX-VERIFY-LOCKED-TESTS-TIMEOUT | 优化 verify:locked-tests 分片并发执行与超时预算，解除 CI 20 分钟超时阻塞（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-05 | J3 |  | TR-000368 | CP-000387 |
| FRZ-01 | 单仓骨架与工具链（pnpm 工作区、TypeScript、Biome、Vitest、Turborepo） | freeze | P0 |  | J1 |  | TR-000001、TR-000002 | CP-000001 |
| FRZ-02 | 规格导入 docs/spec（J2-01、J2-02） | freeze | P0 |  | J2 |  | TR-000003 | CP-000001 |
| FRZ-03 | 数据访问层与迁移器 packages/db（PG 与 PGlite 双驱动、带租户上下文的事务） | freeze | P0 | FRZ-01 | J1 |  | TR-000122、TR-000123、TR-000124 | CP-000171 |
| FRZ-04 | 数据模型按方案 §6 改到位：全部新表、修改、行级安全与隔离测试（统一验收 78/78（TR-000136）、检查点 CP-000199） | freeze | P0 | FRZ-03 |  |  | TR-000136、TR-000137 | CP-000199 |
| FRZ-05 | 共享结构定稿：站点配置、事实引用、领域事件、内部接口的类型 | freeze | P0 | FRZ-01 |  |  | TR-000038、TR-000039、TR-000040 | CP-000022 |
| FRZ-06 | 外部系统的适配器接口，各带 builtin 与 sandbox 实现的骨架（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | freeze | P0 | FRZ-04、FRZ-05 | J5 |  | TR-000144、TR-000145、TR-000298 | CP-000387 |
| FRZ-07 | 九个自托管开源系统的部署定义与最小验证（infra/）（FRZ-07 与 FIX-FRZ-07 均已合入评审闭环） | freeze | P2 | FRZ-06 | J5 |  | TR-000151、TR-000296 | CP-000387 |
| FRZ-08 | 质量门禁：类型检查、规范检查、测试、许可闸门、密钥与依赖扫描（J3、J5-02） | freeze | P0 | FRZ-01 | J3 |  | TR-000102、TR-000103、TR-000104 | CP-000138 |
| FRZ-09 | 应用骨架：商户后台、官网、运营台、买家站点、渲染器；界面基础与中英文文案（XR-FRZ-09 APPROVED（docs/engineering/reviews/FRZ-09-cross-review.md，TR-000198）） | freeze | P0 | FRZ-03、FRZ-05 |  |  | TR-000047、TR-000153 | CP-000266 |
| FRZ09-UI-DESKTOP-TERMS | 买家站桌面条款入口及缺文案状态设计（主线已合入交付（commit 2ba0d3ff0）） | feature | P2 | FRZ-09 |  |  | TR-001306 | CP-000388 |
| FRZ09-UI-MOBILE-REPORT | 买家站手机举报交互与模拟回执设计（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P2 | FRZ-09 |  |  | TR-001781 | CP-000389 |
| FRZ09-UI-OPS-QUEUE-RETRY | 运营队列读取失败及原筛选重试设计（主线已合入交付（commit e7ce7cae6）） | feature | P2 | FRZ-09 |  |  | TR-001307 | CP-000388 |
| FRZ09-UI-SMS-ERROR | 手机短信验证码失效后留在同一验证流程（主线已合入交付（commit e28530f3f）） | fix | P1 | FRZ-09 |  |  | TR-001308 | CP-000388 |
| FU-C3-PUCK-B-LOCALE | 编辑器新语言首次保存也要满足必需区块（至少一个询盘入口）并核对 site.locales；保存/建首页的编辑锁与唯一约束分支补测试（先由非实现方补锁定测试）（主线已合入交付（commit 3301d55df）） | fix | P2 | C3-PUCK-B |  |  | TR-001309 | CP-000388 |
| FU-EDITOR-PREVIEW-KEY | editor-engine 预览令牌改按档位取键：去掉公开默认键 default-editor-preview-hmac-key，用 resolvePackageSigningKey 加 deriveSigningKey(master,'editor-preview')，local-server 组装处传入（先由非实现方补锁定测试） | fix | P1 | FU-FRZ-06-SEEDS |  |  | TR-000229 | CP-000352 |
| FU-ENG-17-DOCS | ENG-17 评审余项：AGENTS-ON-GITHUB 3.15 急停与 3.14/3.16 表述更新、claude-auto-routine 受保护路径清单补全、plan.mjs autoProblems 标注已废弃不得接入 policy | fix | P3 | XR-ENG-17 |  |  | TR-000238、TR-000239 | CP-000373 |
| FU-ENG-18-CLAIM-OBS | 让检查点明确报告自动续期结果（主线已合入交付（commit f209dbc1e）） | fix | P2 |  |  |  | TR-001310 | CP-000388 |
| FU-FRZ-06-SEEDS | 其他包的签名键统一按档位取：trade-payments、site-engine、webhooks-and-channels、storage-and-media 在 staging/production 缺密钥时不再退回各自的公开种子，统一经 resolveHmacKeyMaterial（先由非实现方补锁定测试） | fix | P1 | FIX-FRZ-06-B |  |  | TR-000228 | CP-000351 |
| FU-FRZ-09-A | FRZ-09 交叉评审低级余项：适配器验证码挑战表清理过期与设上限、后台会话表回收、renderer CLI 拒绝符号链接越界（先由非实现方补锁定测试） | fix | P2 | XR-FRZ-09 |  |  | TR-000203 | CP-000372 |
| FU-HMAC-CTRL-CHARS | resolveHmacKeyMaterial 统一拒绝含控制字符（含 NUL 尾缀）的签名密钥；perf-and-chaos drills 创建编辑器时传派生的 editor-preview 子密钥 | fix | P2 | FU-EDITOR-PREVIEW-KEY |  |  | TR-000230 | CP-000362 |
| FU-M-I6-PDF-BUDGET | PDF 扫描生成前预留共享预算（PR #116 补登）（主线已合入交付（merged PR #116）） | feature | P2 |  | I6 |  | TR-001311 | CP-000388 |
| FU-M-I6-PDF-NORMALIZE | 上传 PDF 在沙箱里用 pdf.js 或 qpdf 规范化（解对象流、全部过滤器与预测器）后再做主动内容检查，取代 net-safety 的启发式扫描（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | fix | P2 | FIX-M-I6-C |  |  | TR-001869 | CP-000390 |
| FU-M-J4-BOOT | 启动守卫 assertBootEnvironmentFromConfig 接入商户后台等生产启动路径（主线已合入交付（commit 3d99b1869）） | fix | P1 | FRZ-09 |  |  | TR-000206、TR-001312 | CP-000388 |
| FU-M-J5-B-TAIL | XR-FIX-M-J5-B 低级余项：导出落成导出文件/对象存储并可按请求号取回（L1）、同号并发返回 busy 或 AppError（L2）、未完成时不返回 records（L3）、与开户/恢复互斥（L4）、按步骤续租（L5）、入口授权与审计记 requestedBy（L6）、导出哈希加盐或删除时处理与 last_error 脱敏（L7）（先由非实现方补锁定测试）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P2 | FIX-M-J5-B |  |  | TR-000272 | CP-000389 |
| FU-M-J5-D-TAIL | XR-FIX-M-J5-D 低级余项：删除拒绝进行中的 PURGE（L1）、导出收尾复查 PURGE（L2）、同号并发清理返回 busy 或 AppError（L3）、截止按 UTC 计算（L4）、chatwoot 清理后同键再开会话新建（L5）、未登记保留期的系统报错（L6）、purgedCount 注释与 UV（L7）、接例行清理调度（L8）（先由非实现方补锁定测试）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P2 | FIX-M-J5-D |  |  | TR-001782 | CP-000389 |
| FU-M-J5-G-TAIL | FIX-M-J5-G 预审余低：写结果前判废时外部已停而映射 ACTIVE 需补恢复或留可重试步骤；步骤 started_at 仍为事务开始时间；重放删除首次复核抛错、复核成功后再现残留、本轮补删失败时补写 provision_run 与 last_error（先由非实现方补锁定测试）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P3 | FIX-M-J5-G |  |  | TR-001783 | CP-000389 |
| FU-SITESPEC-PATCH-SIZE | sitespec applyPatch/applyGuardedPatch 逐条规模上限：重复 copy 可指数膨胀拖垮进程（site-engine patch-and-seo、domain-health-and-batch-patch 调用）；限制区块数与序列化长度或禁止自包含 copy（先由非实现方补锁定测试） | fix | P1 | C3-PUCK-C |  |  | TR-000247 | CP-000353 |
| G1-BUYER-BEACON-INTAKE-DOT5 | 核对买家页访问汇总的第一方接线（主线已合入交付（commit ca277b5ac）） | review | P1 | PKG-12、PKG-14、PKG-15、PKG-16、PKG-25、PKG-31 | G1 |  | TR-001313 | CP-000388 |
| G1-BUYER-PAGEVIEW-BEACON | 规划合规的买家页匿名汇总接线（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | feature | P1 | FRZ-04、FRZ-05、FRZ-06、M-C7 | G1 |  | TR-001784 | CP-000389 |
| G1-COUNTRY-CODE-SHAPE | 访问漏斗只按两位 ASCII 国家代码分桶（PR #291 补登）（主线已合入交付（commit 9da4c7e8d）） | feature | P2 |  | G1 |  | TR-001314 | CP-000388 |
| G1-PAGEVIEW-UTC-ROLLUP | 汇总已存浏览事件到租户日表（PR #137 补登）（主线已合入交付（commit 3c5f0caa6）） | feature | P2 |  | G1 |  | TR-001315 | CP-000388 |
| G1-PAID-EVENT-REPLAY-DOT5 | 锁定推广浏览重放不虚增商户来源统计（主线已合入交付（commit 90ca0e9a2）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G1 |  | TR-001316 | CP-000388 |
| G1-PRODUCT-SUCCESSOR-RANK-DOT5 | 锁定旧款下架并关联替代型号后，商品榜不转移历史浏览（主线已合入交付（commit c26e221d0）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | G1 |  | TR-001317 | CP-000388 |
| G1-SOURCE-LOCALE-READBACK-DOT5 | 锁定商户流量来源换语言重读后不被旧空响应覆盖（主线已合入交付（commit 614233e42）） | review | P1 | FRZ-04、FRZ-05、PKG-18、ADM-UI、PKG-33 | G1 |  | TR-001318 | CP-000388 |
| G1-STORED-PAGEVIEWS-HISTORY | 读取本租户最近 30 个完整 UTC 日的已存浏览量（PR #276 补登）（主线已合入交付（commit 1aea48a1d）） | feature | P2 |  | G1 |  | TR-001319 | CP-000388 |
| G1-STORED-TOP-PRODUCTS-READ | 读取本租户已存商品浏览排行（PR #294 补登）（主线已合入交付（commit 3f96fe7e9）） | feature | P2 |  | G1 |  | TR-001320 | CP-000388 |
| G1-STORED-TRAFFIC-SOURCES-READ | 按已存浏览事件统计租户流量来源（PR #314 补登）（主线已合入交付（commit 05bf17716）） | feature | P2 |  | G1 |  | TR-001321 | CP-000388 |
| G1-UTC-LEAP-READBACK-DOT5 | 锁定跨闰月浏览日表的缺日、真零与三十日滚出（主线已合入交付（commit 3389ce49c）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G1 |  | TR-001322 | CP-000388 |
| G1-VISITS-DIGEST-RPC-DOT5 | 验收买家站浏览上报进入本租户后台周报（主线已合入交付（commit dc074d4a6）） | review | P1 | PKG-12、PKG-14、PKG-15、PKG-25 | G1 |  | TR-001323 | CP-000388 |
| G2-CRM-TOUCH-WINDOW-DOT5 | 锁定商户询盘按提交时刻回看三十天首末来源（主线已合入交付（commit f5f5caa16）） | review | P1 | PKG-04、PKG-10、PKG-13、PKG-15、PKG-33 | G2 |  | TR-001324 | CP-000388 |
| G2-FORM-DROPOFF-INBOX-DOT5 | 核对合并询盘的表单提交次数与流失提醒阈值（主线已合入交付（commit d499b5649）） | review | P1 | PKG-10、PKG-13、PKG-15、PKG-33、PKG-37 | G2 |  | TR-001325 | CP-000388 |
| G2-TRAFFIC-PRODUCT-RECONCILE-DOT5 | 锁定迟到浏览事件对来源统计、商品排行和日表的影响（主线已合入交付（commit df29293d5）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G2 |  | TR-001326 | CP-000388 |
| G3-HISTORY-CUTOFF-BACKFILL-DOT5 | 锁定社媒快照跨月补录与更正时商户最近三十条历史的进出边界（主线已合入交付（commit dec953837）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G3 |  | TR-001327 | CP-000388 |
| G3-INQUIRY-DIGEST-BRIDGE | 把买家站新增有效询盘及社媒来源计入商户经营周报（主线已合入交付（commit e05ebbea6）） | fix | P1 | PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | G3 |  | TR-001328 | CP-000388 |
| G3-INQUIRY-DIGEST-INTAKE-DOT5 | 核对买家站首条有效社媒询盘是否进入商户周报（主线已合入交付（commit bfa2bd83f）） | review | P1 | PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | G3 |  | TR-001329 | CP-000388 |
| G3-PILLAR-INBOX-WEIGHTS-DOT5 | 锁定合并询盘交给下周内容支柱权重时不按提交次数重复计数（主线已合入交付（commit 01058d838）） | review | P1 | PKG-01、PKG-04、PKG-08、PKG-10、PKG-12、PKG-13、PKG-15、PKG-37 | G3 |  | TR-001330 | CP-000388 |
| G3-POST-METRIC-HISTORY | 商户帖子指标日快照查询（PR #193 补登）（主线已合入交付（commit bb9f17447）） | feature | P2 |  | G3 |  | TR-001331 | CP-000388 |
| G3-POST-METRIC-SNAPSHOT-WRITE | 工作进程写入单条已取得的帖子指标日快照（#273）（主线已合入交付（commit 321518181）） | feature | P2 | FRZ-04 | G3 |  | TR-001332 | CP-000388 |
| G3-REPORT-MISSING-CLICKS | 对比报告区分平台缺失点击与真实零值（#305）（主线已合入交付（commit 427f6c9dc）） | feature | P2 | FRZ-04 | G3 |  | TR-001333 | CP-000388 |
| G3-SNAPSHOT-GAP-REPORT-DOT5 | 验收双平台已存点击更正后对比报告只撤回对应的缺数说明（主线已合入交付（commit 360237f7b）） | review | P1 | FRZ-04、PKG-18、PKG-37 | G3 |  | TR-001334 | CP-000388 |
| G3-SNAPSHOT-HISTORY-QA-DOT5 | 锁定社媒指标入库到后台历史的实际读写往返（主线已合入交付（commit d046ca797）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G3 |  | TR-001335 | CP-000388 |
| G3-WORKER-STDIN-CORRECTION-DOT5 | 锁定分段输入的社媒更正从工作进程到商户历史（主线已合入交付（commit b843bbddf）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G3 |  | TR-001336 | CP-000388 |
| G4-DIGEST-LOCALE-RPC-DOT5 | 锁定中英越三语周报预览与后台七日统计一致（主线已合入交付（commit faf75e90d）） | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15、PKG-35、PKG-37 | G4 |  | TR-001337 | CP-000388 |
| G4-DIGEST-SEVEN-DAY-WINDOW | 经营周报预览只统计最近七个 UTC 日期（PR #254 补登）（主线已合入交付（lock .eng/test-locks/g4-digest-seven-day-window-tests.json）） | feature | P2 |  | G4 |  | TR-001338 | CP-000388 |
| G4-LATEST-REPORT-READ | 读取最新已生成的租户周报（PR #136 补登）（主线已合入交付（commit 98ec29388）） | feature | P2 |  | G4 |  | TR-001339 | CP-000388 |
| G4-RECIPIENT-ACK-RECOVERY-DOT5 | 锁定周报收件人保存回执丢失后的查询与重试（主线已合入交付（commit 1f3c56a6b）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  | TR-001340 | CP-000388 |
| G4-RECIPIENT-CURSOR-EDIT-DOT5 | 锁定周报收件人翻页途中增删后按原游标续读与刷新对账（主线已合入交付（commit fdf17b40f）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  | TR-001341 | CP-000388 |
| G4-RECIPIENT-REJOIN-DOT5 | 锁定成员离开再加入后周报收件人须重新登记（主线已合入交付（commit 5827e06fc）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  | TR-001342 | CP-000388 |
| G4-REPORT-RETRY-READBACK-DOT5 | 锁定周报生成重试期间所有者与登记成员读回同一完整周次（主线已合入交付（commit d212682c9）） | review | P1 | FRZ-04、FRZ-05、PKG-18 | G4 |  | TR-001343 | CP-000388 |
| G4-RETURNING-BUYER-ATTRIBUTION-DOT5 | 锁定同一买家直访与社媒两笔询盘在周报滚动时的来源归属（主线已合入交付（commit d78c9dc6b）） | review | P1 | PKG-10、PKG-12、PKG-14、PKG-15、PKG-25 | G4 |  | TR-001344 | CP-000388 |
| G4-WEEKLY-RECIPIENT-ADD-PG | G4-04 周报额外收件人登记（主线已合入交付（commit ae8859fe4）） | feature | P2 | FRZ-04、PKG-18 | G4 |  | TR-001345 | CP-000388 |
| G4-WEEKLY-RECIPIENT-LIST-PG | 所有者查看本租户已显式登记的周报额外收件人成员编号（主线已合入交付（lock .eng/test-locks/g4-weekly-recipient-list-pg-tests.json）） | feature | P2 |  | G4 |  | TR-001346 | CP-000388 |
| G4-WEEKLY-RECIPIENT-REMOVE-PG | 移除本租户显式登记的周报额外收件人（PR #307 补登）（主线已合入交付（commit 74c3241f2）） | feature | P2 |  | G4 |  | TR-001347 | CP-000388 |
| H1-POLICY-ROUTE-KEY | 恢复平台公开文案策略在全迁移库的登记与更新（主线已合入交付（commit b2617276e）） | fix | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H1 |  | TR-001348 | CP-000388 |
| H1-POLICY-ROUTE-KEY-INTAKE-DOT5 | 核对全迁移后平台公开文案路由策略的登记兼容性（主线已合入交付（commit 4d1ff58ea）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H1 |  | TR-001349 | CP-000388 |
| H1-RETRY-WALLET-RPC-DOT5 | 锁定结构化文案重试失败及后续成功的商户余额与审计一致（主线已合入交付（commit 7fbb39f20）） | review | P1 | PKG-02、PKG-05、PKG-12、PKG-13、PKG-15、PKG-25 | H1 |  | TR-001350 | CP-000388 |
| H2-APPROVAL-ATOMIC-RETRY-DOT5 | 锁定资料确认审批在提交前中断后的原子回滚与重试（主线已合入交付（commit 6e1f15ff2）） | review | P1 | FRZ-04、PKG-18、PKG-34 | H2 |  | TR-001351 | CP-000388 |
| H2-APPROVAL-STEP-LINK | 审批请求持久化所挂的人工步骤编号（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | fix | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H2 |  | TR-001785 | CP-000389 |
| H2-APPROVAL-STEP-LINK-INTAKE-DOT5 | 核对资料确认请求与工作流挂起步骤能否直接关联（主线已合入交付（commit 9a5ed8c35）） | review | P1 | FRZ-04、FRZ-05、PKG-18、PKG-34 | H2 |  | TR-001352 | CP-000388 |
| H2-DRAFT-APPROVAL-REOPEN-DOT5 | 锁定同一询盘另存新稿后原待审批任务仍指向送审稿（主线已合入交付（commit 7a2907fbf）） | review | P1 | FRZ-04、FRZ-05、PKG-04、PKG-10、PKG-18、PKG-34 | H2 |  | TR-001353 | CP-000388 |
| H2-PUBLISH-APPROVAL-RESUME-DOT5 | 锁定发布审批后中断续跑只推进原获批版本（主线已合入交付（commit 648d364bb）） | review | P1 | PKG-02、PKG-12、PKG-33 | H2 |  | TR-001354 | CP-000388 |
| H2-STEP-RETRY-MIRROR-DOT5 | 锁定建站步骤重试与待审批状态的数据库回读（主线已合入交付（commit e261e667f）） | review | P1 | FRZ-04、PKG-18、PKG-34 | H2 |  | TR-001355 | CP-000388 |
| H2-WEEKLY-INQUIRY-QUEUE-DOT5 | 锁定周报运行中到达的询盘优先于排队周报且不阻塞另一商户（主线已合入交付（commit 58b730229）） | review | P1 | PKG-02、PKG-12、PKG-33 | H2 |  | TR-001356 | CP-000388 |
| H3-HELP-FEEDBACK-TRACE-DOT5 | 核对帮助答案修订后原反馈的追踪和审计归属（主线已合入交付（commit eb3edadc7）） | review | P1 | PKG-03、PKG-04、PKG-12、PKG-13 | H3 |  | TR-001357 | CP-000388 |
| H3-PROMPT-SCORE-TRACE-DOT5 | 锁定提示词候选漏写商品单位时版本评分与本地追踪可区分（主线已合入交付（commit adfba8719）） | review | P1 | PKG-03、PKG-06、PKG-08、PKG-13 | H3 |  | TR-001358 | CP-000388 |
| H3-QA-CANARY-DELTA-DOT5 | 锁定发布前质检警告与阻断对灰度建议的不同影响（主线已合入交付（commit 2fb5a6c04）） | review | P1 | FRZ-05、PKG-01、PKG-06、PKG-13 | H3 |  | TR-001359 | CP-000388 |
| H4-CHUNK-REVISION-IDENTITY | 区分同页原位改稿前后的知识片段引用（主线已合入交付（commit 2fda7de1d）） | fix | P1 | FRZ-04、PKG-06、PKG-13 | H4 |  | TR-001360 | CP-000388 |
| H4-CITATION-REVISION-INTAKE-DOT5 | 核对同页改稿后新旧知识引用能否区分（主线已合入交付（commit c627eaa1d）） | review | P1 | FRZ-04、PKG-06、PKG-13 | H4 |  | TR-001361 | CP-000388 |
| H4-FACT-REVISION-ACCEPT-DOT5 | 锁定知识检索随已确认参数更正更新（主线已合入交付（commit b7a673cfd）） | review | P1 | PKG-04、PKG-06、PKG-08、PKG-13 | H4 |  | TR-001362 | CP-000388 |
| H4-OCR-PAGE-RECOVERY-DOT5 | 验收混合目录缺页重试后商户知识检索补齐原页码且不重复（主线已合入交付（commit 49ab5dd3b）） | review | P1 | PKG-06、PKG-13、PKG-36 | H4 |  | TR-001363 | CP-000388 |
| H4-VARIANT-DRAFT-PROVENANCE-DOT5 | 锁定同系列不同灯头的知识查询与手写回复草稿逐条溯源（主线已合入交付（commit bfa94058d）） | review | P1 | FRZ-04、FRZ-05、PKG-06、PKG-18、PKG-21 | H4 |  | TR-001364 | CP-000388 |
| H7-ASSISTANT-INQUIRY-RPC-DOT5 | 锁定经营助手区分本周归因和当前可见询盘（主线已合入交付（commit e3e53ab81）） | review | P1 | PKG-04、PKG-10、PKG-12、PKG-13、PKG-15 | H7 |  | TR-001365 | CP-000388 |
| H7-EDIT-CARD-PREVIEW-DOT5 | 锁定经营助手两份改站提案中仅选定卡片交给编辑器后预览可撤回（主线已合入交付（commit 63d5632cb）） | review | P1 | PKG-04、PKG-12、PKG-13、PKG-15、PKG-22、PKG-25 | H7 |  | TR-001366 | CP-000388 |
| H7-QA-FACT-REASONS-DOT5 | 锁定经营助手只解释本轮质检尚未确认的商品规格（主线已合入交付（commit 1ca618855）） | review | P1 | PKG-01、PKG-04、PKG-08、PKG-13、PKG-15、PKG-25 | H7 |  | TR-001367 | CP-000388 |
| H7-QUOTE-REVISION-CARD-DOT5 | 锁定经营助手区分报价草稿预览与逐版待确认卡（主线已合入交付（commit 13a582a9e）） | review | P1 | PKG-04、PKG-10、PKG-11、PKG-12、PKG-13、PKG-15 | H7 |  | TR-001368 | CP-000388 |
| I1-KYB-QUEUE-ROLLBACK-DOT5 | 核对企业验证例外待办与商户补件进度在提交中断后的同步恢复（主线已合入交付（commit 830be41e3）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | I1 |  | TR-001369 | CP-000388 |
| I1-PACK-RETIRE-CUTBACK-DOT5 | 核对行业包新版退役后三批商户的版本选择与术语读回（主线已合入交付（commit c60159a4e）） | review | P1 | FRZ-04、FRZ-09、PKG-18 | I1 |  | TR-001370 | CP-000388 |
| I1-PAUSE-REMAINING-SLOTS-DOT5 | 验收商户先撤单渠道排期后，运营暂停只计余量且旧回执不恢复排期（主线已合入交付（commit ee52d87e3）） | review | P1 | PKG-12、PKG-13、PKG-15、PKG-27 | I1 |  | TR-001371 | CP-000388 |
| I1-TICKET-QUEUE-HANDOFF-DOT5 | 核对普通工单转交与重新入队时的首响和运营审计（主线已合入交付（commit 95735ccac）） | review | P1 | FRZ-04 | I1 |  | TR-001372 | CP-000388 |
| I1-TICKET-REPLY-READBACK-DOT5 | 验收商户提交工单后跨会话读回运营首响与同号重放（主线已合入交付（commit 308c9cc2b）） | review | P1 | FRZ-04、FRZ-09、PKG-15、PKG-18 | I1 |  | TR-001373 | CP-000388 |
| I2-FOOTER-DISMISS-REPLAY-DOT5 | 核对页脚反馈结案后的重复提交与运营审计（主线已合入交付（commit 07a02bd6d）） | review | P1 | FRZ-04、PKG-18 | I2 |  | TR-001378 | CP-000388 |
| I2-FOOTER-REPORT-INTAKE-PG | 页脚举报入库第一步：在已解析的本站上下文幂等登记一条最小举报（主线已合入交付（lock .eng/test-locks/i2-footer-report-intake-pg-tests.json）） | feature | P1 | FRZ-04、PKG-18 | I2 |  | TR-001379 | CP-000388 |
| I3-BILLING-BUNDLE-AUDIT-DOT5 | 核对两店合成账单导出包与最小审计摘要逐次对应（主线已合入交付（commit 78d3611c2）） | review | P1 | PKG-05、PKG-12、PKG-15、PKG-23、PKG-27 | I3 |  | TR-001380 | CP-000388 |
| I3-EDITOR-PUBLISHER-RECEIPT-DOT5 | 核对编辑保存、店主显式发布与后续草稿的署名和版本边界（主线已合入交付（commit daa80dec0）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18、C3-PUCK-B | I3 |  | TR-001381 | CP-000388 |
| I3-RELEASE-AUDIT-CUTOVER-DOT5 | 验收发布审计落库失败时，质检、主站和路由不出现部分切换（主线已合入交付（commit 3a773e740）） | review | P1 | FRZ-03、FRZ-04、FRZ-09、PKG-18 | I3 |  | TR-001382 | CP-000388 |
| I3-REVIEW-TICKET-AUDIT-DOT5 | 锁定双商户企业复核的案件审计与运营工单对账（主线已合入交付（commit bf811c790）） | review | P1 | PKG-04、PKG-12、PKG-27 | I3 |  | TR-001383 | CP-000388 |
| I3-TEMPLATE-DIGEST-READ-DOT5 | 核对同一店主切换两店后的模板审计与平台日摘要（主线已合入交付（commit fdaea760b）） | review | P1 | FRZ-04、PKG-18 | I3 |  | TR-001384 | CP-000388 |
| I4-USAGE-DAY-AUDIT-DOT5 | 核对跨月补录用量的分租户日汇总与运营审计（主线已合入交付（commit 28ae71866）） | review | P1 | FRZ-04、PKG-18、PKG-34 | I4 |  | TR-001385 | CP-000388 |
| I5-DSR-CLOCK-AUDIT-DOT5 | 锁定同一请求人跨商户数据工单的到期时间与完成审计（主线已合入交付（commit ef99b9ee5）） | review | P1 | PKG-12、PKG-15、PKG-27 | I5 |  | TR-001386 | CP-000388 |
| I5-INQUIRY-LAST-ACTIVITY-INTAKE-DOT5 | 核验买家追加询盘后保留期是否从最后一次往来起算（主线已合入交付（commit cee2099d5）） | review | P1 | PKG-10、PKG-14、PKG-15、PKG-19、PKG-25 | I5 |  | TR-001387 | CP-000388 |
| I5-LEAP-INQUIRY-RETENTION-DOT5 | 验收闰日询盘到期清理后商户收件箱、导出与运营计数一致（主线已合入交付（commit f944e89ac）） | review | P1 | PKG-10、PKG-14、PKG-15、PKG-19、PKG-25 | I5 |  | TR-001388 | CP-000388 |
| I6-DRILL-HISTORY-AUDIT-DOT5 | 锁定季度恢复演练补录顺序、失败留痕与逐笔审计（主线已合入交付（commit 0c429c2a1）） | review | P1 | FRZ-04、PKG-12 | I6 |  | TR-001389 | CP-000388 |
| I6-HOMEPAGE-404-INTAKE-DOT5 | 核验已发布站点首页持续缺页时运营巡检是否误报健康（主线已合入交付（commit f75e0c28b）） | review | P1 | PKG-09、PKG-10、PKG-12、PKG-13、PKG-19 | I6 |  | TR-001390 | CP-000388 |
| I6-HOMEPAGE-404-SLO | 已发布站点的指定首页合成探针收到 404 时计入可用性错误（主线已合入交付（commit 78a3326e8）） | fix | P1 | PKG-09、PKG-10、PKG-12、PKG-13、PKG-19 | I6 |  | TR-001391 | CP-000388 |
| I6-PDF-RECEIPTS-DOT5 | 核对 #108 评审后 #116 实际受测版本与主线继承（主线已合入交付（commit acc993192）） | review | P1 | XR-FIX-M-I6-C、FRZ-04 | I6 |  | TR-001392 | CP-000388 |
| I6-PROBE-RECOVERY-RPC-DOT5 | 区分买家首页恢复和运营巡检累计错误率（主线已合入交付（commit 01ac84e2d）） | review | P1 | PKG-09、PKG-12、PKG-19、PKG-27 | I6 |  | TR-001393 | CP-000388 |
| I6-PROBE-SALES-ROTATION-DOT5 | 锁定合成巡检不抢占买家询盘轮派名额或混入导出（主线已合入交付（commit c41185d7c）） | review | P1 | PKG-10、PKG-19、PKG-25 | I6 |  | TR-001394 | CP-000388 |
| I6-SCHEDULER-DIAGNOSTIC-MINIMIZATION | 巡检任务失败诊断在结果、死信和审计入口统一最小化（主线已合入交付（commit 70685e45d）） | fix | P1 | PKG-19、PKG-12 | I6 |  | TR-001395 | CP-000388 |
| I6-SCHEDULER-FAILURE-ISOLATION | 巡检任务异常不可读取时仍隔离、记录死信并执行其余任务（主线已合入交付（commit 8a04eff4e）） | fix | P1 | PKG-19、PKG-12 | I6 |  | TR-001396 | CP-000388 |
| I6-SCHEDULER-HOST-LOOKUP-ISOLATION | 合成巡检按租户隔离站点指针解析异常并统一脱敏告警（主线已合入交付（commit 24a85eadf）） | fix | P1 | PKG-19、PKG-12 | I6 |  | TR-001397 | CP-000388 |
| I6-SCHEDULER-INQUIRY-RECEIPT | 合成巡检只采信本租户且有有效询盘编号的自测回执（主线已合入交付（commit c2b7d05a3）） | fix | P1 | PKG-19、PKG-12、PKG-10 | I6 |  | TR-001398 | CP-000388 |
| I6-SCHEDULER-LEASE-GENERATION | I6 巡检任务旧执行结束不得释放同名持有者的新租约（主线已合入交付（commit 0404d3b71）） | fix | P1 | PKG-19、PKG-12 | I6 |  | TR-001399 | CP-000388 |
| I6-SCHEDULER-PROBE-ISOLATION | I6 合成巡检隔离单租户首页请求异常，保留询盘和后续租户采样（主线已合入交付（commit e25caf891）） | fix | P1 | PKG-19、PKG-12 |  |  | TR-001400 | CP-000388 |
| I6-SCHEDULER-PUBLISHED-ENROLLMENT | 本地全量巡检自动覆盖成功发布且仍可服务的合成站点（主线已合入交付（commit 5fc4e57a2）） | fix | P1 | PKG-19、PKG-25 | I6 |  | TR-001401 | CP-000388 |
| I6-SCHEDULER-PUBLISHED-HOST | I6 合成巡检覆盖已发布的非默认主机（主线已合入交付（commit 114c8e108）） | fix | P1 | PKG-19、PKG-25 | I6 |  | TR-001402 | CP-000388 |
| I6-SWEEP-INBOX-ISOLATION-DOT5 | 锁定例行合成巡检不会写入商户询盘（主线已合入交付（commit ccf08d0fc）） | review | P1 | PKG-25、FRZ-05 | I6 |  | TR-001403 | CP-000388 |
| I7-FIRST-TOUCH-FUNNEL-DOT5 | 核对官网访客换渠道回访后运营漏斗的首访归因（主线已合入交付（commit 6ec2d5348）） | review | P1 | PKG-12、PKG-23、PKG-25、PKG-27 | I7 |  | TR-001404 | CP-000388 |
| I7-WWW-SIGNUP-HANDOFF | 自举官网中英开户入口交接到可用流程（主线已合入交付（commit 844c0e1cb）） | fix | P1 | FRZ-05、FRZ-09、PKG-23、PKG-25 | I7 |  | TR-001405 | CP-000388 |
| I7-WWW-SIGNUP-HANDOFF-INTAKE-DOT5 | 登记自举官网中英开户表单提交后没有可继续的开通入口（主线已合入交付（commit 8bbdabb76）） | review | P1 | FRZ-05、FRZ-09、PKG-23、PKG-25 | I7 |  | TR-001406 | CP-000388 |
| I18N-ADMIN-LANGUAGE-QUALITY-RANGE | 后台语言选择排除超过上限的浏览器偏好权重（主线已合入交付（commit f77cbf082）） | fix | P2 | FRZ-05、FRZ-09 |  |  | TR-001374 | CP-000388 |
| I18N-ADMIN-LANGUAGE-RANGE-SHAPE | 后台语言协商忽略缺段或拼写错误的浏览器语言标签（主线已合入交付（commit 5dd6cc4bc）） | fix | P2 | FRZ-05、FRZ-09 |  |  | TR-001375 | CP-000388 |
| I18N-ADMIN-LANGUAGE-ZERO-QUALITY | 后台忽略浏览器明确拒绝的语言偏好（PR #306 补登）（主线已合入交付（lock .eng/test-locks/locks-i18n-admin-language-zero-quality-tests.json）） | feature | P2 |  |  |  | TR-001376 | CP-000388 |
| I18N-MERCHANT-RPC-ERROR-LOCALE | 商户 RPC 公开错误提示采用有效浏览器语言偏好（主线已合入交付（commit 1232e8102）） | fix | P2 | FRZ-05、FRZ-09、PKG-15 |  |  | TR-001377 | CP-000388 |
| INQ-NOTIFICATION-RECOVERY-MOUNT | 商户后台：询盘通知投递失败恢复、一键重发与切换备用收件邮箱专页（P1）（主线已合入交付（commit b4619a006）） | feature | P1 |  | D2 |  | TR-001407 | CP-000388 |
| J3-CERT-SWEEP-HANDOFF-DOT5 | 锁定巡检跨日接手后到期证书只结转一次（主线已合入交付（commit 6f202e167）） | review | P1 | PKG-08、PKG-12、PKG-13、PKG-19 | J3 |  | TR-001408 | CP-000388 |
| J3-FACT-QA-LOCATION-INTAKE-DOT5 | 核对两页各有未确认事实时发布报告能否指明页面和文档位置（主线已合入交付（commit 0eb236571）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18 | J3 |  | TR-001409 | CP-000388 |
| J3-FIRST-ROLLBACK-WIZARD-INTAKE-DOT5 | 核对首次发布冒烟回滚后的向导版本与两次提醒资格（主线已合入交付（commit 4258338f6）） | review | P1 | PKG-03、PKG-04、PKG-09、PKG-13、PKG-14、PKG-16、PKG-19、PKG-25、PKG-31 | J3 |  | TR-001410 | CP-000388 |
| J3-INQUIRY-SLA-SWEEP-DOT5 | 锁定买家补充询盘后两小时首响巡检仍从原提交计时（主线已合入交付（commit d02f2cc96）） | review | P1 | PKG-10、PKG-14、PKG-19、PKG-25 | J3 |  | TR-001411 | CP-000388 |
| J3-OPS-DIGEST-CUTOVER-DOT5 | 锁定运营巡检跨日后摘要只计当日且保留前序故障（主线已合入交付（commit 0c42ca262）） | review | P1 | PKG-12、PKG-13、PKG-15、PKG-19、PKG-27 | J3 |  | TR-001412 | CP-000388 |
| J3-SMOKE-ROLLBACK-WORKER-DOT5 | 锁定本地发布冒烟失败后的买家页面自动恢复（主线已合入交付（commit 6f88004ac）） | review | P1 | FRZ-05、PKG-03、PKG-09、PKG-12、PKG-13、PKG-14、PKG-16、PKG-31 | J3 |  | TR-001413 | CP-000388 |
| J4-1012-LIVE-HANDOFF-DOT5 | 验收旧站升级 1012 后首发切换保留原版质检与站点指向（主线已合入交付（commit 74825094f）） | review | P1 | FRZ-03、FRZ-04、FRZ-05、FRZ-09、PKG-18、C3-PUCK-B | J4 |  | TR-001414 | CP-000388 |
| J4-ADMIN-HEALTH-RECOVERY-DOT5 | 锁定商户后台健康探针在本地数据库恢复后恢复服务（主线已合入交付（commit 1d9f54eb2）） | review | P1 | FRZ-09、FIX-M-J4-BOOT-B | J4 |  | TR-001415 | CP-000388 |
| J4-ADMIN-STAGED-ARTIFACT-BUILD | 在隔离目录构建候选后台并保留上一版可启动产物（主线已合入交付（commit e6c81e818）） | infra | P1 | FRZ-03、FRZ-09 | J4 |  | TR-001416 | CP-000388 |
| J4-AUTOMERGE-DEPLOY-HANDOFF-INTAKE-DOT5 | 登记自动合并后的测试服部署衔接，由总控接手（主线已合入交付（commit 38eedfb15）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001417 | CP-000388 |
| J4-AUTOMERGE-DEPLOY-RECEIPT-QA-DOT5 | 区分自动合并、台账归并与测试服部署回执（主线已合入交付（commit 719ee6f0b）） | ops | P1 |  | J4 |  | TR-001418 | CP-000388 |
| J4-B014-XR-EVIDENCE-DOT5 | 核实 B-014 四份历史交叉评审与未登记批次的证据边界（主线已合入交付（commit 288fa5c1d）） | review | P1 | FRZ-08、ENG-12、ENG-13、ENG-15 | J4 |  | TR-001419 | CP-000388 |
| J4-CANARY-ERROR-RATE-BOUND | 金丝雀配置拒绝高于 100% 的错误率上限（主线已合入交付（commit 9e42d082d）） | fix | P2 | PKG-24、FIX-M-J4-BOOT-B | J4 |  | TR-001420 | CP-000388 |
| J4-CANARY-INVALID-TELEMETRY-AUDIT | 金丝雀演练拒绝缺失或非对象的整包遥测且不误记回滚（主线已合入交付（commit 3785dc2cd）） | fix | P1 | FRZ-04、PKG-24 | J4 |  | TR-001421 | CP-000388 |
| J4-CANARY-STAGE-ORDER | J4 金丝雀阶梯必须先小流量、严格递增且终止于全量（主线已合入交付（commit 70d2fddfa）） | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  | TR-001422 | CP-000388 |
| J4-CHANGE-EMPTY-STATEMENT | 三步变更计划不能用纯注释或空语句充当正向与回退 SQL（主线已合入交付（commit 5b346816a）） | fix | P1 | FIX-M-J4、PKG-24 | J4 |  | TR-001423 | CP-000388 |
| J4-CHANGE-RESTORE-INTAKE-DOT5 | 拆分 #102 双写阶段修复与按变更可追溯的恢复证明（主线已合入交付（commit 8de9c2307）） | review | P1 | FRZ-04、PKG-24 | J4 |  | TR-001424 | CP-000388 |
| J4-CHANGE-RESTORE-PROOF | 按变更核对已验证的备份与恢复记录（主线已合入交付（commit 4e46aa224）） | fix | P1 | FRZ-04、PKG-24 | J4 |  | TR-001425 | CP-000388 |
| J4-DEPLOY-MIGRATION-PROOF | 测试服部署后离线对账：按目标提交核对迁移回执和完整已应用清单（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | ENG-DEPLOY-RECEIPT、J4-MIGRATION-UPGRADE-PREFLIGHT |  |  | TR-000369 | CP-000387 |
| J4-DEPLOY-RELEASE-MANIFEST | 测试服恢复准备：离线生成并核对候选后台构建指纹清单（主线已合入交付（commit d2f088d90）） | infra | P1 | FRZ-03、FRZ-09 |  |  | TR-001426 | CP-000388 |
| J4-DUAL-WRITE-PHASE-GUARD | J4 双写阶段保留旧结构，统一两个变更计划校验入口（主线已合入交付（commit 63fbc907e）） | fix | P1 | FIX-M-J4、PKG-24 |  |  | TR-001427 | CP-000388 |
| J4-ENV-KEY-DIAGNOSTIC | 启动与治理服务拒绝未知环境键时不回显原值（主线已合入交付（commit b4a0cf252）） | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  | TR-001428 | CP-000388 |
| J4-FIRST-TEST-DEPLOY-SUCCESS-DOT5 | 核对 63592231 后首次测试服部署成功的版本与健康回执（主线已合入交付（commit d56fb0d85）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001429 | CP-000388 |
| J4-FLAG-ROLLBACK-COHORT-DOT5 | 锁定灰度切回后的同批商户和开关覆盖（主线已合入交付（commit 16884f42b）） | review | P1 | PKG-24、FRZ-04 | J4 |  | TR-001430 | CP-000388 |
| J4-LAUNCH-EVIDENCE-WINDOW-DOT5 | 复盘：20 条主线 PR 的上线证据与三条关键路径（主线已合入交付（commit a70ebbb42）） | review | P1 |  | J4 |  | TR-001431 | CP-000388 |
| J4-LEGACY-LEASE-AUDIT-INTAKE-DOT5 | 登记 Git-v2 切换遗留任务与工位状态对账（主线已合入交付（commit e3d894e1a）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001432 | CP-000388 |
| J4-LOCAL-CONTROL-HOSTS | 本地联调集群启动时校验四个控制面主机名互不重叠（主线已合入交付（commit 2b0f17017）） | fix | P1 | PKG-25、FIX-FRZ-06-B | J4 |  | TR-001433 | CP-000388 |
| J4-MANIFEST-PREFLIGHT-MATRIX-DOT5 | 核对离线候选构建指纹与迁移历史的双向兼容边界（主线已合入交付（commit c7870944d）） | review | P1 | FRZ-03、FRZ-09 | J4 |  | TR-001434 | CP-000388 |
| J4-MATRIX-ASSET-ISOLATION | 离线默认构建不应把迁移审计包入口源码当作静态资源（主线已合入交付（commit af8d69617）） | fix | P1 | FIX-M-J4-BOOT-B、PKG-24、FRZ-09 | J4 |  | TR-001435 | CP-000388 |
| J4-MIGRATION-UPGRADE-PREFLIGHT | 测试服发布前：只读核验保留库迁移清单与目标版本能否顺序前滚（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-03 | J4 |  | TR-000286 | CP-000387 |
| J4-OVERRIDE-AUDIT-RETRY-DOT5 | 锁定单店灰度调整与审计同事务回退及恢复重试（主线已合入交付（commit cc95b22fa）） | review | P1 | PKG-24、FRZ-04 | J4 |  | TR-001436 | CP-000388 |
| J4-POST3F8BD320-LAUNCH-RECEIPTS-DOT5 | 复核新一批主线合并、测试锁与上线回执（主线已合入交付（commit a0866c7d3）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001440 | CP-000388 |
| J4-POST4B5C4741-LAUNCH-RECEIPTS-DOT5 | 复盘 4b5c4741 后 21 项实质改动的测试与部署证据（主线已合入交付（commit 8073b9cb2）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001441 | CP-000388 |
| J4-POST4BB529ED-LAUNCH-RECEIPTS-DOT5 | 复核后台发布、买家询盘回执与商户收件的同版证据（主线已合入交付（commit 3a663ad88）） | review | P2 | FRZ-04、FRZ-05、PKG-18、PKG-27 | J4 |  | TR-001442 | CP-000388 |
| J4-POST4D509E13-LAUNCH-RECEIPTS-DOT5 | 复核 4d509e13 至 79524eda 的主线成果和上线证据（主线已合入交付（commit b11359569）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001443 | CP-000388 |
| J4-POST6AA4AE3F-LAUNCH-RECEIPTS-DOT5 | 复盘 6aa4ae3f 后编辑器发布、买家站与测试服回执边界（主线已合入交付（commit f8533307a）） | review | P2 | FRZ-04、FRZ-05、PKG-18、PKG-27 | J4 |  | TR-001445 | CP-000388 |
| J4-POST6EBAA614-LAUNCH-RECEIPTS-DOT5 | 复核 6ebaa614 后主线锁测与三条上线链路（主线已合入交付（commit ffb3d7fec）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001446 | CP-000388 |
| J4-POST8D3C8B61-LAUNCH-RECEIPTS-DOT5 | 核对 8d3c8b61 之后的主线改动与三条上线路径（主线已合入交付（commit 7f019dbaf）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001449 | CP-000388 |
| J4-POST83C481DC-LAUNCH-RECEIPTS-DOT5 | 复盘 83c481dc 后主线验收与失败的部署回执（主线已合入交付（commit dc12a22d9）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001448 | CP-000388 |
| J4-POST381-LAUNCH-RECEIPTS-DOT5 | J4 上一轮复盘后 21 个实际合入的验收与部署证据（主线已合入交付（commit 5ea07b85a）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001439 | CP-000388 |
| J4-POST952E0880-LAUNCH-RECEIPTS-DOT5 | 复核 952e0880 后主线验收、部署触发与实际前置失败界线（主线已合入交付（commit 7a199a968）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001450 | CP-000388 |
| J4-POST074893F5-LAUNCH-RECEIPTS-DOT5 | 复核 074893f5 后主线验收、测试服档位与上线回执界线（主线已合入交付（commit b7fbebaec）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001437 | CP-000388 |
| J4-POST79524EDA-LAUNCH-RECEIPTS-DOT5 | 复核后续主线合并、锁测与上线证据（主线已合入交付（commit 0eef2b77d）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001447 | CP-000388 |
| J4-POST141056A1-LAUNCH-RECEIPTS-DOT5 | 复盘 141056a1 后主线的发布、获客询盘与部署证据（主线已合入交付（commit 28c705207）） | review | P2 | FRZ-04、PKG-25 |  |  | TR-001438 | CP-000388 |
| J4-POST63592231-LAUNCH-RECEIPTS-DOT5 | 复核 63592231 后编辑器、导入及测试服部署的业务验收缺口（主线已合入交付（commit 83b0e4bc9）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001444 | CP-000388 |
| J4-POSTA5C441EE-LAUNCH-RECEIPTS-DOT5 | 复核 a5c441ee 后的真库验收、发布合同与测试服证据（主线已合入交付（commit 051df66e8）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001451 | CP-000388 |
| J4-POSTAB382973-LAUNCH-RECEIPTS-DOT5 | 复核 ab382973 后的主线合并、测试锁与部署证据（主线已合入交付（commit bb7cd105d）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001452 | CP-000388 |
| J4-POSTCAC4F9AD-LAUNCH-RECEIPTS-DOT5 | 复核 cac4f9ad 后买家询盘、商户入口和测试服部署回执（主线已合入交付（commit 87f11ef75）） | review | P2 | FRZ-04、PKG-25 | J4 |  | TR-001453 | CP-000388 |
| J4-POSTE05E90AA-LAUNCH-RECEIPTS-DOT5 | 复核 e05e90aa 后的主线合并、测试锁与部署证据（主线已合入交付（commit beb030204）） | review | P1 | FRZ-04、PKG-25 | J4 |  | TR-001454 | CP-000388 |
| J4-POSTFED408D8-LAUNCH-RECEIPTS-DOT5 | 复核表单接收、询盘写库与测试服版本是否已打通（主线已合入交付（commit 67696a5f0）） | review | P2 | FRZ-04、FRZ-05、PKG-18、PKG-27 | J4 |  | TR-001455 | CP-000388 |
| J4-RECHECK-READBACK-DOT5 | 锁定后台健康恢复不把重检中的候选版本读成上次通过（主线已合入交付（commit 2b7934abd）） | review | P1 | FRZ-04、FRZ-09、FIX-M-J4-BOOT-B | J4 |  | TR-001456 | CP-000388 |
| J4-SELFHOSTED-RECEIPT-TRACE-DOT5 | 核对 #104/#105 合并报告与九系统验收台账的差异（主线已合入交付（commit 26cde7398）） | review | P1 | PKG-17、FRZ-04 | J4 |  | TR-001457 | CP-000388 |
| J4-STAFF-AUDIT-UPGRADE-INTAKE-DOT5 | 核对早期基线保留员工审计时的升级边界（主线已合入交付（commit 623efc15b）） | review | P1 | FRZ-03、FRZ-04、PKG-34 | J4 |  | TR-001458 | CP-000388 |
| J4-STAFF-AUDIT-UPGRADE-PLAN | 给含早期员工审计的保留库制定升级前判定与保护方案（主线已合入交付（commit 1c9df48be）） | review | P1 | FRZ-03、FRZ-04、PKG-34 | J4 |  | TR-001459 | CP-000388 |
| J4-STAGING-PARITY | 预发启动矩阵必须明确声明与生产同构（主线已合入交付（commit 42c657006）） | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  | TR-001460 | CP-000388 |
| J4-STAGING-SYNTHETIC-ONLY | 预发启动矩阵必须使用合成数据，不能沿用生产数据策略（主线已合入交付（commit 8c9aee46a）） | fix | P1 | PKG-24、FIX-M-J4-BOOT-B | J4 |  | TR-001461 | CP-000388 |
| J4-STORY-UPGRADE-BOOT-DOT5 | 验收后台旧库升级后保留多语公司故事的确认状态与独立版本（主线已合入交付（commit 4d0b2e2cd）） | review | P1 | FRZ-03、FRZ-04、FRZ-09、PKG-18 | J4 |  | TR-001462 | CP-000388 |
| J5-EXPORT-EVIDENCE-DOT5 | 核对 #103 租户导出评审与后续主线的证据边界（主线已合入交付（commit 597519c90）） | review | P1 | FIX-M-J5-B、XR-FIX-M-J5-B | J5 |  | TR-001463 | CP-000388 |
| J5-EXPORT-SECOND-READER-QA | 验收同租户导出由独立服务实例按请求号取回与缺件拒绝（主线已合入交付（commit c9dd9d317）） | review | P2 | FRZ-04、PKG-17、FIX-M-J5-B、FU-M-J5-B-TAIL |  |  | TR-001464 | CP-000388 |
| J5-PARTIAL-RECONCILE-HANDOFF-DOT5 | 核对开户回执中断后八项对账与九项齐备的交接边界（主线已合入交付（commit 8063818a3）） | review | P1 | FRZ-03、FRZ-04、PKG-03、PKG-17 | J5 |  | TR-001465 | CP-000388 |
| J5-QUARTERLY-REVIEW-HANDOFF-DOT5 | 验收开源组件季度复查在中断、换班重试与目录重建后的交接（主线已合入交付（commit f6d557be6）） | review | P1 | FRZ-04、PKG-03、PKG-17 | J5 |  | TR-001466 | CP-000388 |
| J5-RESUME-REPAIR-AUDIT-QA | 验收单系统补恢复重试的执行归属、幂等与审计落库（主线已合入交付（commit e9a3990af）） | review | P2 | FRZ-04、PKG-17、FIX-M-J5-G |  |  | TR-001467 | CP-000388 |
| J5-SBOM-INVENTORY-BINDING-DOT5 | 核验九项自托管清单到 CycloneDX 组件的逐项绑定与顺序独立性（主线已合入交付（commit 4c040ef45）） | review | P2 | PKG-03、PKG-17 |  |  | TR-001468 | CP-000388 |
| J5-UNIFIED-BACKUP-FLAG | 自托管统一备份审计只承认显式布尔启用标记（主线已合入交付（commit ed9aba444）） | fix | P2 | PKG-17 | J5 |  | TR-001469 | CP-000388 |
| LAUNCH-P0-ADMIN-CORE-WIRING | 商户后台核心操作页（开通向导、商品与事实账本、站点发布台、询盘收件箱与回复、报价收款）接入真实 PostgreSQL API（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 | FRZ-04、FRZ-05、FRZ-09 | C3 |  | TR-000320 | CP-000387 |
| LAUNCH-P0-INQUIRY-WORKER-PG | 打通买家站 storefront-worker 询盘/举报直连真库 acceptPublicInquiryInDb → 商户收件箱与回复闭环（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | FRZ-04、FRZ-05、PKG-14 | D1 |  | TR-000370 | CP-000387 |
| LAUNCH-P0-PUBLISH-ATOMIC-EDGE | 打通后台发布 DB 事务与静态产物编译上传原子性闭环（默认发布目标、失败保留旧版 V1、重试逐字节一致）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | FRZ-04、FRZ-05、FRZ-09 | C6 |  | TR-000371 | CP-000387 |
| LAUNCH-P0-TESTSERVER-STOREFRONT | 补齐测试服 renderer + storefront-worker 运行入口、健康探针与同版端到端验收（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 | FRZ-09、PKG-14、PKG-16 | J4 |  | TR-000372 | CP-000387 |
| LAUNCH-REAL-PG-E2E | 测试服部署回执核验与真库 PostgreSQL 18.7 双主链路端到端验收（LAUNCH-GAP 路径 ①②③）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 | FRZ-04 |  |  | TR-000373 | CP-000387 |
| LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT | 测试服同提交 SHA 双服务（waimao-admin + waimao-storefront）真机 PG 18.7 + Playwright 端到端验收回执（P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | chain | P0 |  | J4 |  | TR-000374 | CP-000387 |
| LEGAL-RESIGN-GATE | 商户后台 L08 / A1-09 协议重大更新重签拦截与确认页（主线已合入交付（commit ae315253e）） | feature | P2 |  |  |  | TR-001470 | CP-000388 |
| LEGAL-RESIGN-GATE-ENFORCE | 协议版本与接受记录落库并在发布前强制校验（UI-AU-06 前置）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000375 | CP-000387 |
| M-A1 | 模块 A1 注册与登录（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、FRZ-09 | A1 |  | TR-000425 | CP-000387 |
| M-A2 | 模块 A2 组织、成员与权限（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A1 | A2 |  | TR-000426 | CP-000387 |
| M-A3 | 模块 A3 自助开通向导（R1，18 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B1、M-C2、M-A5 | A3 |  | TR-000436 | CP-000387 |
| M-A4 | 模块 A4 企业验证与信任分级（R1，13 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A4 |  | TR-000437 | CP-000387 |
| M-A5 | 模块 A5 钱包与按量计费（R1，24 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A5 |  | TR-000435 | CP-000387 |
| M-A6 | 模块 A6 通知中心（R1，13 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A6 |  | TR-001786 | CP-000389 |
| M-A7 | 模块 A7 帮助与支持（R1，7 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | A7 |  | TR-000438 | CP-000387 |
| M-B1 | 模块 B1 资料进件与解析（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2、M-H2 | B1 |  | TR-000429 | CP-000387 |
| M-B2 | 模块 B2 事实账本（R1，14 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | B2 |  | TR-000427 | CP-000387 |
| M-B3 | 模块 B3 企业与品牌档案（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B3 |  | TR-000439 | CP-000387 |
| M-B4 | 模块 B4 产品信息管理（R1，13 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B4 |  | TR-000440 | CP-000387 |
| M-B5 | 模块 B5 素材库（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | B5 |  | TR-000441 | CP-000387 |
| M-B6 | 模块 B6 行业包：灯饰与小家电全品类（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B6 |  | TR-000430 | CP-000387 |
| M-B7 | 模块 B7 术语库与翻译记忆（R1，5 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2 | B7 |  | TR-000442 | CP-000387 |
| M-C1 | 模块 C1 站点配置与组件库（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2、M-B6 | C1 |  | TR-000431 | CP-000387 |
| M-C2 | 模块 C2 AI 建站（R1，12 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1、M-H1、M-H3 | C2 |  | TR-000434 | CP-000387 |
| M-C3 | 模块 C3 可视化编辑器（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1 | C3 |  | TR-000443 | CP-000387 |
| M-C4 | 模块 C4 AI 对话改站（R1，9 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C2 | C4 |  | TR-000444 | CP-000387 |
| M-C5 | 模块 C5 多语言与本地化（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1、M-B7 | C5 |  | TR-000445 | CP-000387 |
| M-C6 | 模块 C6 发布、版本与自动质检（R1，12 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1 | C6 |  | TR-000446 | CP-000387 |
| M-C7 | 模块 C7 买家站点渲染与托管（R1，12 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C6 | C7 |  | TR-000447 | CP-000387 |
| M-C8 | 模块 C8 域名与证书（R1，13 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C7 | C8 |  | TR-000448 | CP-000387 |
| M-C9 | 模块 C9 搜索与 AI 搜索可见性（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C7 | C9 |  | TR-000449 | CP-000387 |
| M-C10 | 模块 C10 合规组件与法律页面（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-C1 | C10 |  | TR-000450 | CP-000387 |
| M-D1 | 模块 D1 询盘入口（R1，12 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-C7 | D1 |  | TR-001787 | CP-000389 |
| M-D2 | 模块 D2 询盘收件箱（R1，12 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-D1 | D2 |  | TR-001788 | CP-000389 |
| M-D3 | 模块 D3 回复助手与邮件通道（R1，11 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-D2、M-H1 | D3 |  | TR-001789 | CP-000389 |
| M-D4 | 模块 D4 客户与线索（R2，7 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D2 | D4 |  | TR-001790 | CP-000389 |
| M-D5 | 模块 D5 站点 AI 客服（R2，9 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D2、M-H4 | D5 |  | TR-001791 | CP-000389 |
| M-E1 | 模块 E1 报价单与形式发票（R2，11 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D4、M-B4 | E1 |  | TR-001792 | CP-000389 |
| M-E2 | 模块 E2 支付机构连接（R2，15 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-A2 | E2 |  | TR-001793 | CP-000389 |
| M-E3 | 模块 E3 收款单与里程碑（R2，10 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-E1、M-E2 | E3 |  | TR-001794 | CP-000389 |
| M-E4 | 模块 E4 对账、退款与争议（R2，6 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-E3 | E4 |  | TR-001795 | CP-000389 |
| M-F1 | 模块 F1 社媒账号连接（R2，8 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-A2 | F1 |  | TR-001796 | CP-000389 |
| M-F2 | 模块 F2 内容计划（R2，9 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-F1、M-B2、M-H1 | F2 |  | TR-001797 | CP-000389 |
| M-F3 | 模块 F3 自动发布与闸门（R2，16 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-F2、M-H6 | F3 |  | TR-001798 | CP-000389 |
| M-F4 | 模块 F4 媒体制作（R2，9 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-B5 | F4 |  | TR-001799 | CP-000389 |
| M-G1 | 模块 G1 站点统计（R1，8 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-C7 | G1 |  | TR-001800 | CP-000389 |
| M-G2 | 模块 G2 询盘漏斗与归因（R2，5 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-D2、M-G1 | G2 |  | TR-001801 | CP-000389 |
| M-G3 | 模块 G3 社媒效果回流（R2，5 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-F3 | G3 |  | TR-001802 | CP-000389 |
| M-G4 | 模块 G4 经营周报（R2，5 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-G2 | G4 |  | TR-001803 | CP-000389 |
| M-H1 | 模块 H1 模型网关与模型选择（R1，26 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | H1 |  | TR-000432 | CP-000387 |
| M-H2 | 模块 H2 工作流（R1，10 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | H2 |  | TR-000428 | CP-000387 |
| M-H3 | 模块 H3 提示词与评估（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-H1 | H3 |  | TR-000433 | CP-000387 |
| M-H4 | 模块 H4 检索与知识（R1，6 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-B2、M-H1 | H4 |  | TR-000451 | CP-000387 |
| M-H5 | 模块 H5 安全护栏（R1，7 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-H1 | H5 |  | TR-000452 | CP-000387 |
| M-H6 | 模块 H6 自主度与常设授权（R1，5 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-H2 | H6 |  | TR-000453 | CP-000387 |
| M-H7 | 模块 H7 经营助手（对话入口）（R2，8 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P2 | FRZ-04、FRZ-05、FRZ-06、M-H4、M-D2 | H7 |  | TR-001804 | CP-000389 |
| M-I1 | 模块 I1 平台运营台（R1，9 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-A2、M-I3 | I1 |  | TR-001805 | CP-000389 |
| M-I2 | 模块 I2 信任与安全（R1，8 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-I1 | I2 |  | TR-001806 | CP-000389 |
| M-I3 | 模块 I3 审计日志（R1，6 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A2 | I3 |  | TR-000454 | CP-000387 |
| M-I4 | 模块 I4 计量与成本（R1，8 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-04、FRZ-05、FRZ-06、M-A5、M-H1 | I4 |  | TR-000455 | CP-000387 |
| M-I5 | 模块 I5 合规运营（R1，14 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、M-I1 | I5 |  | TR-001807 | CP-000389 |
| M-I6 | 模块 I6 可观测性、备份与安全工程（R1，11 个功能点）（主线已合入交付（commit 1b20755f0）） | module | P1 | FRZ-04、FRZ-05、FRZ-06 | I6 |  | TR-000147、TR-001471 | CP-000388 |
| M-I7 | 模块 I7 平台官网与获客（R1，4 个功能点）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | module | P1 | FRZ-04、FRZ-05、FRZ-06、FRZ-09 | I7 |  | TR-001808 | CP-000389 |
| M-J1 | 模块 J1 仓库与工程规范（R1，0 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-01 | J1 |  | TR-000056 | CP-000387 |
| M-J2 | 模块 J2 多模型协作规程（R1，9 个功能点） | module | P0 | FRZ-02 | J2 |  | TR-000052、TR-000053、TR-000054 | CP-000031 |
| M-J3 | 模块 J3 测试与质量门禁（R1，0 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-08 | J3 |  | TR-000148、TR-000300 | CP-000387 |
| M-J4 | 模块 J4 环境与发布（R1，0 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | ENG-05 | J4 |  | TR-000150、TR-000301 | CP-000387 |
| M-J5 | 模块 J5 开源组件的选用与治理（R1，15 个功能点）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | module | P0 | FRZ-06 | J5 |  | TR-000146、TR-000303 | CP-000387 |
| OPS-APPEAL-REVIEW-WORKBENCH | 运营台申诉复核工作台 O31、原处置人回避拦截与恢复站点回执闭环（UI-OP-07 / P1）（主线已合入交付（commit c2849b67e）） | feature | P1 |  | I2 |  | TR-001472 | CP-000388 |
| OPS-AUTOMATION-PAUSE-RESUME | 平台运营台：三层自动化紧急暂停、恢复前资格核对、已撤排期防复活与延时恢复事后复查工作台（UI-OP-09 / P1）（主线已合入交付（commit fd6d8089d）） | feature | P1 |  | I1 |  | TR-001473 | CP-000388 |
| OPS-CHARGEBACK-CASE | 平台运营台拒付专案三项举证清单、截止时间阻断、重复回调幂等归并、双人收款限制复核与沙箱回执工作台（主线已合入交付（commit d4a7ab4e3）） | feature | P1 |  | E4 |  | TR-001474 | CP-000388 |
| OPS-COMPLIANCE-REGISTRY | 运营台：五维合规数据地图、子处理方 30 天提前公告硬门禁、财务税务核定与条款同意登记册工作台（主线已合入交付（commit 8479b35c1）） | feature | P1 |  | I5 |  | TR-001475 | CP-000388 |
| OPS-DISPUTE-EVIDENCE-PG | O32 拒付证据清单 PG 仓储：优先复用 dispute.evidence_checklist（M3）（主线已合入交付（commit 64af47d7d）） | infra | P1 |  |  |  | TR-001476 | CP-000388 |
| OPS-DSAR-CASE-WORKFLOW | 平台运营台：数据主体请求责任角色辨析、身份核验硬门禁、四类处置与跨子系统部分失败容错工作台（P1）（主线已合入交付（commit 7daf5c082）） | feature | P1 |  | I5 |  | TR-001477 | CP-000388 |
| OPS-DSAR-OFFBOARDING-NOTICES-UI | 运营台数据主体请求（DSAR）、租户停用跨系统清理与平台双语通知编排三大工作台闭环（UI-OP-07 / UI-OP-08 / P1）（主线已合入交付（commit 7b3848cb1）） | feature | P1 |  | I5 |  | TR-001478 | CP-000388 |
| OPS-DUAL-REVIEW-GATE | 运营台双人复核、延时生效、自审拦截与事后复查通用闸门 ReviewGate（UI-OP-02a / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000376 | CP-000387 |
| OPS-ENFORCEMENT-ACTIONS | 平台运营台：举报分拣、四级合规处置、高危双人复核闸门与强制双关联结案工作台（UI-OP-06 / O03·O16·O21·O26）（主线已合入交付（commit fc551b58b）） | feature | P1 |  | I2 |  | TR-001479 | CP-000388 |
| OPS-ENFORCEMENT-KYB-CONFLICT-UI | 运营台四级渐进违规处置台与企业验证乐观锁 409 版本冲突消解器闭环（UI-OP-06 + UI-OP-03 / P1）（主线已合入交付（commit 7ad347201）） | feature | P1 |  | I2 |  | TR-001480 | CP-000388 |
| OPS-FULL-CONSOLE-SLICE | 平台运营台 12 屏真实业务切片（O01–O44 双语工作台与受控抽屉）（主线已合入交付（commit 66a1a823b）） | feature | P1 | FRZ-04 |  |  | TR-001481 | CP-000388 |
| OPS-JIT-TENANT-ACCESS | 运营台逐次申请临时只读访问 O39/O15 完整状态机、范围隔离与水印留痕闭环（UI-OP-02b / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000377 | CP-000387 |
| OPS-KNOWLEDGE-VALIDATION | 运营台 O42 知识条目编辑后撤销过期的本地校验反馈（主线已合入交付（commit 275f29ecf）） | fix | P2 | FRZ-09 |  |  | TR-001482 | CP-000388 |
| OPS-KYB-PROCESSING-API-WIRE | 挂载平台运营台企业验证乐观锁复核与 O30/O46 数据处理活动登记簿 PostgreSQL HTTP API 路由（主线已合入交付（commit 607fdff77）） | feature | P1 | OPS-MIG-KYB-CASE-VERSION、OPS-MIG-PROCESSING-ACTIVITY | I1 |  | TR-001485 | CP-000388 |
| OPS-KYB-REVIEW-VERSIONED | 平台运营台：企业验证例外复核、乐观并发版本 409 比对与未接入筛查高风险拦截工作台（UI-OP-03 / O06·O20·O45·F07）（主线已合入交付（commit 68bd8de41）） | feature | P1 |  | I1 |  | TR-001486 | CP-000388 |
| OPS-LAUNCH-POLISH | 运营台上线前深度审计与交互/无障碍/双视口 Playwright 打磨（/login、12 屏工作台、租户与工单详情）（主线已合入交付（commit 4fd2f5c8d）） | feature | P1 | OPS-FULL-CONSOLE-SLICE、OPS-O05-O43-DETAILS | I1 |  | TR-001488 | CP-000388 |
| OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI | 运营台知识产权下架与官方来函受限证据流及五维合规数据地图登记册专页闭环（UI-OP-10 + UI-OP-12a / P1）（主线已合入交付（commit 50a1233be）） | feature | P1 |  | I5 |  | TR-001489 | CP-000388 |
| OPS-MIG-KYB-CASE-VERSION | kyb_case 新增 version 乐观锁列及仓储并发冲突返回（M4）（主线已合入交付（commit 9cf8cfff9）） | infra | P1 |  |  |  | TR-001483 | CP-000388 |
| OPS-MIG-PROCESSING-ACTIVITY | O30 数据地图 processing_activity 新表迁移与平台只读仓储（M2）（主线已合入交付（commit 8053b0295）） | infra | P1 |  |  |  | TR-001484 | CP-000388 |
| OPS-NAV-CURRENT-VISIBILITY | 运营台窄屏横向导航只在当前项被裁切时将其显示出来（主线已合入交付（commit c0659f7db）） | fix | P1 | FRZ-09 | I1 |  | TR-001490 | CP-000388 |
| OPS-NAV-FIGMA-ALIGN | 运营台导航 Figma O 编号权威对齐、44px 点击区与仅本机 O00 研发验收页（UI-OP-17）（主线已合入交付（commit 5062b3ea8）） | feature | P1 |  | I1 |  | TR-001491 | CP-000388 |
| OPS-NOTICE-AUTHORITY-FLOW | 平台运营台：侵权通知与反通知原单关联、监管来函来源范围核验及受限披露商户审计屏蔽工作台（P1）（主线已合入交付（commit db7e91778）） | feature | P1 |  | I2 |  | TR-001492 | CP-000388 |
| OPS-O05-O43-DETAILS | 运营台 O05/O27 租户 360 详情页与 O43 商户支持工单详情页（主线已合入交付（commit 6dfdb52ba）） | feature | P1 |  |  |  | TR-001487 | CP-000388 |
| OPS-PLATFORM-CORE-PG-WIRING | 平台运营后台 apps/ops 接入 app_platform 真库会话、租户治理、举报工单与应急下线开关（UI-OP-01..04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | J1 |  | TR-000378 | CP-000387 |
| OPS-QUEUES-TICKETS-PG | 运营台五队列计数、马来西亚工作时 SLA 倒计时、工单乐观锁并发领取与结案闭环（UI-OP-05 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000379 | CP-000387 |
| OPS-STAFF-ACTION-AUDIT-PG | UI-OP-01 运营写操作统一提交门禁、幂等防重与不可篡改审计检索导出工作台（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000380 | CP-000387 |
| OPS-STAFF-AUTH-2FA | 平台运营台员工鉴权、签名会话与强制 2FA 中间件拦截（I1-08）（主线已合入交付（commit ec2b3074e）） | feature | P2 |  |  |  | TR-001493 | CP-000388 |
| OPS-STAFF-AUTH-FACTOR-PG | 运营员工 TOTP 因子复用 0105 auth_factor 并补员工因子 PG 仓储（M1）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | infra | P0 |  |  |  | TR-000381 | CP-000387 |
| OPS-STAFF-IDENTITY-PG | 运营台登录接真实员工身份：UUID staffId、STAFF_ROLES 角色与本人 TOTP 核验（UI-OP-00）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 | OPS-STAFF-AUTH-FACTOR-PG |  |  | TR-000382 | CP-000387 |
| OPS-TENANT-360-READ-PG | 平台运营台：租户目录零隐私检索与带必填巡检理由审计留痕的租户 360 五维只读巡检工作台（UI-OP-04 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I1 |  | TR-000383 | CP-000387 |
| OPS-TENANT-OFFBOARD-WORKFLOW | 平台运营台：停用租户五子系统删除联动、法律保全互斥硬拦截与只读数据保留策略专页（P1）（主线已合入交付（commit 385745d98）） | feature | P1 |  | I5 |  | TR-001494 | CP-000388 |
| OPS-UI-RETRY-STATE | 运营台错误面板原路重试不再直接判为空态（主线已合入交付（commit a5c9f466e）） | fix | P1 | FRZ-09 | I1 |  | TR-001495 | CP-000388 |
| OPS-UI-TRISTATE | 补齐平台运营台核心页面外壳与加载/空/出错三态（主线已合入交付（commit 50e4e6362）） | feature | P1 | FRZ-09 |  |  | TR-001496 | CP-000388 |
| OPS-WALLET-ADJUST-METERING | 平台运营台：钱包人工调账、冲正、补偿额度与每日计量对账工作台（UI-OP-13 / O13·O22·O37·O38）（主线已合入交付（commit 61e353a9b）） | feature | P1 |  | I1 |  | TR-001497 | CP-000388 |
| PKG-01 | 纯后端第一批：packages/industry-packs（B6）与 packages/guards（H5/F3/C6 确定性守卫与闸门） | infra | P0 | FRZ-05 |  |  | TR-000058、TR-000059 | CP-000034 |
| PKG-02 | 纯后端第二批：packages/ai-gateway（H1 路由/脱敏/计量）与 packages/workflows（H2/H6 幂等工作流与授权） | infra | P0 | FRZ-05 |  |  | TR-000060、TR-000061 | CP-000034 |
| PKG-03 | 纯后端第三批：packages/adapters（FRZ-06/J5 外部系统适配器契约与 local 档位 builtin/sandbox 实现） | infra | P0 | FRZ-05 |  |  | TR-000062、TR-000063 | CP-000034 |
| PKG-04 | 纯后端第四批：packages/tenancy（A1/A2/A4/CH-5 身份、成员权限、KYB 信任分级与跨系统租户编排） | feature | P0 |  |  |  | TR-000064 | CP-000045 |
| PKG-05 | 纯后端第五批：packages/adapters 预付钱包账本、50并发余额闸、五币种汇率与对账引擎（A5/I4） | feature | P0 |  |  |  | TR-000065 | CP-000045 |
| PKG-06 | 纯后端第六批：packages/ai-gateway 提示词评估防泄漏门禁、90例注入回归与多租户混合检索（H3/H4） | feature | P0 |  |  |  | TR-000066 | CP-000045 |
| PKG-07 | 纯后端第七批：apps/parser（B1 进程内安全解析器、脱宏防炸弹与五源候选事实导入管线） | feature | P0 |  |  |  | TR-000067 | CP-000059 |
| PKG-08 | 纯后端第八批：packages/catalog-facts（B2/B3/B4/B5/B7 事实账本人类确认铁律、证书到期撤下、PIM与术语记忆） | feature | P0 |  |  |  | TR-000068 | CP-000059 |
| PKG-09 | 纯后端第九批：packages/site-engine（C2/C4/C5/C7/C8/C9/C10 边缘路由Cookie隔离、防仿冒域名、JSON-LD与受限改站） | feature | P0 |  |  |  | TR-000069 | CP-000059 |
| PKG-10 | 纯后端第十批：packages/crm-inquiries（A6/D1..D5 通知降级、询盘反垃圾与可靠投递、收件箱分配、回复助手与AI客服） | feature | P0 |  |  |  | TR-000071 | CP-000059 |
| PKG-11 | 纯后端第十一批：packages/trade-payments（E1..E4 人工必审报价单、防诈骗改户冷静期、里程碑收款、乱序对账与拒付争议） | feature | P0 |  |  |  | TR-000072 | CP-000059 |
| PKG-12 | 纯后端第十二批：packages/growth-ops（F1..G4/I1..I6 社媒计划、无Cookie统计归因、SHA-256哈希链审计、风控冻结与SLO探针） | feature | P0 |  |  |  | TR-000070 | CP-000059 |
| PKG-13 | 纯后端第十三批：packages/orchestration（A3 自助开通向导、A7 一键诊断与帮助支持、H7 经营助手 RBAC/确认卡及 CH-1..CH-7 七条主链路端到端真实联调） | feature | P0 |  |  |  | TR-000073、TR-000074 | CP-000064 |
| PKG-14 | 纯后端第十四批：apps/storefront-worker（C7/D1/D5/G1/E1/E3 买家站点边缘 Worker、/_api/* REST 网关与外部 Webhook 验签入口） | feature | P0 |  |  |  | TR-000076 | CP-000078 |
| PKG-15 | 纯后端第十五批：packages/api-server（后台与运营台过程路由器、强制权限声明守卫、会话租户绑定、VIEWER 脱敏与标准 HTTP 错误映射） | feature | P0 |  |  |  | TR-000077 | CP-000078 |
| PKG-16 | 第十六批：apps/renderer（C1 完整 40 区块与行业各 3 套差异化主题 + C7 服务端静态快照/搜索索引编译与 Core Web Vitals 预算审计） | feature | P0 |  |  |  | TR-000078 | CP-000078 |
| PKG-17 | 纯后端第十七批：packages/oss-governance 与 infra/selfhosted（J5/FRZ-07 九系统摘要锁定、出网白名单、密钥隔离、排除 enterprise 与 CycloneDX SBOM） | infra | P0 |  |  |  | TR-000075 | CP-000078 |
| PKG-18 | 纯后端第十八批：packages/db-repositories（基于 @platform/db PGlite/Bridge 双引擎与 RLS 0001..0006 的真实 SQL 持久化仓储桥接） | feature | P0 |  |  |  | TR-000081 | CP-000089 |
| PKG-19 | 纯后端第十九批：packages/scheduler（八大后台定时巡检守护引擎：租约互斥锁、单任务死信隔离与全链路自动巡检） | feature | P0 |  |  |  | TR-000080 | CP-000089 |
| PKG-20 | 纯后端第二十批：packages/webhooks-and-channels（R-057 脱敏 suppression_list 守卫、发信投诉率熔断与社媒/入站会话回调验签） | feature | P0 |  |  |  | TR-000079 | CP-000089 |
| PKG-21 | 纯后端第二十一批：packages/launch-readiness 与 launch-check.mjs（方案 §8.4 上线前九项检查一键实测核验与 20 家合成种子商户评估） | infra | P0 |  |  |  | TR-000082 | CP-000089 |
| PKG-22 | 纯后端第二十二批：packages/editor-engine（C3 无头可视化编辑器状态机、排他编辑锁、事实防直改、撤销重做、7天预览与 R-111/R-112 裁定） | feature | P0 |  |  |  | TR-000084 | CP-000102 |
| PKG-23 | 纯后端第二十三批：packages/marketing-funnel（I7 官网自举中英双语 SiteSpec 编译核验、I7-04 注册获客漏斗与租户可移植导出包） | feature | P0 |  |  |  | TR-000083 | CP-000102 |
| PKG-24 | 纯后端第二十四批：packages/migration-auditor（FRZ-04 64份数据库迁移只读静态审计器：表登记、RLS、追加表权限与前置条件核验） | infra | P0 |  |  |  | TR-000086 | CP-000102 |
| PKG-25 | 纯后端第二十五批：packages/local-server（零端口多主机 Web Fetch 全栈联调集群：Admin/Ops/WWW/Storefront/Webhooks/Scheduler 闭环） | feature | P0 |  |  |  | TR-000085 | CP-000102 |
| PKG-26 | 纯后端第二十六批：packages/storage-and-media（ARCHITECTURE §5.7 租户隔离对象存储、预签名上传下载、R-061 10GB配额、EXIF脱敏、C2PA清单与缓存队列键守卫） | infra | P0 |  |  |  | TR-000087 | CP-000116 |
| PKG-27 | 纯后端第二十七批：packages/rpc-client（全业务域 35+ 过程扩展挂载与供 FRZ-09 前端零样板调用的类型安全 Admin/Ops RPC 客户端 SDK） | feature | P0 |  |  |  | TR-000088 | CP-000116 |
| PKG-28 | 纯后端第二十八批：packages/transactional-docs（E1 可打印形式发票与报价单防XSS语义表格渲染、中英双语后台通知与 15 语种买家回执模板） | feature | P0 |  |  |  | TR-000089 | CP-000116 |
| PKG-29 | 纯后端第二十九批：packages/perf-and-chaos（ARCHITECTURE §5.8 九系统跨租户隔离与 R-053 墓碑状态机、100并发钱包/编辑器竞态、乱序回调混沌与 PGlite 会话泄漏压测） | infra | P0 |  |  |  | TR-000090 | CP-000116 |
| PKG-30 | 纯后端第三十批：catalog-facts 扩展（B3 企业品牌档案全集、B4 三级分类/装柜/价格策略/完整度/规格书/版本历史、B5 多尺寸裁剪/场景一致性/引用删保护） | feature | P0 |  |  |  | TR-000093 | CP-000123 |
| PKG-31 | 纯后端第三十一批：renderer 与 site-engine 扩展（C5-03 hreflang、C9-01 OG卡片、C10-02 同意前零加载横幅、C6-12 增量构建、C6-07/09/11 冒烟自愈回滚与 C2 AI 建站规划器） | feature | P0 |  |  |  | TR-000091 | CP-000123 |
| PKG-32 | 纯后端第三十二批：crm-inquiries 扩展（A6 14类事件六渠道免打扰与15分钟一次性签名链接、D2 内部协作、D3 双语对照/线程归并/WA24h窗/跟进、D4 分级黑名单与买家PII级联擦除） | feature | P0 |  |  |  | TR-000094 | CP-000123 |
| PKG-33 | 纯后端第三十三批：growth-ops 与 workflows 扩展（F2 四周滚动日历14天不重样与30%促销上限、G1-G4 每日盐UV/七步漏斗/双轨归因/行动周报、H2 W1-W15 全量注册、H6 晋升守卫与 I4/I6 毛利告警分级） | feature | P0 |  |  |  | TR-000092 | CP-000123 |
| PKG-34 | 纯后端第三十四批：db-repositories 真库扩展（在 PGlite/Bridge + FORCE RLS 上跑通其余 20 张基线业务表：协议/企业品牌/目录素材/域名邮箱/通知/向导/工作流审批/模型策略触发器/计量订阅） | feature | P0 |  |  |  | TR-000098 | CP-000134 |
| PKG-35 | 纯后端第三十五批：tenancy 安全与计费治理扩展（A1-04/06/08/09/10/15 地区信号、RFC6238 TOTP 2FA、10个恢复码+72h申诉、协议重签、邀请码、短信OTP；A5-04/07/19 提前30天价目表、自动充值熔断与税务发票） | feature | P0 |  |  |  | TR-000097 | CP-000134 |
| PKG-36 | 纯后端第三十六批：ai-gateway + parser + site-engine 扩展（H1-12/17/19/22/24 超时流式、错峰Batch、境内同意台账与新模型三步准入；B1-07/12 异步OCR状态机；C4-05 多页补丁回退、C8-07/09/13 域名健康与SPF/DKIM、B7-05 词条反向联动） | feature | P0 |  |  |  | TR-000096 | CP-000134 |
| PKG-37 | 纯后端第三十七批：growth-ops 扩展与五份安全响应手册（F1/F4 四比例卡片排版/多图轮播/15-30s视频清单与正版音乐守卫；G2/G3/G4 流失诊断与社媒回写；I1/I2/I5/I6/J5 运营台360全景、FeatureFlag、侵权反通知、数据地图、泄露倒计时、security.txt、季度复查与5份Runbooks） | feature | P0 |  |  |  | TR-000095 | CP-000134 |
| QUOTE-PAY-AC-AFTER-STATES | 买家售后段：订单进度 12 态模板、五阶段里程碑与脱敏运单、无损退款与确认单 PDF、争议隐私剥离与尾款四态（UI-PAY-04）（主线已合入交付（commit aa515ebfb）） | feature | P1 | QUOTE-PAY-AC-OUTCOME-STATES | E4 |  | TR-001499 | CP-000388 |
| QUOTE-PAY-AC-CHECKOUT-STATES | 买家付款段：托管跳付离站确认、防诈收款核验三态、水单预览与失败保留附言、外部白名单链接守卫（UI-PAY-02）（主线已合入交付（commit 29b60eaa6）） | feature | P1 |  | E3 |  | TR-001500 | CP-000388 |
| QUOTE-PAY-AC-OUTCOME-STATES | 买家结果与链接失效段：7 态结果模板、processing 无障碍轮询不自动跳转、收据 PDF 下载与三失效态隐私防重付守卫（UI-PAY-03）（主线已合入交付（commit 0a6d61779）） | feature | P1 |  | E3 |  | TR-001498 | CP-000388 |
| QUOTE-PAY-AC-QUOTE-STATES | 买家报价段：报价/接受/修订/历史取代/过期与撤回隐私保护/样品单/A4打印多状态模板（UI-PAY-01）（主线已合入交付（commit 40295d4cb）） | feature | P1 |  | E1 |  | TR-001501 | CP-000388 |
| REFERRAL-ADMIN-UI | 商户后台：我的推荐码、分享链接与返利收益（主线已合入交付（commit 157dce22d）） | feature | P1 | REFERRAL-SHARE-ACCRUAL | I7 |  | TR-001505 | CP-000388 |
| REFERRAL-DB | 迁移 1015：推荐码、推荐关系、返利比例历史、计提、发放与钱包 REFERRAL_CREDIT 分录（主线已合入交付（commit d1db5f78c）） | feature | P1 | REFERRAL-SPEC | I7 |  | TR-001503 | CP-000388 |
| REFERRAL-OPS-CONFIG | 运营台：返利比例配置（带生效时间与原因）与推荐关系、收益列表（主线已合入交付（commit a53a771fd）） | feature | P1 | REFERRAL-SHARE-ACCRUAL | I1 |  | TR-001506 | CP-000388 |
| REFERRAL-SHARE-ACCRUAL | 推荐返利仓储：注册绑定、按实际消耗计提与冲回、发放入推荐人钱包、商户与运营读模型（主线已合入交付（commit 93eeb93c7）） | feature | P1 | REFERRAL-DB | I7 |  | TR-001504 | CP-000388 |
| REFERRAL-SIGNUP-OPEN | 注册开通接入推荐码绑定（注册不再需要邀请码，推荐码选填）（主线已合入交付（commit a13e00045）） | feature | P1 | REFERRAL-SHARE-ACCRUAL | A1 |  | TR-001507 | CP-000388 |
| REFERRAL-SPEC | 开放注册与商户推荐返利：规格、ADR-0009 与裁定 R-145 ~ R-153（所有者 2026-12-18 决定）（主线已合入交付（commit a967eaf6c）） | module | P1 |  | I7 |  | TR-001502 | CP-000388 |
| RENDERER-BUYER-RTL-THEME-QA | 买家站多行业模板、阿拉伯语 RTL 镜像排版与主题对比度全链路视觉回归锁测（P1）（主线已合入交付（commit 5a25a6e05）） | feature | P1 |  | C1 |  | TR-001508 | CP-000388 |
| RENDERER-VISUAL-RTL-PLAYWRIGHT | 买家模板全主题/RTL/双视口 Playwright 视觉与触控目标审计修复（主线已合入交付（commit 3fef34e21）） | feature | P1 | C1-BLK2、C1-MOTION-LAYER | C1 |  | TR-001509 | CP-000388 |
| SEC-B017-PROD-PROFILE-FAIL-CLOSED | 全入口 NODE_ENV=production 未显式设置 APP_PROFILE 失败关闭启动守卫（B-017 / P1）（主线已合入交付（commit bbda38cbd）） | fix | P1 |  | J4 |  | TR-001510 | CP-000388 |
| SEC-CSP-HEADERS | 为 admin、www、ops 三个 Next 应用补齐 Content-Security-Policy 响应头（主线已合入交付（commit df1a1e40c）） | feature | P2 |  |  |  | TR-001511 | CP-000388 |
| SEO-PAGE-META-PERSIST | 商户后台：逐页多语标题与描述服务端持久化、站点级标题模板与未核实声明搜索摘要守卫专页（P1）（主线已合入交付（commit 8b6fa3e6b）） | feature | P1 |  | C9 |  | TR-001512 | CP-000388 |
| SEO-REDIRECT-PERSIST | 站点 301 重定向规则服务端读写持久化、成环双向阻断、失败保稿重试与只读结构化数据规则专页（主线已合入交付（commit 79744b0f0）） | feature | P1 |  | C9 |  | TR-001513 | CP-000388 |
| SITE-DELIVERY-SCHEDULE-UI | 站点交付 D08 定时发布排期工作台叠加集成至 /site/releases（主线已合入交付（commit 2f1e04db3）） | feature | P1 | LAUNCH-P0-ADMIN-CORE-WIRING、UX-FIX-NAV-CLEANUP-P1P2 | C6 |  | TR-001514 | CP-000388 |
| SITE-DOMAIN-TLS-ROLLBACK-PG | 站点自定义域名绑定校验与历史版本一键原子静态路由回滚（P1）（主线已合入交付（commit e359e2fea）） | feature | P1 |  | C6 |  | TR-001515 | CP-000388 |
| TPL-T01-LIGHTING-8P | 买家站 T01 灯饰 8 页三语内置模板与 DL-12 型号询盘上下文（UI-BY-07a / P1）（主线已合入交付（commit 5fd7c25ce）） | feature | P1 |  | C1 |  | TR-001516 | CP-000388 |
| TPL-T02-APPLIANCE-8P | 买家站 T02 小家电 8 页三语内置模板与条款预览（UI-BY-07b / P1）（主线已合入交付（commit eb575c515）） | feature | P1 |  | C1 |  | TR-001517 | CP-000388 |
| TXDOC-RECEIPT-REFUND-ZHTW | 交易单据扩展：RC- 付款收据、RF- 退款确认单与 en/zh-CN/zh-TW 三语繁简可打印渲染器（P1）（主线已合入交付（commit 42392f037）） | feature | P1 |  | E1 |  | TR-001518 | CP-000388 |
| UX-FIX-LOGIN-PRODUCTS-QUOTES | 修复 /login 原型按钮与 /products /quotes 主入口假控件（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-04 |  |  | TR-000384 | CP-000387 |
| UX-FIX-NAV-CLEANUP-P1P2 | 修复主导航空壳、演示态 403、内部编号外泄与移动端触控体验（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | fix | P0 | FRZ-04 |  |  | TR-000385 | CP-000387 |
| WWW-DRAWER-BREAKPOINT | 官网窄屏导航切到桌面断点时关闭原生抽屉并释放模态（主线已合入交付（commit b4c02d036）） | fix | P1 | FRZ-09 | I7 |  | TR-001519 | CP-000388 |
| WWW-FULL-PAGES-SLICE | 平台官网完整多页切片（/features /pricing /rates /cases /templates /help /status）（主线已合入交付（commit 94e6c980c）） | feature | P1 | FRZ-04 | I7 |  | TR-001520 | CP-000388 |
| WWW-HOME-REDESIGN | 官网首页改版：真实买家站截图、免费注册入口、精简顶栏与信任分区（所有者 2026-12-18）（主线已合入交付（commit e067d85d7）） | feature | P1 |  | I7 |  | TR-001521 | CP-000388 |
| WWW-JOIN-OPEN-SIGNUP | 官网 /join：不再要求邀请码，推荐码选填，支持 ?ref=CODE 预填（主线已合入交付（commit f8e34fe06）） | feature | P1 | REFERRAL-SPEC | I7 |  | TR-001522 | CP-000388 |
| WWW-JOIN-PRECHECK-STATE | 官网开户表单编辑时撤销已过时的本地格式反馈（主线已合入交付（commit 0469542c2）） | fix | P1 | FRZ-09 | I7 |  | TR-001523 | CP-000388 |
| WWW-LAUNCH-POLISH | 官网（apps/www）上线前体验打磨、RFC 9116 security.txt 与 Playwright 双视口验收（主线已合入交付（commit 18b6353b9）） | feature | P1 | WWW-FULL-PAGES-SLICE、WWW-W08-ACTION-LEGAL | I7 |  | TR-001525 | CP-000388 |
| WWW-MARKETING-SIGNUP-PLANS-UI | 营销官网 apps/www 套餐对比、透明费率、案例与入驻向导平滑交接闭环（UI-WW-01/02/04 / P1）（主线已合入交付（commit bcc86ebcd）） | feature | P1 |  | I7 |  | TR-001526 | CP-000388 |
| WWW-SIGNUP-INVITE-WIRE | 平台官网：开户邀请码服务端四态核验、Turnstile 人机门禁与一次性 Handoff 令牌交接（UI-AU-05a）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | A1 |  | TR-000386 | CP-000387 |
| WWW-STATUS-404-CODE | 官网未知事件详情真实 HTTP 404 路由边界与组件 Tokens v2 色值变量收口（P1）（主线已合入交付（commit 212cc65af）） | fix | P1 |  | I7 |  | TR-001527 | CP-000388 |
| WWW-STATUS-INCIDENTS | 官网 /status 公开状态页历史演练/维护公告列表与 /status/incidents/[id] 时间线详情页（主线已合入交付（commit a378bd246）） | feature | P1 |  | I7 |  | TR-001528 | CP-000388 |
| WWW-TEMPLATE-JOIN-INDUSTRY-PREFILL | 官网模板详情跳到注册时保留行业预填（主线已合入交付（commit 811b16481）） | fix | P2 |  | I7 |  | TR-001529 | CP-000388 |
| WWW-TEMPLATES-HELP-DETAIL-UI | 官网动态行业模板详情页（/templates/[slug]）与独立帮助指南详情页（/help/[slug]）（UI-WW-04 / P1）（主线已合入交付（commit 71e8cfda0）） | feature | P1 |  | I7 |  | TR-001530 | CP-000388 |
| WWW-UI-HERO-FUNNEL | 补齐平台官网 W01 首屏与邀请码开户/登录注册漏斗（主线已合入交付（commit 64f4aef15）） | feature | P1 | FRZ-09 |  |  | TR-001531 | CP-000388 |
| WWW-W08-ACTION-LEGAL | 官网 W08 签名短链确认页与 F01 法律文档页（apps/www）（主线已合入交付（commit 8b5dde6ba）） | feature | P1 | FRZ-09 | I7 |  | TR-001524 | CP-000388 |
| WWW-W08-ACTION-ROUTE-RENDER | 修复官网 W08 确认页的 Next.js 服务端渲染边界（主线已合入交付（commit e0ce29035）） | fix | P1 |  | I7 |  | TR-001532 | CP-000388 |
| WWW-W08-TOKEN-CONSUME | W08 签名短链接真实 HMAC 令牌校验、GET 只验不消费与 POST 一次性执行回执（UI-WW-01 / P0）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  | I7 |  | TR-000387 | CP-000387 |
| XR-A6-13 | 独立交叉评审 A6-13（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | A6-13 | A6 |  | TR-001809 | CP-000389 |
| XR-A6-D1-MERCHANT-NOTIFICATION-RECEIPT | 独立交叉评审 A6-D1-MERCHANT-NOTIFICATION-RECEIPT（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | A6-D1-MERCHANT-NOTIFICATION-RECEIPT | A6 |  | TR-001810 | CP-000389 |
| XR-A6-DIGEST-ROUTING-ISOLATION-QA | 独立交叉评审 A6-DIGEST-ROUTING-ISOLATION-QA（实现 codex-dot1 → 评审 gemini-agy4）：同成员双租户静默退订与推送降级汇总隔离（XR 评审报告已合入 main（docs/engineering/reviews/A6-DIGEST-ROUTING-ISOLATION-QA-cross-review.md）） | review | P1 |  | A6 |  | TR-001533 | CP-000388 |
| XR-A6-INBOX-MARK-READ | 独立交叉评审 A6-INBOX-MARK-READ（XR 评审报告已合入 main（docs/engineering/reviews/A6-INBOX-MARK-READ-cross-review.md）） | review | P1 |  | A6 |  | TR-001534 | CP-000388 |
| XR-A6-INQUIRY-ESCALATION-THRESHOLDS-PG | 独立交叉评审：询盘提醒与升级时限（实现分支 agent/xyz-a6-inquiry-escalation-thresholds）（XR 评审报告已合入 main（docs/engineering/reviews/A6-INQUIRY-ESCALATION-THRESHOLDS-PG-cross-review.md）） | review | P2 | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | A6 |  | TR-001535 | CP-000388 |
| XR-A7-OWN-TICKET-LIST-READ-PG | 独立交叉评审 A7-OWN-TICKET-LIST-READ-PG（实现 gemini-agy1 → 评审 gemini-agy6）：GET /api/support/tickets 本人普通工单列表（XR 评审报告已合入 main（docs/engineering/reviews/A7-OWN-TICKET-LIST-READ-PG-cross-review.md）） | review | P1 |  | A7 |  | TR-001536 | CP-000388 |
| XR-A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX | 独立交叉评审 A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | A7 |  | TR-001811 | CP-000389 |
| XR-A7-TICKET-SCREENSHOT-PG | 独立交叉评审 A7-TICKET-SCREENSHOT-PG（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 | A7-TICKET-SCREENSHOT-PG | A7 |  | TR-001870 | CP-000390 |
| XR-ADM-ADMIN-PLAYWRIGHT-AUDIT | 独立交叉评审 ADM-ADMIN-PLAYWRIGHT-AUDIT（PR #1239）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | ADM |  | TR-001812 | CP-000389 |
| XR-ADM-AI-CONSENT | 独立交叉评审 ADM-AI-CONSENT（PR #1324）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | H1 |  | TR-001871 | CP-000390 |
| XR-ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT | 独立交叉评审 ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT-cross-review.md）） | review | P1 |  | ADM |  | TR-001537 | CP-000388 |
| XR-ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY | 独立交叉评审 ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY（实现 gemini-swarm → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY-cross-review.md）） | review | P1 |  | I5 |  | TR-001538 | CP-000388 |
| XR-ADM-AI-ROUTING-PREFS | 独立交叉评审 ADM-AI-ROUTING-PREFS（PR #1405）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AI-ROUTING-PREFS-cross-review.md）） | review | P1 |  | H1 |  | TR-001539 | CP-000388 |
| XR-ADM-ANALYTICS-OVERVIEW-LIVE | 独立交叉评审 ADM-ANALYTICS-OVERVIEW-LIVE（PR #1322）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | G1 |  | TR-001813 | CP-000389 |
| XR-ADM-ANALYTICS-WEEKLY-UI | 独立交叉评审 ADM-ANALYTICS-WEEKLY-UI（PR #1302）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | G4 |  | TR-001814 | CP-000389 |
| XR-ADM-ASSET-UPLOAD-LIVE | 独立交叉评审 ADM-ASSET-UPLOAD-LIVE（PR #1402）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ASSET-UPLOAD-LIVE-cross-review.md）） | review | P1 |  | B5 |  | TR-001540 | CP-000388 |
| XR-ADM-ASSETS-STORAGE-LIVE | 独立交叉评审 ADM-ASSETS-STORAGE-LIVE（PR #1299）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | B5 |  | TR-001815 | CP-000389 |
| XR-ADM-AUDIT-LOG-UI | 独立交叉评审 ADM-AUDIT-LOG-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AUDIT-LOG-UI-cross-review.md）） | review | P1 |  | ADM |  | TR-001541 | CP-000388 |
| XR-ADM-AUTOMATION-APPROVALS-UI | 独立交叉评审 ADM-AUTOMATION-APPROVALS-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AUTOMATION-APPROVALS-UI-cross-review.md）） | review | P1 |  | G1 |  | TR-001542 | CP-000388 |
| XR-ADM-AUTOMATION-GRANTS | 独立交叉评审 ADM-AUTOMATION-GRANTS（PR #1401）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AUTOMATION-GRANTS-cross-review.md）） | review | P1 |  | H6 |  | TR-001543 | CP-000388 |
| XR-ADM-AUTOMATION-KILL-SWITCH | 独立交叉评审 ADM-AUTOMATION-KILL-SWITCH（PR #1409）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AUTOMATION-KILL-SWITCH-cross-review.md）） | review | P1 |  | H6 |  | TR-001544 | CP-000388 |
| XR-ADM-AUTOMATION-KILL-SWITCH-UI | 独立交叉评审 ADM-AUTOMATION-KILL-SWITCH-UI（PR #1258）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | H6 |  | TR-001909 | CP-000394 |
| XR-ADM-AUTOMATION-PAUSE-API | 独立交叉评审 ADM-AUTOMATION-PAUSE-API（实现 gemini-agy2 → 评审 gemini-agy4）：自动化一键暂停读写接口 GET/PUT /api/automation/pause（XR 评审报告已合入 main（docs/engineering/reviews/ADM-AUTOMATION-PAUSE-API-cross-review.md）） | review | P1 |  | H6 |  | TR-001545 | CP-000388 |
| XR-ADM-BUTTON-SM-TOUCH-TARGET | 独立交叉评审 ADM-BUTTON-SM-TOUCH-TARGET（实现 gemini-agy2 → 评审 gemini-agy6）：后台共享按钮与交互控件补齐 >= 44px 触控目标（XR 评审报告已合入 main（docs/engineering/reviews/ADM-BUTTON-SM-TOUCH-TARGET-cross-review.md）） | review | P1 |  | I3 |  | TR-001546 | CP-000388 |
| XR-ADM-COMMAND-PALETTE-WORKBENCH | 独立交叉评审 ADM-COMMAND-PALETTE-WORKBENCH（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-COMMAND-PALETTE-WORKBENCH-cross-review.md）） | review | P1 |  | I3 |  | TR-001547 | CP-000388 |
| XR-ADM-COMPANY-STORY-TRADETERMS-UI | 独立交叉评审 ADM-COMPANY-STORY-TRADETERMS-UI（PR #1307）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B3 |  | TR-001872 | CP-000390 |
| XR-ADM-CONTENT-F04-MOUNT | 独立交叉评审 ADM-CONTENT-F04-MOUNT（PR #1249）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | D3 |  | TR-001915 | CP-000395 |
| XR-ADM-COST-CAP-DIALOG | 独立交叉评审 ADM-COST-CAP-DIALOG（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-COST-CAP-DIALOG-cross-review.md）） | review | P1 |  | ADM |  | TR-001548 | CP-000388 |
| XR-ADM-CRM-CONTACTS-LIVE | 独立交叉评审 ADM-CRM-CONTACTS-LIVE（PR #1415）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-CRM-CONTACTS-LIVE-cross-review.md）） | review | P1 |  | D3 |  | TR-001549 | CP-000388 |
| XR-ADM-CRM-IMPORT-PREVIEW | 独立交叉评审 ADM-CRM-IMPORT-PREVIEW（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-CRM-IMPORT-PREVIEW-cross-review.md）） | review | P1 |  | ADM |  | TR-001550 | CP-000388 |
| XR-ADM-CUSTOMERS-CRM-LIVE | 独立交叉评审 ADM-CUSTOMERS-CRM-LIVE（PR #1300）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | D4 |  | TR-001873 | CP-000390 |
| XR-ADM-DELIVERY-RECEIPTS | 独立交叉评审 ADM-DELIVERY-RECEIPTS（PR #1279）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C6 |  | TR-001899 | CP-000392 |
| XR-ADM-DEVICES-PASSKEYS-UI | 独立交叉评审 ADM-DEVICES-PASSKEYS-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-DEVICES-PASSKEYS-UI-cross-review.md）） | review | P1 |  | I1 |  | TR-001551 | CP-000388 |
| XR-ADM-DIALOGS-EXPORT-SPAM-PRODUCT | 独立交叉评审 ADM-DIALOGS-EXPORT-SPAM-PRODUCT（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-DIALOGS-EXPORT-SPAM-PRODUCT-cross-review.md）） | review | P1 |  | ADM |  | TR-001552 | CP-000388 |
| XR-ADM-DISPUTE-BANKSLIP | 独立交叉评审 ADM-DISPUTE-BANKSLIP（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-DISPUTE-BANKSLIP-cross-review.md）） | review | P1 |  | ADM |  | TR-001553 | CP-000388 |
| XR-ADM-EDITOR-BLOCK-PROPS-I18N-UI | 独立交叉评审 ADM-EDITOR-BLOCK-PROPS-I18N-UI（PR #1269）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C3 |  | TR-001900 | CP-000392 |
| XR-ADM-EDITOR-FORM-DESIGNER | 独立交叉评审 ADM-EDITOR-FORM-DESIGNER（PR #1423）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-EDITOR-FORM-DESIGNER-cross-review.md）） | review | P1 |  | C3 |  | TR-001554 | CP-000388 |
| XR-ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD | 独立交叉评审 ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD（PR #1211）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P0 |  | C6 |  | TR-001816 | CP-000389 |
| XR-ADM-EDITOR-TOKENS-V2 | 独立交叉评审 ADM-EDITOR-TOKENS-V2（实现 gemini-agy2 → 评审 gemini-agy6）：Puck 编辑器覆盖层与画布样式接入 Tokens v2（XR 评审报告已合入 main（docs/engineering/reviews/ADM-EDITOR-TOKENS-V2-cross-review.md）） | review | P1 |  | C3 |  | TR-001555 | CP-000388 |
| XR-ADM-EDITOR-UNSAVED-LEAVE-GUARD | 独立交叉评审 ADM-EDITOR-UNSAVED-LEAVE-GUARD（PR #1260）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C3 |  | TR-001905 | CP-000393 |
| XR-ADM-FACT-REVIEW-QUEUE-UI | 独立交叉评审 ADM-FACT-REVIEW-QUEUE-UI（PR #1248）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B2 |  | TR-001919 | CP-000396 |
| XR-ADM-FACT-SOURCE-ADJUDICATE | 独立交叉评审 ADM-FACT-SOURCE-ADJUDICATE（PR #1326）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | B2 |  | TR-001817 | CP-000389 |
| XR-ADM-FACTS-INTAKE-PARSE | 独立交叉评审 ADM-FACTS-INTAKE-PARSE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-FACTS-INTAKE-PARSE-cross-review.md）） | review | P1 |  | B2 |  | TR-001556 | CP-000388 |
| XR-ADM-FINANCE-RECON-EXPORTS | 独立交叉评审 ADM-FINANCE-RECON-EXPORTS（PR #1425）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-FINANCE-RECON-EXPORTS-cross-review.md）） | review | P1 |  | D4 |  | TR-001557 | CP-000388 |
| XR-ADM-GLOBAL-OVERLAYS-CMDK | 独立交叉评审 ADM-GLOBAL-OVERLAYS-CMDK（PR #1250）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B1 |  | TR-001916 | CP-000395 |
| XR-ADM-GLOSSARY-PARSEJOBS-UI | 独立交叉评审 ADM-GLOSSARY-PARSEJOBS-UI（PR #1313）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B7 |  | TR-001874 | CP-000390 |
| XR-ADM-HELP-CHANGELOG-SUPPORT-UI | 独立交叉评审 ADM-HELP-CHANGELOG-SUPPORT-UI（PR #1314）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | A7 |  | TR-001818 | CP-000389 |
| XR-ADM-HELP-DRAWER-TICKETS | 独立交叉评审 ADM-HELP-DRAWER-TICKETS（PR #1289）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | A7 |  | TR-001893 | CP-000391 |
| XR-ADM-HOME-SUMMARY-API | 独立交叉评审 ADM-HOME-SUMMARY-API（实现 gemini-agy2 → 评审 gemini-agy4）：商户首页经营概览汇总接口 GET /api/merchant/home/summary（XR 评审报告已合入 main（docs/engineering/reviews/ADM-HOME-SUMMARY-API-cross-review.md）） | review | P1 |  | ADM |  | TR-001558 | CP-000388 |
| XR-ADM-HOME-SUMMARY-COUNTS | 独立交叉评审 ADM-HOME-SUMMARY-COUNTS（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-HOME-SUMMARY-COUNTS-cross-review.md）） | review | P1 |  | I3 |  | TR-001559 | CP-000388 |
| XR-ADM-INQ-QUARANTINE-SOURCE-GUARD | 独立交叉评审 ADM-INQ-QUARANTINE-SOURCE-GUARD（XR 评审报告已合入 main（docs/engineering/reviews/ADM-INQ-QUARANTINE-SOURCE-GUARD-cross-review.md）） | review | P1 |  | D2 |  | TR-001560 | CP-000388 |
| XR-ADM-INQ-RULES | 独立交叉评审 ADM-INQ-RULES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-INQ-RULES-cross-review.md）） | review | P1 |  | ADM |  | TR-001561 | CP-000388 |
| XR-ADM-INQ-STUDIO-STATES | 独立交叉评审 ADM-INQ-STUDIO-STATES（PR #1393）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | D3 |  | TR-000388 | CP-000387 |
| XR-ADM-INQUIRY-CATALOG-ACTIONS-WIRE | 独立交叉评审 ADM-INQUIRY-CATALOG-ACTIONS-WIRE（PR #1272）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-INQUIRY-CATALOG-ACTIONS-WIRE-cross-review.md）） | review | P0 |  | D2 |  | TR-001562 | CP-000388 |
| XR-ADM-KYB-CASE-SCREENS | 独立交叉评审 ADM-KYB-CASE-SCREENS（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-KYB-CASE-SCREENS-cross-review.md）） | review | P1 |  | ADM |  | TR-001563 | CP-000388 |
| XR-ADM-KYB-SUBMIT-PAGE | 独立交叉评审 ADM-KYB-SUBMIT-PAGE（PR #1295）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | A4 |  | TR-001875 | CP-000390 |
| XR-ADM-LOGIN-FACTOR-RECOVERY | 独立交叉评审 ADM-LOGIN-FACTOR-RECOVERY（PR #1383）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000389 | CP-000387 |
| XR-ADM-LOGIN-LIMITED-TIMEOUT | 独立交叉评审 ADM-LOGIN-LIMITED-TIMEOUT（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-LOGIN-LIMITED-TIMEOUT-cross-review.md）） | review | P1 |  | ADM |  | TR-001564 | CP-000388 |
| XR-ADM-MEMBER-OFFBOARD-UI | 独立交叉评审 ADM-MEMBER-OFFBOARD-UI（PR #1403）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MEMBER-OFFBOARD-UI-cross-review.md）） | review | P1 |  | A2 |  | TR-001565 | CP-000388 |
| XR-ADM-MEMBERS-INVITE-UI | 独立交叉评审 ADM-MEMBERS-INVITE-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MEMBERS-INVITE-UI-cross-review.md）） | review | P1 |  | ADM |  | TR-001566 | CP-000388 |
| XR-ADM-MKT | 独立交叉评审 ADM-MKT（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | ADM-MKT | A1 |  | TR-001819 | CP-000389 |
| XR-ADM-MOBILE-ANALYTICS-WIRE | 独立交叉评审 ADM-MOBILE-ANALYTICS-WIRE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MOBILE-ANALYTICS-WIRE-cross-review.md）） | review | P1 |  | ADM |  | TR-001567 | CP-000388 |
| XR-ADM-MOBILE-APPROVAL-AUTH-LOOP | 独立交叉评审 ADM-MOBILE-APPROVAL-AUTH-LOOP（PR #1274）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MOBILE-APPROVAL-AUTH-LOOP-cross-review.md）） | review | P0 |  | I3 |  | TR-001568 | CP-000388 |
| XR-ADM-MOBILE-BOTTOM-SHEETS | 独立交叉评审 ADM-MOBILE-BOTTOM-SHEETS（PR #1256）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C5 |  | TR-001910 | CP-000394 |
| XR-ADM-MOBILE-HOME-WIRE | 独立交叉评审 ADM-MOBILE-HOME-WIRE（PR #1244）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MOBILE-HOME-WIRE-cross-review.md）） | review | P0 |  | I3 |  | TR-001569 | CP-000388 |
| XR-ADM-MOBILE-INQUIRY-DETAIL | 独立交叉评审 ADM-MOBILE-INQUIRY-DETAIL（PR #1243）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MOBILE-INQUIRY-DETAIL-cross-review.md）） | review | P0 |  | D2 |  | TR-001570 | CP-000388 |
| XR-ADM-MOBILE-LISTS-WIRE | 独立交叉评审 ADM-MOBILE-LISTS-WIRE（实现 gemini-agy2 → 评审 gemini-agy4）：商户移动端客户/产品/素材三列网格接真、原生客户交接弹窗与到期跟进工作台（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MOBILE-LISTS-WIRE-cross-review.md）） | review | P1 |  | ADM |  | TR-001571 | CP-000388 |
| XR-ADM-MOBILE-QUOTE-SEND | 独立交叉评审 ADM-MOBILE-QUOTE-SEND（PR #1291）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | E1 |  | TR-001876 | CP-000390 |
| XR-ADM-MOBILE-SHEETS-ONBOARDING-WIRE | 独立交叉评审 ADM-MOBILE-SHEETS-ONBOARDING-WIRE（实现 gemini-agy2 → 评审 gemini-agy4）：手机 /content 入口、OG08/OG09 弹层挂载与向导真库贯通（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MOBILE-SHEETS-ONBOARDING-WIRE-cross-review.md）） | review | P1 |  | ADM |  | TR-001572 | CP-000388 |
| XR-ADM-MODEL-CONSENT-UI | 独立交叉评审 ADM-MODEL-CONSENT-UI（PR #1400）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MODEL-CONSENT-UI-cross-review.md）） | review | P1 |  | H1 |  | TR-001573 | CP-000388 |
| XR-ADM-MODEL-ROUTING-OVERVIEW-UI | 独立交叉评审 ADM-MODEL-ROUTING-OVERVIEW-UI（PR #1323）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | H1 |  | TR-001820 | CP-000389 |
| XR-ADM-MODEL-ROUTING-TASK-EDIT-UI | 独立交叉评审 ADM-MODEL-ROUTING-TASK-EDIT-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-MODEL-ROUTING-TASK-EDIT-UI-cross-review.md）） | review | P1 |  | ADM |  | TR-001574 | CP-000388 |
| XR-ADM-NOTIFICATION-DRAWER | 独立交叉评审 ADM-NOTIFICATION-DRAWER（PR #1290）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | A6 |  | TR-001894 | CP-000391 |
| XR-ADM-NOTIFY-PREFS-EDIT-UI | 独立交叉评审 ADM-NOTIFY-PREFS-EDIT-UI（PR #1253）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | A6 |  | TR-001911 | CP-000394 |
| XR-ADM-NOTIFY-PREFS-MOBILE | 独立交叉评审 ADM-NOTIFY-PREFS-MOBILE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-NOTIFY-PREFS-MOBILE-cross-review.md）） | review | P1 |  | ADM |  | TR-001575 | CP-000388 |
| XR-ADM-NOTIFY-PREFS-PUT-API | 独立交叉评审 ADM-NOTIFY-PREFS-PUT-API（实现 gemini-agy1 → 评审 gemini-agy6）：PUT /api/notifications/preferences/[eventType]（XR 评审报告已合入 main（docs/engineering/reviews/ADM-NOTIFY-PREFS-PUT-API-cross-review.md）） | review | P1 |  | A6 |  | TR-001576 | CP-000388 |
| XR-ADM-ONBOARDING-FACT-SWIPE | 独立交叉评审 ADM-ONBOARDING-FACT-SWIPE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ONBOARDING-FACT-SWIPE-cross-review.md）） | review | P1 |  | ADM |  | TR-001577 | CP-000388 |
| XR-ADM-ONBOARDING-FIRST-FUND | 独立交叉评审 ADM-ONBOARDING-FIRST-FUND（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ONBOARDING-FIRST-FUND-cross-review.md）） | review | P1 |  | ADM |  | TR-001578 | CP-000388 |
| XR-ADM-ONBOARDING-PLAN-ESTIMATE | 独立交叉评审 ADM-ONBOARDING-PLAN-ESTIMATE（PR #1327）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | A3 |  | TR-001821 | CP-000389 |
| XR-ADM-ONBOARDING-PREFLIGHT-DONE | 独立交叉评审 ADM-ONBOARDING-PREFLIGHT-DONE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ONBOARDING-PREFLIGHT-DONE-cross-review.md）） | review | P1 |  | ADM |  | TR-001579 | CP-000388 |
| XR-ADM-ONBOARDING-RESUME-IMPORT | 独立交叉评审 ADM-ONBOARDING-RESUME-IMPORT（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ONBOARDING-RESUME-IMPORT-cross-review.md）） | review | P1 |  | ADM |  | TR-001580 | CP-000388 |
| XR-ADM-ONBOARDING-STYLE-PREVIEW | 独立交叉评审 ADM-ONBOARDING-STYLE-PREVIEW（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ONBOARDING-STYLE-PREVIEW-cross-review.md）） | review | P1 |  | ADM |  | TR-001581 | CP-000388 |
| XR-ADM-ORG-SWITCH-MENU | 独立交叉评审 ADM-ORG-SWITCH-MENU（PR #1387）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ORG-SWITCH-MENU-cross-review.md）） | review | P1 |  | A2 |  | TR-001582 | CP-000388 |
| XR-ADM-OVERLAY-CONFIRM-DIALOG | 独立交叉评审 ADM-OVERLAY-CONFIRM-DIALOG（PR #1242）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-OVERLAY-CONFIRM-DIALOG-cross-review.md）） | review | P0 |  | I3 |  | TR-001583 | CP-000388 |
| XR-ADM-OWNERSHIP-SUPPORT-GRANT | 独立交叉评审 ADM-OWNERSHIP-SUPPORT-GRANT（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-OWNERSHIP-SUPPORT-GRANT-cross-review.md）） | review | P1 |  | ADM |  | TR-001584 | CP-000388 |
| XR-ADM-PARSE-JOB-PROGRESS-UI | 独立交叉评审 ADM-PARSE-JOB-PROGRESS-UI（PR #1251）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B1 |  | TR-001917 | CP-000395 |
| XR-ADM-PAYMENT-REFUND-DIALOGS | 独立交叉评审 ADM-PAYMENT-REFUND-DIALOGS（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-PAYMENT-REFUND-DIALOGS-cross-review.md）） | review | P1 |  | ADM |  | TR-001585 | CP-000388 |
| XR-ADM-PAYMENT-REQUEST-DETAIL | 独立交叉评审 ADM-PAYMENT-REQUEST-DETAIL（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-PAYMENT-REQUEST-DETAIL-cross-review.md）） | review | P1 |  | ADM |  | TR-001586 | CP-000388 |
| XR-ADM-PAYMENTS-LIST-DRAWER-UI | 独立交叉评审 ADM-PAYMENTS-LIST-DRAWER-UI（PR #1288）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-PAYMENTS-LIST-DRAWER-UI-cross-review.md）） | review | P0 |  | E3 |  | TR-001587 | CP-000388 |
| XR-ADM-PRIVACY-DSAR-UI | 独立交叉评审 ADM-PRIVACY-DSAR-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-PRIVACY-DSAR-UI-cross-review.md）） | review | P1 |  | ADM |  | TR-001588 | CP-000388 |
| XR-ADM-PRODUCT-CONTENT-STATES | 独立交叉评审 ADM-PRODUCT-CONTENT-STATES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-PRODUCT-CONTENT-STATES-cross-review.md）） | review | P1 |  | B2 |  | TR-001589 | CP-000388 |
| XR-ADM-PSP-ONBOARDING | 独立交叉评审 ADM-PSP-ONBOARDING（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-PSP-ONBOARDING-cross-review.md）） | review | P1 |  | ADM |  | TR-001590 | CP-000388 |
| XR-ADM-PUSH-DEVICES-ESCALATION-UI | 独立交叉评审 ADM-PUSH-DEVICES-ESCALATION-UI（PR #1308）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | A6 |  | TR-001877 | CP-000390 |
| XR-ADM-QUOTE-EDITOR-STATES | 独立交叉评审 ADM-QUOTE-EDITOR-STATES（PR #1388）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | E1 |  | TR-000390 | CP-000387 |
| XR-ADM-QUOTE-PRICE-SOURCE-GUARD | 独立交叉评审 ADM-QUOTE-PRICE-SOURCE-GUARD（PR #1240）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-QUOTE-PRICE-SOURCE-GUARD-cross-review.md）） | review | P0 |  | E1 |  | TR-001591 | CP-000388 |
| XR-ADM-RECON-REFUNDS | 独立交叉评审 ADM-RECON-REFUNDS（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-RECON-REFUNDS-cross-review.md）） | review | P1 |  | ADM |  | TR-001592 | CP-000388 |
| XR-ADM-RECONCILE-REFUND-DISPUTE | 独立交叉评审 ADM-RECONCILE-REFUND-DISPUTE（PR #1419）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-RECONCILE-REFUND-DISPUTE-cross-review.md）） | review | P1 |  | E3 |  | TR-001593 | CP-000388 |
| XR-ADM-RELEASE-QA-ROLLBACK-UI | 独立交叉评审 ADM-RELEASE-QA-ROLLBACK-UI（PR #1315）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | C6 |  | TR-001822 | CP-000389 |
| XR-ADM-ROLES-DEVICES-UI | 独立交叉评审 ADM-ROLES-DEVICES-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-ROLES-DEVICES-UI-cross-review.md）） | review | P1 |  | ADM |  | TR-001594 | CP-000388 |
| XR-ADM-ROUTE-STATE-BOUNDARIES | 独立交叉评审 ADM-ROUTE-STATE-BOUNDARIES（PR #1247）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I3 |  | TR-001920 | CP-000396 |
| XR-ADM-SELF-DIAGNOSTICS-UI | 独立交叉评审 ADM-SELF-DIAGNOSTICS-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SELF-DIAGNOSTICS-UI-cross-review.md）） | review | P1 |  | A7 |  | TR-001595 | CP-000388 |
| XR-ADM-SEO-META-REDIRECT-API | 独立交叉评审 ADM-SEO-META-REDIRECT-API（实现 gemini-agy2 → 评审 gemini-agy4）：逐页 SEO 元数据与站内 301 重定向接口（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SEO-META-REDIRECT-API-cross-review.md）） | review | P1 |  | ADM |  | TR-001596 | CP-000388 |
| XR-ADM-SEO-PAGE-META | 独立交叉评审 ADM-SEO-PAGE-META（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SEO-PAGE-META-cross-review.md）） | review | P1 |  | ADM |  | TR-001597 | CP-000388 |
| XR-ADM-SEO-REDIRECTS | 独立交叉评审 ADM-SEO-REDIRECTS（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SEO-REDIRECTS-cross-review.md）） | review | P1 |  | ADM |  | TR-001598 | CP-000388 |
| XR-ADM-SETTINGS-MEMBERS-AUDIT | 独立交叉评审 ADM-SETTINGS-MEMBERS-AUDIT（PR #1422）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SETTINGS-MEMBERS-AUDIT-cross-review.md）） | review | P1 |  | A1 |  | TR-001599 | CP-000388 |
| XR-ADM-SETTINGS-PROFILE-SAVE | 独立交叉评审 ADM-SETTINGS-PROFILE-SAVE（PR #1404）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SETTINGS-PROFILE-SAVE-cross-review.md）） | review | P1 |  | B3 |  | TR-001600 | CP-000388 |
| XR-ADM-SETTINGS-SECURITY | 独立交叉评审 ADM-SETTINGS-SECURITY（PR #1424）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SETTINGS-SECURITY-cross-review.md）） | review | P1 |  | A1 |  | TR-001601 | CP-000388 |
| XR-ADM-SETTINGS-TOTP-RECOVERY | 独立交叉评审 ADM-SETTINGS-TOTP-RECOVERY（PR #1392）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000391 | CP-000387 |
| XR-ADM-SHARE-PREVIEW-WEEKLY | 独立交叉评审 ADM-SHARE-PREVIEW-WEEKLY（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SHARE-PREVIEW-WEEKLY-cross-review.md）） | review | P1 |  | C1 |  | TR-001602 | CP-000388 |
| XR-ADM-SIGNUP-VERIFY-TENANT | 独立交叉评审 ADM-SIGNUP-VERIFY-TENANT（PR #1384）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000392 | CP-000387 |
| XR-ADM-SITE-MAINTENANCE-CONSOLE-UI | 独立交叉评审 ADM-SITE-MAINTENANCE-CONSOLE-UI（PR #1325）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | C3 |  | TR-001823 | CP-000389 |
| XR-ADM-SITE-PAGES-LIVE | 独立交叉评审 ADM-SITE-PAGES-LIVE（PR #1397）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SITE-PAGES-LIVE-cross-review.md）） | review | P1 |  | C3 |  | TR-001603 | CP-000388 |
| XR-ADM-SITE-TEMPLATE-CENTER | 独立交叉评审 ADM-SITE-TEMPLATE-CENTER（PR #1426）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-SITE-TEMPLATE-CENTER-cross-review.md）） | review | P1 |  | C1 |  | TR-001604 | CP-000388 |
| XR-ADM-TEAM-ROLES-INVITE | 独立交叉评审 ADM-TEAM-ROLES-INVITE（PR #1390）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-TEAM-ROLES-INVITE-cross-review.md）） | review | P1 |  | A2 |  | TR-001605 | CP-000388 |
| XR-ADM-TOKENS-A11Y-FIX | 独立交叉评审 ADM-TOKENS-A11Y-FIX（PR #1283）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I3 |  | TR-001895 | CP-000391 |
| XR-ADM-UI | 交叉评审 ADM-UI（实现分支 claude/project-thread-du7ewm-p，PR #68） | review | P2 | ADM-UI |  |  | TR-000271 | CP-000374 |
| XR-ADM-UI-MOUNT-CLOSEOUT | 独立交叉评审 ADM-UI-MOUNT-CLOSEOUT（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-UI-MOUNT-CLOSEOUT-cross-review.md）） | review | P1 |  | ADM |  | TR-001606 | CP-000388 |
| XR-ADM-WALLET-BILLING-INVOICES-UI | 独立交叉评审 ADM-WALLET-BILLING-INVOICES-UI（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-BILLING-INVOICES-UI-cross-review.md）） | review | P1 |  | A5 |  | TR-001607 | CP-000388 |
| XR-ADM-WALLET-BUDGET-INVOICE | 独立交叉评审 ADM-WALLET-BUDGET-INVOICE（PR #1381）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-BUDGET-INVOICE-cross-review.md）） | review | P1 |  | A5 |  | TR-001608 | CP-000388 |
| XR-ADM-WALLET-BUDGET-OVERRUN-UI | 独立交叉评审 ADM-WALLET-BUDGET-OVERRUN-UI（PR #1406）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-BUDGET-OVERRUN-UI-cross-review.md）） | review | P1 |  | A5 |  | TR-001609 | CP-000388 |
| XR-ADM-WALLET-LIVE | 独立交叉评审 ADM-WALLET-LIVE（PR #1418）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-LIVE-cross-review.md）） | review | P1 |  | A5 |  | TR-001610 | CP-000388 |
| XR-ADM-WALLET-REFUND-DISPUTE | 独立交叉评审 ADM-WALLET-REFUND-DISPUTE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-REFUND-DISPUTE-cross-review.md）） | review | P1 |  | ADM |  | TR-001611 | CP-000388 |
| XR-ADM-WALLET-REFUND-INVOICE-API | 独立交叉评审 ADM-WALLET-REFUND-INVOICE-API（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-REFUND-INVOICE-API-cross-review.md）） | review | P1 |  | A5 |  | TR-001612 | CP-000388 |
| XR-ADM-WALLET-REFUND-INVOICE-UI | 独立交叉评审 ADM-WALLET-REFUND-INVOICE-UI（PR #1407）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-REFUND-INVOICE-UI-cross-review.md）） | review | P1 |  | A5 |  | TR-001613 | CP-000388 |
| XR-ADM-WALLET-TOPUP | 独立交叉评审 ADM-WALLET-TOPUP（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-TOPUP-cross-review.md）） | review | P1 |  | ADM |  | TR-001614 | CP-000388 |
| XR-ADM-WALLET-TRANSFER-BUDGET-UI | 独立交叉评审 ADM-WALLET-TRANSFER-BUDGET-UI（PR #1305）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | A5 |  | TR-001878 | CP-000390 |
| XR-ADM-WALLET-TRANSFER-SLIP-UI | 独立交叉评审 ADM-WALLET-TRANSFER-SLIP-UI（PR #1416）（XR 评审报告已合入 main（docs/engineering/reviews/ADM-WALLET-TRANSFER-SLIP-UI-cross-review.md）） | review | P1 |  | A5 |  | TR-001615 | CP-000388 |
| XR-AUTH-MERCHANT-SESSION-FACTOR-PG | 独立交叉评审 AUTH-MERCHANT-SESSION-FACTOR-PG（实现 gemini-agy1 → 评审 gemini-agy6）：M-A1 商户身份会话、auth_factor 与 login_event PG 仓储（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000393 | CP-000387 |
| XR-B2-FACT-RISK-READ | 独立交叉评审 B2-FACT-RISK-READ（XR 评审报告已合入 main（docs/engineering/reviews/B2-FACT-RISK-READ-cross-review.md）） | review | P1 |  | B2 |  | TR-001616 | CP-000388 |
| XR-B3-BRAND-LOGO-ASSET-KIND-PG | 独立交叉评审 B3-BRAND-LOGO-ASSET-KIND-PG（XR 评审报告已合入 main（docs/engineering/reviews/B3-BRAND-LOGO-ASSET-KIND-PG-cross-review.md）） | review | P1 |  | B3 |  | TR-001617 | CP-000388 |
| XR-B3-BRAND-VOICE-PG | 独立交叉评审 B3-BRAND-VOICE-PG（XR 评审报告已合入 main（docs/engineering/reviews/B3-BRAND-VOICE-PG-cross-review.md）） | review | P1 |  | B3 |  | TR-001618 | CP-000388 |
| XR-B3-COMPANY-NUMERIC-PROFILE-READ | 独立交叉评审 B3-COMPANY-NUMERIC-PROFILE-READ（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | B3 |  | TR-001824 | CP-000389 |
| XR-B3-COMPANY-PORTS-PG | 独立交叉评审 B3-COMPANY-PORTS-PG（XR 评审报告已合入 main（docs/engineering/reviews/B3-COMPANY-PORTS-PG-cross-review.md）） | review | P1 |  | B3 |  | TR-001619 | CP-000388 |
| XR-B3-COMPANY-SAMPLE-POLICY-PG | 独立交叉评审 B3-COMPANY-SAMPLE-POLICY-PG（XR 评审报告已合入 main（docs/engineering/reviews/B3-COMPANY-SAMPLE-POLICY-PG-cross-review.md）） | review | P1 |  | B3 |  | TR-001620 | CP-000388 |
| XR-B3-COMPANY-WARRANTY-AFTER-SALES-PG | 独立交叉评审 B3-COMPANY-WARRANTY-AFTER-SALES-PG（XR 评审报告已合入 main（docs/engineering/reviews/B3-COMPANY-WARRANTY-AFTER-SALES-PG-cross-review.md）） | review | P1 |  | B3 |  | TR-001621 | CP-000388 |
| XR-B3-CONTACTS-PG | 独立交叉评审 B3-CONTACTS-PG（XR 评审报告已合入 main（docs/engineering/reviews/B3-CONTACTS-PG-cross-review.md）） | review | P1 |  | B3 |  | TR-001622 | CP-000388 |
| XR-B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 | 独立交叉评审 B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4（企业数字替代确认联动档案、待同步清单与编辑器预检）（XR 评审报告已合入 main（docs/engineering/reviews/B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4-cross-review.md）） | review | P1 | B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 | B3 |  | TR-001623 | CP-000388 |
| XR-B4-MARKET-CERT-HINTS-READ | 独立交叉评审 B4-MARKET-CERT-HINTS-READ（PR #1711）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | B4-MARKET-CERT-HINTS-READ | B4 |  | TR-001825 | CP-000389 |
| XR-B4-MERCHANT-PRODUCT-COPY-READ-PG | 独立交叉评审 B4-MERCHANT-PRODUCT-COPY-READ-PG（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 |  | B4 |  | TR-001826 | CP-000389 |
| XR-B4-MERCHANT-PRODUCT-DETAIL-PG | 独立交叉评审 B4-MERCHANT-PRODUCT-DETAIL-PG（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 |  | B4 |  | TR-001827 | CP-000389 |
| XR-B6-PINNED-CONTENT-PILLARS-READ | 独立交叉评审 B6-PINNED-CONTENT-PILLARS-READ（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | B6-PINNED-CONTENT-PILLARS-READ | B6 |  | TR-001828 | CP-000389 |
| XR-B6-PUBLISHED-INDUSTRY-DIRECTORY | 独立交叉评审 B6-PUBLISHED-INDUSTRY-DIRECTORY（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 |  | B6 |  | TR-001829 | CP-000389 |
| XR-B7-DNT-LOOKUP | 独立交叉评审 B7-DNT-LOOKUP（XR 评审报告已合入 main（docs/engineering/reviews/B7-DNT-LOOKUP-cross-review.md）） | review | P1 |  | B7 |  | TR-001624 | CP-000388 |
| XR-B7-GLOSSARY-RPC-VALIDATION | 独立交叉评审 B7-GLOSSARY-RPC-VALIDATION（XR 评审报告已合入 main（docs/engineering/reviews/B7-GLOSSARY-RPC-VALIDATION-cross-review.md）） | review | P1 |  | B7 |  | TR-001625 | CP-000388 |
| XR-B7-GLOSSARY-TARGET-LOCALE-CASE | 独立交叉评审 B7-GLOSSARY-TARGET-LOCALE-CASE（XR 评审报告已合入 main（docs/engineering/reviews/B7-GLOSSARY-TARGET-LOCALE-CASE-cross-review.md）） | review | P1 |  | B7 |  | TR-001626 | CP-000388 |
| XR-B7-TM-EXACT | 独立交叉评审 B7-TM-EXACT（XR 评审报告已合入 main（docs/engineering/reviews/B7-TM-EXACT-cross-review.md）） | review | P1 |  | B7 |  | TR-001627 | CP-000388 |
| XR-B7-TM-PAIR-RECONFIRM | 独立交叉评审 B7-TM-PAIR-RECONFIRM（XR 评审报告已合入 main（docs/engineering/reviews/B7-TM-PAIR-RECONFIRM-cross-review.md）） | review | P1 |  | B7 |  | TR-001628 | CP-000388 |
| XR-BUYER-BASKET-FLOW-STATES | 独立交叉评审 BUYER-BASKET-FLOW-STATES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/BUYER-BASKET-FLOW-STATES-cross-review.md）） | review | P1 |  | C5 |  | TR-001629 | CP-000388 |
| XR-BUYER-COOKIE-CONSENT-PANEL | 独立交叉评审 BUYER-COOKIE-CONSENT-PANEL（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/BUYER-COOKIE-CONSENT-PANEL-cross-review.md）） | review | P1 |  | I5 |  | TR-001630 | CP-000388 |
| XR-BUYER-DSAR-IMPRINT | 独立交叉评审 BUYER-DSAR-IMPRINT（PR #1395）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | C10 |  | TR-000394 | CP-000387 |
| XR-BUYER-FOOTER-I18N | 独立交叉评审 BUYER-FOOTER-I18N（实现 gemini-agy2 → 评审 gemini-agy4）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | BUYER |  | TR-000395 | CP-000387 |
| XR-BUYER-PAGES-REAL-DATA | 独立交叉评审 BUYER-PAGES-REAL-DATA（PR #1414）（XR 评审报告已合入 main（docs/engineering/reviews/BUYER-PAGES-REAL-DATA-cross-review.md）） | review | P1 |  | C2 |  | TR-001631 | CP-000388 |
| XR-BUYER-QUOTE-CHECKOUT-PG | 独立交叉评审 BUYER-QUOTE-CHECKOUT-PG（实现 swarm → 评审 gemini-agy4）：买家公开报价单与分期收银台真库链（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | E2 |  | TR-000396 | CP-000387 |
| XR-BUYER-REPORT-FORM-RECEIPT | 独立交叉评审 BUYER-REPORT-FORM-RECEIPT（实现 gemini-agy2 → 评审 gemini-agy4）：买家站三语 /report 合规举报表单、同源人机验证与脱敏回执渲染器（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | C10 |  | TR-000397 | CP-000387 |
| XR-BUYER-ZH-DEMO-WORDING | 独立交叉评审 BUYER-ZH-DEMO-WORDING（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/BUYER-ZH-DEMO-WORDING-cross-review.md）） | review | P1 |  | BUYER |  | TR-001632 | CP-000388 |
| XR-C1-BLK2 | 独立复核买家站首批区块（PR #113 补登）（XR 评审报告已合入 main（docs/engineering/reviews/C1-BLK2-cross-review.md）） | review | P2 |  | C1 |  | TR-001633 | CP-000388 |
| XR-C1-THEME-HEADING-FONT-SCALE | 独立交叉评审 C1-THEME-HEADING-FONT-SCALE（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | C1-THEME-HEADING-FONT-SCALE | C1 |  | TR-001830 | CP-000389 |
| XR-C1-VAR | 交叉评审 C1-VAR（实现分支 claude/project-thread-swz5xn，代码原出 claude/project-thread-b4kea0 → 由另一个会话评审）：区块实例 _variant 单独换样式 | review | P1 | C1-VAR | C1 |  | TR-000202 | CP-000268 |
| XR-C3-PUCK | 交叉评审 C3-PUCK（实现分支 claude/project-thread-du7ewm，PR #49） | review | P1 | C3-PUCK |  |  | TR-000254 | CP-000345 |
| XR-C3-PUCK-B | 交叉评审 C3-PUCK-B（实现分支 claude/project-thread-du7ewm-c，PR #51） | review | P1 | C3-PUCK-B |  |  | TR-000255 | CP-000346 |
| XR-C3-PUCK-C | 交叉评审 C3-PUCK-C（实现分支 claude/project-thread-du7ewm-d，PR #54） | review | P1 | C3-PUCK-C |  |  | TR-000256 | CP-000347 |
| XR-C5-BUYER-LOCALE-RETURN | 独立交叉评审 C5-BUYER-LOCALE-RETURN（实现 gemini-agy1 → 评审 gemini-agy4）：买家模板语言切换器回切同页默认语种（XR 评审报告已合入 main（docs/engineering/reviews/C5-BUYER-LOCALE-RETURN-cross-review.md）） | review | P1 |  | C5 |  | TR-001634 | CP-000388 |
| XR-C5-HREFLANG-INDEXABLE-SIBLINGS | 独立交叉评审 C5-HREFLANG-INDEXABLE-SIBLINGS（XR 评审报告已合入 main（docs/engineering/reviews/C5-HREFLANG-INDEXABLE-SIBLINGS-cross-review.md）） | review | P1 |  | C5 |  | TR-001635 | CP-000388 |
| XR-C6-FACT-QA-LOCATION-PG | 独立交叉评审 C6-FACT-QA-LOCATION-PG（XR 评审报告已合入 main（docs/engineering/reviews/C6-FACT-QA-LOCATION-PG-cross-review.md）） | review | P1 |  | C6 |  | TR-001636 | CP-000388 |
| XR-C6-PRODUCT-MAIN-PHOTO | 独立交叉评审 C6-PRODUCT-MAIN-PHOTO（实现 gemini-swarm → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/C6-PRODUCT-MAIN-PHOTO-cross-review.md）） | review | P1 |  | C6 |  | TR-001637 | CP-000388 |
| XR-C7-BASKET-ADD | 独立交叉评审 C7-BASKET-ADD（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | C7-BASKET-ADD | C7 |  | TR-001833 | CP-000389 |
| XR-C7-CATEGORY-MATCH | 独立交叉评审 C7-CATEGORY-MATCH（XR 评审报告已合入 main（docs/engineering/reviews/C7-CATEGORY-MATCH-cross-review.md）） | review | P1 |  | C7 |  | TR-001638 | CP-000388 |
| XR-C7-DOWNLOAD-FILE | 独立交叉评审 C7-DOWNLOAD-FILE（实现 gemini-agy1 → 评审 gemini-agy3）（XR 评审报告已合入 main（docs/engineering/reviews/C7-DOWNLOAD-FILE-cross-review.md）） | review | P1 |  | C7 |  | TR-001639 | CP-000388 |
| XR-C7-MARQUEE-STATIC-CONTROL | 独立交叉评审 C7-MARQUEE-STATIC-CONTROL（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | C7-MARQUEE-STATIC-CONTROL | C7 |  | TR-001834 | CP-000389 |
| XR-C7-PRODUCT-GRID | 独立交叉评审 C7-PRODUCT-GRID（XR 评审报告已合入 main（docs/engineering/reviews/C7-PRODUCT-GRID-cross-review.md）） | review | P1 |  | C7 |  | TR-001640 | CP-000388 |
| XR-C7-PRODUCT-SPEC | 独立交叉评审 C7-PRODUCT-SPEC（实现 gemini-agy1 → 评审 gemini-agy4）：按商品绑定规格表展示已确认公开参数与增量失效（XR 评审报告已合入 main（docs/engineering/reviews/C7-PRODUCT-SPEC-cross-review.md）） | review | P1 |  | C7 |  | TR-001641 | CP-000388 |
| XR-C7-SEARCH-CERTIFICATE-WALL | 独立交叉评审 C7-SEARCH-CERTIFICATE-WALL（XR 评审报告已合入 main（docs/engineering/reviews/C7-SEARCH-CERTIFICATE-WALL-cross-review.md）） | review | P1 |  | C7 |  | TR-001642 | CP-000388 |
| XR-C7-SEARCH-CLIENT | 独立交叉评审 C7-SEARCH-CLIENT（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | C7-SEARCH-CLIENT | C7 |  | TR-001835 | CP-000389 |
| XR-C7-SEARCH-EXCERPT-UNICODE | 独立交叉评审 C7-SEARCH-EXCERPT-UNICODE（XR 评审报告已合入 main（docs/engineering/reviews/C7-SEARCH-EXCERPT-UNICODE-cross-review.md）） | review | P1 |  | C7 |  | TR-001643 | CP-000388 |
| XR-C7-SEARCH-PRICING-CASE-TEXT | 独立交叉评审 C7-SEARCH-PRICING-CASE-TEXT（XR 评审报告已合入 main（docs/engineering/reviews/C7-SEARCH-PRICING-CASE-TEXT-cross-review.md）） | review | P1 |  | C7 |  | TR-001644 | CP-000388 |
| XR-C7-SEARCH-PRODUCT-TABLE-TEXT | 独立交叉评审 C7-SEARCH-PRODUCT-TABLE-TEXT（XR 评审报告已合入 main（docs/engineering/reviews/C7-SEARCH-PRODUCT-TABLE-TEXT-cross-review.md）） | review | P1 |  | C7 |  | TR-001645 | CP-000388 |
| XR-C7-SEARCH-VARIANT-LABELS | 独立交叉评审 C7-SEARCH-VARIANT-LABELS（XR 评审报告已合入 main（docs/engineering/reviews/C7-SEARCH-VARIANT-LABELS-cross-review.md）） | review | P1 |  | C7 |  | TR-001646 | CP-000388 |
| XR-C7-VIDEO-ENTRY | 独立交叉评审 C7-VIDEO-ENTRY（XR 评审报告已合入 main（docs/engineering/reviews/C7-VIDEO-ENTRY-cross-review.md）） | review | P1 |  | C7 |  | TR-001647 | CP-000388 |
| XR-C10-FORM-PRIVACY-POLICY-LINKS | 独立交叉评审 C10-FORM-PRIVACY-POLICY-LINKS（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | C10-FORM-PRIVACY-POLICY-LINKS | C10 |  | TR-001831 | CP-000389 |
| XR-C10-PRIVACY-PANEL | 独立交叉评审 C10-PRIVACY-PANEL（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | C10 |  | TR-001832 | CP-000389 |
| XR-CH-6 | 独立交叉评审 CH-6（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | CH |  | TR-001836 | CP-000389 |
| XR-CT-ASSET-UPLOAD-FOLDERS | 独立交叉评审 CT-ASSET-UPLOAD-FOLDERS（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/CT-ASSET-UPLOAD-FOLDERS-cross-review.md）） | review | P1 | CT-ASSET-UPLOAD-FOLDERS | CT |  | TR-001648 | CP-000388 |
| XR-CT-BRAND-PROFILE-VISIBILITY | 独立交叉评审 CT-BRAND-PROFILE-VISIBILITY（PR #1278）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B3 |  | TR-001901 | CP-000392 |
| XR-CT-NEW-SKU-BATCH-GATE | 独立交叉评审 CT-NEW-SKU-BATCH-GATE（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/CT-NEW-SKU-BATCH-GATE-cross-review.md）） | review | P1 |  | CT |  | TR-001649 | CP-000388 |
| XR-CT-VARIANT-PRICE-VALIDITY | 独立交叉评审 CT-VARIANT-PRICE-VALIDITY（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/CT-VARIANT-PRICE-VALIDITY-cross-review.md）） | review | P1 |  | CT |  | TR-001650 | CP-000388 |
| XR-CT-WORKBENCH-SHELL | 独立交叉评审 CT-WORKBENCH-SHELL（PR #1257）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | B4 |  | TR-001912 | CP-000394 |
| XR-D1-CONTACT-FIRST-TOUCH-CRM | 独立交叉评审 D1-CONTACT-FIRST-TOUCH-CRM（PR #1717）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | D1-CONTACT-FIRST-TOUCH-CRM | D1 |  | TR-001837 | CP-000389 |
| XR-D1-DETAIL-PRODUCT-CONTEXT | 独立交叉评审 D1-DETAIL-PRODUCT-CONTEXT（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | D1-DETAIL-PRODUCT-CONTEXT | D1 |  | TR-001838 | CP-000389 |
| XR-D1-DURABLE-RECEIPT-CONTRACT | 独立交叉评审 D1-DURABLE-RECEIPT-CONTRACT（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | D1-DURABLE-RECEIPT-CONTRACT | D1 |  | TR-001839 | CP-000389 |
| XR-D1-PLAIN-FORM-RECEIPT-UI | 独立交叉评审 D1-PLAIN-FORM-RECEIPT-UI（XR 评审报告已合入 main（docs/engineering/reviews/D1-PLAIN-FORM-RECEIPT-UI-cross-review.md）） | review | P1 |  | D1 |  | TR-001651 | CP-000388 |
| XR-D1-PUBLIC-INQUIRY-TARGET-READ-PG | 独立交叉评审 D1-PUBLIC-INQUIRY-TARGET-READ-PG（实现 gemini-swarm → 评审 gemini-agy6）：公开询盘已发布站点归属与 LIVE 版本只读校验（XR 评审报告已合入 main（docs/engineering/reviews/D1-PUBLIC-INQUIRY-TARGET-READ-PG-cross-review.md）） | review | P1 |  | D1 |  | TR-001652 | CP-000388 |
| XR-D1-QUOTE-ATTRIBUTION-REPLAY-QA | 独立交叉评审 D1-QUOTE-ATTRIBUTION-REPLAY-QA（实现 codex-dot1 → 评审 gemini-agy4）：单品询价重放保留首次数量与来源（XR 评审报告已合入 main（docs/engineering/reviews/D1-QUOTE-ATTRIBUTION-REPLAY-QA-cross-review.md）） | review | P1 |  | D1 |  | TR-001653 | CP-000388 |
| XR-D1-QUOTE-SCOPE-MERGE-QA | 独立交叉评审 D1-QUOTE-SCOPE-MERGE-QA（实现 codex-dot1 → 评审 gemini-agy4）：补充询价合并成多款后移除单款数量标量（XR 评审报告已合入 main（docs/engineering/reviews/D1-QUOTE-SCOPE-MERGE-QA-cross-review.md）） | review | P1 |  | D1 |  | TR-001654 | CP-000388 |
| XR-D1-SKU-QUANTITY-CRM | 独立交叉评审 D1-SKU-QUANTITY-CRM（XR 评审报告已合入 main（docs/engineering/reviews/D1-SKU-QUANTITY-CRM-cross-review.md）） | review | P1 |  | D1 |  | TR-001655 | CP-000388 |
| XR-D1-SOURCE-FIELDS-CRM | 独立交叉评审 D1-SOURCE-FIELDS-CRM（XR 评审报告已合入 main（docs/engineering/reviews/D1-SOURCE-FIELDS-CRM-cross-review.md）） | review | P1 |  | D1 |  | TR-001656 | CP-000388 |
| XR-D2-ASSIGNED-INBOX-COUNTRY-PG | 独立交叉评审 D2-ASSIGNED-INBOX-COUNTRY-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-ASSIGNED-INBOX-COUNTRY-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001657 | CP-000388 |
| XR-D2-ASSIGNED-INBOX-STATUS-PG | 独立交叉评审 D2-ASSIGNED-INBOX-STATUS-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-ASSIGNED-INBOX-STATUS-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001658 | CP-000388 |
| XR-D2-AUTO-ASSIGN-SQL | 独立交叉评审 D2-AUTO-ASSIGN-SQL（XR 评审报告已合入 main（docs/engineering/reviews/D2-AUTO-ASSIGN-SQL-cross-review.md）） | review | P1 |  | D2 |  | TR-001659 | CP-000388 |
| XR-D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG | 独立交叉评审 D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001660 | CP-000388 |
| XR-D2-MEMBER-INBOX-PG | 独立交叉评审 D2-MEMBER-INBOX-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-MEMBER-INBOX-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001661 | CP-000388 |
| XR-D2-MEMBER-INQUIRY-TIMELINE-PG | 独立交叉评审 D2-MEMBER-INQUIRY-TIMELINE-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-MEMBER-INQUIRY-TIMELINE-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001662 | CP-000388 |
| XR-D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG | 独立交叉评审 D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG（PR #1707）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG | D2 |  | TR-001840 | CP-000389 |
| XR-D2-OWN-INQUIRY-ITEMS-PG | 独立交叉评审 D2-OWN-INQUIRY-ITEMS-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-OWN-INQUIRY-ITEMS-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001663 | CP-000388 |
| XR-D2-OWN-INQUIRY-MESSAGE-PG | 独立交叉评审 D2-OWN-INQUIRY-MESSAGE-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-OWN-INQUIRY-MESSAGE-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001664 | CP-000388 |
| XR-D2-OWN-INQUIRY-NOTES-PG | 独立交叉评审 D2-OWN-INQUIRY-NOTES-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-OWN-INQUIRY-NOTES-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001665 | CP-000388 |
| XR-D2-OWN-INQUIRY-TAGS-PG | 独立交叉评审 D2-OWN-INQUIRY-TAGS-PG（XR 评审报告已合入 main（docs/engineering/reviews/D2-OWN-INQUIRY-TAGS-PG-cross-review.md）） | review | P1 |  | D2 |  | TR-001666 | CP-000388 |
| XR-D2-PLATFORM-FIRST-REPLY | 交叉评审 D2-PLATFORM-FIRST-REPLY（实现分支 agent/dot/d2-platform-first-reply，#274）（XR 评审报告已合入 main（docs/engineering/reviews/D2-PLATFORM-FIRST-REPLY-cross-review.md）） | review | P2 | D2-PLATFORM-FIRST-REPLY |  |  | TR-001667 | CP-000388 |
| XR-D2-RETENTION-PREVIEW | 独立交叉评审 D2-RETENTION-PREVIEW（XR 评审报告已合入 main（docs/engineering/reviews/D2-RETENTION-PREVIEW-cross-review.md）） | review | P1 |  | D2 |  | TR-001668 | CP-000388 |
| XR-D3-BILINGUAL-ATTACHMENT-RECHECK | 独立交叉评审 D3-BILINGUAL-ATTACHMENT-RECHECK（XR 评审报告已合入 main（docs/engineering/reviews/D3-BILINGUAL-ATTACHMENT-RECHECK-cross-review.md）） | review | P1 |  | D3 |  | TR-001669 | CP-000388 |
| XR-D3-BILINGUAL-FACT-LOCALE | 独立交叉评审 D3-BILINGUAL-FACT-LOCALE（XR 评审报告已合入 main（docs/engineering/reviews/D3-BILINGUAL-FACT-LOCALE-cross-review.md）） | review | P1 |  | D3 |  | TR-001670 | CP-000388 |
| XR-D3-BILINGUAL-PREVIEW-RPC | 独立交叉评审 D3-BILINGUAL-PREVIEW-RPC（PR #1708）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | D3-BILINGUAL-PREVIEW-RPC | D3 |  | TR-001841 | CP-000389 |
| XR-D3-BILINGUAL-TRADITIONAL-ZH | 独立交叉评审 D3-BILINGUAL-TRADITIONAL-ZH（XR 评审报告已合入 main（docs/engineering/reviews/D3-BILINGUAL-TRADITIONAL-ZH-cross-review.md）） | review | P1 |  | D3 |  | TR-001671 | CP-000388 |
| XR-D3-DAY14-FOLLOWUP | 独立交叉评审 D3-DAY14-FOLLOWUP（XR 评审报告已合入 main（docs/engineering/reviews/D3-DAY14-FOLLOWUP-cross-review.md）） | review | P1 |  | D3 |  | TR-001672 | CP-000388 |
| XR-D3-DRAFT-COMMERCIAL-PENDING | 独立交叉评审 D3-DRAFT-COMMERCIAL-PENDING（XR 评审报告已合入 main（docs/engineering/reviews/D3-DRAFT-COMMERCIAL-PENDING-cross-review.md）） | review | P1 |  | D3 |  | TR-001673 | CP-000388 |
| XR-D3-OWN-MANUAL-DRAFT-CONTEXT-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-CONTEXT-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-OWN-MANUAL-DRAFT-CONTEXT-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001674 | CP-000388 |
| XR-D3-OWN-MANUAL-DRAFT-DISCARD-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-DISCARD-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-OWN-MANUAL-DRAFT-DISCARD-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001675 | CP-000388 |
| XR-D3-OWN-MANUAL-DRAFT-READ-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-READ-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-OWN-MANUAL-DRAFT-READ-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001676 | CP-000388 |
| XR-D3-OWN-MANUAL-DRAFT-RESUME-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-RESUME-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-OWN-MANUAL-DRAFT-RESUME-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001677 | CP-000388 |
| XR-D3-OWN-MANUAL-DRAFT-SAVE-PG | 独立交叉评审 D3-OWN-MANUAL-DRAFT-SAVE-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-OWN-MANUAL-DRAFT-SAVE-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001678 | CP-000388 |
| XR-D3-OWN-REPLY-DELIVERY-PG | 独立交叉评审 D3-OWN-REPLY-DELIVERY-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-OWN-REPLY-DELIVERY-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001679 | CP-000388 |
| XR-D3-REPLY-TEMPLATE-CONTENT-PG | 独立交叉评审 D3-REPLY-TEMPLATE-CONTENT-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-REPLY-TEMPLATE-CONTENT-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001680 | CP-000388 |
| XR-D3-REPLY-TEMPLATE-CREATE-PG | 独立交叉评审 D3-REPLY-TEMPLATE-CREATE-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-REPLY-TEMPLATE-CREATE-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001681 | CP-000388 |
| XR-D3-REPLY-TEMPLATE-RENAME-PG | 独立交叉评审 D3-REPLY-TEMPLATE-RENAME-PG（XR 评审报告已合入 main（docs/engineering/reviews/D3-REPLY-TEMPLATE-RENAME-PG-cross-review.md）） | review | P1 |  | D3 |  | TR-001682 | CP-000388 |
| XR-D4-BASELINE-CURSOR-HANDOFF-QA | 独立交叉评审 D4-BASELINE-CURSOR-HANDOFF-QA（实现 codex-dot1 → 评审 gemini-agy4）：商机编辑基线游标改派、降权与跨租户隔离验收（XR 评审报告已合入 main（docs/engineering/reviews/D4-BASELINE-CURSOR-HANDOFF-QA-cross-review.md）） | review | P1 |  | D4 |  | TR-001683 | CP-000388 |
| XR-D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG | 独立交叉评审 D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG（XR 评审报告已合入 main（docs/engineering/reviews/D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG-cross-review.md）） | review | P1 |  | D4 |  | TR-001684 | CP-000388 |
| XR-D4-CONTACT-INQUIRY-HISTORY-PG | 独立交叉评审 D4-CONTACT-INQUIRY-HISTORY-PG（XR 评审报告已合入 main（docs/engineering/reviews/D4-CONTACT-INQUIRY-HISTORY-PG-cross-review.md）） | review | P1 |  | D4 |  | TR-001685 | CP-000388 |
| XR-D4-DEAL-BASELINE-CALENDAR-DAY | 独立交叉评审 D4-DEAL-BASELINE-CALENDAR-DAY（XR 评审报告已合入 main（docs/engineering/reviews/D4-DEAL-BASELINE-CALENDAR-DAY-cross-review.md）） | review | P1 |  | D4 |  | TR-001686 | CP-000388 |
| XR-D4-HISTORY-SPAM-REFILL-QA | 独立交叉评审 D4-HISTORY-SPAM-REFILL-QA（实现 codex-dot1 → 评审 gemini-agy4）：联系人历史标垃圾后补位与锚点退役验收（XR 评审报告已合入 main（docs/engineering/reviews/D4-HISTORY-SPAM-REFILL-QA-cross-review.md）） | review | P1 |  | D4 |  | TR-001687 | CP-000388 |
| XR-D4-OWN-DEAL-EDIT-BASELINES-PG | 独立交叉评审 D4-OWN-DEAL-EDIT-BASELINES-PG（XR 评审报告已合入 main（docs/engineering/reviews/D4-OWN-DEAL-EDIT-BASELINES-PG-cross-review.md）） | review | P1 |  | D4 |  | TR-001688 | CP-000388 |
| XR-D4-OWN-DEAL-FOLLOWUP-DUE-PG | 独立交叉评审 D4-OWN-DEAL-FOLLOWUP-DUE-PG（XR 评审报告已合入 main（docs/engineering/reviews/D4-OWN-DEAL-FOLLOWUP-DUE-PG-cross-review.md）） | review | P1 |  | D4 |  | TR-001689 | CP-000388 |
| XR-D4-OWN-DEAL-STAGE-PG | 独立交叉评审 D4-OWN-DEAL-STAGE-PG（XR 评审报告已合入 main（docs/engineering/reviews/D4-OWN-DEAL-STAGE-PG-cross-review.md）） | review | P1 |  | D4 |  | TR-001690 | CP-000388 |
| XR-D5-CHAT-EN-HOW-MUCH | 独立交叉评审 D5-CHAT-EN-HOW-MUCH（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-EN-HOW-MUCH-cross-review.md）） | review | P1 |  | D5 |  | TR-001691 | CP-000388 |
| XR-D5-CHAT-EN-LEAD-VARIANTS | 独立交叉评审 D5-CHAT-EN-LEAD-VARIANTS（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-EN-LEAD-VARIANTS-cross-review.md）） | review | P1 |  | D5 |  | TR-001692 | CP-000388 |
| XR-D5-CHAT-FACT-TOKEN-BOUNDARIES | 独立交叉评审 D5-CHAT-FACT-TOKEN-BOUNDARIES（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-FACT-TOKEN-BOUNDARIES-cross-review.md）） | review | P1 |  | D5 |  | TR-001693 | CP-000388 |
| XR-D5-CHAT-INCREMENTAL | 独立交叉评审 D5-CHAT-INCREMENTAL（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-INCREMENTAL-cross-review.md）） | review | P1 |  | D5 |  | TR-001694 | CP-000388 |
| XR-D5-CHAT-WIDGET-LEAD-BRIDGE | 独立交叉评审 D5-CHAT-WIDGET-LEAD-BRIDGE（实现 gemini-agy1 → 评审 gemini-agy3）（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-WIDGET-LEAD-BRIDGE-cross-review.md）） | review | P1 |  | D5 |  | TR-001695 | CP-000388 |
| XR-D5-CHAT-ZH-CN-LEAD-BOUNDARIES | 独立交叉评审 D5-CHAT-ZH-CN-LEAD-BOUNDARIES（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-ZH-CN-LEAD-BOUNDARIES-cross-review.md）） | review | P1 |  | D5 |  | TR-001696 | CP-000388 |
| XR-D5-CHAT-ZH-TW-LEAD-CAPTURE | 独立交叉评审 D5-CHAT-ZH-TW-LEAD-CAPTURE（XR 评审报告已合入 main（docs/engineering/reviews/D5-CHAT-ZH-TW-LEAD-CAPTURE-cross-review.md）） | review | P1 |  | D5 |  | TR-001697 | CP-000388 |
| XR-DEPLOY-ACCESS-GATE-PAGE | 独立交叉评审 DEPLOY-ACCESS-GATE-PAGE（XR 评审报告已合入 main（docs/engineering/reviews/DEPLOY-ACCESS-GATE-PAGE-cross-review.md）） | review | P1 |  | J4 |  | TR-001698 | CP-000388 |
| XR-DEPLOY-AUTOMERGE-HANDOFF-TEST | 独立交叉评审：DEPLOY-AUTOMERGE-HANDOFF-TEST（实现分支 agent/gemini-deploy-automerge-handoff-test）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | DEPLOY-AUTOMERGE-HANDOFF-TEST | J4 |  | TR-000398 | CP-000387 |
| XR-DEPLOY-B024-STOREFRONT-MOUNT | 独立交叉评审 DEPLOY-B024-STOREFRONT-MOUNT（实现 gemini → 评审 gemini-agy4）：测试服买家站边缘服务挂载与三段式 Nginx 分流（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | DEPLOY |  | TR-000399 | CP-000387 |
| XR-DOMAIN-C8-UI-WIRE | 独立交叉评审 DOMAIN-C8-UI-WIRE（PR #1292）（XR 评审报告已合入 main（docs/engineering/reviews/DOMAIN-C8-UI-WIRE-cross-review.md）） | review | P0 |  | C8 |  | TR-001699 | CP-000388 |
| XR-DS-DESIGN-TOKENS-PKG | 独立交叉评审 DS-DESIGN-TOKENS-PKG（实现 gemini-agy2 → 评审 gemini-agy6）：新建 @platform/design-tokens 统一三端设计令牌（XR 评审报告已合入 main（docs/engineering/reviews/DS-DESIGN-TOKENS-PKG-cross-review.md）） | review | P1 |  | I3 |  | TR-001700 | CP-000388 |
| XR-DSN-AUTO | 独立交叉评审 DSN-AUTO（实现 gemini-agy2 → 评审 gemini-agy6）：自动化配方库、三栏授权画布与 390px 三语询盘预览（XR 评审报告已合入 main（docs/engineering/reviews/DSN-AUTO-cross-review.md）） | review | P1 |  | H6 |  | TR-001701 | CP-000388 |
| XR-E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG | 独立交叉评审 E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG（XR 评审报告已合入 main（docs/engineering/reviews/E1-OWN-INQUIRY-QUOTE-DRAFT-READ-PG-cross-review.md）） | review | P1 |  | E1 |  | TR-001702 | CP-000388 |
| XR-E1-PREFILL-CURRENCY | 独立交叉评审 E1-PREFILL-CURRENCY（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001842 | CP-000389 |
| XR-E1-PROFORMA-EMPTY-LINES | 独立交叉评审 E1-PROFORMA-EMPTY-LINES（XR 评审报告已合入 main（docs/engineering/reviews/E1-PROFORMA-EMPTY-LINES-cross-review.md）） | review | P1 |  | E1 |  | TR-001703 | CP-000388 |
| XR-E1-PROFORMA-EXPIRY-BOUNDARY | 独立交叉评审 E1-PROFORMA-EXPIRY-BOUNDARY（主线已合入交叉评审） | review | P1 |  | E1 |  | TR-001753 | CP-000388 |
| XR-E1-PROFORMA-TAX-LOCALE | 独立交叉评审 E1-PROFORMA-TAX-LOCALE（主线已合入交叉评审） | review | P1 |  | E1 |  | TR-001754 | CP-000388 |
| XR-E1-PROFORMA-TOTAL-CONSISTENCY | 独立交叉评审 E1-PROFORMA-TOTAL-CONSISTENCY（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001843 | CP-000389 |
| XR-E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY | 独立交叉评审 E1-QUOTE-APPROVAL-EXPIRY-BOUNDARY（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001844 | CP-000389 |
| XR-E1-QUOTE-DRAFT-CALENDAR-DATE | 独立交叉评审 E1-QUOTE-DRAFT-CALENDAR-DATE（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001845 | CP-000389 |
| XR-E1-QUOTE-INCOTERM-PLACE | 独立交叉评审 E1-QUOTE-INCOTERM-PLACE（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | E1-QUOTE-INCOTERM-PLACE | E1 |  | TR-001846 | CP-000389 |
| XR-E1-QUOTE-LINE-BOUNDS | 独立交叉评审 E1-QUOTE-LINE-BOUNDS（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001847 | CP-000389 |
| XR-E1-QUOTE-LINE-UNIT | 独立交叉评审 E1-QUOTE-LINE-UNIT（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001848 | CP-000389 |
| XR-E1-QUOTE-REVISION-LIMIT | 独立交叉评审 E1-QUOTE-REVISION-LIMIT（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E1 |  | TR-001849 | CP-000389 |
| XR-E4-DISPUTE-STATUS-READ-PG | 独立交叉评审 E4-DISPUTE-STATUS-READ-PG（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | E4 |  | TR-001850 | CP-000389 |
| XR-ENG-05 | 交叉评审 ENG-05 开发服务栈、PostgreSQL 18.7 全量 72 迁移自动应用与强杀恢复演练（收口实测 gemini / 原实现 claude → 评审须为 codex 或非经手方）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-05 |  |  | TR-000400 | CP-000387 |
| XR-ENG-10 | 交叉评审 ENG-10（实现 gemini → 评审须为 claude 或 codex）：Figma 项目文件、设计令牌双向同步与 158 页状态账本登记（XR 评审报告已合入 main（docs/engineering/reviews/ENG-10-cross-review.md）） | review | P2 | ENG-10 |  |  | TR-000174 | CP-000388 |
| XR-ENG-12 | 交叉评审 ENG-12（实现 claude → 评审须为 gemini 或 codex）：会话注入的文件级动态 | review | P0 |  |  |  | TR-000140 | CP-000217 |
| XR-ENG-13 | 交叉评审 ENG-13（实现 claude → 评审须为 codex 或 gemini）：多 AI 调度器 conductor v1.4 | review | P1 | ENG-13 |  |  | TR-000141 | CP-000217 |
| XR-ENG-15 | 交叉评审 ENG-15（实现 claude → 评审须为 codex 或 gemini）：多模型协作改走 GitHub 原生 | review | P1 | ENG-15 |  |  | TR-000142 | CP-000217 |
| XR-ENG-16 | 交叉评审 ENG-16 测试服务器自动部署（实现 claude → 评审须为 codex 或 gemini） | review | P1 | ENG-16 |  |  | TR-000201 | CP-000268 |
| XR-ENG-17 | 交叉评审 ENG-17 工位自驱 PR 策略检查（实现 claude → 评审须为 codex 或 gemini） | review | P0 | ENG-17 |  |  | TR-000195 | CP-000261 |
| XR-ENG-18 | 交叉评审 ENG-18 跨分支领取锁 eng-claims（实现 claude → 评审须为 codex 或 gemini） | review | P1 | ENG-18 | ENG |  | TR-000199 | CP-000267 |
| XR-ENG-19 | 交叉评审 ENG-19（实现分支 claude/project-thread-mgyoit → 由另一个会话评审）：agents-policy 领取即授权 | review | P1 | ENG-19 |  |  | TR-000200 | CP-000267 |
| XR-ENG-21 | 交叉评审 ENG-21（实现分支 claude/project-thread-d2peea）（XR 评审报告已合入 main（docs/engineering/reviews/ENG-21-cross-review.md）） | review | P1 | ENG-21 |  |  | TR-001704 | CP-000388 |
| XR-ENG-22 | 交叉评审 ENG-22：分片台账 .eng/inbox/、main 自动归并与事件驱动自动合并（实现分支 agent/gemini-eng-22-automerge-inbox）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-22 |  |  | TR-000401 | CP-000387 |
| XR-ENG-23 | 交叉评审 ENG-23：防停工自愈层与 Dot 熔断切轨规程（实现分支 agent/gemini-eng-23-pr-healer）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-23 |  |  | TR-000402 | CP-000387 |
| XR-ENG-CLAIMS-GIT-CONNECTOR | 独立交叉评审 ENG-CLAIMS-GIT-CONNECTOR（XR 评审报告已合入 main（docs/engineering/reviews/ENG-CLAIMS-GIT-CONNECTOR-cross-review.md）） | review | P1 |  | J2 |  | TR-001705 | CP-000388 |
| XR-ENG-CLAIMS-GIT-V2 | 独立交叉评审 ENG-CLAIMS-GIT-V2（XR 评审报告已合入 main（docs/engineering/reviews/ENG-CLAIMS-GIT-V2-cross-review.md）） | review | P1 |  | J2 |  | TR-001706 | CP-000388 |
| XR-ENG-CLAIMS-GIT-V2-POLICY | 独立交叉评审 ENG-CLAIMS-GIT-V2-POLICY（XR 评审报告已合入 main（docs/engineering/reviews/ENG-CLAIMS-GIT-V2-POLICY-cross-review.md）） | review | P1 |  | J2 |  | TR-001707 | CP-000388 |
| XR-ENG-CONNECTOR-INBOX-DOCS | 独立交叉评审 ENG-CONNECTOR-INBOX-DOCS（实现 gemini-agy6 → 评审 gemini-agy4）：统一连接器与根工位分片及自动合并说明（XR 评审报告已合入 main（docs/engineering/reviews/ENG-CONNECTOR-INBOX-DOCS-cross-review.md）） | review | P1 |  | ENG |  | TR-001708 | CP-000388 |
| XR-ENG-DEPLOY-RECEIPT | 独立交叉评审：部署回执（实现分支 agent/dot1-eng-deploy-receipt）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | ENG-DEPLOY-RECEIPT | J4 |  | TR-000403 | CP-000387 |
| XR-ENG-WAVE4-6X-CARBON-DIRECTIVE | 独立交叉评审 ENG-WAVE4-6X-CARBON-DIRECTIVE（实现 gemini-swarm → 评审 gemini-agy6）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | ENG |  | TR-000404 | CP-000387 |
| XR-F2-PLAN-FACT-VALIDITY | 独立交叉评审 F2-PLAN-FACT-VALIDITY（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | F2 |  | TR-001851 | CP-000389 |
| XR-FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY | 独立交叉评审 FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY（实现 gemini-agy2 → 评审 gemini-agy4）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | ADM |  | TR-000405 | CP-000387 |
| XR-FIX-AUTOMERGE-CONCURRENCY-CATCHUP | 交叉评审 FIX-AUTOMERGE-CONCURRENCY-CATCHUP：agents-automerge 并发补合机制（实现分支 agent/gemini-fix-automerge-catchup）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-AUTOMERGE-CONCURRENCY-CATCHUP |  |  | TR-000406 | CP-000387 |
| XR-FIX-C3-PUCK | 交叉评审 FIX-C3-PUCK：插槽必需区块递归收集、textOrFact 实例级 resolveFields、inlineAssets 样式转义与简易模式受控同步（XR 评审报告已合入 main（docs/engineering/reviews/FIX-C3-PUCK-cross-review.md）） | feature | P1 |  | C3 |  | TR-001709 | CP-000388 |
| XR-FIX-C6-PUBLISH-SPEC-PAGES | 独立交叉评审 FIX-C6-PUBLISH-SPEC-PAGES（PR #1137）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P0 |  | C6 |  | TR-001852 | CP-000389 |
| XR-FIX-CLAIMS-GIT-V2-TIMEOUT | 交叉评审 FIX-CLAIMS-GIT-V2-TIMEOUT：Git-v2 远端核对超时与批量拉取修复（实现分支 agent/gemini-fix-claims-git-v2-timeout）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-CLAIMS-GIT-V2-TIMEOUT |  |  | TR-000407 | CP-000387 |
| XR-FIX-CLAIMS-MAILBOX-TIMEOUT | 交叉评审 FIX-CLAIMS-MAILBOX-TIMEOUT：GitHub 连接器 mailbox 与 bridgeWrite 超时修复（实现分支 agent/gemini-fix-claims-mailbox-timeout）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-CLAIMS-MAILBOX-TIMEOUT |  |  | TR-000408 | CP-000387 |
| XR-FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT | 独立交叉评审：FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT 公开询盘服务端核验与明确同意门禁（禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT | D1 |  | TR-000409 | CP-000387 |
| XR-FIX-DB-ENTRY | 独立交叉评审 FIX-DB-ENTRY（实现 gemini-agy4 → 评审 gemini-agy6）：connectFromEnv / createEntryDb 数据库入口运行时失败关闭守卫（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000410 | CP-000387 |
| XR-FIX-ENG-10 | 交叉评审 FIX-ENG-10（修复 claude、原实现 gemini → 评审须为 codex）：令牌哈希登记与漂移检测（XR 评审报告已合入 main（docs/engineering/reviews/FIX-ENG-10-cross-review.md）） | review | P2 | FIX-ENG-10 |  |  | TR-001710 | CP-000388 |
| XR-FIX-ENG-16 | 交叉评审 FIX-ENG-16：部署工作流 Environment 隔离、分权最小 sudoers、503 失败关闭与提交核对（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000411 | CP-000387 |
| XR-FIX-ENG-18 | 交叉评审 FIX-ENG-18（实现分支 claude/project-thread-du7ewm-q，PR #69） | review | P2 | FIX-ENG-18 |  |  | TR-000266 | CP-000368 |
| XR-FIX-ENG-19 | 交叉评审 FIX-ENG-19：真实合并树防交叉合并、包管理器配置保护、锁定测试直接执行门禁与 XR 路径/身份加固（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | feature | P0 |  |  |  | TR-000412 | CP-000387 |
| XR-FIX-ENG-DEPLOY-RECEIPT | 独立交叉评审 FIX-ENG-DEPLOY-RECEIPT（PR #1692）（主线源码与锁测/评审已落盘，总控台账平账核销） | review | P0 |  | ENG |  | TR-001752 | CP-000388 |
| XR-FIX-FRZ-06 | 交叉评审 FIX-FRZ-06 适配器与收款链路修复（实现 claude → 评审须为 codex 或 gemini） | review | P0 | FIX-FRZ-06 |  |  | TR-000196 | CP-000266 |
| XR-FIX-FRZ-06-AMT | 交叉评审 FIX-FRZ-06-AMT（实现方 claude），由 codex 或 gemini 审 | review | P2 | FIX-FRZ-06-AMT |  |  | TR-000222 | CP-000288 |
| XR-FIX-FRZ-06-AMT-B | 交叉评审 FIX-FRZ-06-AMT-B（实现分支 claude/project-thread-du7ewm-o，PR #67） | review | P2 | FIX-FRZ-06-AMT-B |  |  | TR-000265 | CP-000367 |
| XR-FIX-FRZ-06-B | 交叉评审 FIX-FRZ-06-B（实现分支 claude/project-thread-du7ewm-xr，PR #48） | review | P1 | FIX-FRZ-06-B |  |  | TR-000257 | CP-000349 |
| XR-FIX-FRZ-07 | 交叉评审 FIX-FRZ-07：FRZ-07 六条中级发现加固、原始证据防伪造门禁与云主机 9/9 实测（XR 评审报告已合入 main（docs/engineering/reviews/FIX-FRZ-07-cross-review.md）） | feature | P1 |  |  |  | TR-001711 | CP-000388 |
| XR-FIX-FRZ-09 | 交叉评审 FIX-FRZ-09（实现分支 claude/project-thread-swz5xn → 由另一个会话评审）：商户后台生产构建漏设 APP_PROFILE 启动即拒绝 | review | P0 | FIX-FRZ-09 | A1 |  | TR-000217 | CP-000274 |
| XR-FIX-GITHUB-API-RATELIMIT | 交叉评审 FIX-GITHUB-API-RATELIMIT：GitHub Actions 速率风暴治理与 Git-v2 只读兜底（实现分支 agent/gemini-fix-github-api-ratelimit）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-GITHUB-API-RATELIMIT |  |  | TR-000413 | CP-000387 |
| XR-FIX-HEALER-STALE-TAKEOVER | 交叉评审 FIX-HEALER-STALE-TAKEOVER：agents-pr-healer 停滞草稿真活动核查与全量扫描修复（实现分支 agent/gemini-fix-healer-stale-takeover）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | FIX-HEALER-STALE-TAKEOVER |  |  | TR-000414 | CP-000387 |
| XR-FIX-IMG-CVE | 交叉评审 FIX-IMG-CVE：9 个自托管开源系统满 14 天最新 @sha256 镜像摘要升级与实测验证（XR 评审报告已合入 main（docs/engineering/reviews/FIX-IMG-CVE-cross-review.md）） | feature | P1 |  |  |  | TR-001712 | CP-000388 |
| XR-FIX-INBOX-C3-PUCK-DND | 交叉评审 FIX-INBOX-C3-PUCK-DND：分片台账越级 task_set passed 拦截与被隔离分片清理（实现分支 agent/gemini-fix-inbox-c3-puck-dnd）（XR 评审报告已合入 main（docs/engineering/reviews/FIX-INBOX-C3-PUCK-DND-cross-review.md）） | review | P1 | FIX-INBOX-C3-PUCK-DND |  |  | TR-001713 | CP-000388 |
| XR-FIX-INBOX-D1-FORM-TRANSPORT | 交叉评审 FIX-INBOX-D1-FORM-TRANSPORT：分片台账 task_set 状态流转守卫与被隔离分片清理（实现分支 agent/gemini-fix-inbox-d1-form-transport）（XR 评审报告已合入 main（docs/engineering/reviews/FIX-INBOX-D1-FORM-TRANSPORT-cross-review.md）） | review | P1 | FIX-INBOX-D1-FORM-TRANSPORT |  |  | TR-001714 | CP-000388 |
| XR-FIX-M-I6 | 交叉评审 FIX-M-I6（实现方 claude：日志脱敏、core net-safety 出站与上传判定、CRM Webhook 固定 IP、存储类型白名单与 attachment），由 codex 或 gemini 审 | review | P1 | FIX-M-I6 |  |  | TR-000207 | CP-000271 |
| XR-FIX-M-I6-B | 交叉评审 FIX-M-I6-B（实现方 claude：保留地址段、多语言文件与嗅探、脱敏误遮与截断残留、告警零宽全角、Webhook 仅 https 与拦截审计），由 codex 或 gemini 审 | review | P2 | FIX-M-I6-B |  |  | TR-000224 | CP-000288 |
| XR-FIX-M-I6-C | 交叉评审 FIX-M-I6-C PDF 压缩流检查与固定 IP 出站请求（实现分支 claude/project-thread-mt6ura → 评审须为其他会话或 codex、gemini） | review | P2 | FIX-M-I6-C |  |  | TR-000226 | CP-000288 |
| XR-FIX-M-I6-C-R2 | 交叉评审 FIX-M-I6-C-R2：PDF 预测器预算前置/残行/%吞噬/DecodeParms/Fl 与 fetchPublicUrlPinned IPv6 规范化修复（XR 评审报告已合入 main（docs/engineering/reviews/FIX-M-I6-C-R2-cross-review.md）） | feature | P1 |  |  |  | TR-001715 | CP-000388 |
| XR-FIX-M-I6-CI | 交叉评审 FIX-M-I6-CI（实现方 claude），由 codex 或 gemini 审 | review | P2 | FIX-M-I6-CI |  |  | TR-000223 | CP-000288 |
| XR-FIX-M-I6-CI-B | 交叉评审 FIX-M-I6-CI-B（实现分支 claude/project-thread-du7ewm-r，PR #70） | review | P2 | FIX-M-I6-CI-B |  |  | TR-000267 | CP-000369 |
| XR-FIX-M-I6-DNS | 交叉评审 FIX-M-I6-DNS（实现方 claude），由 codex 或 gemini 审 | review | P2 | FIX-M-I6-DNS |  |  | TR-000225 | CP-000288 |
| XR-FIX-M-I6-DNS-B | 独立交叉评审 FIX-M-I6-DNS-B（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | I6 |  | TR-001853 | CP-000389 |
| XR-FIX-M-I6-E | 交叉评审 FIX-M-I6-E 日志脱敏白名单、键名与 ID 字段清洗、security.txt 注入拒绝（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FIX-M-I6-E |  |  | TR-000240 | CP-000314 |
| XR-FIX-M-I6-F | 交叉评审 FIX-M-I6-F（实现分支 claude/project-thread-du7ewm-m，PR #65） | review | P3 | FIX-M-I6-F |  |  | TR-000268 | CP-000371 |
| XR-FIX-M-J3 | 交叉评审 FIX-M-J3（修复 claude、原实现 gemini → 评审须为 codex） | review | P1 | FIX-M-J3 |  |  | TR-000218 | CP-000275 |
| XR-FIX-M-J3-B | 交叉评审 FIX-M-J3-B 注入规则误报与 ReDoS、聊天议价留资、模型评估未验证标注、注入门禁误报率（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P0 | FIX-M-J3-B |  |  | TR-000251 | CP-000333 |
| XR-FIX-M-J3-C | 独立交叉评审 FIX-M-J3-C（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 | FIX-M-J3-C | J3 |  | TR-001879 | CP-000390 |
| XR-FIX-M-J4 | 交叉评审 FIX-M-J4（修复 claude、原实现 gemini → 评审须为 codex）（XR 评审报告已合入 main（docs/engineering/reviews/FIX-M-J4-cross-review.md）） | review | P1 | FIX-M-J4 |  |  | TR-001716 | CP-000388 |
| XR-FIX-M-J4-BOOT-B | 交叉评审 FIX-M-J4-BOOT-B（实现分支 claude/project-thread-du7ewm-n，PR #66） | review | P2 | FIX-M-J4-BOOT-B |  |  | TR-000264 | CP-000364 |
| XR-FIX-M-J5 | 交叉评审 FIX-M-J5（实现方 claude：M-J5 开户、停用、删除按租户与动作核对、删除复核、逐步提交、墓碑与租约），由 codex 或 gemini 审 | review | P0 | FIX-M-J5 |  |  | TR-000197 | CP-000266 |
| XR-FIX-M-J5-B | 交叉评审 FIX-M-J5-B 租户数据逐系统导出与导出/删除互斥（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FIX-M-J5-B |  |  | TR-000233 | CP-000302 |
| XR-FIX-M-J5-D | 交叉评审 FIX-M-J5-D 保留期到期清理（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FIX-M-J5-D |  |  | TR-000234 | CP-000302 |
| XR-FIX-M-J5-E | 独立交叉评审 FIX-M-J5-E（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | FIX-M-J5-E | J5 |  | TR-001854 | CP-000389 |
| XR-FIX-M-J5-F | 交叉评审 FIX-M-J5-F 停用不可被开户绕过、停用与开户/恢复互斥、僵尸步骤补停、删除重放复核（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P0 | FIX-M-J5-F |  |  | TR-000231 | CP-000295 |
| XR-FIX-M-J5-G | 交叉评审 FIX-M-J5-G（实现分支 claude/project-thread-du7ewm-j，PR #62） | review | P2 | FIX-M-J5-G |  |  | TR-000263 | CP-000363 |
| XR-FIX-POLICY-CONCURRENCY | 交叉评审 FIX-POLICY-CONCURRENCY：agents-policy.yml 按 PR 并发去重（实现分支 agent/gemini-fix-policy-concurrency）（XR 评审报告已合入 main（docs/engineering/reviews/FIX-POLICY-CONCURRENCY-cross-review.md）） | review | P1 | FIX-POLICY-CONCURRENCY |  |  | TR-001717 | CP-000388 |
| XR-FRZ-04 | 交叉评审 FRZ-04（实现 claude → 评审须为 gemini 或 codex）：数据模型统稿 72 份迁移、会话身份与 RLS 收口 | review | P0 | FRZ-04 |  |  | TR-000143 | CP-000217 |
| XR-FRZ-06 | 交叉评审 FRZ-06（实现 gemini → 评审须为 claude 或 codex）：9 大开源系统与 9 大外部服务共 18 个适配器契约与 builtin/sandbox 实现 | review | P0 | FRZ-06 |  |  | TR-000154 | CP-000244 |
| XR-FRZ-07 | 交叉评审 FRZ-07 九个自托管开源系统真实容器拉起与租户隔离验证（实现 gemini → 评审须为 claude 或 codex）（XR 评审报告已合入 main（docs/engineering/reviews/FRZ-07-cross-review.md）） | review | P2 | FRZ-07 |  |  | TR-000173 | CP-000388 |
| XR-FRZ-08 | 交叉评审 FRZ-08（实现 claude → 评审须为 gemini 或 codex）：统一验收改为执行各包自己的 test 脚本、三个包脚本编号段修正 | review | P0 |  |  |  | TR-000139 | CP-000217 |
| XR-FRZ-09 | 交叉评审 FRZ-09 应用骨架（实现 claude → 评审须为 codex 或 gemini） | review | P0 | FRZ-09 |  |  | TR-000198 | CP-000266 |
| XR-FU-EDITOR-PREVIEW-KEY | 交叉评审 FU-EDITOR-PREVIEW-KEY（实现分支 claude/project-thread-du7ewm-f，PR #57） | review | P1 | FU-EDITOR-PREVIEW-KEY |  |  | TR-000259 | CP-000352 |
| XR-FU-ENG-17-DOCS | 交叉评审 FU-ENG-17-DOCS（实现分支 claude/project-thread-du7ewm-s） | review | P2 | FU-ENG-17-DOCS |  |  | TR-000270 | CP-000373 |
| XR-FU-FRZ-06-SEEDS | 交叉评审 FU-FRZ-06-SEEDS（实现分支 claude/project-thread-du7ewm-e，PR #56） | review | P1 | FU-FRZ-06-SEEDS |  |  | TR-000258 | CP-000351 |
| XR-FU-FRZ-09-A | 交叉评审 FU-FRZ-09-A（实现分支 claude/project-thread-du7ewm-xr → 由另一个会话评审）：验证码表与会话表上限、CLI 符号链接 | review | P2 | FU-FRZ-09-A |  |  | TR-000269 | CP-000372 |
| XR-FU-HMAC-CTRL-CHARS | 交叉评审 FU-HMAC-CTRL-CHARS（实现分支 claude/project-thread-du7ewm-i，PR #60） | review | P2 | FU-HMAC-CTRL-CHARS |  |  | TR-000262 | CP-000362 |
| XR-FU-M-I6-PDF-NORMALIZE | 独立交叉评审 FU-M-I6-PDF-NORMALIZE（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P2 | FU-M-I6-PDF-NORMALIZE | I6 |  | TR-001880 | CP-000390 |
| XR-FU-M-J4-BOOT | 交叉评审 FU-M-J4-BOOT 启动守卫接入后台、官网、运营台（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FU-M-J4-BOOT |  |  | TR-000235 | CP-000303 |
| XR-FU-M-J5-B-TAIL | 交叉评审：FU-M-J5-B-TAIL 租户导出 L1-L7 余项治理（XR 评审报告已合入 main（docs/engineering/reviews/FU-M-J5-B-TAIL-cross-review.md）） | review | P2 |  |  |  | TR-001718 | CP-000388 |
| XR-FU-M-J5-D-TAIL | 独立交叉评审 FU-M-J5-D-TAIL（APPROVED）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P2 | FU-M-J5-D-TAIL | J5 |  | TR-001855 | CP-000389 |
| XR-FU-M-J5-G-TAIL | 复核租户流程的重试归属与审计（PR #114 补登）（XR 评审报告已合入 main（docs/engineering/reviews/FU-M-J5-G-TAIL-cross-review.md）） | review | P2 |  |  |  | TR-001719 | CP-000388 |
| XR-FU-SITESPEC-PATCH-SIZE | 交叉评审 FU-SITESPEC-PATCH-SIZE sitespec 补丁规模上限、增量记账与深度上限（实现分支 claude/project-thread-0zpn2c → 评审须为另一会话的分支） | review | P1 | FU-SITESPEC-PATCH-SIZE |  |  | TR-000260 | CP-000353 |
| XR-G1-BUYER-PAGEVIEW-BEACON | 独立交叉评审 G1-BUYER-PAGEVIEW-BEACON（PR #1710）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | G1-BUYER-PAGEVIEW-BEACON | G1 |  | TR-001856 | CP-000389 |
| XR-G3-INQUIRY-DIGEST-BRIDGE | 独立交叉评审 G3-INQUIRY-DIGEST-BRIDGE（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | G3 |  | TR-001857 | CP-000389 |
| XR-H1-POLICY-ROUTE-KEY | 独立交叉评审 H1-POLICY-ROUTE-KEY（XR 评审报告已合入 main（docs/engineering/reviews/H1-POLICY-ROUTE-KEY-cross-review.md）） | review | P1 |  | H1 |  | TR-001720 | CP-000388 |
| XR-H2-APPROVAL-STEP-LINK | 独立交叉评审 H2-APPROVAL-STEP-LINK（PR #1709）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 | H2-APPROVAL-STEP-LINK | H2 |  | TR-001858 | CP-000389 |
| XR-I6-SCHEDULER-DIAGNOSTIC-MINIMIZATION | 独立交叉评审 I6-SCHEDULER-DIAGNOSTIC-MINIMIZATION（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | I6 |  | TR-001859 | CP-000389 |
| XR-I6-SCHEDULER-FAILURE-ISOLATION | 独立交叉评审 I6-SCHEDULER-FAILURE-ISOLATION（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001881 | CP-000390 |
| XR-I6-SCHEDULER-HOST-LOOKUP-ISOLATION | 独立交叉评审 I6-SCHEDULER-HOST-LOOKUP-ISOLATION（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001882 | CP-000390 |
| XR-I6-SCHEDULER-INQUIRY-RECEIPT | 独立交叉评审 I6-SCHEDULER-INQUIRY-RECEIPT（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001883 | CP-000390 |
| XR-I6-SCHEDULER-LEASE-GENERATION | 独立交叉评审 I6-SCHEDULER-LEASE-GENERATION（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001884 | CP-000390 |
| XR-I6-SCHEDULER-PROBE-ISOLATION | 独立交叉评审 I6-SCHEDULER-PROBE-ISOLATION（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001885 | CP-000390 |
| XR-I6-SCHEDULER-PUBLISHED-ENROLLMENT | 独立交叉评审 I6-SCHEDULER-PUBLISHED-ENROLLMENT（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001886 | CP-000390 |
| XR-I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap | 独立交叉评审 I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001887 | CP-000390 |
| XR-I6-SCHEDULER-PUBLISHED-HOST | 独立交叉评审 I6-SCHEDULER-PUBLISHED-HOST（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I6 |  | TR-001888 | CP-000390 |
| XR-I7-WWW-SIGNUP-HANDOFF | 独立交叉评审 I7-WWW-SIGNUP-HANDOFF（PR #1245）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I7 |  | TR-001921 | CP-000396 |
| XR-INQ-NOTIFICATION-RECOVERY-MOUNT | 独立交叉评审 INQ-NOTIFICATION-RECOVERY-MOUNT（PR #1421）（XR 评审报告已合入 main（docs/engineering/reviews/INQ-NOTIFICATION-RECOVERY-MOUNT-cross-review.md）） | review | P1 |  | D2 |  | TR-001721 | CP-000388 |
| XR-J4-ADMIN-STAGED-ARTIFACT-BUILD | 独立交叉评审 J4-ADMIN-STAGED-ARTIFACT-BUILD（XR 评审报告已合入 main（docs/engineering/reviews/J4-ADMIN-STAGED-ARTIFACT-BUILD-cross-review.md）） | review | P1 |  | J4 |  | TR-001722 | CP-000388 |
| XR-J4-CANARY-ERROR-RATE-BOUND | 独立交叉评审 J4-CANARY-ERROR-RATE-BOUND（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001896 | CP-000391 |
| XR-J4-CANARY-INVALID-TELEMETRY-AUDIT | 独立交叉评审 J4-CANARY-INVALID-TELEMETRY-AUDIT（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001897 | CP-000391 |
| XR-J4-CANARY-STAGE-ORDER | 独立交叉评审 J4-CANARY-STAGE-ORDER（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001902 | CP-000392 |
| XR-J4-CHANGE-EMPTY-STATEMENT | 独立交叉评审 J4-CHANGE-EMPTY-STATEMENT（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001903 | CP-000392 |
| XR-J4-CHANGE-RESTORE-PROOF | 独立交叉评审 J4-CHANGE-RESTORE-PROOF（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001913 | CP-000394 |
| XR-J4-DUAL-WRITE-PHASE-GUARD | 独立交叉评审 J4-DUAL-WRITE-PHASE-GUARD（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001914 | CP-000394 |
| XR-J4-ENV-KEY-DIAGNOSTIC | 独立交叉评审 J4-ENV-KEY-DIAGNOSTIC（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 | J4-ENV-KEY-DIAGNOSTIC | J4 |  | TR-001922 | CP-000396 |
| XR-J4-MIGRATION-UPGRADE-PREFLIGHT | 独立交叉评审：J4 迁移前滚预检（实现分支 agent/dot1-j4-migration-upgrade-preflight）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 | J4-MIGRATION-UPGRADE-PREFLIGHT | J4 |  | TR-000415 | CP-000387 |
| XR-LAUNCH-P0-ADMIN-CORE-WIRING | 独立交叉评审：商户后台 5 核心操作页接真库 PostgreSQL API（评审 #1213，禁 agy1 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | I3 |  | TR-000416 | CP-000387 |
| XR-LAUNCH-P0-INQUIRY-WORKER-PG | 独立交叉评审：买家站 storefront-worker 询盘与举报直连真库闭环（评审 #1212，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | D1 |  | TR-000417 | CP-000387 |
| XR-LAUNCH-P0-PUBLISH-ATOMIC-EDGE | 独立交叉评审：后台发布 DB 事务与静态产物原子落盘闭环（评审 #1215，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | C6 |  | TR-000418 | CP-000387 |
| XR-LAUNCH-P0-TESTSERVER-STOREFRONT | 独立交叉评审：测试服买家站运行入口、B-017 启动守卫与双端健康探针（评审 #1218，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | J4 |  | TR-000419 | CP-000387 |
| XR-LAUNCH-REAL-PG-E2E | 独立交叉评审：真库 PostgreSQL 双主链路端到端验收套件（评审 #1222，禁 swarm 自审）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | J4 |  | TR-000420 | CP-000387 |
| XR-LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT | 独立交叉评审 LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT（实现 gemini-swarm → 评审 gemini-agy4）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | J4 |  | TR-000421 | CP-000387 |
| XR-M-I6 | 交叉评审 M-I6 可观测性、演练账本真库与安全工程（实现 gemini → 评审须为 claude 或 codex） | review | P1 | M-I6 |  |  | TR-000159 | CP-000249 |
| XR-M-J3 | 交叉评审 M-J3 九层测试金字塔、六十模块覆盖与跨九系统隔离质量门禁（实现 gemini → 评审须为 claude 或 codex） | review | P0 | M-J3 |  |  | TR-000156 | CP-000246 |
| XR-M-J4 | 交叉评审 M-J4 四套环境治理、真库功能开关、三步变更与金丝雀自动回滚演练（实现 gemini → 评审须为 claude 或 codex） | review | P0 | M-J4 |  |  | TR-000157 | CP-000247 |
| XR-M-J5 | 交叉评审 M-J5 开源组件选用与治理真库编排（实现 gemini → 评审须为 claude 或 codex） | review | P0 | M-J5 |  |  | TR-000158 | CP-000248 |
| XR-OPS-APPEAL-REVIEW-WORKBENCH | 独立交叉评审 OPS-APPEAL-REVIEW-WORKBENCH（PR #1303）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I2 |  | TR-001889 | CP-000390 |
| XR-OPS-AUTOMATION-PAUSE-RESUME | 独立交叉评审 OPS-AUTOMATION-PAUSE-RESUME（PR #1396）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-AUTOMATION-PAUSE-RESUME-cross-review.md）） | review | P1 |  | I1 |  | TR-001723 | CP-000388 |
| XR-OPS-CHARGEBACK-CASE | 独立交叉评审 OPS-CHARGEBACK-CASE（PR #1411）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-CHARGEBACK-CASE-cross-review.md）） | review | P1 |  | E4 |  | TR-001724 | CP-000388 |
| XR-OPS-COMPLIANCE-REGISTRY | 独立交叉评审 OPS-COMPLIANCE-REGISTRY（PR #1410）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-COMPLIANCE-REGISTRY-cross-review.md）） | review | P1 |  | I5 |  | TR-001725 | CP-000388 |
| XR-OPS-DISPUTE-EVIDENCE-PG | 独立交叉评审 OPS-DISPUTE-EVIDENCE-PG（实现 gemini-agy4 → 评审 gemini-agy6）：O32 拒付证据清单 PG 仓储（XR 评审报告已合入 main（docs/engineering/reviews/OPS-DISPUTE-EVIDENCE-PG-cross-review.md）） | review | P1 |  | I1 |  | TR-001726 | CP-000388 |
| XR-OPS-DSAR-CASE-WORKFLOW | 独立交叉评审 OPS-DSAR-CASE-WORKFLOW（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-DSAR-CASE-WORKFLOW-cross-review.md）） | review | P1 |  | I5 |  | TR-001727 | CP-000388 |
| XR-OPS-DSAR-OFFBOARDING-NOTICES-UI | 独立交叉评审 OPS-DSAR-OFFBOARDING-NOTICES-UI（PR #1312）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I5 |  | TR-001890 | CP-000390 |
| XR-OPS-DUAL-REVIEW-GATE | 独立交叉评审 OPS-DUAL-REVIEW-GATE（PR #1294）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P0 |  | I1 |  | TR-001860 | CP-000389 |
| XR-OPS-ENFORCEMENT-ACTIONS | 独立交叉评审 OPS-ENFORCEMENT-ACTIONS（PR #1382）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-ENFORCEMENT-ACTIONS-cross-review.md）） | review | P1 |  | I2 |  | TR-001728 | CP-000388 |
| XR-OPS-ENFORCEMENT-KYB-CONFLICT-UI | 独立交叉评审 OPS-ENFORCEMENT-KYB-CONFLICT-UI（PR #1306）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I2 |  | TR-001891 | CP-000390 |
| XR-OPS-JIT-TENANT-ACCESS | 独立交叉评审 OPS-JIT-TENANT-ACCESS（PR #1298）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P0 |  | I1 |  | TR-001861 | CP-000389 |
| XR-OPS-KYB-PROCESSING-API-WIRE | 独立交叉评审 OPS-KYB-PROCESSING-API-WIRE（实现 gemini-swarm → 评审 gemini-agy6）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-KYB-PROCESSING-API-WIRE-cross-review.md）） | review | P1 |  | I1 |  | TR-001729 | CP-000388 |
| XR-OPS-KYB-REVIEW-VERSIONED | 独立交叉评审 OPS-KYB-REVIEW-VERSIONED（PR #1380）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-KYB-REVIEW-VERSIONED-cross-review.md）） | review | P1 |  | I1 |  | TR-001730 | CP-000388 |
| XR-OPS-LAUNCH-POLISH | 独立交叉评审 OPS-LAUNCH-POLISH（PR #1236）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I1 |  | TR-001923 | CP-000396 |
| XR-OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI | 独立交叉评审 OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI（PR #1321）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | I5 |  | TR-001862 | CP-000389 |
| XR-OPS-MIG-KYB-CASE-VERSION | 独立交叉评审 OPS-MIG-KYB-CASE-VERSION（实现 gemini-agy4 → 评审 gemini-agy6）：1016 kyb_case.version 乐观锁迁移与 PG 仓储（XR 评审报告已合入 main（docs/engineering/reviews/OPS-MIG-KYB-CASE-VERSION-cross-review.md）） | review | P1 |  | I1 |  | TR-001731 | CP-000388 |
| XR-OPS-MIG-PROCESSING-ACTIVITY | 独立交叉评审 OPS-MIG-PROCESSING-ACTIVITY（实现 gemini-agy4 → 评审 gemini-agy6）：1017 O30 数据地图只追加表迁移与 O46.MAP 仓储（XR 评审报告已合入 main（docs/engineering/reviews/OPS-MIG-PROCESSING-ACTIVITY-cross-review.md）） | review | P1 |  | I5 |  | TR-001732 | CP-000388 |
| XR-OPS-NAV-FIGMA-ALIGN | 独立交叉评审 OPS-NAV-FIGMA-ALIGN（PR #1252）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I1 |  | TR-001918 | CP-000395 |
| XR-OPS-NOTICE-AUTHORITY-FLOW | 独立交叉评审 OPS-NOTICE-AUTHORITY-FLOW（PR #1412）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-NOTICE-AUTHORITY-FLOW-cross-review.md）） | review | P1 |  | I2 |  | TR-001733 | CP-000388 |
| XR-OPS-QUEUES-TICKETS-PG | 独立交叉评审 OPS-QUEUES-TICKETS-PG（PR #1304）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P0 |  | I1 |  | TR-001863 | CP-000389 |
| XR-OPS-STAFF-ACTION-AUDIT-PG | 独立交叉评审 OPS-STAFF-ACTION-AUDIT-PG（PR #1408）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | I1 |  | TR-000422 | CP-000387 |
| XR-OPS-TENANT-360-READ-PG | 独立交叉评审 OPS-TENANT-360-READ-PG（PR #1394）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | I1 |  | TR-000423 | CP-000387 |
| XR-OPS-TENANT-OFFBOARD-WORKFLOW | 独立交叉评审 OPS-TENANT-OFFBOARD-WORKFLOW（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-TENANT-OFFBOARD-WORKFLOW-cross-review.md）） | review | P1 |  | I5 |  | TR-001734 | CP-000388 |
| XR-OPS-WALLET-ADJUST-METERING | 独立交叉评审 OPS-WALLET-ADJUST-METERING（PR #1379）（XR 评审报告已合入 main（docs/engineering/reviews/OPS-WALLET-ADJUST-METERING-cross-review.md）） | review | P1 |  | I1 |  | TR-001735 | CP-000388 |
| XR-QUOTE-PAY-AC-AFTER-STATES | 独立交叉评审 QUOTE-PAY-AC-AFTER-STATES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/QUOTE-PAY-AC-AFTER-STATES-cross-review.md）） | review | P1 |  | C7 |  | TR-001736 | CP-000388 |
| XR-QUOTE-PAY-AC-CHECKOUT-STATES | 独立交叉评审 QUOTE-PAY-AC-CHECKOUT-STATES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/QUOTE-PAY-AC-CHECKOUT-STATES-cross-review.md）） | review | P1 | QUOTE-PAY-AC-CHECKOUT-STATES | C7 |  | TR-001737 | CP-000388 |
| XR-QUOTE-PAY-AC-OUTCOME-STATES | 独立交叉评审 QUOTE-PAY-AC-OUTCOME-STATES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/QUOTE-PAY-AC-OUTCOME-STATES-cross-review.md）） | review | P1 |  | C7 |  | TR-001738 | CP-000388 |
| XR-QUOTE-PAY-AC-QUOTE-STATES | 独立交叉评审 QUOTE-PAY-AC-QUOTE-STATES（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/QUOTE-PAY-AC-QUOTE-STATES-cross-review.md）） | review | P1 | QUOTE-PAY-AC-QUOTE-STATES | C7 |  | TR-001739 | CP-000388 |
| XR-REFERRAL-ADMIN-UI | 独立交叉评审 REFERRAL-ADMIN-UI（XR 评审报告已合入 main（docs/engineering/reviews/REFERRAL-ADMIN-UI-cross-review.md）） | review | P1 |  | I7 |  | TR-001740 | CP-000388 |
| XR-REFERRAL-DB | 独立交叉评审 REFERRAL-DB（XR 评审报告已合入 main（docs/engineering/reviews/REFERRAL-DB-cross-review.md）） | review | P1 |  | I7 |  | TR-001741 | CP-000388 |
| XR-REFERRAL-OPS-CONFIG | 独立交叉评审 REFERRAL-OPS-CONFIG（XR 评审报告已合入 main（docs/engineering/reviews/REFERRAL-OPS-CONFIG-cross-review.md）） | review | P1 |  | A5 |  | TR-001742 | CP-000388 |
| XR-REFERRAL-SIGNUP-OPEN | 独立交叉评审 REFERRAL-SIGNUP-OPEN（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/REFERRAL-SIGNUP-OPEN-cross-review.md）） | review | P1 |  | A1 |  | TR-001743 | CP-000388 |
| XR-RENDERER-BUYER-RTL-THEME-QA | 独立交叉评审 RENDERER-BUYER-RTL-THEME-QA（PR #1270）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C1 |  | TR-001906 | CP-000393 |
| XR-SEC-B017-PROD-PROFILE-FAIL-CLOSED | 独立交叉评审 SEC-B017-PROD-PROFILE-FAIL-CLOSED（PR #1276）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | J4 |  | TR-001904 | CP-000392 |
| XR-SEC-CSP-HEADERS | 独立交叉评审 SEC-CSP-HEADERS（XR 评审报告已合入 main（docs/engineering/reviews/SEC-CSP-HEADERS-cross-review.md）） | review | P1 |  | I2 |  | TR-001744 | CP-000388 |
| XR-SEO-PAGE-META-PERSIST | 独立交叉评审 SEO-PAGE-META-PERSIST（PR #1420）（XR 评审报告已合入 main（docs/engineering/reviews/SEO-PAGE-META-PERSIST-cross-review.md）） | review | P1 |  | C9 |  | TR-001745 | CP-000388 |
| XR-SEO-REDIRECT-PERSIST | 独立交叉评审 SEO-REDIRECT-PERSIST（PR #1417）（XR 评审报告已合入 main（docs/engineering/reviews/SEO-REDIRECT-PERSIST-cross-review.md）） | review | P1 |  | C9 |  | TR-001746 | CP-000388 |
| XR-SITE-DELIVERY-SCHEDULE-UI | 独立交叉评审 SITE-DELIVERY-SCHEDULE-UI（PR #1246）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C6 |  | TR-001924 | CP-000396 |
| XR-SITE-DOMAIN-TLS-ROLLBACK-PG | 独立交叉评审 SITE-DOMAIN-TLS-ROLLBACK-PG（PR #1280）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | C6 |  | TR-001898 | CP-000391 |
| XR-TPL-T01-LIGHTING-8P | 独立交叉评审 TPL-T01-LIGHTING-8P（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/TPL-T01-LIGHTING-8P-cross-review.md）） | review | P1 |  | TPL |  | TR-001747 | CP-000388 |
| XR-TPL-T02-APPLIANCE-8P | 独立交叉评审 TPL-T02-APPLIANCE-8P（实现 gemini-agy2 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/TPL-T02-APPLIANCE-8P-cross-review.md）） | review | P1 |  | TPL |  | TR-001748 | CP-000388 |
| XR-TXDOC-RECEIPT-REFUND-ZHTW | 独立交叉评审 TXDOC-RECEIPT-REFUND-ZHTW（PR #1413）（XR 评审报告已合入 main（docs/engineering/reviews/TXDOC-RECEIPT-REFUND-ZHTW-cross-review.md）） | review | P1 |  | E1 |  | TR-001749 | CP-000388 |
| XR-WWW-HOME-REDESIGN | 独立交叉评审 WWW-HOME-REDESIGN（实现 gemini-agy3 → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/WWW-HOME-REDESIGN-cross-review.md）） | review | P1 |  | I7 |  | TR-001750 | CP-000388 |
| XR-WWW-JOIN-OPEN-SIGNUP | 独立交叉评审 WWW-JOIN-OPEN-SIGNUP（实现 gemini-referral → 评审 gemini-agy4）（XR 评审报告已合入 main（docs/engineering/reviews/WWW-JOIN-OPEN-SIGNUP-cross-review.md）） | review | P1 |  | I7 |  | TR-001751 | CP-000388 |
| XR-WWW-LAUNCH-POLISH | 独立交叉评审 WWW-LAUNCH-POLISH（PR #1235）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I7 |  | TR-001925 | CP-000396 |
| XR-WWW-MARKETING-SIGNUP-PLANS-UI | 独立交叉评审 WWW-MARKETING-SIGNUP-PLANS-UI（PR #1266）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I7 |  | TR-001907 | CP-000393 |
| XR-WWW-SIGNUP-INVITE-WIRE | 独立交叉评审 WWW-SIGNUP-INVITE-WIRE（PR #1386）（主线代码、锁测或评审产物已核实落盘，总控台账一次性平账归档） | review | P0 |  | A1 |  | TR-000424 | CP-000387 |
| XR-WWW-STATUS-404-CODE | 独立交叉评审 WWW-STATUS-404-CODE（PR #1293）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I7 |  | TR-001892 | CP-000390 |
| XR-WWW-STATUS-INCIDENTS | 独立交叉评审 WWW-STATUS-INCIDENTS（PR #1259）（主线源码、锁定验收测试与异体六维交叉评审均已 100% 合入落盘，全仓台账 100% 终局清零核销） | review | P1 |  | I7 |  | TR-001908 | CP-000393 |
| XR-WWW-TEMPLATES-HELP-DETAIL-UI | 独立交叉评审 WWW-TEMPLATES-HELP-DETAIL-UI（PR #1318）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P1 |  | I7 |  | TR-001864 | CP-000389 |
| XR-WWW-W08-TOKEN-CONSUME | 独立交叉评审 WWW-W08-TOKEN-CONSUME（PR #1296）（主线源码、锁定验收测试与独立交叉评审均已合入落盘，静默窗口总控终局平账核销） | review | P0 |  | I7 |  | TR-001865 | CP-000389 |
