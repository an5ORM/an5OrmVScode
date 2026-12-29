# Changelog

## [Unreleased]

### Added
- **Multi-dialect index introspection and `unique` column metadata in MCP `an5_describe_table` (`src/mcp/describe-table.ts`, `src/mcp/tools.ts`)**: Added `describeIndexes()` (`pg_class`/`pg_index` with `current_schema()`, `indisvalid`, and key-column filtering on PostgreSQL; `INFORMATION_SCHEMA.STATISTICS` on MySQL; `sys.indexes` on SQL Server; `pragma_index_list`/`pragma_index_info` on SQLite) so `an5_describe_table` returns live `indexes` alongside `columns`, exposed `unique` flags on schema-described columns, and aligned `parseTableReference()` identifier quoting; verified in `test/mcp-regressions.test.js`.
- **Live vector collection discovery across Qdrant, Chroma, Pinecone, Weaviate, Milvus, and NBase (`src/connections/probe.ts`, `src/mcp/tools.ts`)** — updated `listVectorCollections()` (used by Workspace Tooling Data Explorer and MCP `an5_list_vector_collections`) to call `adapter.$listVectorCollections()` and `store.listCollections()` so Qdrant, Chroma, Pinecone, Weaviate, and Milvus adapters discover live collections/classes/namespaces cleanly while retaining configured fallbacks for older `@an5/adapters` releases; verified in `test/connections.test.js` and `test/mcp-regressions.test.js`.
- **Data & Vector Explorer BM25/hybrid search & read-only vector MCP tools (`src/connections/probe.ts`, `src/connections/ui.ts`, `src/connections/runtime.ts`, `media/connections.{html,js}`, `src/mcp/tools.ts`)** — added `Text: BM25 query (NBase)` and `Hybrid: Vector + BM25 (NBase)` modes (`text`, optional JSON/auto `vector`, `alpha`, `rerank`, `includeText`) in the Workspace Tooling Explorer, extracted shared `safeIdent`, `listVectorCollections`, and `buildVectorSearchArgs` validation helpers in `probe.ts`, and added two read-only MCP tools: `an5_list_vector_collections` (NBase `listCollections()` and external vector store collection discovery) and `an5_vector_search` (dense similarity, NBase BM25 `text`, and dense+BM25 hybrid search with finite-vector, `alpha`, `rrfK`, `take`, and identifier validation); verified across `test/mcp.test.js` (23 tools), `test/mcp-regressions.test.js`, `test/connections.test.js`, and Chromium `test/webview-browser.test.js`.

