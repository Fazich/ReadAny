# 书籍滚动模式卡顿与跳跃修复方案

## Goal Description

彻底解决阅读器在连续滚动模式（`flow="scrolled"`）下的四类核心问题（Android 移动端为主要复现端，同时覆盖 iOS WebView 与桌面端 `packages/app`）：
1. **触摸滑动与惯性掉帧/回弹**：手指拖动不跟手、轻甩（fling）卡顿、滑超一屏抬手后瞬间弹回旧位置或误触整页/跨章跳转。
2. **跨章边界跳跃**：滑到接近章节开头或结尾（预加载上一章/下一章）时，画面突然往回跳或往前猛跳一大段。
3. **无故跳回旧位置**：滚动停下或继续滑动时，页面突然回弹到之前的阅读位置或跳整页。
4. **富内容场景卡顿与位移**：在包含插图、生词提示（Word Wise）、划线/批注或章节翻译的页面滚动时明显掉帧或发生位置偏移。

---

## Confirmed Decisions

1. **恢复原生合成线程滚动 + 保留书写方向边界越界切章**：连续滚动模式（`flow="scrolled"` 且无 `no-continuous-scroll`）不再拦截 `touchmove`（`e.preventDefault()`）或运行 JS 惯性循环，全面交由浏览器/WebView 合成线程处理原生 60/120fps 滑动与 fling；仅使用轻量 `{ passive: true }` 触摸监听跟踪 `#isTouching` 并检测**不同书写方向边界**（如横排↔竖排章界）的显式越界拖拽切章。单章离散非连续滚动（`no-continuous-scroll`，如竖排回退）仍保留边缘切章手势与修正后的 JS 惯性逻辑。
2. **上方预加载/回收锚定与安全回收**：修复向上 prepend 预加载锚定（`#loadAdjacentSection`）与 `#goTo` 复用视图 `reanchor: !this.scrolled`；同时在非触摸、非动画、滚动静止（250ms 防抖窗口）且上方保留 ≥ 8 屏缓冲（与 5 屏向后预加载阈值保持 3 屏迟滞，避免乒乓振荡）时，安全回收上方 > 10 屏的远离章节——**在移除 DOM 前先捕获 `posBefore`**，再一次性精确写入扣减后的目标 `containerPosition`，避免浏览器提前钳制 `scrollTop` 导致的双重扣减。
3. **全链路动态内容优化与“平滑阅读”文案对齐**：同步实施跨 iframe `View.expand()` 高度变化补偿（同高也保留 rAF 合并 `Overlayer.redraw()`）、`Paginator.preserveScrollAnchor()` 统一可见段落锚定（覆盖移动端 `ReaderScreen.tsx`、WebView 桥接、桌面端 `FoliateViewer.tsx` 及 `useChapterTranslation` 缓存恢复跳过旧 CFI）、事件驱动（`create-overlay`）按章节增量渲染标注、Word Wise 滚动粗筛与缓冲调优，并同步更新 7 种语言 `smoothReadingDesc` 文案及默认回退文案。

---

## Root Cause Analysis & Architecture Overview

```mermaid
flowchart TD
    A["用户滚动阅读（Android / iOS / Desktop）"] --> B["根因 1：JS 劫持触摸 + 惯性滚动 Bug"]
    A --> C["根因 2：跨章预加载 / 回收 / 锚定竞态"]
    A --> D["根因 3：动态内容撑高 + 滚动热路径重排"]

    B --> B1["#onScrolledTouchMove 调用 e.preventDefault()，扼杀原生合成线程 60/120fps 滚动与惯性"]
    B --> B2["#startScrollInertia 调用 scrollBy()，受旧 #scrollBounds(±1屏) 钳制 → 抬手瞬移回弹并误触 next/prev"]
    B --> B3["touchstart 泄漏 will-change: transform；noteLongPress / pullBookmark 注册了非 passive 触摸监听"]

    C --> C1["#loadAdjacentSection 在 await 异步加载前拍 startBefore，加载期间的滑动被强行回滚"]
    C --> C2["#goTo 复用视图调用 #fillVisibleArea() 漏传 reanchor: !this.scrolled → 异步加载完拉回旧锚点"]
    C --> C3["attributeChangedCallback 未跳过同值属性；render() 跳回滞后 250ms 的旧 #anchor"]
    C --> C4["#trimDistantViews 从不回收上方章节 → 长时阅读 iframe/SVG/WordWise 堆积拖慢帧率"]

    D --> D1["View.expand() 撑高上方 iframe 时无跨 iframe scrollTop 补偿，且每次同步重建全部 SVG Overlayer"]
    D --> D2["scroll 事件每帧遍历全部 view 调 getBoundingClientRect() 触发强制同步布局"]
    D --> D3["切章/预加载时 refreshUserAnnotations 全量重放；翻译显隐在 ReaderScreen 内联注入且恢复缓存会回跳旧 CFI"]
    D --> D4["WordWise 在所有已加载章节上监听 scroll，快速滑动时频繁同步测算 rects"]
```

