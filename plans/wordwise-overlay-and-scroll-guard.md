# 生词提示（WordWise）选区异常与翻页卡顿修复方案

## Goal Description

彻底解决开启「生词提示（WordWise）」后出现的两个核心问题（Android WebView 为主要复现端，同时覆盖 iOS WKWebView 与桌面端）：
1. **选区异常与页面横向偏移**：在分页模式下长按或拖动选区手柄经过带生词提示的正文时，选区会异常扩大、跳选甚至跨栏，并触发 WebKit/Blink 的选区自动滚屏，将分页容器横向拽偏（左侧内容被截断、右侧露出下一页）。
2. **翻页与章节加载卡顿**：开启生词提示后，无论是同章节内连续翻页，还是跨章节切换/章末预加载，都存在明显掉帧与停顿感。

---

## Confirmed Decisions

- **渲染架构**：迁移为**零正文 DOM 侵入的独立 Overlay 浮层 + 视口按需虚拟化渲染**。不再向 `doc.body` 注入 `.readany-wordwise` / `.readany-wordwise-rt` 包装节点，正文文本节点保持 100% 原生完整。
- **分页器防偏移保护**：在 `packages/foliate-js/paginator.js` 增加分页模式非手势/非动画期间的横向滚动偏移回正保护，同时保留现有的「拖到边缘停顿自动翻页」能力；并在 `reader.template.html` 的 iOS 选区 `addRange` 重绘前后做双保险保护。
- **双端范围与交互保真**：移动端（`packages/app-expo`，覆盖 Android WebView 与 iOS WKWebView）与桌面端（`packages/app`）同步切换为新 Overlay 引擎；保持现有视觉样式（上方带中置 5px 小三角的细横线 + `0.52em` 中文释义 + 防重叠缩短至 `[;；，、]` / 隐藏 + 第 2+ 栏首行 `columnTop + 1` 防跨栏裁切）和点击体验（点单词本体或上方释义均弹词卡；链接内点单词跳链接、点释义弹词卡；高亮标注优先于单词本体点击但低于上方释义点击；桌面端保留悬浮手型指针）。
- **安卓 Blink 专项优化**：Overlay 词条采用纯 `left`/`top` 绝对定位 + 容器 `contain: layout style`（避免给大量元素创建独立 `transform` 合成层）；Overlay 与 Canvas 测宽统一使用确定的系统 CJK UI 字体栈（不跨 iframe 继承书籍/自定义 `@font-face`）；`paginator.js` 对安卓高 DPR 设备按**单视图最大物理像素**（结合原有总宽度阈值）判断是否切入 `rafAnimateScroll`，并在真机上对比验证。

---

## Root Cause Analysis & Architecture Overview

```mermaid
flowchart TD
  subgraph Before["现状（根因）"]
    B1["injectWordWise 修改正文 DOM<br/>每个生词包 span + display:block/absolute/user-select:none 子节点"] --> B2["Android Blink / iOS WKWebView<br/>选区命中与拖动错乱，选区暴涨并跨栏"]
    B2 --> B3["内核 TouchSelectionController 自动横向滚屏<br/>paginator 未回正 → 页面卡在半页"]
    B4["每次翻页 relocate → 对全部已加载章节<br/>执行 layoutWordWiseGlosses"] --> B5["全章 500~1000+ 生词循环内交替读写 DOM<br/>每翻一页触发数百次强制同步重排"]
    B6["render() 总是 await 词典<br/>line-height: 2.55 晚于首次分页生效"] --> B7["ResizeObserver 触发整章二次排版"]
    B8["全章节点 transform + 行距膨胀<br/>Android 高 DPR 触及 Blink GPU 大纹理上传阈值"] --> B9["翻页动画掉帧停顿"]
  end

  subgraph After["重构后（目标架构）"]
    A1["纯内存扫描 Text 节点<br/>正文 DOM 零侵入（doc.body 100% 原生）"] --> A2["选区与关闭生词提示时完全一致<br/>无需 preserveContentRanges"]
    A3["paginator.js 非翻页/非动画期<br/>scrollLeft 偏离 #scrollBounds 立即回正"] --> A4["彻底杜绝页面被选区拽偏"]
    A5["独立 Overlay 浮层（挂载在 paginator View #element）<br/>视口 ±1 页块级裁剪 + Canvas 测宽 + left/top 批量写入"] --> A6["单次翻页 < 2ms、零强制同步重排<br/>离屏预加载章节 0ms 布局"]
    A7["同步读取已缓存词典<br/>load() 阶段同步注入 line-height"] --> A8["新章节一次排版到位"]
    A9["Android DPR 感知物理像素阈值<br/>自动切入 rafAnimateScroll"] --> A10["大章节高 DPR 翻页顺滑"]
  end
```

