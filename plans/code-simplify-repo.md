# ReadAny 全仓 Code Simplify 分批重构计划

## 目标与背景

对 ReadAny 仓库（约 793 个源码文件、约 20.2 万行代码，覆盖 `@readany/core`、`app`、`app/src-tauri`、`app-expo`、`cli`、`feedback-worker`、`website`）执行**零回归、保持行为一致**的深度简化审计与分批重构，从 **UX / DX / AX** 三个维度净降低代码复杂度、重复度与上下文认知负担。

遵循 **Whole-Project Bounded-Batch Gate**（全仓有界分批原则）：
- 将全仓高 ROI 热点分为 **4 个独立批次**，每次只执行并验证一个批次。
- **Batch #1** 聚焦**高 ROI、低风险、具备完善单测/编译安全网**的内部简化（覆盖 `core`、`app-expo` 透传 store 以及 `src-tauri` Rust 后端），预计净削减 **~380+ 行重复/样板代码**并消除 **11 处 Rust 生产路径 panic 风险**。
- **Batch #2 ~ #4** 涉及跨包公共契约或巨型未测模块拆分，列入后续路线图并在每批启动前单独确认。

### 仓库验证基线（只读实测）

| 模块 | 命令 | 基线状态 |
| --- | --- | --- |
| `@readany/core` | `pnpm --filter @readany/core test` | 94 个测试文件 / **827 passed** (3.6s) |
| `@readany/core` (TS) | `pnpm --filter app exec tsc -p ../core/tsconfig.json --noEmit` | **0 errors** |
| `@readany/app-expo` | `pnpm --filter @readany/app-expo test` | 28 个测试文件 / **293 passed** (1.7s) |
| `@readany/app-expo` | `pnpm --filter @readany/app-expo exec tsc --noEmit` | **0 errors** |
| `app` (Desktop) | `pnpm --filter app exec tsc --noEmit` | **0 errors**（目前 0 个单元测试文件） |
| `app/src-tauri` (Rust) | `cargo test --lib` | **18 passed / 0 failed** (0.01s) |
| `@readany/cli` | `pnpm --filter @readany/cli check` / `test` | `tsc` **0 errors**；Vitest 133/134（1 个既有失败用例，与 Batch #1 无关） |
| 根级 Biome | `pnpm exec biome check` | 当前环境异常退出（OOM），验证以 `tsc` / `vitest` / `cargo clippy` + `git diff` 审查为准 |

---

## User Review Required

> [!IMPORTANT]
> 本计划严格遵循只读审计原则；在获得确认前不会修改任何源码、测试或配置。请确认以下决策项：

1. **Batch #1 审批**：是否同意先执行 **Batch #1（`S1`–`S5`）**？
2. **`S6`（`Needs Decision` — Public Contract）**：`missing-book-prompt-store.ts` 在 `packages/app` 和 `packages/app-expo` 中是 49 行完全相同的副本（仅字段名 `open` vs `visible` 不同）。是否同意在本批次一并提升至 `@readany/core/stores/missing-book-prompt-store.ts` 并统一字段名？
   - **选项 A（推荐）**：提升到 `@readany/core/stores`，双端透传，并在 `packages/app-expo/src/components/shared/MissingBookPrompt.tsx` 中用 `{ open: visible, ... }` 解构保留本地引用（净减少 ~45 行重复代码）。
   - **选项 B**：暂不动公共导出，留待 Batch #2 统一处理 store 迁移。
3. **后续批次优先级**：Batch #1 完成并验证后，优先推进哪个批次？
   - **Batch #2**：双端并行 Store 与统计工具收敛（`library-store`、`settings-store`、`tts-store`、`vector-model-store`、`persist`、`stats-utils`）
   - **Batch #3**：`@readany/core` 巨型核心模块拆分（`reading-agent.ts`、`sync-files.ts`、`feedback-service.ts`）
   - **Batch #4**：桌面/移动端阅读器巨型文件（`FoliateViewer.tsx`、`ReaderView.tsx`、`ReaderScreen.tsx`、`useReaderTTS.ts`）+ `readany_cli.rs` + `cli/commands.ts`

