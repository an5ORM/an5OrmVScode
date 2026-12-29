/** Isolated connection probe: credentials arrive via environment, never CLI arguments. */
import { createRequire } from 'module';
import * as path from 'path';

function loadAdapterModule(cwd: string): any {
  const rootReq = createRequire(path.join(cwd, 'package.json'));

  // 1. Direct workspace dependency
  try {
    return rootReq('@an5/adapters');
  } catch {
    // 2. Transitive dependency via @an5/orm (supports pnpm virtual store, yarn PnP, hoisted dependencies)
    try {
      const ormPkg = rootReq.resolve('@an5/orm');
      return createRequire(ormPkg)('@an5/adapters');
    } catch {
      try {
        const ormPkgJson = rootReq.resolve('@an5/orm/package.json');
        return createRequire(ormPkgJson)('@an5/adapters');
      } catch {
        // 3. Ambient fallback
        try {
          return require('@an5/adapters');
        } catch {
          throw new Error('Install @an5/adapters in this workspace to test a connection.');
        }
      }
    }
  }
}

/** Masks passwords inside URIs, key/value secrets, and Bearer tokens. */
export function sanitizeSecretText(raw: string): string {
  return raw
    .replace(/(:\/\/[^@/\s]*:)[^\s/]*@/g, '$1••••••••@')
    .replace(/((?:password|pwd|privateKey|apiKey|token|accessToken|refreshToken|clientSecret|authToken|secret)=)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;&\s]*)/gi, '$1••••••••')
    .replace(/((?:^|[?;&\s])key=)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;&\s]*)/gi, '$1••••••••')
    .replace(/(Bearer\s+)\S+/gi, '$1••••••••');
}

export function sanitizeError(err: unknown): string {
  if (!err) return 'Unknown connection error';
  const message = typeof err === 'object' && err !== null && 'message' in err && typeof (err as any).message === 'string'
    ? (err as any).message
    : String(err);
  return sanitizeSecretText(message);
}

export function isGoogleSheetsAdapter(adapter: any): boolean {
  return (
    adapter?.dialect === 'googlesheets'
    || (typeof adapter?.listSheets === 'function'
      && typeof adapter?.config?.spreadsheetId === 'string')
  );
}

export function safeIdent(name: string, allowLeadingDigit = false): string {
  const parts = name.split('.').map(p => p.trim()).filter(Boolean);
  const re = allowLeadingDigit ? /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/ : /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
  if (!parts.length || parts.some(p => !re.test(p))) {
    throw new Error(`Invalid table or collection name "${name}".`);
  }
  return parts.join('.');
}

export function safeSheetTab(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 255 || /[\r\n\0]/.test(trimmed)) {
    throw new Error(`Invalid table or collection name "${name}".`);
  }
  return trimmed;
}

function escapeSheetTab(name: string): string {
  return name.includes(' ') || /[^\w]/.test(name) ? `'${name.replace(/'/g, "''")}'` : name;
}

export interface VectorSearchParamsInput {
  vector?: unknown;
  text?: unknown;
  topK?: unknown;
  take?: unknown;
  collection?: unknown;
  namespace?: unknown;
  vectorField?: unknown;
  distanceMetric?: unknown;
  alpha?: unknown;
  rrfK?: unknown;
  rerank?: unknown;
  includeText?: unknown;
}