当前代码路径中的具体根因定位：
- `packages/core/src/wordwise/dom.ts`：
  - `injectWordWise`（第 184–210 行）将每个命中的单词拆分为 `<span class="readany-wordwise">word<span class="readany-wordwise-rt"></span></span>`，且 `.readany-wordwise-rt` 使用 `display: block; position: absolute; -webkit-user-select: none; pointer-events: auto; transform: translate(...)`（第 66–81 行），直接破坏移动端的原生选区拖动连续性；
  - `layoutWordWiseGlosses`（第 319–436 行）在每次调度时先遍历全章所有 `.readany-wordwise` 清除样式/属性，再逐词交替读取 `range.getClientRects()` / `rt.getBoundingClientRect()` / `block.getClientRects()` 并写入 `setAttribute` / `style.setProperty`，触发数百次强制同步重排（Layout Thrashing）。
- `packages/core/src/wordwise/reader.ts`：
  - `relocate`（第 134–152 行）每次翻页对 `this.sections.values()` 中**所有已加载章节**调用 `scheduleWordWiseLayout(doc)`；
  - `render`（第 212 行）每次加载章节都 `await loadWordWiseDictionary(...)`，即便词典已在内存，仍会延后一个微任务才注入 `line-height: 2.55`，晚于 `foliate-js/paginator.js` 的 `View.load()` 初次 `render(layout) -> columnize()`，引发二次重排。
- `packages/foliate-js/paginator.js`：
  - `#container` 的 `scroll` 监听（第 1181–1238 行）在非滑动/非翻页动画期间不检查 `containerPosition` 是否偏离 `#scrollBounds[0]`，导致内核选区自动滚动后页面停留在半页；
  - `#scrollTo`（第 2435 行）的 `RAF_ANIMATE_SCROLL_THRESHOLD = 20000` 仅按 CSS 像素比较 `#renderedViewSize`，未考虑 Android 高 DPR 设备的实际纹理像素尺寸。
- `packages/app-expo/src/screens/ReaderScreen.tsx` 与 `packages/app-expo/assets/reader/reader.template.html`：
  - `ReaderScreen.tsx` 第 733、1039、1366 行与 `reader.template.html` 第 1666、1845 行：`openBook` 未携带初始 `wordWise` 配置，而是等首章触发 `load` → `markLoaded()` → RN `onLoaded`（`loading = false`）后才异步下发 `configureWordWise`，导致 Android 冷开书首屏无法命中同步样式预置与词典并行预热；
  - `reader.template.html:2882–2894` 的标注/笔记点击判断先于第 2900 行 WordWise 点击返回，会遮蔽位于高亮标注上方的释义点击；
  - `WordWiseReader` 构造时传入 `preserveContentRanges`（`reader.template.html:1849`、`FoliateViewer.tsx:964`），每次注入/更新都执行全量标注 CFI 往返还原与 Overlayer 重绘；
  - 桌面端与移动端点击判定强耦合正文中的 `.readany-wordwise` / `.readany-wordwise-rt` DOM 节点。

---

## Proposed Changes

### 1. Core 词典同步缓存（`packages/core/src/wordwise/dictionary.ts`）

#### [MODIFY] [dictionary.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/wordwise/dictionary.ts)
- 在 `dictionaries` Promise 缓存之外增加同步缓存 `loadedDictionaries = new Map<string, WordWiseDictionary>()`；当 `loadWordWiseDictionary(url)` 解析并校验成功时写入 `loadedDictionaries.set(url, dictionary)`，重置 `dictionaries = new Map()` 时同步清空 `loadedDictionaries`。
- 新增导出 `getLoadedWordWiseDictionary(url: string): WordWiseDictionary | undefined`，供 `WordWiseReader.render()` 走同步快路径。

