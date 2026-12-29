/**
 * AN5 ORM tool definitions exposed over MCP.
 *
 * Read-only tools are annotated with `readOnlyHint` so VS Code runs them without
 * a confirmation prompt. Anything that writes — to the database or to the
 * workspace — deliberately omits that hint *and* requires an explicit
 * `confirm: true` argument, so a model cannot trigger a schema change by
 * accident even if the confirmation dialog is bypassed.
 */
import { generateClient } from '../generate-client';
import { projectCommand } from '../project-command';
import { describeColumns, describeIndexes, parseTableReference } from './describe-table';
import { assertSelectQuery } from './select-query';
import { execFile } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import { McpTool } from './protocol';
import { analyzeSchema, loadSchemaModels, qualifiedTable } from './schema-reader';
import { resolveWorkspace, Workspace } from './workspace';
import {
  buildVectorSearchArgs,
  isGoogleSheetsAdapter,
  isVectorOnlyAdapter,
  listVectorCollections,
  safeIdent,
  safeSheetTab,
  sanitizeError,
} from '../connections/probe';

const CONFIRM_HELP =
  'Must be true. This changes the database or writes files, so the user must have confirmed it.';

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Runs an npm script from the installed `@an5/orm` and captures its output. */
function runOrmScript(ws: Workspace, script: string, args: string[] = []): Promise<string> {
  const plan = projectCommand(ws, script, args);

  return new Promise((resolve, reject) => {
    execFile(
      plan.command,
      plan.args,
      // shell is only set for the Windows npm.cmd fallback, whose arguments projectCommand validated
      { cwd: plan.cwd, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, ...plan.env }, shell: plan.shell === true, windowsHide: true },
      (err, stdout, stderr) => {
        const output = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
        if (err) {
          reject(new Error(`npm run ${script} failed (exit ${err.code ?? '?'}):\n${output || err.message}`));
          return;
        }
        resolve(output || `npm run ${script} completed with no output.`);
      },
    );
  });
}

/** Throws unless the caller explicitly confirmed a mutating operation. */
function assertConfirmed(toolName: string, args: Record<string, unknown>): void {
  if (args.confirm === true) return;
  throw new Error(
    `${toolName} changes the database or the workspace. Re-run with confirm: true once the user has approved it.`,
  );
}

/** Validates an optional boolean option without allowing type coercion. */
function assertOptionalBoolean(optionName: string, value: unknown): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new Error(`The ${optionName} option must be a boolean.`);
  }
}

function validatePositiveInteger(optionName: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`The ${optionName} option must be a positive integer.`);
  }
  return value;
}

function validateSnapshotTables(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('The tables option must be a non-empty array of table names.');
  }
  return value.map((item) => {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed || !/^[\w.]+$/.test(trimmed)) {
      throw new Error('Each table name in tables must be a valid table identifier.');
    }
    return trimmed;
  });
}

/** Validates a single-segment snapshot or migration filename without path traversal. */
function validateBackupFileName(raw: unknown, label: string, kind: string): string {
  const target = typeof raw === 'string' ? raw.trim() : '';
  if (!target || target.startsWith('-') || target.includes('/') || target.includes('\\') || target.includes('..')) {
    throw new Error(`${label} must be a ${kind} filename without path separators.`);
  }
  return target;
}

/**
 * Loads the project's `@an5/adapters` so database tools use the same runtime as
 * the rest of the project instead of a duplicate implementation.
 */
function loadAdapters(ws: Workspace): { createAn5Adapter: (opts: Record<string, unknown>) => Promise<any> } {
  if (!ws.connectionString) {
    throw new Error('No DATABASE_URL found. Set it in the environment or in the project .env file.');
  }
  for (const root of [ws.root, ...(ws.ormDir ? [ws.ormDir] : [])]) {
    try {
      const rootReq = createRequire(path.join(root, 'package.json'));
      try { return rootReq('@an5/adapters'); }
      catch {
        const ormPkg = rootReq.resolve('@an5/orm');
        return createRequire(ormPkg)('@an5/adapters');
      }
    } catch { /* try next candidate before reporting an unavailable adapter */ }
  }
  throw new Error('Could not load @an5/adapters. Install it in this project: npm install @an5/adapters');
}