export function buildVectorSearchArgs(
  input: VectorSearchParamsInput,
  defaultTake: number,
  maxTake: number,
  vectorOnly: boolean,
  table: string,
): Record<string, unknown> {
  let vector: number[] | undefined;
  if (input.vector !== undefined) {
    if (!Array.isArray(input.vector)) {
      throw new Error('The vector option must be an array of finite numbers.');
    }
    if (input.vector.length > 0) {
      if (input.vector.length > 16384) {
        throw new Error('The vector option must not exceed 16384 dimensions.');
      }
      vector = input.vector.map((v) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new Error('Each vector element must be a finite number.');
        }
        return v;
      });
    }
  }

  let text: string | undefined;
  if (input.text !== undefined) {
    if (typeof input.text !== 'string') {
      throw new Error('The text option must be a string.');
    }
    const trimmed = input.text.trim();
    if (trimmed) text = trimmed;
  }

  if (!vector && !text) {
    throw new Error('Vector search requires a non-empty vector or text query.');
  }

  const rawTake = input.take !== undefined ? input.take : input.topK;
  let take = defaultTake;
  if (rawTake !== undefined) {
    if (typeof rawTake !== 'number' || !Number.isSafeInteger(rawTake) || rawTake < 1 || rawTake > maxTake) {
      throw new Error(`The take/topK option must be an integer between 1 and ${maxTake}.`);
    }
    take = rawTake;
  }

  const args: Record<string, unknown> = { take };
  if (vector) args.vector = vector;
  if (text !== undefined) args.text = text;

  if (input.collection !== undefined) {
    if (typeof input.collection !== 'string' || !input.collection.trim()) {
      throw new Error('The collection option must be a non-empty string.');
    }
    args.collection = safeIdent(input.collection.trim(), true);
  } else if (vectorOnly) {
    args.collection = table;
  }

  if (input.namespace !== undefined) {
    if (typeof input.namespace !== 'string' || !input.namespace.trim()) {
      throw new Error('The namespace option must be a non-empty string.');
    }
    args.namespace = safeIdent(input.namespace.trim(), true);
  }

  if (input.vectorField !== undefined) {
    if (typeof input.vectorField !== 'string' || !input.vectorField.trim()) {
      throw new Error('The vectorField option must be a non-empty string.');
    }
    args.vectorField = safeIdent(input.vectorField.trim(), false);
  }

  if (input.distanceMetric !== undefined) {
    if (input.distanceMetric !== 'cosine' && input.distanceMetric !== 'euclidean' && input.distanceMetric !== 'dot') {
      throw new Error('The distanceMetric option must be one of: cosine, euclidean, dot.');
    }
    args.distanceMetric = input.distanceMetric;
  }

  if (input.alpha !== undefined) {
    if (typeof input.alpha !== 'number' || !Number.isFinite(input.alpha) || input.alpha < 0 || input.alpha > 1) {
      throw new Error('The alpha option must be a finite number between 0 and 1.');
    }
    args.alpha = input.alpha;
  }

  if (input.rrfK !== undefined) {
    if (typeof input.rrfK !== 'number' || !Number.isSafeInteger(input.rrfK) || input.rrfK < 1) {
      throw new Error('The rrfK option must be a positive integer.');
    }
    args.rrfK = input.rrfK;
  }

  if (input.rerank !== undefined) {
    if (typeof input.rerank !== 'boolean') {
      throw new Error('The rerank option must be a boolean.');
    }
    args.rerank = input.rerank;
  }

  if (input.includeText !== undefined) {
    if (typeof input.includeText !== 'boolean') {
      throw new Error('The includeText option must be a boolean.');
    }
    args.includeText = input.includeText;
  }

  return args;
}

function quoteIdent(name: string, provider: string): string {
  return name.split('.').map(p => (
    provider === 'postgres' || provider === 'sqlite' ? `"${p}"` : provider === 'mssql' ? `[${p}]` : `\`${p}\``
  )).join('.');
}

