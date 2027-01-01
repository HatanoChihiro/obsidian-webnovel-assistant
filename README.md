<a id="english"></a>

<div align="center">

<img width="160" alt="WebNovel Assistant Logo" src="assets/webnovel-assistant-logo.png" />

# WebNovel Assistant

**English** · **[Website](https://studio.chihirokk.online/en/webnovel/)** | **[简体中文](#中文)** · **[中文官网](https://studio.chihirokk.online/zh/webnovel/)**

<sub>🌐 **Supported UI Languages**: 简体中文 · 繁體中文 · English · 日本語 (auto-detected from Obsidian or switchable in Settings; translation contributions for more languages are welcome via PR or Issue)</sub>

[![License](https://img.shields.io/github/license/HatanoChihiro/obsidian-webnovel-assistant?color=blue)](LICENSE)
[![Obsidian Plugin](https://img.shields.io/badge/Obsidian-Plugin-8b5cf6?logo=obsidian)](https://obsidian.md/plugins?id=web-novel-assistant)

An all-in-one writing studio for novel and story writers in Obsidian.<br />
<sub>Plain Markdown · 100% Offline & Local-First · Desktop & Mobile · No Account or AI Required</sub><br />
Word counts & goals · Continuous manuscript writing · Writing Journey & chapter snapshots · Timeline & foreshadowing · Lore lookup & graphs.

<a href="https://studio.chihirokk.online/en/webnovel/docs/"><kbd>📖 User Guide</kbd></a>
<a href="https://studio.chihirokk.online/en/webnovel/cloud/"><kbd>☁️ Cloud Snapshots & Sync</kbd></a>
<a href="https://studio.chihirokk.online/en/webnovel/docs/09-theme-customization/"><kbd>🎨 Theme Guide</kbd></a>
<a href="https://studio.chihirokk.online/en/webnovel/docs/10-obs-overlay-css/"><kbd>🎥 OBS CSS Guide</kbd></a>
<a href="doc/CHANGELOG.md"><kbd>📋 Changelog</kbd></a>

<details>
<summary><kbd>💖 Support the Project · Buy the Author a Coffee</kbd></summary>

<br />

If this plugin helps with your writing, consider supporting the author. Your support is the greatest motivation for continuous updates!

<a href="https://ko-fi.com/hatanochihiro"><img width="210" alt="Support me on Ko-fi" src="assets/kofi-button.png" /></a>

<sub>You can also support ongoing development by trying <a href="https://studio.chihirokk.online/en/webnovel/cloud/"><strong>Koinu Cloud</strong></a> — optional zero-config end-to-end encrypted cloud snapshots & backup (15-day / 50 MB free trial, no lock-in).</sub>

</details>

<img width="100%" alt="hero" src="assets/hero_en.gif" />

</div>

<br />

## 🧭 Why WebNovel Assistant?

- **Built for any long-form fiction**: Despite the name, it works equally well for standalone novels, multi-book fantasy/sci-fi series, serial fiction (Royal Road, Wattpad, AO3), and web novels — with **Standard** English word counting enabled by default.
- **Plain Markdown, zero lock-in**: Chapters, outlines, and lore remain ordinary `.md` files in your vault. Uninstall the plugin anytime and your manuscript stays completely untouched.
- **100% offline, open-source & no AI bloat**: Core writing, stats, worldbuilding, proofreading, and local snapshots run entirely offline under MIT License — no account, subscription, or forced AI features.
- **Desktop & mobile parity**: Write across desktop, iOS, and Android with streamlined mobile immersive/manuscript modes, fullscreen horizontal lore trajectories, and a configurable floating stats widget.
- **Manuscript drafting meets series continuity**: Combines Scrivener-style continuous manuscript browsing, chapter corkboards, and snapshot replay with multi-stage foreshadowing tracking, lore relation graphs, and timeline trajectories.

<br />

## ✨ Feature Highlights

### 🏠 Creative Homepage
<sub>Full-width Dashboard · Dynamic Welcome · Novel Overview · Stats Panel · One-Click New Novel & Import Novel</sub>

<img width="100%" alt="homepage" src="assets/homepage_en.gif" />

### 🗂️ Writing Workbench
<sub>All Chapters Panel · Timeline Board · Foreshadowing Board · Lore Board · Task Board · Writing Journey</sub><br />
<sub>Show only the boards you need. Writing Journey records work and chapter changes with filtering, sorting, navigation, and chapter-status word-count snapshots; history from before recording began is not backfilled</sub>

<img width="100%" alt="workbench" src="assets/workbench_en.gif" />

### 🌑 Immersive Writing Mode
<sub>Desktop fullscreen focus & streamlined mobile immersive view · Typewriter scroll & line dimming · Configurable dashboard · Four auxiliary regions & reference documents</sub><br />
<sub>Scrivenings-style Manuscript Mode lets you browse chapters continuously with status filtering and per-chapter overrides, click a passage to continue in the native editor, and resume cursor and reading positions per work; the desktop chapter status panel keeps chapter details within reach</sub>

<img width="100%" alt="immersive-mode" src="assets/immersive-mode_en.gif" />

### 📊 Word Count & Goals
<sub>3 Counting Modes (English words, CJK & web-novel counts) · Multi-direction Goal Tracking · Strict Chapter Mode · Selection Count Tooltip · Chapter Exclusion · Folder Word Counts</sub>

<img width="100%" alt="word-count-gutter" src="assets/word-count-gutter_en.gif" />

### ⏱️ Focus Time Tracking
<sub>Workspace-aware focus/idle tracking · Heatmap & writing trends · Efficiency statistics · Daily active hours & writing-speed details</sub>

<img width="100%" alt="history-chart" src="assets/history-chart_en.gif" />

### 🕰️ Chapter Snapshots & Replay
<sub>Three snapshot providers: local Obsidian File Recovery (default), optional Object Storage (self-hosted R2/OSS/COS/MinIO/S3 or Koinu Cloud with local AES-256-GCM E2EE), and Fast Note Sync · Version diffing & 1x / 3x / 5x / 10x replay · Pause to export full Markdown or restore after confirmation and backup</sub><br />
<sub>Local File Recovery snapshots stay on the current device; enable an optional cloud provider for cross-device snapshot history, encrypted plugin data backup, and latest-chapter sync (replays show saved versions, not individual keystrokes)</sub>

<img width="100%" alt="chapter-snapshot" src="assets/chapter-snapshot_en.gif" />

| Snapshot Provider | Cost | Setup | Cross-Device Snapshots, Backup & Sync | Lock-In |
|:---|:---|:---|:---|:---|
| **Obsidian File Recovery** *(Default)* | Free | Zero-config (local only) | Current device only | None |
| **Self-Hosted Object Storage** *(R2 / OSS / COS / MinIO / S3)* | Your bucket cost (free in plugin) | Configure your own bucket & keys | Yes — local **AES-256-GCM** encryption enabled by default | None |
| **[Koinu Cloud](https://studio.chihirokk.online/en/webnovel/cloud/)** *(Optional Hosted)* | **15-day / 50 MB free trial**, then optional plan | **Zero-config** (email sign-in) | Yes — mandatory local **AES-256-GCM** E2EE, encrypted plugin backup & latest-chapter sync | None (30-day read-only grace period; switch anytime) |

<sub>Also supports reading snapshot history from the third-party <strong>Fast Note Sync</strong> plugin. Core writing features are 100% free and offline — <a href="https://studio.chihirokk.online/en/webnovel/cloud/">learn more about Koinu Cloud &amp; start a 15-day free trial →</a></sub>

### 🔍 Proofreading
<sub>Fully local inline diagnostics · Typos, custom terms & synonym consistency · Text-aware English/Chinese punctuation · Optional Chinese grammar rules (De/Di/De) · Review cards & confirmed one-at-a-time replacement · Per-occurrence/whole-word dismissal and ignored-item recovery</sub>

<img width="100%" alt="proofreading" src="assets/proofreading_en.gif" />

### 📝 Creative Assistants

<table>
<tr>
<td width="33%" align="center" valign="top"><img width="100%" alt="foreshadowing" src="assets/foreshadowing_en.gif" /><br /><b>Foreshadowing Manager</b><br /><sub>Plant → Multi-stage tracking → Payoff</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="timeline" src="assets/timeline_en.gif" /><br /><b>Timeline System</b><br /><sub>Pending events, multi-type nodes, per-event lore & horizontal trajectory</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="corkboard" src="assets/corkboard_en.gif" /><br /><b>Chapter Corkboard</b><br /><sub>Card overview, status & synopsis editing</sub></td>
</tr>
<tr>
<td width="33%" align="center" valign="top"><img width="100%" alt="lore-lookup" src="assets/lore-lookup_en.gif" /><br /><b>Lore Quick Lookup & Graph</b><br /><sub>Nested folders, file entries, auto-highlights & relation graph</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="sticky-note" src="assets/sticky-note_en.gif" /><br /><b>Sticky Notes</b><br /><sub>Auto-save, Markdown render</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="task" src="assets/task_en.gif" /><br /><b>Task Tracker</b><br /><sub>Recurring writing tasks, custom deadlines & flexible opt-out</sub></td>
</tr>
<tr>
<td width="33%" align="center" valign="top"><img width="100%" alt="search" src="assets/search_en.gif" /><br /><b>Advanced Search</b><br /><sub>Search by book, global or custom scope</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="merge" src="assets/merge_en.gif" /><br /><b>Merge Chapters</b><br /><sub>Desktop preview & revision · Mobile preview & export</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="auto-create-next" src="assets/auto-create-next_en.gif" /><br /><b>Smart Chapter Creation & Split</b><br /><sub>Smart increment · Cursor split · Chapter templates</sub></td>
</tr>
</table>

### 🎥 OBS Streaming Overlay & 📱 Mobile

| 🎥 OBS Overlay | 📱 Mobile |
|:---|:---|
| Real-time writing stats in OBS | Streamlined immersive & manuscript mode, fullscreen horizontal lore trajectory |
| Custom style, opacity & content | 9 configurable stats in a floating widget with edge docking & auto-collapse |
| Local HTTP data, without intermediate statistics files | **Copy Document Pure Text** — available on all platforms, useful for long documents on mobile |

<br />

## 📥 Installation

Requires Obsidian 1.8.7 or later.

| Method | Steps |
|:-------|:------|
| **Community Plugins** *(Recommended)* | Settings → Community Plugins → Browse → Search **"WebNovel Assistant"** → Install → Enable |
| **BRAT** | Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) → Add repo `HatanoChihiro/obsidian-webnovel-assistant` → Enable |
| **Manual** | Download `main.js`, `manifest.json`, and `styles.css` from the same [Release](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/releases) → Place in `.obsidian/plugins/web-novel-assistant/` → Reload and enable |

## 🚀 Quick Start

1. **Choose the workspace**: For a library under `Novels/`, enter that parent directory in Workspace Folders, one directory per line. Leave empty for vault-wide scanning. **Note**: Even if your vault has only one novel, place it in its own dedicated work folder rather than directly in the vault root:

   ```text
   YourVault/
   └── Novels/                  ← optional Workspace Folder
       └── My First Novel/      ← dedicated folder for each work
           ├── Chapter 01.md
           └── Lore/
   ```

2. **Prepare a work**: Right-click the first workspace folder to create or import a work. For existing works, open a chapter and follow the guide to configure Novel Info and lore.
3. **Start writing**: View word counts in the desktop status bar, run **Set Chapter Word Count Goal**, and open the **Writing Workbench** to manage chapters and references.
4. **Enable what you need**: Typography, proofreading, ordinary-editor typewriter scrolling, manuscript mode, and the mobile floating widget are off by default. Find options with settings search; Immersive Mode is available on both desktop and mobile.

<details>
<summary><kbd>🎯 Key Commands</kbd></summary>

| Command | Description |
|---------|-------------|
| Toggle Immersive Writing Mode | Full-screen distraction-free writing |
| Toggle Writing Status Panel | Detailed stats & history charts |
| Toggle Foreshadowing Panel | Manage foreshadowing & resolution |
| Toggle Timeline Panel | Manage story timeline |
| Toggle Writing Workbench View | Chapters, timeline, foreshadowing, lore, task, and Writing Journey boards |
| Open Chapter Overview | Card-style chapter overview |
| Start/Pause Focus Time Tracking | Toggle focus/idle tracking |
| Mark as Foreshadowing | Mark selected text as foreshadowing |
| Create Blank Sticky Note | New floating sticky note |
| Advanced Search | Search by book/global/custom scope |
| Go to Previous / Next Chapter (Create if Missing) | Navigate chapters in order and smart-create the next chapter at the end |
| Split Chapter at Cursor | Move the text after the cursor into a template-based new chapter |
| Compare Current Chapter with Snapshot | View local or cloud snapshot versions, differences, and replay |
| Toggle Ordinary Editor Typewriter Scrolling | Toggle centered scrolling and unfocused-line dimming in the ordinary editor |
| Rebuild Lore Cache | Rebuild lore entries and chapter reference statistics |
| Add to Proofreading Dictionary | Add selected text from any Markdown document to a custom dictionary |

> All commands can get custom shortcuts in **Settings → Hotkeys**

> Need setup details or troubleshooting? See the full [User Guide](https://studio.chihirokk.online/en/webnovel/docs/) / [使用指南](https://studio.chihirokk.online/zh/webnovel/docs/) (offline source files in [doc/](doc/)).

</details>

<details>
<summary><kbd>⚙️ Key Settings</kbd></summary>

| Setting | Default | Description |
|---------|---------|-------------|
| Language | Auto | UI language — auto-detects Obsidian locale |
| Default Chapter Goal | 3000 | Chapter word goal for new files |
| Daily Goal | 5000 | Daily writing target |
| Show Status Bar Word Count & Timer | Off | Show or hide word count, chapter progress, and focus timer status in the status bar |
| Show Word Counts in File Explorer | Off | Folder word counts in sidebar |
| Smart Chapter Sorting | Off | Auto-sort by chapter numbers |
| Workbench View Visibility | All shown | Show or hide any of the six Workbench boards |
| Typewriter Mode (Ordinary Editor) | Off | Independent center offset and unfocused-line opacity |
| Manuscript Mode | Off | Browse and switch chapters continuously in Immersive Mode with status filtering and per-chapter overrides |
| Typography / Proofreading | Off | Enable by scope; official proofreading dictionaries require manual download |
| Eye Care Mode | Off | Warm background color |
| Foreshadowing Filename | `Foreshadowing` | Customizable per workspace |
| Timeline Filename | `Timeline` | Customizable per workspace |
| Timed Task Filename | `Timed Task` | Customizable per workspace |
| Lore Folder Name | `Lore` | Supports dictionary outline mode |
| Word Count Mode | Standard | Standard / Web Novel / Native algorithm |

</details>

<details>
<summary><kbd>🎨 OBS Overlay Setup</kbd></summary>

1. Plugin settings → Enable **OBS Overlay**
2. OBS → Add **Browser Source** → URL `http://127.0.0.1:24816/`
3. Start with **400×700px**, adjust for enabled items, and refresh the browser source after changing styles

See [OBS Overlay CSS Guide](https://studio.chihirokk.online/en/webnovel/docs/10-obs-overlay-css/) for full customization.

</details>

<details>
<summary><kbd>🎨 Theme & Style Customization</kbd></summary>

Copy a ready-made theme or example snippet into your vault's `.obsidian/snippets/` folder and enable it in **Settings → Appearance → CSS snippets** (no plugin rebuild needed):

- **[Theme Customization Guide](https://studio.chihirokk.online/en/webnovel/docs/09-theme-customization/)**: quick start, scenario recipes, deep graph skinning, global cursors, and AI theme prompt template
- **Ready-to-Use Themes**: Preview and download the three light/dark themes (**Celadon Paper**, **Warm Sage Eye-Care**, and **Strawberry Cream Journal**) from the [Official Theme Gallery](https://studio.chihirokk.online/en/webnovel/#themes)
- [Full-Plugin Theme CSS Example](doc/THEME_CSS_EXAMPLE.css): card surfaces, importance highlights, popovers, sticky notes, eye-care/immersive mode, editor decorations, global cursors, and stats charts
- [Lore Graph CSS Example](doc/LORE_GRAPH_CSS_EXAMPLE.css): canvas patterns, node outlines, pill labels, star/heart markers, pulse glow, evolution diff colors, exited nodes, and toolbar/legend overlays

</details>

<details>
<summary><kbd>❓ Frequently Asked Questions</kbd></summary>

- **Is this only for web novels or Chinese fiction?**
  No. Despite the name, WebNovel Assistant works for standalone novels, multi-book series, serial fiction, and fanfiction in any language. **Standard** word count mode (enabled by default) accurately counts English words alongside CJK characters, and you can switch to **Native** or **Web Novel** counting anytime.
- **How does it compare to Longform?**
  [Longform](https://github.com/kevboh/longform) is great for lightweight scene organization and flexible compile workflows. WebNovel Assistant focuses on an integrated studio experience inside Obsidian — combining continuous manuscript reading, chapter corkboards, multi-stage foreshadowing, lore lookup & relation graphs, focus/goal analytics, chapter snapshot replay, OBS streaming overlays, and mobile ergonomics.
- **Does it lock or alter my Markdown files?**
  No. Your chapters and lore notes remain plain `.md` files stored inside your vault. Plugin settings and writing stats are kept separately, so removing the plugin leaves your manuscript untouched.
- **Why aren't my existing chapters detected after installation?**
  Make sure each book lives inside its own folder (e.g., `Novels/My Book/Chapter 01.md`) rather than directly in the vault root, and verify that the parent folder matches your **Workspace Folders** setting (or leave it blank to scan all top-level book folders).

</details>

<br />

## 🌐 Network Use & Optional Paid Service Disclosure

The core plugin is free and open-source (MIT License). All writing, statistics, lore, proofreading, and local snapshot features work completely offline with **no account or payment required**. Cloud snapshots and data backups are **optional and disabled by default**.

- **Proofreading Dictionaries (Manual Download)**: Proofreading and note analysis run locally with no automatic downloads. Basic Chinese typo and De/Di/De (的/地/得) grammar dictionaries are not bundled; only when you explicitly click **Update Basic Dictionary** or **Update Grammar Dictionary** does the plugin use Obsidian's `requestUrl` API to fetch public JSON dictionaries from `raw.githubusercontent.com/HatanoChihiro/obsidian-webnovel-assistant`. No note content, vault paths, device IDs, account data, or telemetry is uploaded; responses are strictly validated as JSON data and never executed as code.
- **Optional Cloud Snapshots & Backup (Self-Hosted / Koinu Cloud)**:
  - **Self-Hosted Object Storage**: Connect your own Cloudflare R2, Aliyun OSS, MinIO, or S3-compatible bucket at no cost from the plugin.
  - **Koinu Cloud (`https://studio.chihirokk.online`)**: An optional, paid zero-config hosting service operated by the plugin author (**Koinu Studio**, independent of and not affiliated with Obsidian). It connects to `https://studio.chihirokk.online/api/v1` and short-lived presigned storage URLs only when you explicitly select it and sign in. New email accounts receive a **15-day / 50 MB free trial**. Billing, renewals, and license code redemptions are handled externally on the website. Expired plans enter a **30-day read-only grace period** (browsing, replay, and export remain available), and you can switch back to self-hosted storage or local snapshots anytime with no lock-in. See the [Service Overview](https://studio.chihirokk.online/en/webnovel/cloud/) and [Privacy & Encryption Disclosure](https://studio.chihirokk.online/en/webnovel/privacy/).
  - **Data Transmitted & Encryption**: Only when cloud snapshots, backups, or latest-chapter sync are enabled are chapter snapshots, the encrypted recent-chapter index (`meta/recent.wnc1`), and optional plugin data backups transmitted. Local **AES-256-GCM end-to-end encryption** is enabled by default for self-hosted storage and enforced for Koinu Cloud before upload; encryption passphrases, auth tokens, device IDs, and S3 keys are stored exclusively in Obsidian's local credential layer (`SecretStorage` / `app.saveLocalStorage`), **never in `data.json`**.
- **OBS Overlay**: When enabled, its browser source polls the local statistics endpoint at `127.0.0.1`. Custom CSS referencing remote images or fonts may also contact those addresses.

Settings, writing statistics, and sticky notes are stored in `data.json`; Writing Journey is stored in Novel Info, while native snapshots stay on the current device. See the [Data Storage, Cloud Sync & Snapshots Guide](https://studio.chihirokk.online/en/webnovel/docs/05-sync-and-snapshots/) for backup and sync scope.

<br />

<div align="center">

## 📄 License & 💬 Feedback

[MIT License](LICENSE)

⭐ Star · 🐛 [Issues](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/issues) · 💡 [Discussions & Feature Requests](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/discussions)

<br />

**Happy writing!** ✍️

</div>

---

<a id="中文"></a>

<div align="center">

<img width="160" alt="WebNovel Assistant Logo" src="assets/webnovel-assistant-logo.png" />

# WebNovel Assistant

**[English](#english)** · **[Website](https://studio.chihirokk.online/en/webnovel/)** | **中文** · **[中文官网](https://studio.chihirokk.online/zh/webnovel/)**

<sub>🌐 **界面语言支持**：简体中文 · 繁體中文 · English · 日本語（随 Obsidian 语言自动匹配，亦可在设置中切换；欢迎更多语言的使用者通过 PR 或 Issue 贡献翻译）</sub>

[![License](https://img.shields.io/github/license/HatanoChihiro/obsidian-webnovel-assistant?color=blue)](LICENSE)
[![Obsidian Plugin](https://img.shields.io/badge/Obsidian-Plugin-8b5cf6?logo=obsidian)](https://obsidian.md/plugins?id=web-novel-assistant)

为网络小说与故事创作者打造的 Obsidian 一站式写作套件。<br />
<sub>纯 Markdown 零锁定 · 完全离线本地运行 · 桌面与移动端全平台 · 无需账号、无强制 AI</sub><br />
字数统计与目标追踪 · 连续原稿写作 · 作品历程与章节快照 · 时间线与伏笔 · 设定速查与图谱。

<a href="https://studio.chihirokk.online/zh/webnovel/docs/"><kbd>📖 使用指南</kbd></a>
<a href="https://studio.chihirokk.online/zh/webnovel/cloud/"><kbd>☁️ 云端快照与同步</kbd></a>
<a href="https://studio.chihirokk.online/zh/webnovel/docs/09-theme-customization/"><kbd>🎨 主题定制教程</kbd></a>
<a href="https://studio.chihirokk.online/zh/webnovel/docs/10-obs-overlay-css/"><kbd>🎥 OBS CSS 指南</kbd></a>
<a href="doc/CHANGELOG.md"><kbd>📋 更新日志</kbd></a>

<details>
<summary><kbd>💖 支持项目 · 请作者喝杯咖啡</kbd></summary>

<br />

如果这个插件对你的码字事业有所帮助，欢迎支持作者，你的支持是我持续更新的最大动力！

<img width="500" alt="赞赏码" src="assets/donate.png" />

<sub>除直接打赏外，也欢迎试用由作者维护的 <a href="https://studio.chihirokk.online/zh/webnovel/cloud/"><strong>小狗云存储（Koinu Cloud）</strong></a>——可选零配置端到端加密云快照与数据备份（新用户享 15 天 / 50 MB 免费试用，无厂商锁定）。</sub>

</details>

<img width="100%" alt="hero" src="assets/hero.gif" />

</div>

<br />

## 🧭 为什么选择 WebNovel Assistant？

- **不止于网文，覆盖全品类长篇创作**：无论网络连载、传统长篇、多卷奇幻/科幻还是同人创作都适用，内置标准（英文按词 + 中日韩字符）、网文、原生三种字数统计模式。
- **纯 Markdown 文件，零格式锁定**：章节正文、大纲与设定始终是标准 `.md` 文件，卸载插件或迁移至其他工具时文稿完整无损。
- **开源免费、完全离线、无强制 AI**：写作、统计、设定、校对与本机快照均完全离线运行（MIT 协议），无需注册登录，不绑定订阅，也不强行塞入 AI 功能。
- **桌面端与移动端完整支持**：同时兼顾桌面全屏沉浸与移动端精简沉浸、连续原稿浏览、全屏横向设定轨迹及可配置悬浮统计小窗。
- **打通码字手感与长篇架构管理**：把连续原稿阅读、章节一览卡片、本机快照回放，与多阶段伏笔回收、设定关系图谱、时间线轨迹整合在同一写作工作台。

<br />

## ✨ 功能一览

### 🏠 创作主页
<sub>全宽仪表盘 · 动态欢迎语 · 作品总览 · 数据面板 · 一键新建与导入作品</sub>

<img width="100%" alt="homepage" src="assets/homepage.gif" />

### 🗂️ 写作工作台
<sub>全章节面板 · 时间轴看板 · 伏笔看板 · 设定看板 · 任务看板 · 写作历程</sub><br />
<sub>六类视图可按需显示；写作历程记录作品与章节变化，支持筛选、排序、跳转及章节状态字数快照，不补写开始记录前的历史</sub>

<img width="100%" alt="workbench" src="assets/workbench.gif" />

### 🌑 沉浸写作模式
<sub>桌面端全屏专注与移动端精简沉浸 · 打字机滚动与行淡化 · 可配置仪表盘 · 四区域辅助面板与参考文档</sub><br />
<sub>原稿模式支持连续浏览章节、按章节状态筛选与单章覆盖显示，点击正文切换到原生编辑器继续写作，按作品记忆光标与浏览位置；桌面端章节状态辅助面板方便随时查看与编辑章节资料</sub>

<img width="100%" alt="immersive-mode" src="assets/immersive-mode.gif" />

### 📊 字数统计与目标追踪
<sub>3种字数统计模式 · 多向目标追踪 · 严格章节模式 · 选区字数提示 · 章节排除统计 · 文件夹字数显示</sub>

<img width="100%" alt="word-count-gutter" src="assets/word-count-gutter.gif" />

### ⏱️ 专注时间追踪
<sub>按工作区识别专注与摸鱼 · 热力图与写作趋势 · 效率统计 · 单日活跃时段与时速详情</sub>

<img width="100%" alt="history-chart" src="assets/history-chart.gif" />

### 🕰️ 章节快照与回放
<sub>支持三种快照源：本机 Obsidian 文件恢复（默认）、可选对象存储（自建 R2/OSS/COS/MinIO/S3 或小狗云存储，支持本地 AES-256-GCM 端到端加密）及 Fast Note Sync · 差异对比与 1x / 3x / 5x / 10x 逐版回放 · 暂停后导出完整 Markdown，或经确认与备份后恢复所选快照</sub><br />
<sub>本机文件恢复快照仅保留在当前设备；启用可选云端快照源后可跨设备查看与回放历史版本，并可选开启加密数据备份与云端最新章节同步（回放展示留存版本差异，并非完整按键记录）</sub>

<img width="100%" alt="chapter-snapshot" src="assets/chapter-snapshot.gif" />

| 快照方案 | 费用 | 配置门槛 | 跨端快照、加密备份与章节同步 | 厂商锁定 |
|:---|:---|:---|:---|:---|
| **Obsidian 文件恢复** *(默认)* | 免费 | 零配置（仅本机） | 仅当前设备留存 | 无 |
| **自建对象存储** *(R2 / OSS / COS / MinIO / S3)* | 仅云厂商存储费（插件免费） | 需自行建桶并配置密钥 | 支持（默认本地 **AES-256-GCM** 端到端加密） | 无 |
| **[小狗云存储（Koinu Cloud）](https://studio.chihirokk.online/zh/webnovel/cloud/)** *(可选托管)* | **新用户 15 天 / 50 MB 免费试用**，后续按需订阅 | **零配置，邮箱登录即用** | 支持（强制本地 **AES-256-GCM** 端到端加密、插件数据备份与最新章节同步） | 无（到期 30 天只读宽限，随时切回本地或自建） |

<sub>同时支持接入第三方 <strong>Fast Note Sync</strong> 插件读取云端快照。核心写作功能永久免费且完全离线——<a href="https://studio.chihirokk.online/zh/webnovel/cloud/">了解小狗云存储并开启 15 天免费试用 →</a></sub>

### 🔍 校对
<sub>完全本地的编辑器内联检查 · 错词与敏感词 · 近义词一致性 · 中英文语境标点 · 可选“的/地/得”规则 · 建议卡片与确认后单处替换 · 单处/整词忽略及记录恢复</sub>

<img width="100%" alt="proofreading" src="assets/proofreading.gif" />

### 📝 创作辅助工具

<table>
<tr>
<td width="33%" align="center" valign="top"><img width="100%" alt="foreshadowing" src="assets/foreshadowing.gif" /><br /><b>伏笔管理</b><br /><sub>标注 → 阶段推进 → 彻底回收</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="timeline" src="assets/timeline.gif" /><br /><b>时间线系统</b><br /><sub>待排事件、多类型节点、事件级设定与横向轨迹</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="corkboard" src="assets/corkboard.gif" /><br /><b>章节一览</b><br /><sub>卡片式展示、状态标记、摘要编辑</sub></td>
</tr>
<tr>
<td width="33%" align="center" valign="top"><img width="100%" alt="lore-lookup" src="assets/lore-lookup.gif" /><br /><b>设定速查与图谱</b><br /><sub>嵌套目录、单文件词条、自动标注与关系图谱</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="sticky-note" src="assets/sticky-note.gif" /><br /><b>悬浮便签</b><br /><sub>自动保存、Markdown渲染</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="task" src="assets/task.gif" /><br /><b>任务追踪</b><br /><sub>创建周期任务、支持自主放弃</sub></td>
</tr>
<tr>
<td width="33%" align="center" valign="top"><img width="100%" alt="search" src="assets/search.gif" /><br /><b>高级搜索</b><br /><sub>支持当前书籍、全局、自定义，快速跳转</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="merge" src="assets/merge.gif" /><br /><b>合并章节</b><br /><sub>桌面预览修订 · 移动端预览导出</sub></td>
<td width="33%" align="center" valign="top"><img width="100%" alt="auto-create-next" src="assets/auto-create-next.gif" /><br /><b>智能创建与拆分章节</b><br /><sub>智能递增 · 光标拆分 · 章节模板</sub></td>
</tr>
</table>

### 🎥 OBS直播叠加层 & 📱 移动端

| 🎥 OBS叠加层 | 📱 移动端 |
|:---|:---|
| 实时显示写作数据 | 精简沉浸写作与原稿模式、全屏横向设定轨迹 |
| 自定义样式、透明度、内容 | 9 项可配置统计悬浮小窗，贴边吸附与自动收起 |
| 本机 HTTP 数据接口，无需统计中间文件 | **复制本文档纯净文本** — 全平台可用，尤其适合移动端长文 |

<br />

## 📥 安装

需要 Obsidian 1.8.7 或更高版本。

| 方式 | 步骤 |
|:-----|:-----|
| **社区插件市场** *(推荐)* | 设置 → 第三方插件 → 浏览 → 搜索 **"WebNovel Assistant"** → 安装 → 启用 |
| **BRAT** | 安装 [BRAT](https://github.com/TfTHacker/obsidian42-brat) → 添加仓库 `HatanoChihiro/obsidian-webnovel-assistant` → 启用 |
| **手动安装** | 从 [Releases](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/releases) 同一版本下载 `main.js`、`manifest.json`、`styles.css` → 放入 `.obsidian/plugins/web-novel-assistant/` → 重载后启用 |

## 🚀 快速开始

1. **确认工作区**：多部作品放在 `小说/` 等总目录下时，将其填入工作区设置，一行一个目录；留空则扫描全库。**注意**：即使全库只写一部小说，也需建立独立的作品文件夹（勿将章节或设定直接散放在库根目录）：

   ```text
   你的仓库/
   └── 小说/                     ← 可选：填入工作区设置的总目录
       └── 我的第一本书/          ← 每部作品单独一个文件夹
           ├── 第1章.md
           └── 设定/
   ```

2. **准备作品**：在文件浏览器右键第一项工作区文件夹新增或导入作品；已有作品可直接打开章节，并按指南配置作品信息与设定。
3. **开始写作**：桌面状态栏查看字数；执行 **设定本章目标字数** 设置目标，打开 **写作工作台** 管理章节与资料。
4. **按需开启**：排版、校对、普通编辑打字机滚动、原稿模式与移动端浮窗默认关闭；可用设置页搜索定位选项。桌面端与移动端均可进入沉浸模式。

<details>
<summary><kbd>🎯 主要命令</kbd></summary>

| 命令 | 说明 |
|------|------|
| 进入/退出 沉浸写作模式 | 切换全屏沉浸创作环境 |
| 打开/关闭写作实时状态面板 | 详细统计和历史图表 |
| 打开/关闭伏笔面板 | 管理伏笔标注和回收 |
| 打开/关闭时间线面板 | 管理故事时间线 |
| 打开写作工作台面板 | 管理章节、时间线、伏笔、设定、任务和写作历程看板 |
| 打开章节一览 | 卡片式展示章节纲要 |
| 开始/暂停 专注时间统计 | 切换专注/摸鱼计时 |
| 标注为伏笔 | 将选中文字标注为伏笔 |
| 新建空白悬浮便签 | 创建浮动便签 |
| 高级搜索 | 搜索书籍/全局/自定义范围 |
| 跳转到上一章 / 下一章（不存在时创建） | 按章节顺序切章，末章可智能递增创建下一章 |
| 在光标处拆分章节 | 将光标后的正文移入按模板创建的新章节 |
| 对比当前章节与快照 | 查看本机或云端留存版本、差异和回放 |
| 启用/禁用普通编辑打字机滚动 | 切换普通编辑器的居中滚动与非聚焦行淡化 |
| 重建设定缓存 | 重建设定条目和章节设定引用统计 |
| 标注为词库 | 将任意 Markdown 文档中的选中文字录入自定义词典 |

> 所有命令可在 **设置 → 快捷键** 中自定义

> 详细设置与故障排查请参阅官网完整[使用指南](https://studio.chihirokk.online/zh/webnovel/docs/) / [User Guide](https://studio.chihirokk.online/en/webnovel/docs/)（离线或镜像阅读可查看仓库内 [doc/](doc/) 源文件）。

</details>

<details>
<summary><kbd>⚙️ 主要设置</kbd></summary>

| 设置 | 默认值 | 说明 |
|------|--------|------|
| 语言 | 跟随系统 | 界面语言，首次安装自动检测 |
| 默认章节目标 | 3000 | 新文件的默认章节目标 |
| 今日目标字数 | 5000 | 今日写作目标 |
| 显示状态栏字数动态 | 关闭 | 在状态栏显示/隐藏字数、章节进度与专注计时状态 |
| 显示文件列表字数 | 关闭 | 大型项目建议关闭 |
| 智能章节排序 | 关闭 | 自动按章节编号排序 |
| 写作工作台视图显示 | 全部显示 | 按需显示或隐藏六类工作台视图 |
| 打字机滚动（普通编辑） | 关闭 | 独立设置居中偏移量与非聚焦行透明度 |
| 原稿模式 | 关闭 | 在沉浸模式中连续浏览和切换章节，支持按状态筛选与单章覆盖 |
| 排版 / 校对 | 关闭 | 按作用域启用；校对官方词库需手动下载 |
| 护眼模式 | 关闭 | 编辑器背景护眼色 |
| 伏笔文件名 | `伏笔` | 可按工作区自定义 |
| 时间线文件名 | `时间线` | 可按工作区自定义 |
| 限时任务文件名 | `限时任务` | 可按工作区自定义 |
| 设定文件夹名称 | `设定` | 支持字典大纲模式 |
| 字数统计模式 | 标准模式 | 标准/网文/原生 统计算法 |

</details>

<details>
<summary><kbd>🎨 OBS叠加层设置</kbd></summary>

1. 插件设置 → 启用 **OBS叠加层**
2. OBS → 添加 **浏览器源** → URL `http://127.0.0.1:24816/`
3. 先设置 **400×700px**，按显示项目调整；修改样式后刷新浏览器源

详见 [OBS叠加层CSS指南](https://studio.chihirokk.online/zh/webnovel/docs/10-obs-overlay-css/)

</details>

<details>
<summary><kbd>🎨 主题与样式自定义</kbd></summary>

将成品主题或示例文件复制到仓库的 `.obsidian/snippets/` 目录，并在 **设置 → 外观 → CSS 代码片段** 中启用即可（无需重新编译插件）：

- **[主题自定义完整教程](https://studio.chihirokk.online/zh/webnovel/docs/09-theme-customization/)**：快速上手、按场景速查、图谱换肤、全局鼠标指针与 AI 主题生成提示词
- **开箱即用成品主题**：前往 [官网主题库](https://studio.chihirokk.online/zh/webnovel/#themes) 预览并下载「青瓷纸墨」「豆沙茶绿护眼」「草莓奶油手账」三套明暗双模式成品主题
- [全插件主题 CSS 变量示例](doc/THEME_CSS_EXAMPLE.css)：卡片表面、重要星标、浮层、便签壳体与色槽、护眼/沉浸模式、编辑器装饰、全局光标及统计图表
- [设定图谱 CSS 变量示例](doc/LORE_GRAPH_CSS_EXAMPLE.css)：画布底纹、节点描边、胶囊标签、星心端点、流光、演变状态、退场节点与工具栏/图例浮层

</details>

<details>
<summary><kbd>❓ 常见问题</kbd></summary>

- **这个插件只适合写中文网络小说吗？**
  不是。虽然名字叫 WebNovel Assistant，但它同样适用于传统长篇、多卷奇幻/科幻、海外连载与同人创作。默认的**标准模式**同时支持英文按词统计与中日韩字符统计，也可随时切换为**网文模式**或**原生模式**。
- **它和 Longform 有什么区别？**
  [Longform](https://github.com/kevboh/longform) 偏重轻量级的草稿组织与灵活编译导出；WebNovel Assistant 侧重于在 Obsidian 内构建一体化写作工作台，整合了连续原稿浏览、章节卡片、多阶段伏笔管理、设定速查与关系图谱、专注与目标统计、章节快照回放、OBS 直播叠加层以及移动端写作体验。
- **插件会修改或锁定我的 Markdown 正文吗？**
  不会。所有章节正文与设定笔记始终保持普通 `.md` 文件，插件配置与统计数据独立存放，卸载插件不会破坏你的任何原稿。
- **安装后为什么没有识别出我已有的小说和章节？**
  请确认每部作品都放在独立子文件夹内（例如 `小说/我的第一本书/第1章.md`），不要直接把章节散放在仓库根目录，并核对父目录是否与插件设置中的**工作区文件夹**一致（留空则会扫描根目录下的各作品文件夹）。

</details>

<br />

## 🌐 联网行为与可选付费服务说明

本插件核心功能基于 MIT 协议免费开源，所有写作、统计、设定、校对与本地快照功能均完全离线运行，**无需注册账号或付费**。云端章节快照与插件数据备份属于**可选且默认关闭**的功能。

- **校对词库（手动下载）**：校对扫描及笔记分析均在本地完成，不会自动下载词库。基础错词库与“的/地/得”规则词典未内置打包，仅在你主动点击 **更新基本错词库** 或 **更新规则词典** 时，才会通过 Obsidian 的 `requestUrl` API 从 `raw.githubusercontent.com/HatanoChihiro/obsidian-webnovel-assistant` 下载公开 JSON 词典；绝不上传正文、仓库路径、设备标识、账户数据或遥测信息，响应仅作为纯词典数据校验并缓存，不会作为代码执行。
- **可选云端快照与备份（自建对象存储 / 小狗云存储）**：
  - **自建对象存储**：支持接入你自己的 Cloudflare R2、阿里云 OSS、MinIO 或其他 S3 兼容存储（插件侧不收取任何费用）。
  - **小狗云存储（Koinu Cloud，`https://studio.chihirokk.online`）**：由插件作者（小狗工作室，与 Obsidian 官方无隶属关系）提供的**可选付费托管服务**，仅在你主动选择并登录后才会连接 `https://studio.chihirokk.online/api/v1` 与对应的短效预签名存储地址。新注册邮箱享 **15 天 / 50 MB 免费试用**，套餐续费与激活码兑换均在官网账号中心完成；到期后保留 **30 天只读宽限期**（可随时查看、回放与导出），且可随时切回自建对象存储或本地快照，无厂商锁定。详见[服务介绍](https://studio.chihirokk.online/zh/webnovel/cloud/)与[隐私及端到端加密说明](https://studio.chihirokk.online/zh/webnovel/privacy/)。
  - **数据传输与加密**：仅当你启用云端快照/备份或云端最新章节同步时，才会传输章节快照、加密最近章节索引（`meta/recent.wnc1`）及你勾选的插件数据备份。自建存储默认开启、小狗云存储强制开启本地 **AES-256-GCM 端到端加密**，正文、路径索引与备份在上传前已加密；加密口令、登录令牌、设备 ID 与 S3 密钥仅保存在本机凭据隔离存储（`SecretStorage` / `app.saveLocalStorage`），**绝不写入 `data.json`**，服务端无法读取你的明文内容。
- **OBS 叠加层**：启用后，浏览器源会定期请求本机 `127.0.0.1` 的统计接口；自行配置的 CSS 若引用远程图片或字体，浏览器源也可能访问对应地址。

插件设置、历史统计与便签保存在 `data.json`；写作历程保存在作品信息文档，原生快照留在当前设备。备份与同步范围见[数据保存、云同步与章节快照指南](https://studio.chihirokk.online/zh/webnovel/docs/05-sync-and-snapshots/)。

<br />

<div align="center">

## 📄 许可证 & 💬 反馈

[MIT License](LICENSE)

⭐ Star · 🐛 [提交问题](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/issues) · 💡 [功能建议与讨论](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/discussions)

<br />

**反馈和交流群：964265407**

<br />

**祝你写作愉快！** ✍️

</div>