当前代码路径中的具体根因定位：
- `packages/foliate-js/paginator.js`：
  - **触摸劫持与惯性回弹**（`L2126-2134`, `L2172-2395`）：`#onScrolledTouchMove` 拦截 `touchmove` 手动写 `containerPosition`，`#startScrollInertia` 调用受分页 `#scrollBounds`（仅在 `#scrollTo` 时更新为 `offset ± size`）限制的 `scrollBy()`，滑超 1 屏抬手立即回弹且误判 `moved < 0.01` 触发 `next()` / `prev()`；`#onTouchStart`（`L2195-2198`）设置的 `willChange = 'transform'` 在 `#onTouchEnd`（`L2308-2310`）被注释未释放。
  - **跨章预加载与重锚定竞态**（`L2792-2860`, `L2919-2931`, `L3003`）：`#loadAdjacentSection` 在 `await` 之前记录 `startBefore`，加载期间用户的滚动位移在 `await` 后被 `startBefore + addedSize - this.#renderedStart` 强行抵消；`#goTo` 复用视图调用 `this.#fillVisibleArea()` 未传 `{ reanchor: !this.scrolled }`；`#trimDistantViews` 跳过 `index <= this.#primaryIndex` 导致上方章节无限堆积；而 `#isSameDirection`（`L1805`）会在混排书写方向边界拒绝预加载，需在恢复原生滚动时保留显式边界越界手势切章。
  - **属性同值重排与过期锚点**（`L1671-1717`, `L2018-2037`）：`attributeChangedCallback` 未跳过 `oldValue === value`；`render()` 未刷新防抖滞后的 `#anchor`。
  - **CSS 锚定与热路径布局抖动**（`L756-787`, `L1079-1088`, `L1186-1251`）：`:host([flow="scrolled"]) #container` 开启了 `overflow-anchor: auto` 但跨 iframe 不可靠且与 JS 补偿叠加；`View.expand()` 每次尺寸变化同步调用 `#overlayer.redraw()`；`scroll` 监听每帧遍历所有 view 调用 `getBoundingClientRect()`。
- `packages/core/src/wordwise/dom.ts` & `packages/core/src/hooks/useChapterTranslation.ts`：
  - `dom.ts`（`L321`, `L868-883`）：每个已加载章节都监听 `container` 的 `scroll` 事件，滚动期间触发 `scheduleWordWiseLayout`，且 `0.25 * viewportHeight` 缓冲边距使快速滚动中途频繁同步测算 `getClientRects()`。（注：`reader.ts:235-243` 已在词典缓存命中和未命中路径均同步应用了样式，无需重复修改 `reader.ts`。）
  - `useChapterTranslation.ts`（`L290-302`）：`restoreCachedTranslations()` 在注入缓存翻译后无条件调用 `goToCfi(cfiBeforeInject)`，会再次触发跳转到旧 CFI。
- `packages/app-expo/assets/reader/reader.template.html` & `packages/app-expo/src/screens/ReaderScreen.tsx`：
  - `attachNoteLongPress`（`L1326-1355`）与 `attachPullBookmarkListener`（`L2960-3005`）使用 `{ passive: false }` 触摸监听，阻塞滚动模式下的合成线程启动；
  - `attachTapListener`（`L2756-2916`）未区分“惯性滚动中轻点刹停”与普通点击；
  - `refreshUserAnnotations`（`L284-301`, `L1688`, `L1740`）在 `load` 后盲等 `100ms` 并遍历全书 `userAnnotations`，若遇到慢加载章节（`paginator.js:491` 等待背景图最多 3 秒）会在 `create-overlay`（`view.js:474`）前空跑或遗漏；
  - `handleInjectChapterTranslations` / `handleRemoveChapterTranslations`（`L4835-4925`）使用 `contents[0].doc`（连续滚动时可能指向预加载的上一章）且未保持当前段落锚点；`ReaderScreen.tsx:600-636` 的 `applyVisibility` 更是通过 `injectJavaScript` 直接读取 `contents[0].doc`，绕过了主文档匹配、Word Wise 失效通知与滚动锚定。
