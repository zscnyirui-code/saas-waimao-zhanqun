# 交叉评审报告：FRZ-09 · 应用骨架（商户后台本机登录与空首页、官网与运营台骨架、买家站点与渲染器本机启动）

- 任务编号：`FRZ-09`
- 实现作者（actor）：`claude.frz-09-residential-agent`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`APPROVED`（无高、中级发现；低 6 条，登记为后续任务；B-017 已在评审 FIX-FRZ-06 时登记）

评审范围：PR #19 合入的改动（`git diff 4e70dd0^1...4e70dd0^2 -- apps packages`）、锁定清单 `locks-frz09-*.json`、设计对照 `docs/engineering/evidence/frz-09/README.md` 及其截图。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支），加一个独立的只读安全审查子代理；评审方没有 Figma 访问，设计对照只核对仓库里的 Figma 与浏览器截图。未改动任何实现与测试。

## 必查六维清单（J2-04）

- [x] **租户隔离**：骨架不新增表；所有本机登录用户进同一个 `LOCAL_DEV_TENANT_ID`（本机档位的演示行为，见 B-017）。健康检查改用 `app_auth` 开空事务探库，不读业务数据。
- [x] **权限矩阵**：没有 middleware，每个页面调 `requireSession`（首页、`[...section]`），`[...section]` 对未登记地址先 404；API 只有 `/api/health`；server action 只有 setLocale、requestCode、verifyCode、signOut，均不需要会话或自行检查。非本机档位 `readSession` 一律返回 null（失败关闭），`staging`、`production`、`LOCAL`、` local` 都关闭登录。
- [x] **幂等性**：不涉及对外副作用。
- [x] **错误处理**：数据库不可用时首页“系统状态”显示不可用，不抛错；健康检查 503 有明确原因。
- [x] **敏感数据**：会话令牌 32 字节随机，服务端只存 sha256 摘要，登出即删；挑战号只从 HttpOnly Cookie 读；三个 Cookie 都是 HttpOnly、SameSite=Lax、Path=/、有 maxAge；`X-Forwarded-Proto` 只影响请求者自己 Cookie 的 Secure，测试服务器 nginx 覆盖该头（`infra/deploy/server-init.sh:139`）。无开放重定向（跳转目标固定）；发码对任何合法邮箱同样返回，无枚举。`/api/health` 未登录返回库角色名与档位（锁定契约，无业务数据）。
- [x] **规格逐条对照**：验收条款“各应用能启动、后台能登录到空首页、键盘可操作、中英文切换、Figma 可编辑稿与桌面/移动截图对照”逐条有证据（见下）；锁定测试未被改动。

## 规格与设计对照

| 验收条款 | 结果 | 依据 |
|---|---|---|
| 各应用能启动 | 通过 | admin、www（3200）、ops（3300）测试含启动与健康检查；storefront `serve.ts` 只监听 127.0.0.1，丢弃客户端 `cf-*`、`x-forwarded-*`、`x-real-ip`、`host`，请求体上限 256KB；renderer CLI 写演示站 |
| 后台能登录到空首页 | 通过 | 邮箱验证码两步；同一挑战错 5 次作废（适配器 `MAX_OTP_FAILED_ATTEMPTS`），并发 30 次提交成功 0 次 |
| 键盘、中英文 | 通过（按实现方浏览器实测记录） | 首个 Tab 落在跳转链接；切 EN 后 `<html lang>` 变 `en`；语言值走 `isEnabledAdminLocale` 白名单 |
| Figma 稿与截图对照 | 通过，有已记录差异 | D01b（136:10052）、M01b（136:10944）、L01 与浏览器 1440/390 截图对照；评审方看图核对：外壳、导航 14 项、卡片与待办结构、空状态不放假数字一致 |

设计差异（低，已由实现方记录或本次补充）：登录方式按 A1-01 做验证码而非设计稿的密码＋通行密钥；顶栏无搜索、通知、头像；桌面导航当前项实现为品牌色填充、设计稿为深色块；“待接入”实现为灰色小字、设计稿为品牌色；实现多了一张设计稿没有的“系统状态”卡。都不影响验收，随 M-A1 与对应模块对齐，或回写 Figma。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/adapters/src/auth-storage-edge.ts:79-92`；`apps/admin/src/server/auth.ts:76` | L1：适配器验证码挑战表从不删除条目，每次签发还要遍历整张表作废同邮箱旧码。每批签发 1 万次耗时 589ms → 2579ms → 3408ms，堆 25MB → 43MB。未登录者反复调用发码 action 可让内存和 CPU 持续上涨（测试服务器在 nginx 口令之后）；app 层 `sessions` Map 也只在登出或读到过期会话时删除 | 实测 | 建议（FU-FRZ-09-A：清理过期条目或设上限；M-A1 加按 IP 与邮箱限速） |
| 低 | `apps/admin/src/server/auth.ts:90-94` | L2：app 层失败计数表可用 10001 个伪造挑战号挤掉；不可利用，真正防线是适配器每挑战计数 | 实测 | 建议（注释写明以适配器计数为准） |
| 低 | `apps/renderer/src/cli.ts:150-157` | L3：越界检查只看路径字符串，输出目录里预置的符号链接能让 CLI 写到目录外；CLI 只在本机写演示数据 | 实测 | 建议（FU-FRZ-09-A：realpath 比较或拒绝已存在的符号链接） |
| 低 | `apps/admin` 登录页 | L4：本机档位在页面上直接显示 `devCode`；`NODE_ENV=production` 且未设 `APP_PROFILE` 时同样如此，任何人可用任意邮箱登录 | 实测 | 并入 B-017 裁定（生产构建默认关闭、不在 UI 显示 devCode） |
| 低 | `apps/admin/src/app/api/health/route.ts:43` | L5：健康检查未登录返回 `login`、`role`、`roles`、`profile` | 读代码 | 建议（锁定契约；对外可只返回 `ok`，需非实现方改测试） |
| 低 | 设计 | L6：上节列出的视觉差异 | 看图核对 | 建议（随模块对齐或回写 Figma） |

## 核验命令记录

- 测试文件指纹核验：`for f in .eng/test-locks/locks-frz09-*.json; do node tools/eng/collab.mjs verify-tests $f; done`（2 份均 ok，0 处不一致）
- 包测试：admin 98/98、www 13/13、ops 13/13、storefront-worker 76/76、renderer 37/37、i18n 19/19
- L1、L2、L3 复现脚本放在评审会话临时目录，未入库；步骤写在上表
- 统一验收门禁：未重跑 `pnpm accept`（只读评审，相关包全绿）

## 结论

- APPROVED：FRZ-09 可以标 `completed`，解锁下游模块。低级项登记为 `FU-FRZ-09-A`（L1、L3），L4 随 B-017 处理。
- **未在真库验证**（实现方与评审方都只在 PGlite 与内置适配器上跑过）；测试服务器上的实机登录未验证。
