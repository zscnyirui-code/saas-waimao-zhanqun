# FRZ-09 设计稿与浏览器截图对照（2026-12-02）

- Figma 文件：https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK （设计版本 v5，令牌集 tokens-v1，代码来源 `apps/admin/src/app/globals.css`）
- 浏览器截图：Playwright + Chromium，`next build` 后 `next start`（生产构建，无开发浮层），`APP_PROFILE` 未设（本机档位、内置实现、无数据库），deviceScaleFactor 1。
- Figma 截图：官方 Figma MCP `get_screenshot`。

| Figma Frame | 视口 | Figma 截图 | 浏览器截图 | 代码 |
|---|---|---|---|---|
| [D01b 首页·空状态](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=136-10052)（由 D01 复制，本次新建） | 1440 | figma-D01b-empty-desktop-1440.png | browser-D01-home-desktop-1440.png | `apps/admin/src/app/page.tsx`、`src/components/app-shell.tsx` |
| [M01b 首页·空状态](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=136-10944)（由 M01 复制，本次新建） | 390 | figma-M01b-empty-mobile-390.png | browser-M01-home-mobile-390.png | 同上 |
| [L01 登录](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=13-2) | 1440 / 390 | figma-L01-login-1440.png | browser-L01-login-desktop-1440.png、browser-L01-login-mobile-390.png | `apps/admin/src/app/login/` |
| [D01 首页（有数据）](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=5-2)、[M01](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=12-2) | 1440 / 390 | figma-D01-desktop-1440.png、figma-M01-mobile-390.png | —（各模块接入后对照） | — |

## 一致的地方

- 外壳：桌面深色左侧导航 14 项（顺序、图标、当前项高亮）＋顶栏；手机底部五入口，当前项上方横条。
- 首页结构：问候与说明 → 数据卡片（桌面 4 张、手机 2 张）→「需要你处理的事」五行（图标、标题、说明、右侧状态与箭头）→ 自动化状态、网站两张侧卡 → 最新询盘。
- 空状态不放假数字：卡片显示“—”与“模块接入后显示”，待办显示“待接入”（Figma D01b/M01b 已同步成同样的空状态）。
- 登录：桌面左侧深色品牌区（标语＋三条要点），右侧表单；手机只显示表单；语言切换在右上。
- 令牌：颜色、圆角、阴影来自同一份 globals.css（tokens-v1），未新增令牌。

## 差异（已知、有意）

1. 登录方式：L01 画的是邮箱＋密码＋手机验证码＋通行密钥；实现是邮箱验证码两步（A1-01 规格的方式），密码、手机号、通行密钥随 M-A1 接 Logto 后做。
2. 顶栏：D01 有全局搜索、通知、用户头像；实现只有沙盒标识、中英切换、退出登录（D01b 同样去掉了前三项）。搜索和通知随对应模块做。
3. 手机数据卡片：M01 第二张是“待回复”，实现第二张是“有效询盘率”（与桌面同序）；手机待办的“待接入”在实现里是灰色小字，设计里是品牌色大字。
4. 桌面问候语不带姓名（还没有成员资料）；页头没有“查看周报 / 新建报价”按钮（对应模块未接入）。
5. 字体：设计用 Noto Sans SC，浏览器按系统字体栈回退（容器里是 Noto Sans CJK）。

## 键盘与响应式（浏览器实测）

- 未登录访问 `/` 跳到 `/login`；回车提交邮箱，进入第二步后焦点自动落在验证码框，回车登录后到首页。
- 首页第一次按 Tab 落在“跳到正文”链接；所有入口都是原生链接或按钮。
- 390 宽与 1440 宽都没有横向滚动；手机端按钮与输入框高度 ≥ 44px。
- 中英切换：点 EN 后 `<html lang>` 变为 `en`，标题变为 “Hello”；退出登录后旧会话失效，再访问首页回到登录页。

## 没有验证的

- 没在真实 PostgreSQL 上跑（云端容器没有真库）：首页“系统状态”在截图里显示数据库不可用；健康检查改用认证角色探库，只在进程内 PGlite 上验证过（`apps/admin/tests/frz09-health-pglite.test.ts`）。
- 测试服务器（明文 HTTP）上的登录未实机验证；Cookie 的 Secure 现在按代理给的 `X-Forwarded-Proto` 决定。
