<img src="brand/ontos-banner.svg" alt="ontos — Precision control for every system." width="1280">

# ontos 品牌规范

> **ontos** — 把任意系统的可操控对象投影成一条统一的 **Matter 总线**。
> **Precision control for every system.** One grammar for humans, AI, and automation.

本文件是 ontos 品牌的唯一事实来源：名称、标识、资产、配色、字体、语气与 GitHub 展示信息。所有面向用户的入口（README、产品站点、DSH 插件图标、侧边栏入口、面板文案）都应遵循这里的约定。

## 1. 名称与写法

| 项目 | 规范 |
| --- | --- |
| 产品名 / 字标 | **`ontos`**，始终小写；不写成 Ontos、ONTOS 或 OnTos（句首以及标题中也保持小写） |
| 包名 | `@local/ontos`（宿主插件）、`@local/pm-core`（内核）、`@local/pm-console`（CLI）、`ontos-workspace`（根工作区） |
| 仓库 | `hb-time/dsh-ontos` |
| 协议 / 内部命名 | 协议 URI（`pm://`）、内部目录（`packages/*/src/providers`）与既有代码符号保留 `pm` 前缀，属于实现细节，不作为品牌名展示 |
| 中文表述 | 直接使用 `ontos`，不另起中文音译；解释性副标题为“把任意系统的可操控对象投影成一条统一的 Matter 总线” |
| 版本号 | `ontos v2.0`（规范版本）/ 包版本 `0.2.0`；展示时与字标分开，使用等宽字体和弱灰 |

**Tagline**

- English: **Precision control for every system.** One grammar for humans, AI, and automation.
- 中文：**把任意系统的可操控对象投影成一条统一的 Matter 总线。**

## 2. 标识（Mark）

标识由一段开放圆弧、一条指向节点的连线与两个实心节点组成，表达“开放总线 → 可寻址节点”的语义。几何原始定义（24×24 网格，`stroke-width: 1.8`、圆角端点/连接）保存在 `brand/ontos-mark-mono.svg`；所有品牌资产与图标都由它派生，不得重绘、旋转、描边加粗或改变节点位置。

| 资产 | 文件 | 用途 |
| --- | --- | --- |
| 标准徽标（深色圆角底） | [`brand/ontos-mark.svg`](brand/ontos-mark.svg) | README 顶部、文档、社交分享、插件图标来源；在浅色/深色背景上都可读 |
| 单色矢量（`currentColor`） | [`brand/ontos-mark-mono.svg`](brand/ontos-mark-mono.svg) | 内联到界面、侧边栏入口、需要跟随主题色的场景 |
| 品牌横幅 1280×420 | [`brand/ontos-banner.svg`](brand/ontos-banner.svg) | 本文件顶部、README 品牌段、发布说明、社交预览 |
| DSH 插件图标 | [`packages/host/icon.svg`](packages/host/icon.svg) | 插件管理、宿主面板入口 |
| 站点 favicon | [`site/favicon.svg`](site/favicon.svg) | 浏览器标签页 |
| 站点页眉/页脚内联标识 | [`site/index.html`](site/index.html) | 产品落地页（使用 `currentColor` 与 S03 token） |

**使用规则**

- 安全留白不小于标识高度的 1/4；最小展示尺寸 16px（favicon / 侧边栏入口）。
- 深色表面优先使用标准徽标或单色版；浅色表面使用标准徽标（自带深色底）。
- 不把标识放进彩色渐变、发光、阴影或圆角以外的裁切容器；不叠加股票图片、emoji 或第三方图标。
- 品牌强调色只用于节点、关键词和 CTA 焦点，不用于大面积背景或状态语义误导。

## 3. 配色（S03 / Dark Precision Engineering）

与 [`site/tokens.css`](site/tokens.css) 和 [`DESIGN.md`](DESIGN.md) 保持同源：

