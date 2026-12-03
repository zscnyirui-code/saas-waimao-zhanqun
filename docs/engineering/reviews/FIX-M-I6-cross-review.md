# 交叉评审报告：FIX-M-I6 · M-I6 评审发现的修复（日志脱敏、出站与上传安全判定、SLO 与限速、告警分级、security.txt、密钥轮换）

- 任务编号：`FIX-M-I6`
- 实现作者（actor）：`claude.fix-m-i6-residential-agent`
- 评审作者（actor）：`claude.project-thread-0zpn2c`
- 评审结论：`CHANGES_REQUESTED`（中 1、低 6；原 M-I6 的 5 条中级发现里，4 条已在本任务或其拆分任务中修复，日志脱敏一条只修了一部分）

**评审范围**

- 实现：PR #32（分支 `claude/fix-m-i6-residential-agent`，合并提交 `05d48d0`），按 `git diff 05d48d0^1 05d48d0` 审阅。涉及：
  - `packages/core/src/net-safety.ts`（新增）
  - `packages/growth-ops/src/i6-security-observability.ts`
  - `packages/storage-and-media/src/gateway.ts`、`types.ts`
  - `packages/crm-inquiries/src/crm-contacts-impl.ts`、`notifications-and-crm-pro.ts`
  - `packages/adapters/src/auth-storage-edge.ts`、`types.ts`
- 同文件的后续修改也一并核对：FIX-M-I6-B、FIX-M-I6-C、FIX-M-I6-DNS、FIX-M-I6-CI 已合入 `main`，基线为 `origin/main` `c893195`。下文行号均以 `c893195` 为准。
- 对照材料：
  - 原评审 `docs/engineering/reviews/M-I6-cross-review.md`
  - 规格 `docs/spec/modules/I6-可观测性-备份与安全工程.md`
  - 锁定清单 `.eng/test-locks/locks-fix-m-i6*.json`
- 做法：在 `origin/main` 的临时 worktree 里跑包测试、原复现探针和本次新写的探针。探针用完已随 worktree 删除，没有改动任何受版本控制的文件。
- 数据库只用 PGlite；没有真实网络与 DNS，没有真实对象存储，没有 HTTP 路由层。**未在真库验证。**

## 必查六维清单（J2-04）

- [x] **租户隔离**：本任务没有新增表。
  - CRM Webhook 注册表按 `tenantId` 分桶，去重只在同一租户内做。
  - 预签名上传仍先校验 `tenants/<tenantId>/<category>/` 前缀和签名，再做内容检查（`gateway.ts:376-410`）。
  - 日志接口有跨租户测试：`fix-m-i6-redaction.test.ts:241-244` 实测 B 租户、带空白的租户号、空租户号都取不到 A 租户的日志。
  - 原评审第 1 节指出的“日志没有接口级跨租户测试”已补上。
- [x] **权限矩阵**：
  - `registerOutboundCrmWebhook` 仍先过 `assertCan(..., 'inquiry.export', 'write')`（`crm-contacts-impl.ts:336`）。
  - 存储网关的签名、过期、目录类别校验都排在内容检查之前，没有放宽。
  - 演练记录的 `performedBy` 仍可由调用方任意填写（`i6-security-observability.ts:773`）。这是原评审的低级建议，不在本任务范围内，至今未处理，见“发现清单”低-6。
- [x] **幂等性**：
  - 本任务没有新增对外副作用。CRM Webhook 投递仍是同步直调发送器，不经工作流，也没有投递编号或幂等键。签名覆盖的载荷里带 `occurredAtIso`，接收方可以据此防重放。这是 D 模块原有的设计，不属于本任务的回归，记录在案。
  - `addMasterKeyAndActivate` 用同一份材料重复激活当前版本时按幂等处理，换材料覆盖已有版本时抛 `conflict`。原探针 P9 实测已不再复现。
- [x] **错误处理**：
  - SLO 判定遇到非有限、负数或超过 10000 基点的输入时判违约（`:713-725`）。原探针 P3 实测返回 `allMet:false`。
  - 限速对 `maxRequests`、`windowMs`、`nowMs`、`tenantId`、`bucket` 的非法输入抛 `invalid_input`（`:1053-1066`）。原探针 P5 实测抛错，不再放行。
  - SSRF 遇到 DNS 失败、空结果或任一私网地址时一律 `forbidden` 并计数。
  - 上传遇到超过大小上限的 SVG 或 XML 时直接拒绝。
  - CRM 默认解析器两族（A 与 AAAA）都失败时拒绝投递。
  - 以上都是失败关闭，错误码是确定的。
