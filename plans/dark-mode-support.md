# 双端黑暗模式支持与主题体系统一计划

## Context

ReadAny 桌面端（`packages/app`）与移动端（`packages/app-expo`）均已具备部分主题能力，但存在体系分裂、核心缺陷与体验断层：

- **桌面端（`packages/app`）现状核查**：
  - `packages/app/src/styles/globals.css:3-4` 使用 `@custom-variant dark (&[data-theme="dark"]);`（未匹配后代元素且未包含 `oled`），而 `data-theme` 挂在 `<html>` 上，导致全站 `dark:*` 工具类（`dark:invert`、`dark:text-*`、`dark:bg-*` 等）全部失效。
  - 主题读写分散在 `main.tsx`、`GeneralSettings.tsx`、`AppearancePage.tsx`、`CommandPalette.tsx` 4 处；`system` 模式的 `matchMedia` 监听仅挂载在 `GeneralSettings.tsx:49-59`，设置页关闭后即失效，无法全局响应系统明暗切换。
  - 缺少 `oled` 纯黑主题；深色色板使用 `#121212` / `#1e1e1e`，与移动端/官网（`#1c1c1e` / `#2c2c2e`）不一致。
  - `index.html` 无首屏内联主题初始化脚本，需等待 `i18nReady.then(...)`（`main.tsx:136-149`）后才设置 `data-theme`，冷启动易出现闪白/闪米黄。
  - `App.tsx:22` 的 Sonner `<Toaster>` 未传递 `theme`；`TabBar.tsx`、`DesktopWindowControls.tsx`、`badge.tsx`、`button.tsx`、`LANSyncDialog.tsx`（非二维码区域）存在硬编码浅色 `neutral-*`/`gray-*`/`black/5`。
  - 阅读器无快捷主题切换入口；`FoliateViewer.tsx:2405` 笔记波浪线硬编码 `#000000` 在深色下不可见；PDF 反色 `invert(0.93)` 对应旧色板 `#121212`、仅按亮像素比例分类（白边插图易误反色）且异步判定存在旧主题覆盖竞态；EPUB 的 `*[style*="color: #000"]`（`FoliateViewer.tsx:3701-3706`）会误匹配 `background-color: #000`，且对原书 CSS 容器色与高亮度插图无深色适配。
- **移动端（`packages/app-expo`）现状核查**：
  - `ThemeContext.tsx` 支持 `light / dark / oled / sepia`，但缺少**跟随系统 (`system`)**；默认值为 `sepia`。
  - 启动通过异步 `SecureStore.getItemAsync` 恢复主题（`ThemeContext.tsx:180-186`），存在短暂闪屏风险；`expo-secure-store@~15.0.8` 已提供同步 `SecureStore.getItem`。
  - `darkColors.mutedForeground` 为 `#7c7c82`（在 `#1c1c1e` 上对比度约 4.0:1，略低于 WCAG AA 4.5:1）；`oledColors` 卡片沿用 `#2c2c2e`，层级偏亮。
  - `app.config.js:12` 为 `userInterfaceStyle: "automatic"`，但未在手动切换主题时同步调用 `Appearance.setColorScheme(...)`（React Native 0.81 已内置），导致系统浅色 + 应用深色时原生弹窗、WebView `prefers-color-scheme` 及 iOS 键盘仍为浅色。
  - `ReaderScreen.tsx:1400-1406` 在异步 `loadBook` 内重复发送 `bridge.setThemeColors(...)`（跨 `await startFileServer` 捕获旧主题闭包），可能覆盖独立 `useEffect` 已下发的新主题。
  - 阅读器底部设置面板 `ReaderSettingsPanel.tsx` 缺少主题快捷切换；`reader.template.html:1779` 笔记波浪线同样硬编码 `#000000`；`compensateDarkText`（`reader.template.html:2715-2738`）仅识别 `rgb/rgba` 无法解析十六进制 `#1c1c1e`，且仅在加载时执行、切回浅色不会恢复；PDF 页面分类与异步滤镜同样存在白边误判与竞态问题。
