# 独立交叉评审报告：WWW-STATUS-404-CODE

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `WWW-STATUS-404-CODE`（模块 `I7` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1293 / `0b5e0b56`（`2026-12-15T13:51:01Z`，分支 `agent/agy2-www-status-404-code`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/www/src/proxy.ts` 与 `apps/www/src/app/status/incidents/[id]/page.tsx` 为纯公开官网状态事件路由守卫，基于静态白名单 `isKnownStatusIncidentId` 校验路径，不读取任何租户私有数据库记录或登录态，无跨租户数据泄漏面。

## 2. 权限矩阵

- 仅对公开状态页 `/status/incidents/:path*` 执行只读白名单匹配与未命中路由内部重写（`INTERNAL_STATUS_INCIDENT_NOT_FOUND_PATH`），并附带 `X-Robots-Tag: noindex`，不暴露任何写操作或内部路径。

## 3. 幂等性

- `resolveStatusIncidentRouteGuard` 为纯函数，对已知 ID 稳定放行返回真实 HTTP 200，对未知 slug、空段、多段路径、百分号编码及 `..`/反斜杠路径穿越请求确定性重写至真实 HTTP 404，保留根级 `loading.tsx` 的同时彻底消除流式 HTTP 200 假状态码回退。

## 4. 错误处理

- 真实 Next.js 16 HTTP 端到端锁测覆盖中英文浏览器 UA 下的已知 ID（200 三阶段时间线）与未知/畸形路径（真实 404 + `X-Robots-Tag: noindex` + 双语友好 404 页），无 500 崩溃或堆栈泄露。
- 静态扫描本次改动的 8 个 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`；仅 `apps/www/src/components/www-landing.tsx:119` 存在既有暗色 Hero 装饰色 `#090d16`（与 404 路由守卫无关，非阻断）。

## 5. 敏感数据

- 未向客户端透传任何密钥、内部凭证或未脱敏路径信息；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/www/src/proxy.ts`、`apps/www/src/app/status/incidents/[id]/page.tsx`、`apps/www/src/app/loading.tsx`、`apps/www/src/lib/status-incidents.ts` 及官网壳层联动微调。
- 锁测清单 `.eng/test-locks/www-status-404-code-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/www` 单测与真实 HTTP 端到端测试 **12/12 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: `apps/www/src/components/www-landing.tsx:119` 存在 1 处既有 `#090d16` 字面色值，建议后续官网视觉迭代统一收敛至 Tokens v2 语义变量。