---

### 2. Core 零侵入 Overlay 引擎（`packages/core/src/wordwise/dom.ts`）

#### [MODIFY] [dom.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/wordwise/dom.ts)
1. **内存态数据结构（`WeakMap<Document, WordWiseDocState>`）**：
   - `WordWiseDocOccurrence`：保留 `{ id, word, lemma, gloss, aiGloss?, sentence, level, phonetic, detail, isCustom?, textNode: Text, startOffset: number, endOffset: number, block: Element }`。
   - `WordWiseHitTarget`：保存当前可见区域已渲染词条的 `{ occ, wordRects: DOMRect[], glossRect: DOMRect, isLinked: boolean }`（坐标为 iframe 文档视口坐标系）。
   - `WordWiseDocState`：保存 `occurrences`、`byBlock: Map<Element, WordWiseDocOccurrence[]>`、`overlay: HTMLElement`、`renderedItems: Map<string, { item: HTMLElement; gloss: HTMLElement; caret: HTMLElement }>`、`hitTargets: WordWiseHitTarget[]`、`lastLayoutKey: string`、`glossVersion: number`、`rescanArgs`（用于外部插件改动文本节点后自愈重扫）、`cleanup: () => void`。

2. **零侵入扫描与行高样式注入**：
   - 新增导出 `prepareWordWiseStyle(doc: Document, lineHeight?: number)`：当首章词典仍在异步加载时，若 `doc.body` 包含拉丁字母（`/[A-Za-z]{2,}/`），同步先写入 `<style id="readany-wordwise-style">` 并设置 `data-readany-wordwise="on"`，防止首次加载闪烁和二次分页；若最终 0 命中则自动清理。
   - 重写 `injectWordWise(...)`：
     - **零正文 DOM 改动**：沿用 `TreeWalker(doc.body, 4)` 扫描文本节点并按 `BLOCK` 分组，完整保留原有词形还原、等级过滤、已认识词过滤、自定义词、连字符词、句中专有名词过滤逻辑，但**不再创建任何 `.readany-wordwise` / `.readany-wordwise-rt` 到 `doc.body`**，`doc.body.innerHTML` 保持 100% 原生不变。
     - 一次性写入 `<style id="readany-wordwise-style">`（直接合并 `lineHeight`），保留现有行高覆盖与 `.vrtl`/`.vltr` 排除规则，移除旧的 `.readany-wordwise` 正文样式，增加 `:root[data-ww-hover] body { cursor: pointer; }`。
   - **Overlay 容器挂载与共享字体环境**：
     - 定义统一的明确 CJK UI 字体栈常量 `WORDWISE_GLOSS_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif'`，供 ShadowRoot 内 `.readany-wordwise-gloss` 渲染与同源离屏 Canvas 2D 测宽共同使用，彻底避免外层 ShadowRoot 无法继承 iframe 内自定义/书籍 `@font-face` 导致的测宽偏差与字体回退错位（仅从 `doc` 读取 `fontSize` 与前景色 `color`）。
     - 创建 `<div class="readany-wordwise-layer" aria-hidden="true">`：
       - 若 `doc.defaultView?.frameElement?.parentElement` 存在（即 `foliate-paginator` 中 `View.#element`，与 `#iframe` 和 `#overlayer` 同级），挂载到该父节点，保证与 iframe 坐标 1:1 对齐且 60fps 随翻页动画同步移动；向 `host.getRootNode()`（ShadowRoot 或 Document）一次性注入 `<style id="readany-wordwise-overlay-style">`（定义 `.readany-wordwise-layer` `position: absolute; inset: 0; pointer-events: none; user-select: none; -webkit-user-select: none; overflow: hidden; contain: layout style; z-index: 1;`，以及 `.readany-wordwise-gloss` 与 `.readany-wordwise-caret` 的纯 `left`/`top` 定位样式与 `WORDWISE_GLOSS_FONT_FAMILY`）。
       - 若无 `frameElement`（如 JSDOM/HappyDOM 单测环境），降级挂载到 `doc.documentElement`（位于 `doc.body` 之外，`doc.body.innerHTML` 仍零改动）。
   - **事件监听与显式失效链路**：
     - 注册 `win.resize`、`doc.fonts.loadingdone`（回调内先调用 `invalidateWordWiseLayout(doc)` 清空 `lastLayoutKey` 再调度布局）；
     - 若存在滚动外层容器（`frameElement?.parentElement?.parentElement`），注册 passive `scroll` 监听，使滚动模式（`flow="scrolled"`）滑动时实时触发视口增量布局；
     - 桌面端注册 `pointermove`（仅 `pointerType === "mouse"`，rAF 节流）对当前 `hitTargets` 做坐标命中，切换 `:root[data-ww-hover]`。所有监听在 `removeWordWise(doc)` 中统一清理。
     - 导出 `invalidateWordWiseLayout(doc: Document)`：清空 `state.lastLayoutKey` 并调度布局，供 `syncWordWiseStyle`（行距/字号/主题/样式覆写变化）、`updateWordWiseGlosses`、`hideWordWiseLemma` 等全部真实样式/视图变更链路调用。