- `packages/app/src/components/reader/FoliateViewer.tsx`：
  - `applyReflowLayoutSettings`（`L3486-3513`）重复写入相同属性并在末尾无条件调用 `renderer.render()`；
  - `getChapterParagraphs` / `injectChapterTranslations` / `removeChapterTranslations` / `applyChapterTranslationVisibility`（`L1805-1960`）同样错取 `contents[0].doc` 且未保持滚动锚点。

---

## Proposed Changes

按依赖顺序分为 6 个部分执行。

### 1. Core Scroll Engine (`packages/foliate-js`)

#### [MODIFY] [paginator.js](file:///Users/yangchen/Code/myGithub/ReadAny/packages/foliate-js/paginator.js)

1. **恢复原生合成线程滚动与书写方向边界越界切章**：
   - 修改 `:host([flow="scrolled"]) #container` 样式：
     - 将 `overflow-anchor: auto;` 改为 `overflow-anchor: none;`（统一由 paginator 在同帧精确补偿 `containerPosition`，避免跨 iframe 浏览器锚定行为不一致与双重偏移）。
     - 增加 `-webkit-overflow-scrolling: touch; overscroll-behavior: contain; touch-action: pan-y;`；并在 `:host([flow="scrolled"]) #container.vertical` 中设置 `touch-action: pan-x;`。
   - 新增 `#isTouching = false` 与 `#useNonPassiveTouch()`（返回 `!this.scrolled || this.noContinuousScroll`），并抽出 `#syncTouchListeners()` 与 `#bindDocTouchListeners(doc)`：
     - 连续滚动模式（`this.scrolled && !this.noContinuousScroll`）下，不在 `this` 或章节 `doc` 上绑定 `{ passive: false }` 的 `touchstart`/`touchmove`；仅挂载 `{ passive: true }` 的 `touchstart`/`touchend`/`touchcancel` 用于：
       1. 维护 `#isTouching`（供静止向上回收判定）；
       2. **混排书写方向（或未加载非填充态）边界越界拖拽切章**：在被动 `touchstart` 记录 `startX`、`startY`、`startPos = this.containerPosition` 及是否已位于顶部/底部边界；在被动 `touchend` 时，若手指沿主轴明显越界拖动（`primaryDelta > 48` 且 `primaryDelta > crossDelta * 1.5`）且 `Math.abs(this.containerPosition - startPos) < 2`，同时相邻章节存在且为不同书写方向（`!this.#isSameDirection(adjIdx)`）或尚未加载且当前 `!this.#filling`，则触发 `void this.next()` / `void this.prev()`；正常轻甩（fling）及同方向预加载进行中（`this.#filling`）绝不触发 `next()`/`prev()`。
     - 分页模式或 `no-continuous-scroll` 模式下保留原有的 `{ passive: false }` 触摸手势监听；`attributeChangedCallback` 在 `flow` 或 `no-continuous-scroll` 变化时调用 `#syncTouchListeners()` 切换。
   - 修复 `#onTouchStart` / `#onTouchEnd` / `#onTouchCancel`：仅在 `!this.scrolled` 时设置 `pv.element.style.willChange = 'transform'`，并在 `#onTouchEnd` / `#onTouchCancel` 清除为 `''`。
   - 修复 `#onScrolledTouchMove` 与 `#startScrollInertia`（仅用于 `noContinuousScroll`）：
     - `#onScrolledTouchMove` 仅在 `this.noContinuousScroll` 时执行。
     - `#startScrollInertia` 不再调用受分页 `#scrollBounds` 限制的 `this.scrollBy(...)`，改为直接按滚动轴与 `[0, maxScroll]`（竖排对应负向范围）边界钳制并更新 `this.containerPosition`。

