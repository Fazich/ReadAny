# 长按翻译加入生词提示（WordWise Custom Words）实现方案

## Goal Description

在阅读器开启生词提示（WordWise）时，部分用户不认识的英文单词不会显示行间提示，原因包括：
1. 词级高于当前设置的提示级别（`entry.level > hintLevel`）；
2. 仅收录在离线词典基础查词表（`dictionary.b`）中，不属于分级生词表（`dictionary.w`）；
3. 曾被标记为「已掌握」（`knownWords`）；
4. 离线词典未收录（仅通过微软 / DeepL / AI 远程翻译获得译文）。

本功能允许用户在桌面端（`TranslationPopover`）和移动端（`TranslationPanel`）选中/长按单个英文单词翻译后，一键点击「加入生词提示」，将该词全局加入个人生词提示库；之后在任何开启生词提示的书籍中（包括当前阅读章节）遇到该词或其词形变化时，都能立即显示行间释义提示与词卡，并支持在词卡、生词提示菜单和阅读设置中管理。

## Confirmed Decisions

- **触发方式**：翻译弹窗内手动一键点击「加入生词提示 / 已加入生词提示」（点击可切换加入/移出）。只要选中的单个英文单词已拿到离线或远程译文，按钮**始终可点击切换**，不受全局 `hintLevel` 或当前书是否开启生词提示限制（确保关闭生词提示的书也能预收集任意单词）。
- **覆盖范围**：所有**单个英文单词**（含撇号/连字符词及 `café`、`naïve`、`résumé` 等带重音符的拉丁借词，不含多词短语）；词典内词复用标准短释义、音标、详释与词形还原，词典外词使用远程翻译结果作为自定义释义。
- **生效范围**：跨书籍全局生效（与 `knownWords`、`hintLevel` 一致），加入后在当前章节立即刷新生效；且当开启 AI 语境释义时，用户手动加入的词保留用户保存的自定义短释义，不被 AI 或缓存覆盖。
- **释义保存方式**：一键直接保存，不打断阅读；词典外词自动提取远程译文首段简短释义作行间提示，完整译文保留在点开词卡时的详情区。
- **按钮展示时机**：只要选中内容是单个英文单词且已拿到离线或远程译文，无论当前书籍是否开启生词提示或该词是否已符合当前 `hintLevel`，均展示可切换的加入/已加入按钮。
- **端覆盖与管理入口**：桌面端（`packages/app`）与移动端（`packages/app-expo`）同步支持，并在生词提示菜单与阅读设置中新增「已加入的生词」管理列表（支持搜索、查看释义、单个移除、清空）。

---

## Architecture Overview

```mermaid
flowchart LR
    Sel["选中/长按单个英文单词"] --> Trans["useSelectionTranslation\n(离线词典 / 远程翻译)"]
    Trans --> Action["useWordWiseSelectionAction\n(跨语言 lemma 解析 & 一键切换)"]
    Action --> Store["useWordWiseStore\ncustomWords + knownWords\n(FS 持久化)"]
    Store --> Desktop["Desktop FoliateViewer\nWordWiseReader.configure()"]
    Store --> Mobile["Mobile ReaderScreen\nbridge.configureWordWise()"]
    Desktop --> Engine["@readany/core/wordwise\ndictionary.ts + dom.ts + reader.ts"]
    Mobile --> Bundle["reader.html (build-reader.js)"] --> Engine
    Engine --> DOM["当前章节立即注入/重排\n.readany-wordwise 标注\n(自定义词不送 AI 覆盖)"]
    DOM --> Card["点击词卡 WordWiseCard\n移除 / 标记已掌握"]
    Card --> Store
```

---

## Proposed Changes

### 1. Core 核心层（`packages/core`）

#### [MODIFY] `packages/core/src/wordwise/dictionary.ts`
- 新增 `WordWiseCustomWord` 接口：
  ```ts
  export interface WordWiseCustomWord {
    /** Normalized lowercase key (lemma if found in offline dict, else normalized NFC lowercase word) */
    lemma: string;
    /** Concise gloss shown above the word (ruby text) */
    gloss: string;
    /** Optional phonetic transcription (present for offline dictionary words) */
    phonetic?: string;
    /** Optional full detail / full remote translation shown in tap card */
    detail?: string;
    /** Creation timestamp (ms) for newest-first sorting in management UI */
    addedAt: number;
  }
  ```