### Fixed
- **Google Sheets MCP `an5_vector_search` tab parity, live `an5_database_health` verification, and query `key=` redaction (`src/connections/probe.ts`, `src/mcp/tools.ts`, `test/mcp-regressions.test.js`)**: Exported `safeSheetTab()` from `probe.ts` and updated `an5_vector_search` to accept spaced/punctuated Google Sheets tab names (such as `"Team's Sheet"`) and report `provider: 'googlesheets'` on `An5SheetsAdapter` proxies without `.dialect`; updated `an5_database_health` to reuse `isGoogleSheetsAdapter()`/`isVectorOnlyAdapter()` and verify live Sheets connectivity via `adapter.listSheets()` (returning `sheetCount` on success and sanitized `{ connected: false, error }` on failure); and updated `sanitizeSecretText()` to redact `key=` query/key-value secrets (such as Google API `?key=...` parameters) while leaving compound names like `primaryKey=` untouched. Verified in `test/mcp-regressions.test.js`.
- **NBase Visual Builder URI serialization & round-trip parsing (`media/connections.js`, `test/webview-browser.test.js`)**: Included the `fVectorCollection` (`collection=...`) field when building `nbase://` / `nbase:https://` connection URIs and expanded `parseUriToBuilder()`'s NBase allowlist to `['collection', 'namespace', 'method', 'apiKey', 'token']` so NBase collection/namespace and API key profiles open cleanly in Visual Builder, survive Builder ↔ Raw tab switching, and keep unrepresented options such as `timeoutMs` intact in Raw mode; verified in Chromium (`test/webview-browser.test.js`).
- **Google Sheets Workspace Tooling probe & Explorer support (`src/connections/probe.ts`, `test/connections.test.js`)**: Updated `probeConnection()` and `runExplorerAction()` to detect `googlesheets` adapters (including `An5SheetsAdapter` proxies without `adapter.dialect`), probe via `listSheets()` instead of `SELECT 1 AS an5_connection_test`, list sheet tabs via `listSheets()` instead of querying `INFORMATION_SCHEMA.TABLES`, allow spaces/punctuation in sheet tab names, and fall back to escaped `readRange('<tab>!A1:ZZ51')` reads when fetching rows.
- **PostgreSQL `UDT_NAME` column resolution and Google Sheets MCP `an5_describe_table` / `an5_database_health` parity (`src/mcp/describe-table.ts`, `src/mcp/tools.ts`, `test/mcp-regressions.test.js`)**: Updated `describeColumns()` to resolve PostgreSQL `USER-DEFINED` (e.g. `pgvector` `vector`) and `ARRAY` (`_text`) types via `c.UDT_NAME` and introspect Google Sheets tab headers via escaped `readRange('<tab>!A1:ZZ1')` queries, and updated `an5_database_health` to report `provider: 'googlesheets'` and `spreadsheetId` on Google Sheets connections even when using a proxy without `adapter.dialect`.
- **PostgreSQL `current_schema()`, escaped identifier quotes, and unified secret redaction (`src/connections/probe.ts`, `src/connections/runtime.ts`, `src/mcp/describe-table.ts`)**: Shared `sanitizeSecretText()` between `probe.ts` (`sanitizeError`) and `runtime.ts` (`sanitizeStderr`) so `an5_verify_query`, `an5_database_health`, and probe stderr redact `@` in URL passwords, quoted key-value secrets, `clientSecret`/`authToken`/`secret`, and `Bearer` tokens consistently; updated PostgreSQL `describeColumns()` and Explorer table listing to use `current_schema()` and filter `pg_toast*`/`pg_temp_*` schemas; and unescaped doubled delimiter quotes (`""`, `]]`, `` `` ``) in `parseTableReference()`. Verified in `test/mcp-regressions.test.js` and `test/connections.test.js`.
- **Hardened `sanitizeStderr` secret redaction (`src/connections/runtime.ts`, `test/connections.test.js`)**: Redacted URL passwords containing unencoded `@`, quoted key-value secrets containing spaces/semicolons (plus `clientSecret`, `authToken`, `secret`), and `Bearer` tokens. Verified in `test/connections.test.js`.
- **Credential redaction in MCP `an5_verify_query` and `an5_database_health` responses (`src/connections/probe.ts`, `src/mcp/tools.ts`, `test/mcp-regressions.test.js`)**: Exported `sanitizeError` from `probe.ts` and applied it to `an5_verify_query` errors and `an5_database_health` (`health.endpoint`, `health.error`, and caught errors) so URI passwords and key/value secrets are redacted before returning to MCP callers. Verified in `test/mcp-regressions.test.js`.
- **Vector Data Explorer collection listing, `topK` forwarding, and MCP `an5_database_health` checks (`src/connections/probe.ts`, `src/mcp/tools.ts`)** — fixed `runExplorerAction()` to list collections from `adapter.nbaseClient().client.listCollections()` (falling back to configured collection names for NBase and `adapter.vectorStore()` across Qdrant, Chroma, Pinecone, Weaviate, and Milvus instead of calling non-existent `adapter.$listCollections`), forwarded Explorer `topK` as `take` (plus `collection` for vector-only stores) to `adapter.table(table).vectorSearch()`, guarded `probe.ts` CLI entrypoint behind `require.main === module`, and updated `an5_database_health` to inspect `adapter.$vectorHealth()` on vector-only adapters instead of reporting unhealthy vector stores as connected; verified in `test/connections.test.js` and `test/mcp-regressions.test.js`.
- **Hardened GitHub Release self-updater (`src/updater.ts`, `test/updater.test.js`)** — replaced `startsWith` URL checks with strict `URL` validation allowing only HTTPS `github.com`, `objects.githubusercontent.com`, and `release-assets.githubusercontent.com` without userinfo, validated `html_url` before calling `openExternal`, switched VSIX and `SHA256SUMS.txt` downloads to manual redirect handling (max 5 hops, validating every `Location` target), matched `SHA256SUMS.txt` entries strictly by filename (rejecting suffix spoofs), and wrote downloaded VSIX archives into a unique `mkdtempSync` directory cleaned up in `finally`. Added unit tests in `test/updater.test.js`.