3. **视口按需虚拟化 + 三阶段零重排布局 `layoutWordWiseGlosses(doc, options?)`**：
   - 跳过竖排文档（`.vrtl` / `.vltr`）。
   - **视口裁剪（±1 页缓冲）**：根据 `frameElement.getBoundingClientRect()` 与外层容器视口尺寸计算 iframe 本地可见窗口，并在翻页方向两端各加 **1 页缓冲**（确保手指拖拽滑页时相邻页释义已就绪、零闪现）。若整章完全落在 ±1 页缓冲之外（例如远端预加载章节），清空 Overlay 节点与 `hitTargets` 并立即返回（0ms）。
   - **DOM 有效性探针与完整 LayoutKey 短路**：
     - 在 `lastLayoutKey` 短路前，先检查可见/已渲染词条的 `textNode.isConnected` 探针（若外部如 Ruby 注音替换了文本节点则立刻触发失效/重扫，不走旧缓存短路）；
     - 将量化后的可见窗口、`frameRect` 尺寸、`rootBounds`、`columnLayout`、正文 `fontSize` / `lineHeight` / `color` 与 `glossVersion` 组合成 `lastLayoutKey`，全部未变化时直接返回（0ms）。
   - **Phase 1（纯读，零写）**：
     - 读取 `root`/`body` 计算样式与 `rootBounds`。
     - 遍历 `byBlock` 调用 `block.getBoundingClientRect()`，仅筛出与 ±1 页缓冲相交的少量块（约 3–10 个段落）。
     - **跨多栏超长段落二分裁剪**：针对 TXT 转 EPUB（`packages/core/src/utils/txt-to-epub.ts:365`）等单 `<p>` 跨越多栏、单块命中词数 `> 40` 的场景，对该块内的有序 `occurrences` 用 `Range.getBoundingClientRect()` 执行起止位置二分查找（仅约 `2 * log2(M)` 次读操作），只保留落入 ±1 页缓冲的词条，避免单块长段退化为整段全量测量。
     - 复用单个 `Range` 仅对裁剪后的可见词条（约 15–45 个）调用 `range.getClientRects()`，并按父元素缓存 `getComputedStyle`（`fontSize` / `color`）。
   - **Phase 2（纯 JS 计算，零 DOM 读写）**：
     - 使用共享离屏 Canvas 2D `measureText()`（使用与 Overlay 相同的 `WORDWISE_GLOSS_FONT_FAMILY` 按 `fontSize + gloss` 缓存宽度；无 Canvas 2D 环境如 JSDOM 走确定性字符宽度估算，并支持单测注入测宽器）测算释义宽度。
     - 完整保留既有排版规则：分栏与块边界夹紧、同行 `col:band` 碰撞检测、优先缩短较长释义至首个 `[;；，、]` 前、仍放不下则隐藏、第 2+ 栏首行 `columnTop + 1` 防跨栏裁切、跨行断词（`fragments.length > 1`）不绘制上方横线小三角。
     - 产出现场绘制列表 `placedItems` 与 `hitTargets`。
   - **Phase 3（单次批量写 Overlay）**：
     - 通过 `renderedItems` Map 复用/更新/回收 Overlay 内的词条节点，全部使用纯 `left`/`top` 像素定位（**不使用 per-item `transform`**），100% 还原上方带 5px 向上 45° 小三角的细横线与 `0.52em`、`opacity: 0.78` 中文释义。
     - 更新 `state.hitTargets`，设置 `root.setAttribute("data-ww-ready", "")`。