2. **同步跨 iframe 高度变化补偿（含 `posBefore` 防钳制、同高重绘与 `preserveScrollAnchor`）**：
   - 在 `View` 类中：
     - 新增 `#lastExpandedSize = 0`、`#redrawFrame = null`、`#initialZeroSize = false`（`constructor({ container, onExpand, initialZeroSize })` 支持向上 prepend 时初始将 `this.#element.style[side]` 设为 `'0px'`）。
     - 新增 `#scheduleOverlayerRedraw()` 将 `this.#overlayer.redraw()` 合并进 `requestAnimationFrame`（在 `destroy()` 中 `cancelAnimationFrame(this.#redrawFrame)`）。
     - `expand()` 在滚动模式分支中：
       - 若 `Math.abs(expandedSize - this.#lastExpandedSize) < 0.5`：跳过 DOM 尺寸写入与 `onExpand` 滚动补偿，**但仍调用 `#scheduleOverlayerRedraw()`**（若无标注则为 O(1) 空操作，同时确保字体加载或保持总高不变的重排后高亮位置同步重绘）。
       - 若尺寸变化 ≥ 0.5px：记录 `prevSize = this.#lastExpandedSize`，通过 `this.onExpand?.({ prevSize, newSize: expandedSize, applySize })` 让 `Paginator` 在 `applySize()` 写入 `style[side]` 的**同一同步调用栈**内执行补偿，并调用 `#scheduleOverlayerRedraw()`。
   - 在 `Paginator.#createView(index, options)` 的 `onExpand` 回调中：
     - 当 `this.scrolled` 为真且 `newSize !== prevSize` 时，**在调用 `applySize()`（可能缩小或撑高 DOM）之前**，同步捕获 `const posBefore = this.containerPosition`、`scrollPos = this.#renderedStart` 与该 view 之前所有 view 的累计尺寸 `viewOffset`；若 `viewOffset + prevSize <= scrollPos + 1`（位于当前视口上方），执行 `applySize()` 后立即同步直接赋值：
       `this.containerPosition = posBefore + (this.#vertical ? -1 : 1) * (newSize - prevSize)`（绝不在缩小 DOM 后再读已被浏览器钳制的 `this.containerPosition`）；否则仅执行 `applySize()`。
   - 新增公共方法 `Paginator.preserveScrollAnchor(doc, mutateFn)`：
     - 在滚动模式下，查找匹配 `doc` 的内部 `View`，选取当前视口顶部附近首个可见块级元素 / `[data-translate-id]` 记录其 `getBoundingClientRect().top` 与 `posBefore = this.containerPosition`；执行 `mutateFn()` 后同步调用 `view.expand()`，再按 `newTop - oldTop` 同步修正 `this.containerPosition`；分页模式下直接执行 `mutateFn()`。
   - 简化 `#loadAdjacentSection(index)`：
     - 移除 `await` 前记录 `startBefore` 并在 `await` 后强行回退位移的竞态逻辑；改为当 `isPrepend` 时传入 `#createView(index, { initialZeroSize: true })`，由加载完成触发 `expand()` 时的同步 `onExpand` 精确加上 `newSize`（完全保留加载期间用户的实时滚动位移）。
     - 若方向不匹配需要 `#destroyView(index)`，在移除前先捕获 `posBefore = this.containerPosition` 与其当前尺寸 `removedSize`，移除后若位于视口上方则同步设置 `this.containerPosition = posBefore - (this.#vertical ? -1 : 1) * removedSize`。
   - 修复 `#goTo` 复用视图分支（约第 3003 行）：改为 `this.#fillPromise = this.#fillVisibleArea({ reanchor: !this.scrolled })`。
   - 扩展 `#trimDistantViews({ allowBefore = false } = {})`：
     - 下方回收（`index > this.#primaryIndex`）保持原条件。
     - 上方回收（`index < this.#primaryIndex`）仅在 `allowBefore && this.scrolled && !this.#isTouching && !this.#isAnimating && !this.#filling && !this.#stabilizing` 时触发（由 `debouncedScroll` 250ms 静止后的 `#afterScroll('scroll')` 调用）：
       - 与向后预加载阈值 `minPages = 5` 之间保留 `keepBehindPages = 8` 的 3 屏迟滞缓冲，且仅当上方 view 底部距视口顶部 `> size * 10` 时才按顺序从最前批量收集需回收的 view；
       - **在执行任何 `removeChild` 前先捕获 `const posBefore = this.containerPosition`**，累加 `totalRemovedSize` 并销毁这些 view 后，一次性同步赋值：
         `this.containerPosition = posBefore - (this.#vertical ? -1 : 1) * totalRemovedSize`（防止靠近文档底部时因浏览器逐次钳制 `scrollTop` 造成双重扣减）。