## [1.3.13] - 2026-12-26

### Added
- **SHA-256 verified GitHub Release self-updater (`src/updater.ts`, `src/extension.ts`, `package.json`)** — added the `an5.checkUpdate` (`AN5: Check Extension Update (GitHub Releases)`) command to check `an5ORM/an5OrmVScode` GitHub Releases, verify downloaded VSIX artifacts against `SHA256SUMS.txt` before installation, and install updates in place.
- **Release checksum artifact (`.github/workflows/ci-release.yml`)** — generated and uploaded `SHA256SUMS.txt` alongside the packaged `.vsix` asset on every GitHub Release.

## [1.3.12] - 2026-12-25

### Changed
- **Tabbed Workspace Tooling webview UI (`media/connections.html`, `media/connections.css`, `media/connections.js`)** — organized the overview into five top-level tabs (**Connections**, **Explorer**, **Actions**, **Settings**, **MCP & Agent**) with full `role="tablist"` / `role="tab"` / `aria-selected` / `aria-controls` accessibility, keyboard navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`), a synchronized profile count badge on the Connections tab, horizontal scrolling on narrow viewports (420px), grouped action cards (**Schema & Sync**, **Migrations**, **Snapshots & Cleanup**), descriptive MCP & Agent action cards, and segmented ARIA sub-tabs for **Visual Builder** vs **Raw Connection String**. Focused `configureMode` continues to hide workspace tabs and unrelated panels; verified in `test/webview-browser.test.js`.

### Fixed
- **Read-only CTE (`WITH ... SELECT`) and mutation-keyword hardening in MCP query guard (`src/mcp/select-query.ts`, `src/mcp/tools.ts`)** — updated `assertSelectQuery()` to allow single-statement read-only `WITH ... SELECT` (including `WITH RECURSIVE`) CTEs alongside `SELECT` across `an5_query_database` and `an5_verify_query`, matching the documented MCP guardrail behavior, while expanding the blocked keyword set with `TRUNCATE`, `REPLACE`, `GRANT`, `REVOKE`, `PRAGMA`, `ATTACH`, `DETACH`, `VACUUM`, `REINDEX`, `COPY`, and `RETURNING` to reject data-modifying CTEs; verified in `test/mcp-regressions.test.js`.
- **SQLite `file:`/`Data Source=` & PostgreSQL/MySQL ADO connection parity (`src/connections/store.ts`, `src/connections/runtime.ts`, `src/mcp/schema-reader.ts`)** — updated `providerOf()`, `normalizeConnectionString()`, and `loadSchemaModels()` to classify `file:` URIs, `Data Source=:memory:` / `*.sqlite`/`*.sqlite3`/`*.db` (including relative path normalization), MySQL `AllowPublicKeyRetrieval`/`AllowUserVariables`, and PostgreSQL ADO/libpq `Port=5432`/`Host=` hints accurately while keeping SQL Server `Data Source=<host>` on `mssql`; verified in `test/connections.test.js`.
- **Fallback `.an5` schema parser parity (`src/mcp/fallback-parser.ts`)** — added `@@schema("")` empty-schema support, parenthesized/multi-word SQL type parsing (`DECIMAL(10, 2)`, `DOUBLE PRECISION`, `CHARACTER VARYING`, `TIMESTAMP ...`), balanced attribute splitting (`@unique(map: "...")` detection and non-greedy `@description("...")` capture), `view` block parsing with triple-quoted `@@sql("""...""")` brace resilience, and skipping read-only views in `analyzeSchema()`; verified in `test/mcp.test.js`.
- **Schema-qualified MCP table introspection & client tool metadata (`src/mcp/describe-table.ts`, `src/mcp/tools.ts`)** — added `parseTableReference()` so `an5_describe_table` and `describeColumns()` match `@@schema("...")` models via `qualifiedTable(m)` and split `schema.table`, `[schema].[table]`, `"schema"."table"`, and `` `schema`.`table` `` cleanly when querying live catalogs, and updated the `an5_generate_client` tool description to list all 8 supported languages (`TypeScript, Python, .NET, Go, Rust, Java, Kotlin or Swift`); verified in `test/mcp-regressions.test.js`.
- **Connection dialect parity and Data Explorer credential redaction (`src/connections/store.ts`, `src/connections/runtime.ts`, `media/connections.js`)** — recognized `mysql2://` URIs alongside `mysql://`/`mariadb://` plus MySQL (`Port=3306`) and PostgreSQL (`Host=` with `Port=5432`/`DbName=`/`sslmode=`) ADO connection strings in `providerOf()`, added `mysql2:` URL support to the Visual Builder protocol map in `media/connections.js`, and extracted shared `sanitizeStderr()` redaction in `src/connections/runtime.ts` so `runExplorer()` masks credentials and secret query/key-value pairs from child stderr errors identically to `testConnection()`; verified in `test/connections.test.js` and `test/webview-browser.test.js`.
- Upgraded `@vscode/vsce` (`^4.1.1`) and `ovsx` (`^1.5.0`) devDependencies to Node 22+ releases without transitive `cheerio`, `css-what`, `follow-redirects`, or `parse5@7` advisories.