4. **坐标命中检测与内存态更新**：
   - 新增导出 `hitTestWordWise(doc: Document, point: { x: number; y: number }, target?: EventTarget | null)`，返回 `{ hitArea: "gloss" | "word"; tap: WordWiseTap } | undefined`：
     - 仅遍历当前页 `hitTargets`（约 15–45 项）；
     - 优先检测 `glossRect`（带 4px 垂直 / 3px 水平触摸容差），命中释义区域时即使单词位于 `<a>` 链接内也触发 WordWise 词卡；
     - 其次检测 `wordRects`，若点击落在 `a[href], button, input, select, textarea` 内则放行原生交互，否则返回 `WordWiseTap`。
   - 更新 `getWordWiseTap(doc, target, _dictionary, point?)` 走 `hitTestWordWise`（保留既有导出签名）。
   - `hideWordWiseLemma`、`updateWordWiseGlosses`、`removeWordWise` 均只操作内存态与 Overlay，`glossVersion++` 后调度布局，绝不修改 `doc.body`。

---

### 3. Core Reader 调度器（`packages/core/src/wordwise/reader.ts`）

#### [MODIFY] [reader.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/wordwise/reader.ts)
- `render(section)` 改为**同步快路径优先**：
  - 先通过 `getLoadedWordWiseDictionary(options.dictionaryUrl)` 检查同步缓存；命中则直接同步调用 `injectWordWise(...)`，使行高样式与扫描在 `paginator.js` 初次 `columnize()` 之前一次性生效，彻底消除二次排版。
  - 若首章词典尚未缓存，先同步调用 `prepareWordWiseStyle(section.doc, this.lineHeight)`，待异步加载完成后再执行 `injectWordWise(...)`。
- 新增 `refresh(doc: Document)`：当外部功能（如移动端/桌面端 Ruby 拼音注音注入或移除）替换正文文本节点后，对对应 `section` 重新执行扫描、递增 `section.version = ++nextDocVersion`、清空旧 `requestedVersion` 并调用 `notifyWhenReady()`，确保 AI 语境释义的 `docVersion` 与 `occ.id` 严格同步，不会将旧版 ID 错配到重扫后的章节。
- `setLineHeight(lineHeight)` 中调用 `syncWordWiseStyle(doc, lineHeight)` 时自动失效 `lastLayoutKey` 并重算可见页坐标。
- `tap(doc, target, point?)` 与新增 `hitTest(doc, point, target?)` 透传坐标给 `dom.ts`。
- 保留构造器第 3 参数 `mutate` 的可选默认值以保持向后兼容，但不再依赖 `preserveContentRanges`。

---

### 4. Foliate 分页器防偏移与安卓 DPR 优化（`packages/foliate-js/paginator.js`）

#### [MODIFY] [paginator.js](file:///Users/yangchen/Code/myGithub/ReadAny/packages/foliate-js/paginator.js)
1. **分离 `#expectedScrollPosition` 与 `#scrollBounds`，并保护 `touchend -> snap` 的 rAF 窗口**：
   - 新增私有字段 `#expectedScrollPosition = null` 与 `#pendingSnap = false`（**不改变 `#scrollBounds` 的计算时机**，因为 `this.atStart`/`this.atEnd` 在 `paginator.js:3036–3047` 依赖写入后的 `this.#renderedPage`，必须继续在 `this.containerPosition = offset` 之后计算 `#scrollBounds`）：
     - 在 `#scrollTo` 的无动画分支（第 2478 行）：先设 `this.#expectedScrollPosition = offset`，再赋值 `this.containerPosition = offset`，**最后**再更新 `this.#scrollBounds = [offset, this.atStart ? 0 : size, this.atEnd ? 0 : size]`。
     - 在 `#scrollTo` 的两个动画结束回调（第 2440 行、第 2473 行）：先设 `this.#expectedScrollPosition = offset`，再更新 `this.#scrollBounds`，再设 `this.#isAnimating = false`。
     - 在 `#loadAdjacentSection` 的 `isPrepend` 滚动补偿（第 2811 行）：补偿 `this.containerPosition` 前同步更新 `this.#expectedScrollPosition = nextPos`（并在赋值后若 `!this.scrolled && this.#scrollBounds` 同步更新 `this.#scrollBounds[0] = nextPos`）。
     - 在 `#onTouchEnd()`（第 2294–2311 行）：调度 `requestAnimationFrame` 前先设 `this.#pendingSnap = true`，再清 `this.#touchScrolled = false`；在 `rAF` 回调开头以及 `#onTouchStart` / `#onTouchCancel` 中清 `this.#pendingSnap = false`，消除手指抬起到 `snap()` 执行之间 1 帧的误回正窗口。
