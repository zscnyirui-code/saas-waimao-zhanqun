# 独立交叉评审报告：SEO-REDIRECT-PERSIST

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `SEO-REDIRECT-PERSIST`（模块 `C9` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1417 / `7ae5f4b80494123062363475570e36535f6b7ef5`（`2026-12-18T13:29:19Z`，分支 `agent/agy2-seo-redirect-persist`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/admin/src/app/seo/redirect-persist/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，并通过 `buildDefaultRedirectPersistContext` 生成脱敏的工作区/账号/站点短引用码。
- 重定向持久化端点 `buildMerchantSiteRedirectsUrl` 对 `siteId` 实施 `encodeURIComponent` 编码，由商户鉴权接口校验站点归属。

## 2. 权限矩阵

- 403 只读角色门禁隐藏全部增删改写按钮；结构化数据规则（`STRUCTURED_DATA_RULES`）保持只读展示，其中 `Product` 显式标记 `offersOmittedOnPrivatePrice: true`。
- 删除操作强制经过原生 `<dialog>` 二次确认（`redirect-delete-dialog.tsx`）。

## 3. 幂等性

- `redirect-persist-model.ts` 严格校验源路径与目标路径，全面拦截危险协议（`javascript:` / `data:` / `vbscript:` / `file:` / `http:`）、开放重定向（`//` / `/\` / `\`）、路径穿越（`.` / `..`）、自指向（`SELF_REDIRECT`）、重复源路径（`DUPLICATE_SOURCE`）与图成环（`CYCLE_DETECTED`，最大跳数 `MAX_REDIRECT_HOPS = 12`）。
- 路径规范化与编译映射均为确定性纯函数，保存失败保留表单草稿以便幂等重试。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 边界；时间戳解析对非法值安全回退并脱敏。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- `redactRawUuid` 与 `toShortReferenceCode` 清理所有 36 位原始 UUID，DOM 键经 `buildSafeDomKey` 规范化；密钥扫描 0 处告警。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/seo/redirect-persist/{page.tsx,loading.tsx,error.tsx,redirect-persist-model.ts,redirect-persist-workbench.tsx,redirect-delete-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 `min-h-11` 导航链接至 `/site/domains` 与 `/seo`；中英文 `messages.*.json` 键值 **110/110 完全对称**。
- 锁测清单 `.eng/test-locks/seo-redirect-persist-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **11/11 全部通过**，`tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**:
  - **OBS-1**：`apps/admin/src/app/seo/redirect-persist/page.tsx` 第 58 行对 `RedirectPersistWorkbench` 使用 `key={randomUUID()}`（不泄漏真实会话 UUID，但 RSC 局部刷新会触发客户端重挂载），建议后续迭代改为与租户/站点绑定的确定性哈希作用域键。
