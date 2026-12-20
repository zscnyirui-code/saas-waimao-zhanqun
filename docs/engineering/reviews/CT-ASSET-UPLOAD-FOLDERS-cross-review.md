# 交叉评审报告：XR-CT-ASSET-UPLOAD-FOLDERS · 素材预签名上传、内容指纹去重、单条重试、分组与 B5-01 来源标记工作台

- 评审任务：`XR-CT-ASSET-UPLOAD-FOLDERS`
- 任务编号：`CT-ASSET-UPLOAD-FOLDERS`（P1，PR #1362，合并提交 `1a3d537f`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-ct-asset-upload-folders`）执行，逐行核查 PR #1362（`1a3d537f`）交付的独占路径文件、双语资源与锁定测试，并核验本地门禁：

1. `apps/admin/src/app/assets/upload/page.tsx`（69 行）：RSC 路由入口、`force-dynamic`、`resolvePageSession()` 会话守卫、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`buildAssetUploadWorkspaceContext` 脱敏上下文与 `AppShell` 挂载；
2. `apps/admin/src/app/assets/upload/loading.tsx`（41 行）与 `error.tsx`（51 行）：骨架屏加载边界（`aria-busy="true"`、`motion-reduce:animate-none`、`<progress className="sr-only">`）与客户端错误边界（`SAFE_DIGEST_RE` 与 `UUID_SHAPE_RE` 脱敏 `digest`、零错误堆栈/租户 UUID 泄露、`min-h-11` 重试按钮）；
3. `apps/admin/src/app/assets/upload/asset-upload-model.ts`（673 行）：纯同构领域模型（零 `'use client'`），封装 36 位 UUID 确定性脱敏、B5-01 五类来源标记归一化与真实产品位资格判定、文件格式/50MB 上限预检、同步 FIPS 180-4 SHA-256 指纹与文件名+字节摘要去重、分组名称合法性校验、B-006 对象存储未连接判定及预签名响应分类；
4. `apps/admin/src/app/assets/upload/asset-upload-workbench.tsx`（1132 行）：上传与分组工作台容器，支持 `GET/POST /api/merchant/assets`（`mode: 'same-origin'`、`cache: 'no-store'`）、预签名 `PUT` 直传进度、B-006 存储未连接诚实横幅与队列保留（零伪造“已上传”/Uploaded）、重复文件拦截二次上传请求与一键「复用原素材」高亮定位、单条失败精准重试、文件夹新建保存回执与目录筛选；
5. `apps/admin/src/app/assets/upload/asset-detail-drawer.tsx`（175 行）：基于 Radix `DialogPrimitive` 的无障碍详情抽屉（桌面右侧抽屉 + 移动底部弹层 `max-h-[88dvh]`、`onCloseAutoFocus` 焦点精准回退），展示 B5-01 五类来源标记、像素尺寸、内容指纹摘要与分组调整；
6. `apps/admin/src/app/assets/upload/messages.zh-CN.json` 与 `messages.en.json`（各 158 行）：中英双语字典键集递归对称；
7. `.eng/test-locks/ct-asset-upload-folders-tests.json` 与锁定测试 `apps/admin/tests/ct-asset-upload-folders.test.ts`（1127 行，10 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 在服务端无条件调用 `requireSession()`，并通过 `isUnprovisionedLocalDemoSession` 隔离未开通演示会话；传给客户端工作台的 `initialContext` 仅含脱敏短码（`WSP-` / `ACT-`），不包含原始 36 位租户/用户 UUID；`<AssetUploadWorkbench key={randomUUID()} ... />` 保证每次服务端渲染全新实例；客户端 `GET/POST /api/merchant/assets` 均使用 `mode: 'same-origin'`、`cache: 'no-store'` 且不透传自定义 `tenantId`。
- [x] **权限矩阵**：`parseCatalogAssetsResponse` 与 `classifyPresignUploadResponse` 明确区分 `401`（`unauthorized`）与 `403`（`forbidden`），界面渲染对应 `role="alert"` 提示（`401` 提供 `/login` 重登入口，`403` 说明无素材写入权限）；写请求命中 `401`/`403` 时立即中止并将该队列条目置为 `failed`。
- [x] **幂等性**：上传前先计算同步 SHA-256 内容指纹与同名同字节摘要（`buildNameSizeSummaryDigest`），`findDuplicateCatalogAsset` 命中已存在素材时直接拦截为 `duplicate` 态，绝不发起第二次 `POST`/`PUT` 上传请求；点击「复用原素材」仅更新状态并高亮定位原素材；服务端返回 `409` 或 `duplicate: true` 同样归类为 `duplicate`；单条重试（`handleRetrySingleItem`）在发包前再次执行去重预检，批量重试（`handleRetryAllRecoverable`）仅针对 `failed` / `pending_storage` 条目。
- [x] **错误处理**：完整区分 `loading` 骨架态、`ready` 数据态、空目录态、`401`、`403`、`error` 可重试态及 B-006 对象存储未连接态（`404`/`501`/`503`/`storageConnected: false`/未配置错误码）；存储未连接时诚实展示 `role="alert"` 横幅并将待传文件保留为 `pending_storage`（`Progress state="unavailable"`），全 DOM 严禁出现“已上传”/Uploaded 伪造文案；预检失败（非法格式/空文件/超 50MB）与传输失败均按单条隔离记录，不影响其他条目；`error.tsx` 严格脱敏 `digest` 并过滤堆栈与敏感信息。
- [x] **敏感数据**：`redactRawUuid` 与 `toSafeEntityRef` 对所有 36 位 UUID 做确定性短码脱敏（`WSP-`/`ACT-`/`AST-`/`FLD-`/`FILE-`/`DGT-`/`TS-`/`ERR-`）；`sanitizeUploadHeaders` 过滤预签名请求头键名字符集；`validateFolderName` 与 `normalizeFolderNameValue` 拦截路径穿越（`..`/`.`）、斜杠、控制字符与保留筛选哨兵值；双语字典零内部代号（`B-006`/`B5-01`/`UI-CT-05a` 等）泄露且英文零中文残留；密钥扫描 0 命中。
- [x] **规格逐条对照**：独占路径 8 个文件齐全，纯 RSC 模型零 `'use client'`，`error.tsx` 正确声明 `'use client'`；Tokens v2 零硬编码 hex/rgb/hsl、零非语义 Tailwind 色板、零 `100vw`、零 `<ul>/<li>` 包裹 checkbox/radio；B5-01 五类来源标记（`FACTORY_SHOOT` / `CERT_SCAN` / `RENDER_3D` / `AI_COMPOSITE` / `UNVERIFIED`）及真实产品位资格判定完备；全量交互控件 `min-h-11`（>=44px），支持 390px 移动视口零横向溢出；中英双语字典 100% 递归对称。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/assets/upload/asset-upload-workbench.tsx:637-674,704-812` | 当 `catalogSyncState` 为 `unauthorized` 或 `forbidden` 时，顶部已正确渲染 `role="alert"` 告警横幅，但上传拖拽区、目标分组/来源下拉框、新建分组表单及详情抽屉分组调整控件仍保持可点击状态（后端 `401`/`403` 会拦截实际写请求）。建议后续在无权限/未登录态下显式禁用写操作控件。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/assets/upload/asset-upload-workbench.tsx:261-274,394-480` | `POST /api/merchant/assets` 已通过前置指纹去重与单批次串行处理避免重复上传，但未附带显式 `Idempotency-Key` 请求头；且用户若在上一批次尚未返回时连续触发两次文件选择，可能存在瞬时并发竞态。建议后续对接真实后端时配套幂等键与在途指纹集合拦截。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/assets/upload/asset-upload-model.ts:630-631` | `classifyPresignUploadResponse` 当前同时放行 `https://`、`http://` 及相对路径 `/` 作为 `uploadUrl`。生产环境对象存储预签名地址建议仅允许 `https://`（及本地开发测试所需的相对路径 `/`），避免误传明文协议地址。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/assets/upload/asset-upload-workbench.tsx:555-600` | 分组新建（`handleCreateFolderSubmit`）与目录内素材归类调整（`handleAssignAssetFolder`）目前仅维护客户端内存态（`localCreatedFoldersRef` / `setCatalogAssets`），且在切换语言（`uiLocale`）时会清空瞬态列表；此为当前 API 仅覆盖 `GET/POST /api/merchant/assets` 下的合理降级，建议后续补充文件夹持久化接口。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/ct-asset-upload-folders-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测（因独立工作树磁盘空间限制未安装独立 `node_modules`，经 `diff -rq` 确认工作树与主仓库代码及测试文件字节级完全一致后，在主仓库 `/working_dir/c_0d439532830842d6/repo/apps/admin` 实测）：`./node_modules/.bin/vitest run tests/ct-asset-upload-folders.test.ts` → `Test Files 1 passed (1)`，`Tests 10 passed (10)`
- 类型检查（同上字节级一致环境实测）：`./node_modules/.bin/tsc -p tsconfig.json` → `TYPECHECK_OK`（零错误通过）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/CT-ASSET-UPLOAD-FOLDERS-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6127 个文件，0 处疑似密钥`
