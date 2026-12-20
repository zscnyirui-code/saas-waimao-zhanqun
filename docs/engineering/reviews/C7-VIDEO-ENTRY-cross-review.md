# 交叉评审报告：XR-C7-VIDEO-ENTRY · 买家主视觉与正文视频点击播放控件

- 评审任务：`XR-C7-VIDEO-ENTRY`
- 任务编号：`C7-VIDEO-ENTRY`（Wave 4 P1，PR #1181，合并提交 `6fcc54f6400abe638c9db5c720878318fc10a0ba`，原始实现提交 `afd99d4e8a003d702965d29cda2f0f9ec247e5f0`，实现分支 `agent/agy1-c7-video-entry`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现工位（`gemini:agy2`，工作树 `w119`，分支 `agent/agy2-xr-c7-video-entry`）执行，逐行复核 PR #1181 合并提交 `6fcc54f6`（原始实现提交 `afd99d4e`）涉及的全部 5 个文件变更：

1. `apps/renderer/src/compiler.ts`（`+88` 行净增减）：新增 `parseValidVideoEmbed` 白名单校验与 `renderVideoPlayControls` 原生按钮渲染，为 `Hero`（`media.kind === 'video'`）与 `Video` 正文区块接入点击/键盘播放入口；更新 `BLOCK_CSS` 修复 `hero-full-bleed` 下视频占位容器层级与 16:9 `iframe` 比例；重构 `buildInteractiveJs` 的 `activateVideoTrigger` 并补充键盘 `Enter`/`Space` 与防重放守卫；在 `detectInteractiveNeeds` 中按有效视频配置精确置位 `hasVideoTrigger`。
2. `apps/storefront-worker/tests/c7-video-entry.test.ts`（`513` 行）：独立锁定验收测试，覆盖 Hero 视频独立使用、Video 正文区块独立使用、Hero/Video/GlobalTrade 同页并列互不串扰、无视频不造假入口与零多余脚本注入 4 条用例。
3. `.eng/test-locks/c7-video-entry-tests.json`（`10` 行）：测试锁指纹清单（SHA-256 核验通过）。
4. `packages/launch-readiness/visual-baselines.json`（`+18 / -18`）：因 `BLOCK_CSS` 新增视频占位与 `iframe` 样式规则而同步更新的 6 套内置主题 × 3 个区块视觉基线摘要。
5. `.eng/inbox/C7-VIDEO-ENTRY.json`（`18` 行）：原实现任务分片台账（已在主线合入归档）。

`apps/renderer/src/types.ts` 未发生改动，已对照核验编译产物契约保持向后兼容。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯静态站渲染编译器与客户端按需脚本变更，不涉及数据库表、RLS 或多租户服务端读写路径；锁测中站点发布与请求路由均绑定独立 `TENANT_ID` 与租户子域，无跨租户泄漏面。
- [x] **权限矩阵**：未涉及认证、授权、角色矩阵或 `TRUST_REQUIREMENTS` 变更；买家端页面保持公开只读静态语义，无管理端越权接口暴露。
- [x] **幂等性**：`parseValidVideoEmbed` 与 `renderVideoPlayControls` 为确定性纯函数，同一输入编译产物稳定一致；客户端 `activateVideoTrigger` 含 `if (!box || box.querySelector("iframe")) return;` 守卫，重复点击或连续按键不会重复挂载多个 `iframe`。
- [x] **错误处理**：边界与空态采用 fail-closed 处理。`parseValidVideoEmbed` 对非对象、未知 `provider` 或不匹配正则的 `videoId` 统一返回 `null`；无有效视频时 `Hero` 与 `Video` 仅保留静态海报且不生成 `data-provider`/`data-video-id`/`data-video-trigger`；`detectInteractiveNeeds` 仅在 `parseValidVideoEmbed(...) !== null` 时置位 `hasVideoTrigger`，无视频站点保持 `scripts.length === 0`。
- [x] **敏感数据**：无 PII、无真实商户数据、无硬编码密钥。视频 URL 白名单与 XSS/HTML 转义到位：① 仅允许 `youtube`（`/^[A-Za-z0-9_-]{11}$/`）与 `vimeo`（`/^\d{6,12}$/`）；② `data-provider`、`data-video-id`、`aria-label` 与标题文本均经 `escapeHtml` 转义；③ 客户端仅拼接 `https://www.youtube-nocookie.com/embed/` 与 `https://player.vimeo.com/video/` 并经 `encodeURIComponent(vid)` 编码；④ 无第三方脚本预载（`externalFetch` 断言零外网请求）。
- [x] **规格逐条对照**：对照任务验收标准逐条核验：① **点击播放控件挂载**：原生 `<button type="button" class="btn btn-primary video-play-btn" data-video-trigger="true">`，激活后替换占位容器内容为 `iframe` 并保留 `Hero` CTA 与 `GlobalTrade` 预约入口；② **无障碍键盘与 aria 属性**：`aria-label` 包含 `Play video: <标题>` 且多区块同页可区分，`iframe` 设置描述性 `title`，支持 `Enter`（`keydown`）与 `Space`/`Spacebar`（`keydown` 禁滚动 + `keyup` 激活），挂载后执行 `frame.focus()` 平滑移交焦点；③ **LCP 与懒加载**：`Hero` 海报保持 `fetchpriority="high"` 且无 `loading="lazy"`，`Video` 海报保持 `loading="lazy"`；④ **锁测真实性**：`c7-video-entry.test.ts` 实跑真实 `createStaticSiteRenderer` + `createStorefrontWorker` + `node:vm` 加载 `/assets/site.*.js` 执行验证，`.eng/test-locks/c7-video-entry-tests.json` SHA-256 指纹校验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）功能、安全、无障碍或锁测缺陷；记录 3 项低危观察供后续按需演进：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/compiler.ts:487-491` | `renderVideoPlayControls` 中的可见文案 `Play video`、`Play video: ...` 与隐私说明 `Video loads only after you press play.` 为英文硬编码，未随站点 `locale` 切换（与既有 `Previous slide` / `Next slide` 一致）。 | 读代码核验 | 非阻塞（既有模式） |
| 低（观察 O-02） | `apps/renderer/src/compiler.ts:1755-1760` | 动态创建的 `iframe` 未显式设置 `referrerpolicy="strict-origin-when-cross-origin"`；因 `src` 已严格限定为 `youtube-nocookie.com` / `player.vimeo.com` 且 `videoId` 经白名单正则校验，当前风险可控。 | 读代码核验 | 非阻塞（可选加固） |
| 低（观察 O-03） | `apps/renderer/src/compiler.ts:1912` | 既有 `GlobalTrade` / `Showcase` 的 `hasVideoTrigger` 判断仍为 `props.video` 判真，未复用新增的 `parseValidVideoEmbed`。 | 读代码核验 | 非阻塞（存量逻辑） |

## 四、核验命令记录

- 变更与提交核验：
  - `git show --stat 6fcc54f6` → `5 files changed, 628 insertions(+), 37 deletions(-)`
  - `git show afd99d4e -- apps/renderer/src/compiler.ts .eng/inbox/C7-VIDEO-ENTRY.json` → 逐行审阅 `compiler.ts` 与原任务台账
- 测试文件指纹核验（主仓）：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/c7-video-entry-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 主仓锁测实跑：
  - `pnpm --filter @platform/storefront-worker exec vitest run tests/c7-video-entry.test.ts` → `Test Files 1 passed (1)`，`Tests 4 passed (4)`，`137ms`（总耗时 `2.11s`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C7-VIDEO-ENTRY-cross-review.md`
- 密钥扫描：`node tools/accept/secret-scan.mjs`