- 更新 `WordWiseOccurrence` 与 `WordWiseTap` 接口：
  - `WordWiseOccurrence` 新增可选 `isCustom?: boolean`（用于标识自定义命中发生项，供 AI 过滤排除）；
  - `WordWiseTap` 将 `level: WordWiseLevel` 调整为可选 `level?: WordWiseLevel`（`dictionary.b` 与词典外自定义词无内置分级），并新增 `isCustom?: boolean`。
- 导出 `normalizeWordKey(word: string): string`：
  - `.normalize("NFC").trim().toLowerCase()`，将弯引号 `[’‘]` 转为 `'`，去除软连字符 `\u00ad`，将常见 Unicode 连字符 `[‐‑‒–—―﹘﹣－]` 归一化为 `-`（确保 NFD `cafe\u0301` 与 NFC `café` 归一化一致）。
- 保留 `extractLookupWord(text)` 严格 ASCII-only 行为（维护离线 ECDICT 查词及 `wordwise.test.ts` 现有 `extractLookupWord("café") === null` 契约），同时新增并导出 `extractCustomWord(text: string): string | null`：
  - 使用 `.normalize("NFC")` 与相同的首尾标点/软连字符清理及引号/连字符归一化；
  - 正则校验 `/^\p{Script=Latin}+(?:['-]\p{Script=Latin}+)*$/u`，使 `café`、`naïve`、`résumé`、`façade` 等带重音符的英文借词同样支持加入自定义生词提示。
- 新增并导出 `resolveWordWiseLemma(dictionary: WordWiseDictionary, word: string): string`：
  - 独立于翻译 `targetLang`，通过 `candidateForms(normalizeWordKey(word))` 依次查找 `dictionary.i` / `dictionary.bi`（以及直接命中 `dictionary.w` / `dictionary.b`）还原英文词元 `lemma`；未收录时回退到 `normalizeWordKey(word)`。
- 导出 `formatCustomWordWiseGloss(raw: string): string`：
  - 取首个非空行并 `trim()`；
  - 去除末尾句号/感叹号/问号（`[。.!！?？]+$`）；
  - 若长度超过 16 字符，优先按 `[;；,，、/]` 拆分取首个非空子句；
  - 若仍超过 18 字符，截断至 17 字符并追加 `…`。
- 新增 `lookupWordWiseCustom(dictionary, word, customWords)`：
  - 使用 `hasOwn(customWords, key)` 防原型键冲突（如 `constructor`、`toString`）。
  - 匹配顺序：
    1. 遍历 `candidateForms(normalizeWordKey(word))`（含去除 `'s` 所有格）：
       - 若通过 `dictionary.i` 或 `dictionary.bi` 还原出 `lemma`，且 `hasOwn(customWords, lemma)`，返回 `{ lemma, gloss, phonetic, detail, level?, isCustom: true }`（若自定义词条缺 `phonetic`/`detail`，可从 `dictionary.w[lemma]` 或 `dictionary.b[lemma]` 补齐，若在 `dictionary.w` 则附带 `level`）；
       - 若 `hasOwn(customWords, form)`，同样命中（并按 `dictionary.w`/`dictionary.b` 补齐 `level`/`phonetic`/`detail`）；
    2. 对离线词典完全未收录的单词（既不命中 `w`/`i` 也不命中 `b`/`bi`），尝试常见规则后缀回溯（`-s`、`-es`、`-ies → y`、`-ed`、`-d`、`-ing`），仅当回溯后的词干满足 `hasOwn(customWords, stem)` 时返回命中（例如加入 `horcrux` 可匹配 `horcruxes`），避免误伤常规词典词。

#### [MODIFY] `packages/core/src/wordwise/dom.ts`
- `injectWordWise` 新增可选第 6 参数 `customWords?: Record<string, WordWiseCustomWord>`（向后兼容现有调用方与测试）。
- 扫描文本节点时支持 Unicode 拉丁字母及组合音标（`[\p{Script=Latin}\p{M}]`，查找前经 `normalizeWordKey` 做 NFC 归一化），使 `café`、`naïve` 等词作为完整词元参与匹配，同时保持边界检查使用 `\p{Script=Latin}` / `\p{M}` 避免在重音符号处错误切分：
  - 当 `customWords` 中存在包含 `-` 的键时，使用支持连字符的扫描正则（`/[\p{Script=Latin}\p{M}]+(?:['’\u00ad‐‑‒–—―﹘﹣－-][\p{Script=Latin}\p{M}]+)*/gu`）；
  - 若扫描到的词元含连字符，先尝试整体查词（`lookupWordWiseCustom` / `lookupWordWise`）；若整体未命中，则按连字符拆分回子词逐一匹配，保留原有子词偏移量与常规 WordWise 提示。