- **已确认的产品决策**：
  1. 范围：桌面端（`packages/app`）+ 移动端（`packages/app-expo`）全量完善；不含 `website/`。
  2. 模式集合：双端统一支持 5 种选项：`system` / `light` / `dark` / `oled` / `sepia`（多语言 key `settings.{system,light,dark,oled,sepia}` 已在 `packages/core/src/i18n/locales/*/settings.json` 齐备）。
  3. 默认值与跟随规则：新用户默认 `system`（OS 浅色 → `light`，OS 深色 → `dark`）；已有本地保存主题的老用户保持不变。主题偏好仅保存在本机，不纳入跨设备同步。
  4. 统一色板：Dark 统一为柔和炭黑系（`#1c1c1e` 背景 / `#2c2c2e` 卡片 / `#333336` 次级表面，深色 `mutedForeground` 提升至 `#a1a1a8` 确保在 `#333336` 上也达到 4.90:1 满足 WCAG AA）；OLED 统一为 `#000000` 背景 + `#161618` 低对比卡片 + `#1e1e21` 次级表面。
  5. 全局统一 + 快捷入口：App UI 与阅读器保持同步；桌面端在 `ReaderToolbar` 增加 5 主题图标 Popover 并补全 `CommandPalette`；移动端在 `ReaderSettingsPanel` 顶部增加 5 主题快捷色块行。
  6. 阅读器渲染：EPUB 深色/纯黑模式下温和覆盖容器硬编码背景/文字色且可逆恢复，图片降亮 `brightness(0.85)`，修复深色下笔记波浪线可见性；PDF 双端统一保守智能反色（`dark: invert(0.89)`、`oled: invert(1)`，自动跳过照片/白边插图/深色页）。

## Approach

### 1. 桌面端统一主题中心与零闪白启动（`packages/app`）

- 新增 `packages/app/src/lib/theme.ts` 作为桌面端唯一主题数据源与状态控制器：
  - 定义 `ThemePreference = "system" | "light" | "dark" | "oled" | "sepia"` 与 `ResolvedTheme = "light" | "dark" | "oled" | "sepia"`。
  - 统一 `STORAGE_KEY = "readany-theme"`；当未保存或值非法时回退为 `"system"`（保留老用户已保存的 `"light" | "dark" | "sepia" | "oled" | "system"`）。
  - 提供 `resolveTheme(pref, prefersDark)`、`getThemePreference()`、`getResolvedTheme()`、`applyThemePreference(pref)`、`initDesktopTheme()` 及基于 `useSyncExternalStore` 的 React Hook `useAppTheme()`（返回 `{ preference, resolvedTheme, isDark, setPreference }`）。
  - **Tauri 原生与 Windows `system` 跟随关键修正**：
    - `applyThemePreference(pref)` 与 `initDesktopTheme()` 在 `preference === "system"` 时**先调用 `await setTauriTheme(null)`**（`@tauri-apps/api/app`，清除原生窗口及 Windows WebView2 配置档的配色覆盖，防止 `tao`/`wry` 跳过系统主题事件或锁死 `matchMedia`），再通过 `await getCurrentWindow().theme()`（`@tauri-apps/api/window`）获取当前系统主题（非 Tauri 环境回退 `window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"`）。
    - 仅当 `preference !== "system"` 时显式调用 `setTauriTheme(isDark ? "dark" : "light")`（`dark` 与 `oled` 映射为原生 `"dark"`，`light` 与 `sepia` 映射为 `"light"`）。
    - `initDesktopTheme()` 在应用根部同时注册 `getCurrentWindow().onThemeChanged(({ payload }) => ...)`（Tauri 原生主通道）与 `window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", ...)`（非 Tauri/浏览器回退），确保 `system` 模式下系统深↔浅双向切换均可实时响应。