2. **分页模式横向防偏移守卫**：
   - 在 `this.#container.addEventListener('scroll', ...)` 开头（第 1181 行附近）增加守卫：
     ```js
     if (
       !this.scrolled &&
       !this.#isAnimating &&
       !this.#touchScrolled &&
       !this.#pendingSnap &&
       !this.#stabilizing &&
       !this.#filling
     ) {
       const expected = this.#expectedScrollPosition
       if (typeof expected === 'number' && Math.abs(this.containerPosition - expected) > 1) {
         this.containerPosition = expected
         return
       }
     }
     ```
   - 保留现有滑屏翻页（`#touchScrolled` + `#pendingSnap`）、点击/边缘停顿翻页（`#scrollTo` 先更新 `#expectedScrollPosition` / `#isAnimating`）、章节预加载（`#filling`），仅拦截选区拖动或内核重绘导致的意外横向偏移。
3. **安卓高 DPR 单视图纹理阈值保护**：
   - `cssAnimateScroll`（`paginator.js:28–53`）对每个 child view 分别施加 `transform` 合成，而 `#renderedViewSize`（第 2083 行）是所有已加载 view 的宽度之和。
   - 在 `#scrollTo`（第 2435 行附近）保留原有 `this.#renderedViewSize > RAF_ANIMATE_SCROLL_THRESHOLD` 条件，同时仅对安卓端增加**单视图最大物理宽度**判断（避免多章预加载叠加导致短章误切）：
     ```js
     const isAndroid = /Android/i.test(navigator.userAgent)
     let maxViewSize = 0
     if (isAndroid) {
       for (const [, view] of this.#views)
         maxViewSize = Math.max(maxViewSize, view.element.getBoundingClientRect()[this.sideProp])
     }
     const exceedsAndroidLayerLimit =
       isAndroid && maxViewSize * Math.max(1, globalThis.devicePixelRatio || 1) > RAF_ANIMATE_SCROLL_THRESHOLD
     if (this.#renderedViewSize > RAF_ANIMATE_SCROLL_THRESHOLD || exceedsAndroidLayerLimit) {
       // 使用 rafAnimateScroll，并在 Android 真机上对比验证阈值收益
     }
     ```

---

### 5. 移动端阅读器接入（`packages/app-expo`）

#### [MODIFY] [ReaderScreen.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/screens/ReaderScreen.tsx) & [use-reader-bridge.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/hooks/use-reader-bridge.ts)
- **冷开书首屏配置下发时序修复**：在 `ReaderScreen.tsx:1355–1385` 调用 `bridge.openBook(...)` 前，`serverUrl` 已就绪。当 `wordWiseEnabled` 为真时，直接通过 `getWordWiseDictionaryUrl(serverUrl)` 解析 `dictionaryUrl`（失败静默回退为空串）并随 `openBook` 的 `wordWise` 字段一并传入 WebView，使首章 `load` 触发时 `wordWiseReader` 已持有完整配置，能够同步执行 `prepareWordWiseStyle` 并与开书并行预热词典，彻底消除 Android 冷开书首屏的二次排版闪烁。