- 匹配优先级：
  1. 先查 `lookupWordWiseCustom(dictionary, word, customWords)`；命中后无视 `hintLevel` 阈值，**跳过句中首字母大写抑制规则**，并在生成的 `WordWiseOccurrence` 中标记 `isCustom: true`。
  2. 未命中自定义词时，沿用原有 `lookupWordWise(dictionary, word)` + `entry[1] <= level` + `!known.has(lemma)` + 句中首字母大写抑制逻辑。
- 在 per-document `states` WeakMap 中，除 `WordWiseOccurrence` 外同步保存解析后的元数据 `{ level?: WordWiseLevel; phonetic: string; detail: string; isCustom: boolean }`。
- 更新 `getWordWiseTap(doc, target, dictionary)`：读取 `states` 中缓存的元数据（必要时回退 `dictionary.w[item.lemma]`），保证 `dictionary.b` 与词典外自定义词点击标注后能正常返回 `WordWiseTap` 弹出词卡。

#### [MODIFY] `packages/core/src/wordwise/reader.ts`
- `WordWiseOptions` 新增 `customWords?: Record<string, WordWiseCustomWord>`。
- 在 `WordWiseReader.configure(options)` 中增加 `customWords` **值语义对比**（因为移动端通过 WebView JSON 桥传递 `options`，每次都会产生新对象引用，不能仅靠引用不等触发全章重渲染）：
  - 对比 `previous.customWords ?? {}` 与 `options.customWords ?? {}` 的键集合及每条记录的 `lemma`/`gloss`/`phonetic`/`detail`；
  - 只要 `customWords` 发生**任何新增、修改或移除**，统一设置 `reinject = true`（复用现有的 `preserveContentRanges` 重注入路径）：这样新增词立即生效，移除自定义连字符词（如 `self-conscious`）时也能干净恢复被其遮蔽的内置子词提示（如 4 级词 `conscious`）。
- 在 `render()` 中将 `current.customWords` 传给 `injectWordWise`。
- 在 `notifyWhenReady()` 中，在触发 `this.onActiveReady(...)` 前过滤掉自定义发生项：
  ```ts
  const aiOccurrences = section.occurrences.filter((item) => !item.isCustom);
  if (!aiOccurrences.length) return;
  ```
  并将 `aiOccurrences` 传给 `onActiveReady`，确保既不会将自定义词发给 AI 模型，也不会被 `WordWiseCache` 历史缓存覆盖用户保存的自定义短释义。

#### [MODIFY] `packages/core/src/stores/wordwise-store.ts`
- 扩展 `WordWiseStore`：
  - 状态：`customWords: Record<string, WordWiseCustomWord>`（默认 `{}`）；
  - 操作：
    - `addCustomWord: (entry: Omit<WordWiseCustomWord, "addedAt">) => void`：使用 `normalizeWordKey(entry.lemma)` 归一化键，校验非空 `lemma` 与 `gloss`，写入 `customWords`（`addedAt: Date.now()`），同时若 `knownWords` 包含该 `lemma` 则自动移出（互斥）。
    - `removeCustomWord: (lemma: string) => void`：归一化后从 `customWords` 删除。
    - `clearCustomWords: () => void`：清空 `customWords`。
    - 更新 `markWordKnown: (word: string) => void`：使用 `normalizeWordKey(word)` 归一化，添加到 `knownWords` 的同时，若 `customWords` 含该 `lemma` 则同步删除。
- 在 `withPersist` 中传入 `migrate` 函数：
  ```ts
  (persisted) => ({
    ...persisted,
    knownWords: Array.isArray(persisted.knownWords) ? persisted.knownWords : [],
    customWords: persisted.customWords && typeof persisted.customWords === "object" ? persisted.customWords : {},
  })
  ```
  确保老版本 `wordwise-store.json` 升级无异常。