---

## 全仓诊断清单（按 5 Pillars 与批次排序）

| ID | 批次 | Pillar | 目标位置 | 自治等级 | 影响 | 核心问题与净收益 |
| --- | --- | --- | --- | --- | --- | --- |
| **S1** | Batch #1 | Minimalism & Ablation | `packages/core/src/ai/llm-provider.ts:680-824` | `Auto-Apply` | `DX`, `AX` | `case "deepseek"` 与 `default` 中 `if (isDeepSeek)` 逐字复制了约 70 行 `ChatDeepSeekFixed` 类；提取统一工厂消除重复与 6 处重复 `any` |
| **S2** | Batch #1 | Minimalism & Reuse | `packages/app-expo/src/stores/reader-store.ts:1-187` | `Auto-Apply` | `DX`, `AX` | `app-expo` 中 `reader-store.ts`（与 `core` 相似度 97%，仅多支持向后兼容的可选参数 `chapterHref?: string`）改为薄透传 `@readany/core/stores/reader-store`（与 `packages/app` 一致），净删 ~180 LOC |
| **S3** | Batch #1 | Concise Errors & Minimalism | `packages/core/src/db/db-core.ts:535-735` | `Auto-Apply` | `DX`, `AX` | 35+ 处重复 `try { await database.execute("ALTER TABLE ...") } catch {}` 迁移块收敛为局部辅助函数 `execIdempotentSql` / `execIdempotentSqlBatch`，并补充迁移顺序与组合回填单测，净减 ~130+ LOC |
| **S4** | Batch #1 | Ecosystem & Type Reuse | `packages/core/src/utils/chat-utils.ts:47-249`, `packages/core/src/hooks/use-streaming-chat.ts:280-286` | `Auto-Apply` | `DX`, `AX` | 复用既有 `Part` / `ToolCall` / `ReasoningStep` / `PartsOrderEntry` 类型收紧 `chat-utils.ts` 内部 7 处 `any`（保持空 `parts: []` 回退与旧引用原样透传兼容性），移除 `use-streaming-chat.ts:283-284` 冗余强制断言 |
| **S5** | Batch #1 | Concise Errors (Rust) | `packages/app/src-tauri/src/vector/mod.rs:329-442`, `packages/app/src-tauri/src/db/mod.rs:156-164`, `packages/app/src-tauri/src/db/schema.rs:172-195` | `Auto-Apply` | `DX`, `AX` | 抽出 `lock_vector_db` 与 `with_vector_db`（服务 5 个只读命令；`vector_reinit` 直接可变借用、`vector_shutdown` 允许空库成功），消除 9 处生产 `.lock().unwrap()`；2 处启动 `.expect()` 改为 `?`；16 行重复 `ALTER TABLE` 收敛为循环 |
| **S6** | Batch #1 (Optional) | Minimalism & Reuse | `packages/app/src/stores/missing-book-prompt-store.ts:1-49`, `packages/app-expo/src/stores/missing-book-prompt-store.ts:1-49` | `Needs Decision` | `DX`, `AX` | 可选将双端 100% 重复的 49 行 `missing-book-prompt-store.ts` 提升至 `@readany/core/stores`（统一 `open`，移动端用 `{ open: visible }` 解构） |
| **S7** | Batch #2 | Architecture & Reuse | `packages/app/src/stores/library-store.ts` (1362L) vs `packages/app-expo/src/stores/library-store.ts` (1501L) | `Needs Decision` | `DX`, `AX` | 提取跨端共享书库状态/纯归约逻辑至 `@readany/core`，双端仅保留平台导入/文件适配层 |
| **S8** | Batch #2 | Architecture & Reuse | `packages/app-expo/src/stores/{app,settings,tts,vector-model}-store.ts` & `persist.ts` vs `packages/core/src/stores/*` | `Needs Decision` | `DX`, `AX` | 统一通过 `IPlatformService` 与平台默认值配置共享 core store（含评估 `app-store.ts` `initialCfi` 覆盖与导出类型差异），消除 ~1500+ LOC 并行维护漂移 |
| **S9** | Batch #2 | Minimalism & Reuse | `packages/app/src/components/stats/stats-utils.ts` (293L) vs `packages/app-expo/src/screens/stats/stats-utils.ts` (189L) | `Needs Decision` | `DX`, `AX` | 纯统计计算/格式化收敛进 `@readany/core/stats` |
| **S10** | Batch #3 | File Decomposition | `packages/core/src/ai/agents/reading-agent.ts:1-1438` | `Needs Decision` | `DX`, `AX` | 按职责拆分为路由分类、工具执行封装、主循环编排 3 个同级内部模块，对外出口不变 |
| **S11** | Batch #3 | File Decomposition | `packages/core/src/sync/sync-files.ts:1-1515`, `per-book-sync.ts` (1085L), `simple-sync.ts` (976L) | `Needs Decision` | `DX`, `AX` | 拆分传输原语、远程清单缓存与三阶段编排；复用跨同步模块的路径/哈希/字节格式化工具 |
| **S12** | Batch #3 | File Decomposition | `packages/core/src/feedback/feedback-service.ts:1-648` | `Needs Decision` | `DX`, `AX` | 分离日志采集/脱敏落盘与反馈提交/状态查询客户端 |
| **S13** | Batch #4 | Frontend UX / State Machine | `packages/app/src/components/reader/FoliateViewer.tsx` (3987L), `packages/app/src/components/reader/ReaderView.tsx` (3260L) | `Needs Decision` (0 单测) | `UX`, `DX`, `AX` | 先抽出纯函数（脚注预览、选区几何、排版/TTS 可见区评分，含评估 `FoliateViewer` 去脚注与 `ReaderView` 仅折叠空白的 TTS 标识语义差异）并补最小表征测试，再收敛 `ReaderView` 的 12 个布尔 `useState` |
| **S14** | Batch #4 | Frontend UX / State Machine | `packages/app-expo/src/screens/ReaderScreen.tsx` (2382L), `packages/app-expo/src/screens/reader/useReaderTTS.ts` (2714L) | `Needs Decision` | `UX`, `DX`, `AX` | 抽出 `useReaderTTS` 中的纯队列去重/上下文归并函数（已有 Vitest）；将 `ReaderScreen` 离散弹窗布尔状态收敛为判别联合 |
| **S15** | Batch #4 | File Decomposition (Rust / CLI) | `packages/app/src-tauri/src/readany_cli.rs` (1392L), `packages/cli/src/commands.ts` (1289L) | `Needs Decision` | `DX`, `AX` | 拆分 `readany_cli.rs` 为 `args.rs` / `node.rs` / `mod.rs`（保留 `readany_cli_run` 与全部 10 个单测）；拆分 `commands.ts` 参数解析、Agent/Skill 安装与分发逻辑 |