3. **消除同值属性重排、过期 `#anchor` 跳回与热路径回流**：
   - `attributeChangedCallback(name, oldValue, value)` 入口增加 `if (oldValue === value) return`。
   - `render()` 中当 `this.scrolled && this.#views.size > 0 && !this.#stabilizing` 时，先调用 `this.#flushScrolledState()` 更新最新 `#primaryIndex` 与 `#anchor`，再执行重排与 `#scrollToAnchor(this.#anchor)`。
   - `#container` 的 `scroll` 事件监听器中，用 `requestAnimationFrame` 合并前/后向预加载检查，并直接读取 `#container` 的 `scrollHeight`/`clientHeight`（竖排 `scrollWidth`/`clientWidth`）计算 `pagesAhead`/`pagesBehind`，替代每帧遍历全部 view 调用 `getBoundingClientRect()`。

---

### 2. Word Wise Scroll-Path & Translation Hook (`packages/core`)

#### [MODIFY] [dom.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/wordwise/dom.ts)
- 在 `injectWordWise` 挂载到 `container` 的 `scroll` 回调中，滚动模式下使用包裹元素 `host = frame?.parentElement`（因 `frame` 在 `position: relative` 的 `host` 内 `offsetTop` 恒为 `0`），当 `host.offsetHeight > 0 && container.clientHeight > 0`（兼容 JSDOM 测试仅 mock `getBoundingClientRect`）时，用 `(host.offsetTop - container.offsetTop)` / `host.offsetHeight` 与 `container.scrollTop` / `container.clientHeight`（竖排对应水平轴 `offsetLeft`/`offsetWidth`/`scrollLeft`/`clientWidth`）做视口 ±2 屏粗筛，远离视口的已加载章节直接跳过 `scheduleWordWiseLayout`。
- 在 `layoutWordWiseGlosses`（`L873`）中，将滚动模式活跃滑动时的缓冲边距由 `0.25` 调整为 `0.1`（`options?.refillBuffer` 停稳回填仍保持 `0.5`），减少高速滚动中途同步 `getClientRects()` 测算次数，并保持 `wordwise.test.ts:1240-1283` 现有契约。

#### [MODIFY] [useChapterTranslation.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/hooks/useChapterTranslation.ts)
- 在 `UseChapterTranslationOptions` 中增加可选开关 `preserveScrollOnRestore?: boolean`（当为 `true` 时，表示 `injectTranslations` 已在滚动模式下完成可见段落原地锚定），在 `restoreCachedTranslations()`（`L290-302`）中跳过调用过期 `goToCfi(cfiBeforeInject)`，消除恢复缓存翻译时的二次跳回。

---

### 3. Mobile Reader Template, Bridge, Screen & Bundle (`packages/app-expo`)

#### [MODIFY] [reader.template.html](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/assets/reader/reader.template.html)
1. **移除滚动阻塞型非 passive 触摸监听**：
   - `attachNoteLongPress(doc)`（`L1326-1355`）：移除 `setTimeout` 回调内无效的 `e.preventDefault()`，将 `touchstart` 改为 `{ passive: true }`。
   - `attachPullBookmarkListener(doc)`（`L2918-3030`）：仅在非滚动模式 `touchstart` 进入 `pullState` 时动态挂载 `{ passive: false, capture: true }` 的 `touchmove` 监听，并在 `touchend` / `touchcancel` 解绑；确保滚动模式下正文 iframe 无任何非 passive `touchmove` 监听。
2. **惯性滚动轻点刹停防误触**：
   - 监听 `renderer` 的 `scroll` 事件记录 `lastRendererScrollAt = performance.now()`。
   - 在 `attachTapListener(doc)` 的 `touchstart` 记录 `startScrollPos = view?.renderer?.containerPosition ?? 0` 及 `startedDuringScroll = (performance.now() - lastRendererScrollAt) < 80`；在 `touchend` 中，若为滚动模式且 `state.startedDuringScroll` 或滚动位移 `> 2px`，识别为轻点刹停而不触发 `postToRN('tap')`。