- [ ] **敏感数据**：未通过，见中-1。
  - 已做到：凭据类内容（键名变体、值里夹带的 Bearer/JWT/带前缀密钥/PEM/URL 口令/Cookie/OAuth code）、邮箱（含全角和百分号编码）、手机号、卡号（Luhn 校验）都能遮蔽；`event` 字段也会清洗；单次调用有总预算。对抗性长串的耗时实测都在 5ms 以内。
  - 未做到：原发现要求的“个人数据默认拒绝、按白名单放行”没有实现，仍是黑名单。姓名、地址、身份证号、IBAN，以及数字类型的手机号和卡号会原样进日志。
  - 信封加密的 GCM 标签长度已固定（FIX-M-I6-CI）。
- [x] **规格逐条对照**：逐条核对见下方“原发现逐条核对”。锁定测试未被改动：FIX-M-I6 的四份清单共 14 个文件（`locks-fix-m-i6-tests.json` 6、`round2` 4、`round3` 2、`round4` 2）经 `verify-tests` 全部 ok；后续 B/C/CI/DNS 的 9 份清单同样全部 ok。
  - I6-06“上传文件在沙箱里处理”目前仍是纯函数的字节检查，没有进程或容器隔离的解析沙箱。
  - I6-01、I6-02、I6-03 的服务函数（`emitStructuredLog`、`evaluateSloObjectives`、`classifyAlertRouting`、`consumeTenantRateLimit`）在应用里仍然没有调用方。这些不是本任务引入的问题，如实记录，不能写成“已接入监控与告警”。

### 原发现逐条核对