---

## Proposed Changes — Batch #1（详细执行方案）

以下为 **Batch #1** 的精确改动设计，按依赖层从底向上组织。

### 1. `@readany/core` — AI、DB 迁移与 Chat 类型简化

#### [MODIFY] `packages/core/src/ai/llm-provider.ts`
- **问题 (`S1`)**：`createChatModelFromEndpoint` 中 `case "deepseek":`（L684-749）与 `default:` 下的 `if (isDeepSeek)`（L757-824）包含两段完全相同的 `class ChatDeepSeekFixed extends ChatDeepSeek` 定义及构造逻辑。
- **方案**：在模块内部提取共享辅助函数 `createDeepSeekChatModel(...)`：
```ts
async function createDeepSeekChatModel(params: {
  endpoint: AIEndpoint;
  model: string;
  apiKey: string;
  endpointFetch: typeof globalThis.fetch;
  temperature: number;
  maxTokens?: number;
  streaming: boolean;
}) {
  const { ChatDeepSeek } = await import("@langchain/deepseek");
  class ChatDeepSeekFixed extends ChatDeepSeek {
    // 单一实现：_reasoningMap / _generate / _streamResponseChunks / completionWithRetry / _buildReasoningMap
  }
  return new ChatDeepSeekFixed({
    model: params.model,
    apiKey: params.apiKey,
    configuration: {
      ...(params.endpoint.baseUrl ? { baseURL: getEndpointBaseUrl(params.endpoint) } : {}),
      fetch: params.endpointFetch,
    },
    temperature: params.temperature,
    maxTokens: params.maxTokens,
    streaming: params.streaming,
  } as ConstructorParameters<typeof ChatDeepSeek>[0]);
}
```
- **零回归保证**：两处调用传入完全相同的参数与 `baseURL` 条件展开逻辑，对外导出和运行时行为 100% 一致。