3. **事件驱动（`create-overlay`）按章节增量渲染标注**：
   - 监听 `el.addEventListener('create-overlay', ({ detail: { index } }) => ...)`（由 `packages/foliate-js/view.js:474` 在 `view.overlayer` 挂载完成后精确派发，涵盖等待背景图长达 3 秒的慢加载章节），取代原先 `load` 后的盲等 `100ms` 全量重放。
   - 维护 `annotationSectionIndexCache`（`cfi -> sectionIndex`，通过 `view.resolveNavigation` / `addAnnotation` 返回的 `{ index }` 惰性填充）与 `renderedSectionAnnotations`（`WeakMap<Document, Set<string>>`）：
     - 仅向目标章节中尚未绘制的标注调用 `view.addAnnotation()`；
     - **仅在该章节 `overlayer` 确认已就绪且完成绘制（`draw-annotation` / `getRendererContents()` 命中）时**才记录进 `renderedSectionAnnotations`，绝不把跳过或未挂载 `overlayer` 的章节标为已渲染；标注删除或编辑时同步清理对应缓存项。
4. **章节翻译主文档定位、显隐桥接与可见段落锚点保持**：
   - 新增 `handleApplyChapterTranslationVisibility(originalVisible, translationVisible)` 与 `window.doApplyChapterTranslationVisibility`，内部通过 `getPrimaryRendererContent()?.doc` 定位主章节文档，使用 `view.renderer.preserveScrollAnchor(doc, ...)` 切换 `data-hidden`/`data-solo`/`data-original-hidden` 并调用 `wordWiseReader?.invalidate(doc)`。
   - 在 `handleInjectChapterTranslations`、`handleRemoveChapterTranslations` 及 `handleGetChapterParagraphs` 中统一使用 `getPrimaryRendererContent()?.doc` 替代 `contents[0].doc`，并用 `view.renderer.preserveScrollAnchor(doc, ...)` 包裹翻译 DOM 增删改操作。

#### [MODIFY] [use-reader-bridge.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/hooks/use-reader-bridge.ts) & [ReaderScreen.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/screens/ReaderScreen.tsx)
- 在 `use-reader-bridge.ts` 暴露 `applyChapterTranslationVisibility(originalVisible, translationVisible)` 方法；
- 将 `ReaderScreen.tsx:600-636` 中直接 `injectJavaScript` 读取 `contents[0].doc` 的内联显隐逻辑替换为调用 `chapterTranslationBridgeRef.current?.applyChapterTranslationVisibility(...)`；
- 在 `ReaderScreen.tsx:584` 向 `useChapterTranslation` 传入 `preserveScrollOnRestore: readSettings.viewMode === "scroll"`。

#### 构建产物同步
- 执行 `pnpm --filter @readany/app-expo run build:reader` 重新生成 [reader.html](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/assets/reader/reader.html)。

---

### 4. Desktop Reader Parity (`packages/app`)

#### [MODIFY] [FoliateViewer.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app/src/components/reader/FoliateViewer.tsx) & [ReaderView.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app/src/components/reader/ReaderView.tsx)
1. `FoliateViewer.tsx` `applyReflowLayoutSettings`（`L3486-3513`）：对 `setAttribute` / `removeAttribute` 做同值去重，移除末尾无条件触发的 `renderer.render()`。
2. `FoliateViewer.tsx` `getChapterParagraphs` / `injectChapterTranslations` / `removeChapterTranslations` / `applyChapterTranslationVisibility`（`L1805-1960`）：按 `renderer.primaryIndex` 匹配主章节文档（回退 `contents[0]`），并使用 `renderer.preserveScrollAnchor(doc, ...)` 包裹翻译 DOM 变更。
3. `ReaderView.tsx:573` 向 `useChapterTranslation` 传入 `preserveScrollOnRestore: viewSettings.viewMode === "scroll"`。

---

### 5. Smooth Reading Copy Alignment (`packages/core` & `packages/app-expo`)

#### [MODIFY] 7 语言 `settings.json` + [ReaderSettingsPanel.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/screens/reader/ReaderSettingsPanel.tsx)
- 更新 `packages/core/src/i18n/locales/{zh,zh-TW,en,ja,ko,fr,es}/settings.json` 中的 `smoothReadingDesc` 与 `ReaderSettingsPanel.tsx`（`L399`）默认回退文案，以及 `packages/core/src/types/book.ts`（`L102`）与 `packages/app-expo/src/hooks/use-reader-bridge.ts`（`L61`）注释，使描述准确反映“翻页与点击滚动过渡动画”。

---

### 6. Automated Regression Tests

