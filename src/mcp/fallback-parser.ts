/**
 * Fallback `.an5` parser for workspaces without `@an5/orm` installed.
 *
 * The authoritative implementation lives in `@an5/orm/generator`; see
 * schema-reader.ts, which prefers it and only falls back to this module.
 */

export interface An5Field {
  name: string;
  /** Declared SQL type, e.g. `NVARCHAR(255)`. */
  sqlType: string;
  isOptional: boolean;
  isId: boolean;
  isUnique: boolean;
  hasDefault: boolean;
  attributes: string[];
  description?: string;
}

export interface An5Relation {
  name: string;
  /** Target model name. */
  target: string;
  isArray: boolean;
  isOptional: boolean;
  foreignKey?: string;
  localKey?: string;
  /** From a trailing `@description("...")` on the relation line. */
  description?: string;
}

export interface An5Model {
  name: string;
  tableName: string;
  schemaName: string;
  isView?: boolean;
  description?: string;
  fields: An5Field[];
  relations: An5Relation[];
  /** Declared in which `.an5` file. */
  sourceFile?: string;
}

const MULTI_WORD_SQL_TYPE =
  /^(?:DOUBLE\s+PRECISION|CHARACTER\s+VARYING|TIMESTAMP\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE|TIME\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE)(?:\s*\([^)]*\))?(?:\[\]|\?)?/;
const SINGLE_WORD_TYPE = /^[A-Za-z_][A-Za-z0-9_]*(?:\s*\([^)]*\))?(?:\[\]|\?)?/;
const SQL_TYPE =
  /^(?:[A-Z][A-Z0-9_]*(?:\s*\([^)]*\))?|(?:DOUBLE\s+PRECISION|CHARACTER\s+VARYING|TIMESTAMP\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE|TIME\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE)(?:\s*\([^)]*\))?)$/;

function splitFieldLine(line: string): { fieldName: string; rawType: string; rest: string } | null {
  const head = line.match(/^(\S+)\s+([\s\S]+)$/);
  if (!head?.[1] || !head[2]) return null;
  const fieldName = head[1];
  const remainder = head[2].trim();
  const typeMatch = remainder.match(MULTI_WORD_SQL_TYPE) ?? remainder.match(SINGLE_WORD_TYPE);
  if (!typeMatch) return null;
  const rawType = typeMatch[0];
  const rest = remainder.slice(rawType.length).trim();
  return { fieldName, rawType, rest };
}

/** Splits field attributes on top-level whitespace outside parentheses and quoted strings. */
function splitAttributes(rest: string): string[] {
  const attrs: string[] = [];
  let buf = '';
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (quote !== null) {
      buf += ch;
      if (ch === '\\' && i + 1 < rest.length) {
        buf += rest[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    if (depth === 0 && /\s/.test(ch)) {
      if (buf) {
        attrs.push(buf);
        buf = '';
      }
      continue;
    }
    buf += ch;
  }
  if (buf) attrs.push(buf);
  return attrs;
}

function toSnakeCase(value: string): string {
  return value
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

/**
 * Resolves relation key columns. A to-one relation declares them inline; a
 * to-many relation is inferred from the opposite side when that side is
 * explicit, which is how `orders Order[]` gets `userId`/`id`.
 */
function resolveRelationKeys(models: An5Model[]): void {
  for (const model of models) {
    for (const relation of model.relations) {
      if (relation.foreignKey && relation.localKey) continue;
      const target = models.find((m) => m.name === relation.target);
      if (!target) continue;

      const opposite = target.relations.find((r) => r.target === model.name);
      if (opposite?.foreignKey && opposite?.localKey) {
        relation.foreignKey = opposite.foreignKey;
        relation.localKey = opposite.localKey;
        continue;
      }
      // Fall back to the conventional `<target>Id` / `id` pair.
      relation.localKey = relation.localKey ?? 'id';
      relation.foreignKey = relation.foreignKey ?? `${toSnakeCase(target.name)}Id`;
    }
  }
}

function parseModelBlock(name: string, body: string[], sourceFile: string, isView = false): An5Model {
  const model: An5Model = {
    name,
    tableName: `${name.toLowerCase()}s`,
    schemaName: 'dbo',
    ...(isView ? { isView: true } : {}),
    fields: [],
    relations: [],
    sourceFile,
  };

  for (const raw of body) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;

    const mapMatch = line.match(/^@@map\("((?:[^"\\]|\\.)+)"\)/);
    if (mapMatch?.[1]) {
      model.tableName = mapMatch[1];
      continue;
    }
    const schemaMatch = line.match(/^@@schema\("((?:[^"\\]|\\.)*)"\)/);
    if (schemaMatch) {
      model.schemaName = schemaMatch[1].trim();
      continue;
    }
    const descriptionMatch = line.match(/^@@description\("((?:[^"\\]|\\.)*)"\)/);
    if (descriptionMatch) {
      model.description = descriptionMatch[1];
      continue;
    }
    if (line.startsWith('@@')) continue;

    const parsed = splitFieldLine(line);
    if (!parsed) continue;
    const { fieldName, rawType, rest } = parsed;

    const isArray = rawType.endsWith('[]');
    const isOptional = rawType.endsWith('?');
    const baseType = rawType.replace(/\[\]|\?$/g, '');
    const attributes = rest ? splitAttributes(rest) : [];
    // A description can sit on a field or on a relation, so read it without spanning into sibling attributes.
    const lineDescription = rest.match(/@description\("((?:[^"\\]|\\.)*)"\)/)?.[1];

    if (!SQL_TYPE.test(baseType)) {
      model.relations.push({
        name: fieldName,
        target: baseType,
        isArray,
        isOptional,
        foreignKey: rest.match(/fields:\s*\[(\w+)\]/)?.[1],
        localKey: rest.match(/references:\s*\[(\w+)\]/)?.[1],
        ...(lineDescription !== undefined ? { description: lineDescription } : {}),
      });
      continue;
    }

    model.fields.push({
      name: fieldName,
      sqlType: baseType,
      isOptional,
      isId: /(?:^|\s)@id(?![\w])/.test(rest),
      isUnique: /(?:^|\s)@unique(?:\s*\([^)]*\)|(?![\w]))/.test(rest),
      hasDefault: /(?:^|\s)@default\s*\(/.test(rest),
      attributes,
      ...(lineDescription !== undefined ? { description: lineDescription } : {}),
    });
  }

  return model;
}

