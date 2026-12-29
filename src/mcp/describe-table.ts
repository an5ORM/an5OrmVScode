function stripIdentQuotes(segment: string): string {
  const trimmed = segment.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).replace(/\]\]/g, ']').trim();
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"').trim();
  }
  if (trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).replace(/``/g, '`').trim();
  }
  return trimmed;
}

/** Split `[schema].[table]` or `schema.table` into `{ schema, table }`, preserving an explicit schema argument. */
export function parseTableReference(rawTable: string, explicitSchema?: string): { table: string; schema?: string } {
  const trimmed = rawTable.trim();
  const segments: string[] = [];
  const tokenPattern = /\[(?:\]\]|[^\]])+\]|"(?:""|[^"])+"|`(?:``|[^`])+`|[^.]+/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(trimmed)) !== null) {
    const clean = stripIdentQuotes(match[0]);
    if (clean) segments.push(clean);
  }
  const table = segments.length > 0 ? segments[segments.length - 1]! : trimmed;
  const parsedSchema = segments.length >= 2 ? segments[segments.length - 2] : undefined;
  const resolvedSchema = explicitSchema?.trim() || parsedSchema;
  return { table, ...(resolvedSchema ? { schema: resolvedSchema } : {}) };
}

function isGoogleSheetsAdapter(adapter: any): boolean {
  return (
    adapter?.dialect === 'googlesheets'
    || (typeof adapter?.readRange === 'function'
      && typeof adapter?.listSheets === 'function'
      && typeof adapter?.config?.spreadsheetId === 'string')
  );
}

function escapeSheetTabName(name: string): string {
  return name.includes(' ') || /[^\w]/.test(name) ? `'${name.replace(/'/g, "''")}'` : name;
}

/** Read column metadata through the adapter's supported raw-query or Google Sheets API. */
export async function describeColumns(adapter: any, table: string, schema?: string): Promise<any[]> {
  const parsed = parseTableReference(table, schema);
  if (isGoogleSheetsAdapter(adapter)) {
    if (typeof adapter?.readRange !== 'function') {
      throw new Error('Table introspection requires readRange() on Google Sheets adapters');
    }
    const rows = await adapter.readRange(`${escapeSheetTabName(parsed.table)}!A1:ZZ1`);
    if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0])) {
      return [];
    }
    const headers = rows[0]
      .map((cell: any) => String(cell ?? '').trim())
      .filter((name: string) => name.length > 0);
    return headers.map((name: string) => ({
      name,
      type: 'string',
      isNullable: name.toLowerCase() !== 'id',
      isPrimaryKey: name.toLowerCase() === 'id',
    }));
  }
  if (adapter.dialect === 'sqlite') {
    // table-valued PRAGMA accepts a bound name and cannot inject identifiers.
    const rows = await adapter.exec('SELECT * FROM pragma_table_info(@p_0)', { p_0: parsed.table });
    return rows.map((row: any) => ({ name: row.name, type: row.type,
      isNullable: !row.notnull && !row.pk, isPrimaryKey: !!row.pk,
      ...(row.dflt_value != null ? { defaultValue: String(row.dflt_value) } : {}) }));
  }
  if (!['mssql', 'postgres', 'mysql'].includes(adapter.dialect)) {
    throw new Error(`Table introspection is unsupported for ${adapter.dialect}`);
  }
  const schemaFilter = parsed.schema
    ? '@p_1'
    : adapter.dialect === 'postgres'
      ? 'current_schema()'
      : adapter.dialect === 'mysql'
        ? 'DATABASE()'
        : '@p_1';
  const typeExpr = adapter.dialect === 'postgres'
    ? "CASE WHEN c.DATA_TYPE IN ('USER-DEFINED', 'ARRAY') THEN COALESCE(NULLIF(c.UDT_NAME, ''), c.DATA_TYPE) ELSE c.DATA_TYPE END"
    : 'c.DATA_TYPE';
  const rows = await adapter.exec(`SELECT c.COLUMN_NAME AS name, ${typeExpr} AS type,
    c.IS_NULLABLE AS nullable, c.CHARACTER_MAXIMUM_LENGTH AS max_length,
    c.COLUMN_DEFAULT AS default_value,
    CASE WHEN EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
      JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON k.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
        AND k.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND k.TABLE_NAME = tc.TABLE_NAME
      WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND tc.TABLE_NAME = c.TABLE_NAME
        AND tc.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.COLUMN_NAME = c.COLUMN_NAME)
      THEN 1 ELSE 0 END AS primary_key
    FROM INFORMATION_SCHEMA.COLUMNS c
    WHERE c.TABLE_NAME = @p_0 AND c.TABLE_SCHEMA = ${schemaFilter}
    ORDER BY c.ORDINAL_POSITION`, { p_0: parsed.table, ...(schemaFilter === '@p_1' ? { p_1: parsed.schema || 'dbo' } : {}) });
  return rows.map((row: any) => ({ name: row.name, type: row.type,
    isNullable: row.nullable === 'YES', isPrimaryKey: Number(row.primary_key) === 1,
    ...(row.max_length != null ? { maxLength: Number(row.max_length) } : {}),
    ...(row.default_value != null ? { defaultValue: String(row.default_value) } : {}) }));
}