export function createTools(resolve: () => Workspace = () => resolveWorkspace()): McpTool[] {
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  return [
    {
      name: 'an5_list_models',
      description:
        'List models defined in the project .an5 schema files, with physical table, field count and relation count. Supports search and pagination to keep token usage low on large schemas.',
      inputSchema: {
        type: 'object',
        properties: {
          search: { type: 'string', description: 'Optional case-insensitive filter on model name, table name, or description' },
          limit: { type: 'number', description: 'Max models to return (default 50, max 200)' },
          offset: { type: 'number', description: 'Pagination offset (default 0)' },
        },
      },
      annotations: { title: 'List AN5 models', ...readOnly },
      async handler(args) {
        const ws = resolve();
        const allModels = await loadSchemaModels(ws);
        const query = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
        const filtered = query
          ? allModels.filter(m =>
              m.name.toLowerCase().includes(query) ||
              qualifiedTable(m).toLowerCase().includes(query) ||
              (m.description || '').toLowerCase().includes(query))
          : allModels;
        const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(Math.floor(args.limit), 200) : 50;
        const offset = typeof args.offset === 'number' && args.offset >= 0 ? Math.floor(args.offset) : 0;
        const slice = filtered.slice(offset, offset + limit);
        return json({
          schemaDir: path.relative(ws.root, ws.schemaDir) || '.',
          totalModels: allModels.length,
          matchedModels: filtered.length,
          offset,
          limit,
          hasMore: offset + slice.length < filtered.length,
          models: slice.map((m) => ({
            name: m.name,
            table: qualifiedTable(m),
            fields: m.fields.length,
            relations: m.relations.length,
            description: m.description,
          })),
        });
      },
    },

    {
      name: 'an5_describe_model',
      description:
        'Describe one model: every field with its SQL type, nullability, key and default, plus its relations. Use before writing queries or code against a model.',
      inputSchema: {
        type: 'object',
        properties: { model: { type: 'string', description: 'Model name, e.g. "User"' } },
        required: ['model'],
      },
      annotations: { title: 'Describe an AN5 model', ...readOnly },
      async handler(args) {
        const name = String(args.model);
        const models = await loadSchemaModels(resolve());
        const model = models.find((m) => m.name.toLowerCase() === name.toLowerCase());
        if (!model) {
          throw new Error(
            `Unknown model "${name}". Available: ${models.map((m) => m.name).join(', ') || 'none'}`,
          );
        }
        return json({
          name: model.name,
          table: qualifiedTable(model),
          description: model.description,
          fields: model.fields.map((f) => ({
            name: f.name,
            sqlType: f.sqlType,
            optional: f.isOptional,
            primaryKey: f.isId,
            unique: f.isUnique,
            hasDefault: f.hasDefault,
            description: f.description,
          })),
          relations: model.relations.map((r) => ({
            name: r.name,
            target: r.target,
            kind: r.isArray ? 'one-to-many' : 'many-to-one',
            foreignKey: r.foreignKey,
            localKey: r.localKey,
            description: r.description,
          })),
        });
      },
    },

    {
      name: 'an5_get_relations',
      description:
        'Return the relation graph between models, including the foreign key and local key columns. Use it to work out how to join tables.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Get AN5 relations', ...readOnly },
      async handler() {
        const models = await loadSchemaModels(resolve());
        const edges = models.flatMap((model) =>
          model.relations.map((r) => ({
            from: model.name,
            field: r.name,
            to: r.target,
            kind: r.isArray ? 'one-to-many' : 'many-to-one',
            foreignKey: r.foreignKey,
            localKey: r.localKey,
            description: r.description,
          })),
        );
        return json({ totalRelations: edges.length, relations: edges });
      },
    },

    {
      name: 'an5_analyze_schema',
      description:
        'Review the schema for design problems: missing primary keys, unindexed foreign keys, missing audit timestamps and unique candidates. Read-only.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Analyze AN5 schema', ...readOnly },
      async handler() {
        return json(analyzeSchema(await loadSchemaModels(resolve())));
      },
    },

    {
      name: 'an5_read_schema_file',
      description:
        'Return the raw contents of a .an5 schema file. Use it to see the exact declarations, including attributes the structured tools do not surface.',
      inputSchema: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Path to a .an5 file' } },
        required: ['file'],
      },
      annotations: { title: 'Read an AN5 schema file', ...readOnly },
      async handler(args) {
        const ws = resolve();
        const target = path.resolve(ws.root, String(args.file));
        // Refuse to read outside the workspace: this tool takes a path from a model.
        const inside = (root: string, file: string) => {
          const relative = path.relative(root, file);
          return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
        };
        if (!inside(path.resolve(ws.root), target)) {
          throw new Error('Path is outside the workspace root.');
        }
        if (!fs.existsSync(target)) {
          throw new Error(
            `File not found: ${target}. Known schema files: ${ws.schemaFiles.map((f) => path.relative(ws.root, f)).join(', ')}`,
          );
        }
        if (!inside(fs.realpathSync(ws.root), fs.realpathSync(target))) {
          throw new Error('Path is outside the workspace root.');
        }
        if (path.extname(target) !== '.an5' || path.extname(fs.realpathSync(target)) !== '.an5' || !fs.statSync(target).isFile()) {
          throw new Error('Only .an5 schema files can be read.');
        }
        return fs.readFileSync(target, 'utf8');
      },
    },

    {
      name: 'an5_query_database',
      description:
        'Run a read-only SELECT or CTE (WITH ... SELECT) query against the database configured by DATABASE_URL and return the rows. Non-read-only or multi-statement queries are rejected.',
      inputSchema: {
        type: 'object',
        properties: {
          sql: { type: 'string', description: 'A single read-only SELECT or WITH ... SELECT statement' },
        },
        required: ['sql'],
      },
      annotations: { title: 'Query the AN5 database', ...readOnly },
      async handler(args) {
        const sql = String(args.sql).trim();
        assertSelectQuery(sql);

        const ws = resolve();
        const { createAn5Adapter } = loadAdapters(ws);
        const adapter = await createAn5Adapter({ connectionString: ws.connectionString });
        try {
          await adapter.$connect();
          const rows = await adapter.exec(sql, {});
          return json({ rowCount: Array.isArray(rows) ? rows.length : undefined, rows });
        } finally {
          await adapter.$disconnect().catch(() => undefined);
        }
      },
    },

    {
      name: 'an5_verify_query',
      description:
        'Verify a read-only SELECT or CTE (WITH ... SELECT) query against the live database, returning column names, latency, and up to 5 sample rows, or an actionable error hint.',
      inputSchema: {
        type: 'object',
        properties: {
          sql: { type: 'string', description: 'A single read-only SELECT or WITH ... SELECT statement to verify against the database' },
        },
        required: ['sql'],
      },
      annotations: { title: 'Verify an AN5 SQL query', ...readOnly },
      async handler(args) {
        const sql = String(args.sql).trim();
        assertSelectQuery(sql);
        const ws = resolve();
        const { createAn5Adapter } = loadAdapters(ws);
        const adapter = await createAn5Adapter({ connectionString: ws.connectionString });
        const started = Date.now();
        try {
          await adapter.$connect();
          const rows = await adapter.exec(sql, {});
          const list = Array.isArray(rows) ? rows : [];
          const columns = list.length && list[0] && typeof list[0] === 'object' ? Object.keys(list[0]) : [];
          return json({
            valid: true,
            latencyMs: Date.now() - started,
            rowCount: list.length,
            columns,
            sampleRows: list.slice(0, 5),
          });
        } catch (err) {
          const message = sanitizeError(err);
          return json({
            valid: false,
            latencyMs: Date.now() - started,
            error: message,
            hint: 'Check table/column names with an5_describe_table or an5_list_models, or run db:push if the table has not been created yet.',
          });
        } finally {
          await adapter.$disconnect().catch(() => undefined);
        }
      },
    },

    {
      name: 'an5_preview_push',
      description:
        'Preview the DDL changes that db:push would apply from the .an5 schema without modifying the database (dry-run).',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Preview AN5 schema push (dry-run)', ...readOnly },
      async handler() {
        return runOrmScript(resolve(), 'db:push', ['--dry-run']);
      },
    },

    {
      name: 'an5_preview_cleanup',
      description:
        'Preview orphan views, blocking foreign keys, and tables that db:cleanup would drop relative to the .an5 schema without modifying the database (dry-run).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'Preview AN5 database cleanup (dry-run)', ...readOnly },
      async handler(args) {
        if (Object.keys(args).length > 0) {
          throw new Error('an5_preview_cleanup does not accept parameters.');
        }
        return runOrmScript(resolve(), 'db:cleanup', ['--preview']);
      },
    },

    {
      name: 'an5_list_snapshots',
      description:
        'List saved database snapshots in .an5/snapshots/ (SQLite .bak backups or PostgreSQL/MySQL/SQL Server logical .json/.json.gz dumps, newest first) via db:snapshot list.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'List AN5 database snapshots', ...readOnly },
      async handler(args) {
        if (Object.keys(args).length > 0) {
          throw new Error('an5_list_snapshots does not accept parameters.');
        }
        return runOrmScript(resolve(), 'db:snapshot', ['list']);
      },
    },

    {
      name: 'an5_preview_restore',
      description:
        'Preview restoring a saved database snapshot (.bak, .json, or .json.gz) from .an5/snapshots/ without modifying the database (db:restore --preview). Defaults to the newest snapshot when file is omitted.',
      inputSchema: {
        type: 'object',
        properties: {
          file: {
            type: 'string',
            description: 'Optional snapshot filename inside .an5/snapshots/ (defaults to newest)',
          },
        },
        additionalProperties: false,
      },
      annotations: { title: 'Preview AN5 database snapshot restore (dry-run)', ...readOnly },
      async handler(args) {
        const allowedOptions = ['file'];
        if (Object.keys(args).some((key) => !allowedOptions.includes(key))) {
          throw new Error('Unknown restore preview option; supported option is file.');
        }
        const extra: string[] = [];
        if (args.file !== undefined) {
          extra.push(validateBackupFileName(args.file, 'Snapshot file', 'snapshot'));
        }
        extra.push('--preview');
        return runOrmScript(resolve(), 'db:restore', extra);
      },
    },

    {
      name: 'an5_describe_table',
      description:
        'Describe a table: prefer the .an5 model when one exists, otherwise read the live column and index metadata from the database.',
      inputSchema: {
        type: 'object',
        properties: { table: { type: 'string', description: 'Table name, e.g. "users" or "User"' } },
        required: ['table'],
      },
      annotations: { title: 'Describe an AN5 table', ...readOnly },
      async handler(args) {
        const rawTable = String(args.table);
        const parsed = parseTableReference(rawTable);
        const ws = resolve();
        const models = ws.schemaFiles.length ? await loadSchemaModels(ws) : [];
        const qualifiedInput = parsed.schema ? `${parsed.schema}.${parsed.table}`.toLowerCase() : undefined;
        const model = models.find((m) => {
          if (m.name.toLowerCase() === rawTable.trim().toLowerCase()) return true;
          if (qualifiedInput) {
            if (qualifiedTable(m).toLowerCase() === qualifiedInput) return true;
            return (
              !m.schemaName
              && ['dbo', 'public'].includes(parsed.schema!.toLowerCase())
              && m.tableName.toLowerCase() === parsed.table.toLowerCase()
            );
          }
          return m.tableName.toLowerCase() === parsed.table.toLowerCase();
        });
        if (model) {
          return json({
            source: 'schema',
            name: model.name,
            table: qualifiedTable(model),
            columns: model.fields.map((f) => ({
              name: f.name,
              type: f.sqlType,
              nullable: f.isOptional,
              primaryKey: f.isId,
              unique: f.isUnique,
            })),
          });
        }

        const { createAn5Adapter } = loadAdapters(ws);
        const adapter = await createAn5Adapter({ connectionString: ws.connectionString });
        try {
          await adapter.$connect();
          const columns = await describeColumns(adapter, parsed.table, parsed.schema);
          const indexes = await describeIndexes(adapter, parsed.table, parsed.schema);
          const table = parsed.schema ? `${parsed.schema}.${parsed.table}` : parsed.table;
          return json({ source: 'database', table, columns, indexes });
        } finally {
          await adapter.$disconnect().catch(() => undefined);
        }
      },
    },

    {
      name: 'an5_list_vector_collections',
      description:
        'List available external vector collections from the configured vector database (NBase, Qdrant, Chroma, Pinecone, Weaviate, or Milvus). Read-only.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'List AN5 vector collections', ...readOnly },
      async handler(args) {
        if (Object.keys(args).length > 0) {
          throw new Error('an5_list_vector_collections does not accept parameters.');
        }
        const ws = resolve();
        const { createAn5Adapter } = loadAdapters(ws);
        const adapter = await createAn5Adapter({ connectionString: ws.connectionString });
        try {
          await adapter.$connect();
          const vectorOnly = isVectorOnlyAdapter(adapter);
          const collections = await listVectorCollections(adapter);
          return json({
            provider: adapter.dialect || 'unknown',
            vectorOnly,
            collections,
          });
        } finally {
          await adapter.$disconnect().catch(() => undefined);
        }
      },
    },

    {
      name: 'an5_vector_search',
      description:
        'Run a read-only dense vector similarity, NBase BM25 text, or dense+BM25 hybrid search on a table, model, or external vector collection.',
      inputSchema: {
        type: 'object',
        properties: {
          table: { type: 'string', description: 'Table, model, or external vector collection name' },
          vector: {
            type: 'array',
            items: { type: 'number' },
            description: 'Query vector for dense or hybrid search (optional when text is provided for NBase BM25 search)',
          },
          text: { type: 'string', description: 'Query text for NBase BM25 text or dense+BM25 hybrid search' },
          take: { type: 'number', description: 'Maximum results to return (1-50, default 10)' },
          collection: { type: 'string', description: 'Optional external vector collection override' },
          namespace: { type: 'string', description: 'Optional external vector namespace override' },
          vectorField: { type: 'string', description: 'Vector column name for SQL/sidecar search' },
          distanceMetric: { type: 'string', enum: ['cosine', 'euclidean', 'dot'], description: 'Similarity distance metric' },
          alpha: { type: 'number', description: 'Hybrid dense vs BM25 weight between 0 and 1 (NBase)' },
          rrfK: { type: 'number', description: 'Reciprocal Rank Fusion k constant (positive integer, NBase)' },
          rerank: { type: 'boolean', description: 'Enable NBase reranking when supported' },
          includeText: { type: 'boolean', description: 'Include indexed document text in NBase results' },
        },
        required: ['table'],
        additionalProperties: false,
      },
      annotations: { title: 'Run AN5 vector similarity or hybrid search', ...readOnly },
      async handler(args) {
        const allowedOptions = [
          'table',
          'vector',
          'text',
          'take',
          'collection',
          'namespace',
          'vectorField',
          'distanceMetric',
          'alpha',
          'rrfK',
          'rerank',
          'includeText',
        ];
        if (Object.keys(args).some((key) => !allowedOptions.includes(key))) {
          throw new Error(`Unknown an5_vector_search option; supported options are ${allowedOptions.join(', ')}.`);
        }
        if (typeof args.table !== 'string' || !args.table.trim()) {
          throw new Error('The table option must be a non-empty string.');
        }

        const ws = resolve();
        const { createAn5Adapter } = loadAdapters(ws);
        const adapter = await createAn5Adapter({ connectionString: ws.connectionString });
        try {
          await adapter.$connect();
          const googleSheets = isGoogleSheetsAdapter(adapter);
          const vectorOnly = isVectorOnlyAdapter(adapter);
          const table = googleSheets ? safeSheetTab(args.table) : safeIdent(args.table.trim(), vectorOnly);
          const searchArgs = buildVectorSearchArgs(args, 10, 50, vectorOnly, table);
          const rows = await adapter.table(table).vectorSearch(searchArgs);
          const list = Array.isArray(rows) ? rows : [];
          return json({
            provider: adapter.dialect || (googleSheets ? 'googlesheets' : 'unknown'),
            vectorOnly,
            table,
            count: list.length,
            rows: list,
          });
        } finally {
          await adapter.$disconnect().catch(() => undefined);
        }
      },
    },

    {
      name: 'an5_database_health',
      description:
        'Report connectivity to the configured database: connected state, latency and adapter in use. Use it to confirm DATABASE_URL works before running queries.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Check AN5 database health', ...readOnly },
      async handler() {
        const ws = resolve();
        if (!ws.connectionString) {
          return json({ connected: false, error: 'No DATABASE_URL configured.' });
        }
        const started = Date.now();
        const { createAn5Adapter } = loadAdapters(ws);
        const adapter = await createAn5Adapter({ connectionString: ws.connectionString });
        try {
          await adapter.$connect();
          const googleSheets = isGoogleSheetsAdapter(adapter);
          const vectorOnly = isVectorOnlyAdapter(adapter);
          if (vectorOnly && typeof adapter.$vectorHealth === 'function') {
            const health = await adapter.$vectorHealth();
            if (health && !health.ok) {
              return json({
                connected: false,
                provider: health.provider || adapter.dialect,
                ...(health.endpoint ? { endpoint: sanitizeError(health.endpoint) } : {}),
                error: sanitizeError(health.error || 'Vector store health check failed.'),
              });
            }
          }
          let sheetCount: number | undefined;
          if (googleSheets && typeof adapter?.listSheets === 'function') {
            const sheets = await adapter.listSheets();
            if (Array.isArray(sheets)) {
              sheetCount = sheets.length;
            }
          }
          const provider = adapter?.dialect || (googleSheets ? 'googlesheets' : undefined);
          return json({
            connected: true,
            latencyMs: Date.now() - started,
            ...(provider ? { provider } : {}),
            ...(provider === 'googlesheets' && typeof adapter?.config?.spreadsheetId === 'string'
              ? { spreadsheetId: adapter.config.spreadsheetId }
              : {}),
            ...(sheetCount !== undefined ? { sheetCount } : {}),
          });
        } catch (err) {
          return json({ connected: false, error: sanitizeError(err) });
        } finally {
          await adapter.$disconnect().catch(() => undefined);
        }
      },
    },

    {
      name: 'an5_generate_code',
      description: 'Prepare application code for a user request in the project language. Returns schema and real generated API references for YOU, the calling model, to write the requested snippet. This tool does not itself invoke an LLM, write files or execute SQL. Choose an explicit language for multilingual workspaces.',
      inputSchema: { type: 'object', properties: { request: { type: 'string' }, language: { type: 'string', enum: ['auto', 'typescript', 'python', 'dotnet', 'golang', 'rust', 'java', 'kotlin', 'swift'] } }, required: ['request'], additionalProperties: false },
      annotations: { title: 'Generate AN5 application code', ...readOnly },
      async handler(args) {
        const ws = resolve();
        if (!ws.ormDir) throw new Error('Install @an5/orm with prepareCodeRequest support in the project');
        const api = require(path.join(ws.ormDir, 'dist', 'generator', 'src', 'api.js'));
        if (typeof api.prepareCodeRequest !== 'function') throw new Error('Installed @an5/orm lacks prepareCodeRequest; upgrade the ORM');
        const provider = ws.connectionString ? (/^(sqlite:|:memory:$)/i.test(ws.connectionString) ? 'sqlite' : api.detectProvider(ws.connectionString)) : undefined;
        return json(await api.prepareCodeRequest({ request: args.request, language: args.language || 'auto', projectRoot: ws.root, schemaPath: ws.schemaDir, schemaFiles: ws.schemaFiles, provider }));
      },
    },

    {
      name: 'an5_generate_client',
      description:
        'Generate typed client code from the .an5 schema for TypeScript, Python, .NET, Go, Rust, Java, Kotlin or Swift using the installed @an5/orm generator. Writes files to the workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          language: {
            type: 'string',
            description: 'Target language',
            enum: ['typescript', 'python', 'dotnet', 'golang', 'rust', 'java', 'kotlin', 'swift'],
          },
          outputDir: { type: 'string', description: 'Output directory (default: the configured path for that language)' },
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['language', 'confirm'],
      },
      annotations: {
        title: 'Generate AN5 client code', destructiveHint: false, openWorldHint: false },
      async handler(args) {
        assertConfirmed('an5_generate_client', args);
        return json(await generateClient(resolve(), String(args.language), typeof args.outputDir === 'string' ? args.outputDir : undefined));
      },
    },

    {
      name: 'an5_push_schema',
      description:
        'Create tables and missing columns in the database from the .an5 schema. This modifies the database; only run it after the user has reviewed the change.',
      inputSchema: {
        type: 'object',
        properties: {
          noSnapshot: {
            type: 'boolean',
            description: 'Skip saving an automatic pre-mutation SQLite snapshot (--no-snapshot)',
            default: false,
          },
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['confirm'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Push AN5 schema to the database', destructiveHint: true, openWorldHint: true },
      async handler(args) {
        const allowedOptions = ['noSnapshot', 'confirm'];
        if (Object.keys(args).some((key) => !allowedOptions.includes(key))) {
          throw new Error('Unknown push option; supported options are noSnapshot and confirm.');
        }
        assertConfirmed('an5_push_schema', args);
        assertOptionalBoolean('noSnapshot', args.noSnapshot);
        const extra = args.noSnapshot === true ? ['--no-snapshot'] : [];
        return runOrmScript(resolve(), 'db:push', extra);
      },
    },

    {
      name: 'an5_pull_schema',
      description:
        'Introspect the database and write .an5 files that match it, overwriting schema files. Run this only when the database is the source of truth.',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['confirm'],
      },
      annotations: {
        title: 'Pull AN5 schema from the database', destructiveHint: true, openWorldHint: true },
      async handler(args) {
        assertConfirmed('an5_pull_schema', args);
        return runOrmScript(resolve(), 'db:pull');
      },
    },

    {
      name: 'an5_migrate',
      description:
        'Run a migration action: diff, generate, apply, rollback or status. apply and rollback change data, so they must be confirmed explicitly. Pass allowDestructive: true with diff or generate to emit executable DROP SQL instead of comments.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            description: 'Migration action',
            enum: ['diff', 'generate', 'apply', 'rollback', 'status'],
          },
          steps: { type: 'number', description: 'Number of migrations to roll back' },
          to: { type: 'string', description: 'Migration filename to roll back to (--to <migration-file>)' },
          preview: { type: 'boolean', description: 'Preview SQL without executing it', default: false },
          allowDestructive: {
            type: 'boolean',
            description: 'Emit executable DROP SQL instead of comments for diff or generate (--allow-destructive)',
            default: false,
          },
          noSnapshot: {
            type: 'boolean',
            description: 'Skip saving an automatic pre-mutation SQLite snapshot for apply or rollback (--no-snapshot)',
            default: false,
          },
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['action', 'confirm'],
      },
      annotations: {
        title: 'Run an AN5 migration action', destructiveHint: true, openWorldHint: true },
      async handler(args) {
        const allowedOptions = ['action', 'steps', 'to', 'preview', 'allowDestructive', 'noSnapshot', 'confirm'];
        if (Object.keys(args).some(key => !allowedOptions.includes(key))) throw new Error('Unknown migration option; use preview to inspect SQL');
        const action = String(args.action);
        const mutating = action === 'apply' || action === 'rollback';
        // read-only actions still require confirmation so the model states intent
        if (mutating) {
          assertConfirmed('an5_migrate', args);
        } else if (args.confirm !== true) {
          throw new Error(`Pass confirm: true to run the "${action}" migration action.`);
        }

        if ((args.steps !== undefined || args.to !== undefined) && action !== 'rollback') {
          throw new Error('The steps and to options are only supported for the rollback migration action.');
        }
        if (args.steps !== undefined && args.to !== undefined) {
          throw new Error('Pass either steps or to for rollback, not both.');
        }
        assertOptionalBoolean('allowDestructive', args.allowDestructive);
        assertOptionalBoolean('noSnapshot', args.noSnapshot);
        if (args.allowDestructive === true && action !== 'diff' && action !== 'generate') {
          throw new Error('The allowDestructive option is only supported for diff and generate migration actions.');
        }
        if (args.noSnapshot === true && !mutating) {
          throw new Error('The noSnapshot option is only supported for apply and rollback migration actions.');
        }

        const ws = resolve();
        const extra: string[] = [];
        if (mutating && args.preview === true) extra.push('--preview');
        if (mutating && args.noSnapshot === true) extra.push('--no-snapshot');
        if ((action === 'diff' || action === 'generate') && args.allowDestructive === true) {
          extra.push('--allow-destructive');
        }
        if (action === 'rollback' && args.steps !== undefined) {
          if (typeof args.steps !== 'number' || !Number.isSafeInteger(args.steps) || args.steps < 1) {
            throw new Error('Rollback steps must be a positive integer.');
          }
          extra.push(String(args.steps));
        }
        if (action === 'rollback' && args.to !== undefined) {
          extra.push('--to', validateBackupFileName(args.to, 'Rollback target', 'migration'));
        }
        return runOrmScript(ws, `db:migrate:${action}`, extra);
      },
    },

    {
      name: 'an5_seed',
      description: 'Insert the ORM default seed data into the database. Run only when the user asks for it.',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['confirm'],
      },
      annotations: {
        title: 'Seed the AN5 database', destructiveHint: true, openWorldHint: true },
      async handler(args) {
        assertConfirmed('an5_seed', args);
        return runOrmScript(resolve(), 'db:seed');
      },
    },

    {
      name: 'an5_cleanup',
      description:
        'Drop orphan views, blocking foreign keys, and tables not represented in the .an5 schema (db:cleanup). Supports preview: true for a dry-run plan and noSnapshot: true to skip automatic SQLite backups; dropping objects requires explicit confirmation (confirm: true).',
      inputSchema: {
        type: 'object',
        properties: {
          preview: { type: 'boolean', description: 'Preview cleanup plan without dropping anything (--preview)', default: false },
          noSnapshot: {
            type: 'boolean',
            description: 'Skip saving an automatic pre-mutation SQLite snapshot (--no-snapshot)',
            default: false,
          },
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['confirm'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Clean up orphan AN5 database objects', destructiveHint: true, openWorldHint: true },
      async handler(args) {
        const allowedOptions = ['preview', 'noSnapshot', 'confirm'];
        if (Object.keys(args).some((key) => !allowedOptions.includes(key))) {
          throw new Error('Unknown cleanup option; supported options are preview, noSnapshot, and confirm.');
        }
        assertConfirmed('an5_cleanup', args);
        assertOptionalBoolean('preview', args.preview);
        assertOptionalBoolean('noSnapshot', args.noSnapshot);
        const extra: string[] = [];
        if (args.preview === true) extra.push('--preview');
        if (args.noSnapshot === true) extra.push('--no-snapshot');
        return runOrmScript(resolve(), 'db:cleanup', extra);
      },
    },

    {
      name: 'an5_snapshot',
      description:
        'Manage database snapshots in .an5/snapshots/: create a SQLite .bak backup or non-SQLite logical .json/.json.gz dump (action: "create", with optional compress, tables, pageSize, maxRows), or restore a saved snapshot (action: "restore", with optional file, preview: true, or noSnapshot: true). Requires confirm: true.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            description: 'Snapshot operation to execute',
            enum: ['create', 'restore'],
          },
          compress: {
            type: 'boolean',
            description: 'Write gzip-compressed .json.gz logical dump on PostgreSQL/MySQL/SQL Server (--compress)',
            default: false,
          },
          tables: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional table names to include in a non-SQLite logical snapshot (--tables)',
          },
          pageSize: {
            type: 'number',
            description: 'Optional pagination batch size for non-SQLite logical snapshots (--page-size)',
          },
          maxRows: {
            type: 'number',
            description: 'Optional row cap per table for non-SQLite logical snapshots (--max-rows)',
          },
          file: {
            type: 'string',
            description: 'Optional snapshot filename inside .an5/snapshots/ for restore (defaults to newest)',
          },
          preview: {
            type: 'boolean',
            description: 'Preview restore plan without modifying the database (--preview)',
            default: false,
          },
          noSnapshot: {
            type: 'boolean',
            description: 'Skip saving a pre-restore safety snapshot before overwriting (--no-snapshot)',
            default: false,
          },
          confirm: { type: 'boolean', description: CONFIRM_HELP, default: false },
        },
        required: ['action', 'confirm'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Create or restore an AN5 database snapshot', destructiveHint: true, openWorldHint: false },
      async handler(args) {
        const allowedOptions = ['action', 'compress', 'tables', 'pageSize', 'maxRows', 'file', 'preview', 'noSnapshot', 'confirm'];
        if (Object.keys(args).some((key) => !allowedOptions.includes(key))) {
          throw new Error('Unknown snapshot option; supported options are action, compress, tables, pageSize, maxRows, file, preview, noSnapshot, and confirm.');
        }
        assertConfirmed('an5_snapshot', args);
        const action = typeof args.action === 'string' ? args.action : '';
        if (action !== 'create' && action !== 'restore') {
          throw new Error('Snapshot action must be "create" or "restore".');
        }
        assertOptionalBoolean('compress', args.compress);
        assertOptionalBoolean('preview', args.preview);
        assertOptionalBoolean('noSnapshot', args.noSnapshot);
        if (action === 'create') {
          if (args.file !== undefined || args.preview !== undefined || args.noSnapshot !== undefined) {
            throw new Error('The file, preview, and noSnapshot options are only supported for snapshot restore.');
          }
          const createArgs = ['create'];
          if (args.tables !== undefined) {
            createArgs.push('--tables', validateSnapshotTables(args.tables).join(','));
          }
          if (args.pageSize !== undefined) {
            createArgs.push('--page-size', String(validatePositiveInteger('pageSize', args.pageSize)));
          }
          if (args.maxRows !== undefined) {
            createArgs.push('--max-rows', String(validatePositiveInteger('maxRows', args.maxRows)));
          }
          if (args.compress === true) createArgs.push('--compress');
          return runOrmScript(resolve(), 'db:snapshot', createArgs);
        }
        if (args.compress !== undefined || args.tables !== undefined || args.pageSize !== undefined || args.maxRows !== undefined) {
          throw new Error('The compress, tables, pageSize, and maxRows options are only supported for snapshot create.');
        }
        const extra: string[] = [];
        if (args.file !== undefined) {
          extra.push(validateBackupFileName(args.file, 'Snapshot file', 'snapshot'));
        }
        if (args.preview === true) extra.push('--preview');
        if (args.noSnapshot === true) extra.push('--no-snapshot');
        if (args.preview !== true) extra.push('--yes');
        return runOrmScript(resolve(), 'db:restore', extra);
      },
    },
  ];
}