#### [MODIFY] `packages/core/src/db/db-core.ts`
- **问题 (`S3`)**：`initDatabase()`（L535-735）中存在 35+ 处近乎相同的 `try { await database.execute("ALTER TABLE ..."); } catch { // Column already exists }` 样板块，使单函数膨胀至 420+ 行。
- **方案**：在模块内提取两个局部幂等迁移辅助函数（不改变异常捕获边界，保持与现有旧库兼容行为 100% 一致）：
```ts
async function execIdempotentSql(database: IDatabase, sql: string): Promise<void> {
  try {
    await database.execute(sql);
  } catch {
    // Column/index already exists or legacy table shape — safe to ignore
  }
}

async function execIdempotentSqlBatch(database: IDatabase, statements: readonly string[]): Promise<void> {
  for (const sql of statements) {
    await execIdempotentSql(database, sql);
  }
}
```
- **注意事项**：
  - 涉及顺序依赖的复合迁移（如 L664-672 添加 `book_tags.id` 后紧跟 `UPDATE book_tags SET id = ...`；L680-689 添加 `reading_sessions.updated_at` 后紧跟 `UPDATE`）保持在同一个 `try` 语义内（仅在 `ALTER TABLE` 成功时执行回填，避免每次启动重复全表 `UPDATE`）。
  - 非幂等建表语句（L565-591 等 `CREATE TABLE IF NOT EXISTS`）保持直接 `await database.execute(...)`，失败必须继续向上传播。
  - 在 `packages/core/src/db/__tests__/db-core.test.ts` 补充单测，覆盖 `execIdempotentSql` / `execIdempotentSqlBatch` 执行顺序、非幂等建表失败传播，以及 `ALTER TABLE` 失败时复合回填短路的语义。

#### [MODIFY] `packages/core/src/utils/chat-utils.ts` & `packages/core/src/hooks/use-streaming-chat.ts`
- **问题 (`S4`)**：
  - `chat-utils.ts` 中 `findCitationIndexFromToolCalls`、`convertToMessageV2` 内部大量使用 `any[]`、`Map<string, any>`、`r: any`、`tc: any`。
  - `use-streaming-chat.ts:283-284` 中 `p.type === "quote"` 分支内仍使用 `(p as any).text` 和 `(p as any).source`，而 `Part`（`packages/core/src/types/message.ts:78-86`）判别联合已自动收窄为 `QuotePart`。
- **方案**：
  - 直接复用仓库已有类型：`Part`（`types/message.ts:78`）、`Message`、`ToolCall`、`ReasoningStep`、`PartsOrderEntry`（`types/chat.ts:30-74`），在 `chat-utils.ts` 内部定义兼容形态 `LegacyMessageInput`（含 `parts?: Part[]`），将内部 `parts` 数组标注为 `Part[]`，`reasoningMap` / `toolCallMap` 明确标注为 `Map<string, ReasoningStep>` / `Map<string, ToolCall>`。
  - 保持公开入口兼容性：当 `m.parts` 存在但为空数组（`parts.length === 0`）时，继续走 `partsOrder` 或遗留字段回退路径；`partsOrder` 中遗留 `citation` 条目缺少可选字段（`bookId` / `chapterTitle` / `chapterIndex` / `cfi` / `text`）时保持原样透传边界，不引入额外默认值或运行时破坏。
  - 在 `packages/core/src/utils/chat-utils.test.ts` 补充空 `parts: []` 回退及缺字段遗留 `citation` 透传的单测。
  - 在 `use-streaming-chat.ts:283-284` 移除 `(p as TextPart)` / `(p as any)` 强制断言，直接访问收窄后的 `p.text` / `p.source`。