#### [MODIFY] [reader.template.html](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/assets/reader/reader.template.html)
- **首屏接收初始 WordWise 配置**：在 `openBook` 处读取 `wordWiseOptions = msg.wordWise ?? null`，在 `el.init(...)` 之前调用 `wordWiseReader.configure(wordWiseOptions)`。
- **移除 `preserveContentRanges`**：第 1847–1849 行初始化 `WordWiseReader` 时不再包裹 `el.preserveContentRanges(doc, index, mutate)`。
- **统一点击分发优先级（`gloss → 标注/笔记 → word → 链接/翻页`）**：第 2882–2908 行 `attachTapListener` 中：
  1. 先调用 `const wordWiseHit = wordWiseReader?.hitTest(doc, { x: touch.clientX, y: touch.clientY }, target)`；
  2. 若 `wordWiseHit?.hitArea === 'gloss'`，立即触发 `postToRN('wordwise-tap', wordWiseHit.tap)` 并返回（不被下方高亮标注/笔记遮蔽）；
  3. 否则执行原有 `hitAnnotation` / `noteRangeHit` 分支（第 2882–2894 行）；
  4. 否则若 `wordWiseHit?.hitArea === 'word'`，触发 `postToRN('wordwise-tap', wordWiseHit.tap)` 并返回（链接/表单控件已在 `hitTestWordWise` 内放行）；
  5. 其余走原有链接与翻页逻辑。
- **Ruby 拼音注音联动刷新**：在 `load` 内 `doInjectRubyAnnotations(doc, _rubyMode)`（第 1687 行）以及动态切换 `doInjectRubyAnnotations` / `doRemoveRubyAnnotations` 后调用 `wordWiseReader?.refresh(doc)`。
- **iOS 选区 `addRange` 滚动位置双保险**：第 3128–3137 行 `sel.removeAllRanges()` / `sel.addRange(range)` 前后，在分页模式下记录并校验恢复分页容器位置，防止重绘瞬间拉偏页面。
- 运行 `pnpm --filter @readany/app-expo run build:reader` 重新生成 [reader.html](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/assets/reader/reader.html)。

---

### 6. 桌面端阅读器接入（`packages/app`）

#### [MODIFY] [FoliateViewer.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app/src/components/reader/FoliateViewer.tsx)
- **移除 `preserveContentRanges`**：第 962–965 行初始化 `WordWiseReader` 时移除 `view.preserveContentRanges(...)` 包装。
- **坐标命中替代 DOM 类名查找**：第 2628–2653 行 `handlePointerUp` 中：
  - 当 `ev.button === 0 && !hadSelectionOnPointerDown.current && doc.getSelection()?.isCollapsed` 时，调用 `const hit = wordWise.current?.hitTest(doc, { x: ev.clientX, y: ev.clientY }, targetEl)`；
  - 若 `hit?.hitArea === "word"`，先检查 `overlayer?.hitTest({ x: ev.clientX, y: ev.clientY })`，若命中用户高亮标注则优先走标注逻辑；若 `hit?.hitArea === "gloss"` 或未命中标注，则弹出 WordWise 词卡并标记 `handledWordWiseTap = true`。
- **Click 拦截器简化**：第 2861 行 `if (!handledWordWiseTap || !targetEl?.closest(".readany-wordwise")) return;` 简化为 `if (!handledWordWiseTap) return;`。
- **Ruby 拼音注音异步注入联动**：第 2165 行 `injectRubyAnnotations(detail.doc as Document, rubyMode)` 及动态切换 Ruby 注音完成后调用 `wordWise.current?.refresh(doc)`，同步失效旧文本节点引用并递增 `docVersion`。

---

### 7. 自动化测试（`packages/core/src/wordwise/__tests__/wordwise.test.ts`）