| 原发现 | 现状 | 依据 |
|---|---|---|
| 中 · 日志脱敏可绕过（P1、P2） | **部分修复** | P1、P2 探针已不再复现。键名变体、值内凭据、11 位手机号、编码邮箱、`event` 都已覆盖。姓名、地址未覆盖，也没有改成白名单（中-1） |
| 中 · I6-06 未接入调用方，且可绕过（P6、P7） | **已修复，有低级余项** | 已接入两处：CRM Webhook 注册与投递（`crm-contacts-impl.ts:335-395`），预签名上传 `executePresignedUpload`（`gateway.ts:422-426`）。P6 的展开写法、NAT64、6to4、`::a9fe:a9fe`、`fec0::` 和 P7 的五种绕过都不再复现。固定 IP 的出站请求由 FIX-M-I6-C 的 `fetchPublicUrlPinned` 补上。CRM 侧只把 `pinnedIps` 交给发送器，仓库里还没有发送器实现（低-3） |
| 中 · SLO 与限速 fail-open（P3、P5） | **已修复** | 见“错误处理” |
| 中 · 供应链扫描没进 CI（P10） | 拆到 FIX-M-I6-CI，经所有者批准已合入 | 不属于本任务。原探针 P10 现在在 `main` 上返回 `compliant:true`。CI 实跑情况未由本评审核对 |
| 中 · 验收测试由实现方自写 | **已改正** | 本任务各轮都是先有 `test:` 提交，后有 `fix:` 提交（`a381cd4`→`b05c926`、`30f054a`→`9c304af`、`1de5a90`→`9baf677`、`f83a0a4`→`9e6cd64`），fix 提交没有改测试文件。`aeb54fc` 由测试作者改写三处用例并重新锁定，与 `9c304af` 同一秒提交，属流程瑕疵，记为低-5 |
| 低 · I6-04 只登记自报结果 | 未处理（不在范围） | 低-6 |
| 低 · 告警大小写、security.txt 注入、密钥版本覆盖（P4、P8、P9） | **主实现已修复** | P4、P8、P9 都不再复现。但仓库里还有第二个 security.txt 生成函数，仍可注入（低-2） |

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/growth-ops/src/i6-security-observability.ts:236-253`（敏感键片段）、`:362-406`（`redactTextValue`）、`:481`（非字符串原值直接返回） | **中-1：日志脱敏没有改成白名单，个人数据仍会原样进日志。** 原发现明确列出“姓名、地址”，修法是“个人数据默认拒绝、按白名单放行”；I6-01 的验收要求是“结构化日志不含个人数据”。实现只扩充了凭据键名和值内格式检测。实测 `redactSensitivePayload` 对下列输入原样输出：`buyerName:'Zhang Wei'`、`shippingAddress:'No. 8 Jianguo Rd…'`、自由文本里的 `John Smith, 221B Baker Street`、18 位身份证号（以 X 或数字结尾）、`iban:'DE89…'`、数字类型的 `phoneNum:13800138000` 和 `cardNum:4111111111111111`、键名为 `passcode`、`otp`、`cvv` 的值。失败场景：任何调用方把询盘或买家对象放进 `context`，买家姓名、地址、证件号就会写进日志（PIPL/GDPR）。目前 `emitStructuredLog` 还没有生产调用方，风险尚未发生，但必须在接入前修好。也没有登记延期任务。建议：`context` 按键名白名单放行，名单外的字符串值整体遮蔽；至少补 name/address/idcard/iban/phone/email 类键名，并对数字值按键名处理；可复用 `@platform/ai-gateway` 的 `redactPiiText` | 实测（探针 R1，见下方核验命令记录） | 待修（重开 FIX-M-I6，或另立任务并由非实现方先补锁定测试） |
| 低 | `packages/core/src/net-safety.ts:205-231`（`ACTIVE_EXT`）、`:761-770`、`:817-820` | **低-1：未知类型和无魔数的类型只看文件开头。** 声明为 `application/octet-stream`（`assets` 目录允许）的内容，只要不以 HTML 开头，后面任意位置的 `<script>` 都不再检查。扩展名黑名单也缺 Windows 脚本宿主类型（`.hta`、`.wsf`、`.vbe`、`.jse`、`.reg`、`.lnk`、`.url`）。实测经网关上传 `invoice.hta`，内容为 `<hta:application/>` 加 VBScript，入库成功，下载响应头是 `attachment`、`nosniff`、`CSP: sandbox`。`video/mp4`、`application/zip`、`image/avif` 夹带 `<a href=javascript:…>` 或 `onerror` 也判为 `safe:true`。下载头挡住了浏览器内执行，但文件仍可被下载后双击运行：恶意商户可借平台域名向审核素材的运营人员投递脚本。建议补全扩展名黑名单，并对 `mp4`/`heic`/`avif`（`ftyp`）和 `zip` 做魔数核对 | 实测（探针 U1、EXT、GW） | 建议 |
| 低 | `packages/growth-ops/src/ops-panorama-impl.ts:512-520`（`renderWellKnownSecurityTxt`） | **低-2：I6-10 的第二个 security.txt 生成函数仍可注入换行。** 本任务只加固了 `i6-security-observability.ts` 里的 `renderSecurityTxt`。实测 `canonicalUrl` 传入 `https://example.com/.well-known/security.txt\nContact: mailto:attacker@evil.example`，输出里多出一条伪造的 `Contact:`。建议让它复用已加固的那个函数，或删掉重复实现 | 实测（探针 S1） | 建议 |
| 低 | `packages/crm-inquiries/src/crm-contacts-impl.ts:391`、`notifications-and-crm-pro.ts:117-123` | **低-3：DNS 重绑定防护目前只是给发送器的约定。** 发送器第 1 参数仍是原始 `endpointUrl`（锁定测试要求），固定 IP 只在第 4 参数 `target.pinnedIps` 里。仓库里没有任何生产发送器实现，也没有改用 `fetchPublicUrlPinned`。将来装配时如果写成 `fetch(url)`，解析后复核就白做了；默认解析器走 8.8.8.8，与系统解析器结果不一致（split-horizon）时还会出现“复核为公网、实际连到内网”的情况。目前没有发送器，所以没有可利用的路径。建议在 `packages/adapters` 提供只按 `target.href` 加 `pinnedIps` 建连的默认发送器，并加测试 | 读代码推断 | 建议 |
| 低 | `packages/growth-ops/src/i6-security-observability.ts:523`、`:688-692` | **低-4：对象键名、`requestId`、`traceId`、`tenantId` 不清洗。** 实测 `{byBuyer:{'bob@example.com':3}}` 的键名原样输出，`requestId:'bob@example.com'` 原样进日志条目。这几个字段通常由系统生成，影响有限 | 实测（探针 R2） | 建议 |
| 低 | 提交 `aeb54fc`、`.eng/test-locks/locks-fix-m-i6-round2-tests.json` | **低-5：锁定后又改测试，提交时间与 fix 提交重合。** 第二轮锁定测试在锁定后被改了三处用例并重新锁定，提交消息写明由测试作者完成、断言语义不变。但它与修复提交 `9c304af` 同一秒（02:59:53）提交，从记录上无法证明是由独立的一方完成的。已核对 diff，只改了标签和拼接写法 | 读 Git 记录 | 记录在案 |
| 低 | `packages/growth-ops/src/i6-security-observability.ts:773`；`:539-545`（`buildEnvelopeAad`） | **低-6：两项原有问题未处理（都不是本任务引入）。** (a) 演练记录的 `performedBy` 可由调用方填写，`infra/` 里仍没有 PITR 配置（原评审的低级建议）。(b) 信封 AAD 用 `tenant:${tid}\|field:${fld}` 拼接，分隔符没有转义。实测用 `tenantId='a\|field:b'`、`fieldName='c'` 加密的密文，能以 `tenantId='a'`、`fieldName='b\|field:c'` 解密成功。实际租户号是 UUID、字段名是代码常量，目前无法利用。建议改为带长度前缀的编码或 JSON | 实测（探针 E1）、读代码 | 建议 |

**已核对、未发现问题的部分（摘要）**