- 在 `packages/app/index.html` 的 `<head>` 中加入极简同步内联 `<script>`，在首帧渲染前从 `localStorage` 读取 `"readany-theme"`（默认 `"system"`），按 `matchMedia` 解析并写入 `document.documentElement.setAttribute("data-theme", resolved)`，消除 `i18nReady` 异步挂载前的启动闪白。
- 精简 `packages/app/src/main.tsx`：移除原 50–57 行的 `MutationObserver` 和 139–153 行的散落主题恢复代码，改为模块初始化早期调用 `initDesktopTheme()`。
- 更新 `packages/app/src/App.tsx:22`：通过 `useAppTheme()` 读取 `isDark`，给 `<Toaster>` 传入 `theme={isDark ? "dark" : "light"}`。

### 2. 桌面端 CSS 变体修复、色板统一与硬编码清理（`packages/app`）

- 修改 `packages/app/src/styles/globals.css`：
  - 第 3–4 行修正 Tailwind v4 自定义变体，使后代元素在 `dark` 与 `oled` 下均可命中 `dark:*`：
    - `@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *, [data-theme="oled"], [data-theme="oled"] *));`
    - `@custom-variant sepia (&:where([data-theme="sepia"], [data-theme="sepia"] *));`
  - 更新 `[data-theme="dark"]`（第 53–75 行）为统一柔和炭黑系：
    - `--background: #1c1c1e`、`--foreground: #e8e8ed`、`--card: #2c2c2e`、`--card-foreground: #e8e8ed`、`--popover: #2c2c2e`、`--popover-foreground: #e8e8ed`、`--primary: #e0e0e6`、`--primary-foreground: #1c1c1e`、`--secondary: #333336`、`--secondary-foreground: #e8e8ed`、`--muted: #333336`、`--muted-foreground: #a1a1a8`、`--accent: #363638`、`--accent-foreground: #e8e8ed`、`--destructive: #e53935`、`--destructive-foreground: #ffffff`、`--border: #3d3d40`、`--input: #3d3d40`、`--ring: #818cf8`、`--sidebar: #242426`、`--sidebar-foreground: #e8e8ed`，以及深色高亮变量 `--color-highlight-{yellow,green,blue,pink,purple}`。
  - 新增 `[data-theme="oled"]` 变量块：
    - `--background: #000000`、`--foreground: #e8e8ed`、`--card: #161618`、`--card-foreground: #e8e8ed`、`--popover: #161618`、`--popover-foreground: #e8e8ed`、`--primary: #e0e0e6`、`--primary-foreground: #000000`、`--secondary: #1e1e21`、`--secondary-foreground: #e8e8ed`、`--muted: #1e1e21`、`--muted-foreground: #a1a1a8`、`--accent: #242428`、`--accent-foreground: #e8e8ed`、`--destructive: #e53935`、`--destructive-foreground: #ffffff`、`--border: #2a2a2e`、`--input: #2a2a2e`、`--ring: #818cf8`、`--sidebar: #0c0c0e`、`--sidebar-foreground: #e8e8ed`，以及同深色高亮变量。
  - 将 `.hljs*`（第 297–340 行）与 `.driver-popover*`（第 461–527 行）的 `[data-theme="dark"]` 选择器扩展为 `:is([data-theme="dark"], [data-theme="oled"])`，其中 `.driver-popover` 背景/边框直接引用 `var(--popover)` / `var(--border)` 以自动区分 `dark` 与 `oled`。
  - 移除 `globals.css:440-446` 因旧 `@custom-variant dark` 失效而引入的 `[data-theme="dark"] img[src=...]` 临时兜底规则，并为遗漏 `dark:invert` 的 `packages/app/src/components/reader/NotebookPanel.tsx:344`（`<img src="/note.svg" ...>`）补上 `dark:invert`，统一由 Tailwind `dark:invert` 驱动。