async function fetchRows(adapter: any, table: string, provider: string): Promise<unknown[]> {
  try {
    const rows = await adapter.table(table).findMany({ take: 50 });
    if (Array.isArray(rows)) return rows;
  } catch { /* fall back to direct SELECT or readRange */ }
  if (provider === 'googlesheets' && typeof adapter?.readRange === 'function') {
    const raw = await adapter.readRange(`${escapeSheetTab(table)}!A1:ZZ51`);
    if (!Array.isArray(raw) || raw.length < 2 || !Array.isArray(raw[0])) return [];
    const headers = raw[0].map((h: any) => String(h ?? '').trim());
    return raw.slice(1, 51).map((row: any[]) => {
      const obj: Record<string, unknown> = {};
      headers.forEach((h: string, idx: number) => {
        if (h) obj[h] = row?.[idx] ?? null;
      });
      return obj;
    });
  }
  const q = quoteIdent(table, provider);
  const sql = provider === 'mssql' ? `SELECT TOP 50 * FROM ${q}` : `SELECT * FROM ${q} LIMIT 50`;
  const res = await adapter.exec(sql, {});
  if (Array.isArray(res)) return res;
  if (res && typeof res === 'object' && Array.isArray((res as any).rows)) return (res as any).rows;
  return [];
}

export function isVectorOnlyAdapter(adapter: any): boolean {
  // An5Adapter uses a Proxy that returns an AdapterTableClient for unknown property names,
  // so truthiness checks like `if (adapter.vectorStoreOnly)` are true on older @an5/adapters.
  return adapter?.vectorStoreOnly === true || adapter?.nbaseOnly === true;
}

export async function listVectorCollections(adapter: any): Promise<string[]> {
  if (typeof adapter?.$listVectorCollections === 'function') {
    const names = await adapter.$listVectorCollections();
    if (Array.isArray(names) && names.length > 0) return names;
  }
  const nbase = typeof adapter?.nbaseClient === 'function' ? adapter.nbaseClient() : null;
  if (nbase?.client && typeof nbase.client.listCollections === 'function') {
    const res = await nbase.client.listCollections();
    const rawList = Array.isArray(res) ? res : Array.isArray(res?.collections) ? res.collections : [];
    const names = rawList.map((c: any) => (typeof c === 'string' ? c : c?.name || '')).filter(Boolean);
    if (names.length) return names;
    const configured = typeof nbase.config?.collection === 'string' ? nbase.config.collection.trim() : '';
    return configured ? [configured] : [];
  }
  const store = typeof adapter?.vectorStore === 'function' ? adapter.vectorStore() : null;
  if (store) {
    if (typeof store.listCollections === 'function') {
      const names = await store.listCollections();
      if (Array.isArray(names) && names.length > 0) return names;
    }
    const candidate = store.collection || store.className || store.namespace || '';
    if (typeof candidate === 'string' && candidate.trim()) return [candidate.trim()];
  }
  return [];
}

