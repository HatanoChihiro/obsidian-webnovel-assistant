# WebNovel Assistant 主题自定义教程

无需重新编译插件，只需一份 Obsidian CSS 代码片段（Snippet），就能把工作台、状态面板、便签、正文装饰、鼠标指针与设定关系图谱整体换成你喜欢的风格——从素雅青瓷、护眼松林到可爱手账风都能做到。英文版见 [English Guide](THEME_CSS_GUIDE_EN.md)。

## 目录

- [1. 5 分钟快速上手](#1-5-分钟快速上手)
- [2. 三套开箱即用成品主题](#2-三套开箱即用成品主题)
- [3. 按场景速查：想改哪里改哪里](#3-按场景速查想改哪里改哪里)
  - [3.1 整体色调、字号与 OKLCH 多分类色盘](#31-整体色调字号与-oklch-多分类色盘)
  - [3.2 卡片、浮层与徽章质感](#32-卡片浮层与徽章质感)
  - [3.3 便签 1～9 色槽、壳体与旧便签兜底](#33-便签-19-色槽壳体与旧便签兜底)
  - [3.4 设定关系图谱深度换肤](#34-设定关系图谱深度换肤)
  - [3.5 正文设定高亮、护眼与沉浸模式](#35-正文设定高亮护眼与沉浸模式)
  - [3.6 全局自定义鼠标指针](#36-全局自定义鼠标指针)
- [4. 进阶装饰与避坑指南](#4-进阶装饰与避坑指南)
- [5. AI 一键生成专属主题 Prompt 模板](#5-ai-一键生成专属主题-prompt-模板)
- [6. 常见问题与参考资料](#6-常见问题与参考资料)

---

## 1. 5 分钟快速上手

1. 打开你的 Obsidian 仓库，找到隐藏目录 `.obsidian/snippets/`（没有则新建一个）。
2. 新建一个 `.css` 文件（例如 `my-webnovel-theme.css`），或直接把 [成品主题](#2-三套开箱即用成品主题) 复制进去。
3. 在 Obsidian 中打开 **设置 → 外观 → CSS 代码片段**，点击右侧刷新按钮，开启对应片段的开关。
4. 建议把样式分别写进 `body.theme-light { ... }` 与 `body.theme-dark { ... }`，这样切换明暗模式时不会串色。

**基本骨架：**

```css
body.theme-light {
	/* 浅色模式变量 */
}

body.theme-dark {
	/* 深色模式变量 */
}
```

> **提示**：插件本身默认使用零 `!important` 的 CSS 变量体系，并**尊重你在 Obsidian 外观里设置的字体**。除非你明确想换字体，一般不要在片段里强行覆写 `--font-interface` 或 `--wna-rg-font-family`。

---

## 2. 三套开箱即用成品主题

你可以前往 [官网主题库](https://studio.chihirokk.online/zh/webnovel/#themes) 预览并下载以下三套成品主题，放入 `.obsidian/snippets/` 启用，也可以把它们当作二次改色模板：

| 主题文件 | 适用模式 | 风格特色 |
|---|---|---|
| [`webnovel-celadon-paper.css`](https://studio.chihirokk.online/zh/webnovel/#themes) | 浅色 / 深色 | **青瓷纸墨 / 青瓷墨夜素雅风**：宣纸暖白与青黛墨夜底色、青瓷低饱和强调、微圆角标签、细点阵图谱，附带全场景明暗双态青瓷自定义鼠标指针 |
| [`webnovel-fresh-eyecare.css`](https://studio.chihirokk.online/zh/webnovel/#themes) | 浅色 / 深色 | **温润豆沙茶绿 / 暖灰松林护眼风**：低白度低蓝光苔绿与暖灰暗松微玻璃、9 组柔和护眼便签色槽、星标重要节点 |
| [`webnovel-cute-strawberry.css`](https://studio.chihirokk.online/zh/webnovel/#themes) | 浅色 / 深色 | **草莓奶油手账 / 蓝莓可可夜空风**：豆沙草莓奶茶粉、可可棕粗描边斜向硬阴影、内虚线缝线、三色交替和纸胶带、糖果斜纹进度条、四角 SVG 贴纸、星心胶囊图谱与全场景可爱自定义鼠标指针 |

> 启用其中一套时，建议先关闭另外两套主题片段，避免变量互相覆盖。

---

## 3. 按场景速查：想改哪里改哪里

### 3.1 整体色调、字号与 OKLCH 多分类色盘

时间线、设定图谱与设定轨迹会自动基于主题锚点色在 OKLCH 色彩空间生成一组区分度良好且风格统一的多分类配色。想让全插件变“莫兰迪低饱和”或“糖果马卡龙”，只需调 4 个旋钮：

```css
body.theme-light {
	/* 可选：等比缩放工作台与侧栏全部 6 档界面字号（badge ～ hero） */
	/* --wn-font-base: 12px; */

	/* 多分类 OKLCH 色盘旋钮：调整锚点色与色度区间（chroma 越小越柔和） */
	--wn-palette-anchor: #5f908f;
	--wn-palette-chroma-min: 0.06;
	--wn-palette-chroma-max: 0.11;
	--wn-palette-lore-chroma-min: 0.06;
	--wn-palette-lore-chroma-max: 0.10;
}
```

如果想连 Obsidian 外观的强调色也一起固定（免得每次切片段还要手动改外观颜色），可以在 `body.theme-light` / `body.theme-dark` 中覆写 `--accent-h`、`--accent-s`、`--accent-l`、`--color-accent`、`--interactive-accent`、`--text-accent`（可参考 [官网主题库](https://studio.chihirokk.online/zh/webnovel/#themes) 中的 `webnovel-celadon-paper.css`）。如需一并柔化 Obsidian 原生的红/绿/黄等状态色（通知、Callout、危险按钮及插件内状态指示），可同时覆写 `--color-red`～`--color-pink`（及对应 `-rgb`）、`--text-success/warning/error` 与 `--background-modifier-error/success`。

---

### 3.2 卡片、浮层与徽章质感

全插件无状态卡片、重要星标卡片、弹窗浮层以及徽章共用同一组表面协议。把毛玻璃改成**纸感卡片**或**漫画贴纸硬阴影卡片**，只需几行：

```css
body.theme-light {
	/* 徽章圆角：设为 999px 一键变胶囊 */
	--wn-badge-radius: 999px;

	/* 无状态卡片：关掉毛玻璃 + 粗描边 + 漫画硬投影 */
	--wn-glass-card-bg: #fffdf9;
	--wn-glass-card-blur: 0px;
	--wn-glass-card-border: 2px solid #5c3d34;
	--wn-glass-card-radius: 16px;
	--wn-glass-card-shadow: 3px 3px 0 #5c3d34;
	--wn-glass-card-shadow-hover: 5px 5px 0 #5c3d34;

	/* 重要卡片与星标 */
	--wn-important-color: #f0a830;
	--wn-important-border: #c98018;
	--wn-important-border-hover: #a8640b;
	--wn-important-shadow: rgba(240, 168, 48, 0.28);
	--wn-important-shadow-hover: rgba(240, 168, 48, 0.42);

	/* 浮层表面（设定预览、校对、引用、下拉、图谱弹窗） */
	--wn-popover-bg: #fffaf5;
	--wn-popover-border: 2px solid #5c3d34;
	--wn-popover-shadow: 4px 4px 0 rgba(92, 61, 52, 0.85);
	--wn-popover-radius: 16px;
}
```

---

### 3.3 便签 1～9 色槽、壳体与旧便签兜底

悬浮便签、侧栏便签卡、沉浸便签卡与调色盘都走 `--wn-note-slot-1..9-bg/text`（默认留空以回退插件设置中的颜色）。想让主题彻底接管所有便签：

1. 尽量一次配齐 **1～9 号色槽**；
2. 对未匹配到色槽的旧便签或自定义色便签，加上 `:not([data-note-slot])` 兜底规则。

```css
body.theme-light {
	--wn-note-border: #5c3d34;
	--wn-note-radius: 16px;
	--wn-note-shadow: 4px 4px 0 rgba(92, 61, 52, 0.82);

	--wn-note-slot-1-bg: #f8e6ea;
	--wn-note-slot-1-text: #58333c;
	--wn-note-slot-2-bg: #fbf0db;
	--wn-note-slot-2-text: #563f26;
	/* ……按需补齐 slot-3 到 slot-9…… */
}

/* 旧便签 / 自定义色便签兜底 */
body.theme-light .wn-my-floating-sticky-note:not([data-note-slot]),
body.theme-light .webnovel-immersive-note-card:not([data-note-slot]),
body.theme-light .wn-sticky-note-list-card:not([data-note-slot]) {
	--note-bg-color: #fbf0db;
	--note-text-color: #563f26;
}
```

---

### 3.4 设定关系图谱深度换肤

图谱 Canvas 每帧透明清屏，配合 `--wn-graph-canvas-bg` 和扩展后的 `--wna-rg-*` 变量，可以直接在图谱上做出点阵手账纸、节点描边、贴纸白边文字、糖果胶囊标签与星星/爱心端点：

| 变量 | 说明 | 默认值 |
|---|---|---|
| `--wn-graph-canvas-bg` | 图谱画布背景（支持纯色、渐变、点阵） | `transparent` |
| `--wna-rg-node-stroke-width` | 节点外框描边宽度（无单位数字，> 0 启用） | `0` |
| `--wna-rg-node-stroke-color` | 节点外框颜色（未设时回退 `--background-primary`） | — |
| `--wna-rg-node-highlight-stroke-color` | 悬停/选中节点描边色 | — |
| `--wna-rg-node-font-weight` | 节点文字字重（如 `500`、`600`、`bold`） | `400` |
| `--wna-rg-node-text-stroke-width` | 节点文字描边底衬宽度（花纹背景防糊） | `0` |
| `--wna-rg-node-text-stroke-color` | 节点文字描边颜色 | — |
| `--wna-rg-label-radius` | 关系标签圆角（设 `999` 变胶囊） | `0` |
| `--wna-rg-label-bg` | 关系标签背景色 | `--background-primary` |
| `--wna-rg-label-border-width` | 关系标签边框宽度 | `0.5` |
| `--wna-rg-label-font-weight` | 关系标签字重 | `400` |
| `--wna-rg-line-dash` | 关系连线虚线（如 `3, 3`，`none` 为实线） | 实线 |
| `--wna-rg-source-marker` / `--wna-rg-target-marker` | 起/终点样式：`ring` \| `dot` \| `arrow` \| `star` \| `heart` \| `none` | `ring` / `dot` |
| `--wna-rg-important-badge-style` | 重要节点右上角微标：`dot` \| `star` \| `heart` | `dot` |
| `--wna-rg-pulse-color` / `--wna-rg-pulse-period-ms` | 聚焦连线流光颜色与周期（越小越快） | 跟随连线 / `2200` |

**示例：点阵手账风 + 贴纸描边 + 胶囊标签 + 星心端点**

```css
body.theme-light .wn-lore-graph-container {
	--wn-graph-canvas-bg: radial-gradient(rgba(181, 104, 118, 0.16) 1.3px, transparent 1.3px) 0 0 / 22px 22px, #fff8f2;
	--graph-line: #d4a69b;

	--wna-rg-node-radius: 4.5;
	--wna-rg-node-stroke-width: 1.3;
	--wna-rg-node-stroke-color: #5c3d34;
	--wna-rg-node-highlight-stroke-color: #c87d87;
	--wna-rg-node-font-weight: 600;
	--wna-rg-node-text-stroke-width: 2.6;
	--wna-rg-node-text-stroke-color: #fff9f5;

	--wna-rg-source-marker: star;
	--wna-rg-target-marker: heart;
	--wna-rg-important-badge-style: star;
	--wna-rg-important-badge-color: #f5a623;

	--wna-rg-label-radius: 999;
	--wna-rg-label-border-width: 0.9;
	--wna-rg-label-font-weight: 600;
	--wna-rg-label-bg: #fffdf9;
}
```

完整图谱变量请参考 [LORE_GRAPH_CSS_EXAMPLE.css](LORE_GRAPH_CSS_EXAMPLE.css)。

---

### 3.5 正文设定、时间线与伏笔高亮、护眼与沉浸模式

正文中的设定匹配词带有 `data-lore-category`、`data-lore-type`、`data-lore-important` 和 `data-character` 属性，可以精细区分样式（单角色规则写在分类规则之后即可覆盖）：

```css
.wn-character-match {
	border: var(--wn-lore-match-border);
	border-radius: 4px;
	padding: 0 2px;
	margin: 0 1px;
	background-color: var(--wn-lore-match-bg, color-mix(in srgb, var(--interactive-accent) 7%, transparent));
	box-decoration-break: clone;
	-webkit-box-decoration-break: clone;
}

.wn-character-match:hover {
	background-color: var(--wn-lore-match-hover-bg);
}

.wn-character-match[data-lore-category="人物设定"] {
	--wn-lore-match-color: var(--text-accent);
	--wn-lore-match-border: 1px solid color-mix(in srgb, var(--interactive-accent) 52%, transparent);
	--wn-lore-match-bg: color-mix(in srgb, var(--interactive-accent) 7%, transparent);
	--wn-lore-match-hover-bg: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
}

.wn-character-match[data-lore-type="主角"] {
	--wn-lore-match-color: var(--text-accent);
	--wn-lore-match-border: 1px solid color-mix(in srgb, var(--interactive-accent) 78%, transparent);
	--wn-lore-match-bg: color-mix(in srgb, var(--interactive-accent) 13%, transparent);
	font-weight: 600;
}

.wn-character-match[data-character="林渊"] {
	--wn-lore-match-color: var(--color-orange);
	--wn-lore-match-border: 1px solid color-mix(in srgb, var(--color-orange) 56%, transparent);
	--wn-lore-match-bg: color-mix(in srgb, var(--color-orange) 9%, transparent);
}
```

正文中的时间线与伏笔引用高亮（`.wn-reference-match`）也支持精细的 `data-*` 属性与可选变量（`--wn-ref-match-color`、`--wn-ref-match-radius`、`--wn-ref-timeline-*`、`--wn-ref-foreshadowing-*`、`--wn-ref-merged-*`）。无对应值的属性会自动省略；多条引用合并在同一段文本时，多个值以空格分隔，便于使用 `~=` 词匹配选择器：

| 属性 | 适用范围 | 取值与合并策略 |
| --- | --- | --- |
| `data-ref-important` | 通用 | 任一条目标为重要时为 `"true"`，否则省略 |
| `data-timeline-type` | 含时间线条目 | 来自 `eventType`（如 `主线`、`支线`、`Main`），去重保序空格分隔 |
| `data-foreshadowing-status` | 含伏笔条目 | 规范枚举值 `pending` / `partially_recovered` / `planned` / `recovered`，按优先级固定排序空格分隔 |
| `data-foreshadowing-kind` | 含伏笔条目 | `creation` / `recovery`，固定排序空格分隔 |
| `data-foreshadowing-stage` | 含带阶段的回收伏笔 | `stage` / `final`，固定排序空格分隔 |
| `data-foreshadowing-tags` | 含伏笔条目 | 来自伏笔标签数组，跨条目去重保序空格分隔 |

> **合并选择器技巧**：使用 `[data-foreshadowing-status="recovered"]`（精确 `=`）可仅在**全部**合并伏笔均已回收时降权淡化；使用 `[data-foreshadowing-status~="pending"]`（词匹配 `~=`）可在**任一**伏笔待回收时高亮提醒。

```css
.wn-reference-match {
	--wn-ref-match-radius: 3px;
	background-image: linear-gradient(to top, transparent 8%, var(--wn-ref-timeline-bg) 8%, var(--wn-ref-timeline-bg) 56%, transparent 56%);
}

.wn-reference-match.wn-reference-timeline,
.wn-reference-match.wn-reference-foreshadowing,
.wn-reference-match.wn-reference-merged {
	background-color: transparent;
}

.wn-reference-match.wn-reference-timeline[data-timeline-type~="主线"] {
	background-image: linear-gradient(to top, transparent 8%, color-mix(in srgb, var(--interactive-accent) 24%, transparent) 8%, color-mix(in srgb, var(--interactive-accent) 24%, transparent) 56%, transparent 56%);
}

.wn-reference-match.wn-reference-foreshadowing[data-foreshadowing-status="recovered"] {
	background-image: linear-gradient(to top, transparent 8%, color-mix(in srgb, var(--text-faint) 16%, transparent) 8%, color-mix(in srgb, var(--text-faint) 16%, transparent) 56%, transparent 56%);
}

.wn-reference-match[data-ref-important="true"]:not([data-foreshadowing-status="recovered"]) {
	background-image: linear-gradient(to top, transparent 8%, color-mix(in srgb, var(--interactive-accent) 28%, transparent) 8%, color-mix(in srgb, var(--interactive-accent) 28%, transparent) 66%, transparent 66%);
}
```

> **三层防冲突建议**：官方主题将三类正文标注彻底分层——**校对**使用底部 `2px` 清晰下划线（锯齿 / 点线 / 实线 / 双线 / 虚线），**设定词**使用「全包裹微圆角细框 + 极淡底色」，**时间线 / 伏笔**使用「下半高柔和手账荧光笔底纹」（无边框、纵向 `padding: 0`），三者叠加时互不干扰且不撑高行距或影响光标定位。

其他常用变量（完整列表见 [THEME_CSS_EXAMPLE.css](THEME_CSS_EXAMPLE.css)）：
- 护眼模式背景：`--wn-eye-care-bg`（浅色）、`--wn-eye-care-dark-bg`（深色）
- 沉浸模式：`--wn-immersive-bg`、`--wn-immersive-panel-*`、`--wn-immersive-topbar-*`
- 行号字数胶囊：`--wn-word-count-gutter-*`、`--wn-word-count-inline-*`
- 统计热力图与柱状图：`--wn-heat-negative` / `--wn-heat-0..3`、`--wn-bar-negative` / `--wn-bar-minimal..high`

---

### 3.6 全局自定义鼠标指针

插件已将全仓 230+ 处交互元素光标统一收口到 **11 个 `--wn-cursor-*` 变量**，只需覆写一次，即可同步接管时间线事件卡片、演变卡片、瀑布流、伏笔、任务板、设定板、统计热力图、快照、便签及设定关系图谱：

- `--wn-cursor-default`、`--wn-cursor-pointer`、`--wn-cursor-text`
- `--wn-cursor-grab`、`--wn-cursor-grabbing`、`--wn-cursor-move`
- `--wn-cursor-not-allowed`、`--wn-cursor-help`、`--wn-cursor-crosshair`
- `--wn-cursor-ew-resize`、`--wn-cursor-nwse-resize`

如需单独为图谱画布设置不同光标，可额外覆写 `--wn-graph-cursor-default`、`--wn-graph-cursor-pointer`、`--wn-graph-cursor-grabbing`。

> **提示**：若想一并接管 Obsidian 原生设置面板等自带 UI，请在 `body.theme-light` / `body.theme-dark` 中同时覆写内置变量 `--cursor: var(--wn-cursor-default);` 与 `--cursor-link: var(--wn-cursor-pointer);`（原生 `<select>` 展开后的系统级下拉列表受操作系统限制无法由 CSS 改写）。

```css
body.theme-light {
	--wn-cursor-default: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'%3E%3Cpath d='M5 3.5L5 22.5L10.4 17.6L14.3 24.8L17.1 23.3L13.2 16.1L20.5 15.6Z' fill='%232B3030' stroke='%23FBF9F5' stroke-width='2' stroke-linejoin='round'/%3E%3C/svg%3E") 5 3, default;
	--wn-cursor-pointer: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'%3E%3Cpath d='M5 3.5L5 22.5L10.4 17.6L14.3 24.8L17.1 23.3L13.2 16.1L20.5 15.6Z' fill='%235F908F' stroke='%23FBF9F5' stroke-width='2' stroke-linejoin='round'/%3E%3C/svg%3E") 5 3, pointer;
}
```

完整 11 态示例与 Obsidian 原生 UI 选择器可直接参考 [官网主题库](https://studio.chihirokk.online/zh/webnovel/#themes) 中的 `webnovel-celadon-paper.css` 与 `webnovel-cute-strawberry.css`。

---

## 4. 进阶装饰与避坑指南

想做出手账风的**内虚线缝线、和纸胶带、四角贴纸**，可以用 `::before` / `::after` 配合 `data:image/svg+xml` 实现（示例见 [官网主题库](https://studio.chihirokk.online/zh/webnovel/#themes) 中的 `webnovel-cute-strawberry.css` 第 5 节）。写进阶装饰时注意以下 4 点：

1. **必须加 `pointer-events: none;`**，避免伪元素盖住按钮或图谱画布导致点不动。
2. **SVG Data URI 中的 `#` 必须编码为 `%23`**（例如 `#5c3d34` 写成 `%235c3d34`），否则颜色会失效甚至整条背景不显示。
3. **工作台卡片只用 `::before`**：`.wn-lore-card` 和 `.wn-corkboard-card` 的 `::after` 已被插件用于“重要卡片星标角标”，不要覆盖它们的 `::after`。
4. **尽量不用 `!important`**：插件自身 CSS 零 `!important`；仅在强行覆写 Obsidian 原生 `--accent-*` 或原生 UI 光标时按需使用。

---

## 5. AI 一键生成专属主题 Prompt 模板

把下面这段提示词发给任意 AI，替换方括号里的风格描述即可生成可用 CSS：

```text
请为 Obsidian 插件 WebNovel Assistant 编写一套完整的明暗双模式 CSS Snippet（包含 body.theme-light 和 body.theme-dark）。

我想要的主题风格：[例如：抹茶拿铁手账风 / 复古牛皮纸书房 / 星空紫低眩光]
特殊偏好：[例如：柔和低饱和、不要覆盖我的字体、便签要补齐 1~9 色槽和未匹配兜底、图谱加点阵背景和胶囊标签]

请严格遵守：
1. 使用插件提供的变量协议：
   - 卡片/浮层/徽章：--wn-badge-radius、--wn-glass-card-*、--wn-important-*、--wn-popover-*
   - 多分类 OKLCH 色盘：--wn-palette-anchor、--wn-palette-chroma-min/max、--wn-palette-lore-chroma-min/max
   - 便签：--wn-note-*、--wn-note-slot-1..9-bg/text，以及 :not([data-note-slot]) 兜底
   - 护眼/沉浸/统计/装饰：--wn-eye-care-*、--wn-immersive-*、--wn-lore-match-*、--wn-proofreading-*、--wn-ref-*、--wn-word-count-*、--wn-heat-*、--wn-bar-*、--wn-floating-stats-*
   - 设定关系图谱：.wn-lore-graph-container 下的 --wn-graph-canvas-bg、--wna-rg-node-stroke-*、--wna-rg-node-font-weight、--wna-rg-node-text-stroke-*、--wna-rg-label-radius/bg/border-width/font-weight、--wna-rg-source-marker/target-marker（支持 ring|dot|arrow|star|heart|none）、--wna-rg-important-badge-style（dot|star|heart）、--wna-rg-pulse-*
   - 可选全局鼠标指针：--wn-cursor-default/pointer/text/grab/grabbing/move/not-allowed/help/crosshair/ew-resize/nwse-resize
2. 伪元素装饰必须设置 pointer-events: none，且工作台卡片 .wn-lore-card / .wn-corkboard-card 不要覆盖 ::after。
3. SVG Data URI 中的 # 必须编码为 %23。
4. 默认不要覆写 --font-interface 和 --wna-rg-font-family。
```

---

## 6. 常见问题与参考资料

- **启用了片段但没变化？**
  确认文件位于 `.obsidian/snippets/` 且在 **设置 → 外观 → CSS 代码片段** 中已打开开关；如果你修改的是已有片段，先关再开一次即可刷新。若同时启用了多套主题片段，请关闭旧的避免冲突。
- **设定图谱的颜色或描边没刷新？**
  保存片段后 Obsidian 通常会触发重绘；如未立即更新，关闭工作台图谱标签页后重新打开即可。
- **想自定义 OBS 直播叠加层？**
  OBS 浏览器源使用另一套独立 CSS，请见 [OBS 叠加层 CSS 指南](OBS_OVERLAY_CSS_GUIDE.md)。

**更多参考：**
- [全插件主题 CSS 变量完整示例](THEME_CSS_EXAMPLE.css)
- [设定图谱 CSS 变量完整示例](LORE_GRAPH_CSS_EXAMPLE.css)
- [OBS 叠加层 CSS 指南](OBS_OVERLAY_CSS_GUIDE.md)
- [用户使用指南](USER_GUIDE.md)