function toggleTripleQuoteState(line: string, inTripleQuote: boolean): boolean {
  let state = inTripleQuote;
  let index = 0;
  while ((index = line.indexOf('"""', index)) !== -1) {
    state = !state;
    index += 3;
  }
  return state;
}

/** Parses one `.an5` file into its models and views. */
export function parseAn5File(filePath: string, contents: string): An5Model[] {
  const models: An5Model[] = [];
  const lines = contents.split(/\r?\n/);

  let current: { name: string; isView: boolean; body: string[] } | null = null;
  let inTripleQuote = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!inTripleQuote) {
      const header = trimmed.match(/^(model|view)\s+(\w+)\s*\{/);
      if (header?.[1] && header[2]) {
        current = { name: header[2], isView: header[1] === 'view', body: [] };
        continue;
      }
      if (trimmed === '}') {
        if (current) models.push(parseModelBlock(current.name, current.body, filePath, current.isView));
        current = null;
        continue;
      }
    }
    inTripleQuote = toggleTripleQuoteState(line, inTripleQuote);
    if (current) current.body.push(line);
  }
  // Tolerate a missing trailing brace so a half-written file still yields data.
  if (current) models.push(parseModelBlock(current.name, current.body, filePath, current.isView));

  return models;
}

/** Parses every `.an5` file in a list and resolves relation keys. */
export function parseSchemaFiles(files: Array<{ path: string; contents: string }>): An5Model[] {
  const models: An5Model[] = [];
  for (const file of files) {
    models.push(...parseAn5File(file.path, file.contents));
  }
  resolveRelationKeys(models);
  return models;
}

/** Analyzes a model set for common design problems. */
export function analyzeSchema(models: An5Model[]): {
  issues: Array<{ severity: string; model: string; field?: string; message: string; suggestion?: string }>;
  summary: { totalModels: number; totalFields: number; totalRelations: number; issues: number };
} {
  const issues: Array<{ severity: string; model: string; field?: string; message: string; suggestion?: string }> = [];

  for (const model of models) {
    if (model.isView) continue;
    if (!model.fields.some((f) => f.isId)) {
      issues.push({
        severity: 'error',
        model: model.name,
        message: `Model "${model.name}" has no primary key.`,
        suggestion: 'Mark a field with @id',
      });
    }
    if (!model.fields.some((f) => f.name === 'createdAt')) {
      issues.push({
        severity: 'info',
        model: model.name,
        message: `Model "${model.name}" has no createdAt timestamp.`,
        suggestion: 'Add `createdAt DATETIME2 @default(now())` to track row creation',
      });
    }

    for (const field of model.fields) {
      const isFkCandidate = field.name.toLowerCase().endsWith('id') && !field.isId;
      if (isFkCandidate && !field.isUnique && !field.attributes.includes('@index')) {
        issues.push({
          severity: 'warning',
          model: model.name,
          field: field.name,
          message: `Foreign key "${field.name}" is not indexed.`,
          suggestion: `Add an index on "${field.name}" to speed up joins`,
        });
      }
      const uniqueCandidates = ['email', 'username', 'slug', 'sku', 'code'];
      if (uniqueCandidates.includes(field.name.toLowerCase()) && !field.isUnique && !field.isId) {
        issues.push({
          severity: 'warning',
          model: model.name,
          field: field.name,
          message: `Candidate unique field "${field.name}" is not marked @unique.`,
          suggestion: `Add @unique to "${field.name}"`,
        });
      }
    }
  }

  return {
    issues,
    summary: {
      totalModels: models.length,
      totalFields: models.reduce((n, m) => n + m.fields.length, 0),
      totalRelations: models.reduce((n, m) => n + m.relations.length, 0),
      issues: issues.length,
    },
  };
}