- 清理硬编码浅色组件：
  - `packages/app/src/components/layout/TabBar.tsx:98,107,165`：`border-neutral-200` → `border-border`；`text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800` → `text-muted-foreground hover:bg-accent hover:text-foreground`；关闭按钮 `hover:bg-neutral-200/80` → `hover:bg-accent`。
  - `packages/app/src/components/layout/DesktopWindowControls.tsx:312,328,376`：`text-neutral-500 hover:bg-black/5` → `text-muted-foreground hover:bg-foreground/10 hover:text-foreground`（关闭按钮保留 `hover:bg-red-600 hover:text-white`）。
  - `packages/app/src/components/ui/badge.tsx:11-14`：替换为语义 token（`default: "border-transparent bg-primary text-primary-foreground"`、`secondary: "border-transparent bg-secondary text-secondary-foreground"`、`destructive: "border-transparent bg-destructive text-destructive-foreground"`、`outline: "border-border text-foreground"`）。
  - `packages/app/src/components/ui/button.tsx:18`：`soft` 改为 `"bg-muted text-foreground hover:bg-muted/80"`。
  - `packages/app/src/components/settings/LANSyncDialog.tsx:222`：`bg-gray-400` 改为 `bg-muted-foreground/40`；**显式保留**第 258 行 QR 码外层 `bg-white p-4` 确保扫码识别率。
  - `packages/app/src/components/common/MindmapView.tsx` 核查说明：第 189–219 行为 SVG 导出打印逻辑（故意白底），不改动导出配色；仅检查实时渲染容器确保使用 CSS 变量。

### 3. 桌面端切换入口统一与阅读器快捷切换（`packages/app`）

- `packages/app/src/components/settings/GeneralSettings.tsx`：接入 `useAppTheme()`，移除局部 `useState` / `localStorage` / `matchMedia` 逻辑，展示全部 5 主题选项（`system / light / dark / oled / sepia`）。
- `packages/app/src/components/onboarding/steps/AppearancePage.tsx`：接入 `useAppTheme()`，补齐 `system` 与 `oled` 共 5 个选项，调整网格/换行以适配 5 项不拥挤。
- `packages/app/src/components/command-palette/CommandPalette.tsx:241-277`：改为调用 `applyThemePreference(...)`，补全 `action.theme.system` 与 `action.theme.oled`。
- `packages/app/src/components/reader/ReaderToolbar.tsx`：在右侧操作区（`WordWiseMenu` / `ChapterTranslationMenu` 旁）新增紧凑主题图标按钮（使用已有 `@/components/ui/popover`），点击弹出 5 主题列表（带色点预览与当前勾选态），点击即调用 `setPreference(...)` 全局生效。

### 4. 移动端主题上下文、跟随系统与原生层适配（`packages/app-expo`）