#### [MODIFY] [wordwise.test.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/wordwise/__tests__/wordwise.test.ts)
- 更新 DOM 断言：验证开启 WordWise 后 `doc.body.innerHTML` 保持 100% 原样，所有释义与三角短横线渲染在 `.readany-wordwise-layer` 中，且无正文 `<span>` 包装。
- 更新点击与链接测试：验证 `hitTestWordWise` / `getWordWiseTap` 坐标命中（点单词本体、点上方释义、隐藏词条不可点、链接内点单词放行原生点击而点上方释义弹词卡）。
- 新增专项回归测试：
  1. 视口 ±1 页虚拟化裁剪、`lastLayoutKey` 缓存短路，以及单块超长多栏段落（如 TXT 转 EPUB）的二分裁剪；
  2. `WordWiseReader` 命中同步词典缓存时同步完成扫描与样式注入；
  3. 外部插件（如 Ruby 拼音）替换正文 `Text` 节点后通过 `refresh(doc)` 与 detached 探针自动重扫并递增 `docVersion` 同步 AI 版本；
  4. `paginator` 分页模式下验证三组状态机不变量：① 即时翻页后 `#scrollBounds` 基于新页 `atStart`/`atEnd` 正确生成；② `touchend -> rAF(snap)` 窗口内不会误触发回正；③ 非手势/非动画期间 `scrollLeft` 意外偏离 `#expectedScrollPosition` 时自动回正。

---

## Pitfalls & Re-plan Triggers

1. **Shadow DOM 样式与字体隔离**：`foliate-paginator` 的 `View.#element` 位于 ShadowRoot 内，外部 `document.head` 与 iframe 内的自定义 `@font-face` 均不会透传到 ShadowRoot；Overlay 样式必须注入到 `host.getRootNode()`，且绘制与 Canvas 测宽统一使用确定的系统 CJK UI 字体栈 `WORDWISE_GLOSS_FONT_FAMILY`。
2. **竖排书与固定版式**：竖排章节（`.vrtl` / `.vltr`）和固定版式书籍（PDF / Fixed EPUB）必须跳过 WordWise Overlay 与行高覆盖。
3. **动态样式与外部 DOM 变更失效**：切换主题、字号、行距、自定义字体或 Ruby 注音时，通过 `syncWordWiseStyle` / `invalidateWordWiseLayout` / `refresh` 显式失效 `lastLayoutKey` 并同步 `docVersion`，防止旧坐标残留或 AI 释义错配。
4. **单测环境局限性**：HappyDOM/JSDOM 下 `canvas.getContext("2d")` 返回 `null` 且无真实多栏布局引擎，单测仅能验证 mock 几何与状态机逻辑；必须配合真实浏览器与 Android 真机完成多栏边界与性能验收。
5. **移动端产物同步**：改动 `core/wordwise`、`foliate-js/paginator.js`、`reader.template.html` 后必须重新运行 `build:reader` 生成 `reader.html`。

---

## Verification Plan

### Automated Tests & Builds
```bash
pnpm --filter @readany/core exec vitest run src/wordwise/__tests__/wordwise.test.ts
pnpm --filter @readany/core test
pnpm --filter @readany/app-expo run build:reader
pnpm --filter app build
pnpm lint
```

### Real Browser & Device Verification
1. **Android WebView 真机（核心验收端）& iOS WKWebView**：
   - **选区与防偏移**：开启生词提示后，长按带生词提示的单词、跨多个生词拖动选区手柄、拖到靠近页边距的位置：确认选区平滑精准不跳选，页面绝不横向偏移半页；验证边缘停顿自动翻页与正常左右滑屏翻页（含第 1 页与末页边界）均不被误回正拦截；工具栏高亮/笔记/复制/翻译/加入生词提示均正常。
   - **性能基线对比**：记录改造前/后在 Android 真机上的关键耗时对比——① 冷开书首屏是否仍出现二次排版闪烁；② 常规章节连续翻页帧率与耗时；③ 跨多栏超长段落（如 TXT 导入章节）翻页耗时；④ 连续滚动模式滑动流畅度；⑤ 验证安卓单视图 DPR 物理像素阈值切换 `rafAnimateScroll` 的实际体感收益。
   - **点击优先级与联动**：验证 `gloss → 高亮标注/笔记 → word → 链接/翻页` 优先级；标为已认识即时隐藏该词释义；开启/关闭 Ruby 拼音注音、切换深色/护眼主题、调节字号/行距、开启 AI 语境释义均无坐标错位。
2. **桌面端真实浏览器（app）**：
   - 验证单栏/双栏（spread）跨栏边界与首行 `columnTop + 1` 裁切、框选文字、悬浮手型指针、单击单词/释义弹词卡、高亮标注与生词提示共存、Ruby 异步注入联动以及滚动翻页流畅度。