### Added
- **Cross-provider snapshot & restore parity across VS Code commands and MCP tools (`orm-actions.ts`, `mcp/tools.ts`, `package.json`)** — updated `an5.snapshotList`, `an5.snapshotCreate`, `an5.restorePreview`, and `an5.restore` labels and confirmation copy to cover both SQLite `.bak` backups and non-SQLite logical `.json`/`.json.gz` dumps, forwarded `--yes` automatically after modal confirmation on `an5.migrateApply`, `an5.migrateRollback`, and `an5.restore` to eliminate duplicate TTY confirmation prompts in task terminals, updated `an5_list_snapshots` and `an5_preview_restore` descriptions, and added `compress` (`--compress`), `tables` (`--tables`), `pageSize` (`--page-size`), `maxRows` (`--max-rows`), and confirmed `--yes` forwarding to `an5_snapshot` with strict parameter validation in `test/mcp-regressions.test.js`.

## [1.3.11] - 2026-12-14

### Added
- Added `db:snapshot` (`list`, `create`) and `db:restore` (`--preview` and confirmed restore) support across `projectCommand` (`dist/cli.js`, `dist/snapshot.js`, `snapshot.ts`, and workspace npm scripts), VS Code commands (`AN5: List SQLite Snapshots`, `AN5: Create SQLite Snapshot`, `AN5: Preview SQLite Snapshot Restore`, and `AN5: Restore Latest SQLite Snapshot` with modal confirmation), Status Bar QuickPick, Project Actions sidebar, and Workspace Tooling webview.
- Added MCP tools `an5_list_snapshots` (read-only `db:snapshot list`), `an5_preview_restore` (read-only `db:restore --preview` with optional path-safe `file`), and `an5_snapshot` (`action: "create" | "restore"` requiring `confirm: true`, with optional `file`, `preview`, and `noSnapshot`).
- Added optional `noSnapshot?: boolean` (`--no-snapshot`) support to `an5_push_schema`, `an5_migrate` (`apply` and `rollback`), and `an5_cleanup` MCP tools.
- Added `db:push --dry-run` (`AN5: Preview Schema Push`), `db:migrate` (`status`, `diff`, `generate`, `apply --preview`, `apply`, `rollback --preview`, `rollback`), and `db:seed` (`AN5: Seed Database`) across Command Palette commands, the Status Bar QuickPick menu, the Project Actions sidebar, and the Workspace Tooling webview, backed by a unified `ORM_ACTIONS` registry (`src/orm-actions.ts`) and unit tests (`test/orm-actions.test.js`).
- Added automatic fallback to `scripts['db:migrate']` in `projectCommand` when `db:migrate:<subcommand>` is invoked without a local ORM directory.

### Fixed
- Fixed the generated `an5Orm.config.js` template typo (`^igrations` -> `^migrations`) in `AN5: Open Config` (`defaultOrmConfigContent()`).

## [1.3.10] - 2026-12-08

### Added
- Added `allowDestructive?: boolean` to the `an5_migrate` MCP tool (valid only with `diff` and `generate` actions), forwarding `--allow-destructive` to `db:migrate:diff` / `db:migrate:generate` with strict option validation.