- 修改 `packages/app-expo/src/styles/ThemeContext.tsx`：
  - 拆分类型并保持向后兼容：
    - `export type ThemePreference = "system" | "light" | "dark" | "oled" | "sepia";`
    - `export type ResolvedThemeMode = "light" | "dark" | "oled" | "sepia";`
    - `export type ThemeMode = ResolvedThemeMode;`（保证 `ReaderScreen.tsx`、`use-reader-bridge.ts` 及现有测试 `reader-ai-integration.test.ts:286` 零破坏）。
  - 统一色板：
    - `darkColors.mutedForeground` 从 `#7c7c82` 调整为 **`#a1a1a8`**（在 `#1c1c1e` 上 6.63:1、在 `#2c2c2e` 上 5.43:1、在 `#333336` 上 4.90:1，全部满足 WCAG AA）。
    - `oledColors` 调整为 `{ ...darkColors, background: "#000000", card: "#161618", muted: "#1e1e21", accent: "#242428", border: "#2a2a2e", primaryForeground: "#000000" }`。
  - 默认偏好改为 `"system"`：
    - `useState<ThemePreference>` 初始化函数内优先同步调用 `SecureStore.getItem(STORAGE_KEY)`（包裹 `try/catch` 兼容无原生模块测试环境），读到合法历史值（`light / dark / oled / sepia / system`）则直接使用，否则默认 `"system"`，彻底消除异步加载闪屏。
    - 写入时调用 `SecureStore.setItemAsync(STORAGE_KEY, nextPref).catch(...)`。
  - 结合 `useColorScheme()` 解析实际生效主题：`const mode: ResolvedThemeMode = preference === "system" ? (systemScheme === "dark" ? "dark" : "light") : preference;`。
  - 原生外观同步：在 `useEffect` 中调用 `Appearance.setColorScheme(preference === "system" ? null : isDark ? "dark" : "light")`（判空防测试环境报错）。关键不变量：当 `preference === "system"` 时传入 `null`（原生层转为 `'unspecified'`），避免覆盖 `useColorScheme()` 造成死循环；作用边界为同步 iOS 原生 UI / 弹窗 / WebView / 键盘以及 Android `AppCompatDelegate` 应用壳 / 弹窗 / WebView（Android 软键盘外观由用户安装的输入法如 Gboard / 三星输入法自行决定，不做跨 IME 强控；iOS 若真机实测仍有特定共享 `TextInput` 未跟随 `Appearance.setColorScheme`，仅在该共享输入框组件补充 `keyboardAppearance={isDark ? "dark" : "light"}`，不批量修改 33 处业务文件）。
  - Context 暴露 `{ mode, preference, colors, setMode, isDark }`（其中 `setMode` 接收 `ThemePreference`）。
- 更新切换入口：
  - `packages/app-expo/src/screens/settings/AppearanceSettingsScreen.tsx`：列表补齐 `system` 共 5 项，选中态比对 `preference`。
  - `packages/app-expo/src/components/onboarding/steps/AppearancePage.tsx`：列表补齐 `system` 共 5 项，选中态比对 `preference`。
  - `packages/app-expo/src/screens/reader/ReaderSettingsPanel.tsx`：在 `ScrollView` 顶部（字号设置之前）新增一行 5 主题快捷色块选择器（`system / light / dark / oled / sepia`，展示背景色圆点/系统双色圆点 + 标签 + 选中高亮边框），直接调用 `useTheme().setMode(...)`。
- 修复 `packages/app-expo/src/screens/ReaderScreen.tsx:1400-1406,1476-1485` 异步开书主题竞态：
  - 删除 `loadBook` 内（第 1400–1406 行）重复的 `bridge.setThemeColors(...)` 调用（避免慢速 `startFileServer` 期间用户切换主题后，旧闭包在 `loadBook` 末尾覆盖新主题）。
  - 以第 1476–1485 行的 `useEffect([themeMode, webViewReady])` 作为唯一权威发布者（`reader.template.html:202-203` 的 `currentThemeColors` / `currentThemeMode` 在 `openBook` 前后保持持久）。

### 5. 双端共享阅读器内容深色渲染（`packages/core` + 桌面端 + 移动端）