| 角色 | Token | 色值 |
| --- | --- | --- |
| 页面画布 | `--bg-canvas` | `#08090A` |
| 一级表面 | `--bg-l1` | `#0F1012` |
| 主文字 / 反白 | `--ink-primary` | `#F4F5F6` |
| 次文字 | `--ink-secondary` | `#9A9FA8` |
| 弱文字 | `--ink-muted` | `#858B94` |
| 强调色（链接 / 标识节点 / 焦点环） | `--accent-link` | `#7C88F5` |
| 主 CTA 表面 | `--accent-bg` | `#4F5BD5` |
| 分割线 | `--border-hairline` | `#23262B` |
| 五阶段色 | `--stage-orchestrate` / `execute` / `tools` / `validate` / `human` | `#7C88F5` / `#5FA8C7` / `#9A8BC7` / `#6FAE8B` / `#C7A56A` |

## 4. 字体与排版

- 展示/正文：`Geist` → `Inter Tight` → `Noto Sans SC` → `PingFang SC` → `Microsoft YaHei`，无外链字体，离线回退。
- 等宽/编号/ID/数字账本：`Geist Mono` → `JetBrains Mono` → `ui-monospace`。
- 标题用负字距与 600 字重；正文不使用全大写，除短标签/版本戳（如 `MATTER BUS · ONTOS v2.0`）。
- 界面文案中文化时保留代码原生命名（`pm://`、对象 kind、动作名）不翻译。

## 5. 语气（Voice）

- **直接、工程化、可验证**：用具体对象、动作、数字与失败恢复说明价值，不用“革命性 / 颠覆 / 无限可能”等空泛形容词。
- **短句 + 动词开头**：例如“把任意系统投影为可寻址对象”“先读后写、受策略约束”。
- **不承诺未实现能力**：功能描述与当前测试状态、线上验证一致；限制写进文档。
- **中英一致**：英文使用 sentence case；中文避免堆叠感叹号与营销套话。
- **品牌名小写**：`ontos` 在标题、正文、按钮、通知、站点与 README 中均写作小写。

## 6. 仓库入口的落位

- **README 顶部**：居中标准徽标 + `ontos` 字标 + tagline + 文档/设计/品牌/站点/仓库链接。
- **README 品牌段**：名称、标识、配色、tagline 与指向本文件的链接。
- **产品站点**：`site/index.html` 的 `<title>`、页眉/页脚字标使用小写 `ontos` 与统一标识；`site/favicon.svg` 使用标准徽标；`og:title` / `og:description` 同步品牌信息。
- **DSH 插件**：`packages/host/icon.svg` 为插件图标；侧边栏入口内联 `brand/ontos-mark-mono.svg` 的同一几何；面板标题与通知文案统一小写 `ontos`。
- **包元数据**：根 `package.json` 与 `packages/host/package.json` 声明 `author`、`repository`、`homepage`、`bugs`，便于 npm/GitHub 识别项目归属。

## 7. GitHub 仓库 About 建议

仓库的 **Description / Website / Topics** 由 GitHub 仓库设置维护，不在 Git 文件内。建议填写：

- **Description**: `ontos — Precision control for every system. A DSH plugin that projects APIs, interfaces, and devices onto one Matter Bus: addressable, observable, and policy-bound.`
- **Website**: 暂留空（本地站点尚无公开域名）；部署 `site/` 后填写公网地址。
- **Topics**: `ontos`, `matter-bus`, `deepseek-harness`, `dsh-plugin`, `multi-agent`, `observability`, `policy-as-code`, `workspace-board`, `orchestration`
- **Social preview**: 上传由 `brand/ontos-banner.svg` 导出的 1280×640 PNG（SVG 可在浏览器打开后截图/导出）。

## 8. 资产维护

- 修改标识几何时，先改 `brand/ontos-mark-mono.svg`，再同步 `brand/ontos-mark.svg`、`brand/ontos-banner.svg`、`packages/host/icon.svg`、`site/favicon.svg` 与 `site/index.html` 内联 SVG，并更新 `tests/pm.site.test.mjs` 的 S01 品牌资产断言。
- 不把外链字体、图片或 CDN 引入 `site/`（离线优先）。
- 本文件与 `DESIGN.md` 冲突时：视觉 token / 交互规范以 `DESIGN.md` 为准，名称与标识使用以本文件为准。
