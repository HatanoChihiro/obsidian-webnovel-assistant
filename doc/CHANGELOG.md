## 🛠 v4.3.7

### 功能优化

- **官方合规与数据存储优化**：插件设置备份与临时文件清理全面改用 Obsidian 原生存储接口，不再直接访问系统文件系统；云端初始化备份等文档遍历统一遵循工作区范围，提升安全性与跨平台一致性。
- **成品主题统一迁至官网主题库**：三套明暗双模式成品主题移至官网主题库提供在线预览与下载，文档与说明中的主题入口同步更新。
- **云端章节接力、重命名迁移与无效快照治理**：多端轮流续写并上传章节后，切回原设备可静默自动拉取对方基于最新版本的续写内容，离线同时修改或存在跨设备时钟偏差时仍严格保护本地改动；删除或重命名章节时支持跨端安全同步，对端未修改的旧文件自动移入回收站，存在本地改动则弹窗对比确认。重命名章节时自动迁移原有云端历史快照以保持版本记录连续，已删除章节的历史快照保留 30 天宽限期后自动回收，并在云存储设置中提供手动扫描与清理历史无效快照入口。
- **英文界面术语与本地化润色**：英文模式下的摸鱼时长统一为更地道的 Idle Time 与 Idle Duration，伏笔预计回收与相关提示统一为 Planned Resolution 与 Resolution 术语并兼容旧版文档标签，中文“的/地/得”校对项明确标注适用语种，同时修正英文界面伏笔徽章与阶段备注中的全角冒号显示。

### 问题修复

- **修复设定文件夹与功能文档被误计入章节与字数的问题**：将作品目录或上层分类目录设为严格章节模式例外目录时，内部的设定文件夹不再被误统计为章节与字数；关闭严格章节模式后，此前保留的例外目录配置也不再影响设定目录排除。同时确保带数字前缀的自定义功能文档和合并章节产物始终被排除在章节列表与合并范围之外，并优化外部同步或调整例外目录后的缓存实时刷新。
- **修复新版移动端沉浸模式下原生底部导航栏仍可见的问题**：进入移动端沉浸模式时同步隐藏新版 Obsidian 移动端原生底部导航栏，并在收起软键盘或切回前台时保持隐藏，退出沉浸模式后自动恢复。
- **修复已删章节被云端接力拉回及本地临时救援备份堆积的问题**：本地删除或重命名章节后不再被云端同步重新创建，离线删章后若他端有更新改动会弹窗供用户确认；云端重要数据同步成功写入后自动清理本次及历史残留的临时救援备份，手动恢复备份最多保留最近 3 份，防止插件目录持续堆积旧备份文件。
- **修复章节改名或删除后时间线与伏笔章节关联不同步的问题**：重命名章节时，自动同步更新所属作品时间线与伏笔中的章节关联并刷新旧别名，兼容多书同名章节、批量重排与关闭自动更新链接的场景；删除章节时，时间线自动解除已删章节关联并保留事件内容，对离线外部删除造成的失效关联在界面顶部提供提醒与一键清理；伏笔在章节删除后完整保留摘录与回收记录，并在界面标注失效章节提示。

### English Changelog

#### Improvements

- **Platform Compliance & Storage Refinement**: Switched plugin settings backup and temporary file cleanup to Obsidian's native storage API without direct filesystem access, and aligned cloud initialization document scanning with workspace scoping for stronger security and cross-platform consistency.
- **Ready-to-Use Themes Moved to Official Gallery**: Moved the three light/dark ready-to-use themes to the Official Theme Gallery for online preview and download, with updated theme links across documentation.
- **Cloud Chapter Relay, Rename Migration & Stale Snapshot Cleanup**: Switching back to a previously used device after continuing a chapter elsewhere now silently pulls follow-up edits while still guarding true concurrent offline changes and cross-device clock skew. Deleting or renaming chapters syncs safely across devices by moving unmodified peer copies to Trash and prompting on local edits, while seamlessly migrating cloud snapshot history on rename so version timelines stay continuous. Deleted chapter snapshots are auto-reclaimed after a 30-day grace period, and cloud settings now include a manual scan-and-cleanup tool for legacy stale snapshots.
- **English Terminology & Localization Polish**: Refined English UI wording by standardizing idle-time labels to Idle Time and Idle Duration, unifying foreshadowing labels to Planned Resolution and Resolution while staying backward-compatible with legacy document labels, clarifying the Chinese language scope of De/Di/De grammar checks, and replacing full-width colons on English foreshadowing badges and stage notes.

#### Bug Fixes

- **Fixed Lore Folders and Functional Docs Being Counted as Chapters and Word Counts**: Setting a work folder or parent category as a strict chapter mode exception no longer causes its inner lore folder to be counted as chapters or word counts, and turning off strict chapter mode prevents previously saved exception directories from overriding lore exclusion. Also ensured numbered custom functional documents and merged chapter files stay excluded from chapter lists and merging, and improved cache refresh after external settings sync or exception directory changes.
- **Fixed Native Bottom Navigation Bar Remaining Visible in Mobile Immersive Mode**: Entering mobile immersive mode now hides Obsidian's native mobile bottom navigation bar and keeps it hidden after dismissing the keyboard or returning to the app, automatically restoring it upon exit.
- **Fixed Deleted Chapters Reappearing via Cloud Relay and Accumulating Local Rescue Backups**: Locally deleted or renamed chapters are no longer recreated by cloud chapter sync, and remote edits made after an offline deletion now prompt for confirmation instead of silently restoring files. Temporary rescue backups created before cloud data sync are now automatically removed once the merge succeeds, and manual restore backups rotate to keep the latest 3 copies.
- **Fixed Timeline and Foreshadowing Chapter Links Not Syncing on Rename or Delete**: Renaming a chapter now automatically updates its links and clears stale aliases across the work's timeline and foreshadowing documents, even with duplicate chapter names across works, batch reordering, or Obsidian's automatic link updates disabled. Deleting a chapter automatically unlinks it from timeline events while preserving the events themselves, surfaces a banner with one-click cleanup for stale links left by offline external deletions, and preserves foreshadowing excerpts and resolution logs while marking missing chapters clearly in the UI.

## 🛠 v4.3.6

**小狗有话说：**

Hi，大家好！我是 WNA 的开发者千寻。

转眼已经是年末，从开始做 WNA 到现在，竟然已经过去了小半年。

回想起来还是有点不可思议，最开始我其实只是想做一个能够准确统计中文字数的 Obsidian 插件，结果在写作的过程中需求逐步膨胀，竟然变得如此庞大。

更没想到的是，过程中收获了这么多人的喜爱，甚至还有很多非中文用户。能够与来自全球各地的创作者沟通交流，是一段让人惊喜的奇妙体验。

感谢大家的支持，WNA 也到了一个全新的阶段，在功能上应该没什么可增加的了，以后会把更多的重心放在优化和修复上。

不过上次我说完这句话后就给沉浸模式和工作台做了大升级，所以也不好说 XD

值此辞旧迎新之际，给大家带来了一项新功能：章节快照云存储。

之前我们的章节快照对比只能基于 Obsidian 的本地文件恢复，无法实现多端查看同一份快照和回放，而支持的第三方同步服务又不是每个人都有能力部署的。

由此，本次新增了基于对象存储的云端快照源。如果你有自己的云存储服务（如阿里云 OSS、Cloudflare R2 等），可以直接复用；如果没有的话，也可以选择我们提供的云存储服务。

需要注意的是，它并非作用于整个笔记库，仅针对插件工作区内的 MD 文档、写作数据、便签内容、插件设置等进行备份和可选的客户端同步，因此与你本身在使用的同步服务并不冲突。

当然，对于只用 Obsidian 写作的人来说，也和同步没什么差别就是了。