export async function runExplorerAction(adapter: any, rawReq: string): Promise<Record<string, unknown>> {
  const req = JSON.parse(rawReq) as {
    action: string;
    table?: string;
    row?: Record<string, unknown>;
    vector?: number[];
    text?: string;
    alpha?: number;
    rrfK?: number;
    rerank?: boolean;
    includeText?: boolean;
    collection?: string;
    topK?: number;
  };
  const sheets = isGoogleSheetsAdapter(adapter);
  const provider = sheets ? 'googlesheets' : (adapter.dialect || 'unknown');
  const vectorOnly = isVectorOnlyAdapter(adapter);
  if (req.action === 'tables') {
    if (vectorOnly) {
      return { tables: await listVectorCollections(adapter), provider };
    }
    if (sheets) {
      const listed = await adapter.listSheets();
      return { tables: Array.isArray(listed) ? listed : [], provider };
    }
    const sql = provider === 'sqlite'
      ? "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
      : provider === 'postgres'
        ? "SELECT table_schema AS schema_name, table_name AS name, (table_schema = current_schema()) AS is_default_schema FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg_toast%' AND table_schema NOT LIKE 'pg_temp_%' ORDER BY (table_schema = current_schema()) DESC, table_schema, table_name"
        : provider === 'mysql'
          ? 'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name'
          : "SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE IN ('BASE TABLE', 'VIEW') ORDER BY TABLE_NAME";
    const rows = await adapter.exec(sql, {});
    const tables = Array.isArray(rows) ? rows.map((r: any) => {
      const n = String(r?.name || r?.NAME || r?.table_name || r?.TABLE_NAME || '').trim();
      const s = String(r?.schema_name || r?.SCHEMA_NAME || r?.table_schema || r?.TABLE_SCHEMA || '').trim();
      if (!n) return '';
      if (r && typeof r === 'object' && 'is_default_schema' in r) {
        return s && !(r.is_default_schema === true || r.is_default_schema === 1 || r.is_default_schema === 't')
          ? `${s}.${n}`
          : n;
      }
      if (s && s !== 'public' && s !== 'dbo') return `${s}.${n}`;
      return n;
    }).filter(Boolean) : [];
    return { tables, provider };
  }
  const table = sheets ? safeSheetTab(String(req.table || '')) : safeIdent(String(req.table || '').trim(), vectorOnly);
  if (req.action === 'rows') {
    if (vectorOnly) {
      return { rows: [], provider, note: 'Use Vector Search to query vector-only stores.' };
    }
    const rows = await fetchRows(adapter, table, provider);
    return { rows, provider };
  }
  if (req.action === 'seed') {
    const created = await adapter.table(table).create({ data: req.row || {} });
    const rows = vectorOnly ? [created] : await fetchRows(adapter, table, provider);
    return { row: created, rows, provider };
  }
  if (req.action === 'vector') {
    const searchArgs = buildVectorSearchArgs(req, 5, 25, vectorOnly, table);
    const rows = await adapter.table(table).vectorSearch(searchArgs);
    return { rows: Array.isArray(rows) ? rows : [], provider };
  }
  throw new Error(`Unsupported explorer action "${req.action}".`);
}

export async function probeConnection(adapter: any): Promise<Record<string, unknown>> {
  const started = Date.now();
  if (isVectorOnlyAdapter(adapter)) {
    const health = typeof adapter.$vectorHealth === 'function' ? await adapter.$vectorHealth() : null;
    if (health && !health.ok) {
      throw new Error(health.error || `Vector store (${health.provider || adapter.dialect}) health check failed.`);
    }
    return {
      latencyMs: Date.now() - started,
      provider: (health && health.provider) || adapter.dialect,
    };
  }
  if (isGoogleSheetsAdapter(adapter)) {
    const sheetsList = await adapter.listSheets();
    const spreadsheetId = typeof adapter?.config?.spreadsheetId === 'string' ? adapter.config.spreadsheetId : undefined;
    return {
      latencyMs: Date.now() - started,
      provider: 'googlesheets',
      sheetCount: Array.isArray(sheetsList) ? sheetsList.length : 0,
      ...(spreadsheetId ? { spreadsheetId } : {}),
    };
  }
  await adapter.exec('SELECT 1 AS an5_connection_test', {});
  return { latencyMs: Date.now() - started, provider: adapter.dialect };
}

async function main(): Promise<void> {
  let adapter: any;
  try {
    const mod = loadAdapterModule(process.cwd());
    adapter = mod.createAn5Adapter({ connectionString: process.env.DATABASE_URL, connectionTimeout: 10000, requestTimeout: 10000 });
    await adapter.$connect();
    if (process.env.AN5_EXPLORER_REQ) {
      const started = Date.now();
      const res = await runExplorerAction(adapter, process.env.AN5_EXPLORER_REQ);
      process.stdout.write(JSON.stringify({ ...res, latencyMs: Date.now() - started }));
      return;
    }
    const probe = await probeConnection(adapter);
    process.stdout.write(JSON.stringify(probe));
  } catch (err) {
    process.stderr.write(sanitizeError(err));
    process.exitCode = 1;
  } finally {
    if (adapter) await adapter.$disconnect().catch(() => undefined);
  }
}
if (require.main === module) {
  void main();
}