- 新增共享纯函数模块 `packages/core/src/reader/dark-theme-content.ts`（在 `packages/core/src/reader/index.ts` 导出，并通过 `packages/app-expo/scripts/build-reader.js` 打包注入移动端 `reader.html`，复用 `justified-text.ts` 的双端共享模式）：
  1. **保守 PDF 页面分类器 `classifyPdfPageIsLight(rgbaData, width, height)`**：
     - 统计亮色低饱和像素占比与**非白高饱和/彩色像素占比**；仅当页面以白/浅灰为主且彩色/中灰图画占比极低（纯文字/线条文档页）时返回 `true`，白边大于 55% 的插图页、照片页或深色页一律返回 `false`（跳过反色）。
  2. **统一且可逆的 EPUB 深色配色补偿 `syncEpubDarkModeColors(doc, { isDark, foreground, background })`**：
     - 直接接收明确的布尔参数 `isDark`（不再对背景字符串做 `rgb/rgba` 亮度猜测，彻底解决移动端十六进制 `#1c1c1e` 解析失败与桌面端 `*[style*="color: #000"]` 误匹配 `background-color: #000` 的问题）。
     - 遍历文本与结构容器（`p, div, span, section, article, main, blockquote, ul, ol, li, dd, dt, h1..h6, td, th, caption, figcaption, label, pre, code`），通过 `doc.defaultView.getComputedStyle(el)` 读取级联后的 `color` 与 `backgroundColor`：
       - **保留原书彩色语义**：跳过 `a` 链接以及高饱和度/彩色文字与背景；
       - **温和补偿**：当 `isDark === true` 时，仅将近无彩色暗文字（低亮度 + 低饱和度）补偿为 `foreground`，将近无彩色浅白背景（高亮度 + 低饱和度）设为 `transparent`（`pre` / `code` / `blockquote` 可用柔和深底 `rgba(255,255,255,0.06)`）。
       - **可逆恢复**：在 `WeakMap` / 标记属性记录被修改元素的原始内联 `color` / `background-color` 值与优先级；当切回浅色或护眼（`isDark === false`）时精准还原原内联样式并清除补偿状态。
- **桌面端 `packages/app/src/components/reader/FoliateViewer.tsx` 接入**：
  - `AppTheme` 扩展为 `"light" | "dark" | "oled" | "sepia"`；`THEME_COLORS` 更新为 `dark: { bg: "#1c1c1e", fg: "#e8e8ed", link: "#60a5fa" }`、`oled: { bg: "#000000", fg: "#e8e8ed", link: "#60a5fa" }`。
  - `PDF_THEME_FILTERS` 更新为 `dark: "invert(0.89)"`、`oled: "invert(1)"`。
  - PDF 分类与竞态修复（第 882–942 行）：改用 `classifyPdfPageIsLight`；`reapplyPdfThemeFilters` 中对未分类页（`isLight === undefined`）保持 `"none"` 而非提前反色，并按需触发异步分类；`applyPdfPageThemeFilter` 在 `await waitForPdfPageCanvas(doc)` 返回后**重新读取当前激活主题**（`getAppTheme()`）并校验文档未过期后再写入 `--readany-pdf-filter`，彻底消除加载中切回浅色导致残留反色的竞态。
  - EPUB 样式与生命周期（第 1005–1018, 3642–3716 行）：删除第 3701–3706 行旧 `*[style*="color: #000"]` 规则；在 `buildStyles` 中当 `theme === "dark" || theme === "oled"` 时仅保留图片降亮 `img:not([data-readany-no-dim]) { filter: brightness(0.85); }`；在章节加载及 `data-theme` 切换观察器中对所有已加载文档调用 `syncEpubDarkModeColors(doc, { isDark, foreground, background })`。
  - 章节翻译样式（第 1941–1943 行）：补充基于主题状态或 CSS 变量的深色译文色，不单纯依赖 `prefers-color-scheme`。
  - 笔记波浪线（第 2405 行）：将 `draw(Overlayer.squiggly, { color: "#000000", width: 1.5, writingMode })` 改为 `color: "var(--foreground)"`（已核实 `packages/foliate-js/overlayer.js:150` 使用 `g.setAttribute("stroke", color)`，Overlayer 挂载于 `foliate-paginator` Shadow DOM 内，天然继承 `--foreground`）。
