# 生词管理与生词提示设置重构方案

## Goal Description

当前生词管理（`WordWise`）在桌面端和移动端存在以下体验与架构痛点：
1. **阅读设置严重臃肿**：桌面端 [ReadSettings.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app/src/components/settings/ReadSettings.tsx)（`WordWiseSettingsSection`、`WordWiseCustomWords`、`WordWiseKnownWords`）直接在阅读设置底部内联渲染两个完整搜索+滚动词表；移动端 [ReaderSettingsPanel.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/screens/reader/ReaderSettingsPanel.tsx) 直接在阅读设置 `ScrollView` 内平铺 `WordWiseCustomWordsRow` 与 `WordWiseSettingsRow`，无高度限制与虚拟滚动。
2. **入口分散、设置与词表未统一**：全局默认提示级别（`hintLevel`）与 AI 语境释义开关（`aiRefineEnabled`）只存在于阅读器内弹窗（[WordWiseMenu.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app/src/components/reader/WordWiseMenu.tsx) / [WordWiseSheet.tsx](file:///Users/yangchen/Code/myGithub/ReadAny/packages/app-expo/src/components/reader/WordWiseSheet.tsx)），移动端底部弹窗内联展开全部词条且未虚拟化，「我的 → 设置」缺少独立入口。
3. **词表管理能力不足**：两类词表割裂、缺少排序与批量操作、未展示已存储的音标（`phonetic`）与可展开详细释义（`detail`）、缺少生词一键流转到「已掌握」的操作，且「清空」按钮无二次确认存在误触风险。

本方案将重构 `@readany/core`、`packages/app`（桌面端）与 `packages/app-expo`（移动端）的生词提示配置与词表管理体系，解决阅读设置臃肿、入口割裂与大词表管理体验问题。

## Confirmed Decisions

- **信息架构**：设置中拆出独立「生词提示」分类（桌面端独立设置 Tab / 移动端独立设置页）；彻底从双端阅读设置（`ReadSettings.tsx`、`ReaderSettingsPanel.tsx`）中移除生词区块，不留占位行；阅读器内生词菜单（`WordWiseMenu.tsx`、`WordWiseSheet.tsx`）收敛为统一的单入口「管理词表（生词 N · 已掌握 M）」，打开同一套双 Tab 词表管理器。
- **页面布局**：
  - 桌面端独立「生词提示」设置 Tab：顶部紧凑全局参数区（默认提示级别 1–5、AI 语境释义开关、清除 AI 缓存）+ 下方固定高度独立滚动双 Tab 词表管理区；阅读器内「管理词表」复用同一词表管理器组件以 Dialog 展示。
  - 移动端独立 `WordWiseSettingsScreen`（位于 `SettingsLayout` 组内，兼容平板分栏设置）：放全局参数 + 词表摘要入口，点击进入独立全屏 `WordWiseVocabularyScreen`（位于 `SettingsLayout` 外，使用 `FlatList` 虚拟滚动）；阅读器 `WordWiseSheet` 点击「管理词表」同样跳转至 `WordWiseVocabularyScreen`。
- **功能边界**：
  - **包含**：统一双 Tab（「已加入的生词 (N)」/「已掌握的词 (M)」）、搜索、排序（最近添加/最近标记 vs A–Z）、生词展示音标与可展开详细释义（仅当 `detail` 与 `gloss` 不同时显示展开）、一键「标为已掌握」、批量多选（全选当前筛选结果、批量标为已掌握、批量删除/移除）、清空二次确认（桌面 Dialog / 移动 `Alert.alert`）、大词表流畅渲染。
  - **明确不做（Non-Goals）**：手动添加单词、编辑释义、发音/TTS、词表导入导出、云同步数据模型变更。

---

## Architecture Overview

```mermaid
flowchart TD
  subgraph Core["@readany/core"]
    Store["useWordWiseStore\n(+ markWordsKnown / removeCustomWords / removeKnownWords)"]
    Helper["wordwise/vocabulary.ts\n(filter & sort & detail helpers)"]
    AppStore["app-store.ts\n(SettingsTab += 'wordwise')"]
    I18n["i18n locales (7 langs)"]
  end

  subgraph Desktop["packages/app (Desktop)"]
    DSettings["SettingsDialog → 'wordwise' Tab\n(WordWiseSettings.tsx)"]
    DMenu["Reader WordWiseMenu\n(单入口: 管理词表 N·M)"]
    DManager["WordWiseVocabularyManager.tsx\n(双 Tab · 搜索 · 排序 · 批量 · 渐进渲染 · 清空确认)"]
    DRead["ReadSettings.tsx\n(彻底移除生词区块)"]
    DSettings --> DManager
    DMenu -->|Dialog| DManager
  end

  subgraph Mobile["packages/app-expo (Mobile)"]
    MProfile["ProfileScreen & SettingsLayout\n(能力分组新增「生词提示」)"]
    MSettings["WordWiseSettingsScreen.tsx\n(全局参数 + 词表摘要入口)"]
    MSheet["Reader WordWiseSheet\n(单入口: 管理词表 N·M)"]
    MVocab["WordWiseVocabularyScreen.tsx\n(全屏 FlatList 双 Tab 管理器)"]
    MRead["ReaderSettingsPanel.tsx\n(彻底移除生词区块)"]
    MProfile --> MSettings
    MSettings --> MVocab
    MSheet --> MVocab
  end

  Store --> DSettings
  Store --> DManager
  Store --> MSettings
  Store --> MVocab
  Helper --> DManager
  Helper --> MVocab
```

---

## Proposed Changes

### 1. Shared Core (`packages/core`)

#### [MODIFY] `packages/core/src/stores/wordwise-store.ts`
新增原子批量操作方法，保证批量删除/批量标记已掌握仅触发一次 `set()` 状态更新与单次持久化调度（`withPersist` 底层经 `debouncedSave` 防抖合并落盘），无变更时短路不触发 `set()`，并保持与现有持久化数据（`knownWords: string[]`、`customWords: Record<string, WordWiseCustomWord>`）100% 向后兼容：
- `markWordsKnown: (lemmas: string[]) => void`：通过 `normalizeWordKey` 规范化并去重，批量追加到 `knownWords`（跳过已存在项），同时从 `customWords` 中移除对应键。
- `removeCustomWords: (lemmas: string[]) => void`：规范化后一次性从 `customWords` 删除指定键（若无变化返回原引用）。
- `removeKnownWords: (lemmas: string[]) => void`：规范化为 `Set` 后一次性过滤 `knownWords`。

#### [NEW] `packages/core/src/wordwise/vocabulary.ts`
抽离双端共用的纯函数与类型，确保桌面端与移动端筛选/排序行为一致且易于单测覆盖：
- 类型：`WordWiseVocabularyTab = "custom" | "known"`，`WordWiseSortMode = "recent" | "alpha"`。
- `filterAndSortCustomWords(customWords: Record<string, WordWiseCustomWord>, query: string, sort: WordWiseSortMode): WordWiseCustomWord[]`
  - 搜索支持匹配 `lemma`、`gloss`、`detail`、`phonetic`（使用 `normalizeWordKey` / 不区分大小写匹配）。
  - `recent`：按 `addedAt` 降序，同时间按 `lemma.localeCompare` 升序；`alpha`：按 `lemma.localeCompare` 升序。
- `filterAndSortKnownWords(knownWords: string[], query: string, sort: WordWiseSortMode): string[]`
  - 搜索匹配 `lemma`。
  - `recent`：倒序返回（`markWordKnown` / `markWordsKnown` 始终追加至数组末尾，末尾即最近标记）；`alpha`：按字母升序。
- `hasExpandableDetail(entry: Pick<WordWiseCustomWord, "gloss" | "detail">): boolean`
  - 当 `detail?.trim()` 非空且与 `gloss.trim()` 不同时返回 `true`，避免无意义的展开箭头。

#### [MODIFY] `packages/core/src/stores/app-store.ts`
- 在 `SettingsTab` 联合类型中新增 `"wordwise"`（紧邻 `"reading"` 之后）。

#### [MODIFY] `packages/core/src/i18n/locales/{zh,en,zh-TW,ja,ko,fr,es}/{settings,reader}.json`
- `settings.json`：新增 `settings.wordwise`（中文「生词提示」，英文 `Word Wise` 等）。
- `reader.json`（`reader.wordwise` 命名空间下）新增管理文案：
  - `manageVocabulary`（管理词表）
  - `vocabularySummary`（生词 {{custom}} · 已掌握 {{known}}）
  - `settingsDesc`（全局默认生词提示参数与词表管理）
  - `sortRecent`（最近）、`sortAlpha`（A–Z）
  - `select`（批量管理）、`done`（完成）、`selectAll`（全选）、`deselectAll`（取消全选）
  - `selectedCount`（已选 {{count}} 项）
  - `batchMarkKnown`（标为已掌握）、`batchRemove`（删除所选）
  - `emptyKnown`（暂无已掌握的词）
  - `clearCustomConfirmTitle` / `clearCustomConfirmDesc`（清空全部生词确认）
  - `clearKnownConfirmTitle` / `clearKnownConfirmDesc`（清空全部已掌握词汇确认）
  - `showDetail` / `hideDetail`（展开释义 / 收起释义）
  - `loadMore`（加载更多，剩余 {{count}} 词）

#### [MODIFY] `packages/core/src/wordwise/__tests__/wordwise.test.ts`
补充单元测试覆盖：
- `useWordWiseStore` 批量动作：`markWordsKnown`（去重、大小写/NFC 归一化、同步移除 `customWords`）、`removeCustomWords`、`removeKnownWords`、空数组/无效输入幂等性；通过 `useWordWiseStore.subscribe` 计数断言多词批量调用仅触发 1 次通知（无变更时为 0 次），并在 `flushAllWrites()` 后回读磁盘 JSON 校验持久化结果。
- `vocabulary.ts`：`filterAndSortCustomWords`（按 `lemma`/`gloss`/`detail`/`phonetic` 搜索、`recent`/`alpha` 排序）、`filterAndSortKnownWords`（`recent` 倒序与 `alpha` 排序）、`hasExpandableDetail`。

---

### 2. Desktop App (`packages/app`)

#### [NEW] `packages/app/src/components/settings/WordWiseVocabularyManager.tsx`
独立、可复用的统一双 Tab 词表管理组件（供 `WordWiseSettings` 和 `WordWiseMenu` 弹窗共同使用）：
- **顶部栏**：
  - Segmented Tab 切换：`已加入的生词 (N)` / `已掌握的词 (M)`（切换 Tab 时自动重置选中态与展开态）。
  - 操作工具栏：搜索框 + 排序切换按钮（最近 / A–Z）+「批量管理」开关按钮 +「清空」按钮（空表禁用）。
- **批量操作条**（进入批量模式时显示）：
  - 统一使用 `effectiveSelected = selected ∩ filtered`（基于当前完整筛选结果 `filtered`，包含超过首屏 100 条尚未渐进渲染的词条）计算已选计数、全选状态与批量操作目标，防止搜索收窄后误操作仍留在 Store 中的隐藏词条。
  - 全选/取消全选当前完整筛选结果 + 已选计数（`已选 X 项`）+ 操作按钮：
    - 生词 Tab：「标为已掌握」「删除所选」
    - 已掌握 Tab：「删除所选」
  - 操作仅提交 `effectiveSelected`，完成后清空选中集合（列表已空时自动退出批量模式）。
- **词条列表（独立固定高度滚动容器）**：
  - 采用渐进式分批渲染（默认渲染前 100 条，滚动接近底部通过 `IntersectionObserver` 自动增量加载 + 底部提供兜底「加载更多」按钮）配合 `content-visibility: auto`，兼顾上千词性能与动态展开高度。
  - **生词行**：展示 `lemma`（加粗）+ `phonetic`（如有）+ `gloss`（简明释义）；若 `hasExpandableDetail(entry)` 为真，支持展开/收起完整 `detail`；非批量模式右侧提供「已掌握」（`markWordKnown`）和「移除」（`removeCustomWord`）；批量模式点击整行切换勾选。
  - **已掌握行**：展示 `lemma`，非批量模式右侧提供「移除」（`removeKnownWord`），批量模式点击整行切换勾选。
- **清空二次确认弹窗**：
  - 点击「清空」后打开确认 `<Dialog>`，明确展示即将清空的词数，确认后执行 `clearCustomWords()` / `clearKnownWords()`。

#### [NEW] `packages/app/src/components/settings/WordWiseSettings.tsx`
桌面端独立「生词提示」设置 Tab：
- 容器采用 `flex h-full flex-col gap-4 overflow-hidden p-4 pt-3`（在极小视口保留合理 `min-h` 回退），确保外层不产生双滚动条：
  - **顶部紧凑全局参数卡片（`shrink-0`）**：
    - 默认提示级别 `Slider`（1–5）及当前级别说明文案。
    - AI 语境释义开关（`Switch`）+ 右侧紧凑「清除 AI 缓存」按钮（带 loading 状态与 `toast` 反馈）。
  - **下方词表管理卡片（`min-h-0 flex-1 flex flex-col`）**：
    - 挂载 `<WordWiseVocabularyManager className="min-h-0 flex-1" />`，仅词表列表区域内部独立滚动。

#### [MODIFY] `packages/app/src/components/settings/SettingsDialog.tsx`
- 在 `TAB_IDS` 的 `"reading"` 之后新增 `"wordwise"`，对应 `TAB_KEYS.wordwise = "settings.wordwise"`。
- 在右侧内容区渲染 `{settingsTab === "wordwise" && <WordWiseSettings />}`。
- 当 `settingsTab === "wordwise"` 时右侧内容容器使用 `overflow-hidden`（其余 Tab 保持 `overflow-y-auto`），使顶部参数与搜索栏始终固定可见、仅词表区滚动。

#### [MODIFY] `packages/app/src/components/settings/ReadSettings.tsx`
- 彻底删除 `WordWiseKnownWords`、`WordWiseCustomWords`、`WordWiseSettingsSection` 组件及其在 `ReadSettingsPanel` 中的渲染调用。
- 清理不再使用的 imports（`Button`、`Input`、`useWordWiseStore`、`clearWordWiseAICache`、`normalizeWordKey`、`toast`）。

#### [MODIFY] `packages/app/src/components/reader/WordWiseMenu.tsx`
- 移除对 `ReadSettings` 中旧列表组件的依赖。
- 将 Popover 底部原两个词表链接按钮收敛为一个紧凑入口按钮：显示「管理词表」与摘要计数（`生词 N · 已掌握 M`）。
- 点击后关闭 Popover 并打开统一 `<Dialog>`（`max-w-xl h-[70vh] max-h-[640px] flex flex-col`），内嵌 `<WordWiseVocabularyManager />`。

---

### 3. Mobile App (`packages/app-expo`)

#### [NEW] `packages/app-expo/src/screens/settings/WordWiseSettingsScreen.tsx`
移动端独立「生词提示」设置页（位于 `SettingsLayout` 组内，兼容平板分栏设置）：
- 根容器沿用 `TranslationSettingsScreen.tsx` 模式，使用 `<SafeAreaView edges={["top"]}>` 配合 `SettingsHeader`（标题 `t("reader.wordwise.title")`），由外层 `SettingsLayout` 负责 `left/right/bottom` 安全区。
- **全局参数分组**：
  - 默认提示级别（1–5 分段选择按钮 + 级别说明文案）。
  - AI 语境释义开关（`Switch`）。
  - 清除 AI 缓存操作行（带执行状态反馈）。
- **词表管理分组**：
  - 词表摘要入口卡片：「管理词表」+ 副标题 `生词 N · 已掌握 M` + 右箭头，点击导航至 `WordWiseVocabulary` 全屏页面。

#### [NEW] `packages/app-expo/src/screens/settings/WordWiseVocabularyScreen.tsx`
移动端独立全屏词表管理页面（位于 `SettingsLayout` 外部的普通 Stack 页，无论从「设置」还是从「阅读器」进入都能全屏专注管理，返回直接回到来源页）：
- **安全区与顶部 Header**：由于 `RootNavigator` 全局 `headerShown: false` 且 `SettingsHeader` 仅有固定 `paddingTop: 12`，页面根容器须使用 `<SafeAreaView edges={["top", "left", "right", "bottom"]}>`（或根容器 `edges={["top", "left", "right"]}` + 列表/底部吸底栏适配 `bottom` inset），避免返回按钮、批量按钮与状态栏或底部手势条重叠；顶部复用 `SettingsHeader`，右侧放「批量管理 / 完成」切换按钮。
- **固定顶部控制区**：
  - Segmented Tab 切换：`已加入的生词 (N)` / `已掌握的词 (M)`。
  - 搜索框 + 排序切换按钮（最近 / A–Z）+「清空」按钮（点击触发原生 `Alert.alert` 二次确认）。
- **高性能虚拟列表（`FlatList`）**：
  - `keyExtractor` 使用 `lemma`，配置 `keyboardShouldPersistTaps="handled"`、`removeClippedSubviews`、`initialNumToRender={20}`、`maxToRenderPerBatch={20}`。
  - **生词项**：显示 `lemma`、可选 `phonetic`、`gloss`；若有 `hasExpandableDetail`，点击卡片主体展开/收起完整 `detail`；右侧提供「已掌握」与「删除」快捷操作（满足 `>= 44pt` 触控区域）。
  - **已掌握项**：显示 `lemma`，右侧提供「移除」。
  - **批量模式**：点击行切换勾选状态，统一以 `effectiveSelected = selected ∩ filtered` 计算已选计数与操作目标（防止搜索收窄后误删隐藏词条）；底部吸底操作栏适配底部安全区，提供「全选 / 取消全选」、已选计数、以及「标为已掌握」（生词 Tab）/「删除所选」。

#### [MODIFY] 移动端路由与设置导航注册
- `packages/app-expo/src/screens/settings/settings-icons.ts`：补充 `BookOpen: BookOpenIcon`。
- `packages/app-expo/src/screens/settings/settings-navigation.ts`：在 `SETTINGS_ENTRIES` 的 `settings.skills` 分组（`TranslationSettings` 旁）新增 `WordWiseSettings` 入口（label 复用 `reader.wordwise.title`，icon `BookOpen`）。
- `packages/app-expo/src/navigation/RootNavigator.tsx`：
  - `RootStackParamList` 新增 `WordWiseSettings: undefined` 与 `WordWiseVocabulary: { initialTab?: "custom" | "known" } | undefined`。
  - `WordWiseSettings` 注册在 `settingsScreenLayout` `Stack.Group` 内；`WordWiseVocabulary` 注册为独立全屏 `Stack.Screen`。
- `packages/app-expo/src/screens/ProfileScreen.tsx`：在 `ProfileMenuRoute` 与「能力」分组 `menuSections` 中加入 `settingItem("WordWiseSettings")`（紧邻 `TranslationSettings`）。
- `packages/app-expo/src/screens/settings/settings-navigation.test.ts`：补充测试验证 `WordWiseSettings` 的分类切换行为与 `WordWiseVocabulary` 不破坏设置尾栈。

#### [MODIFY] 清理移动端阅读设置与收敛阅读器弹窗
- `packages/app-expo/src/screens/reader/ReaderSettingsPanel.tsx`：移除 `WordWiseCustomWordsRow` 和 `WordWiseSettingsRow` 的导入与渲染。
- `packages/app-expo/src/components/reader/WordWiseSheet.tsx` & `packages/app-expo/src/screens/ReaderScreen.tsx`：
  - 移除 `WordWiseCustomWordsRow`、`WordWiseSettingsRow` 及原内联手风琴展开逻辑。
  - 新增可选回调 prop `onManageVocabulary?: () => void`，在底部渲染统一的「管理词表」入口行（显示 `生词 N · 已掌握 M` 与右箭头）。
  - `ReaderScreen` 传入 `onManageVocabulary={() => { setShowWordWise(false); navigation.navigate("WordWiseVocabulary"); }}`，保持与 `reader-ai-integration.test.ts` 的 mock 隔离兼容。

---

## Pitfalls & Edge Cases

1. **已选集合与筛选/删除联动**：用户在全选后缩小搜索范围，原选中词仍存在于 Store 中但已不在当前视图。双端必须统一以 `effectiveSelected = selected ∩ filtered`（基于完整筛选结果 `filtered`，桌面端包含超过首屏 100 条尚未渐进渲染的词条）计算已选计数、全选态与批量提交目标，并在操作完成或切换 Tab 时重置选中态，杜绝误删/误标记隐藏词条。
2. **自定义词详情与简明释义重复**：部分词典条目的 `detail` 与 `gloss` 完全相同或为空，须通过 `hasExpandableDetail` 判断，避免出现无意义的展开箭头。
3. **移动端测试隔离**：`reader-ai-integration.test.ts` 会 mock `WordWiseSheet`，因此通过 `onManageVocabulary` 回调传递导航动作，避免在 `WordWiseSheet` 内部强依赖 `useNavigation()`。
4. **桌面端弹窗滚动嵌套**：`SettingsDialog` 右侧内容区默认有 `overflow-y-auto`，切到 `wordwise` Tab 时须切换为 `overflow-hidden`（并在极小视口保留合理最小高度），确保只有词表区滚动而顶部参数与搜索栏始终固定可见。

---

## Verification Plan

### Automated Tests
```bash
pnpm --filter @readany/core test
pnpm --filter @readany/app-expo test
pnpm --filter app build
pnpm --filter @readany/app-expo exec tsc --noEmit
pnpm lint
```

### Manual Verification
1. **桌面端**：
   - 打开「设置 → 阅读」，确认不再出现任何生词列表，排版设置保持清爽。
   - 打开「设置 → 生词提示」，验证提示级别滑块、AI 语境释义开关、清除 AI 缓存可用；在双 Tab 中测试搜索（英文词干、中文释义、音标）、排序切换（最近 / A–Z）、展开详细释义、一键「已掌握」流转、清空二次确认弹窗；在词数超过 100 条时测试「全选 → 收窄搜索条件 → 核对已选计数与批量删除/标为已掌握」，确认仅影响当前匹配词条且隐藏词条未被误操作。
   - 在阅读器中打开顶部生词提示菜单，确认仅显示一个「管理词表」入口及词数统计，点击弹出统一双 Tab 词表管理 Dialog，操作实时同步到正文标注。
2. **移动端**：
   - 阅读器内打开「阅读设置」，确认不再内联渲染生词列表。
   - 阅读器内打开「生词提示」底部弹窗，点击「管理词表」跳转全屏 `WordWiseVocabularyScreen`，验证刘海屏/灵动岛设备的顶部状态栏与底部手势条安全区无遮挡、`FlatList` 滚动流畅、双 Tab 切换、搜索/排序、展开详情、大词表全选后收窄搜索再执行批量操作不误删隐藏词、`Alert` 清空二次确认，返回后无缝回到阅读器。
   - 在「我的 → 能力」下进入「生词提示」设置页，验证全局参数、平板分栏侧边栏高亮及进入词表管理页流程。