### Added
- Added `db:cleanup` (`--preview`) command support across `projectCommand` (`dist/cli.js`, `dist/cleanup.js`, `cleanup.ts`, and workspace npm scripts), VS Code commands (`AN5: Preview Database Cleanup` and `AN5: Clean Up Database Schema` with modal confirmation), Status Bar QuickPick, Project Actions sidebar, and Workspace Tooling webview.
- Added MCP tools `an5_preview_cleanup` (read-only dry-run via `db:cleanup --preview`) and `an5_cleanup` (destructive cleanup requiring `confirm: true`, with optional `preview: true` and strict option validation).

### Fixed
- Hardened the Chromium headless connection-webview browser test (`test/webview-browser.test.js`) with container-safe Chrome flags, a 60s launch timeout, explicit timeout/signal error checks, a single transient startup retry, and coverage for vector DB connection parsing and Data & Vector Explorer rendering.

## [1.3.9] - 2026-11-28

### Changed
- Migrated AN5 MCP delivery from extension-provided forwarding to native portable `.mcp.json` configuration. This removes the `Partially supported`/Migrations warning for the AN5 provider and keeps the server compatible with Copilot harness sessions.

### Fixed
- Made MCP, connection, and agent-skill regression tests portable on Windows when symbolic-link creation is restricted.

## [1.3.8] - 2026-11-28

### Fixed
- Updated MCP installation for the Copilot harness. Workspace configuration now writes portable `.mcp.json` with `tools: ["*"]` and no longer offers deprecated `.vscode/mcp.json` as a new destination.
- Updated the resolved MCP configuration preview to use the native `mcpServers` format.

## [1.3.7] - 2026-11-27