- **移动端 `packages/app-expo/assets/reader/reader.template.html` 接入**：
  - 删除第 2450–2471 行旧 `analyzeCanvasIsLight` 与第 2715–2738 行旧 `compensateDarkText`，改为调用 `window.ReadAnyDarkTheme.classifyPdfPageIsLight` 与 `window.ReadAnyDarkTheme.syncEpubDarkModeColors`。
  - 第 1779 行笔记波浪线：`color: '#000000'` 改为 `color: 'var(--fg)'`。
  - PDF 分类与竞态修复（第 2491–2539 行）：`reapplyPdfThemeFilters` 对未分类页保持 `'none'` 并按需触发分类；`applyPdfPageThemeFilter` 异步完成后重读当前 `currentThemeMode` 与对应滤镜再写入 `--readany-pdf-filter`。
  - EPUB 生命周期（第 2395–2434, 2541–2554, 2740–2793 行）：`injectThemeIntoStyles` 在 `currentThemeMode === 'dark' || currentThemeMode === 'oled'` 时注入 `img:not([data-readany-no-dim]) { filter: brightness(0.85); }`；在 `applyDocStyles`（加载时）与 `setThemeColors`（切换时）两个节点均对当前已加载文档调用 `syncEpubDarkModeColors(doc, { isDark, foreground: bg_or_fg... })`。
  - 改动 `reader.template.html` 与 `build-reader.js` 后，执行 `pnpm --filter @readany/app-expo run build:reader` 重新生成 `packages/app-expo/assets/reader/reader.html`。

## Files to modify

- **共享阅读器深色逻辑（Core）**：
  - `packages/core/src/reader/dark-theme-content.ts`（新建）
  - `packages/core/src/reader/dark-theme-content.test.ts`（新建）
  - `packages/core/src/reader/index.ts`
- **桌面端主题核心**：
  - `packages/app/src/lib/theme.ts`（新建）
  - `packages/app/index.html`
  - `packages/app/src/main.tsx`
  - `packages/app/src/App.tsx`
- **桌面端样式与组件清理**：
  - `packages/app/src/styles/globals.css`
  - `packages/app/src/components/layout/TabBar.tsx`
  - `packages/app/src/components/layout/DesktopWindowControls.tsx`
  - `packages/app/src/components/ui/badge.tsx`
  - `packages/app/src/components/ui/button.tsx`
  - `packages/app/src/components/settings/LANSyncDialog.tsx`
  - `packages/app/src/components/reader/NotebookPanel.tsx`
- **桌面端主题入口与阅读器**：
  - `packages/app/src/components/settings/GeneralSettings.tsx`
  - `packages/app/src/components/onboarding/steps/AppearancePage.tsx`
  - `packages/app/src/components/command-palette/CommandPalette.tsx`
  - `packages/app/src/components/reader/ReaderToolbar.tsx`
  - `packages/app/src/components/reader/FoliateViewer.tsx`
- **移动端主题与阅读器**：
  - `packages/app-expo/src/styles/ThemeContext.tsx`
  - `packages/app-expo/src/screens/settings/AppearanceSettingsScreen.tsx`
  - `packages/app-expo/src/components/onboarding/steps/AppearancePage.tsx`
  - `packages/app-expo/src/screens/reader/ReaderSettingsPanel.tsx`
  - `packages/app-expo/src/screens/ReaderScreen.tsx`
  - `packages/app-expo/scripts/build-reader.js`
  - `packages/app-expo/assets/reader/reader.template.html`（并构建更新 `packages/app-expo/assets/reader/reader.html`）
- **测试**：
  - `packages/app-expo/src/styles/ThemeContext.test.ts`（新建，覆盖 `system` 解析、老用户持久化兼容、`Appearance.setColorScheme` 调用契约，以及**桌面端 `globals.css` + 移动端 `ThemeContext` 成对配色 WCAG AA ≥ 4.5 对比度断言**）

## Verification

1. **自动化检查与构建（全部需退出码 0）**：
   - 移动端重新构建 WebView 阅读器：`pnpm --filter @readany/app-expo run build:reader`
   - 移动端单测（含 ThemeContext 行为与双端色板 WCAG AA 对比度校验）：`pnpm --filter @readany/app-expo test`
   - Core 单测回归（含 `dark-theme-content.test.ts` PDF 分类与 EPUB 可逆补偿）：`pnpm --filter @readany/core test`
   - 桌面端类型检查与构建：`pnpm --filter app build`（运行 `tsc && vite build`）
   - 全仓代码规范检查：`pnpm lint`（运行 `biome check .`）