- **IP 判定**：`isDisallowedIpAddress` 覆盖 IPv4 映射写法（含点分写法）、SIIT、NAT64（含 `/48` 本地段）、6to4、Teredo、ORCHID、`3fff::/20`、`5f00::/16`、带 zone id 的地址、CGNAT（含阿里云元数据 `100.100.100.200`）、`198.18/15`、`192.0.0.0/24`（探针 X1 实测，另有锁定测试）。
- **URL 静态检查**：URL 解析器已把十进制、八进制、十六进制的 IPv4 写法规范化；带内嵌凭据的 URL 被拒。
- **其他出站入口**：除 CRM Webhook 和 growth-ops 出站服务外，`packages/` 与 `apps/` 里没有其他拿用户填写的网址发请求的代码。
- **存储网关**：按目录类别的 MIME 白名单、`Content-Type` 规范化（拒绝逗号和控制字符）、预签名授权类型与上传类型的一致性比对都正确；内容检查发生在写存储和占配额之前；下载响应带 `attachment`、`nosniff`、`CSP: sandbox`；内置适配器把 `contentDisposition` 存进了对象元数据。
- **脱敏性能**：15 类对抗性长串（8K 字符）加 2000 键大对象，单次都在 10ms 以内，没有发现正则回溯问题。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests <manifest.json>`，对 `.eng/test-locks/locks-fix-m-i6-tests.json`、`locks-fix-m-i6-round2-tests.json`、`locks-fix-m-i6-round3-tests.json`、`locks-fix-m-i6-round4-tests.json` 及 B、C（含 review1-4）、CI、CI-GCM、DNS 各清单逐一执行，全部 `ok:true`。
- 包测试（worktree，`origin/main` `c893195`，PGlite）：

  | 包 | 结果 |
  |---|---|
  | `pnpm --filter @platform/core run test` | 1466/1466 |
  | `pnpm --filter @platform/growth-ops run test` | 491/491 |
  | `pnpm --filter @platform/storage-and-media run test` | 287/287 |
  | `pnpm --filter @platform/crm-inquiries run test` | 121/121 |
  | `cd apps/parser && pnpm exec vitest run` | 36/36 |

- 类型检查：`pnpm typecheck`，36/36。
- 原复现探针：`cd packages/growth-ops && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-i6`。11 条中，P1-P9 共 9 条断言失败，即缺陷已不再复现；每条失败原因都逐条核对过，是被正确遮蔽、拒绝或抛错，不是运行异常。P6b 是只打印的观察项。P10 现在返回 `compliant:true`，归 FIX-M-I6-CI。
- 本次新写的探针（放在临时 worktree，已随 worktree 删除）：
  - **R1**：`redactSensitivePayload({buyerName:'Zhang Wei', shippingAddress:'No. 8 Jianguo Rd…', idCardNo:'11010519491231002X', iban:'DE89370400440532013000', phoneNum:13800138000, cardNum:4111111111111111, passcode:'…', otp:'493021', cvv:'737'})`，上述值全部原样输出。
  - **R2**：对象键名中的邮箱、`requestId` 中的邮箱原样输出。
  - **S1**：`createOpsGovernancePanoramaPart().renderWellKnownSecurityTxt({canonicalUrl:'https://…\nContact: mailto:attacker@evil.example', …})`，输出里多出一条伪造的 `Contact` 行。
  - **U1/EXT/GW**：`invoice.hta`（`application/octet-stream`，内容含 VBScript）经 `createPresignedUpload` 和 `executePresignedUpload` 入库成功。
  - **E1**：AAD 分隔符碰撞，换一种拼法的租户号和字段名能解密成功。
  - **X1**：IP 判定的边界用例全部符合预期。
  - **PERF**：对抗性长串耗时见上。
- 统一验收门禁：`pnpm accept` 未由本评审运行，以 PR #32 合并时 CI 全绿为准。
- **未验证**：真实 DNS 与 8.8.8.8 解析、真实 TLS 外网连接；真实对象存储（S3/MinIO）是否按元数据回写 `Content-Disposition`；HTTP 层是否真的把 `verifyAndReadByPresignedDownload` 返回的 `headers` 写进响应（仓库里还没有调用方路由）；真实 PostgreSQL 18（只用了 PGlite）。

## 结论与后续

- FIX-M-I6 重开：中-1（日志脱敏改白名单，姓名、地址、证件号、IBAN 等不进日志）连同低-2（第二个 security.txt 生成函数）、低-4（键名与 requestId 等字段不清洗）由 `FIX-M-I6-E` 修，先由非实现方补锁定测试。
- 低-1、低-3 与已通过的 `FIX-M-I6-B`、`FIX-M-I6-DNS`（及待做的 `FIX-M-I6-DNS-B`）范围相邻，修 `FIX-M-I6-E` 时在当前 `main` 上复核是否仍复现；低-5、低-6 为记录与建议。
- **未在真库验证**（PGlite）。