#### [NEW] `packages/core/src/hooks/useWordWiseSelectionAction.ts`
- 桌面端与移动端翻译弹窗共用的选词加入生词提示 Hook：
  - 入参：`{ text: string; dictResult: WordDictionaryResult | null; remoteTranslation: string | null; loadDictionary: () => Promise<WordWiseDictionary> }`。
  - 从 `useWordWiseStore` 订阅 `customWords`、`addCustomWord`、`removeCustomWord`。
  - 使用 `extractCustomWord(text)` 提取单个英文单词（含带重音拉丁借词，不限 `targetLang`）。
  - 跨语言 `lemma` 解析：
    - 当 `dictResult` 存在时，同步使用 `dictResult.lemma`；
    - 当 `dictResult` 为 `null`（例如 `targetLang !== "zh-CN"` 时走远程翻译）且 `lookupWord` 存在时，异步调用 `loadDictionary()` + `resolveWordWiseLemma(dictionary, lookupWord)` 解析英文词元（带请求序号防过期，加载失败时回退到 `normalizeWordKey(lookupWord)`），确保非简中翻译下选中 `pursued` 也能命中/写入统一的 `pursue` 键，而不会与 `zh-CN` 下的 `pursue` 状态分裂。
  - 状态判定 `status: "hidden" | "add" | "added"`（无只读锁定分支）：
    - `hidden`：`!lookupWord`，或既无 `dictResult` 也无 `remoteTranslation`；
    - `added`：`hasOwn(customWords, resolvedLemma)`（点击调用 `removeCustomWord(resolvedLemma)`）；
    - `add`：其余所有情况（含符合当前 `hintLevel` 的词、高于 `hintLevel` 的词、`dictionary.b`、`knownWords`、词典外词），点击调用 `addCustomWord(...)`：
      - 有 `dictResult`：保存 `{ lemma: dictResult.lemma, gloss: dictResult.gloss, phonetic: dictResult.phonetic, detail: dictResult.detail }`；
      - 无 `dictResult`（走远程翻译）：保存 `{ lemma: resolvedLemma, gloss: formatCustomWordWiseGloss(remoteTranslation), detail: remoteTranslation.trim() }`。
  - 返回 `{ status, lemma: resolvedLemma, toggle }`。

#### [MODIFY] `packages/core/src/i18n/locales/{zh,en,zh-TW,ja,ko,fr,es}/reader.json`
在全部 7 套语言文件的 `reader.wordwise` 下新增以下键：
- `addToHints`（zh: `加入生词提示` / en: `Add to Word Wise`）
- `addedToHints`（zh: `已加入生词提示` / en: `Added to Word Wise`）
- `removeCustom`（zh: `移出生词提示` / en: `Remove from Word Wise`）
- `customWords`（zh: `已加入的生词` / en: `Added words`）
- `searchCustom`（zh: `搜索已加入的生词` / en: `Search added words`）
- `emptyCustom`（zh: `暂无手动加入的生词` / en: `No added words yet`）
- `clearCustom`（zh: `清空已加入的生词` / en: `Clear added words`）

---

### 2. 桌面端（`packages/app`）

#### [MODIFY] `packages/app/src/components/reader/FoliateViewer.tsx`
- 订阅 `customWords = useWordWiseStore((state) => state.customWords)`，传入 `wordWise.current?.configure({ ..., customWords })` 并加入 `useEffect` 依赖。

#### [MODIFY] `packages/app/src/components/reader/TranslationPopover.tsx`
- 调用 `useWordWiseSelectionAction({ text, dictResult, remoteTranslation, loadDictionary })`。
- 在弹窗内容底部操作区（与 `Copy` 按钮同行的弹性布局）渲染：
  - `add`：`+ 加入生词提示` 按钮；
  - `added`：`✓ 已加入生词提示` 高亮按钮（点击移出）。
- 将 `wordWiseAction.status` 加入定位重算 `useLayoutEffect` 依赖数组，保证高度变化时弹窗不越界。

#### [MODIFY] `packages/app/src/components/reader/WordWiseCardPopover.tsx` & `packages/app/src/components/reader/ReaderView.tsx`
- `WordWiseCardPopover.tsx`：
  - 仅在 `tap.lemma !== tap.word.toLowerCase()` 或 `tap.phonetic` 非空时渲染元信息行（避免词典外词出现空的 `//`）。
  - 仅在 `tap.detail` 非空且与当前主释义（`tap.aiGloss || tap.gloss`）不同时渲染详释区。
  - 当 `tap.isCustom && tap.level === undefined` 时，主按钮文案使用 `t("reader.wordwise.removeCustom")`。
