# FRZ-09 / F05 · 报价修订后使用原买家链接

[上游 PR #11](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/11) · 关联 E1-06 / E1-07

原有两品牌、两种屏宽均要求看新版再接受，但旧版四处提示要求“valid replacement link”，与冻结 E1-07 相反。仅改四个原文字层，统一说明 “This same link opens the latest approved version. Review it before accepting.” 不创建页面，不改金额、15 个原按钮或原交互。

| 样例 | 画幅 | 旧版 → 批准 v2 → 接受前确认 | 旧版文案 / 原 点击 ID |
| --- | --- | --- | --- |
| LUMENPRO Nordlicht QT-2026-0042，USD 15,000 | 390 | [237:70729](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=237-70729) → `237:65866` → `237:65960` | `237:70745 / 237:72299` |
| LUMENPRO Nordlicht QT-2026-0042 | 1280 | `237:70753 → 237:65913 → 237:65991` | `237:70769 / 237:72300` |
| ACME Rhein Q-2026-0118，USD 101,220 | 390 | `237:121967 → 237:121693 → 237:121787` | `237:121983 / 237:133318` |
| ACME Rhein Q-2026-0118 | 1280 | [237:121991](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK?node-id=237-121991) → `237:121740` → `237:121818` | `237:122007 / 237:137097` |

旧版只可进入新版，不可接受或付款；新版要求核对价格，再单独打开接受确认；LUMENPRO 手机确认内点「Not now」回同一 v2。原主按钮 `3:4` 及英文买家 Inter Medium 15/17、145% 行高、原色 `VariableID:2:12` 不变；源文字没有绑定的命名样式，没有虚报绑定或新增平行样式，原高度 44/25 不变。已回读全部原生动作；实际 Figma 渲染独立目视 LUMEN 390×844 与 ACME 1280×900 未见截断。待后续真正端到端测试同一个签名 URL、授权及接受。未点击真实付款或发出报价。