### Fixed
- Fixed MCP actions (`an5_migrate`, `an5_push_schema`, `an5_preview_push`, `an5_pull_schema`, `an5_seed`) failing on Windows with `spawn EINVAL` (#3). Workspace npm scripts now run through Node with npm's `npm-cli.js` instead of starting `npm.cmd` without a shell. If npm cannot be located, the extension falls back to `npm.cmd` through the shell and accepts only arguments that `cmd.exe` cannot reinterpret.
- When the workspace has no matching npm script, published `@an5/orm` packages are now run through their compiled CLI (`dist/cli.js`, then `dist/<command>.js`) with the configured Node runtime. Previously only TypeScript entry points (`migrate.ts`, `push.ts`, …) were recognized, which published packages do not ship. ORM source checkouts still use `tsx`.
- The Generate/Push/Pull commands use a shell only for the `npm.cmd` fallback, so Windows runs them as direct Node processes when npm is available.

## [1.3.6] - 2026-11-19

### Fixed
- Dereference annotated Git tags in the CI release workflow so `ovsx publish` runs with the target commit SHA instead of skipping Open VSX publication.

## [1.3.5] - 2026-11-15

### Added
- **Data & Vector Explorer**: Browse live database tables/collections, load rows, seed sample rows from `.an5` schemas, and run vector similarity searches directly inside Workspace Tooling.
- **Multi-IDE AI Context Sync (`AN5: Sync All AI IDE Rules`)**: Sync unified, token-compact AN5 rules across `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, and `.cursor/rules/an5-orm.mdc`.
- **MCP `an5_verify_query` & `an5_preview_push`**: Read-only tools for verifying `SELECT` queries with live sample rows/latency and previewing `db:push --dry-run` DDL output.
- **Token-efficient `an5_list_models`**: Added `search`, `limit`, and `offset` pagination for large schemas.

### Fixed
- Fixed SQL table listing and row loading on older `@an5/adapters` versions where Proxy property traps made `adapter.vectorStoreOnly` truthy (`isVectorOnlyAdapter` now checks strict boolean equality).

## [1.3.4] - 2026-11-15

### Fixed
- Loaded saved and project `connectionString` values into both the **Connection String URL** input and **Visual Builder** fields when editing an existing connection.
- Added semicolon-delimited SQL Server URI (`sqlserver://host:port;database=...`) and `file:`/`sqlite://` parsing support when loading or switching to the **Visual Builder**, and scrolled validation notices into view.

## [1.3.3] - 2026-11-15

### Added
- Added UI and connection probe support for vector database providers (`qdrant`, `chroma`, `pinecone`, `weaviate`, `milvus`) alongside `nbase`.
- Added `vector` schema snippet for vector field definitions.

### Fixed
- Fixed `javaDir`, `kotlinDir`, and `swiftDir` extension setting resolution.

## [1.3.2] - 2026-11-07

- Add direct Edit action for project connection cards in Workspace Tooling, prefilling metadata, preserving credentials, and targeting the source configuration or secure store.
- Resolve transitive `@an5/adapters` via `@an5/orm` in connection probes and MCP tools when using isolated virtual store layouts like pnpm.
- Return sanitized stderr diagnostics rather than generic failure when connection probing fails, redacting credentials and secrets.
- Support running TypeScript compilation when system `tsc` is available or filesystem permissions restrict execution.

## [1.3.1] - 2026-10-04

- Replace Manage connections with Workspace Tooling and group project settings, connections, schema/client actions and MCP/agent tools clearly.
- Show Configure connection only for projects without connections; focus its form and reset it correctly when switching modes.
- Add `npm run upload:marketplace` to test and package the extension, then open the publisher page for manual VSIX upload without a PAT.

## [1.3.0] - 2026-10-04

- Resolve the TypeScript compiler from either a standalone checkout or the monorepo when building and packaging.

- Add editable project schema/client paths, guided connection presets, clearer storage choices and safer raw URI editing.
- Add Google Desktop OAuth setup/import, browser sign-in with PKCE and spreadsheet selection. Keep OAuth credentials in SecretStorage; desktop sign-in requires a local VS Code window.

- Rename MCP migration preview input to `preview` and forward `--preview` to the ORM; reject unsupported argument keys before running project commands.

- Add read-only `an5_generate_code` MCP tool supplying user-request context, workspace language, schema and generated APIs for the calling model.

### Changed
- Take every logo from the new `an5Brand` submodule, so this extension and the other AN5 repositories render the same organisation wordmark from one source of truth.
- Regenerate the icon set with the shared generator instead of a local copy. `npm run generate:icons` needs the submodule; `npm run check:icons` fails when a committed icon drifts from the brand tokens. Building and packaging the extension are unchanged, because the icons stay committed.
- Render the wordmark as vector outlines taken from a vendored font subset instead of a live `<text>` element. Font availability previously changed the letter weight per machine, so the SVGs disagreed with the PNGs rendered from them; rendering is now identical everywhere.
- Embolden the wordmark via the `wordmark.embolden` brand token, so the letters carry the weight of the original artwork.
- Derive the Connections webview theme colours from the same brand tokens, replacing five hardcoded hex literals with `var(--an5-gradient-*)`.
- `npm run check:icons` now also verifies the webview stylesheet carries the current token block.

### Fixed
- Use the rectangular organisation badge in the Activity Bar and the Connections editor tab, matching the Connections header and the Marketplace listing. This reverses the rounded square badge introduced in 1.1.3, which did not match the organisation wordmark.

## [1.2.0] - 2026-10-03

- Refresh the UI screenshot and replace broken Marketplace/Open VSX badge endpoints.

- Bundle an AN5 ORM agent skill and add project synchronization from the sidebar, Connections and Command Palette.
- Preserve user AGENTS.md conventions and refuse unmanaged skill conflicts or symlink writes.

## [1.1.4] - 2026-10-03

- Use the shared AN5 logo asset in the Connections workspace header.

## [1.1.3] - 2026-10-03

- Match the Activity Bar AN5 badge to the rounded square logo in Connections.

## [1.1.2] - 2026-10-03

### Fixed
- Automatically display the current project connection from environment/config, without manual import.
- Discover configured subprojects and follow the nearest project for the active editor.
- Refresh live source connections when config/env changes, and isolate environment variables while evaluating project configuration.
- Run tasks and MCP in the selected project, including nested projects.

## [1.1.1] - 2026-10-03

### Fixed
- Use the AN5 wordmark in the Activity Bar, with transparent letters that remain legible when VS Code applies its monochrome icon mask.

## [1.1.0] - 2026-10-03

### Added
- AN5 Activity Bar container with Connections, Schema Explorer and Project Actions.
- Connection manager webview: save/edit/delete, import from project settings, select an active profile and test database connectivity.
- Workspace-scoped profiles with credentials in VS Code SecretStorage, injected into AN5 tasks and extension-provided MCP only at launch.
- Model/field/relation navigation, workspace switching and configuration shortcuts.
- `an5.nodePath` to select a Node runtime for MCP and isolated connection probes.
- Connection, browser and real Extension Host regression coverage.

### Fixed
- Node runtime selection and Electron Node-mode fallback for MCP startup.
- Config refresh, `.env` parsing and `connectionString` fallback when DATABASE_URL is absent.
- Installed generator module loading, workspace selection, relation target normalization and nested schema discovery.
- Safe schema-file path containment; conservative SELECT validation and live table description using supported adapter APIs.
- Workspace command execution, argument forwarding and removal of automatic command retries.
- MCP generation honors language/output and rejects output paths or symlinks outside the workspace.
- Await asynchronous MCP tests and derive the MCP protocol version from the extension manifest.

## [1.0.6] - 2026-10-03

### Published
- The extension is on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=an5orm.an5-orm-vscode)
  as well as [Open VSX](https://open-vsx.org/extension/an5orm/an5-orm-vscode). The id is the
  same on both, so `code --install-extension an5orm.an5-orm-vscode` works in VS Code and in
  VSCodium, which resolves it against Open VSX.

### Fixed
- **The MCP server never appeared in `MCP: List Servers`** — it was constructed with an
  options object, but `McpStdioServerDefinition` takes positional arguments. `label` was
  left holding an object and `command` undefined; VS Code validates that on its own
  schedule, so the failure was swallowed and neither the server nor an error reached the
  user. Registering the server was the documented path and it had never worked, which
  left installing it as manual copy-paste.
- **The server was missing from any workspace without an AN5 project** — extension-provided
  MCP servers exist only once the extension activates, and it activated on
  `workspaceContains` alone.
- **The documented install command named a file that does not exist** — the README pointed
  at a pinned `an5-orm-vscode-1.0.2.vsix` rather than the published extension id, and told
  users to run a path under `node_modules` although the extension is not published to npm.

### Added
- `AN5: Install MCP Server` writes the entry into the open workspace with the extension
  path already resolved, as `.mcp.json` (portable) or `.vscode/mcp.json`. Other servers and
  the rest of the file are preserved, running it twice changes nothing, and a file it cannot
  parse is reported rather than overwritten.
- Both MCP commands are reachable from the status bar item, not only the Command Palette.

### Changed
- The server is started with the editor's own Node binary instead of `node` from `PATH`,
  which the editor does not pass on, so a version-manager install works.
- `cwd` is set from the folder VS Code asks about, and a folder opened after activation is
  picked up, so multi-root and late-opened folders are no longer served a stale directory.
- The server version is read from the manifest instead of a constant that had drifted to
  `1.0.2`, so VS Code notices when the tools change.

## [1.0.5] - 2026-10-02

### Fixed
- **A workspace schema for PostgreSQL or SQLite was reported as broken** — `@an5/orm`
  validates field types per provider and defaults to SQL Server when none is passed, so
  every MCP tool saw a valid schema as one full of unknown types. The provider is now
  read from the project config, guarded, because the extension locates the ORM in the
  workspace at runtime rather than depending on it.

## [1.0.4] - 2026-09-28

- fix(mcp): keep `@description` on relations. The schema reader captured
  descriptions on models and fields but dropped the one declared on a relation
  line, so `an5_describe_model` and `an5_get_relations` lost that text.

## [1.0.3] - 2026-09-28

- feat(mcp): ship a Model Context Protocol server so GitHub Copilot and other
  agentic clients can explore the AN5 schema, run read-only queries and drive
  generate/push/pull/migrate. Read-only tools carry `readOnlyHint`; every
  mutating tool additionally requires an explicit `confirm: true` argument.
- feat: `AN5: Show MCP Server Configuration` command for clients that need a
  hand-written `mcp.json` entry.
- BREAKING: raise the minimum VS Code version to 1.101, which is where
  `vscode.lm.registerMcpServerDefinitionProvider` is available.

## [1.0.2] - 2026-08-19

- chore: update official AN5 gradient badge icon styling across all sizes
- fix: pixel-perfect centering and corner radius for extension icons
- build: compile and package extension for release

## [1.0.1] - 2026-07-05

- chore: update changes and command contributions

## [1.0.0] - 2026-07-04

- Initial release