---

### 2. `@readany/app-expo` — 消除 `reader-store` 冗余分叉

#### [MODIFY] `packages/app-expo/src/stores/reader-store.ts`
- **问题 (`S2`)**：当前 187 行完整实现与 `@readany/core/src/stores/reader-store.ts`（189 行）相似度 97%，唯一差异是 `core` 额外支持可选参数 `chapterHref?: string`（向后完全兼容）。桌面端 `packages/app/src/stores/reader-store.ts` 已是 9 行薄透传。
  - 注：`packages/app-expo/src/stores/app-store.ts` 与 `core` 在 `initialCfi` 覆盖语义及 `TabType` / `SettingsTab` 导出类型上存在差异，且通过 `stores/index.ts:5-6` 公开导出，留待 Batch #2 `S8` 统一评估收敛。
- **方案**：将 `reader-store.ts` 替换为与桌面端一致的薄透传：
```ts
/**
 * Reader store — thin re-export from core
 */
export { useReaderStore } from "@readany/core/stores/reader-store";
export type {
  NavigationHistoryItem,
  ReaderTab,
  ReaderState,
} from "@readany/core/stores/reader-store";
```

---

### 3. [OPTIONAL — 取决于决策 2] `S6` 统一 `missing-book-prompt-store.ts`

- 若批准 **选项 A**：
  - `[NEW]` `packages/core/src/stores/missing-book-prompt-store.ts`（并在 `packages/core/src/stores/index.ts` 导出）
  - `[MODIFY]` `packages/app/src/stores/missing-book-prompt-store.ts` 改为薄透传
  - `[MODIFY]` `packages/app-expo/src/stores/missing-book-prompt-store.ts` 改为薄透传
  - `[MODIFY]` `packages/app-expo/src/components/shared/MissingBookPrompt.tsx:16-39` 使用 `{ open: visible, title, description, confirmLabel, cancelLabel, resolvePrompt }` 解构，保持组件内部 `visible` 引用不变
- 注：原桌面端 `FoliateViewer.tsx:327-340` 与 `ReaderView.tsx:164-170` 的 TTS 标识函数因前者调用 `cleanText` 去脚注而后者仅折叠空白，二者语义并不等价，已移出 Batch #1 并入 Batch #4 `S13` 表征测试后处理。

---

### 4. `packages/app/src-tauri` (Rust) — 消除生产 `.unwrap()` 与样板重复

#### [MODIFY] `packages/app/src-tauri/src/vector/mod.rs`
- **问题 (`S5`)**：L333-442 中 `init_vector_db` 与 7 个 `#[tauri::command]` 存在 **9 处 `.lock().unwrap()`**（Mutex poisoned 时直接 panic 崩溃），1 处 `.expect("failed to resolve data root")`，以及 5 段几乎完全相同的只读命令样板代码。
- **方案**：
  - 引入局部 helper（闭包统一返回 `Result<T, String>`，兼容 `storage::resolve_data_root(&app) -> Result<PathBuf, String>`）：
    ```rust
    fn lock_vector_db<'a>(
        state: &'a tauri::State<'a, VectorDBState>,
    ) -> Result<std::sync::MutexGuard<'a, Option<VectorDB>>, String> {
        state
            .db
            .lock()
            .map_err(|e| format!("Vector database lock poisoned: {e}"))
    }

    fn with_vector_db<T>(
        app: &AppHandle,
        f: impl FnOnce(&VectorDB) -> Result<T, String>,
    ) -> Result<T, String> {
        let state = app.state::<VectorDBState>();
        let guard = lock_vector_db(&state)?;
        let db = guard
            .as_ref()
            .ok_or_else(|| "Vector database not initialized".to_string())?;
        f(db)
    }
    ```
  - 5 个只读命令（`vector_insert`、`vector_delete_by_book`、`vector_search`、`vector_get_stats`、`vector_rebuild`）统一使用 `with_vector_db(&app, |db| ...)`；`vector_rebuild` 在闭包内于确认 `db` 已初始化后调用 `let app_dir = storage::resolve_data_root(&app)?;` 并保留 `.map_err(|e| e.to_string())`。
  - `vector_reinit` 使用 `let mut guard = lock_vector_db(&state)?;` 与 `guard.as_mut().ok_or_else(|| "Vector database not initialized".to_string())?`；`vector_shutdown` 使用 `let mut guard = lock_vector_db(&state)?; *guard = None; Ok(())`，确保未初始化时也能安全返回 `Ok(())`（兼容 `desktop-library-root.ts:211-216` 迁移路径）。
  - `init_vector_db` 中 `storage::resolve_data_root(app)` 由 `.expect(...)` 改为 `.map_err(|e| anyhow::anyhow!("failed to resolve data root: {e}"))?`，并用 `map_err` 替代两处 `.lock().unwrap()`。

