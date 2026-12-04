# C3-PUCK-D 第一批：AI 修改经模型网关、整站样式覆盖项入库（2026-12-04）

依据：C3-14（AI 一句话修改）、C3-11（整站样式）、H1（模型网关是产品里唯一的模型入口，计量扣费在网关里）、架构原则 2（模型只给受约束的 JSON，程序决定）。C3-PUCK-C 的审查器 `reviewAiProposal` 与沙盒提议器不变。

本批不做：在 admin 里从数据库装配真实网关运行时（端点、资格、钱包闸门、虚拟密钥），真实模型凭据由所有者配置后另起任务 `FU-C3-PUCK-D-GW`。所以本批的“经网关”只用注入的 `ModelGateway` 验证，不是真实模型集成。

## A. 网关提议器（`apps/admin/src/editor/ai-gateway-proposer.ts`）

- `export const SITE_PATCH_TASK_KEY = 'site.patch'`。
- `export const AI_PROPOSAL_OUTPUT_SCHEMA`：JSON Schema 对象，`type: 'object'`，`required: ['ops', 'summary']`，`additionalProperties: false`，`ops` 为数组（`maxItems: 50`），`summary` 为字符串（`maxLength: 300`）。
- `export const MAX_AI_OPS = 50`、`export const MAX_AI_SUMMARY = 300`。
- `createGatewayProposer(gateway: ModelGateway, opts?: { newIdempotencyKey?: () => string }): AiEditProposer`。`propose({ page, instruction, locale })` 调一次 `gateway.invoke`，参数为：
  - `taskKey: 'site.patch'`，`dataLevel: 'INTERNAL'`，`modality: 'TEXT'`，`outputSchema: AI_PROPOSAL_OUTPUT_SCHEMA`，`initiator: { kind: 'MEMBER', country: null }`，`maxOutputTokens: 4000`；
  - `variables` 恰好三个键：`locale`、`instruction`（原样传入的指令文字）、`page`（`JSON.stringify(page)`）。指令和页面作为数据变量分开传，不拼进任何提示词文字（提示注入防护：模板在网关的提示词库里）；
  - `idempotencyKey`：每次调用一个新值（默认 `crypto.randomUUID()`，可由 `newIdempotencyKey` 注入）。
- 输出处理（模型输出一律当不可信数据）：
  - `output` 必须是普通对象，`ops` 必须是数组且不超过 50 项，`summary` 必须是字符串；否则抛 `AppError('external_unavailable', …)`，消息不含模型原文。
  - 多余的键丢弃，只返回 `{ ops, summary }`。
  - `summary` 去掉控制字符（U+0000–U+001F、U+007F，保留普通空格）、去首尾空白、截到 300 个字符；清理后为空时抛同上错误。
  - `ops` 原样交回，由调用方再过 `reviewAiProposal`（路径、事实绑定、必需区块等审查不变）。
- 网关抛的错误（余额不足、需要同意书、资格、数据级别等 `AppError`）原样抛出，不吞、不改写成沙盒结果。

`resolveAiProposer(gateway: ModelGateway | null, uiLocale?: 'zh-CN' | 'en')`：

- 有网关：`{ mode: 'model', proposer }`（即 `createGatewayProposer(gateway)`）。
- 没有网关（凭据没配）：`{ mode: 'sandbox', proposer: createSandboxProposer(), notice }`，`notice` 是 `MESSAGES[uiLocale ?? 'zh-CN'].editor.aiSandboxNotice`（新增文案，中英文都要有，非空）。

## B. 整站样式覆盖项入库（`apps/admin/src/server/site-theme.ts`）

只经 `db.asTenant`，租户号只取会话，所有 SQL 参数化并带 `tenant_id`。

`loadSiteTheme(db, session)`：

- 本租户没有站点：`{ status: 'no_site' }`。
- 有站点：`{ status: 'ok', siteId, themeId, overrides, updatedAt }`。`settings` 为空时 `themeId` 为 `null`、`overrides` 为 `{}`；否则取 `settings.theme.id` 与 `settings.theme.overrides ?? {}`。`updatedAt` 是 `site.updated_at` 的 ISO 字符串，作保存时的乐观并发基线。

`saveThemeOverrides(db, session, { siteId, overrides, baseUpdatedAt, uiLocale? })`：

1. `overrides` 不过 `themeOverridesSchema`（严格）：`{ ok: false, issues }`，不写。
2. 站点不属于本租户：抛 `AppError('not_found')`，不写。
3. `site.settings` 为空：`{ ok: false, issues: [editor.themeNeedsSiteSettings] }`（新增中英文文案）。
4. `settings.theme.id` 在内置主题 `BUILTIN_THEMES` 里找不到：`{ ok: false, issues }`。
5. 覆盖项套到该主题上后对比度不达标（`checkContrast` 有问题）：`{ ok: false, issues }`，每个问题一条，不写。
6. `baseUpdatedAt` 与当前 `updated_at`（ISO）不一致：`{ ok: false, conflict: true, currentUpdatedAt }`，不写。读取用 `FOR UPDATE`。
7. 通过：只改 `settings.theme.overrides`（覆盖项为空对象时删掉这个键），其余设置原样保留；写回前整份设置过 `siteSettingsSchema`，不过则 `{ ok: false, issues }`。返回 `{ ok: true, updatedAt }`（新的 `updated_at` ISO）。
8. 再调 `loadSiteTheme` 能读到刚保存的覆盖项（刷新后仍在）。
9. 编辑锁等待超时 `55P03`：`{ ok: false, issues: [editor.pageLocked] }`；其他数据库错误照常抛出。

`effectivePreviewTheme(loaded, sessionOverrides, fallbackThemeId)`（纯函数，供预览用）：

- `sessionOverrides` 不是 `undefined` 时用它（编辑中尚未保存的），否则用库里的 `overrides`；
- `themeId` 取库里的，库里没有（`no_site` 或 `themeId` 为 null）时用 `fallbackThemeId`；
- 返回 `{ themeId, overrides }`，不改入参。