现在去官网（[https://studio.chihirokk.online](https://studio.chihirokk.online)）注册账号体验，会给每个新用户赠送 15 天 / 50 MB 的试用；之前有赞助过的朋友，可以把赞助截图发送到官网的联系邮箱，领取一个月的会员哦。

祝福大家新的一年写作顺利，用这个插件创作更多有趣的故事吧！XD

### 新功能

- **小狗云存储（免配置）**：新增由插件作者提供的可选云托管存储，支持邮箱验证码或一次性连接码登录，新账号附赠 15 天 / 50 MB 免费试用，到期后保留 30 天只读宽限期；强制开启本地端到端加密，密钥仅留存在当前设备。
- **自建对象存储章节快照**：支持直连个人 Cloudflare R2、阿里云 OSS 及 S3 兼容存储，新建章节、写作过程与状态变更可自动加密存档，并直接接入章节快照对比与回放；快照保留与清理策略由云端共享，任一设备修改后自动同步至所有设备。
- **云端插件数据备份与自动同步**：支持定时、切出应用或手动加密备份写作统计、悬浮便签、插件设置、核心文档、自定义校对词典以及工作区内其他 Markdown 文档，恢复前自动留存本地保护副本并支持按需恢复；开启自动备份后可按设备独立开启自动同步，自动合并写作统计与写作历程并保留本机便签布局，冲突时支持字词级对照对比处理。
- **一键全量初始化备份**：支持一键扫描并备份尚未存档的作品章节，自动跳过未变动章节并可随时取消，无需逐章编辑即可建立云端基线。
- **单端最新章节同步**：可在手机等单台设备上开启最新章节自动同步，启动或切回应用时自动拉取无冲突的新章与更新；存在冲突时提供与章节快照一致的字词级左右对照与手机单栏视图，支持 YAML 折叠、全文切换与逐处跳转，由你选择覆盖、另存副本或保留本地。
- **单文件设定与卡片拖拽调序**：新增独立单文件设定创建与目录归类，正文中的二级标题不会被错误拆分；设定看板与设定一览支持同目录卡片拖拽排序，并与左侧文件树顺序保持同步。

### 功能优化

- **设定目录豁免章节规则**：设定文件夹下的文档默认不再被计为章节，也免受章节编号规则限制。
- **警告提醒独立显示**：将常规提示与错误提醒分离，关闭普通通知后仍能及时收到操作失败或拦截提示。
- **设置页与界面体验优化**：重新梳理设置分组并支持按主开关折叠子项，在本地快照页新增文件恢复状态与设置直达入口，隐藏手机端不适用的桌面选项，精简多语言说明文案，并提升工作台与创作主页主要按钮在深浅主题下的对比度。
- **状态栏字数动态统一开关**：将状态栏设置扩展为「显示状态栏字数动态」并保持默认关闭；开启后统一显示字数、章节进度、本场净增与专注计时状态，关闭后一并隐藏。
- **双向关系自动同步与联动展示**：新增或编辑设定关系时支持开启双向，保存后自动同步更新对方设定；开启时间轴显示时合并为单张卡片，支持按任一设定筛选及在双人轨迹泳道中同步呈现，点击设定图谱中的双向关系标签即可查看双方完整的关系演变历程。
- **主题与图谱深度换肤及定制指南**：扩展设定关系图谱的画布、节点、关系标签与端点微标等视觉定制能力，支持统一自定义全插件鼠标指针、徽章圆角及正文设定、时间线与伏笔高亮样式；新增中英双语主题定制教程，并附带青瓷纸墨、豆沙茶绿护眼与草莓奶油手账三套均支持浅色与深色双模式的开箱即用主题。
- **章节快照回放倍速与流畅度优化**：回放倍速改为点击下拉选择并支持 1x / 3x / 5x / 10x，播放时自动预加载后续版本并提前计算差异，显著减少移动端与云端高倍速回放时的卡顿与跳帧。
- **启动与操作流畅度提升**：缩短打开库与重载插件时的等待时间，明显提升长文实时校对、大型设定看板、章节白板、时间线轨迹、关系图谱及设置页切换的响应流畅度。
- **便签列表保存、换色与同步体验优化**：侧面板与沉浸模式便签列表新增保存至文档与更换便签颜色操作；空白便签另存为文档后立即显示从关联文档同步按钮，并优化移动端沉浸辅助面板顶部按钮避让布局。
- **设定图谱全屏查看**：在设定图谱重置视角按钮右侧新增全屏查看入口，全屏状态下可直接切换视角、使用筛选与查看关系演变；桌面端仅展开覆盖当前页签并支持分屏联动，手机与平板端铺满全屏并自动避让系统状态栏、屏幕挖孔与底部导航条，同时更换重置视角图标以便区分。

### Bug 修复

- 修复异常断电或意外退出时插件配置可能损坏丢失的问题，并在启动时自动检测与恢复损坏配置。
- 修复文档顶部笔记属性区域误触发首行缩进或正文高亮装饰，以及在工作台编辑章节概要后立即打开章节偶发输入错乱的问题。
- 修复同一时间节点包含多条事件时，正文引用高亮与悬浮卡片误显示为首条事件类型的问题，并使时间线与伏笔悬浮卡片配色与各自类型和状态保持一致。
- 修复手机端设定关系图谱底部提示换行时与左下角图例重叠的问题。
- 修复开启设定悬浮、实时校对或章节引用高亮时，输入法选词上屏偶发干扰正文编辑与光标位置的问题。
- 修复部分弹窗底部操作按钮在获得焦点时，边框轮廓底部或边缘可能被裁切的问题。
- 修复深色自定义主题下，沉浸模式顶栏右上角退出按钮对比度过低、不易看清的问题。
- 修复在独立弹出窗口中写作时专注计时误计为摸鱼，以及退出沉浸模式后未还原左侧文件夹展开状态的问题。
- 修复 Windows 换行文档中时间线与伏笔条目偶发解析错位，以及多词条设定包含三级子标题时丢失属性或拖拽调序错位的问题。
- 修复正文含波浪线对话时后续段落漏校、切换文档后已忽略校对标记偶发残留，以及关系图谱缩放后节点偏离中心的问题。
- 修复新版 Obsidian 手机端中，章节快照界面被顶部操作栏与底部悬浮导航栏遮挡、横向时间轴轨迹全屏被挖孔或导航条覆盖、在设置页开启专注时间悬浮窗后返回编辑器消失，以及移动端沉浸模式下键盘上方编辑器工具栏变成空白的问题。

### English Changelog

**A Note from Koinu:**

Hi everyone! I'm Chihiro, the developer of WNA.

The end of the year is already here—it's hard to believe nearly half a year has passed since I first started building WNA.

Looking back, it still feels a bit surreal. At first, I only wanted to make an Obsidian plugin that could accurately count Chinese words, yet as I kept writing, more and more needs piled up until it somehow grew into something this massive.

What surprised me even more was receiving so much love along the way, including from so many non-Chinese users. Connecting and chatting with writers from all over the world has been such a wonderful and unexpected experience.

Thanks to everyone's support, WNA has reached a brand-new stage. Feature-wise, there probably isn't much left to add, so going forward I'll put more focus on optimization and bug fixes.

Then again, last time I said that, I ended up giving Immersive Mode and the Workbench a huge overhaul—so who knows XD

As we ring in the new year, here's a new feature for everyone: cloud storage for chapter snapshots.

Previously, chapter snapshot comparison could only rely on Obsidian's local File Recovery, making it impossible to view and replay the same snapshots across devices, while the supported third-party sync service isn't something everyone has the setup to self-host.

That's why we've added an object-storage-based cloud snapshot source. If you already have your own cloud storage service (such as Aliyun OSS, Cloudflare R2, etc.), you can reuse it directly; if not, you can also opt for the hosted cloud storage service we provide.

Please note that it doesn't apply to your entire vault—it only backs up and optionally syncs Markdown documents inside the plugin workspace, writing stats, sticky notes, and plugin settings across clients, so it won't conflict with whatever sync service you already use.

Of course, if you only use Obsidian for writing, it's basically no different from syncing your whole vault anyway.

Sign up on the official website ([https://studio.chihirokk.online](https://studio.chihirokk.online)) to give it a try—every new user gets a 15-day / 50 MB trial. If you've previously sponsored the project, feel free to email a screenshot of your sponsorship to the contact address on the official website to claim a free 1-month membership.

Wishing everyone smooth writing in the new year—hope this plugin helps you create many more fun and wonderful stories! XD


#### New Features

- **Koinu Cloud (Zero-Config Hosting)**: Added an optional hosted cloud storage service by the plugin author with email OTP or one-time connection code sign-in, a 15-day / 50 MB free trial for new accounts, and a 30-day read-only grace period after expiry, with mandatory local end-to-end encryption where keys never leave your device.
- **Self-Hosted Object Storage Snapshots**: Connect your own Cloudflare R2, Aliyun OSS, or S3-compatible bucket for automatic encrypted chapter archiving on creation, writing, and status changes with full snapshot comparison and replay; retention and cleanup policies are shared via the cloud and sync automatically across all devices.
- **Encrypted Plugin Data Backup & Auto-Sync**: Back up writing statistics, sticky notes, plugin settings, core story documents, custom proofreading dictionaries, and other workspace Markdown documents on a schedule, on app background, or manually, with local rescue backups and selective restore; once auto-backup is enabled, optionally enable per-device auto-sync to merge writing stats and journey history while keeping local sticky-note layouts, with word-level side-by-side and mobile unified diff review when conflicts arise.
- **One-Click Bulk Chapter Backup**: Seed your cloud baseline in one click across all unbacked-up story chapters, automatically skipping unchanged files with support for cancellation at any time.
- **Single-Device Latest Chapter Sync**: Optionally auto-pull new and unmodified cloud chapters on a single device such as mobile; when conflicts occur, review changes with snapshot-style word-level side-by-side and mobile unified diffs, collapsible YAML, a full-text toggle, and diff navigation to overwrite, save a copy, or keep local.
- **Single-File Lore & Card Reordering**: Create standalone single-file lore notes in subfolders without splitting body headings, and drag to reorder same-folder lore cards in sync with the file explorer.

#### Improvements

- **Lore Folder Chapter Exemption**: Notes inside lore folders are excluded from chapter detection and numbering rules by default.
- **Separated Warning Alerts**: Routine notices and error alerts are now independent, so failure and validation warnings still appear when regular notices are turned off.
- **Streamlined Settings & UI Polish**: Reorganized settings tabs with collapsible child options, added a local File Recovery status card with one-click settings jump, hid desktop-only items on phones, trimmed descriptions across all four languages, and improved button contrast on the Workbench and Homepage across light and dark themes.
- **Unified Status Bar Toggle**: Expanded the status bar setting into "Show Status Bar Word Count & Timer" (off by default) to show or hide word count, chapter goal progress, net word increase, and focus timer status together.
- **Bidirectional Relations Sync & Views**: Toggle relations as bidirectional when creating or editing lore to automatically mirror changes on the target entry; bidirectional timeline entries merge into a single card across filters and trajectory swimlanes, and clicking a bidirectional edge in the relation graph displays the combined evolution history.
- **Deep Theme & Graph Customization with Guide**: Expanded visual customization for the lore relation graph (canvas, nodes, edge labels, and endpoint markers), unified custom cursors, badge rounding, and inline lore, timeline, and foreshadowing highlight styles; added a bilingual theme customization guide and three ready-to-use light/dark themes (Celadon Paper, Warm Sage Eye-Care, and Strawberry Cream Journal).
- **Chapter Snapshot Replay Speed & Smoothness**: Changed replay speed into a click-to-select dropdown supporting 1x / 3x / 5x / 10x, with automatic lookahead loading and diff precomputation to markedly reduce stalls and frame skips during high-speed mobile and cloud playback.
- **Faster Startup & Smoother Interaction**: Reduced vault open and plugin reload latency, and noticeably improved responsiveness across long-chapter live proofreading, large lore boards, corkboards, timeline trajectories, relation graphs, and settings tab switching.
- **Sticky Note List Save, Colors & Sync**: Added Save-to-Document and color picker controls to both side-panel and immersive sticky note lists, immediately revealing the sync-from-document action once a blank note is saved to a file and preventing toolbar overlap in the mobile immersive auxiliary panel.
- **Relation Graph Fullscreen View**: Added a fullscreen toggle next to the reset-view button across all platforms, keeping perspective switching, filtering, and relation evolution inspection available while expanded; desktop expands within the current tab pane to preserve split-pane workflows, while phones and tablets fill the viewport with safe-area clearance for system bars and display cutouts, alongside an updated reset-view icon for clearer distinction.

#### Bug Fixes

- Fixed an issue where sudden power loss or unexpected exit could corrupt plugin settings, with automatic corruption detection and recovery on startup.
- Fixed an issue where top-of-note properties could receive first-line indentation or inline body highlights, and prevented occasional typing glitches when opening a chapter immediately after editing its summary in the Workbench.
- Fixed an issue where inline references and hover cards on multi-event timeline nodes showed the first event's type instead of each event's own type, and aligned timeline and foreshadowing hover card colors with their respective event types and statuses.
- Fixed an issue on phones where the lore relation graph legend could overlap with the bottom hint when the hint wrapped onto multiple lines.
- Fixed an issue where committing text with CJK or other IME keyboards while lore hover, live proofreading, or chapter reference highlights are enabled could occasionally interfere with editing and cursor placement.
- Fixed an issue where the focus outline of bottom action buttons in some modals could be clipped along the bottom or side edges.
- Fixed an issue where the top-right exit button in immersive mode had low contrast and was hard to see under dark custom themes.
- Fixed an issue where writing in a popout window could be counted as idle time instead of focus time, and reliably restored sidebar folder states after exiting immersive mode.
- Fixed an issue where Windows CRLF line endings could misalign parsed timeline or foreshadowing entries, and prevented multi-entry lore items with level-3 subheadings from losing fields or misaligning during drag reordering.
- Fixed issues where inline tilde dialogue could skip proofreading for following paragraphs, dismissed proofreading highlights could linger after switching notes, and zooming the relation graph could leave nodes off-center.
- Fixed issues on newer Obsidian Mobile versions where top header actions and floating navigation bars overlapped the chapter snapshot view, fullscreen timeline trajectories could be clipped by display cutouts or system bars, enabling the focus timer floating widget in settings caused it to disappear upon returning to the editor, and the editor toolbar above the keyboard appeared blank in mobile immersive mode.

## 🛠 v4.3.5

### 功能优化

- **设定关系图谱时间视角**：工作台「关系图谱」新增「初始 / 当前 / 最新」视角切换与「关键节点」直跳，可按章节或时间线节点回溯关系演变、解除与退场状态；「当前」模式自动跟随正在编辑的章节实时更新，切换视角时节点位置保持稳定。
- **图谱多维筛选与形状图例**：新增统一筛选浮层，支持按设定分类与类型多选筛选，支持按所选节点隐藏未出场设定、隐藏已退场设定（默认淡化并带虚线圈）、隐藏孤立节点及按作品开关正文提及连线；不同分类自动以 8 种几何形状区分，可在筛选浮层点击形状图标自由切换并按作品记忆，左下角图例同步展示分类形状、类型颜色与演变状态（可一键显隐）。
- **图谱关系演变速览**：点击任意显式关系连线即可弹出关系演变悬浮卡，查看完整阶段演变记录并一键跳转至设定编辑弹窗的「关系」页签。
- **简化图谱入口与设置**：移除旧版独立单文件关系图谱视图及设置页中的冗余关联开关，统一使用工作台全量设定关系图谱。
- **时间轴跨节点轴线适配透明主题**：大事件与跨节点事件的左侧竖向轴线在描述标签处自动断开，避免在透明或半透明主题下轴线透出文字影响阅读。
- **写作与图谱性能及内存优化**：优化长文输入时的统计落盘节流、沉浸模式顶栏刷新、设定卡片预览监听与桌面端中文输入法字数边栏响应；同时改进设定关系图谱的画布资源回收、高分屏缩放清晰度、选中态静置能耗与分屏写作稳定性，避免长时间使用出现内存积压或图谱被意外重置。
- **主题自定义变量与双语文档完善**：为新版设定图谱界面与演变状态开放对应 CSS 样式变量，全插件与图谱 CSS 示例升级为中英双语注释并在 README 提供直达入口。

### Bug 修复

- 修复平板端双指捏合缩放设定关系图谱时画面向左上角偏移的问题，支持以双指中心平滑缩放与平移。
- 修复沉浸模式分栏默认边框样式未生效，以及部分界面与提示文案缺失翻译的问题。

### English Changelog

#### Improvements

- **Lore Relation Graph Timeline Perspectives**: Added `Initial / Current / Latest` view modes and a `Milestones` jump menu to the Workbench Lore Graph so you can inspect relation evolutions, removals, and character exits at any point in the story; `Current` mode tracks your active chapter automatically while preserving node positions across view switches.
- **Graph Filtering & Customizable Category Shapes**: Added a unified filter popover for category/type multi-select, hiding unappeared or exited lore (exited nodes are dimmed with a dashed ring by default), hiding isolated nodes, and toggling manuscript mention links per book. Categories are distinguished with 8 geometric shapes that can be cycled from the filter popover and saved per book, shown alongside type colors and evolution states in a collapsible legend.
- **Inline Relation Evolution Popover**: Clicking any explicit relation link opens a floating evolution card showing its full stage history with a one-click jump to the Lore Edit modal's Relations tab.
- **Streamlined Graph Entry & Settings**: Removed the legacy standalone single-file Relation Graph view and redundant link toggles in Settings in favor of the unified Workbench Lore Graph.
- **Transparent Theme Support for Timeline Span Rails**: Split the vertical axis line around event labels for major events and cross-node events in the timeline waterfall and sidebar views so translucent themes remain crisp and legible.
- **Writing & Graph Performance and Memory Optimization**: Optimized background stat persistence throttling, Immersive Mode topbar refreshes, lore card preview observation, and desktop IME word-count gutter responsiveness during long-chapter writing; also improved Lore Graph canvas memory cleanup, HiDPI zoom sharpness, idle efficiency when focused, and split-pane stability so typing no longer resets the mounted graph.
- **Expanded Theme CSS Variables & Bilingual Guides**: Exposed CSS variables for the upgraded Lore Graph UI and evolution states, added bilingual comments to both CSS snippet examples, and linked all CSS guides from the README.

#### Bug Fixes

- Fixed tablet two-finger pinch-to-zoom drifting toward the top-left corner in the Lore Relation Graph, enabling smooth zooming and panning anchored between your fingers.
- Fixed the default Immersive Mode panel border variable not applying and resolved missing localization strings in several UI labels and tooltips.

## 🛠 v4.3.4

### 功能优化

- **全插件样式变量全面开放**：统一梳理并开放卡片表面、重要星标、浮层、便签壳体与色槽（支持明暗双模式接管）、护眼模式背景、沉浸模式画布与顶栏、编辑器各类标记及数据图表等样式变量，并附完整示例文件 `doc/THEME_CSS_EXAMPLE.css`，编写或分享自定义主题无需再通过高权重覆写。
- **正文设定匹配支持按分类与类型区分样式**：正文中的设定关联标记新增分类、类型与重要度属性，方便为人物、地点、道具或主角等不同类别分别定制显示样式。
- **多分类色盘扩展与饱和度调节**：时间线、设定图谱与设定轨迹的多分类配色扩展为更多不重复色彩，并支持通过主题变量整体调整锚点色与饱和度范围，无需逐一指定颜色。
- **设定演变卡片内容可读性优化**：在时间线与设定轨迹中，将演变卡片条目调整为满宽无边框柔底排版，突出新状态与关系对象名，并使用纤细右尖角区分前后变化。
- **设定看板默认排序遵循文件树顺序**：设定看板卡片、顶部设定文件选项卡及出场统计（新增「默认」排序）默认按文件浏览器中的文件树顺序与文档内书写顺序排列，系列设定统一置后，并在调整文件树顺序后实时同步。
- **出场统计设定词条交互统一**：桌面端悬停出场统计中的设定名可弹出设定悬浮卡片（支持预览、星标与进入编辑），直接点击则快速跳转至对应设定文档；移动端保持直接点击跳转以避免误触。
- **自定义悬停卡片显示延迟**：在「创作辅助」设置中新增「悬停卡片显示延迟」分组，支持独立调节正文设定与引用、看板设定（含设定关系图谱节点）、设定卡片大预览及校对提示卡片的桌面端悬停延迟，并提供一键恢复默认。
- **设置页分组折叠与排版精简**：设置页各功能区子标题默认自动折叠（搜索定位时自动展开），并重组通用、排版、校对、沉浸模式与数据输出的分组层级，同时精简了冗余的设置说明文案。
- **悬浮提示样式与无障碍文案统一**：全插件悬浮提示统一采用 Obsidian 原生样式，消除按钮双重提示，并统一同类操作的无障碍提示文案。
- **数据自动备份与防重置保护**：写入插件数据前自动保留 `data.json.bak` 备份，检测到异常空快照或核心统计/便签被意外清空时自动拦截并生成紧急备份；若启动时数据文件损坏或为空，优先从备份自动恢复并保留原损坏文件。
- **工作台滚动与沉浸模式打字性能优化**：移除工作台大量卡片的逐卡毛玻璃模糊以消除滚动卡顿与卡片随机空白；优化打字机定位与正文设定词高亮刷新策略，降低沉浸模式连续输入的 CPU 与布局开销。
- **沉浸模式兼容主题全局背景透出**：沉浸模式画布改为透明叠加且不再强行覆盖面板底色，使带全局背景图的主题（如 Blue Topaz）在沉浸模式下与普通模式一致地自然透出背景。

### Bug 修复

- 修复章节卡片标记为重要后，底部徽章区域的高亮边框比标题与正文区域更亮的问题。
- 修复任务看板在窗口缩小后卡片无法撑满分栏宽度、与分组标题不对齐的问题。
- 修复大事件新建／编辑弹窗中类型选项颜色与时间线卡片、轴线及修改事件类型弹窗不一致的问题。
- 修复时间线看板中事件卡片与演变卡片正文右侧留白明显大于待排卡片的问题。
- 修复窄屏（含手机端）时间线演变卡片中设定与类型徽章挤压星标导致换行的问题。
- 修复从创作主页切回原本处于编辑状态的文档时，文档视图模式未能恢复而被留在阅读模式的问题。
- 修复开启全局排版后，非中文默认名或未显式指定路径的创作主页被误套用正文行宽限制，导致主页贴左仅显示半宽并塌缩为单列的问题。
- 修复在设定悬浮卡片中切换「最新状态」与「本章状态」时，卡片高度瞬间收缩导致悬浮卡片误自动关闭的问题。
- 修复开启打字机模式时，点击设定、引用或校对悬浮卡片（以及悬浮便签边缘区域）导致编辑区闪烁、非当前行淡化效果消失的问题。
- 修复向末尾缺少 `---` 分隔线的伏笔文档追加新伏笔时，新条目与上一条伏笔合并而无法在伏笔看板中独立显示的问题。
- 修复退出沉浸模式或外部同步瞬时读写冲突时，可能导致插件设置、写作统计与便签数据被重置为默认的问题。
- 修复中文输入法拼字期间，编辑器高亮与打字机居中刷新可能打断组合输入并导致光标跳回段首的问题。
- 修复在沉浸模式中打开并关闭开发者工具后退出沉浸模式，窗口右上角关闭按钮可能消失的问题。
- 修正「开启设定悬浮卡片」说明文案，准确反映关闭后同时移除正文虚线下划线与卡片弹出的实际行为。
- 修复在设定弹窗中编辑状态演变或关系分组时，输入过程中当前分组立即跳到顶部打断连续编辑的问题，改为保存后再更新置顶顺序并在新增变化时自动聚焦输入框。

### English Changelog

#### Improvements

- **Full-Plugin CSS Theme Customization**: Unified and exposed CSS custom properties across stateless cards, importance highlights, popovers, sticky note shells and light/dark color slots, eye-care backgrounds, immersive mode canvas/panels/top bar, editor decorations, and charts, accompanied by a complete reference snippet (`doc/THEME_CSS_EXAMPLE.css`).
- **Per-Category and Per-Type Lore Styling in Manuscripts**: Inline lore matches now carry category, type, and importance metadata attributes, allowing themes and snippets to style characters, locations, items, or key entries differently.
- **Expanded Multi-Category Palette & Saturation Knobs**: Expanded timeline, lore graph, and trajectory palettes with golden-angle stepping to reduce color collisions when categories or entities grow, while exposing anchor and chroma bounds for cohesive theme-wide styling.
- **Improved Evolution Card Readability**: Redesigned lore evolution entries in Timeline and Trajectory views as full-width borderless soft strips with clear visual hierarchy highlighting new values and relation targets, connected by subtle chevrons.
- **File-Tree Default Sorting for Lore Board**: Lore Board cards, top lore file tabs, and Appearance Statistics (with a new "Default" sort option) now follow actual File Explorer tree order and intra-file heading order by default, placing series lore at the end and staying in sync when files are reordered.
- **Consistent Lore Name Interaction in Appearance Statistics**: On desktop, hovering a lore name in Appearance Statistics now opens the standard lore hover card (with preview, star, and edit actions) while clicking jumps directly to the source lore document; on mobile, tapping jumps directly to avoid accidental popovers.
- **Customizable Hover Card Display Delays**: Added a "Hover Card Display Delays" section under Creative settings to independently tune desktop hover delays for editor lore & references, board lore (including relation graph nodes), lore card large previews, and proofreading popovers, with a one-click reset to defaults.
- **Collapsible Settings Sub-Sections & Streamlined Copy**: Sub-sections across Settings now collapse by default (auto-expanding on Settings Search navigation), with reorganized grouping for General, Typography, Proofreading, Immersive Mode, and Data & Output, plus more concise setting descriptions.
- **Unified Native Tooltips & Accessible Labels**: Standardized hover tooltips plugin-wide on Obsidian's native tooltip style, eliminating duplicate browser tooltips and unifying accessible labels across equivalent actions.
- **Automatic Data Backup & Reset Protection**: Automatically keeps a rolling `data.json.bak` backup before saving plugin data, blocks suspicious empty or wiped snapshots with timestamped emergency backups, and auto-recovers from backup while preserving corrupted files on startup.
- **Workbench Scrolling & Immersive Typing Performance**: Removed per-card backdrop blur across high-density workbench boards to eliminate scroll lag and blank cards on macOS/wallpaper themes, and reduced layout reflows and DOM churn during typing in Typewriter Mode and inline lore highlighting.
- **Theme Global Wallpaper Compatibility in Immersive Mode**: Made the immersive canvas overlay transparent and stopped overriding panel backgrounds so global workspace wallpapers from themes such as Blue Topaz show through naturally.

#### Bug Fixes

- Fixed an issue where the highlight outline on important chapter cards appeared brighter around the bottom badge area than around the header and synopsis.
- Fixed an issue where Task Board cards stopped stretching to fill their grid columns when resizing the window, leaving uneven gaps and misalignment with group headers.
- Fixed an issue where type badge colors in the major event create/edit modal did not match timeline cards, axis bars, or the event type picker modal.
- Fixed an issue where event cards and lore evolution cards in the Timeline board had noticeably wider right-side text spacing than pending cards.
- Fixed an issue where lore and evolution badges in Timeline evolution cards pushed the importance star onto a new line on narrow screens (including mobile).
- Fixed an issue where returning from the Creative Homepage to a document previously in editing mode left the document stuck in Reading Mode instead of restoring its original view mode.
- Fixed an issue where enabling global typography applied body line-width limits to the Creative Homepage when using non-Chinese default names or unconfigured homepage paths, pinning it to the left at half width and collapsing it into a single column.
- Fixed an issue where toggling between "Latest State" and "Chapter State" inside a lore hover popover transiently shrank the card height and caused the popover to auto-close unexpectedly.
- Fixed an issue in Typewriter Mode where clicking inside lore, reference, or proofreading hover popovers (or the edges of floating sticky notes) caused the editor to flicker and lose unfocused-line dimming.
- Fixed an issue where appending a new foreshadowing entry to a foreshadowing file without a trailing `---` separator merged it into the previous entry instead of displaying it as a separate card.
- Fixed an issue where exiting Immersive Mode or transient external sync reads could reset plugin settings, writing statistics, and sticky notes to defaults.
- Fixed an issue where inline decorations or typewriter centering during IME composition could interrupt input and jump the caret back to the start of the paragraph.
- Fixed an issue where opening and closing DevTools in Immersive Mode before exiting could leave the window's top-right close button hidden.
- Corrected the "Enable Lore Hover Cards" setting description across all locales to match its actual behavior of disabling both editor underlines and hover cards when turned off.
- Fixed an issue in the Lore modal where editing an evolution or relation group immediately jumped it to the top mid-edit; pinning is now deferred until save, and adding a new change automatically focuses its input.

## 🛠 v4.3.3

### 功能优化

- **出场统计非单章退场节点展示**：当设定退场绑定至分卷或时间线节点时，在出场统计展开后的关联章节标题栏补充显示对应的退场节点徽章。
- **章节状态时间线显示所属大事件**：在写作实时状态面板的「时间线」卡片顶部去重展示当前章节关联时间节点所属的大事件，悬停可查看起止节点与简介；并统一优化多处长文本／多行悬浮提示为左对齐阅读。
- **工作台看板顺序调整**：将工作台中的「设定」看板调整至「时间线」看板之前，方便优先查阅设定与时间线衔接。
- **沉浸模式支持悬浮便签同步显示**：进入沉浸模式后，悬浮便签将同步显示在最上方，并继续接受隐藏与显示控制。
- **悬浮便签顶层显示切换**：在桌面端悬浮便签标题栏与便签列表卡片头部新增快捷切换按钮，可将单条便签收起到便签列表仅在列表查看，或随时重新呼出至顶层悬浮显示。
- **伏笔标签改用行内代码胶囊格式**：伏笔文档的标签行改为行内代码形式（如 ``**标签**：`标签1` `标签2` ``），避免伏笔标签进入并污染 Obsidian 原生标签库；解析仍兼容旧格式 `#标签`，并在读取旧格式伏笔文档时自动就地迁移。
- **标注伏笔选择已有伏笔显示进度状态**：在「标注伏笔」弹窗中选择已有伏笔时，与「在此处回收」弹窗一致，在选项前展示当前进度状态并支持按状态检索。

### Bug 修复

- 修复时间线看板中内容较短且带有持续标志的事件卡片在高度不足时，右侧持续图标被截断的问题。
- 修复严格章节模式下，位于例外目录的章节文件在缺少作品地标时无法打开快照对比与回放，以及在非全库排版模式下未被归类为章节文档应用排版的问题。
- 修复设定悬浮卡片、悬浮便签及沉浸模式顶部栏的悬浮提示被面板本体遮挡的问题。
- 修复设置页校对忽略列表移除按钮同时触发双重悬浮提示的问题。
- 修复在章节状态面板中保存章节摘要后，不切换章节再次点击编辑时显示旧内容或空白的问题。

### English Changelog

#### Improvements

- **Non-Chapter Exit Scope Badge in Appearance Stats**: When a lore entry's exit is bound to a volume or timeline node, the expanded associated-chapters header in Appearance Statistics now displays a badge showing the exit scope.
- **Major Events in Chapter Status Timeline**: The Timeline section in the Writing Status Panel now displays deduplicated major events covering the current chapter's linked timeline nodes at the top, with hover tooltips showing their node range and description; also aligned multi-line and long-text tooltips left across views for easier reading.
- **Workbench Board Order**: Moved the Lore board ahead of the Timeline board in the Workbench and corresponding settings.
- **Floating Sticky Notes in Immersive Mode**: Floating sticky notes now remain visible above Immersive Mode while continuing to respect show/hide controls.
- **Per-Note Floating Toggle**: Added a quick toggle button to desktop floating sticky notes and sticky note list cards to collapse individual notes into the list or pop them back to the top floating layer at any time.
- **Inline Code Pill Format for Foreshadowing Tags**: Foreshadowing tag lines are now written as inline code pills (e.g., ``**Tags**: `tag1` `tag2` ``) to avoid polluting Obsidian's native tag index; legacy `#tag` lines remain compatible and are automatically migrated in place on read.
- **Status Prefix When Selecting Existing Foreshadowing**: Selecting an existing foreshadowing entry in the Mark Foreshadowing modal now prefixes each option with its current progress status, matching the Mark Recovery modal.

#### Bug Fixes

- Fixed an issue on the Timeline Board where short event cards with a continuation indicator could clip the bottom-right continuation icon due to insufficient card height.
- Fixed an issue in Strict Chapter Mode where chapters inside exception directories without book landmark files could not open snapshot comparison & replay, and were not treated as chapters when applying scoped typography.
- Fixed an issue where hover tooltips on lore hover cards, floating sticky notes, and the immersive top bar could be obscured behind the panels.
- Fixed duplicate hover tooltips on the remove buttons in the proofreading ignore lists in Settings.
- Fixed an issue in the Chapter Status Panel where reopening inline synopsis editing after saving—without switching chapters—could show stale or blank text.

## 🛠 v4.3.2

### 功能优化

- **界面视觉与排版统一**：优化各视图的卡片风格与标题字号层级，状态标识更醒目，整体界面更轻盈统一。
- **创作主页交互优化**：点击作品卡片任意区域即可直接打开工作台，横向作品列表支持鼠标滚轮与触控滑动浏览；写作热力图新增自适应月份标签并优化图例对齐。
- **时间轴事件卡片快捷迁移**：已排事件与待排事件卡片的操作菜单新增「移动到」子菜单，可直接展开节点列表（已排事件亦支持移回待排），将事件连同关联章节一并迁移至目标节点；移出节点内最后一条事件时（含拖拽与菜单迁移）保留空源节点，不再自动删除。
- **日语界面术语优化**：调整设定生效范围与分卷相关的日语表述，使单文件与子文件夹分组的含义在日语环境下更清晰自然。

### Bug 修复

- 修复新增自定义时间线事件类型后，类型选择面板与看板事件卡片的徽章颜色不一致的问题。
- 修复时间线状态演变与关系演变卡片配色与事件类型卡片撞色的问题，调整演变卡片色相以增强区分度。
- 修复多端同步更新插件设置或写作数据后，未及时热重载导致旧状态反向覆盖最新数据的问题，并在配置读取异常时禁止写回默认空配置。
- 修复工作台全章节卡片拖拽排序偶发不生效、卡顿及异常中断导致临时文件残留的问题，并补齐重命名冲突确认弹窗的多语言提示。
- 修复开启打字机滚动后，切换文件时文档标题出现位置跳动或明暗闪动，以及在单章编辑中下方有正文时换行偶发跳屏的问题。

### English Changelog

#### Improvements

- **Unified Visual Style & Typography**: Refined card appearance and heading hierarchy across views for clearer status distinction and a cleaner, more consistent interface.
- **Creative Homepage Interactions**: Click anywhere on a novel card to open the Workbench, browse horizontal novel lists smoothly with mouse wheel or touch scrolling, and view adaptive month labels with aligned legend on the writing heatmap.
- **Quick Event Migration on Timeline Board**: Added a "Move to" submenu to both scheduled and pending event card action menus so events and their linked chapters can be moved directly to any node (or back to Pending); moving the last event out of a node via menu or drag-and-drop now preserves the empty source node.
- **Japanese UI Terminology**: Refined Japanese wording for lore effective scopes and volume folders so single-file and subfolder grouping semantics are clearer and more natural.

#### Bug Fixes

- Fixed inconsistent event type badge colors between the type picker modal and timeline board cards after adding custom event types.
- Fixed color collisions between timeline state/relation evolution cards and event type cards by offsetting evolution card hues for clearer distinction.
- Fixed an issue during multi-device sync where newly synced plugin settings and writing history could be overwritten by stale in-memory state instead of hot-reloading, and prevented default settings from overwriting persisted data after a read failure.
- Fixed chapter card drag-and-drop reordering in the Workbench occasionally failing, stuttering, or leaving temporary files on interruption, and added missing translations for the rename conflict confirmation dialog.
- Fixed an issue where enabling typewriter scrolling could cause the inline file title to jump vertically or flash in opacity when switching files, or cause a brief screen jump when inserting a newline above existing text in single-editor mode.

## 🛠 v4.3.1

### Bug 修复

- 修复 Obsidian 社区插件市场静态样式审查报错，将悬浮下拉面板与便签的静态样式切换迁移为 CSS 类与自定义属性实现。

### English Changelog

#### Bug Fixes

- Fixed Obsidian Community Plugin Review static-style errors by moving static style toggles for floating dropdowns, searchable selects, and floating sticky notes to CSS classes and custom properties.

## 🚀 v4.3.0

### 新增功能

#### 动态设定状态演变与时间轴联动

- 支持为设定记录按章节、分卷或时间节点变化的属性与关系演变（含关系解除），使用纯 Markdown 存储，便于随时查看与维护。
- 设定新增与编辑弹窗升级为「基础档案｜状态演变｜关系」三标签页，支持实时关键词检索与一键安全删除设定。
- 设定卡片默认展示各属性与关系的最新状态并可就地展开历史轨迹；正文写作悬停自动显示当前章节状态，并支持一键切换查看最新状态。
- 属性变化、关系变化、关系解除与设定退场均支持按需显示在时间轴瀑布流与设定轨迹中，点击卡片可直达编辑。

#### 设定看板新增「出场统计」视图与退场追踪

- 原表格视图升级为「出场统计」，集中展示各设定的出场章数、总提及次数、首次／最近出场位置、「久未出场」提醒以及全书出场分布热力轨。
- 支持展开查看关联章节明细（标注退场与属性／关系变化节点）、多维度排序与包含未出场设定筛选，并适配移动端卡片视图。
- 基础档案支持标记「退场」及退场位置；已退场设定在出场统计中显示「已退场」标识并取消久未出场提醒，也可按需显示在时间轴上。

#### 伏笔规划、可视化编辑与预计回收提醒

- 支持无正文时预先创建「待埋设」伏笔，后续在正文关联出处后自动转为「未回收」。
- 伏笔侧面板与工作台伏笔看板新增可视化编辑弹窗，可直接修改伏笔说明、标签、预计回收位置及埋设／回收记录；卡片均支持星标标记重要。
- 支持按章节、章节范围、时间节点或时间范围设置预计回收位置，写作临近或超期时在章节状态面板自动提醒，点击可直接弹出回收面板完成回收。
- 正文选中内容新增右键「在此处回收伏笔」（及命令面板入口），可快速搜选伏笔并关联当前章节与选中文本完成阶段或彻底回收。

#### 章节快照支持接入 Fast Note Sync 云端历史

- 配合第三方插件 **Fast Note Sync** 及其服务端使用，在「设置 → 数据输出」中切换为云端快照源后，章节快照对比、演进回放、恢复与写作历程打点均可跨设备使用云端历史。

### 功能优化

- **全局弹窗选择器升级为可搜索下拉框**：伏笔、时间线、设定编辑与作品系列管理中的各类列表及自定义选择项（已有伏笔、时间节点、关联设定、事件类型、设定分类／类型、所属系列等）全面支持多关键词实时搜索、键盘快速选择及直接输入新建。
- **工作台与侧面板筛选、搜索及排序增强**：工作台伏笔看板新增独立多选标签筛选栏；设定看板默认以卡片总览展示，与设定一览侧面板均支持「仅显示重要」星标筛选、分类筛选与多维度排序并记忆偏好；章节一览、设定一览与伏笔侧面板统一接入工作台搜索栏（支持多关键词标签、最近搜索历史与星标筛选）。
- **关系图谱按最新生效区间展示与并行分线**：关系图谱仅展示当前最新进度仍生效的关系（已过期或已解除的关系不再滞留），同一对设定间同时生效的多条关系以多条独立弧线分别标注。
- **移动端开放「数据输出」设置与独立悬浮窗配置**：移动端开放「数据输出」选项卡（归入专注判定与悬浮窗设置，OBS 仍为桌面端专属），移动端统计悬浮窗支持独立配置显示项，不再与沉浸模式顶栏互相影响。
- **光标处拆分章节支持「插入并顺延」**：同目录已存在下一章时，可将拆分内容保存为下一章并自动顺延后续连续章节编号，保持原标题风格与双链完整。
- **时间线看板交互优化**：支持在节点菜单直接新增事件卡片、在看板右上角快捷新建时间节点，新建表单中的已有节点列表更简洁，瀑布流卡片按内容紧凑自适应高度；已排期事件与待排事件卡片操作统一收拢为星标与「⋯」更多菜单（支持右键呼出，并可直接勾选或搜索关联多个章节、设定、事件类型、持续节点与删除），同时桌面端拖拽章节按住 `Ctrl`（macOS 为 `Cmd`）可追加关联到第 3 个及任意不相邻事件。
- **章节状态面板升级**：各分区支持点击标题栏折叠展开，支持点击就地编辑章节摘要，并在伏笔与时间线条目中直接显示标签与事件类型配色。
- **弹窗固定头尾与轻量化下拉交互**：长表单、搜索与统计弹窗固定顶部标题／页签与底部操作栏（仅滚动中间内容区），移动端弹出输入法时自动避让；设定排序、统计筛选、沉浸辅助切换、章节快照版本及手机端时间线筛选等统一升级为就地展开的下拉单选／多选列表（不再弹出系统全屏选择器）。
- **统计图表与创作主页展示优化**：写作数据追踪「近 30 日」柱状图改为按今日起算的连续日历展示，创作主页热力图按容器宽度自适应展示周数。
- **文件列表拖拽排序防误触优化**：开启智能章节排序后，拖拽同级文件或文件夹经过目标文件夹时更易触发排序、减少误拖入文件夹，插入位置指示更清晰。
- **日语界面翻译优化（PR #68）**：优化时间线、轨迹视图、工作台与相关弹窗的日语术语与表达，感谢贡献者 `@kuuhakuhahsi`。

### Bug 修复

- 修复已废弃伏笔仍会在正文中高亮并触发悬浮弹窗的问题。
- 修复设定卡片在编辑保存或同步后偶发显示为空白的问题。
- 修复设定编辑弹窗无法识别含标点的加粗自定义属性的问题。

### English Changelog

#### New Features

##### Dynamic Lore State Evolution & Timeline Projection

- Record attribute and relationship changes (including ended relationships) by chapter, volume, or timeline node in plain Markdown for easy reading and maintenance.
- Upgraded Add and Edit Lore modals to a unified three-tab layout (Base Profile | Evolution | Relations) with live keyword search and safe one-click deletion.
- Lore cards display the latest state of each attribute and relationship with inline history expansion; writing hover popovers automatically show the active chapter's state with a one-click switch to the latest state.
- Attribute changes, relationship changes, ended relationships, and lore exits can each be optionally projected onto the timeline waterfall and lore trajectory, with click-to-edit navigation.

##### Appearance Statistics View & Lore Exit Tracking

- Upgraded the former table view into Appearance Statistics, summarizing each lore entry's chapter count, total mentions, first/latest appearance, "long absent" reminders, and a full-book distribution heat strip.
- Supports expanding chapter details (marking exit and attribute/relationship evolution chapters), multi-dimensional sorting, toggling unappeared entries, and a compact mobile card layout.
- Added an "Exited" status and optional exit scope in Base Profile; exited entries show an "Exited" badge in place of absence warnings and can optionally appear on the timeline.

##### Planned Foreshadowing, Visual Editor & Planned Recovery Reminders

- Plan foreshadowing entries before writing with the new "Planned" status; linking manuscript text later automatically attaches the excerpt and transitions the entry to "Unresolved".
- Added a visual edit modal to both the Foreshadowing sidebar and Workbench board to update descriptions, tags, planned recovery targets, planted excerpts, and recovery logs, with star toggles on all cards to mark important entries.
- Set planned recovery targets by chapter, chapter range, timeline node, or time range; when approaching or past the target, the Chapter Status panel shows automatic reminders that open the resolution modal on click.
- Added a "Resolve Foreshadowing Here" editor context menu action (and command palette command) for selected text to quickly search and resolve a foreshadowing entry against the current chapter and selection.

##### Cloud Chapter Snapshots via Fast Note Sync

- Works with the third-party **Fast Note Sync** plugin and its sync server; switch the snapshot source under Settings → Data Output to use cloud history across devices for chapter diff, evolution replay, restore, and Writing Journey checkpoints.

#### Improvements

- **Searchable dropdowns across modals**: Upgraded list and select-or-create pickers across foreshadowing, timeline, lore, and novel series modals (existing foreshadowing, timeline nodes, related lore, event types, lore categories/types, series, etc.) with live multi-keyword filtering, keyboard selection, and direct custom input.
- **Enhanced filtering, search, and sorting across Workbench and sidebars**: Added an independent multi-select tag filter bar to the Workbench Foreshadowing board; set Card overview as the default Lore board view with persistent filter/sort preferences and matching category, sort, and "Important only" controls in the Lore Overview sidebar; unified the Chapter Overview, Lore Overview, and Foreshadowing sidebars with the Workbench search bar (multi-keyword tags, shared recent history, and star filter).
- **Interval-based active relations & separate lines in Relation Graph**: Relation Graph now displays only relations active at the latest story progress (hiding expired or ended relations) and renders concurrent relations between the same pair as separate curved lines.
- **Mobile Data Output settings & independent floating widget items**: Opened the Data Output settings tab on mobile (focus judgment and floating widget settings, while keeping OBS desktop-only) and let the mobile floating stats widget configure its displayed items independently from the immersive top bar.
- **Insert & auto-shift when splitting chapters at cursor**: When the next chapter already exists in the same folder, splitting offers an "Insert & shift" option that cascades subsequent consecutive chapter numbers while preserving title styles and wikilinks.
- **Timeline board workflow improvements**: Added direct event card creation from node menus, a top-right "New Timeline Node" shortcut, cleaner existing-node lists in forms, more compact adaptive card heights in the waterfall view, a unified `⋯` actions menu (also available via right-click, with searchable multi-chapter linking, lore, event type, end node, and delete) alongside the star toggle on scheduled and pending event cards, and `Ctrl` (`Cmd` on macOS) drag-to-append on desktop to link a chapter to additional or non-adjacent events.
- **Chapter Status panel upgrades**: Made sections collapsible by clicking their headers, added click-to-edit chapter synopsis, and displayed foreshadowing tags alongside timeline type colors directly on items.
- **Pinned modal controls & lightweight dropdowns**: Kept headers, tabs, and action footers fixed while scrolling inner content in long edit, search, and stats modals (with automatic mobile keyboard avoidance); replaced native full-screen mobile selectors with anchored downward single/multi-select dropdowns for Lore sorting, History Stats filters, mobile Timeline filters, immersive panel switching, and snapshot version pickers.
- **Stats charts & Creative Homepage display**: Changed the History Stats 30-day bar chart to a continuous calendar ending today, and made the Creative Homepage heatmap adapt its displayed week count to available width.
- **Reduced accidental folder drops during file explorer drag sorting**: Made sibling drag reordering over folders easier to trigger when smart chapter sorting is enabled, with a clearer insertion indicator.
- **Japanese localization refinements (PR #68)**: Improved Japanese terminology and phrasing across timeline, trajectory, workbench, and modal views. Thanks to `@kuuhakuhahsi`.

#### Bug Fixes

- Fixed deprecated foreshadowings still appearing in editor highlights and hover popovers.
- Fixed Lore cards occasionally rendering blank after editing, saving, or syncing.
- Fixed the Edit Lore modal failing to recognize bold custom attributes containing punctuation.

## 🛠 v4.2.4

### 新增功能

- **时间线跨节点大事件与持续事件**：支持在时间线中创建横跨多个时间节点的全局「大事件」，并支持在添加或编辑事件卡片（含待排事件、工作台与侧面板时间节点表单）时可选设置「持续至结束节点」。轨迹图在最上方提供大事件轨并在各泳道内直接跨列呈现持续事件，瀑布流在左侧提供纵向跨度轨，悬停可查看完整说明并高亮覆盖节点，联动类型与设定筛选。

### 功能优化

- **时间轴同节点跨类型自由混排**：事件类型改为行内注释存储（完全向后兼容既有 `**类型**：` 区块写法），同一时间节点下不同类型或无类型的事件卡片可任意拖拽穿插排序，不再被强制按类型重新归并。
- **时间线与关系图谱主题融合配色**：时间线事件类型（8 色大跨度交错色相）、设定徽章（16 色柔和色相）以及关系图谱节点类型（保留主角专属高亮）统一改为基于当前主题强调色（`--interactive-accent`）的 `oklch` 相对色板，在保持高区分度的同时自然融入各类明暗与低饱和主题；无类型事件与大事件默认呈现中性素色，与第 1 个预设类型清晰区隔。
- **时间轴表单可搜索章节选择器**：时间轴新增/编辑表单中的关联章节选择改为可模糊搜索的章节选择器，在长篇多章节作品中可按章节名或分卷快速定位并显著降低表单渲染开销。
- **高级搜索大库流畅度优化**：自定义范围目录树改为按展开状态懒加载子项，搜索结果支持分页按需“加载更多”，减少大量文件与高频关键词场景下的界面卡顿。
- **编辑器与设定预览性能优化**：章节引用高亮改为按可视区域局部归一化，避免长章节编辑或滚动时整篇文档重复扫描；同一窗口内的设定卡片悬停预览改为共享单个 DOM 观察器，降低多卡片看板下的监听开销。
- **移动端沉浸模式辅助悬浮窗空间优化**：便签列表的新增／打开按钮与参考文档的搜索按钮改为右上角半透明悬浮按钮，不再额外占用整行顶部空间。

### Bug 修复

- 修复重新载入或切换章节时，「字数实时提醒」（含桌面端左侧行号标签与移动／平板端段尾徽章）不会立即显示、需先编辑正文后才生效的问题。
- 修复 iOS 移动端在实时写作状态面板中查看近 7 日写作柱状图时，柱体向上偏移并遮挡上方标题与统计卡片的问题。
- 修复移动端沉浸模式辅助悬浮窗底部多余留白及参考文档内边距过大、挤压正文可视空间的问题。
- 修复移动端在沉浸模式设置与快捷设置中开启原稿模式后，「原稿模式显示的章节状态」复选框被异常拉伸并错位遮挡状态文字的问题。
- 修复时间线瀑布流与待排事件卡片标记为重点后，因卡片容器缺少重点边框颜色变量及状态类未同步导致重点边框不显示的问题。
- 修复时间线侧边栏中未设置类型的待排事件卡片缺少默认背景与边框样式、与侧边栏底色融为一体的问题。
- 修复排版作用域判定在工作区外仍按插件功能文档拦截、且时间线／伏笔／限时任务使用文件名子串匹配导致标题包含相关关键词的普通文档无法应用排版的问题。

### English Changelog

#### New Features

- **Multi-node major events & spanning timeline events**: Added global Major Events spanning across multiple timeline nodes, along with an optional "Continues to end node" selector when adding or editing timeline event cards (including pending events, workbench, and sidebar timeline forms). Trajectory view renders a dedicated Major Events track at the very top and spans multi-node events across columns inside swimlanes; Waterfall view renders a left vertical span gutter with hover tooltips, covered-node highlighting, and type/lore filter integration.

#### Enhancements

- **Free mixed-type ordering within a timeline node**: Event types are now persisted as inline comments (fully backward-compatible with legacy `**Type**:` section headers), allowing events of different types or untyped events within the same node to be freely interleaved and reordered without being regrouped by type.
- **Theme-harmonized palette for timeline & relation graph**: Timeline event types (8 high-contrast interleaved hues), lore badges (16 soft hues), and relation graph node types (while keeping protagonist highlights) now derive from the active theme's `--interactive-accent` via perceptual `oklch` relative colors, blending naturally into light/dark and muted themes while keeping clear separation; untyped events and major events use neutral styling distinct from the first configured type.
- **Searchable chapter picker in timeline forms**: Replaced the native `<select>` chapter dropdown in timeline add/edit forms with a fuzzy-searchable chapter picker, making chapter lookup faster in large multi-volume books while reducing form DOM overhead.
- **Improved Advanced Search responsiveness on large vaults**: Custom-scope folder trees now lazily render child items on expand, and search results paginate with an incremental "Load more" button to keep large result sets smooth.
- **Editor & lore preview performance**: Chapter reference highlighting now normalizes only visible viewport slices instead of flattening the entire document, and lore card hover previews share a single DOM observer per document window.
- **More compact mobile immersive floating panels**: Moved the sticky-note list's add/open actions and the reference panel's search button into semi-transparent floating buttons in the top-right corner so they no longer reserve a full header row.

#### Bug Fixes

- Fixed Real-Time Word Count Markers (both desktop gutter markers and mobile/tablet end-of-paragraph badges) not appearing immediately after reloading or switching chapters until the document was edited.
- Fixed the 7-day writing mini bar chart in the Real-Time Writing Status panel shifting upward and overlapping the header and stat cards above it on iOS mobile devices.
- Fixed excess bottom padding in mobile immersive floating auxiliary panels and oversized reading margins in the mobile reference panel.
- Fixed the "Manuscript Visible Chapter Statuses" checkboxes stretching and overlapping their labels on mobile in immersive settings and the quick settings modal.
- Fixed important timeline waterfall and pending event cards lacking a visible highlight outline due to missing `--wn-important-border` variable scoping and unsynced `.is-important` state on pending cards.
- Fixed untyped pending timeline event cards in the sidebar lacking default card surface and border styling, causing them to blend into the sidebar background.
- Fixed typography scope detection intercepting outside-workspace files as plugin functional documents and matching timeline/foreshadowing/task files by substring, which prevented ordinary notes containing those keywords in their titles from receiving typography.

## 🛠 v4.2.3

### 新增功能

- **移动端与平板端字数实时提醒**：复用「字数实时提醒」开关与字数间隔设置，在手机和平板端以轻量化段尾徽章样式实时显示当前累计字数，不侵入编辑器正文节点，不影响输入与中文输入法体验。

### Bug 修复

- 修复开启「字数实时提醒」后编辑器左侧行号区域不显示累计字数标签的问题。
- 修复未开启「严格章节模式」时，沉浸原稿模式仍只识别符合章节命名规则文件的问题。
- 修复开启原稿模式并进入沉浸模式时，章节列表偶尔先显示作品下全部文件、切换章节后才隐藏非章节文件的问题。

### English Changelog

#### New Features

- **Mobile & tablet real-time word count markers**: Reuses the Real-Time Word Count Markers toggle and interval setting to display lightweight, non-intrusive cumulative word count badges at the end of milestone paragraphs on phones and tablets without interfering with text editing or IME composition.

#### Bug Fixes

- Fixed cumulative word count markers not appearing in the editor's left gutter when Real-Time Word Count Markers is enabled.
- Fixed immersive manuscript mode still restricting eligible files to chapter naming rules when Strict Chapter Mode is disabled.
- Fixed the immersive chapter list occasionally showing all files in the book when entering immersive mode with manuscript mode enabled until switching chapters.

## 🛠 v4.2.2

### 新增功能

#### 沉浸原稿模式章节筛选与单章覆盖

- **按章节状态筛选**：开启原稿模式后，可在插件设置或沉浸模式快捷设置（桌面端顶栏原稿设置按钮／移动端快捷设置）中按章节状态勾选原稿瀑布流显示的章节；至少保留一项，当前正在编辑的章节始终显示。
- **列表置灰与参考查看**：未勾选或已屏蔽的非活跃章节在沉浸章节列表中置灰显示且不可单击跳转，桌面端仍可右键设为参考文档。
- **单章持久化覆盖**：桌面端双击（移动端长按）列表中的章节，可常态化单独显示或屏蔽该章节（再次操作取消），优先级高于状态筛选。

#### 时间轴多类型事件与事件级设定关联

- **单节点多类型分组**：同一时间节点内可按类型分组记录多条不同类型的事件，无需为同一时间点重复创建节点。
- **事件级设定关联**：支持为单条事件独立关联设定，并在事件卡片底部常显设定编辑入口；旧版节点级设定继续兼容。
- **待排事件一站式配置**：待排区添加或编辑事件时，可在同一弹窗中完成类型选择（支持新增类型）与可搜索的多选设定关联。
- **横向轨迹双视图与快捷编辑**：顶部统一精简为单行「时间」轴，右上角支持在「设定轨迹」与新增的「类型轨迹」间一键切换，并与「显示章节摘要」开关并排展示；设定轨迹卡片附带可点击的类型徽章支持快捷改型并实时刷新样式，类型轨迹按事件类型（含独立的「未定义类型」泳道）纵向分道并在卡片上展示设定徽章与快捷编辑入口。

#### 日语界面本地化

- 新增日语（`日本語`）界面语言支持，支持在插件设置中手动切换或随 Obsidian 语言自动匹配，并同步适配日语默认章节命名规则与伏笔、时间轴、设定、任务等文档字段解析（感谢 @kuuhakuhahsi 在 PR #62 中的日语翻译贡献）。

### 功能优化

- 设定看板表格模式中，各设定条目下的出现章节改为按实际章节顺序排列，并对初登场章节与当前出场频次最高的章节提供主题色边框高亮与标识。
- 统一瀑布流、待排事件区、横向轨迹与侧边栏时间轴的类型主题色板，并为时间轴看板与时间线侧面板中的关联设定徽章按设定名称分配稳定的 16 色主题区分色；不同类型事件卡片以主题色条与类型标签区分，点击标签即可快速切换类型，同时优化手机端事件卡片宽度、横向轨迹全屏操作栏与弹窗顶部布局。
- 优化插件启动与运行性能：专注计时器改为按需启动后台线程、减少启动期重复文件扫描与无变更缓存写盘、跳过设定看板表格模式下多余的正文提及扫描，并优化沉浸原稿输入时的排版计算。

### Bug 修复

- 修复手机端时间轴「未关联章节」列表折叠分卷无效的问题。
- 修复沉浸原稿模式下输入法状态异常残留导致无法切换章节的问题。
- 修复合并章节预览中选中文本修订弹窗标题显示原始翻译键名及备注标签未随界面语言翻译的问题。

### English Changelog

#### New Features

##### Manuscript Mode Chapter Filtering & Per-Chapter Overrides

- **Chapter status filtering**: When manuscript mode is enabled, choose which chapter statuses appear in the manuscript flow from plugin settings or the immersive quick settings panel (the desktop top-bar manuscript gear or mobile quick settings). At least one status must remain selected, and the active chapter is always shown.
- **Dimmed list items & reference access**: Unchecked or excluded inactive chapters remain visible but dimmed and non-clickable in the immersive chapter list; desktop users can still right-click them to open as reference.
- **Persistent per-chapter overrides**: Double-click on desktop (or long-press on mobile) any chapter in the list to persistently include or exclude it regardless of status filters; repeat the action to reset.

##### Multi-Type Timeline Nodes & Per-Event Lore Associations

- **Multi-type grouping per node**: Record events of different types grouped inside a single timeline node without duplicating the same time point.
- **Per-event lore associations**: Link lore entries independently to individual events, with a persistent lore edit button at the bottom of each event card while preserving compatibility with legacy node-level lore links.
- **Combined pending-event picker**: Add or update pending timeline events in a single modal with type selection (including creating new types) and a searchable multi-select lore picker.
- **Dual-mode horizontal trajectory & quick editing**: Simplified the top header into a single unified Time axis and added a quick toggle beside the chapter summary button to switch between Lore Trajectory and Type Trajectory; lore trajectory cards display clickable type badges with instant style updates, while type trajectory lanes group events by type (with a separate Undefined type lane) and display lore badges with a quick-edit button on each card.

##### Japanese Localization

- Added Japanese (`日本語`) UI localization with automatic locale detection, manual switching in plugin settings, Japanese default chapter naming rules, and Japanese Markdown field parsing for foreshadowing, timeline, lore, and task notes (thanks to @kuuhakuhahsi for the Japanese translation contribution in PR #62).

#### Improvements

- Ordered appearing chapters in the lore board’s table view by actual chapter order instead of per-chapter mention count, and highlighted first-appearance and most-frequent chapters with accent borders and indicators.
- Unified timeline event type colors across the waterfall board, pending events, trajectory view, and timeline sidebar, and assigned stable 16-color theme hues by lore name to associated lore badges in the timeline board and timeline sidebar; added clickable type badges for quick editing, plus wider phone event cards, aligned mobile fullscreen trajectory controls, and cleaner mobile modal headers.
- Improved startup and runtime performance by lazily starting the focus-timer worker, avoiding redundant startup file scans and unchanged cache writes, skipping unused mention scanning in the lore board's table view, and reducing layout work while typing in immersive manuscript mode.

#### Bug Fixes

- Fixed volume collapsing not hiding chapter cards in the timeline’s Unassociated Chapters list on phones.
- Fixed chapter switching getting stuck in immersive manuscript mode when the editor’s input-method composition state remained active after input ended.
- Fixed the selected-text revision modal in Chapter Merge preview displaying the raw translation key as its title and keeping the revision note label untranslated.

## 🛠 v4.2.1

### 新增功能

- 工作台时间轴支持编辑和删除整个节点。删除节点时保留关联的章节文件。

### 功能优化

- 扩展章节切换快捷键，普通和沉浸模式均支持切换上一章/下一章，并将末章智能创建下一章功能整合至切章流程。
- 优化手机和平板端 UI 样式，改进创作主页与写作数据追踪面板的热力图及柱状图展示。
- 统一工作台、侧栏和弹窗的控件样式，改善平板端的字号适配。
- 改善编辑器与 aDHL 的兼容性。

### Bug 修复

- 修复时间轴未关联章节卡片遮挡分卷标题的问题。
- 修复部分主题下控件和搜索高亮难以辨认的问题。
- 修复校对建议与伏笔或时间线引用卡片同时弹出的问题，优先显示校对建议。
- 修复写作数据追踪面板热力图月份标注错位及平板端「今年」按钮高度未对齐的问题。
- 修正多处界面翻译和提示文案。

### English Changelog

#### New Features

- Edit or delete entire nodes in the Workbench timeline. Deleting a node keeps its linked chapter files.

#### Improvements

- Expanded chapter navigation hotkeys to switch between previous and next chapters in regular and immersive modes, integrating smart next-chapter creation at the end of a work.
- Refined the UI on phones and tablets, including heatmap and bar chart layouts in the creation homepage and writing statistics panel.
- Made controls more consistent across the Workbench, sidebars, and dialogs, and improved text scaling on tablets.
- Improved editor compatibility with aDHL.

#### Bug Fixes

- Fixed chapter cards overlapping volume headings in the timeline’s Unassociated Chapters list.
- Fixed hard-to-read controls and search highlights in some themes.
- Fixed proofreading and reference popovers appearing together. Proofreading suggestions now take priority.
- Fixed misaligned heatmap month labels and the "This Year" button height on tablets in the writing statistics panel.
- Corrected UI translations and messages.

## 🚀 v4.2.0

### 新增功能

#### 时间轴待排事件

时间轴工作台新增「待排事件」，用于记录尚未安排的情节。

- 待排区支持记录事件、添加空白卡片和标记重要事件。事件卡片可在待排区与时间线之间双向拖动。
- 时间线支持建立「时间待定」节点，并在原节点补填时间。
- 时间线节点支持长按圆点后整体拖动，节点内的事件随之移动。
- 待排事件和未关联章节支持独立滚动。平板时间轴侧栏随工作区宽度调整。
- 手机和平板可收起和展开时间轴侧栏，为主时间线腾出空间。

### 功能优化

- **移动端沉浸模式**在支持的手机和平板上隐藏系统状态栏，退出时恢复，并为底部手势保留空间。顶栏支持左侧摄像头挖孔避让，沉浸便签的工具栏保持可见。
- **移动端写作统计**开放全部九项统计，沉浸顶栏与普通编辑的统计悬浮窗共用显示选项。可用空间不足时，统计项自动换行，单项数值保持单行。悬浮窗开关与专注判定阈值集中在「沉浸模式」设置中。
- **桌面沉浸顶栏**新增原稿模式快捷开关，支持独立设置该开关的显隐。
- **正文中的时间线与伏笔悬浮卡**支持为对应记录设置或取消星标。
- **工作台**将设定表格与卡片视图的筛选项统一放在搜索框下方，筛选控件与时间轴保持一致。横向列表支持鼠标滚轮与触屏滑动，平板导航布局更紧凑。
- **创作主页**为未分配系列的存稿、暂停和完结作品显示「无归属」角标。
- **性能与资源占用**方面，减少启动时重复的字数统计与设定读取，降低工作台全文搜索的内存占用，并减少设定图谱和移动统计悬浮窗的重复更新。

### Bug 修复

- 修复快速编辑设定时无法从下拉列表选择已有类型的问题。
- 修复编辑关系时工作台图谱与独立设定图谱的节点跳动问题。
- 修复关闭打字机滚动时，点击沉浸原稿的邻章正文切章后视口偏离点击位置的问题。
- 修复手机端未关联章节卡片的星标与状态徽章重叠，以及窄屏设定看板的搜索框换行问题。
- 修复停用或重载插件后，未完成的目录字数重建仍继续写入统计的问题。
- 修复创作主页在加载过程中关闭时可能遗留界面资源的问题。

### English Changelog

#### New Features

##### Pending Events in the Workbench Timeline

Pending Events provides a place to keep plot points before scheduling them on the timeline.

- Pending Events supports event descriptions, blank cards, and stars for important events. Event cards can be dragged between Pending Events and the timeline in either direction.
- The timeline supports **Time TBD** nodes whose times can be filled in later.
- Press-and-hold dragging from a node's dot reorders the entire node and its events.
- Pending Events and Unassociated Chapters scroll independently. On tablets, the timeline sidebar adjusts to the workspace width.
- On phones and tablets, the timeline sidebar can be collapsed and expanded to give the main timeline more room.

#### Improvements

- **Mobile immersive mode** hides the system status bar on supported phones and tablets, restores it on exit, and leaves room for bottom gestures. The top bar supports left-side camera cutout clearance, and the notes toolbar stays visible.
- **Mobile writing statistics** now include nine selectable items. The immersive top bar and the floating stats widget in regular editing share the same display options. Both displays wrap stats to fit while keeping each value on one line. The floating widget toggle and focus threshold are grouped in Immersive Mode settings.
- **The desktop immersive top bar** adds a manuscript mode toggle with its own visibility setting.
- **Timeline and foreshadowing hover cards** in chapter text support marking or unmarking the linked entry as important.
- **The Workbench** places the same filters below the search box in the lore table and card views, with controls consistent with the timeline. Horizontal lists support mouse-wheel scrolling and touch swipes, and tablet navigation takes up less space.
- **The creation homepage** shows an **Unassigned** badge on drafting, paused, and completed works without a series.
- **Performance improvements** reduce repeated word counting and lore reads at startup, memory use during Workbench full-text searches, and redundant updates to lore graphs and the mobile stats widget.

#### Bug Fixes

- Fixed existing lore types being unavailable in the quick-edit dropdown.
- Fixed nodes jumping when editing relationships in the Workbench and standalone lore graphs.
- Fixed the viewport shifting away from the clicked passage after switching chapters in immersive manuscript mode with typewriter scrolling disabled.
- Fixed stars overlapping status badges on cards in Unassociated Chapters on phones and the lore board search box wrapping in narrow views.
- Fixed an unfinished folder word count rebuild continuing to write statistics after the plugin was disabled or reloaded.
- Fixed UI resources sometimes remaining active when the creation homepage was closed while loading.

## 🚀 v4.1.0

### 新增功能

#### 沉浸原稿模式

将同一作品的章节串联为连续滚动的长稿，方便在上下文中回看、定位和继续写作。

- 当前章保留 Obsidian 原生编辑体验，相邻章节按需显示预览。
- 点击章节标题或正文即可跳转到对应位置；支持拖动滚动条快速阅览、快捷新建并切换下一章。
- 支持打字机滚动，按作品记忆编辑光标与浏览位置；切换章节时自动保存，重新进入时可恢复上次位置。

#### 移动端沉浸模式

为手机和平板提供精简的沉浸写作布局，将正文、选章和辅助资料集中在同一界面。

- **精简界面**：顶栏显示作品名、字数进度、专注时间和本场时速，随宽度缩小字体并保持单行；窄屏正文保留原生双侧边距，普通编辑与原稿模式一致。
- **快捷操作**：左侧章节目录可隐藏，退出按钮旁的快捷设置可开启／关闭打字机滚动、调整位置与透明度，以及切换原稿模式。
- **灵活辅助窗**：可在设置中启用，窗内快捷选择组件，支持拖动、调整大小和锁定；最小化后仅保留可拖动的展开图标。平板还可将辅助窗贴靠右侧，拖动边界调宽，主编辑区自动让位。
- **专注写作**：进入时自动开始专注计时，退出时停止；支持在设置中开启番茄钟休息提醒并调整间隔。
- **独立参考资料**：参考文档仅通过搜索选择，不影响主章节上下文和写作统计。

### 功能优化

- **通知控制**：通用设置新增通知开关，本插件的通知条默认关闭，可按需开启，保留番茄钟提醒及确认弹窗，不影响其他插件。
- **沉浸章节状态面板**：可添加到上、下、左、右辅助区域，跟随主写作章节查看状态、摘要、伏笔、时间线及设定，并直接修改章节状态。
- **单日写作详情**：点击热力图或按日柱状图，查看当日活跃时段、写作时长、新增字数与时速，支持切换前后日期。
- **排版调节**：支持分别调整段前距与段后距，设置页和快捷微调同步生效，沿用已有段间距配置。
- **创作主页**：存稿、暂停与完结作品卡片统一显示系列、字数、类型和简介，系列角标位于作品名下方并左对齐。
- **界面样式**：统一卡片、按钮与悬浮提示样式，优化文字对齐及编辑入口，减少与主题和其他插件的样式干扰。
- **悬浮卡片**：设定图谱支持悬停节点查看设定卡片，工作台与独立图谱共用设定悬浮开关；伏笔、时间线与设定卡片统一等待 1 秒，减少快速划过时误触。
- **移动端写作统计**：手机和平板的专注计时默认可用，无需单独启用，保留悬浮窗的开始／暂停操作及闲置判定时长设置；实时状态面板支持查看专注统计，并可在“今日状态”旁开始／暂停计时，计时悬浮窗显示本场时速。
- **章节合并预览**：提升大量章节的加载与滚动性能，移动端支持搜索、范围和按卷选章。
- **章节快照回放**：暂停后可导出完整原文，或确认并备份后恢复所选版本。
- **性能与资源占用**：减少章节状态和关联原文的重复计算，降低原稿连续浏览的内存占用，优化按范围搜索。

### Bug 修复

- **沉浸模式番茄钟**：到时自动暂停专注计时，点击“开启下一轮”后继续累计，休息期间不计时。
- **设定图谱**：修复工作台图谱不遵循「自动关联提及」开关的问题。
- **字数缓存**：修复重建缓存期间，旧读取结果覆盖较新字数的问题。
- **实时校对**：修复取消悬停后，未显示的校对浮层仍持续进行后台检查的问题；修复修改工作区后，补全缺失词典模板仍按旧工作区默认目录生成文件的问题。
- **沉浸章节列表**：修复进入沉浸模式时，列表未滚动到当前章节的问题。

### English Changelog

#### New Features

##### Immersive manuscript mode

Read a work's chapters as one continuously scrolling manuscript, making it easier to review context, find a passage, and continue writing.

- Keep the native Obsidian editing experience in the current chapter, with adjacent chapters previewed as needed.
- Click a chapter title or passage to jump to that position. Browse with the scrollbar, or create and open the next chapter with a shortcut.
- Use typewriter scrolling and remember the cursor and reading position per work. The current chapter is saved before switching, and returning restores your last position.

##### Mobile immersive mode

A compact writing layout for phones and tablets brings the editor, chapter navigation, and reference material into one view.

- **Compact interface**: The top bar shows the work name, word progress, focus time, and session speed, scaling text down to stay on one line. Native side margins remain on narrow screens in both ordinary editing and manuscript mode.
- **Quick controls**: Hide or show the chapter directory on the left. Quick settings beside the exit button toggle typewriter scrolling, adjust its position and opacity, and switch manuscript mode.
- **Flexible auxiliary panel**: Enable it in settings, select components directly in the panel, and drag, resize, or lock it. Minimize it to a draggable restore icon. On tablets, dock it on the right and resize its boundary while the editor makes room.
- **Focused writing**: Focus timing starts on entry and stops on exit. Enable Pomodoro break reminders and adjust their interval in settings.
- **Independent reference material**: Select reference documents through search without changing the main chapter context or writing statistics.

#### Improvements

- **Notification controls**: This plugin’s notification messages are off by default and can be enabled in general settings while keeping Pomodoro reminders and confirmation dialogs, without affecting other plugins.
- **Immersive chapter status panel**: Place the panel above, below, or beside the editor to follow the main writing chapter, view its status, synopsis, foreshadowing, timeline, and lore, and change its status directly.
- **Daily writing details**: Click a heatmap or daily bar chart to view a day's active hours, writing time, added words, and writing speed, and navigate between dates.
- **Typography controls**: Adjust spacing before and after paragraphs separately in settings and quick adjustments, preserving existing paragraph spacing preferences.
- **Creation homepage**: Stockpiling, paused, and completed work cards consistently show series, word count, genre, and synopsis, with a series badge aligned below the title on the left.
- **Interface styling**: Unify card, button, and tooltip styles, improve text alignment and editing controls, and reduce style conflicts with themes and other plugins.
- **Hover cards**: Hover over lore graph nodes to preview lore cards in both the Workbench and standalone graph, using the existing lore hover setting. Foreshadowing, timeline, and lore cards share a one-second delay to reduce accidental previews.
- **Mobile writing statistics**: Focus timing is always available on phones and tablets without a separate enable setting. The floating widget retains start/pause controls and session speed, idle-timeout settings remain available, and the Writing Status Panel shows focus statistics and lets you start or pause tracking beside Today's Status.
- **Chapter merge preview**: Improve loading and scrolling for large chapter collections. On mobile, select chapters by search, range, or volume.
- **Chapter snapshot replay**: While paused, export full text or restore the selected version after confirmation and backup.
- **Performance and resource usage**: Reduce repeated chapter status and linked-text calculations, lower memory usage while browsing manuscripts, and improve scoped searches.

#### Bug Fixes

- **Immersive Pomodoro**: Focus tracking now pauses when a round ends and resumes when starting the next round, excluding rest time.
- **Lore graphs**: Fixed the workbench graph ignoring the Auto-Link Mentions setting.
- **Word count cache**: Fixed older reads overwriting newer word counts during a cache rebuild.
- **Live proofreading**: Fixed hidden proofreading popovers continuing background checks after a hover was cancelled, and fixed regenerating missing dictionary templates still creating files in the previous workspace's default folder after switching workspaces.
- **Immersive chapter list**: Fixed the list failing to scroll to the current chapter when entering immersive mode.

## 🛠 v4.0.9

### 新增功能

- **设定速查**：悬浮卡片与设定看板卡片共用编辑弹窗，快速修改名称、类型、别名、正文与关系，正文按标题和冒号标签自动拆分为独立字段；悬浮展示开关开放至全平台。
- **章节实时状态**：展示当前章节关联的时间节点及事件，有关联原文时可点击定位。
- **时间轴看板**：竖向时间节点增加快捷编辑按钮，可在弹窗中编辑节点及其事件。
- **关联原文速查**：编辑器支持为时间线与伏笔关联的原文添加底色高亮和悬浮展示；两项均默认关闭，可在各自的创作辅助设置中开启。与设定名重叠时，优先展示已开启的设定卡片。
- **章节快照回放**：按时间顺序回放已加载的历史版本，支持播放与暂停、逐版切换、进度拖动和倍速调整；保持正文段落排版并跟随改动位置，手动选版可停留查看增删标记。

### 功能优化

- **脚注与注释统计**：现有脚注开关同时控制 %%…%% 注释；关闭时，字数统计与纯净复制一并排除行内及多行注释。

### Bug 修复

- **手机快照面板**：修复顶部关闭按钮被系统状态栏遮挡的问题，紧凑排列竖屏下的对比与回放控件，为正文留出更多空间。
- **实时写作状态**：修复编辑作品内卷目录章节时，顶部显示卷名而非作品名的问题；作品总字数与目标进度同步使用作品范围。

### English Changelog

#### New Features

- **Lore lookup**: Hover cards and lore board cards share an edit dialog for names, types, aliases, descriptions and relationships, with headings and colon labels automatically split into individual fields. Control hover cards with an all-platform switch.
- **Live chapter status**: Show associated timeline nodes and events, with navigation to linked original text.
- **Timeline board**: Quickly edit a vertical timeline node and its events in a dialog.
- **Linked text lookup**: Optionally highlight timeline and foreshadowing quotes with a background color in the editor and preview their records in a popover. Both options are off by default and available in their respective creative assistance settings. Lore cards take priority over overlapping quotes when enabled.
- **Chapter snapshot replay**: Replay loaded historical versions with play/pause, step navigation, seeking and adjustable speed. Preserve paragraph spacing, follow changed text, and inspect persistent diff highlights when selecting versions manually.

#### Improvements

- **Footnotes and comments**: The existing footnote toggle also controls %%…%% comments. When disabled, inline and multiline comments are excluded from word counts and clean text copies.

#### Bug Fixes

- **Phone snapshot panel**: Keep the close button clear of the system status bar and arrange comparison and replay controls more compactly in portrait mode, leaving more room for text.
- **Live writing status**: Fix the header showing a volume folder name instead of the book name when editing a chapter inside a recognized book. Total word count and goal progress use the same book scope.

## 🛠 v4.0.8

### 功能优化

- **沉浸模式顶部仪表盘**：可隐藏打字机滚动开关与快捷调整按钮，同时保留当前滚动设置。
- **工作区专注计时**：专注计时仅在已配置工作区内的文档中保持打字活跃与闲置阈值判定。切换至工作区外的文档时即时计为摸鱼时长，且外部输入不计入专注活动；返回工作区后恢复原有活跃判定，无文档面板沿用最近文档作用域。未配置工作区时默认作用于整库。

### Bug 修复

- **实时写作状态**：修复无作品信息等标记的目录中，符合统计条件的文档不显示章节字数的问题。面板顶部显示当前章节所在文件夹，工作台继续保留此前选择的作品。
- **首行缩进**：修复文档在某些宽度下，段首长串字符换行时出现空白首行、正文顶格的问题。
- **时间轴看板**：修复收起「未关联章节」面板或没有未关联章节时，主时间轴的滚动条被遮挡、无法拖动的问题。
- **章节切分统计**：修复切分章节或返回原章继续编辑时，搬移的正文被误算为今日和本场删字的问题。

### English Changelog

#### Improvements

- **Immersive dashboard**: Hide the typewriter scrolling toggle and quick adjustment button while keeping the current scrolling settings.
- **Workspace-scoped focus timer**: Focus tracking and idle timeout checks are now restricted to documents within configured workspace folders. Active time outside configured workspace folders counts as idle time, and outside input does not refresh focus activity; returning inside restores the normal activity check, while panels without a file preserve the most recent document's scope. When no workspace folders are configured, the entire vault remains in scope.

#### Bug Fixes

- **Live writing status**: Fix chapter word counts being hidden for eligible documents in folders without novel markers. The panel shows the current chapter's containing folder while the workbench retains its previous work selection.
- **First-line indentation**: Fix a blank first line and lost indentation when a long sequence of characters starts a paragraph at certain document widths.
- **Timeline board**: Fix the main scrollbar being covered when the unlinked chapters panel is collapsed or empty.
- **Chapter split statistics**: Fix moved text being counted as deleted in daily and session writing totals when splitting a chapter or resuming edits in the original chapter.

## 🛠 v4.0.7

### 新增功能

- **工作台搜索**：回车添加可删除的关键词标签，直观组合多个条件；支持搜索章节状态，并保存最近关键词，点击即可复用。
- **护眼模式**：支持分别设置浅色、深色主题的背景色，随主题自动切换，并可独立恢复默认颜色。

### Bug 修复

- **章节快照对比**：修复默认及部分主题下改动文字与高亮背景颜色接近、难以辨认的问题，保留新增下划线与删除线标记。

### English Changelog

#### New Features

- **Workbench search**: Press Enter to add removable keyword tags and combine search conditions. Search chapter status and reuse saved recent keywords with a click.
- **Eye care mode**: Set separate backgrounds for light and dark themes, switch colors automatically with the theme, and reset each color independently.

#### Bug Fixes

- **Chapter snapshot comparison**: Fix changed text blending into its highlight background with the default and some community themes, while preserving insertion underlines and deletion strikethroughs.

## 🛠 v4.0.6

### 新增功能

- **本场时速**：实时状态面板的专注计时以四格展示总计耗时、本场时速、专注时长与摸鱼时长；时速按本场净增字数和总计耗时计算，直播叠加层及沉浸模式顶部栏可独立开启显示。

### Bug 修复

- **沉浸模式切换**：修复进出沉浸模式时编辑器焦点丢失、正文及后台标签页位置跳动的问题，改善与 Banner 页面及打字机模式的兼容性。
- **首行缩进**：修复开启首行缩进后，在普通正文段首输入中文、选择候选词时续行整体右移的问题。
- **界面样式隔离**：修复插件样式影响其他插件弹窗标题、拖拽状态和移动端拖拽元素的问题，并移除对原生字体变量的全局覆盖。
- **词库标注窗口**：统一标题与其他面板的布局，修复部分主题下标题额外缩进的问题。

感谢 @AshenAshes 对沉浸模式切换的贡献（[PR #52](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/52)）。

### English Changelog

#### New Features

- **Session writing speed**: The live status panel shows total elapsed time, session speed, focus time, and idle time in four equal cells. Speed uses session net words divided by total elapsed time, with independent display toggles for the streaming overlay and immersive top bar.

#### Bug Fixes

- **Immersive mode transitions**: Fix lost editor focus and shifting document or background-tab positions when entering or leaving immersive mode, with improved compatibility for banner pages and typewriter mode.
- **First-line indentation**: Fix wrapped lines shifting right during Chinese IME composition at the start of ordinary paragraphs when first-line indentation is enabled.
- **Style isolation**: Fix plugin styles affecting other plugins' modal headings, drag states, and mobile draggable elements, and remove global overrides of native font variables.
- **Dictionary annotation dialog**: Align its heading layout with other panels and fix extra title indentation under some themes.

Thanks to @AshenAshes for the immersive transition contribution ([PR #52](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/52)).

## ✨ v4.0.5

### 新增功能

- **设置搜索**：按名称或说明跨分类查找设置，点击结果即可定位；尚未启用的子选项会引导至对应开关。
- **设定模板**：新建设定时可选择 Markdown 文件作为模板，自动提取标题与键值字段生成编辑表单，并在保存时规范写入设定条目；弹窗内自动记录最近使用的模板，便于快捷选用与移除记录。
- **设定预览**：大预览面板支持置顶、拖拽移动和双击复位，便于持续查阅与并排对照。
- **设定表格筛选**：表格模式支持按设定文件或文件夹筛选，并记住上次选择。

### Bug 修复

- **启动兼容性**：修复 Obsidian 1.15 下插件无法启用的问题。

感谢 @tyf2018 的贡献（[PR #48](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/48)）。

### English Changelog

#### New Features

- **Settings search**: Find settings across categories by name or description and jump to a result, with guidance to the parent toggle for hidden options.
- **Lore templates**: Select a Markdown file as a template when adding new lore, automatically extracting heading sections and key-value fields into editable form controls to save into lore entries, with recent template history remembered for quick reselection and record removal.
- **Lore previews**: Pin and drag large previews, or double-click the header to reset their position, for continued reference and side-by-side reading.
- **Lore table filtering**: Filter table rows by lore file or folder and remember the last selection.

#### Bug Fixes

- **Startup compatibility**: Fix the plugin failing to enable on Obsidian 1.15.

Thanks to @tyf2018 for the contribution ([PR #48](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/48)).

## ✨ v4.0.4

### 新增功能

- **章节快照对比**：修改章节卡片或写作状态面板中的章节状态时，自动关联当时的原生快照。通过命令或写作历程打开独立浮窗，可随写作刷新、切换版本，并突出中文改字与段落拆合；支持仅显示差异，手机竖屏默认合并为单栏差异视图。需启用“文件恢复”；快照仅创建它的本设备可用，受原生保留期限限制，不随历程同步。保存快照后的历程需使用支持此功能的插件版本读取。

### 功能优化

- **运行性能**：优化启动加载、长文字数统计，以及工作台、设定卡片、关系图谱和时间线的响应。
- **移动端设定轨迹**：优化拖动与双指缩放，保留编辑保存后的画布位置。
- **移动端悬浮统计**：扩大贴边收起后的拖动区域，更容易拉出，减少误触返回手势。
- **插件体积**：精简插件文件，减小安装体积。

### Bug 修复

- **便签排版**：修复开启卡片首行缩进后，新建便签或新增段落缺少缩进，以及刚回车时光标顶格的问题。
- **沉浸章节列表**：修复字数不随编辑实时更新、需要退出重进才刷新的问题。
- **设定高亮**：修复设定改名后仍高亮旧名称的问题。

### English Changelog

#### New Features

- **Chapter snapshot comparison**: Changing a chapter’s status from a chapter card or the writing status panel links its native snapshot to the writing journey. Open a floating comparison from a command or history, follow the current draft, switch versions, and inspect Chinese character edits and paragraph splits/merges. Show only differences, with a unified differences view by default on phones in portrait orientation. Requires File recovery; snapshots remain on their originating device, follow native retention, and do not sync with journey records. Journeys with snapshots require a compatible plugin version.

#### Enhancements

- **Performance**: Optimize startup, word counting in long documents, and responsiveness across the Workbench, lore cards, relation graphs, and timelines.
- **Mobile lore trajectories**: Optimize dragging and pinch zoom, preserving the viewport after saving edits.
- **Mobile floating statistics**: Enlarge the docked touch area for easier dragging with fewer accidental back gestures.
- **Plugin size**: Reduce the installation size.

#### Bug Fixes

- **Sticky note typography**: Fix missing first-line indentation in new notes and added paragraphs, and the caret appearing unindented immediately after Enter when card indentation is enabled.
- **Immersive chapter list**: Fix word counts not updating while editing until immersive mode is reopened.
- **Lore highlighting**: Fix stale highlighting after renaming lore.

## ✨ v4.0.3

### 功能优化

- **沉浸辅助区域**：上下左右的辅助区域可通过边缘箭头单独收起、展开，并记住布局和尺寸。也可通过命令或自设快捷键一键隐藏全部区域，再次执行即可恢复原布局。
- **沉浸打字机设置**：开启打字机滚动后，点击旁边的齿轮，即可调整聚焦行的位置和其他行的透明度，立即生效并自动保存。
- **合并章节**：可勾选需要合并的章节，按原顺序导出。默认全选，支持全选/全不选、Shift 连选和搜索结果批量选择；手机和平板也可选择合并范围。
- **搜索体验**：优化工作台搜索和高级搜索，减少重复读取，改善长文和大量结果下的响应速度，保留原有匹配、排序和定位方式。
- **写作历程**：优化大量记录中的章节链接处理，改名、移动后仍可正常跳转。
- **多窗口一览**：章节一览和设定一览各自刷新，关闭其中一个不会打断其他窗口的更新。
- **运行优化**：减少工作台、便签、图谱、校对和移动端悬浮统计的重复处理，降低资源占用；关闭视图或插件后及时停止相关后台任务。
- **插件体积**：精简插件文件，减小体积。

### Bug 修复

- **章节命名与关联**：创建下一章或自动拆分时，不再给无标题章名留下多余的末尾空格。已有带空格的章节也能正确关联到时间线，跨卷同名章节不会混淆。
- **工作台时间轴**：新增或编辑事件后及时刷新卡片，随后拖入章节不再误报内容冲突；保存失败会保留输入，遇到其他修改仍会提示，避免覆盖。
- **写作历程**：从光标处拆分后，仅为符合章节收录规则的新文件记录“创建章节”，避免将普通文档或合并文档误记为新章节。
- **字数统计**：修复首次统计含大型代码块的文档时长时间卡顿的问题，并保留列表、表格附近的原始空行。感谢 [@SereinLeaves](https://github.com/SereinLeaves) 通过 [PR #45](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/45) 贡献修复。
- **搜索与侧栏刷新**：关闭搜索、重新查询或切换作品后，旧结果不再干扰当前内容；时间线和伏笔操作不会误改其他作品。

### English Changelog

#### Enhancements

- **Immersive auxiliary regions**: Use edge arrows to collapse or expand each region, with layout and sizes remembered. A command or custom hotkey hides all regions; use it again to restore the previous layout.
- **Immersive typewriter settings**: With typewriter scrolling enabled, click the nearby gear to adjust the focused line's position and other lines' opacity. Changes apply immediately and save automatically.
- **Chapter merging**: Choose chapters to export in their original order. All chapters start selected, with select/deselect all, Shift range selection, and bulk selection of search results. Selection is also available on phones and tablets.
- **Search experience**: Improve Workbench and advanced search responsiveness for long documents and large result lists by reducing repeated reads, while preserving matching, sorting, and navigation.
- **Writing journey**: Improve chapter-link handling in large histories, with links still working after renames and moves.
- **Overview windows**: Chapter and lore overviews refresh independently, so closing one does not interrupt updates in another.
- **Performance**: Reduce repeated work and resource use in the Workbench, sticky notes, graphs, proofreading, and mobile floating statistics. Related background tasks stop when views or the plugin close.
- **Plugin size**: Reduce the plugin file size.

#### Bug Fixes

- **Chapter names and links**: Creating the next chapter or splitting automatically no longer leaves extra trailing spaces in untitled chapter names. Existing chapters with spaces link correctly to the timeline, including same-name chapters in different volumes.
- **Workbench timeline**: Event cards refresh after adding or editing, and immediately dropping a chapter no longer reports a false conflict. Failed saves retain your input, while conflicting changes still trigger a warning to prevent overwriting.
- **Writing journey**: Splitting at the cursor records chapter creation only when the new file meets chapter-list rules, avoiding false entries for ordinary or merged documents.
- **Word counting**: Fix long stalls on the first count of documents containing large code blocks, and preserve blank lines around lists and tables. Thanks to [@SereinLeaves](https://github.com/SereinLeaves) for contributing the fix in [PR #45](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/45).
- **Search and sidebar refreshes**: Old results no longer interfere after closing search, starting a new query, or switching works. Timeline and foreshadowing actions do not accidentally change another work.

## ✨ v4.0.2

### 新增功能

- **移动端设定轨迹**：手机和平板支持全屏横向编辑、单指平移和双指缩放。
- **沉浸参考文档**：桌面端沉浸模式支持搜索并打开库内 Markdown 文档作为参考，并按作品记住上次的参考文档。

### 功能优化

- **大型设定轨迹**：减少空白单元格，降低大型轨迹板的渲染开销，保留事件编辑、缩放和平移操作。
- **工作台性能**：按当前看板准备数据，单章变化时局部更新章节卡片，减少整板重建并保留正在编辑的内容。
- **状态面板性能**：计时刷新减少任务读取和历史汇总，任务文件与章节属性的变化仍及时显示。
- **写作统计性能**：多个统计入口复用未变化正文的计算结果，减少重复全文统计和 Markdown 清理。
- **关联与排序性能**：减少时间线、伏笔关联和批量章节排序的重复计算，改善大型作品的处理速度。
- **时间线筛选**：侧面板和工作台支持同时选择多个类型，并可与关联设定组合筛选。
- **作品选择记忆**：关闭全部文档或重启后，实时状态面板保留上次作品；无文档时新开的工作台沿用该作品。章节目标与状态摘要仅在当前打开章节时显示，离开章节后自动隐藏。
- **目录设置**：工作区和严格章节模式例外目录改为每行一个路径，支持名称含逗号的文件夹。

### Bug 修复

- **写作热力图**：零字数使用随主题背景调整的低饱和灰色，与有字数记录区分；图例、数据面板和主页保持一致。
- **近七日写作图表**：固定显示今天及前六天，缺失日期补零，日期包含月份；下方汇总与日均使用同一七日范围。
- **时间线保存**：并发编辑或拖动时保留其他修改；目标事件已变化时提示冲突，避免覆盖。
- **字数统计**：快速切换章节时，延迟读取不再覆盖当前章节的字数和写作增量。
- **多工作台**：同时打开的工作台分别刷新，关闭其中一个不会取消其他工作台的更新。
- **轨迹编辑**：保存事件描述后，保留画布位置和缩放。
- **时间线章节关联**：修复含中英文逗号的章节名被错误拆分、无法正确关联的问题。
- **主页排版**：长字段在窄面板下可正常换行，不再挤压标签。
- **打字机滚动**：修复编辑器失焦后手动浏览被拉回旧位置的问题。

此前已被错误拆分的章节关联或目录路径需重新设置。

### English Changelog

#### New Features

- **Mobile Lore Trajectory**: Phones and tablets support fullscreen landscape editing, one-finger panning, and pinch zoom.
- **Immersive references**: Desktop Immersive Mode can search and open Markdown documents from the vault as references, remembering the last reference document for each work.

#### Enhancements

- **Large lore trajectories**: Render fewer empty cells to reduce overhead on large boards while retaining event editing, zoom, and pan controls.
- **Workbench performance**: Prepare data for the current board and update individual chapter cards when possible, reducing full rebuilds and preserving active edits.
- **Status panel performance**: Timer updates avoid repeated task reads and history aggregation while task file and chapter property changes still refresh the panel.
- **Writing statistics performance**: Reuse results for unchanged text across statistics displays, avoiding repeated full-document counting and Markdown cleanup.
- **Linking and sorting performance**: Reduce repeated work when resolving timeline and foreshadowing links and sorting large chapter lists.
- **Timeline filters**: Select multiple types in the sidebar and Workbench, and combine them with linked lore filters.
- **Work selection memory**: Writing Status keeps the last work selected after all documents are closed or the app restarts. A new Workbench opened with no documents open uses the same work. Chapter goals and status summaries appear only for the currently open chapter and hide when you leave it.
- **Folder settings**: Workspace folders and strict chapter exceptions now use one path per line, supporting commas in folder names.

#### Bug Fixes

- **Writing heatmap**: Use a low-saturation gray that adapts to the theme background for zero words, distinguishing empty days from writing days consistently across the legend, statistics panel, and Homepage.
- **Recent writing chart**: Show today and the preceding six calendar days, fill missing dates with zero, include the month in labels, and use the same seven-day range for summaries and daily averages.
- **Timeline saving**: Preserve concurrent changes during edits and moves, and report conflicts when the target event has changed.
- **Word counts**: Delayed reads no longer overwrite the current chapter's count or writing delta after a quick chapter switch.
- **Multiple Workbenches**: Each Workbench refreshes independently; closing one does not cancel another's pending update.
- **Trajectory editing**: Saving an event description keeps the canvas position and zoom.
- **Timeline chapter links**: Fixed chapter names containing ASCII or fullwidth commas being split incorrectly and failing to link correctly.
- **Homepage layout**: Long fields wrap in narrow panes without crowding labels.
- **Typewriter scrolling**: Fixed manual scrolling being pulled back to an old position after the editor loses focus.

Chapter associations or folder paths previously split incorrectly must be set up again.

## ✨ v4.0.1

### 新增功能

- **设定卡片大预览**：在工作台设定看板的卡片视图与设定一览中，可展开只读大预览，查看完整正文、表格与代码块。设置中的总开关默认关闭；开启后可选择悬停预览、保持面板常驻及常驻数量上限，手机通过展开按钮打开。感谢 [@tyf2018](https://github.com/tyf2018) 通过 [PR #40](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/40) 贡献此功能。

### Bug 修复

- **对白高亮插件兼容**：修复与 aDHL 等对白高亮插件同时启用时，在重复角色名附近键入可能导致前面的名字或中间正文消失的问题，保留角色名标记与悬停卡片。

### English Changelog

#### New Features

- **Large lore card previews**: Expand a read-only panel in the Workbench lore board's card view and Lore Overview to read full descriptions, tables, and code blocks. The master switch is off by default; enable it to use manual expansion, optional hover previews, persistent panels, and a limit on open panels. On phones, use the expand button. Thanks to [@tyf2018](https://github.com/tyf2018) for contributing this feature in [PR #40](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/40).

#### Bug Fixes

- **Dialogue highlighter compatibility**: Fixed typing around repeated character names deleting an earlier name or intervening text when used with aDHL and other dialogue highlighting plugins. Character markers and hover cards remain available.

## ✨ v4.0.0

### 新增功能

#### 时间线全面升级

- **节点更清晰**：时间节点按名称、类型和关联设定区分，只有三者一致才会合并；其他同名节点各自保留事件，已有时间线仍可使用。从正文添加事件时，可直接选用标明类型和关联设定的已有节点。
- **两种浏览视图**：工作台时间轴可在瀑布流与横向“设定轨迹”间切换。轨迹将同名节点排在同一列，按类型和设定展示各自事件；同名同类型节点共用时间标记，没有未关联节点时隐藏“未关联设定”行。
- **自由浏览与独立筛选**：在轨迹中拖动画布、缩放或双击空白处恢复原大小；每次重绘会回到初始位置和 100% 缩放。工作台与时间线侧面板可分别筛选类型和关联设定，侧面板排序不影响工作台。
- **查看与编辑**：点击时间标记可定位到时间线文件中首个对应节点；点击章节名打开正文，悬停查看摘要。事件描述可原位编辑、换行，并在点击外侧时自动保存。

#### 系列作品与公共设定

- 新建、导入或管理作品时可指定所属系列；创作主页和工作台会显示系列名称。
- 同系列作品可共用“设定/系列”中的设定，并在编辑器速查、工作台设定看板及新增设定时使用。私有设定仍只属于本作品；公共目录名称可在设置中调整。

### 修复与优化

- **繁体中文章节命名**：繁体中文环境首次使用时，可直接识别、排序并续写“第一節”“第一冊”“第貳章”等常见章名，同时兼容已有简体章名。感谢 [@ycc90123](https://github.com/ycc90123) 通过 [PR #39](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/39) 贡献此功能。
- **作品历程**：仅清理章节标题末尾空格时不再显示改名，已有记录也会隐藏。
- **时间线**：相同时间文本的节点不再导致编辑或连线错位。
- **拖拽**：中断长按拖拽后，工作台和时间线不再残留拖拽样式。
- **多作品**：不同作品的设定更新与工作台刷新不再互相干扰。
- **文件列表**：修复在默认设置下首次点击子文件夹笔记时只更新状态栏而无法打开文件的问题。
- **性能**：减少主页、移动端统计和关系图谱的重复刷新；切换作品会释放旧搜索缓存，关闭便签后不再产生延迟界面更新，并减少弹窗监听的重复检查。

### English Changelog

#### New Features

##### Comprehensive Timeline Upgrade

- **Clearer nodes**: Timeline nodes are distinguished by their time label, type, and associated lore, and merge only when all three match. Other nodes with the same label keep their own events, and existing timelines remain usable. When adding an event from selected text, you can choose an existing node with its type and lore shown.
- **Two ways to browse**: Switch the Workbench timeline between waterfall and horizontal Lore Trajectory views. The trajectory places nodes with the same label in one column and shows their events by type and lore. Nodes with the same label and type share a time marker; the unassociated lore lane appears only when needed.
- **Flexible browsing and separate filters**: Drag or zoom the trajectory, or double-click blank space to reset its size; each redraw starts at the default position and 100% zoom. Filter type and lore independently in the Workbench and Timeline sidebar; sidebar ordering does not affect the Workbench.
- **Viewing and editing**: Click a time marker to open its first corresponding node in the timeline file, or click a chapter name to open the chapter and hover for its synopsis. Edit event descriptions in place, add line breaks, and save by clicking outside.

##### Series Works & Shared Lore

- Assign a series when creating, importing, or managing a work. Its series name appears on the Creative Homepage and in the Workbench.
- Works in a series can share lore from their Lore/Series folders in editor lookup, the Workbench lore board, and Add Lore. Private lore stays with each work; the shared folder name is configurable.

#### Fixes & Improvements

- **Traditional Chinese chapter names**: New Traditional Chinese installations recognize, sort, and continue common chapter names such as “第一節”, “第一冊”, and “第貳章” by default, while still accepting existing Simplified Chinese names. Thanks to [@ycc90123](https://github.com/ycc90123) for contributing this feature in [PR #39](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/39).
- **Writing Journey**: Trimming trailing spaces from a chapter title no longer appears as a rename, including in existing history.
- **Timeline**: Nodes with the same time label no longer cause misplaced edits or links.
- **Drag & drop**: Interrupting a long press no longer leaves drag styling behind in the Workbench or Timeline.
- **Multiple works**: Lore updates and Workbench refreshes from one work no longer interfere with another.
- **File Explorer**: Fixed an issue under default settings where clicking a note in a subfolder for the first time changed the status bar but failed to open the file.
- **Performance**: Fewer duplicate Homepage, mobile statistics, and relation graph refreshes. Switching works releases old search caches, closing notes prevents delayed UI updates, and modal monitoring performs fewer redundant checks.

## 🔧 v3.9.11

### 新增功能

- **时间线设定关联**：每个时间节点现在可关联多个人物或设定，原时间轴看板会在类型旁以不同混色徽章展示关联设定，并支持通过侧面板快速筛选人物线或其他设定轨迹。
- **双层多选筛选**：时间线侧面板在类型筛选下新增关联设定多选；伏笔侧面板的标签筛选同步升级为多选，并与工作台实时联动。
- **快捷合并已有时间节点与伏笔**：从选中正文添加时间线或标注伏笔时，对话框新增已有时间节点与已有伏笔说明的选择器；选择已有条目可快速填充合并键（时间点或伏笔说明），无需手动查找复制，同时输入框保持可编辑。

### Bug 修复

- **写作工作台伏笔状态实时刷新**：修复已打开的写作工作台在添加、阶段回收或最终回收伏笔后章节卡片伏笔徽章仍显示旧状态、必须重新打开工作台才能刷新的问题；现在修改当前作品的伏笔文件后会自动清理内存缓存并即时刷新卡片徽章。
- **打字机模式与其他插件留白与视口兼容**：修复打字机模式在启用或关闭时可能覆盖其他插件（如 Pixel Banner）设置的编辑器上下留白，以及打字机关闭后仍可能触发过期视口滚动恢复的问题；现在仅接管打字机自身应用的留白并在退出时正确还原第三方最新留白，同时在关闭后立即终止视口位置恢复。感谢 Aluxes（[@AshenAshes](https://github.com/AshenAshes)）通过 [PR #35](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/35) 贡献修复。

### English Changelog

#### New Features

- **Timeline Lore Links**: Each timeline node can now link to multiple characters or lore entries. The editable waterfall shows distinct lore badges beside the type badge, and the sidebar can filter the board by one or more linked lore entries.
- **Two-Level Multi-Select Filters**: The Timeline sidebar adds a multi-select lore row beneath its type filter, and the Foreshadowing sidebar tag row now supports multi-select as well; both stay synchronized with the Workbench.
- **Quick Merge for Existing Timeline Nodes & Foreshadowing**: When adding timeline events or marking foreshadowing from selected text, dialogs now offer an optional selector to pick from existing timeline nodes or foreshadowing descriptions, easily filling merge keys while leaving fields fully editable.

#### Bug Fixes

- **Workbench Foreshadowing Badge Live Refresh**: Fixed an issue where an already-open Writing Workbench kept stale foreshadowing badges on chapter cards after adding, partially recovering, or finally recovering foreshadowing until reopening the Workbench; modifying the current novel's foreshadowing file now automatically invalidates the in-memory cache and immediately refreshes chapter badges.
- **Typewriter Spacing and Viewport Compatibility**: Fixed an issue where typewriter mode could overwrite editor padding set by other plugins (such as Pixel Banner) or trigger stale viewport scroll restoration after being disabled; it now only manages its own applied spacing, reliably restores third-party padding when exiting, and immediately stops viewport restoration once disabled. Thanks to Aluxes ([@AshenAshes](https://github.com/AshenAshes)) for contributing the fix in [PR #35](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/35).

---

## 🔧 v3.9.10

### 新增功能

- **可选的脚注统计策略**：在字数统计设置中新增「统计与复制时包含脚注内容」选项（默认关闭）。开启后，多行脚注定义、行内脚注以及引用标记将完整保留在统计数字和“复制纯净文本”中；关闭时则一并排除上述所有非正文内容。

### Bug 修复

- **写作历程删除记录**：删除不符合章节规则的普通 Markdown 文件时不再误记为“删除章节”，写作历程现在与新建、重命名操作使用一致的章节资格判断。
- **写作实时状态图表自适应**：修复侧边栏变窄时近 7 日字数统计柱状图超出卡片范围的问题，图表列与间距现在会随可用宽度同步收缩。

### English Changelog

#### New Features

- **Optional Footnote Policy**: Added an "Include footnotes in word count and copy" toggle in settings (disabled by default). When enabled, multiline footnote definitions, inline footnotes, and reference markers are fully preserved in word counts and "Copy This Document" plain text; when disabled, all such non-body contents are strictly excluded.

#### Bug Fixes

- **Writing Journey Deletion Records**: Deleting a regular Markdown file that is not eligible as a chapter no longer creates a "Chapter Deleted" event; deletion now uses the same chapter eligibility check as creation and rename operations.
- **Responsive Live Writing Chart**: Fixed the recent seven-day word-count chart overflowing its card when the Writing Status sidebar is narrowed; chart columns and spacing now shrink with the available width.

---

## 🔧 v3.9.9

### 新增功能

- **工作台重要卡片筛选**：在“全章节”与“伏笔看板”的搜索框右侧新增星标筛选图标，以空心/实心状态表示是否仅展示重要卡片；支持与既有关键词搜索、伏笔标签筛选组合过滤，筛选计数与无结果状态实时联动，两看板保持独立内存状态。

### Bug 修复

- **重要卡片星标**：修复手机端章节与设定卡片的星标可能遮挡标题或状态文字、平板端星标显示异常，以及时间线事件的星标与删除按钮会随正文滚动或受滚动条挤压的问题；同时统一有无滚动条时的正文宽度，以两端对齐改善正文右侧的不规则留白，并加宽手机端事件卡片。
- **卡片首行缩进**：修复开启“排版 → 应用至卡片正文”后，章节与设定卡片编辑态以及时间线事件卡片在阅读与编辑态出现整段缩进或仅首段缩进的问题；全面复用段落行架构，使每个自然段的首行均保留设定缩进，自动换行的后续行靠左对齐且不产生多余缩进字符。

### English Changelog

#### New Features

- **Workbench Important Card Filter**: Added a star filter icon immediately to the right of the search field in the "All Chapters" and "Foreshadowing" boards, using outlined/filled states to show whether only important cards are displayed; it composes with keyword and foreshadowing tag filters, updates result counts and empty states immediately, and maintains independent in-memory state between boards.

#### Bug Fixes

- **Important Card Stars**: Fixed important-star controls overlapping chapter or lore card header content on phones, incorrect star rendering on tablets, and timeline event star/delete controls moving or scrolling away with overflowing text; event text now keeps a consistent width with or without a scrollbar, uses justified alignment to reduce uneven right-side gaps, and phone event cards are wider.
- **Card Paragraph Indentation**: Fixed chapter and lore card editors, as well as timeline event cards in both display and editing modes, either block-indenting all wrapped lines or indenting only the first paragraph when Typography → Apply to Cards is enabled; all card bodies now consistently use the paragraph-line architecture so each paragraph visually indents, wrapped continuation lines align to the left edge, and no indentation characters are persisted.

---

## 🔧 v3.9.8

### 新增功能

- **重要卡片星标与高亮**：伏笔、时间线事件、章节、任务和设定卡片均可标记为重要。重要卡片会显示金色星标与轮廓，设定悬浮预览中也会同步显示。
- **沉浸模式番茄钟提醒**：可在沉浸模式中启用番茄钟，并设置 20 至 180 分钟的提醒间隔。时间到达后会弹窗提醒并显示休息时长，可选择开启下一轮或在本次沉浸模式中不再提醒。
- **沉浸模式当前时间**：可在沉浸模式顶部数据栏显示精确到秒的当前时间。

### 功能优化

- **沉浸章节列表参考文档标记**：参考区当前打开的文档会在章节列表中显示混合浅黄色的主题色背景，并与主编辑区的选中状态独立同步；重新进入沉浸模式并恢复上次参考文档时也会自动显示。

### Bug 修复

- **多卷章节合并顺序**：合并多卷作品时现在会先按卷分组，再按工作台一致的顺序导出，避免各卷从相同章号开始时出现卷顺序颠倒或章节交错。
- **跨卷同名章节伏笔归属**：状态侧栏现在会按章节路径解析伏笔来源与回收位置，不再将一卷的记录误显示到另一卷的同名章节。

### English Changelog

#### New Features

- **Important Card Star & Highlight**: Foreshadowing, timeline event, chapter, task, and lore cards can now be marked as important. Important cards display a gold star and outline, including in lore hover previews.
- **Immersive Mode Pomodoro Reminder**: Enable Pomodoro reminders in immersive mode and choose an interval from 20 to 180 minutes. When time is up, the reminder shows elapsed break time and lets you start the next round or stop reminders for the current immersive session.
- **Immersive Mode Current Time**: Optionally show the current time, accurate to the second, in the immersive mode dashboard.

#### Enhancements

- **Immersive Chapter List Reference Marker**: The document currently open in the reference pane now uses a light-yellow-tinted accent background in the chapter list, independently of the main editor selection; the marker also appears automatically when re-entering immersive mode restores the previous reference document.

#### Bug Fixes

- **Multi-volume Chapter Merge Order**: Merged documents now group chapters by volume and follow the same deterministic order as the Workbench, preventing reversed or interleaved volumes when chapter numbering restarts in each volume.
- **Duplicate Chapter Foreshadowing Attribution**: The writing status sidebar now resolves foreshadowing source and recovery references by chapter path, preventing records from one volume from appearing on a same-named chapter in another volume.

---

## 🔧 v3.9.7

### 新增功能

- **繁体中文支持**：插件界面和生成的作品文件（如设定、伏笔等模板和标签）现已全面支持繁体中文（zh-TW）。感谢 [@ycc90123](https://github.com/ycc90123) 通过 [PR #29](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/29) 贡献繁体中文翻译。

### 功能优化

- **时间轴看板未关联侧栏折叠**：桌面端时间轴看板支持一键折叠右侧未关联章节侧栏，提供更开阔的时间瀑布流视野；折叠后在右侧边界保留半隐式展开按钮与章节归还拖拽槽，且状态在当前工作台生命周期内持续有效。

### Bug 修复

- **校对建议悬浮卡片视口防溢出**：统一校对建议卡片的最大高度平台策略（桌面端与平板 350px、手机端 240px）与纵向滚动；根据匹配文本周围的视口可用空间智能选择向上或向下展开，并在超长建议项或小屏视口下严格限制在屏幕可视范围内。
- **工作台新增章节目标分卷与编号推断**：修复多卷作品在各分卷独立从 1 编号或关闭智能排序时，工作台新增章节可能误选首卷或既有章节编号的问题；即使看板采用 Obsidian 默认排序，新增章节仍按中文或阿拉伯数字章节规则独立识别最新卷与卷内最后一章，并支持作品内嵌套子目录继承与空卷根目录回退。

### English Changelog

#### New Features

- **Traditional Chinese Support**: Full interface and generated file support (e.g., templates and tags for Lore, Foreshadowing, etc.) for Traditional Chinese (zh-TW). Thanks to [@ycc90123](https://github.com/ycc90123) for contributing the translation through [PR #29](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/29).

#### Enhancements

- **Timeline Board Sidebar Collapse**: Desktop Timeline Board now supports collapsing the right unscheduled-chapters sidebar for a wider timeline view; the collapsed state maintains a half-hidden edge expand button and chapter drop target, with state persisting across board rerenders during the view lifetime.

#### Bug Fixes

- **Proofreading Suggestion Popover Viewport Containment**: Aligned popover maximum-height platform policy (350px on desktop/tablet, 240px on phone) and added vertical scrolling for overflowing content; intelligently chooses upward vs downward expansion based on available viewport space around matched text while strictly containing the popover within viewport safe padding.
- **Workbench New Chapter Target Volume & Name Selection**: Fixed an issue in multi-volume works where New Chapter could target the first volume or propose already used chapter numbers when volumes restarted numbering at 1 or smart sorting was disabled; even when the board follows Obsidian's native ordering, chapter creation now independently resolves the latest volume and chapter through Chinese or Arabic numeric naming rules, while retaining nested-folder inheritance and book-root fallback.

---

## 🔧 v3.9.6

### 功能优化

- **时间线正倒序浏览与工作台联动**：时间线侧面板支持正序/倒序查看，切换后时间轴看板会即时同步节点顺序；倒序查看时暂停整节点拖拽排序，避免意外改动原时间线顺序。
- **写作历程状态字数快照**：变更章节状态时自动记录并展示当时章节字数，支持本地化数字格式与关键词过滤，历史记录保持向下兼容。
- **写作历程移动端排版**：统一移动端写作历程字号层级；手机竖屏下优先完整显示状态变化与字数，过长的章节文件名保持省略，桌面端排版不变。

### Bug 修复

- **打字机模式搜索定位**：修复 Obsidian 内置查找回车导航时视口被锁定无法跳转，以及高级搜索结果定位时的视口冻结与滚动闪烁问题。

### English Changelog

#### Enhancements

- **Timeline Viewing Order & Workbench Sync**: Added ascending/descending viewing to the Timeline side panel with immediate Timeline Board synchronization; whole-node drag sorting is paused in descending view to avoid unintended changes to the original timeline order.
- **Writing Journey Word Count Snapshots**: Automatically captures and displays chapter word count upon status change, with locale-aware number formatting and filter support, while maintaining backward compatibility for earlier records.
- **Writing Journey Mobile Layout**: Aligned the mobile font-size hierarchy and prioritizes complete status-change and word-count details in phone portrait view while truncating long chapter filenames; desktop layout remains unchanged.

#### Bug Fixes

- **Typewriter Mode Search Navigation**: Fixed an issue where pressing Enter in Obsidian's built-in Find could not navigate because the viewport was frozen, and resolved initial scroll conflict and flickering when jumping to Advanced Search results.

---

## 🔧 v3.9.5

### 新增功能

- **作品写作历程**：在《作品信息》文档中记录作品创建/导入、章节创建、重命名或移动、删除及状态变化，并在工作台中提供「写作历程」视图；采用与工作台一致的通栏列表视觉，支持正序/倒序切换、显示完整时间戳、关键词及日期时间过滤和章节跳转；旧作品仅从启用后的首次变化开始记录，不补写旧历史。
- **光标处拆分章节**：新增可绑定快捷键的拆分命令，按现有命名规则和章节模板创建下一章，将光标后的内容移至模板正文之后；短篇等无法自动生成下一章名称的文件可自行命名，遇到重名时也可另行命名并保留已有文件。

### 功能优化

- **工作台视图显示**：可在设置中自行勾选显示全章节、时间轴看板、设定看板、伏笔看板、任务看板和写作历程视图；为确保写作工作台为单一作品服务的准确性，移除了工作台的便签管理入口，全局便签统一通过侧面板列表管理。

### Bug 修复

- **实时字数提醒**：修复编辑前文时，下方字数里程碑标签随输入反复闪烁的问题。
- **设置面板稳定性**：修复修改设置触发面板刷新时的画面跳动与滚动位置延迟回跳。

### English Changelog

#### New Features

- **Writing Journey**: Records work creation/import, chapter creation, rename or move, deletion, and status changes in the Novel Info note, with a dedicated workbench view. Uses a full-width list matching Workbench visual language, full timestamps, ascending/descending order toggle, keyword and date/time search, and chapter navigation. Existing works start from their first new change without fabricated backfill.
- **Split Chapter at Cursor**: Added a hotkey-compatible command that creates the next chapter using existing naming rules and chapter templates, moves text after the cursor beneath the template body, and prompts for a name when automatic naming is unavailable or a file already exists.

#### Enhancements

- **Workbench View Visibility**: Choose which views appear in the workbench (All Chapters, Timeline Board, Lore Board, Foreshadowing Board, Task Board, Writing Journey). To keep the Writing Workbench accurately scoped to a single work, sticky note management has been removed from the workbench, and global sticky notes are now managed through the sidebar list.

#### Bug Fixes

- **Real-Time Word Count Markers**: Fixed milestone labels below the edit position repeatedly flickering while editing earlier text.
- **Settings Panel Stability**: Fixed visual jitter and delayed scroll jumping when rebuilding the settings tab.

---

## 🔧 v3.9.4

### 功能优化

- **校对忽略管理**：支持忽略单处建议或将词语加入白名单，并可在设置中查看、恢复或清空忽略记录。
- **编辑与关系图性能**：减少重复字数计算，并在关系图隐藏或关闭后暂停、释放相关资源。
- **普通编辑打字机快捷切换**：新增可绑定快捷键的打字机滚动开关，并立即应用到已打开的编辑器。
- **打字机滚动稳定性**：提升打字机滚动模式的稳定性。

### Bug 修复

- **护眼模式**：修复 Obsidian 新版本中护眼模式未生效的问题。
- **创作主页跳转**：修复已有工作台打开时，点击作品名未切换到工作台的问题。
- **工作台刷新**：关闭后取消待执行刷新，并在新内容就绪前保留当前看板。
- **选区字数提示**：修复深色模式下的对比度问题。
- **便签管理空状态**：修复提示挤在左侧卡片列的问题。
- **工作台按钮对齐**：统一各看板右上角操作按钮的位置。
- **限时任务刷新**：补全跨日自动结算，并让新增任务即时更新相关视图。

### English Changelog

#### Enhancements

- **Proofreading Ignore Management**: Ignore individual suggestions or whitelist words, with options to review, restore, or clear ignored records.
- **Editing and Graph Performance**: Reduced duplicate word counting and paused or released hidden relationship-graph resources.
- **Ordinary Editor Typewriter Shortcut**: Added a hotkey-compatible typewriter scrolling toggle that applies immediately to open editors.
- **Typewriter Scrolling Stability**: Improved typewriter scrolling stability.

#### Bug Fixes

- **Eye Care Mode**: Fixed eye-care mode not taking effect in newer Obsidian versions.
- **Homepage Navigation**: Fixed novel links failing to switch to an already-open Workbench.
- **Workbench Refresh**: Cancels queued refreshes after closing and keeps the current board visible until new content is ready.
- **Selection Word Count**: Fixed tooltip contrast in dark mode.
- **Sticky Note Empty State**: Fixed the hint being constrained to the left card column.
- **Workbench Button Alignment**: Aligned top-right actions consistently across boards.
- **Timed Task Refresh**: Added cross-day settlement and immediate updates after creating tasks.

---

## 🔧 v3.9.3

### 新增功能

- **普通编辑打字机滚动**：在“创作辅助”中新增默认关闭的普通编辑打字机设置，可独立控制居中偏移与未聚焦行透明度；进入沉浸模式后仅使用沉浸模式设置，两套配置互不影响。

### 功能优化

- **设定一览与悬浮便签渲染资源管理**：优化设定一览面板与悬浮便签在反复切换、编辑和刷新时的资源管理，减少重复渲染产生的资源累积，提升长时间写作与频繁交互下的界面流畅度。
- **时间轴与阅读视图性能优化**：优化时间轴看板章节关联解析，避免冗余匹配计算；精细化排版参数变更的响应机制，纯样式调整不再触发不必要的阅读视图重渲染，提升大文档与多章节切换时的响应速度。
- **沉浸模式进入性能**：进入沉浸模式时先一次完成面板布局，再逐步加载辅助视图；已打开的章节编辑器不再重复载入，减少面板反复缩放与集中加载造成的等待和卡顿。
- **专注活动识别**：编辑大纲、设定、参考文档或不计入字数的章节时，键盘输入现在也会立即恢复专注状态；字数、净增与写作历史仍只统计符合条件的章节。

### Bug 修复

- **沉浸模式长段落打字机定位**：修复长段落自动换行后，段尾编辑行可能被挤出编辑器底部、无法保持居中的问题；打字机滚动现在会跟随光标所在的实际视觉行。
- **打字机手动回看控制**：修复自动居中的平滑动画超过内部计时后，向上滚轮仍可能被残留动画拉回光标，以及光标未实际移动的选区更新提前恢复跟随的问题；手动滚动现在会立即取得并保持视口控制权。
- **沉浸模式辅助面板尺寸稳定性**：修复反复进入和退出沉浸模式时分屏节点残留固定像素尺寸与伸缩限制，导致顶部等辅助区域逐次变高的问题；采用原生百分比语义并彻底清理残留固定样式，且仅在实际拖动分隔条后保存尺寸。
- **时间轴事件卡片编辑滚动稳定性**：修复编辑超长事件描述时切换编辑态导致滚动容器重建、光标跟随跳动及内部出现双滚动条的问题；现在查看与编辑模式统一复用事件描述框自身作为唯一滚动容器，并在底部保留一行缓冲，改善末行自动换行时的可见性，同时保持卡片布局与滚动条位置稳定。
- **设定一览与便签编辑底部缓冲**：设定一览卡片、便签列表卡片与桌面悬浮便签在原生编辑区域底部补充约一行缓冲与滚动内边距，改善超长内容末行自动换行时的即时可见性，同时保持固定尺寸与独立滚动行为稳定。
- **工作台便签编辑稳定性**：修复在创作工作台的便签管理中编辑便签时，关联笔记自动保存或文件元数据刷新导致整个工作台重建并退出编辑态的问题；便签管理模式下忽略通用文件与元数据变动引发的看板重载，保持卡片编辑状态稳定。
- **便签编辑状态同步**：同一便签的编辑或预览状态现在会在工作台、便签列表、沉浸模式与桌面悬浮便签之间自动同步并持久化；退出后重新进入相应视图时仍会恢复上次状态。

### English Changelog

#### New Features

- **Typewriter Scrolling in Regular Editing**: Added a disabled-by-default typewriter option under Creative Assistance with independent center-offset and unfocused-line opacity controls; Immersive Mode continues to use only its own separate settings.

#### Enhancements

- **Lore Overview & Floating Note Resource Management**: Improved resource management across repeated switching, editing, and refreshing in Lore Overview and Floating Sticky Notes, reducing resource accumulation and keeping the interface smooth during long writing sessions.
- **Timeline & Reading View Performance**: Streamlined chapter-reference resolution on the Timeline Board to eliminate redundant processing; refined typography setting responses so pure style updates no longer trigger unnecessary reading-view re-renders, improving responsiveness when working with large documents and navigating chapters.
- **Immersive Mode Entry Performance**: Immersive Mode now establishes its panel layout before progressively loading auxiliary views, while keeping the already-open chapter editor instead of reloading it, reducing repeated panel resizing and delays caused by loading every view at once.
- **Focus Activity Detection**: Keyboard input now immediately restores focus activity while editing outlines, lore, references, or chapters excluded from word counts; word totals, session gains, and writing history remain limited to eligible chapters.

#### Bug Fixes

- **Typewriter Positioning in Long Paragraphs**: Fixed the active editing row near the end of a long wrapped paragraph being pushed below the editor viewport; typewriter scrolling now follows the caret's actual visual row.
- **Manual Review Control in Typewriter Mode**: Fixed upward wheel scrolling being pulled back toward the caret when a native smooth-centering animation outlived its internal timer, and prevented unchanged selection updates from prematurely resuming follow mode; manual scrolling now immediately takes and retains viewport control.
- **Stable Auxiliary Panel Sizes in Immersive Mode**: Fixed an issue where repeated entry into Immersive Mode left lingering fixed-pixel dimensions and flex constraints on split panes, causing auxiliary areas such as the top panel to progressively grow; panel sizing now uses native percentage dimensions with cleanup of fixed inline styles and persists only after an actual divider drag.
- **Timeline Event Card Editing Scroll Stability**: Fixed an issue where editing overlong event descriptions rebuilt the scroll container, caused caret jumpiness, or produced nested scrollbars when switching to edit mode; viewing and editing now share the description box itself as the sole scroll container, with one line of bottom breathing room to improve visibility as the final line wraps while preserving the card layout and scrollbar position.
- **Lore Card & Sticky Note Editing Bottom Buffer**: Added approximately one line of bottom buffer and scroll padding directly to the native editors in Lore Overview cards, sticky-note list cards, and desktop floating sticky notes, improving immediate visibility as an overlong final line wraps while keeping fixed dimensions and native scrolling stable.
- **Workbench Sticky Note Editing Stability**: Fixed an issue where editing a sticky note card in Writing Workbench Sticky Note Management prematurely exited edit mode to reading mode when linked note autosave or file metadata refreshed; generic file and metadata refresh events now bypass board reloads while in sticky mode to keep card editing uninterrupted.
- **Sticky Note Edit-State Sync**: A sticky note's edit or preview state now stays synchronized and persisted across Workbench, Sticky Note List, Immersive Mode, and desktop floating notes, and is restored when those views are reopened.

---

## 🔧 v3.9.2

### 功能优化
- **时间轴未关联章节排序**：时间轴看板的未关联章节面板新增正序/倒序切换，并与工作台全章节和章节一览保持一致的分卷显示顺序。
- **工作台作品切换顺序**：工作台的“切换作品”菜单现在与文件列表中的作品顺序保持一致。

### Bug修复
- **分卷排序与文件列表一致**：修复不同笔记库的历史拖拽顺序可能导致工作台分卷乱序的问题；符合智能规则的卷名始终按卷号排列，普通卷名继续遵循文件列表的手动拖拽顺序。
- **章节卡片摘要缩进**：修复“排版 → 应用至卡片正文”开启后，章节摘要编辑态的自动换行被整体缩进，以及首次输入时文字跳动的问题；显示、编辑与空摘要提示现在预留一致的段落首行缩进。
- **卡片编辑滚动与光标跟随体验**：修复设定卡片和时间轴事件卡片在行数超出容器时末行按回车新行不可见，以及编辑时滚动条向上跳动或难以滚动至末行的问题；视口位于底部时自动跟随新行，处于中间时稳定保持当前滚动位置。
- **沉浸模式手动回看稳定性**：修复启用打字机滚动后，使用滚轮、触控板、滚动条或触摸滑动回看前文时，视口偶尔自动跳回光标的问题；手动浏览期间保持当前位置，并在下一次输入或移动光标时恢复跟随。

### English Changelog

#### Enhancements
- **Timeline Unassociated Chapter Ordering**: Added an ascending/descending toggle to the Timeline Board's Unassociated Chapters panel, keeping its volume order consistent with Workbench All Chapters and Chapter Overview.
- **Workbench Novel Switcher Ordering**: The Workbench novel switcher now follows the order of novels shown in File Explorer.

#### Bug Fixes
- **Volume Ordering Consistency**: Fixed historical drag-order data causing volume folders to appear out of order across vaults. Smart-recognized volume names now always follow their volume numbers, while ordinary volume names continue to respect File Explorer drag order.
- **Chapter Card Synopsis Indentation**: Fixed wrapped lines being block-indented and text shifting on first input when Typography → Apply to Cards is enabled. Display, editing, and the empty-synopsis hint now reserve the same per-paragraph first-line indent.
- **Card Editing Scroll & Caret Follow Stability**: Fixed an issue in lore cards and timeline event cards where pressing Enter at the final line hid the new line when content exceeded the container, and scrollbars jumped upward or could not smoothly follow to the end during editing; the viewport now follows the new line when at the bottom and stably preserves scroll position when editing in the middle.
- **Immersive Manual Review Stability**: Fixed the viewport occasionally jumping back to the caret while reviewing earlier text with the mouse wheel, trackpad, scrollbar, or touch gestures when Typewriter Scrolling is enabled. Manual review now preserves its position until the next edit or caret move resumes following.

---

## 🔧 v3.9.1

### Bug修复
- **同名章节伏笔与时间线隔离**：修复同一作品不同分卷存在同名章节时，伏笔徽标串章、跳转错位以及时间线看板关联混用的问题，确保各卷同名章节的伏笔记录与时间线事件精准对应。
- **章节智能排序与主页置顶自愈**：修复移动端与平板端在侧边栏异步加载、折叠展开或界面布局变化时章节智能排序可能偶发失效的问题，支持在文件列表就绪后自动恢复排序与置顶。
- **时间轴看板滚动稳定性**：修复编辑长事件描述时输入与聚焦导致内部滚动跳顶的问题，并保证在视图刷新与并发重载时时间轴看板与未关联侧边栏的滚动位置稳定保留。
- **校对标记兼容性**：修复错词与近义词下划线在部分 Obsidian 版本中的 CSS 兼容性警告，并将官方 CSS 兼容性检查加入本地验证。
- **时间线与章节同步**：在侧面板、时间轴看板或时间线 Markdown 修改节点名称和关联章节后，章节 timeline 属性会自动同步，多作品同时编辑不会互相影响。
- **文件列表字数清理**：修复插件卸载或关闭字数显示后，重新展开折叠目录时残留字数标签再次出现的问题。

### English Changelog

#### Bug Fixes
- **Duplicate Chapter Isolation for Foreshadowing & Timeline**: Fixed an issue where duplicate chapter names across different volumes in the same work caused foreshadowing badges, jumps, and timeline board events to cross-link incorrectly, ensuring entries and interactions are strictly isolated to the exact chapter file.
- **Smart Chapter Sorting & Homepage Pin Recovery**: Fixed an intermittent issue on mobile and tablet devices where smart chapter sorting could be lost when the sidebar loads asynchronously or layout changes occur, ensuring sorting and pinning automatically self-heal once the file explorer is ready.
- **Timeline Board Scroll Stability**: Fixed an issue where focusing or typing in long event descriptions caused the description container to jump to the top, and ensured timeline waterfall and sidebar scroll positions are reliably preserved during board reloads.
- **Proofreading Marker Compatibility**: Fixed CSS compatibility warnings for typo and synonym underlines in some Obsidian versions and added the official CSS compatibility check to local validation.
- **Timeline & Chapter Synchronization**: When modifying event node names or linked chapters in the side panel, timeline board, or timeline Markdown file, chapter timeline attributes now synchronize automatically, and editing multiple works simultaneously will not affect each other.
- **File Explorer Word Count**: Fixed an issue where lingering word count badges could reappear when expanding previously collapsed folders after the plugin was unloaded or word count display was disabled.

---

## ✨ v3.9.0

### 新增校对系统
- **独立设置入口**：在“排版”右侧提供单独的“校对”设置导航，集中管理校对功能与词典。
- **全局作用域**：启用校对后默认应用于工作区内所有 Markdown 文档；开启“启用全局生效”后扩展至当前笔记库内所有 Markdown 文档。校对词典始终排除。
- **本地内联校对**：在编辑器可视区域检测错词、敏感词和近义词，以不同下划线样式展示，可自行决定是否选择建议替换当前一处文本。
- **按需下载校对词库**：基础错词库与“的/地/得”规则词典支持在设置中按需手动下载与更新，正文内容不上传，无自动联网。首次未下载时保持未下载状态，下载后可手动开启检查。
- **自定义词典**：选中文字后可通过右键菜单（桌面端）或“标注为词库”编辑器命令（支持配置到移动端工具栏）标注为错词、近义词或敏感词，直接写入工作区词典，也可自行编辑文件添加。
- **实验性“的/地/得”语法提示**：涵盖“的→地、得→地、的→得、地→得、地→的、得→的”六向语法误用检查，优化动作结构与单字名词的局部上下文和复合词边界判定，固定补语与“地+程度补语”高置信提示，“的+普通程度词/形容词”严格静默以消除歧义误报；实验性功能存在误报，默认关闭。
- **文本语言标点建议**：根据标点附近的正文语言提示中文全角或英文半角写法，同时检查成对符号是否正确出现，默认关闭。
- **社区词库贡献**：基础错词与“的/地/得”分类词项均提供独立 Markdown 贡献模板、自动校验和候选 JSON，正文不会被自动收集或上传。

### 功能优化
- **便签列表阅读卡片与单卡片编辑**：侧边栏、工作台与沉浸模式中的便签默认以阅读卡片展示，可单独切换当前卡片的编辑与阅读状态；关联文档的便签可从源文件手动同步最新内容，新建便签则直接进入编辑模式。
- **自定义章节规则与下一章创建**：多个规则同时匹配时优先采用编号结构更完整的规则，即使专用规则位于默认规则下方也能正确识别；创建下一章时会按规则保留任意单位及原标题前的分隔占位。
- **设定卡片标题显示**：设定卡片空间不足时优先完整显示正名；存在多个别名时仅展示能够完整容纳的徽章，并以 `+n` 汇总其余别名，只有一个超长别名时则在徽章内省略显示。
- **卡片正文首行缩进与软回车阅读兼容**：在“排版 → 作用域设置”中新增“应用至卡片正文”选项，开启后为便签、设定卡片（含悬浮预览）、章节卡片与时间线事件卡片的显示和编辑内容应用缩进；在开启“阅读模式兼容”时，卡片内 Markdown 软换行（`<br>`）后续行同步支持首行缩进，且不影响字号与其他排版参数。
- **排版作用域加强**：排版开启“全局应用”后可作用于当前库内所有普通文档，功能文档与卡片正文仍保持独立控制。
- **统一便签管理与字号**：工作台便签管理与便签列表复用同一套卡片布局、动态尺寸、自动换列、段落编辑和刷新逻辑；悬浮便签与各便签列表的正文及标题统一由“创作辅助”中的便签字号设置集中控制。
- **章节与设定一览搜索与章节排序**：侧边栏章节一览与设定一览面板顶部新增关键词搜索过滤功能；工作台全章节视图与侧边栏章节一览新增章节正序/倒序显示切换，并确保分卷作品反复切换排序后仍保持正确卷序。
- **沉浸模式面板间距**：缩小沉浸模式辅助面板顶部留白，同时保留正文编辑区原有的舒展间距。
- **历史数据备份**：桌面端可在“数据输出”中单独导出和恢复每日字数、专注与摸鱼统计，方便重装时只保留写作历史；恢复前会明确提示覆盖当前历史数据。
- **官方兼容性提升**：为符合 Obsidian 官方数据存储要求并支持 Obsidian Sync，历史写作统计、专注数据与便签现随插件设置统一保存在 `data.json`；升级时会自动迁移旧独立数据文件，并将原文件保留为备份。本地缓存与校对词典仍保持独立。
- **设定图谱视觉**：聚焦关系线的流光默认跟随实际关系线颜色，并恢复主角节点原有的鲜明主题红色效果；两者仍支持通过 CSS 代码片段覆盖。
- **工作台设定图谱**：双击词条分屏打开设定文件后，嵌入图谱会自动适配收缩后的容器尺寸并保持以主角为视觉中心。

### English Changelog

#### New Features
- **Proofreading**:
  - **Dedicated Settings Entry**: Adds a separate Proofreading settings tab to the right of Typography to centrally manage proofreading features and dictionaries.
  - **Global Scope**: Once enabled, proofreading applies to every Markdown file in configured workspaces. Turning on “Enable Vault-wide Proofreading” extends it to every Markdown file in the current vault. Dictionary folders are always excluded.
  - **Local Inline Proofreading**: Detects typos, sensitive words, and synonyms in the editor's visible area with distinct underline styles, letting users decide whether to replace the current occurrence with a suggestion.
  - **On-Demand Proofreading Dictionaries**: Basic typo and "De/Di/De" rule dictionaries can be manually downloaded and updated on demand in Settings, with no document upload and no automatic networking. Dictionaries remain in a not-downloaded state initially, and checking can be enabled manually after downloading.
  - **Custom Dictionaries**: Selected text can be marked as a typo, synonym, or sensitive word via the context menu (desktop) or the "Annotate to Dictionary" editor command (configurable in the mobile toolbar) and written directly to workspace dictionaries, or added by editing the files manually.
  - **Experimental "De/Di/De" Grammar Hints**: Covers 6-direction grammar misuse checks across 的→地, 得→地, 的→得, 地→得, 地→的, and 得→的, with enhanced local context and compound-word boundary handling for action verbs and single-character nouns; offers high-confidence suggestions for fixed complements and "地 + degree complements" while keeping "的 + general degree words/adjectives" strictly silent to eliminate false positives; experimental feature with potential false positives, disabled by default.
  - **Text-Language Punctuation Suggestions**: Suggests Chinese full-width or English half-width punctuation based on nearby text language and checks whether paired symbols appear correctly; disabled by default.
  - **Community Dictionary Contributions**: Basic typos and categorized De/Di/De terms now have dedicated Markdown templates, automated validation, and candidate JSON artifacts, without automatic manuscript collection or upload.

#### Enhancements
- **Sticky Note List Reading Cards & Per-Card Edit Toggle**: Existing notes across side-panel, workbench, and immersive lists now render as reading cards by default and can switch individually between reading and editing; file-backed notes can manually sync the latest source content, while newly created notes start in edit mode.
- **Custom Chapter Rules & Next-Chapter Creation**: When multiple rules match, the rule covering the most complete numbering structure now takes precedence, so specialized rules still work below default rules. Creating the next chapter preserves any rule-defined unit and the separator placeholder before the original title.
- **Lore Card Title Display**: Lore cards now prioritize the full canonical name. Multiple aliases use only complete badges and summarize the rest with `+n`, while a single overlong alias is truncated within its badge.
- **Card Typography Indent & Soft-Break Compatibility**: Added “Apply to Cards” under Typography → Scope Settings to apply indentation to displayed and edited content across sticky notes, lore cards (including hover previews), chapter cards, and timeline event cards; when Reading compatibility is enabled, soft line breaks (`<br>`) in cards also receive first-line indentation without affecting other typography styles.
- **Expanded Typography Scope**: Turning on “Apply Across Vault” applies typography to all ordinary documents in the current vault, while functional documents and card content remain independently controlled.
- **Unified Sticky Note Management & Font Size**: Workbench sticky-note management now reuses the same card layout, responsive sizing, automatic column reflow, paragraph editor, and refresh path as sticky-note lists. Body text and headings across floating notes and all note lists share the font-size setting under Creative Assistance.
- **Chapter & Lore Overview Search and Chapter Ordering**: Added keyword search filtering to the top of Chapter Overview and Lore Overview side panels, added an ascending/descending chapter display-order toggle to Workbench All Chapters and Chapter Overview, and kept volume ordering stable after repeated direction changes.
- **Immersive Panel Spacing**: Reduced excess top spacing in Immersive Mode auxiliary panels while retaining the roomier spacing of the main editor.
- **History Data Backup**: Desktop users can export and restore daily word counts, focus time, and slack time separately from Data Output, making it possible to preserve writing history without restoring plugin settings. A confirmation is shown before current history is replaced.
- **Improved Official Compatibility**: To follow Obsidian's official data-storage requirements and support Obsidian Sync, writing history, focus statistics, and sticky notes are now stored with plugin settings in `data.json`. Existing standalone data files are migrated automatically during upgrade and retained as backups, while local caches and proofreading dictionaries remain separate.
- **Lore Graph Visuals**: Focused-edge pulses now follow the actual relationship line color, and protagonist nodes regain their original vivid theme red; both remain customizable through CSS snippets.
- **Workbench Lore Graph**: Opening lore files in a split pane via double-click now automatically adapts the embedded graph to the reduced container size while staying visually centered on the protagonist.

---

## 🔧 v3.8.6

### 功能优化
- **性能与稳定性**：减少大型仓库、频繁保存和长章节跳转时的等待，并提升主页、设定预览、多窗口交互和插件启动的稳定性。
- **界面细节优化**：统一工作台全章节视图与设定、任务等看板的卡片间距。
- **设定图谱样式**：独立设定图谱和工作台全量图谱支持应用 CSS 代码片段并及时刷新，可自定义节点、连线、流光和曲线间距，以及切换关系端点的空心环、实心点、箭头或隐藏样式。

### English Changelog

#### Enhancements
- **Performance and Stability**: Reduced delays in large vaults, during frequent saves, and when navigating long chapters, while improving reliability across the Homepage, lore previews, multi-window interactions, and plugin startup.
- **UI Refinements**: Unified card spacing between Workbench Full Chapter View and lore, task, and other boards.
- **Lore Graph Styles**: Added CSS snippet support with timely refreshes to both standalone and Workbench Full Lore Graphs, including controls for nodes, lines, pulses, curve spacing, and ring, dot, arrow, or hidden endpoint markers.

---

## 🔧 v3.8.5

### 功能优化

- **新增设定一览侧面板**：支持以侧面板形式查看设定卡片，支持分类折叠、就地编辑与精准跳转，可在沉浸模式槽位中配置使用。
- **章节一览支持分卷分组**：侧边栏章节一览面板接入分卷分类，支持分卷折叠与章节统计。
- **支持章节排除字数统计**：章节右键支持一键标记“不计字数”，方便排除大纲与草稿，同时支持在写作台显示。
- **优化设定关系双链生成**：右键或命令新建设定并关联已有设定时，若关联目标处于同一设定分类文件下，自动生成精简的同文档标题双链（`[[#标题]]`），避免附带冗余的文件名前缀。
- **设定文件夹支持多级目录与单文件词条**：自动识别设定子文件夹，当不存在“## 二级标题”时会读取文件名作为设定词条。
- **伏笔与时间线卡片标题直达条目**：伏笔侧面板、伏笔看板、时间线侧面板及时间线看板支持点击卡片标题直接跳转至对应伏笔或时间线文件的具体条目位置并高亮定位。
- **优化文件打开与分屏跳转体验**：在工作台打开章节/设定/时间线/伏笔等文档时，优先开启分屏新窗口并会自动跳过锁定文件；如果当前存在未锁定的分屏窗口，则自动复用；在侧面板打开章节时，自动复用已有章节文件，开启功能性文件则会自动创建新窗口，方便对照修改。
- **优化部分UI样式**：统一伏笔看板与侧面板中出处标签、章节链接与引用框的视觉样式；优化设定图谱关系连线和端点样式，用渐变色和流光显示关系指向，视觉更加直观。

### Bug修复
- 修复多分屏状态下进入沉浸模式的排版异常问题。
- 修复限时任务到期且进度为 0 时未能自动结算为“未完成”的问题。
- 修复创作主页未自动刷新过期任务状态的问题。

### English Changelog

#### Enhancements
- **New Lore Overview Side Panel**: Added a dedicated side panel for lore cards supporting category folding, in-place editing, and precise jump navigation, configurable in Immersive Mode slot positions.
- **Volume Grouping in Chapter Overview**: Chapter Overview side panel now supports volume categorization with collapsible volume headers and chapter counts.
- **Exclude Chapters from Word Count**: Support right-clicking chapters to mark them as "Exclude from Word Count" to omit outlines and drafts from statistics, with indicator badges displayed on Workbench cards.
- **Optimized Lore Relation Wikilink Generation**: When creating new lore entries with relations pointing to entries in the same lore file via context menu or command, automatically formats concise internal heading links (`[[#Heading]]`) without redundant file prefixes.
- **Nested Subdirectories & Single-File Lore Notes**: Automatically detects nested lore subfolders; when no "## Heading 2" exists in a file, uses the filename as the lore entry.
- **Click-to-Locate Title Navigation for Foreshadowing & Timeline**: Clicking card/node titles in Foreshadowing side panel, Foreshadowing board, Timeline side panel, or Timeline board now directly opens and highlights the exact entry location in the corresponding markdown file.
- **Optimized File Opening & Split Pane Navigation**: Opening chapters, lore, timeline, or foreshadowing files from the Workbench now prefers opening in a split pane while automatically skipping locked (pinned) tabs, or reusing existing unpinned split editors. When opening chapters from side panels, stably reuses existing chapter editors; opening metadata/outline files automatically opens in a new split pane for side-by-side reference and editing.
- **UI Styling Refinements**: Unified the visual styling of source tags, chapter links, and quote boxes between the Foreshadowing board and side panel; refined relation graph lines and endpoint styles with flow-direction gradients and animated light beams for clearer visual hierarchy.

#### Bug Fixes
- Fixed layout glitch when entering Immersive Mode with multiple active split panes.
- Fixed an issue where expired timed tasks with zero word progress failed to automatically resolve as "Incomplete".
- Fixed an issue where the Homepage did not automatically refresh expired task statuses.

## 🔧 v3.8.4

### Bug修复
- 修复了沉浸模式下聚焦参考文档并使用高级搜索时，点击搜索结果可能强行跳回主编辑器界面而无法在参考文档面板内打开的问题。
- 修复了在未开启严格章节模式时，非显式“第X章”命名的正文文档无法计入今日目标、文件夹字数及创作主页总字数统计的问题。

### 功能优化
- 完善了用户指南中关于工作区设置与设定速查/写作台联动关系的常见问题解答。

### English Changelog

#### Bug Fixes
- Fixed an issue where searching from a focused reference document in Immersive Mode could incorrectly switch back to the main editor panel instead of opening the result within the reference document.
- Fixed an issue where regular manuscript documents without strict chapter numbering failed to be counted in Daily Goal, folder word counts, and Homepage statistics when Strict Chapter Mode was disabled.

#### Enhancements
- Improved User Guide FAQ with clear instructions on Workspace Folder configuration and Lore Lookup detection.

## 🔧 v3.8.3

### Bug修复
- 修复了在移动端等场景下文件浏览器重新加载时，智能章节排序可能偶尔失效的问题。
- 修复了电脑端悬浮便签切换到编辑模式后，内容一片空白且无法编辑的问题。
- 修复了桌面端工作台固定栏与视图顶边之间留有缝隙、滚动时会露出部分卡片的问题。

### 功能优化
- 优化了设定文件的读取方式，新增“重建设定缓存”快捷命令，支持手动触发全量重建设定条目与章节设定引用统计，并实时刷新编辑器高亮、工作台与关系图谱视图。
- 优化了便签列表中便签卡片的显示宽度，并在移动端强制单列显示。
- 解除了高级搜索面板的单文件超10条匹配自动隐藏的限制，会显示所有搜索结果。
- 优化了全局精准跳转引擎的表现：现在会精准定位并高亮指定内容，不再高亮整行或整段。
- 优化了高级搜索和排版调节面板的显示位置，不再遮挡正文。
- 完善了用户指南和常见问题。

### English Changelog

#### Bug Fixes
- Fixed an intermittent issue where smart chapter sorting could be lost when the file explorer view is destroyed and recreated, particularly on mobile devices.
- Fixed an issue where desktop floating sticky notes became blank and uneditable after switching to edit mode.
- Fixed an issue where a small gap between the desktop workbench sticky bar and the top edge revealed scrolled cards.

#### Enhancements
- Optimized lore note parsing and added "Rebuild Lore Cache" command to manually rebuild lore entries and chapter lore reference stats, refreshing editor highlights, workbench, and relation graph views in real time.
- Improved sticky note list card layout width, enforcing single-column display on mobile devices.
- Removed the 10-match limit per file in Advanced Search modal to display all search results.
- Optimized the unified precise jump engine: now accurately locates and highlights specific target content rather than highlighting entire lines or paragraphs.
- Optimized the display position and size of Advanced Search and Quick Typography adjustment modals to avoid blocking note content.
- Improved the User Guide and FAQ.

## 🔧 v3.8.2

### Bug修复
- 修复了外部导入、系统文件管理器增删文件或整理章节时会误改每日写作字数的问题；现在文件增删只刷新章节总字数，写作数据仅记录在 Obsidian 编辑器中对章节正文产生的字数增减。
- 修复了沉浸模式和侧面板中的便签列表在临界尺寸下可能反复缩放并跳屏的问题。
- 修复了移动端写作实时状态面板会在字数任务中误显示“完成”按钮的问题，现在该按钮仅在事件任务中显示。
- 修复了全章节视图和时间轴看板未关联章节中的卷分类无法隐藏章节卡片的问题，现在点击卷标题可以正常折叠和展开。
- 修复了时间轴看板事件描述编辑时滚动条样式与查看态不一致的问题，现在查看和编辑统一使用事件描述容器的滚动条；同时统一了“添加到时间线”面板标题与其他模态面板的样式。

### 功能优化
- 优化了部分 UI 效果，界面更直观。
- “重置今日写作统计数据”命令升级为操作面板，可选择清空全部数据、仅清空字数并保留专注计时，或将今日字数修正为指定整数。
- 工作台全章节视图新增“合并章节”按钮，位于作品状态按钮左侧，可直接合并当前作品目录内的全部章节。
- 沉浸模式下使用高级搜索时，搜索结果会回到最近聚焦的区域；聚焦参考文档后可直接在参考文档中跳转。
- 排版设置新增可选的“自定义正文大小”；开启后实时预览、阅读视图和章节合并预览会同步调整，且不改变界面字体，关闭时则继续支持 Obsidian 原生 Ctrl + 滚轮缩放；命令面板新增增大/减小正文字体的快捷命令，方便绑定快捷键。
- 重整样式模块归属并集中维护手机端响应式覆盖，降低样式膨胀和跨面板覆盖对后续维护的影响。

### English Changelog

#### Bug Fixes
- Fixed stage-recovery records in the foreshadowing side panel failing to jump from the recovered quote to chapters inside nested folders. The side panel now uses the same chapter resolution rule as the foreshadowing board.
- Fixed tasks from another work remaining or being updated in the live writing status panel. Task loading, progress, and completion are now scoped to their work, and switching to a work without an active task hides the previous task.
- Fixed external imports, file-manager changes, and chapter reorganization incorrectly changing daily writing words. File creation and deletion now refresh only chapter totals, while writing data records chapter text changes made in the Obsidian editor.
- Fixed an issue where sticky note lists in Immersive Mode and side panels could repeatedly resize and jump at certain boundary dimensions.
- Fixed the mobile live writing status panel showing a Complete button for word-count tasks; the button now appears only for event tasks.
- Fixed volume groups in the all-chapters view and the timeline board's unscheduled-chapters area so their chapter cards now collapse and expand when the volume header is clicked.
- Fixed the timeline event description editor using a different scrollbar from view mode; viewing and editing now share the event description container's scrollbar, and the Add to Timeline panel title matches the other modal headings.

#### Improvements
- Improved several UI details for a clearer, more intuitive interface.
- Upgraded the Reset Today Writing Stats command to offer three actions: clear all data, clear only words while preserving focus timing, or correct today's words to a specified integer.
- Added a “Merge Chapters” button to the Workbench all-chapters view, placed to the left of the novel status button, to merge all chapters in the current novel folder directly.
- Advanced Search in Immersive Mode now returns results to the most recently focused area, so results can jump inside the reference document when it has focus.
- Added optional Custom Body Text Size shared by Live Preview, Reading Mode, and Chapter Merge Preview without changing interface fonts; when disabled, Obsidian's native Ctrl + mouse-wheel zoom remains available. The Command Palette also provides increase/decrease body-font commands for keyboard shortcuts.
- Reorganized CSS ownership by feature and kept mobile responsive overrides in one maintained entry point, reducing cross-panel style drift and maintenance overhead.

---

## 🔧 v3.8.1

### Bug修复
- 修复了使用第三方插件或CSS代码片段修改行宽后会影响创作主页布局的BUG。
- 修复了点击写作实时状态面板中的伏笔跳转、专注计时、章节状态和数据入口时，侧面板抢焦点导致首次点击失效以及章节目标字数短暂变化的问题。
- 修复了工作台新增章节或自动创建下一章时会错误继承上一章标题的问题，现在使用“01 标题”格式时会正确生成不带旧标题的下一章编号。

### 功能优化

- 使用沉浸模式打开非作品文档（不存在锚点文件比如“作品信息.md”的目录）时，现在也支持渲染文件列表，方便更宽泛地使用沉浸模式。
- 工作台新增章节时，如果作品存在包含章节的卷目录，默认创建到最新卷目录中，并按该卷的章节计算下一章名称。
- 导入作品现在可以根据默认或自定义章节命名规则识别 Markdown 与纯文本中的卷章结构，并将章节正确整理到对应的卷目录中。
- 新增“打开便签列表”命令，可在侧面板加载现有便签列表并支持移动端。
- 便签列表文本大小设置现在位于创作辅助的悬浮便签设置中并支持移动端；沉浸模式下的便签列表会根据区域大小智能排布正方形卡片，空间不足时沿对应方向滚动。

### English Changelog

#### Bug Fixes
- Fixed a bug where modifying line width via third-party plugins or CSS snippets could affect the Writing Homepage layout.
- Fixed an issue where clicking foreshadowing jumps, focus timing, chapter status, or data actions in the live writing status panel could lose the first click and temporarily change the chapter goal after the side panel took focus.
- Fixed an issue where adding a chapter from the Workbench or using Create Next Chapter could incorrectly carry over the previous title; formats such as “01 Title” now generate the next chapter without the old title.

#### Improvements
- Immersive Mode now also renders a Markdown file list when opened on a non-novel document directory without marker files such as “作品信息.md”, making it useful in more locations.
- New chapters created from the Workbench now default to the latest volume folder when the novel contains volume folders with chapters, using that volume to determine the next chapter name.
- Novel imports now recognize volume and chapter structures in Markdown and plain-text files using the default or custom chapter naming rules, and organize chapters into the correct volume folders.
- Added an “Open Sticky Note List” command to load the existing sticky note list in a side panel, with mobile support.
- The sticky note list text-size setting is now available under Floating Notes on mobile as well; immersive note lists intelligently arrange square cards and scroll in the appropriate direction when space is limited.

---

## ✨ v3.8.0

### 新增独立排版系统
- **独立开关与设置选项卡**：在设置中新增“排版”选项卡，支持首行缩进、行宽、行高、段间距、字间距、两端对齐等样式自定义，统一管理开关并支持作用于哪些文档（章节、非章节、功能细分）。
- **排版一致性**：设置好的排版同时作用于实时预览（编辑）视图、阅读视图及章节合并导出预览视图，保持视觉统一。
- **快捷调节悬浮窗口**：支持在命令面板随时唤醒 `WebNovel Assistant: 快速调节排版`，通过滑块悬浮窗毫秒级实时微调预览排版效果。

### 章节合并功能升级
- **合并预览及修订**：在进行章节合并时，支持预览及选词修订功能，提供三栏式视图，修订内容支持应用到原文件。
- **合并时可选标题**：导出时可选择是否添加章节文档标题，支持无标题纯净正文合并。
- **移动端瀑布流预览**：移动端提供单栏极简单行正文瀑布流预览视图。

### 功能优化
- **设定看板卡片模式tab栏**：当存在多个设定文件时，在设定看板卡片模式下增加tab栏，支持快速切换浏览不同设定（感谢社区贡献者 **@tyf2018** 提交的 [PR #16](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/16)）
- **伏笔标签同步筛选**：在侧面板中选择伏笔标签进行筛选，工作台的伏笔看板会实时同步联动展示对应的伏笔卡片。
- **作品导入模版补全**：导入作品时生成的作品信息文档自动补全作品状态、简介、角色、题材、字数目标与立项日期等基础信息。
- **设定图谱**：类型为主角的设定节点在图谱中将默认以鲜艳的红色彩度呈现，并锁定为视觉中心。
- **UI展示优化**：优化了非常多UI的显示效果，尤其是手机端，具体我也忘记了，反正很多。

### bug修复
- 修复了退出沉浸模式后迅速关闭Obsidian/反复重新进入沉浸模式 ，沉浸模式布局有概率侵入普通模式的BUG。
- 修复了写作工作台英文模式下标题异常的BUG。
- 修复了切换到非工作区或非章节文档时偶尔会显示章节字数目标的BUG。
- 修复了如果在开启工作区和严格章节模式之前先开启创作主页，主页总字数会包含所有文档的BUG。
- 修复了沉浸模式下按下esc会触发原生退出DOM全屏，导致UI显示出现问题的BUG。
- 修复了沉浸模式下每次重新进入时布局会产生轻微偏移的BUG。
- 修复了设定图谱内容“自动提及”功能无法关联到设定别名的BUG。

### English Changelog

#### New Typography System
- **Master Toggle & Dedicated Tab**: Added a "Typography" tab in settings supporting custom styles for first-line indent, line width, line height, paragraph spacing, letter spacing, and text justification, with granular document scope controls (chapters, non-chapters, functional documents).
- **Typography Consistency**: Applied typography settings consistently across Live Preview (Editing) Mode, Reading Mode, and Chapter Merge Export Preview for a unified visual experience.
- **Quick Adjustment Floating Modal**: Trigger `WebNovel Assistant: Quick Typography Adjustment` via the Command Palette to fine-tune typography settings in real-time using smooth sliders.

#### Chapter Merge Upgrade
- **Merge Preview & Revision**: Supports continuous manuscript preview and text selection revision in a 3-pane view, with options to apply revisions back to source files.
- **Optional Document Titles**: Choose whether to include chapter titles during export, supporting clean title-free manuscript concatenation.
- **Mobile Stream Preview**: Provides a streamlined single-pane continuous stream preview for mobile devices (phones and tablets).

#### Improvements
- **Lore Board Card View Tabs**: Added a tab bar when multiple lore files exist in card view for quick switching (Thanks to community contributor **@tyf2018** for [PR #16](https://github.com/HatanoChihiro/webnovel-assistant/pull/16)).
- **Foreshadowing Tag Filter Sync**: Filtering foreshadowing tags in the side panel now instantly syncs and displays matching cards on the Workbench Foreshadowing Board.
- **Novel Import Template Completion**: When importing a novel, the generated Novel Info file now auto-populates status, blurb, characters, genre, word count targets, and creation date.
- **Lore Graph Protagonist Highlight**: Protagonist lore nodes now default to a vibrant red hue and anchor to the visual center of relation graphs.
- **UI Display Optimizations**: Enhanced various UI display effects and layout alignments.

#### Bug Fixes
- Fixed an issue where rapidly closing Obsidian after exiting Immersive Mode could cause the immersive layout to intrude into Normal Mode upon restart.
- Fixed abnormal title displays in English mode on the Writing Workbench.
- Fixed an issue where the chapter word count target was occasionally displayed when switching to non-workspace or non-chapter documents.
- Fixed a bug where opening the Creative Homepage before enabling Workspace and Strict Chapter Mode caused the total word count to include all vault documents.
- Fixed a bug where pressing Esc in Immersive Mode triggered native DOM fullscreen exit, causing UI display issues.
- Fixed a bug where the layout shifted slightly upon re-entering Immersive Mode.
- Fixed a bug where the Lore Graph "Auto-Link Mentions" feature failed to associate lore aliases.

---

## ✨ v3.7.0

### 写作工作台【伏笔看板】与阶段回收
- **工作台全新【伏笔看板】**：工作台新增【伏笔看板】视图，按 `待回收`（含未回收与阶段推进）、`已回收`、`已废弃` 三大分类归组，支持关键词搜索过滤与分类折叠。
- **伏笔阶段性回收**：支持记录伏笔在故事推进中的多次阶段进展（`[阶段]`）与最终彻底回收（`[回收]`），贴合长篇小说中伏笔逐步揭晓的创作规律。
- **全站通用智能高亮跳转引擎**：重构并统一了伏笔看板、伏笔侧边栏、实时状态面板、时间线、设定看板及关系图谱的点击跳转定位机制。自动复用已有打开窗口，采用忽略大小写与空白的正则模糊匹配，精准定位目标行并触发行背景闪烁高亮。
- **看板视觉与布局优化**：精细对齐了全工作台各类看板的卡片边距与标头排版，带来更加紧凑精致的视觉体验。

### 支持导入外部作品

- 在主页作品卡片区以及文件夹右键菜单新增“导入作品”功能。
- 依据自定义章节命名规则智能识别、切分并批量生成 Markdown 章节文档。
- 支持.txt及.md文件，如果原作品是word并想保留格式，建议使用pandoc转换为md文档再导入

### 功能优化和BUG修复

- 优化章节模板功能，支持在设置中配置多个模板文件；配置多个模板时，创建下一章或工作台新增章节跳出弹窗选择模板，选择“不使用模板”或取消弹窗默认创建空白文档；单个模板时默认套用，无需弹窗
- 优化自动创建下一章和工作台新增章节的功能，自动匹配自定义章节规则
- 优化设置的相关功能，支持使用文件选择器进行文件夹或文件设置
- 优化了事件任务卡片在写作实时状态面板上的呈现形式
- 底层核心性能优化及相关 API 安全合规性整改


### English Changelog

#### Foreshadowing Board & Multi-Stage Resolution
- **Workbench Foreshadowing Board**: Added a dedicated Foreshadowing Board tab in Workbench with 3 categories (*Pending/Stage*, *Resolved*, and *Deprecated*), featuring real-time search filtering and collapsible sections.
- **Multi-Stage Resolution**: Track plot foreshadowing through progressive stages (`[Stage]`) until final resolution (`[Resolved]`), matching the organic flow of long-form storytelling.
- **Unified Smart Location & Highlight Engine**: Unified jump-and-highlight logic across Foreshadowing Board, Sidebar Views, Status View, Timeline, Lore Board, and Relation Graph. Automatically reuses open leaves, matches quotes via case-insensitive regex, and triggers line background flash animations.
- **Polished Board Visuals**: Refined margins, left-accent borders, and header typography across all board views for a seamless writing environment.

#### Import External Works
- Added "Import Novel" feature to the homepage work cards area and folder right-click context menus.
- Automatically parse, split, and batch-generate Markdown chapter files based on custom chapter naming rules.
- Supports `.txt` and `.md` files. If your original work is in Word format and you wish to preserve formatting, we recommend converting to `.md` using Pandoc before importing.

#### Optimizations & Bug Fixes
- **Multi-Template Support for Chapter Creation**: Enhanced chapter template functionality to support configuring multiple template files in settings. When multiple templates are configured, creating a new chapter (via command or Workbench) opens a template selection modal (selecting "Do not use template" or canceling defaults to a blank document); when 1 template exists, it is applied automatically without popups.
- **Dynamic Chapter Generation & Custom Rule Alignment**: Refactored next-chapter creation across commands and Workbench to automatically match custom chapter naming rules.
- **Enhanced Settings Manager**: Improved setting configurations with integrated Obsidian file/folder suggest modal pickers.
- **Status View Event Task Cards**: Refined presentation and layout of event task cards in the writing real-time Status View.
- **Performance & Compliance**: Core performance optimizations for vault traversal and cache building, along with API security compliance updates.

---

## ✨ v3.6.3

### 🚀 性能重构与体验优化
- **看板加载与切换极速提升**：重构了文件检索与页面渲染逻辑，解决了在含有大量笔记的仓库中切换时间轴看板时的卡顿问题。
- **防止频繁切换卡顿**：优化了后台数据保存与事件响应，快速点击或频繁切换面板时更加平滑顺畅。
- **工作台固定顶部导航**：工作台导航不会跟随页面滑动而消失，始终置顶，提供切换视图，搜索筛选等快捷功能。

### 核心功能与 UI 细节
- **双端分离右键与下拉菜单架构**：桌面端保持直观高效的平铺直达右键菜单；移动端/平板端右上角“更多选项”中仅占用 1 个入口 `网文助手 ▸`，展开进入原生二级折叠菜单，解决多插件菜单过长问题。
- **目标字数设定命令面板注册与移动端快捷工具栏开放**：将「设定本章目标字数」注册为全局命令（图标 `target`），支持直接固定到 Obsidian 移动端键盘快捷工具栏，1 秒直达。
- **工作台关键词搜索筛选与快捷键重构**：工作台新增搜索输入框，支持按标题、摘要或正文关键词实时过滤卡片。为了避免硬编码快捷键干扰输入框原生的撤销（Ctrl+Z）体验，本版本将清空动作注册为 Obsidian 原生命令「工作台：清空搜索筛选框」，您可在 Obsidian 设置▸快捷键中按需自定义快捷键，并保留按 `Esc` 键一键清空。（感谢社区贡献者 **@tyf2018** 提交的 [PR #13](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/13)）
- **实时字数提醒主题色适配**：去除了字数提醒标签混入的固定 warning 颜色，使其完全跟随 Obsidian 当前主题的强调色（`--interactive-accent`）。
- **关系双链精准匹配**：在添加设定关系时改用 `[[设定文件#词条标题|显示名]]` 精准锚点链接，点击即可精确跳转至对应设定的标题位置，避免生成不必要的假文件。
- **调试模式设置开关**：在【数据输出 (OBS/叠加层)】设置页底部新增【开启调试模式】开关（桌面端），方便开启性能日志。
- **嵌套作品识别与去重防护**：主页看板支持自动搜寻多层嵌套目录下的作品，并修复了工作区目录配置重叠时重复显示卡片的问题。
- **平板端原生触控错位 Bug 规避建议**：由于 Obsidian 移动端底层引擎的原生 Bug，在平板横屏状态下“更多选项”菜单过长（多插件叠加时）会导致点击错位。在官方修复此问题前，建议您将常用功能（如“设定本章目标字数”）通过 Obsidian 设置固定到**底部移动端快捷工具栏**使用，以避免触发该 Bug。
- **UI 样式优化**：优化了任务卡片英文排版及按钮布局，适配调整了移动端与平板端时间轴卡片的展示比例。

### English Changelog

#### 🚀 Performance & UX Optimizations
- **Faster Board Loading & Switching**: Rebuilt file indexing and page rendering logic, eliminating lag when switching to the Timeline Board in large vaults.
- **Smoother Tab Switching**: Optimized background data saving and event triggers to prevent stutters during fast tab navigation.
- **Workbench Top Navigation Fixed**: Workbench navigation no longer disappears when scrolling and stays fixed at the top, providing quick access to switching views and other features.

#### Features & UI Polish
- **Dual-Mode Context Menu Architecture**: Maintained full flat context menus on desktop for max efficiency, while auto-folding into a neat `WebNovel Assistant ▸` submenu on mobile/tablet to eliminate excessive vertical scrolling.
- **Set Chapter Goal Command & Mobile Toolbar Support**: Registered "Set Chapter Word Goal" as a global command (`target` icon), enabling 1-click access via Obsidian Mobile Toolbar.
- **Workbench Keyword Filter & Hotkey Refactor ([#13](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/13))**: Added a search bar to the Workbench to filter chapter and lore cards by keywords in real-time. To avoid hardcoded shortcuts interfering with native input undo (Ctrl+Z), the clear action is now registered as an Obsidian command (`Workbench: Clear Search Filter`), allowing custom hotkeys via Obsidian Settings ▸ Hotkeys while supporting `Esc` clear. (Special thanks to community contributor **@tyf2018** for [PR #13](https://github.com/HatanoChihiro/obsidian-webnovel-assistant/pull/13)!)
- **Precise Heading Links for Lore Relations**: Updated relation links to use precise heading wikilinks (`[[File#Heading|Name]]`), navigating directly to heading sections without creating non-existent markdown files.
- **Tablet Touch Offset Native Bug Workaround**: Due to a native Obsidian engine bug, overly long "More options" menus on tablets (landscape mode) can cause touch offset issues. Until this is officially fixed, we highly recommend pinning frequently used commands (like "Set Chapter Goal") to the bottom **Mobile Toolbar** via Obsidian settings to avoid this bug.
- **Debug Mode Toggle**: Added **Enable Debug Mode** toggle under Data Output settings (Desktop) for performance logs.
- **Nested Novel Discovery**: Auto-detect novels inside multi-level nested folders, and fix duplicate chapter cards when workspace folders overlap.
- **UI Style Polish**: Compacted task card layouts and adjusted timeline chapter card dimensions on mobile and tablet.

---

## ✨ v3.6.2

### 官方审查合规修复 (Official Review Compliance)
- 移除 `manifest.json` 描述中冗余的 "in Obsidian" 单词，符合 Obsidian 官方审查规范。

### English Changelog

#### Official Review Compliance
- Removed redundant "in Obsidian" phrasing from `manifest.json` description to comply with official Obsidian review guidelines.

---

## ✨ v3.6.1 

### 功能优化
- **限时任务增加事件类型**：现在新增任务可以选择事件任务，无需设定字数目标与初始字数，需手动确认完成。
- **效率指标补充**：新增码字时速、任务达成和完结比例三个指标卡片，会在创作主页与写作数据追踪面板中自动计算并添加。
- **点击折叠**：全章节看板、设定看板、任务看板分栏标题全量支持点击平滑折叠/展开，并内置指示箭头。
- **中文分隔符全量兼容**：在插件设置面板中配置「工作区文件夹」及「严格章节模式例外目录」时，全面兼容中文全角逗号 `，`、全角分号 `；`、半角分号 `;`、顿号 `、` 以及换行符等多种常见分隔符，契合中文输入习惯。
- **UI优化**：优化了部分UI的显示效果。

### BUG修复

- 修复了写作实时状态面板中柱状图与指标不会实时更新的问题。
- 修复了开启工作台时，另外打开非工作区内文件，工作台会自动跟随切换的问题。

### English Changelog

#### Feature Optimizations
- **Event Tasks Support**: Added event task option when creating new tasks, requiring no word count targets or initial counts, with manual completion confirmation.
- **Efficiency Indicators**: Added Writing Speed, Task Completion, and Completed Ratio metric cards, automatically calculated and displayed on the Creative Homepage and Writing Data Tracker.
- **Click to Collapse**: Column headers on the All Chapters Board, Lore Board, and Task Board now support smooth click-to-collapse/expand with built-in indicator arrows.
- **Full Chinese Delimiter Support**: Workspace Folders and Strict Chapter Mode Exceptions in settings now fully support Chinese full-width commas `，`, full-width semicolons `；`, half-width semicolons `;`, enumeration dots `、`, and newlines for natural Chinese input habits.
- **UI Optimization**: Optimized display effects for various UI elements.

#### Bug Fixes
- Fixed an issue where bar charts and indicators in the real-time Writing Status Panel did not update in real-time.
- Fixed a bug where opening a file outside the workspace while Workbench was active caused Workbench to automatically switch its context.

---

## 🚀 v3.6.0 移动端新增专注计时支持

### 移动端设定速查与专注计时（实验性）

- **悬浮卡片**：移动端可单独选择是否启用，若不启用则只呈现虚线样式而不显示悬浮卡片
- **浮动统计**：专注计时状态将合并在浮动字数面板中，开启时请启用悬浮字数统计
- **数据互通**：移动端与电脑端的数据彼此互通，都能够实现数据面板的渲染
- **实验性**：由于移动端设备系统众多，两个功能均可能存在记录偏差或各种bug，谨慎开启

### 移动端UI全面重构和体验升级
- **创作主页**：调整了主页的布局，更适配窄屏幕
- **写作数据追踪面板**：修复了无法完整显示的BUG
- **时间轴看板**：优化布局，增加底部未关联章节悬浮窗，未关联章节面板不再遮挡时间轴
- **触摸优化**：减少了卡片移动时的阻塞感，让触摸移动拖拽更丝滑
- **添加快捷命令**：移动端现在支持使用命令添加时间线、标注伏笔和添加新设定

### 工作台优化升级

- **任务看板**：工作台增加任务看板视图，支持在工作台新增任务，取消了原侧面板挂载功能
- *新增*：任务现在支持自主放弃，毕竟完不成的事情大抵在一开始就已经知道了，继续下去不过苟延残喘自我欺骗罢了
- **便签管理**：你现在可以在工作台中直接管理所有打开的便签，支持关闭、编辑或者新建，完全同步
- **设定看板**：图谱动画效果和单独的设定图谱保持一致，增加双击跳转设定文档功能
- **添加新设定**：添加新设定面板增加预设的类型和关系可选项，无需在描述框中费劲地手写MD格式了

### 沉浸模式新增打字机滚动

- 新增沉浸模式下的打字机滚动功能，开启后仅在主编辑器启动 
- 在沉浸模式中移除了“写作工作台”组件，提升沉浸模式的纯净度
- 优化了沉浸模式下主编辑器与参考文档的切换逻辑，减少卡顿和错误

### 其他功能优化与修复

- 写作状态实时面板的章节部分增加了状态徽章和章节摘要，状态徽章可以点击切换，所有子模块支持点击折叠展开
- 尝试优化了启动和运行性能与速度，可能可以增加部分老旧设备的体验
- 优化了创作主页、工作台、写作数据面板的UI样式
- 修复了一些其他BUG

### English Changelog

#### Mobile Quick Lore & Focus Timer (Experimental)

- **Floating Cards**: Can be toggled independently on mobile devices. If disabled, only dashed underline styling is shown without popover cards.
- **Floating Stats**: Focus timer status is merged into the floating word count panel; please enable floating word count stats when using this feature.
- **Data Interoperability**: Data is fully synchronized between mobile and desktop devices, rendering statistics panels on both platforms.
- **Experimental**: Due to the wide variety of mobile OS devices, both features may have recording discrepancies or bugs. Please use with caution.

#### Mobile UI Overhaul & Experience Upgrade

- **Novel Homepage**: Adjusted homepage layout for better narrow screen compatibility.
- **Writing Data Tracker**: Fixed a bug where the panel could not display completely.
- **Timeline Board**: Optimized layout and added a floating window for unlinked chapters at the bottom, so unlinked chapters no longer obscure the timeline.
- **Touch Optimization**: Reduced resistance during card movement for smoother touch dragging and dropping.
- **Quick Commands**: Mobile now supports commands to add timeline events, mark foreshadowing, and add new lore.

#### Workbench Optimization & Upgrade

- **Task Board**: Added Task Board view to the workbench, supporting task creation directly in the workbench and removing the original sidebar tab mounting.
- *New*: Tasks can now be voluntarily abandoned—after all, tasks destined to remain incomplete are often recognized early on, and persisting is merely lingering self-deception.
- **Sticky Notes Management**: You can now manage all open sticky notes directly in the workbench, supporting closing, editing, or creating new ones with full synchronization.
- **Lore Board**: Graph animations are aligned with the standalone Lore Graph, and double-clicking to jump to lore documents is now supported.
- **Add New Lore**: Added preset type and relation options to the "Add New Lore" modal, eliminating the need to manually write MD format in description fields.

#### Typewriter Scroll in Immersive Mode

- Added typewriter scrolling feature to Immersive Mode, active only in the main editor when enabled.
- Removed the "Writing Workbench" component from Immersive Mode to keep the mode clean and focused.
- Optimized tab switching logic between the main editor and reference documents in Immersive Mode, reducing lag and errors.

#### Other Optimizations & Fixes

- Added status badges and chapter summaries to the chapter section of the real-time Writing Status panel. Status badges can be clicked to toggle, and all sub-modules support click-to-collapse/expand.
- Attempted performance and speed optimizations for startup and runtime, potentially improving experience on older devices.
- Optimized UI styling for Novel Homepage, Workbench, and Writing Data panel.
- Fixed various other bugs.

---

## 🔧 v3.5.6

- 修复了一些代码问题。
- Fixed some code issues.

---

## 🔧 v3.5.5

- 修复了非章节文档也会自动统计“设定”出场次数的BUG
- 修复了部分代码会触发官方审查拦截的问题。

### English Changelog

- Fixed a bug where non-chapter documents would also automatically count the number of "Lore" appearances.
- Fixed a bug where some code triggered official review interception.

---

## ✨ v3.5.4

### 工作台优化升级

- **全章节模式**：支持手动拖拽排序，如果章节存在序号，拖拽后会自动重命名后续章节，方便在开文阶段整理，不支持跨卷拖动；
  *注意*：当章节内已有正文内容时慎用，有概率引发意想不到的BUG。
- **时间轴看板**：增加事件卡片的拖拽响应，现在你可以把事件拖拽到任何时间节点下并支持重新排序；单章节关联多个事件时且事件节点本身不相连时，会固定在第一个事件右侧，对其他事件进行虚线连接。
- **设定看板**：在原有表格视图的基础上，增加了卡片视图和全量设定图谱视图（无视设置），可在看板内切换，卡片视图下支持快速编辑设定和拖动排序，不支持跨文件拖动；看板下的设定图谱仅供查看，不支持双击跳转文档。
- **章节卡片**：增加了“已回收”状态徽章，同步显示在写作状态侧面板，支持文本高亮跳转

### 功能优化与修复

- 优化了设定悬浮卡片的最大高度和防遮挡逻辑，改善低分辨率屏幕的使用体验
- 优化了移动端写作工作台布局，按钮不再遮挡标题
- 优化了实时字数提醒的徽章样式，让字数保持居中显示
- 修改了插件的默认章节规则，仅限首次安装生效，已安装升级不受影响
- 修复了智能创建章节的正则表达式解析bug，现在即使你的章节序号被括号包裹，如（1）,也能正确创建下一章节
- 修复了在工作台新建章节时，自动命名空格会越来越多的BUG
- 修复了工作台章节卡片上的伏笔相关徽章悬浮内容过长时，可能会溢出屏幕的BUG
- 修复了章节名为繁体大写数字但自动创建下一章为简体大写数字的BUG
- 修复了如果章节命名时尾部有多余空格，无法通过时间线看板解除事件关联的BUG
- 修复了写作状态面板中的“待回收”伏笔点击偶尔无法触发跳转的BUG
- 修复了移动端工作台卡片拖拽不生效的BUG（部分设备可能仍然存在问题，请提交Issue反馈）

### English Changelog

#### Workbench Optimization

- **All Chapters Board**: Supported manual drag-and-drop reordering. If chapters have sequential numbers, dragging will automatically rename subsequent chapters, making it convenient to organize during the initial writing phase. Cross-volume dragging is not supported.
  *Note*: Use with caution when chapters already contain text content, as it may cause unexpected bugs.
- **Timeline Board**: Added drag-and-drop response for event cards. You can now drag events under any time node and reorder them. When a single chapter is associated with multiple disconnected event nodes, it will be fixed to the right of the first event, with dashed lines connecting to the other events.
- **Lore Board**: Added Card View and Full Lore Graph View (ignoring settings) alongside the original Table View, switchable within the board. The Card View supports quick editing and drag-and-drop sorting (cross-file dragging is not supported). The Lore Graph within the board is for viewing only and does not support double-click document jumping.
- **Chapter Cards**: Added "Resolved" status badge for foreshadowing, synchronously displayed in the writing status side panel, supporting text highlight jumping.

#### Features and Fixes

- Optimized the maximum height and anti-occlusion logic of lore hover cards, improving the experience on low-resolution screens.
- Optimized the mobile writing workbench layout; buttons no longer overlap the title.
- Optimized the real-time word count reminder badge style to keep the text vertically centered.
- Modified the default chapter rules of the plugin to take effect only on initial installation, without affecting existing installations.
- Fixed a regex parsing bug in smart chapter creation; now it can correctly create the next chapter even if your chapter number is enclosed in parentheses, such as `(1)`.
- Fixed a bug where creating new chapters in the workbench would progressively add more trailing spaces to the auto-generated name.
- Fixed a bug where excessively long hover content on foreshadowing badges on chapter cards might overflow the screen.
- Fixed a bug where chapter names with Traditional Chinese uppercase numbers would incorrectly generate the next chapter with Simplified Chinese uppercase numbers.
- Fixed a bug where trailing spaces in chapter names prevented unlinking events via the timeline board.
- Fixed a bug where clicking "Unresolved" foreshadowing in the writing status panel occasionally failed to trigger the jump.
- Fixed a bug where card dragging in the mobile workbench was unresponsive (some devices might still experience issues, please submit an Issue report).

---

## 🔧 v3.5.3

- 修复了新建文件夹重命名时被打断的BUG
- 修复了初次安装时，如果有已开启的文档，则启用失败的BUG
- 优化了实时字数提醒功能，现在它提示的位置会更加精准

### English Changelog

- Fixed a bug where renaming a newly created folder was interrupted.
- Fixed a bug where if an already enabled document exists during initial installation, it fails to activate.
- Optimized the real-time word count reminder feature to display at a more precise location.


## 🔧 v3.5.2

- 修复了部分已知 Bug。

### English Changelog

- Fixed some known bugs.

## 🔧 v3.5.1

- 统一了在不同位置下相同功能的描述文本，减少因描述不同而导致的理解门槛；统一了新增时间线节点的弹窗逻辑。
- 优化了文档打开逻辑：工作区点击章节标题、设定看板点击设定、以及设定速查悬浮卡片点击标题，均默认在左右分屏的新窗口打开，方便对照编辑。
- 设定面板和悬浮卡片点击设定跳转时，现在能够直接定位到设定文件中的对应标题位置了。
- 优化了沉浸模式的章节列表：现在会锁定显示当前小说的根目录，不会再因为切换了外部参考文档而乱跳，同时支持树状展示目录内的所有文件夹（如“设定”等），方便直接作为参考打开。
- 修改了部分CSS类名，避免和其他插件产生冲突，解决部分主题下样式会出现错误的问题。
- 优化了写作工作台，自动区分分卷章节，事件卡片可在看板内删除，修改了样式，整体设计更精致现代。
- 添加了章节模板功能，默认关闭，在设置中启用并指定模板后，新增章节与自动创建下一章功能均会自动按照模板生成。

### English Changelog

- Unified descriptive text for identical functions across different locations to reduce comprehension barriers; unified the logic for the "add timeline node" modal.
- Optimized document opening logic: clicking chapter titles in the workbench, lore in the Lore Board, and titles in the Quick Lore floating card will now open in a split-pane by default for easier side-by-side editing.
- Clicking on a lore entry in the lore panel or floating card now directly scrolls to the corresponding heading in the lore file.
- Optimized the chapter list in Immersive Mode: it now locks to the root directory of the current novel, preventing jumping when switching to external reference documents. It also supports tree-view display for all folders (like "Lore") within the directory, making them easy to open as references.
- Modified some CSS class names to avoid conflicts with other plugins, fixing styling issues in certain themes.
- Optimized the Writing Workbench to automatically distinguish volume chapters, allow deleting event cards within the board, modify styles, and present a more refined and modern overall design.
- Added Chapter Template feature (disabled by default). Once enabled and configured in settings, creating a new chapter or using the "Create Next Chapter" command will automatically generate content based on the template.


## 🚀 v3.5.0 写作工作台全新上线

### 新增写作工作台

- 由原“章节一览”升级而来，现在可以通过工作台快速创建章节，填写章节摘要，切换作品状态
- 章节卡片自动关联出现的设定与伏笔，一个面板全面掌握作品信息
- 工作台新增时间轴看板，支持手动拖拽章节卡片到事件节点，支持时间线面板联动排序筛选，自动关联事件
- 新增设定看板，在工作台内可以看到所有设定的出场次数和出场章节，以及设定之间的关系，添加新设定
- 原“章节一览”面板仍支持挂载在侧面板和作为沉浸模式组件添加

### 功能优化与修复

- 设定图谱现在支持跨文件关联！在设置-创作辅助中启用
- 写作实时状态面板中增加章节状态一览，可以快速查看该章节未回收的伏笔及关联设定
- 沉浸模式的章节列表中显示对应章节的伏笔及关联设定
- 修复了创作主页中关于效率部分描述错误的问题

### New Writing Workbench

- Upgraded from the original "Chapter Overview", you can now quickly create chapters, fill in chapter synopsis, and switch novel statuses directly from the workbench.
- Chapter cards automatically associate with appearing lore and foreshadowing, giving you a comprehensive grasp of your novel's information in one panel.
- Added Timeline Board to the workbench: supports manually dragging chapter cards to event nodes, synchronizes sorting and filtering with the timeline panel, and automatically links events.
- Added Lore Board: view appearance counts and chapters for all lore, check relationships between lore, and add new lore directly within the workbench.
- The original "Chapter Overview" panel is still supported as a sidebar view and can be added as an Immersive Mode component.

### Optimizations & Bug Fixes

- The Lore Graph now supports cross-file associations! Enable this feature in Settings - Writing Assistance.
- Added a chapter status overview to the Writing Status panel, allowing you to quickly check unrecovered foreshadowing and associated lore for the current chapter.
- Immersive Mode chapter list now displays the foreshadowing and associated lore for each chapter.
- Fixed an incorrect description regarding efficiency on the Novel Homepage.

## ✨ v3.4.2

- 章节一览重构为双模式（全章节 / 时间轴看板）。
- 时间轴看板支持按章节设定中的时间线事件对章节进行分组聚合。
- 支持在章节一览中点击标题旁的编辑图标直接进行快速重命名。
- 新增“自动关联提及”设置项：设定图谱现支持关闭隐式提及连线，仅显示明确定义的关系，让图谱更清爽精准。

- The Corkboard is now dual-mode (All Chapters / Timeline Board).
- The Timeline Board supports grouping chapters by timeline events set in chapter frontmatter.
- Support for quick renaming chapters directly from the Corkboard by clicking the edit icon.
- Added "Auto-Link Mentions" toggle: The lore graph now supports disabling implicit mention connections, displaying only explicitly defined relationships for a cleaner and more precise graph.

## 🔧 v3.4.1

- 优化设定图谱渲染样式和动画，标签或节点有重叠时，会自动透明化下层节点
- 修复移动端因为无法设置设定文件夹而无法触发设定图谱的BUG

- Optimize lore graph rendering style and animation: when labels or nodes overlap, the underlying node will be automatically transparent
- Fix: Fix a bug where the lore graph could not be triggered on mobile devices because the setting folder could not be set


## 🚀 v3.4.0 设定图谱 (Lore Graph) 全新上线

### 新增设定图谱自动生成功能
- **角色关系可视化**：一键生成角色的关系图谱，理清复杂人物网络！
- **智能解析与手动定义**：在设定文件夹内右键开启，插件会自动关联文中的互相提及。你也可以在角色的 ### 关系 子标题下手动定义带有标签的显式关系。
- **拓展性强**：除了人物，该功能理论上也支持物品、地点等其他分类设定，你可以根据需求自由发挥。

### 其他优化
- **悬浮卡片折叠**：由于设定卡片内容可能较长，现支持在设置中开启“子标题折叠”功能，开启后卡片内的子段落将默认折叠，点击即可展开，方便查阅。
- **辅助视图增强**：沉浸模式下的侧边栏现已支持添加 Obsidian 原生的“大纲 (Outline)”视图。
- **字数统计规则升级**：提升了自定义章节规则的优先级。现在，只要将文件（如时间线、伏笔、设定等文档）名称加入自定义章节规则，它们便能突破硬编码限制，被正常纳入字数统计中。
- **手机端设置界面优化**：修复了手机无法看到当前启用的章节规则的BUG。

### New Lore Graph Feature
- **Relationship Visualization**: Generate a relationship graph for your characters with a single click to easily manage complex character networks!
- **Smart Parsing & Explicit Definitions**: Right-click any lore document to open the graph. The plugin will automatically connect mutually mentioned characters. You can also explicitly define labeled relationships using a ### Relations (or ### 关系) subheading.
- **Highly Extensible**: While designed for characters, this feature theoretically supports items, locations, and other lore types—feel free to use it creatively!

### Other Optimizations
- **Collapsible Lore Popovers**: To better handle lengthy lore cards, you can now enable "Subtitle Folding" in the settings. When enabled, subheadings inside hover cards will be collapsed by default and can be expanded on click for easier reading.
- **Enhanced Auxiliary Views**: Immersive Mode now supports adding the native Obsidian "Outline" view to the sidebar.
- **Upgraded Word Count Logic**: Elevated the priority of custom chapter rules. You can now track word counts for normally excluded documents (like timelines, foreshadowing, or lore files) by simply adding their names to your custom chapter matching rules.
- **Mobile Settings Optimization**: Fixed an bug on mobile where the currently enabled chapter rules were not visible.

## 🔧 v3.3.3

- 修复伏笔无法废弃和回收的BUG
- fix: Fixed an bug where lore could not be discarded and recycled

## 🔧 v3.3.2

- 优化超长篇工作逻辑：当单本小说下存在多个分卷文件夹时，会自动向上遍历并定位到作品信息所在的文件夹作为小说目录，新建时间线/伏笔/设定/任务等文档时不会在卷文件夹下重复创建，合并章节时会自动添加卷信息
- 优化章节读取规则：开启严格章节模式后，在进行伏笔面板回收选择章节、新增时间线关联章节等操作时，会自动忽略非章节文档并按智能顺序进行排列

- optimize ultra-long-form novel workflow: when there are multiple volume folders under a single novel, the plugin will automatically traverse upward to locate the folder containing the novel information as the novel directory. New timeline/lore/setting/task documents will not be created repeatedly under volume folders, and volume information will be automatically added when merging chapters
- optimize chapter reading rules: when strict chapter mode is enabled, the plugin will automatically ignore non-chapter documents and sort them in smart order when performing actions such as selecting chapters in the lore panel or adding timeline-related chapters


## ✨ v3.3.1 时间线与伏笔增强

- 增加“添加时间线”命令，方便移动端操作
- 时间线现在可以定位到添加时选中的原文段落并高亮显示（仅支持新添加时间线跳转，如果旧时间线想兼容可以参考线格式自行添加原文）
- 伏笔.md 格式升级，现在采用说明作为标题而非首次添加的章节名，提升阅读体验；旧的伏笔条目会在添加新的合并内容时自动升级为新格式，并兼容老版格式

- add timeline command for mobile devices
- timelines can now link to the selected paragraph in the original text and highlight it (only supports new timelines; old timelines can be upgraded by manually adding the original text according to the timeline format)
- lore.md format upgrade: the description is now used as the title instead of the chapter name when it was first added, improving the reading experience; old lore entries will be automatically upgraded to the new format when adding new merged content, and are compatible with the old version

## 🔧 v3.3.0

- 修复了英文环境下，伏笔面板的描述错误
- 优化了字数计算的实现方式，可能可以解决部分字数显示bug
- 修复部分UI界面内的显示错误

- fix: Fixed an error in the description of the Lore panel in English environment
- optimize: Optimized the implementation of word count calculation, which may solve some word count display bugs
- fix: Fixed some display errors in the UI

## 🔧 v3.2.9

### 修复若干bug和优化部分功能

- 修复了在未开启严格章节模式的情况下，部分功能仍只匹配章节文档的BUG
- 修复了删除文件夹下章节文件时，文件夹无法自动重新计算字数，也不会记录字数减少的bug
- 为移动端注册“重建文件夹字数缓存”的命令，方便出现计算错误时重置缓存
- 优化“合并章节”功能，正文内仅显示小说名作为一级标题
- 优化部分UI显示，配色更柔和

---

### Fixes and Optimizations

- Fixed an issue where some features still only matched chapter files when strict chapter mode was not enabled
- Fixed a bug where a folder would not automatically recalculate its word count when chapter files within it were deleted, and would not record the decrease in word count
- Registered a "Rebuild Folder Word Count Cache" command for mobile devices to easily reset the cache when calculation errors occur
- Optimized "Merge Chapter" function to only show the novel title as a level 1 heading in the main text
- Optimized UI display for a softer color scheme

## 🔧 v3.2.8

- 修复非专注计时状态下本场净增仍在增加的BUG
- fixed a bug where the net increase in word count continued to increase in non-focus mode

## 🔧 v3.2.7

- 修复了众多字数统计和显示上的bug
- Fix: Fixed various bugs in word count statistics and display.


## 🔧 v3.2.6

- 修复了新创建或被其他设备（如 Obsidian Sync）后台同步修改的文件在未点开前不会自动统计字数的 BUG
- 修复沉浸模式中被设置成参考文档的章节在退出后不计算字数的 BUG

---

- Fix: Fixed an issue where newly created files or files modified in the background via other devices (e.g., Obsidian Sync) would not update their word count automatically until opened.
- Fix: Fixed a bug where the word count of chapters set as reference documents in Immersive Mode was not calculated after exiting the mode.


## ✨ v3.2.5

- **新增**：框选任意文本即可在光标附近悬浮显示选中字数。可在设置中开启或关闭，与设置的统计方式一致。
- **修复**：修复了打开四面插槽后沉浸模式布局记忆不准确的BUG
- **优化**：优化沉浸模式布局及显示样式，当前聚焦卡片高亮显示，参考文档会自动记录上次打开的文件

---

- **Feature**: Selecting any text now displays a floating word count tooltip near the cursor. This can be toggled in settings and is consistent with your chosen counting method.
- **Fix**: Fixed a bug where Immersive Mode layout ratios were not remembered accurately when slots on all four sides were opened.
- **Optimize**: Optimized Immersive Mode layout and display styles. The currently focused card is now visually highlighted, and the reference document view automatically remembers the last opened file.


## 🔧 v3.2.4

- 优化部分代码，提升使用体验
- Optimized some code to improve user experience

## 🔧 v3.2.3

### ⚡ 设定速查卡片增强

- 全面重构卡片样式，脱离 Obsidian 原生预览机制，采用全新极简徽章设计
- 新增悬停 1 秒防误触延迟，且不再受原生选项（需按住 Ctrl）的限制

---

### ⚡ Enhanced Lore Cards

- Completely refactored the card style, breaking away from the native Obsidian preview to introduce a clean, black-and-white badge design.
- Added a 1-second hover delay to prevent accidental triggers. It is also no longer restricted by the native "Require Ctrl" option.

## 🔧 v3.2.2

### 🐞 问题修复
- 修复了在设置中更改工作区文件夹后，创作主页（Homepage）文件未能跟随移动，导致可能在旧文件夹下重复创建新主页的 Bug。现在更改工作区时，主页将自动移动到新目录。

### ⚡ 高级搜索增强
- 现在高级搜索会自动记忆您上一次输入的搜索词，无需重复输入
- 点击搜索结果跳转到对应章节时，搜索面板将保持打开状态，方便您连续查看多个匹配结果

---

### 🐞 Bug Fixes
- Fixed a bug where changing the workspace folder in settings would not move the Homepage file, causing it to be recreated in the old folder. The Homepage now automatically moves to the new directory when changing the workspace.

### ⚡ Advanced Search Enhanced
- The advanced search panel now automatically remembers your last used search keyword
- Clicking a search result will no longer close the search panel by default, allowing you to easily check multiple matching chapters in a row

## 🔧 v3.2.1

- 修复因添加英语支持而造成的部分页面显示问题
- 调整作品信息的设置选项至通用栏
- 修复在作品中右键添加新设定无法按照自定义文件夹名创建目录的BUG

- Fixed display issues caused by the addition of English support
- Moved the novel info filename setting to the General section
- Fixed a bug where right-click "Add New Lore" created folders using the default name instead of the custom name

## 🚀 v3.2.0

本次更新全面支持英文环境！

### ✨ 新增双语支持
- **自动匹配系统语言**：首次安装自动检测 Obsidian 语言设置，中文环境显示中文，其他环境显示英文
- **完整英文体验**：所有面板、弹窗、文档标签、状态值均已翻译
- **语言切换无缝衔接**：切换语言后保留自定义文档名，自动匹配旧语言文档，不会重复生成
- **跨语言文档兼容**：英文模式下可识别中文旧文档（如 `伏笔.md`），中文模式也可识别英文文档

### ⚡ 使用体验优化
- **文档自动重命名**：在设置中修改默认文档名时，自动批量重命名所有工作区下的旧文档
- **限时任务追踪**：「榜单追踪」更名为「限时任务追踪」，适配更多创作场景
- **标签分隔符改进**：伏笔标签改为逗号分隔（如 `#人物, #情节`），对英文标签更友好，旧数据自动兼容

---

This update brings full English language support!

### ✨ New Bilingual Support
- **Auto-detect system language**: On first install, the plugin detects your Obsidian language — Chinese environments get Chinese UI, all others get English
- **Complete English experience**: All panels, dialogs, document labels, and status values are fully translated
- **Seamless language switching**: Changing language preserves your custom document names and auto-matches old-language documents — no duplicate files generated
- **Cross-language document compatibility**: English mode can read Chinese documents (e.g. `伏笔.md`), and vice versa

### ⚡ Experience Improvements
- **Auto-rename on settings change**: Changing default document names in settings now automatically renames all existing documents across your workspaces
- **Timed Task Tracker**: "Ranking Tracker" is now "Timed Task Tracker", better suited for broader writing scenarios
- **Improved tag separator**: Foreshadowing tags now use comma separation (e.g. `#Character, #Plot`) — friendlier for English tags, with backward compatibility for old space-separated data

## 🔧 v3.1.2

- 移除不必要的 eslint-disable 注释

## 🔧 v3.1.1

- 修复因代码迁移导致的部分显示BUG

## 🔧 v3.1.0

- 修复合并章节功能会自动增加文档属性的bug

## 🚀 v3.0.0

本次更新带来了重磅升级！

### ✨ 章节一览（大纲视图）
- **章节卡片瀑布流**：新增独立的「章节一览」视图，将当前作品所有的章节以卡片形式直观排列。
- **无缝大纲编辑**：点击卡片可直接编辑该章的摘要大纲（自动存入文件属性中），方便随时梳理剧情主线。
- **写作状态标记**：支持通过卡片快速修改章节进度（待写、大纲、草稿、修稿中、已完稿）。

### ✨ 设定速查（卡片悬浮预览）
- **多词条设定库**：只需在设定文件夹下创建分类文档（如 `角色志.md`），插件即可自动扫描识别。
- **自动标记**：在分类文档中使用二级标题（`##`）创建设定词条，并在正文补充 `**别名**: xxx`。当你在小说正文敲出这些名字时，系统自动打上虚线下划线。
- **悬浮速查**：鼠标悬停在标记的文本上，即可瞬间弹出精准定位到该词条的小窗口，让你无需切出编辑页就能查看设定内容（打开核心插件的页面预览功能）。
- **右键“边写边建”**：灵感来了？在编辑器中直接划选一个新道具或角色的名字，右键点击“添加为新设定”，即可在弹窗中极速录入并自动将其保存到指定的设定文档中。

### ⚡ 功能与体验升级
- **沉浸模式重构**：升级为全自由的插槽架构，支持上下左右四个区域挂载面板。
- **字数统计模式切换**：新增标准模式（文档工具常用的字数方案，英文以词组计算，半角符号不计入）以及 Obsidian 原生（仅统计词数）两种统计模式以供切换。

## 🔧 v2.6.4

- 优化移动端（手机/平板）使用体验
- 修复部分已知BUG

## 🔧 v2.6.3

- 伏笔面板的跳转现在可以定位到精确段落并高亮显示

## 🚀 v2.6.2

- 新增高级搜索功能：支持当前书籍/全局/自定义范围搜索，树形目录多选

## 🔧 v2.6.1

- 修复手动拖拽排序时出现的列表闪烁问题
- 移除了数据输出文本文件的兼容功能，提升本地安全性
- 去除适配打字机模式（typewriter scroll）的功能，推荐安装typewriter mode以获得更好的打字机体验
- 新增创作主页自定义功能
- 优化部分功能细节


## 🚀 v2.6.0

### ✨ 全新创作主页

- 2行×2列网格布局：欢迎语+连载中 / 作品区 / 数据区（效率总览、热力图、趋势图）
- 全宽填满编辑器可视区域，窄屏自动切换单列布局，适配手机与平板
- 欢迎语随时间段变化，显示总字数与今日新增，右侧新增作品按钮
- 连载中显示榜单追踪进度（如开启），已完结/存稿中/已暂停卡片横向滚动
- 支持将 `创作主页.md` 永远固定在文件列表的最顶端或最底端，避免新增作品时被自动排序冲走
- **新增作品弹窗**: 填写名称、简介、类型、总字数目标，自动创建作品文件夹和信息文件
- 开启时在单本创作目录下新增“作品信息.md"，记录作品基本信息和数据

### ✨ 其他优化

- 新增“显示/隐藏所有悬浮便签”命令，保留隐藏前所有便签的布局、状态数据以及设置持久化
- 严格章节模式下新增例外目录设置，可将短篇/杂谈之类的目录设置为例外，整个目录内的文档都会作为章节计算
- 优化了移动端（手机/平板）的相关设置界面
- **新增拖拽自定义排序功能**：非章节文件和章节区块均可拖拽调整顺序，章节区块整体移动
- 沉浸模式文件列表高亮显示当前编辑文档

### ✨ 修复BUG
- 修复了关闭插件后无法完全卸载悬浮便签的BUG
- 修复了沉浸模式下文件列表自动跳转回开头的BUG

---

## 🚀 v2.5.0

### ✨ 榜单追踪系统

- 新增榜单追踪功能：右键菜单「开启榜单追踪」，填写平台、期数、起止时间、字数要求后自动生成追踪文件
- 榜单侧面板实时显示当前进度、剩余天数、历史记录
- 写作状态面板增加榜单进度卡片，含进度条与截止时间提示
- 写作状态面板增加当前作品信息，显示所在目录名与总字数
- 沉浸模式顶部状态栏增加榜单进度显示
- 周期到期自动关闭追踪并记录完成情况，支持「新增榜单」期数自动递增
- 新增榜单时可查看并手动修改起始字数，方便衔接上一期
- 进行中榜单进度实时持久化到榜单记录文件
- 榜单达标时状态面板与榜单面板显示高亮提示

### 🔧 修复与优化

- 修复智能章节排序在部分环境失效的问题
- 面板显示持久化，UI稳定性提升
- 伏笔和时间线自定义标签/类型不再自动同步保存到设置，独立存储于当前目录下，可以在设置中自定义全局标签/类型，而在单个目录中添加特有标签/类型
- 伏笔标注弹窗快捷按钮合并显示全局默认标签与当前小说已有标签
- 文件浏览器现在显示精准字数，并只统计章节文档，方便实时查看全文字数
- 榜单、伏笔、时间线文件写入全部采用串行写入器，防止并发写入导致文件损坏
- 严格章节模式下缓存重建时清除旧缓存，避免非章节文件残留

---

## 🚀 v2.4.0

### ⚡ 面板UI优化

- 统一遵循主题色设计，提升整体视觉体验

### ✨ 历史统计面板全面升级

- 历史统计面板更名为“写作数据追踪”
- 新增创作天数、专注效率、活跃时段、日均字数等数据实时查看
- 新增365热力图，一年数据尽在掌握

---

## 🔧 v2.3.1

### ⚡ 优化
- **设置面板重构**: 重新组织设置选项卡分类，逻辑更清晰
  - 通用：工作区文件夹、严格章节模式、智能排序规则、护眼模式
  - 字数统计：状态栏进度、文件列表字数、字数实时提醒、写作目标
  - 创作辅助：悬浮便签、伏笔标注、时间线
  - 沉浸模式、数据输出保持不变
- **字数提醒标签位置修复**: 修复字数提醒标签在沉浸模式和编辑时位置偏差的问题

---

## 🚀 v2.3.0

### ✨ 新增
- **便签文档同步按钮**: 悬浮便签新增同步按钮，可一键从关联文档同步最新内容到便签窗口
- **伏笔标签筛选**: 伏笔面板新增按标签筛选，支持与状态筛选组合使用
- **时间线类型筛选**: 时间线面板新增按类型筛选事件

### ⚡ 优化
- **智能排序支持文件夹**: 文件夹（如"第1卷"）现在也能参与章节排序，同编号文件夹排在文件前
- **非工作区文件显示字数**: 不在工作区范围内的文件仍会在状态栏显示基本字数（不含追踪和进度）
- **合并章节优化**: 合并文件输出到文件夹内部，重复合并时自动覆盖已有文件
- 修复部分BUG，优化功能体验

---

## 🔧 v2.2.2 - 修复版本更新导致的伏笔标注失败BUG

---

## 🚀 v2.2.1 - 字数实时提醒与严格章节模式增强

### ✨ 新增功能
- **复制本文档**: 全平台支持一键复制当前文档，并在首行自动添加标题与空行
- **字数实时提醒**: 在编辑器左侧实时显示累计字数提醒，支持自定义间隔
- **严格章节模式**: 限制字数统计、进度追踪等功能仅在符合命名规则的章节文档中生效
- **具名章节支持**: 排序规则支持“大纲”、“番外”等不带数字的特殊章节，并纳入字数统计（需开启相关规则）
- **规则排序优化**: 设置页面支持通过 ▲/▼ 按钮自由调整排序规则的优先级

### ⚡ 优化与修复
- **字数统计稳定性**: 采用编辑器事件与文件系统双重校验架构，引入时间戳守卫，彻底解决重命名、启动扫描或自动保存导致的字数统计跳变/重复计算问题
- **悬浮便签增强**: 修复悬浮便签在部分输入法下的中文输入兼容性问题，优化进入沉浸模式时的内容强制持久化
- **逻辑统一**: 统一使用 `isEligibleForWordCount` 逻辑校验文件合法性
- **性能优化**: 优化文件夹字数缓存的批量扫描逻辑，支持更大规模的库文件统计

---

## 🚀 v2.2.0 - 新增沉浸写作模式！

### ✨ 新增功能
- **沉浸式写作模式**: 全屏专注创作，隐藏所有干扰元素，自定义面板显示，进入时自动计时
- **选项卡式设置页面**: 全新模块化交互，选项卡式分类，查找更高效
- **历史统计维度增强**: 增加更多历史统计呈现的数据类型，精细化记录每日写作点滴


### ⚡ 优化与修复
- **存储机制**: 字数缓存数据正式独立存储于 `cache-data.json`，提升启动速度与运行稳定性
- **悬浮便签**: 悬浮便签现在可以在设置中开启自动保存，同时新建悬浮便签缓存文件`note-data.json`，打开的便签即使未保存，只要没有关闭，也能在重启软件时保留文本状态

---



## 🔧 v2.1.4 - 数据安全与代码质量提升

### 数据安全与稳定性

- 历史数据独立管理（从data.json迁移到history-data.json）
- 正则表达式状态泄漏修复
- 使用体验细节优化

### 升级说明

- **自动迁移**: 从 v2.1.3 升级无需任何操作，历史数据自动迁移
- **降级安全**: 可安全降级到 v2.1.3，旧数据仍保留在 `data.json` 中
- **数据备份**: 建议升级前备份 `.obsidian/plugins/web-novel-assistant/data.json`
- **重启建议**: 升级后建议重启 Obsidian 以确保所有功能正常工作

---

## 🔧 v2.1.3 - 优化功能

### 修复
- 修复部分bug

### 优化
- 优化 UI，使用更简洁的格式
- 字数面板现在可以统计负增长（修文或删除章节时会计负数）
- 合并章节不加入统计

---

## 🔧 v2.1.2 - Bug 修复

### 修复
- 修复悬浮便签编辑时按空格或回车会自动跳转到底层编辑器的问题

---

## 🔧 v2.1.1 - Bug 修复与性能优化

### 修复
- 修复事件监听器泄漏问题
- 修复 OBS CSS 注入安全漏洞
- 修复 OBS HTML 模板 CSS 语法错误
- 修复重复的定时器注册
- 修复智能排序禁用后无法恢复原始排序
- 修复悬浮便签编辑时无法输入空格和回车的问题

### 优化
- 删除未使用的死代码
- 优化伏笔正则表达式缓存（LRU 限制 100 个）
- 优化护眼模式样式管理
- 优化字数统计性能

---

## 🎯 v2.1.0 - 功能增强与体验优化

### 新增功能

#### 工作区设置
- **文件夹限定**: 可指定插件工作的文件夹，留空则全局生效
- **多文件夹支持**: 支持设置多个工作区文件夹，用逗号分隔
- **灵活控制**: 适合多项目管理，不同项目使用不同设置

#### 伏笔多章节关联回收
- **多章节回收**: 回收伏笔时可以关联多个章节
- **列表选择**: 支持从章节列表中多选回收章节
- **手动输入**: 支持手动输入多个章节名，用逗号或空格分隔
- **向后兼容**: 完全兼容旧版单章节回收格式

#### 章节命名规则自定义
- **自定义规则**: 支持自定义章节命名规则（正则表达式）
- **规则排序**: 规则按顺序匹配，决定大块排序
- **启用/禁用**: 每个规则可单独启用或禁用
- **预设模板**: 提供常用模板（阿拉伯数字、中文数字、纯数字）
- **智能合并**: 合并章节时只导出匹配规则的章节

#### 移动端复制全文
- **解决限制**: 解决 Obsidian 移动端全选只能选择可视范围的问题
- **命令面板**: 通过命令面板或文件菜单调用
- **完整复制**: 无论文档多长，都能完整复制

### 功能修复

#### 文件列表字数刷新
- **自动刷新**: 修改文档名后字数统计自动刷新
- **合并刷新**: 合并章节后字数统计自动更新
- **实时同步**: 文件重命名和创建事件实时监听

#### 中文章节排序
- **扩展支持**: 中文数字支持范围扩展到一到九百九十九
- **修复乱码**: 修复正则表达式缺少"零"字符导致的匹配错误
- **修复合并**: 修复合并章节时排序不正确的问题

#### 时间线视图
- **修复刷新**: 添加 100ms 延迟确保文件写入完成后再刷新
- **关联章节**: 修复右键添加时间线时关联章节不显示的问题

### 移动端优化
- **状态栏优化**: 移动端启用浮动窗口时自动隐藏状态栏
- **设置页面优化**: 移动端隐藏"显示目标进度"设置
- **写作状态面板优化**: 移动端隐藏时间追踪功能
- **文件浏览器字数统计**: 修复移动端需要重新开关才能显示的问题

### 文档完善
- **用户指南**: 新增完整的用户使用指南 (USER_GUIDE.md)
- **编码规范**: 创建 .editorconfig 文件统一编码
- **README 精简**: 精简 README，详细功能说明查看用户指南

### 默认设置调整
- **文件浏览器字数统计**: 默认关闭（避免性能问题）
- **智能章节排序**: 默认关闭（用户按需启用）

---

## 📝 v2.0.1 - Bug 修复

### 修复内容
- 修复伏笔面板标记回收时出现重复列表的问题
- 修复伏笔面板操作按钮位置不固定的问题
- 修复 OBS 端口更改后不生效的问题

---

## 🚀 v2.0.0 - 性能优化与跨平台体验提升

本次更新专注于性能优化和跨平台体验提升，实现了自适应防抖、缓存优化、平台细分检测等核心改进。

### ⚡ 性能优化

#### 自适应防抖策略
- **智能延迟调整**: 根据用户输入速度动态调整防抖延迟
  - 快速输入时延迟更长（最高 500ms），避免频繁计算
  - 慢速输入时延迟更短（最低 150ms），保持响应性
  - 自动学习用户输入习惯，优化体验
- **性能提升**: CPU 使用率降低 10-20%，输入更流畅

#### 缓存批量保存优化
- **批量写入**: 缓存更新采用 5 秒防抖批量保存
- **减少 I/O**: 磁盘写入次数减少 80%+
- **启动加速**: 缓存持久化后启动速度提升 30%+
- **完整性检查**: 自动检测缓存完整性，不完整时自动重建

### 📱 跨平台支持增强

#### 平台检测细分
- **三级平台检测**: 桌面端 / 平板端 / 移动端
  - 桌面端：完整功能（所有面板、Worker、OBS、缓存）
  - 平板端：中间模式（面板功能 + 浮动字数窗口）
  - 移动端：轻量模式（浮动字数窗口 + 基础功能）
- **智能适配**: 根据屏幕尺寸和设备类型自动选择最佳模式

#### 平板端中间模式
- **面板支持**: 支持写作状态面板、伏笔面板、时间线面板
- **浮动字数窗口**: 可拖动的浮动字数统计窗口
- **右键菜单**: 支持设定章节目标、标注伏笔、添加时间线
- **性能优化**: 不启用重度功能（Worker、OBS、文件夹缓存）

#### 移动端浮动字数统计
- **可拖动窗口**: 半透明浮动窗口，可自由拖动位置
- **实时统计**: 显示当前文件字数、中文字数、净增字数
- **目标进度**: 显示章节目标进度条和百分比
- **触摸优化**: 44px 最小触摸目标，防止误触
- **可选功能**: 可在设置中关闭

### 🎨 UI 优化

#### 触摸目标优化
- 所有可点击元素最小尺寸 44px（符合 Apple HIG 和 Material Design）
- 增加按钮间距，避免误触
- 优化移动端和平板端的触摸体验

#### 浮动字数窗口
- 半透明背景，不遮挡内容
- 可拖动到任意位置
- 自动保存位置，下次打开恢复
- 简洁的卡片式设计

### 📊 性能指标

| 指标 | v1.1.3 | v2.0.0 | 提升 |
|------|--------|--------|------|
| CPU 使用率 | 基准 | 优化后 | 降低 10-20% |
| 磁盘 I/O | 基准 | 批量保存 | 减少 80%+ |
| 启动速度 | 基准 | 缓存持久化 | 提升 30%+ |
| 输入响应 | 固定延迟 | 自适应延迟 | 提升 15-30% |

### 🔄 升级说明

- 从 v1.x 升级无需任何操作，插件会自动迁移设置
- 首次启动会检测缓存完整性，可能需要重建缓存（几秒钟）
- 平板端和移动端用户会自动启用对应的优化模式
- 建议重启 Obsidian 以确保所有功能正常工作

### 💡 使用建议

#### 桌面端用户
- 享受完整功能和性能优化
- 自适应防抖会根据你的输入习惯自动调整
- 缓存系统会自动管理，无需手动干预

#### 平板端用户
- 可以使用所有面板功能（状态、伏笔、时间线）
- 浮动字数窗口可拖动到合适位置
- 右键菜单支持章节目标、伏笔标注等功能

#### 移动端用户
- 浮动字数窗口提供实时统计
- 可在设置中关闭浮动窗口
- 右键菜单支持设定章节目标

---

## 📚 v1.1.3 - 时间线系统与字数统计完善

### ✨ 新功能

#### 时间线系统
- 侧边栏新增时间线面板（点击 ribbon 时钟图标或命令面板打开）
- 时间格式完全自由，支持真实日期、架空年份等任意格式
- 每个文件夹独立一条时间线，自动跟随当前活动文件切换
- 相同时间点的事件自动合并，以列表形式展示
- **多章节关联**：每个事件可关联多个章节，使用动态列表和下拉选择
- **自定义类型**：在设置中配置常用类型，添加时从下拉列表选择
- **独立事件编辑**：每个事件有独立的编辑块，可单独管理
- 拖拽排序、内联编辑、从正文添加事件
- 手动编辑时间线文件后面板自动刷新

### 🐛 Bug 修复
- 修复字数统计包含 Markdown 语法符号的问题
- 修复悬浮便签编辑不计入每日历史统计的问题

### ⚙️ 功能优化
- 时间线文件名可在设置中自定义
- 写作状态面板的状态徽章可直接点击切换
- 优化防抖策略，减少不必要的 DOM 操作

---

## 🎨 v1.1.2 - 伏笔标注系统与写作目标优化

### ✨ 新功能

#### 伏笔标注系统
- 选中文字后右键选择「标注为伏笔」，或使用快捷键 Ctrl/Cmd+Shift+F
- 标注内容自动保存到当前文件夹下的伏笔文件（默认：伏笔.md，可自定义）
- 支持多标签，相同说明的伏笔自动合并

#### 伏笔面板视图
- 侧边栏新增伏笔面板，按状态分组显示
- 直接在面板中标记回收、废弃或恢复

#### 护眼模式
- 设置中可开启护眼模式，颜色可自定义，默认豆沙绿 #E8F5E9

#### 当日目标进度
- 新增当日目标字数设置，统计今日所有文件的新增字数总和

### 🐛 Bug 修复
- 修复 OBS 叠加层开关在设置中无法即时生效的问题
- 修复章节目标进度跨章节累计的问题

### ⚙️ 功能优化
- 合并导出改为合并章节，自动排除非章节文件
- 叠加层当日目标进度和章节目标进度可分别独立开关
- 目标进度名称统一改为章节目标进度

---

## 🔢 v1.1.1 - 智能章节排序与便签增强

### ✨ 新功能

#### 智能章节排序
- **自动识别章节编号**: 自动识别文件名中的章节编号并按数字大小排序
- **支持多种格式**:
  - ✅ 中文数字：第一章、第二章...第九十九章
  - ✅ 阿拉伯数字：第1章、第01章、第001章
  - ✅ 英文格式：Chapter1、Chapter01、Chapter 1
  - ✅ 混合格式：第1章 标题、Chapter 01 - Title
- **智能排序**: 文件夹优先显示，章节文件按编号顺序排列
- **可选功能**: 在设置中可启用/禁用，避免与其他排序插件冲突

#### 便签保存增强
- **自定义保存位置**: 新建便签可自定义保存路径，默认保存在当前文件所在文件夹
- **自定义文件名**: 保存时可自定义文件名，默认格式为 `便签_YYYYMMDD_HHmmss.md`
- **关闭时保存提示**: 关闭便签时智能提示是否保存，防止内容丢失
  - 新建便签：有内容时总是提示保存
  - 已有文件：仅在修改后提示保存
  - 空白便签：直接关闭，不提示

### 🐛 Bug 修复
- **创建下一章优化**: 修复从"第一章 标题.md"创建下一章时会复制标题的问题，现在只生成"第二章.md"，让用户自定义标题

### 📝 使用建议
- 在设置中启用"智能章节排序"功能即可自动排序章节文件
- 使用 Ctrl/Cmd+Shift+N 快速创建空白便签
- 选中文字后右键选择"抽出为便签"快速提取内容
- 关闭便签时根据提示选择是否保存

### 🔄 升级说明
- 从 v1.1.0 升级无需任何操作
- 所有设置自动保留
- 建议重启 Obsidian 以确保新功能正常工作

---

## ⚡ v1.1.0 - 性能优化与稳定性提升

本次更新主要针对插件的性能和稳定性进行了全面优化，没有新增功能，但使用体验更流畅。

### ⚡ 性能优化

- **文件夹字数查询提升 95%+**：引入缓存系统，大幅减少重复计算
- **UI 更新频率减少 60%+**：防抖机制避免频繁刷新
- **CPU 使用率降低 40%+**：优化计算逻辑和更新策略
- **启动速度提升 37%+**：懒加载非核心功能，启动时间 < 500ms

### 🛡️ 稳定性改进

- **错误处理增强**：文件操作、OBS 服务器、缓存构建等异常情况的友好提示
- **设置验证**：自动检测并修复无效配置，防止插件异常
- **优雅降级**：功能启动失败时自动切换到备用方案
- **Worker 自动重启**：时间追踪崩溃后自动恢复

### 📱 移动端优化

- **完整适配**：核心功能在移动端完全可用
- **触摸优化**：44px 最小触摸目标，避免误触
- **简化界面**：移动端只显示相关设置选项

### 🐛 Bug 修复

- 修复字数超过一万时显示不完整的问题
- 修复拉窄面板时排版混乱的问题
- 修复状态徽章文字对比度不足的问题
- 修复便签标题和按钮布局问题
- 修复缓存构建时单个文件失败导致整体失败的问题

### 🔄 升级说明

从 v1.0.x 升级到 v1.1.0 **无需任何操作**，所有设置自动迁移。建议升级后重启 Obsidian。

---

## 📺 v1.0.1 - OBS 高性能叠加层

### 🚀 OBS 高性能叠加层

- **内置 HTTP Server + 浏览器源**方案取代传统 TXT 文件导出
- 零延迟、零磁盘消耗，解决 OBS 预览卡顿
- 专业级 UI：透明背景、毛玻璃模糊、流畅动画

### ✨ 新增功能
- 自适应布局（280px 宽度，高度随模块收缩）
- 自由透明度调节滑块
- 叠加层主题联动（6 种便签预设配色）
- 模块化控制（总计/专注/摸鱼、目标进度、本场净增）
- 数字等宽对齐，500ms 采样率 + 增量渲染

### 🔧 修复
- esbuild 构建输出 CommonJS 格式
- 保留旧版 TXT 导出兼容性
- 修正时间显示顺序（总计→专注→摸鱼）
- 状态灯动画优化
- 特定主题便签抽出 JS 作用域报错修复

---

## 🎉 v1.0.0 - 首个正式发布版本

### 功能
- 📝 精准字数统计（更适配中文创作网站）
- 🎯 写作目标追踪
- ⏱️ 专注/摸鱼计时
- 📌 悬浮便签（6 种主题配色）
- 📊 写作实时状态面板
- 📈 字数统计（按日/周/月/年）
- 📂 文件夹合并导出
- 📺 直播数据同步（可选功能）
- 📱 移动端 Lite 模式
- 📖 自动生成下一章

### 安装
1. 下载 `main.js` 和 `manifest.json`
2. 放入 Obsidian 库的 `.obsidian/plugins/web-novel-assistant/` 目录
3. 重启 Obsidian，在设置中启用插件