#### [MODIFY] `packages/app/src-tauri/src/db/mod.rs`
- **问题 (`S5`)**：`init_database_sync`（L157）返回 `anyhow::Result<()>`，但仍对 `storage::resolve_data_root(app)` 调用 `.expect("failed to resolve data root")`。
- **方案**：改为 `.map_err(|e| anyhow::anyhow!("failed to resolve data root: {e}"))?`，由 `lib.rs:140` 既有的 `if let Err(e)` 日志处理统一兜底，避免启动期无谓 panic。

#### [MODIFY] `packages/app/src-tauri/src/db/schema.rs`
- **问题 (`S5`)**：L173-194 连续 16 行重复对 8 张表执行 `ALTER TABLE <table> ADD COLUMN sync_version` / `last_modified_by`。
- **方案**：收敛为 `const SYNCED_TABLES: &[&str] = &["books", "highlights", "notes", "bookmarks", "threads", "messages", "reading_sessions", "skills"];` 循环（与 `db-core.ts:594-618` 风格对齐），保持逐条语句顺序与幂等语义 100% 不变。

---

## Verification Plan（Batch #1）

### Automated Tests & Static Checks
1. **Core 单元测试 + 类型检查**：
   ```bash
   pnpm --filter @readany/core test
   pnpm --filter app exec tsc -p ../core/tsconfig.json --noEmit
   ```
   预期：全部 94+ 个测试文件、827+ 用例通过（重点覆盖新增的 `db-core.test.ts` 迁移测试、`chat-utils.test.ts` 遗留边界测试），`core` `tsc` 0 errors。
2. **App-Expo 单元测试 + 类型检查**：
   ```bash
   pnpm --filter @readany/app-expo test
   pnpm --filter @readany/app-expo exec tsc --noEmit
   ```
   预期：28 个测试文件 / 293 用例全绿，`tsc` 0 errors。
3. **Desktop App & CLI 类型检查**：
   ```bash
   pnpm --filter app exec tsc --noEmit
   pnpm --filter @readany/cli check
   ```
   预期：均 0 errors。
4. **Rust 后端编译、Lint 与单元测试**：
   ```bash
   cd packages/app/src-tauri && cargo test --lib && cargo clippy --all-targets
   ```
   预期：18/18 tests passed，新增代码零 clippy 警告。
5. **变更审计**：
   ```bash
   git diff --stat
   ```
   确认净行数显著下降、无意外外部契约变更或未受控防御代码新增。

### 风险与回退检查点（Re-plan if）
- `app-expo` 的 Metro/TS 路径解析或测试 mock（如 `reader-ai-integration.test.ts`）对透传后的 `@readany/core/stores/reader-store` 产生模块解析差异。
- `chat-utils.ts` 收紧类型后导致任意包（`core`/`app`/`app-expo`/`cli`）`tsc` 报错。
- `cargo clippy --all-targets` 暴露已有依赖特性或 macOS SDK 相关的非本批次编译问题。