- `ReaderView.tsx`：
  - `WordWiseCardPopover` 的 `onKnown` 中判断：若 `wordWiseTap.isCustom && wordWiseTap.level === undefined` 调用 `useWordWiseStore.getState().removeCustomWord(wordWiseTap.lemma)`，否则调用 `useWordWiseStore.getState().markWordKnown(wordWiseTap.lemma)`。

#### [MODIFY] `packages/app/src/components/settings/ReadSettings.tsx` & `packages/app/src/components/reader/WordWiseMenu.tsx`
- `ReadSettings.tsx`：
  - 新增并导出 `WordWiseCustomWords` 组件：搜索框（按 `lemma` 或 `gloss` 过滤）、按 `addedAt` 倒序展示词条及短释义、单个移除按钮、清空按钮。
  - 在 `WordWiseSettingsSection` 中同时展示「已加入的生词」与「已掌握的词」。
- `WordWiseMenu.tsx`：
  - 新增「已加入的生词」按钮（非空时展示计数）及对应 `Dialog` 承载 `<WordWiseCustomWords />`。

---

### 3. 移动端（`packages/app-expo`）

#### [MODIFY] `packages/app-expo/src/screens/ReaderScreen.tsx`
- 订阅 `customWords = useWordWiseStore((state) => state.customWords)`，在 `configureWordWise` 调用中传入 `customWords` 并加入 `useEffect` 依赖。
- `WordWiseCardModal` 的 `onKnown` 中判断：若 `wordWiseTap.isCustom && wordWiseTap.level === undefined` 调用 `removeCustomWord(wordWiseTap.lemma)`，否则调用 `markWordKnown(wordWiseTap.lemma)`。

#### [MODIFY] `packages/app-expo/src/components/reader/TranslationPanel.tsx`
- 调用 `useWordWiseSelectionAction({ text, dictResult, remoteTranslation, loadDictionary: loadWordWiseDictionaryMobile })`。
- 在译文结果下方提供触控友好的操作行（`minHeight: 44`，`flexWrap: "wrap"`）：
  - 离线命中时与「使用 {{provider}} 翻译」并排展示；
  - 离线未命中时展示在远程译文下方；
  - 分别对应 `add`（加入生词提示）与 `added`（已加入生词提示，点击移出）。

#### [MODIFY] `packages/app-expo/src/components/reader/WordWiseCardModal.tsx`
- 同桌面端：无音标时不渲染空的 `//`；无额外详释或不重复时省略详释区；`tap.isCustom && tap.level === undefined` 时主按钮显示 `t("reader.wordwise.removeCustom")`。

#### [MODIFY] `packages/app-expo/src/components/reader/WordWiseSheet.tsx` & `packages/app-expo/src/screens/reader/ReaderSettingsPanel.tsx`
- `WordWiseSheet.tsx`：
  - 新增并导出 `WordWiseCustomWordsRow`（搜索词形/释义、按 `addedAt` 倒序展示词条与释义、单个移除、清空）。
  - 在 `WordWiseSheet` 中新增「已加入的生词」展开项（与「已掌握的词」互斥展开），并将 `SheetShell` 的 `keyboardAware` 更新为 `showKnown || showCustom`。
- `ReaderSettingsPanel.tsx`：同时渲染 `<WordWiseCustomWordsRow />` 与 `<WordWiseSettingsRow />`。

#### [MODIFY] `packages/app-expo/assets/reader/reader.html`（由构建脚本生成）
- 运行 `pnpm --filter @readany/app-expo run build:reader`，将更新后的 `@readany/core/src/wordwise` 重新打包进移动端 WebView 资源。

#### [MODIFY] `packages/app-expo/src/screens/reader/reader-ai-integration.test.ts`
- 更新 `useWordWiseStore` mock，补充 `customWords: {}`、`addCustomWord: vi.fn()`、`removeCustomWord: vi.fn()`、`clearCustomWords: vi.fn()`。

---

## Verification Plan