export interface TableIndexInfo {
  name: string;
  columns: string[];
  isUnique: boolean;
  isPrimary: boolean;
}

function groupIndexRows(rows: any[]): TableIndexInfo[] {
  const grouped = new Map<string, TableIndexInfo>();
  for (const row of rows) {
    const name = String(row.index_name ?? '');
    if (!name) continue;
    let entry = grouped.get(name);
    if (!entry) {
      entry = {
        name,
        columns: [],
        isUnique: Boolean(row.is_unique === true || Number(row.is_unique) === 1),
        isPrimary: Boolean(row.is_primary_key === true || Number(row.is_primary_key) === 1),
      };
      grouped.set(name, entry);
    }
    if (row.column_name) entry.columns.push(String(row.column_name));
  }
  return Array.from(grouped.values());
}

/** Read index metadata across SQLite, SQL Server, PostgreSQL, and MySQL. */
export async function describeIndexes(adapter: any, rawTable: string, explicitSchema?: string): Promise<TableIndexInfo[]> {
  const { table, schema } = parseTableReference(rawTable, explicitSchema);
  try {
    if (adapter.dialect === 'sqlite') {
      const idxRows = await adapter.exec(
        'SELECT name, [unique] AS is_unique, origin FROM pragma_index_list(@p_0)',
        { p_0: table },
      );
      const indexes: TableIndexInfo[] = [];
      for (const idx of idxRows) {
        const colRows = await adapter.exec(
          'SELECT name FROM pragma_index_info(@p_0) ORDER BY seqno',
          { p_0: idx.name },
        );
        const columns = colRows.map((c: any) => String(c.name)).filter(Boolean);
        if (columns.length > 0) {
          indexes.push({
            name: String(idx.name),
            columns,
            isUnique: Number(idx.is_unique) === 1,
            isPrimary: String(idx.origin) === 'pk',
          });
        }
      }
      return indexes;
    }

    if (adapter.dialect === 'mssql') {
      const targetSchema = schema || 'dbo';
      const rows = await adapter.exec(
        `SELECT i.name AS index_name, i.is_unique, i.is_primary_key, c.name AS column_name
         FROM sys.indexes i
         JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
         JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         JOIN sys.tables t ON t.object_id = i.object_id
         JOIN sys.schemas s ON s.schema_id = t.schema_id
         WHERE t.name = @p_0 AND s.name = @p_1 AND i.name IS NOT NULL AND ic.is_included_column = 0
         ORDER BY i.name, ic.key_ordinal`,
        { p_0: table, p_1: targetSchema },
      );
      return groupIndexRows(rows);
    }

    if (adapter.dialect === 'postgres') {
      const schemaFilter = schema ? '@p_1' : 'current_schema()';
      const rows = await adapter.exec(
        `SELECT i.relname AS index_name, ix.indisunique AS is_unique, ix.indisprimary AS is_primary_key, a.attname AS column_name
         FROM pg_class t
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_index ix ON ix.indrelid = t.oid
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
           ON k.attnum > 0
           AND (ix.indnkeyatts <= 0 OR k.ord <= ix.indnkeyatts)
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
         WHERE t.relname = @p_0 AND n.nspname = ${schemaFilter} AND ix.indisvalid
         ORDER BY i.relname, k.ord`,
        { p_0: table, ...(schema ? { p_1: schema } : {}) },
      );
      return groupIndexRows(rows);
    }

    if (adapter.dialect === 'mysql') {
      const schemaFilter = schema ? '@p_1' : 'DATABASE()';
      const rows = await adapter.exec(
        `SELECT INDEX_NAME AS index_name, CASE WHEN NON_UNIQUE = 0 THEN 1 ELSE 0 END AS is_unique,
                CASE WHEN INDEX_NAME = 'PRIMARY' THEN 1 ELSE 0 END AS is_primary_key,
                COLUMN_NAME AS column_name
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_NAME = @p_0 AND TABLE_SCHEMA = ${schemaFilter}
         ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
        { p_0: table, ...(schema ? { p_1: schema } : {}) },
      );
      return groupIndexRows(rows);
    }
  } catch {
    return [];
  }
  return [];
}