2. **真机 / 原生 / 视觉验收清单**：
   - **桌面端（含 Windows WebView2 & macOS）**：
     - 冷启动 `system` 模式无闪白，且从手动 `dark`/`light` 切回 `system` 后，操作系统暗↔亮双向切换时 App、Tauri 原生标题栏、Sonner Toast 与已打开阅读器实时跟随（重点验证 Windows 上 `setTheme(null)` 后不再锁死旧主题）。
     - 5 主题（含 OLED 纯黑）在主页/书库/阅读器/笔记/AI 对话/设置页/引导页/命令面板/`ReaderToolbar` 快捷菜单均一致；LAN Sync 二维码保持白底可扫。
     - EPUB：内联样式、外链 CSS 浅底深字、彩色高亮文本、`dark -> light` 实时切回均恢复准确，插图柔和降亮，笔记波浪线清晰可见。
     - PDF：亮底纯文字页正常反色，白边插图/照片页与深色页不反色；加载分类途中切换 `dark -> light` 不残留反色滤镜。
   - **移动端（iOS & Android 真机）**：
     - 新状态启动默认 `system` 且无闪屏；切换系统明暗时 App + StatusBar + NavigationContainer + 阅读器 WebView 实时响应；慢速开书过程中切换主题不被旧闭包覆盖。
     - 手动切换 `dark`/`oled` 时 iOS 键盘、原生弹窗及 Android `AppCompatDelegate` 原生控件与 WebView 同步深色（注：Android 软键盘外观取决于用户当前输入法 IME）；切回 `system` 后恢复跟随系统。
     - `ReaderSettingsPanel` 顶部 5 主题快捷色块、设置页与引导页状态一致；EPUB/PDF/笔记波浪线表现与桌面端一致。

## Pitfalls & Re-plan Triggers

- **已知陷阱**：
  - **Windows WebView2 `setTheme` 锁死**：调用 `setTauriTheme("dark"/"light")` 会写入 WebView2 profile 配色覆盖并抑制系统主题事件；切回 `system` 时必须先调用 `setTauriTheme(null)` 再用 `getCurrentWindow().theme()` + `onThemeChanged` 获取系统主题。
  - **Android `Appearance.setColorScheme` 边界**：`AppearanceModule.kt` 仅同步应用级 `AppCompatDelegate` 夜间模式，无法强制第三方 Android IME 键盘换色；`keyboardAppearance` 为 iOS 专用属性。
  - `packages/app` 没有配置 `vitest` 脚本，桌面端验证依赖 `pnpm --filter app build`（`tsc && vite build`）及在 `core` / `app-expo` 测试中覆盖共享逻辑与 `globals.css` 对比度解析；不要假设存在 `pnpm --filter app test`。
  - `packages/app-expo/assets/reader/reader.html` 是构建产物，必须改 `reader.template.html` 后运行 `build:reader`，不要手改 `reader.html`。
  - `Appearance.setColorScheme` 在 `preference === "system"` 时必须传 `null` 复位为 `'unspecified'`，否则会锁死 `useColorScheme()`。
  - `LANSyncDialog.tsx:258` 的 `bg-white p-4` 是二维码白底，严禁改为深色；`MindmapView.tsx:189-219` 是 SVG 导出打印样式，不要破坏。
- **Re-plan if**：
  - `Overlayer.squiggly` 在 WebView（iOS WKWebView / Android WebView）中对 SVG `stroke="var(--fg)"` 存在兼容性问题（若遇到则改为在 `setThemeColors` 中动态更新已有 squiggly 路径 `stroke` 属性或重新绘制标注）。
  - 移动端 `SecureStore.getItem` 同步调用在真机锁屏/权限异常时抛出未预期错误（需确保 `try/catch` 回退到异步 `getItemAsync`）。