### Automated Tests
1. 在 `packages/core/src/wordwise/__tests__/wordwise.test.ts` 中补充单元测试：
   - `formatCustomWordWiseGloss` 截断、多行、标点与短句行为；
   - `extractCustomWord` 与 `extractLookupWord` 分离：`extractCustomWord("“café,”")` 与 NFD `"cafe\u0301"` 均归一化为 `"café"`，同时 `extractLookupWord("café")` 保持返回 `null`；
   - `resolveWordWiseLemma`：跨语言将 `"pursued"` 解析为 `"pursue"`，将 `"communities"` 解析为 `"community"`；
   - `lookupWordWiseCustom` 覆盖：低级别 `w` 词（含词形变化 `pursued` → `pursue`）、基础表 `b` 词（含词形变化 `communities` → `community`）、词典外词（大小写、所有格 `'s`、规则复数/时态、连字符词 `well-known`、重音拉丁借词 `café`）、原型键安全（`constructor`）；
   - `injectWordWise` & `getWordWiseTap`：自定义词忽略 `hintLevel` 与句中首字母大写抑制、重音词 `café` 整体注入与点开词卡、CFI 往返一致、基础表与词典外词点开词卡返回完整信息；
   - `WordWiseReader.configure`：
     - 新增/修改自定义词立即重注入，相同内容新对象引用（模拟 WebView JSON 序列化）不触发无意义重注入；
     - 添加自定义连字符词 `self-conscious` 遮蔽 4 级子词 `conscious`，随后移除 `self-conscious` 时重新注入并恢复 `conscious` 提示；
     - 开启 `aiRefineEnabled = true` 且 `WordWiseCache` 预先命中该词时，`WordWiseReader` 将 `isCustom` 发生项从 `onActiveReady` 过滤排除，自定义短释义不被 AI 或缓存覆盖；
   - `useWordWiseStore`：`addCustomWord` 自动清理 `knownWords`、`markWordKnown` 自动清理 `customWords`、老版本持久化迁移。
2. 新增 `packages/core/src/hooks/__tests__/useWordWiseSelectionAction.test.ts` 测试：
   - 单英文词（含 `detective` 等已符合 `hintLevel` 的词在关闭/开启 WordWise 时均保持 `"add"` ↔ `"added"` 可切换）、多词短语（`"hidden"`）、曾标已掌握词（`"add"`）、词典外词及非 `zh-CN` 目标语言（如 `targetLang = "zh-TW"` 时 `"pursued"` 解析为 `"pursue"` 并与 `zh-CN` 共享已加入状态）。
3. 桌面端与移动端行为验证：
   - `packages/app` 组件渲染与类型检查（`TranslationPopover`、`WordWiseCardPopover`、`WordWiseMenu`、`ReadSettings`）；
   - `packages/app-expo` 组件及桥接测试（`TranslationPanel`、`WordWiseCardModal`、`WordWiseSheet`、`ReaderScreen`、`reader-ai-integration.test.ts`）。
4. 运行完整验证命令：
   ```bash
   pnpm --filter @readany/core test
   pnpm --filter @readany/app-expo run build:reader
   pnpm --filter @readany/app-expo test
   pnpm --filter app build
   pnpm run lint
   ```

### Manual Verification
1. 低级别/基础词（如提示级别设 1 后长按 `community` 或 `detective` 翻译；或提示级别设 5 时在未开启 WordWise 的书里长按 `detective`）点击「加入生词提示」，确认可正常一键加入/移出，开启 WordWise 后当前页所有该词及其词形变化立即出现提示；
2. 词典外生词/连字符词（如 `self-conscious`）/重音词（如 `café`）走远程翻译后点击加入，确认行间短释义正常、点开词卡无空 `//` 且显示完整译文、点击「移出生词提示」立即隐藏（且 `self-conscious` 移除后恢复子词 `conscious` 提示）；
3. 同时开启「AI 语境释义」时，验证手动加入的生词保持用户保存的自定义短释义，不被 AI 覆盖；
4. 对已标过「已掌握」的词再次翻译并加入，确认恢复提示且从已掌握列表移出；
5. 非简中目标语言（如繁中/日文）下长按 `pursued` 翻译并加入，切回简中或开启 WordWise 时确认词元统一为 `pursue` 且状态同步；
6. 在桌面端与移动端的生词提示菜单与设置中测试「已加入的生词」搜索、单个移除、清空及跨书全局生效。