#### [NEW] [scroll-stability-contract.test.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/screens/reader/scroll-stability-contract.test.ts)
- 覆盖以下核心契约：
  1. 连续滚动模式零非 passive 触摸劫持，且在书写方向边界（横排↔竖排）显式越界拖拽时可触发 `next()`/`prev()`，同方向预加载或正常 fling 不误触；
  2. 离散滚动（`no-continuous-scroll`）惯性直接按真实边界更新 `containerPosition`，不受分页 `#scrollBounds` 回弹；
  3. 向上 prepend、上方 `expand()` 增高/缩小、以及静止向上回收（含接近底部易触发浏览器钳制的边界场景）均在 DOM 变更前捕获 `posBefore`，零双重扣减；
  4. `View.expand()` 同高（`< 0.5px`）时仍调度 rAF 合并的 `Overlayer.redraw()`；
  5. `#goTo` 复用视图 `reanchor: false`、`attributeChangedCallback` 同值去重、惯性刹停防误触、章节翻译显隐走主文档 + `preserveScrollAnchor`、以及 `create-overlay` 增量标注（含慢加载章节不漏绘且不误缓存未挂载章节）。

#### [MODIFY] [wordwise.test.ts](file:///Users/yangchen/Code/myGithub/ReadAny/packages/core/src/wordwise/__tests__/wordwise.test.ts)
- 补充滚动模式 `host` 偏移粗筛跳过远离视口章节（同时验证 JSDOM 仅 mock `getBoundingClientRect` 时回退兼容）以及 `0.1` 活跃缓冲 / `0.5` 停稳回填的行为测试。

---

## Verification Plan

### Automated Tests
```bash
pnpm --filter @readany/app-expo run build:reader
pnpm --filter @readany/core test
pnpm --filter @readany/app-expo test
pnpm --filter app build
pnpm lint
```

### Manual Verification
在 **Android 真机** 与桌面端打开含长章节、多插图、多高亮批注及混合书写方向（横排/竖排混排）的 EPUB 书籍，切换到**滚动模式**（分别测试“平滑阅读”开启与关闭）：
1. **快速轻甩（fling）与跟手拖拽**：连续快速滑动多屏（含同方向预加载期间的快速轻甩），验证帧率顺滑跟手、自然惯性衰减、抬手不弹回、不误跳整页。
2. **惯性中轻点刹停**：快速甩动后滚动未停稳时轻点屏幕，仅刹停滚动而不弹出工具栏；静止后点击正常弹出。
3. **跨章连续上下滚动 & 书写方向边界**：在章首向上滑加载上一章、章尾向下滑进入下一章，以及加载途中继续拖动，验证无缝衔接无跳动；在横排↔竖排边界测试显式越界拖拽切章；连续滑过 15+ 章后仍流畅稳定（并在接近底部静止后确认向上回收无回跳）。
4. **富内容与开关回归**：分别验证多图章节、Word Wise 开启、大量高亮/批注（含慢加载图片章节）、滚动中部开启/切换/显隐章节翻译（含重新进入已缓存翻译章节）均不卡顿不跳位；切回分页模式及竖排书籍（`no-continuous-scroll`）均无回归。

---

## Pitfalls & Re-plan Triggers

- **必跑产物构建**：修改 `paginator.js`、`wordwise`、`reader.template.html` 后必须运行 `pnpm --filter @readany/app-expo run build:reader` 重新生成 `reader.html`，否则移动端不会生效。
- **Android WebView `scrollEnabled={false}` 验证**：需在真机确认移除非 passive `touchmove` 后，手指落在 `<iframe>` 正文与图片上时均能由 `#container` 触发原生合成线程滚动。
- **竖排书写方向符号**：`vertical-rl` 滚动模式下 `scrollLeft` 为负值，`onExpand`、`preserveScrollAnchor` 与向上回收的 `containerPosition` 补偿必须保持 `(this.#vertical ? -1 : 1)` 系数。
- **向上回收与向后预加载迟滞区间**：`keepBehindPages = 8` 必须严格大于 `minPages = 5`，防止回收后立即重新触发向后预加载；且所有扣减必须在移除/缩小前捕获 `posBefore`。
- **Re-plan if**：如果真机验证发现 Android WebView 跨 iframe `touch-action` 或 `scrollEnabled={false}` 仍阻止 `#container` 原生惯性滚动，或某些 EPUB 章节存在嵌套滚动容器抢占手势，需立即停下来重新评估 WebView 层配置。
