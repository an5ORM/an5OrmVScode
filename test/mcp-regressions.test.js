const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveWorkspace } = require('../dist/mcp/workspace');
const { createTools } = require('../dist/mcp/tools');
const { assertSelectQuery } = require('../dist/mcp/select-query');
const { linkOrCopy } = require('./symlink-helper');

test('SELECT guard distinguishes SQL from quoted text and comments', () => {
  for (const sql of [
    "SELECT ';DELETE' AS value; -- end",
    '/* comment */ SELECT 1',
    'SELECT $$; DELETE$$',
    'SELECT [into] FROM [update]',
    'WITH recent AS (SELECT 1 AS n) SELECT n FROM recent',
    'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 3) SELECT x FROM cnt',
    '(SELECT 1 AS n) UNION (SELECT 2 AS n)',
  ]) assert.doesNotThrow(() => assertSelectQuery(sql));
  for (const sql of [
    'SELECT 1; DELETE FROM users',
    'SELECT * INTO copy FROM users',
    "SELECT 1 INTO OUTFILE '/tmp/file'",
    'SELECT * FROM users FOR UPDATE',
    "SELECT 'unclosed",
    'SELECT 1 /* unclosed',
    'SELECT 1 /*! INTO copy */',
    'TRUNCATE TABLE users',
    'WITH deleted AS (DELETE FROM users RETURNING *) SELECT * FROM deleted',
    'WITH vals AS (SELECT 1 AS id) INSERT INTO users SELECT id FROM vals',
    'WITH vals AS (SELECT 1 AS id) UPDATE users SET name = \'x\'',
    'PRAGMA table_info(users)',
    'WITH x AS (VALUES (1)) SELECT * FROM x; DROP TABLE users',
  ]) assert.throws(() => assertSelectQuery(sql));
});

test('MCP uses supplied workspace, blocks sibling prefixes and symlink escapes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-fix-'));
  const root = path.join(dir, 'project');
  const sibling = root + '-other';
  fs.mkdirSync(root); fs.mkdirSync(sibling);
  fs.mkdirSync(path.join(root, 'an5Schema'));
  fs.writeFileSync(path.join(root, 'an5Schema', 'model.an5'), 'model WorkspaceOnly {\n id INT @id\n}\n');
  fs.writeFileSync(path.join(sibling, 'outside.an5'), 'outside');
  const escapeLinked = linkOrCopy(path.join(sibling, 'outside.an5'), path.join(root, 'escape.an5'));
  fs.writeFileSync(path.join(root, '.env'), 'PRIVATE=value');
  const tools = Object.fromEntries(createTools(() => resolveWorkspace(root)).map(t => [t.name, t]));
  try {
    const result = JSON.parse(await tools.an5_list_models.handler({}));
    assert.equal(result.models[0].name, 'WorkspaceOnly');
    for (const file of [path.join(sibling, 'outside.an5'), '.env']) await assert.rejects(tools.an5_read_schema_file.handler({ file }));
    if (escapeLinked) await assert.rejects(tools.an5_read_schema_file.handler({ file: 'escape.an5' }));
    assert.match(await tools.an5_read_schema_file.handler({ file: 'an5Schema/model.an5' }), /WorkspaceOnly/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('live table description works with SQLite and no schema files', async () => {
  const { createAn5Adapter } = require('@an5/adapters');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-db-'));
  const connectionString = path.join(dir, 'test.sqlite');
  const adapter = createAn5Adapter({ connectionString });
  const child = path.join(dir, 'nested'); fs.mkdirSync(child);
  const ws = { ...resolveWorkspace(child), connectionString, ormDir: undefined };
  fs.mkdirSync(path.join(dir, 'node_modules', '@an5'), { recursive: true });
  linkOrCopy(path.dirname(path.dirname(require.resolve('@an5/adapters'))), path.join(dir, 'node_modules', '@an5', 'adapters'), 'junction');
  try {
    await adapter.exec('CREATE TABLE custom (key INTEGER PRIMARY KEY, value TEXT DEFAULT \'x\')');
    await adapter.exec("INSERT INTO custom (key, value) VALUES (1, 'alpha'), (2, 'beta')");
    const wsTools = createTools(() => ws);
    const tool = wsTools.find(t => t.name === 'an5_describe_table');
    const result = JSON.parse(await tool.handler({ table: 'custom' }));
    assert.equal(result.source, 'database');
    assert.equal(result.columns[0].isPrimaryKey, true);
    assert.equal(result.columns[0].isNullable, false);
    assert.equal(result.columns[1].defaultValue, "'x'");

    const queryTool = wsTools.find(t => t.name === 'an5_query_database');
    const cteRows = JSON.parse(await queryTool.handler({ sql: 'WITH top_keys AS (SELECT key, value FROM custom WHERE key >= 2) SELECT key, value FROM top_keys' }));
    assert.equal(cteRows.rowCount, 1);
    assert.equal(cteRows.rows[0].value, 'beta');

    const verifyTool = wsTools.find(t => t.name === 'an5_verify_query');
    const verifiedCte = JSON.parse(await verifyTool.handler({ sql: 'WITH cte AS (SELECT COUNT(*) AS total FROM custom) SELECT total FROM cte' }));
    assert.equal(verifiedCte.valid, true);
    assert.equal(verifiedCte.sampleRows[0].total, 2);
  } finally { await adapter.$disconnect(); fs.rmSync(dir, { recursive: true, force: true }); }
});


test('schema reader loads the installed generator module rather than package properties', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-parser-'));
  const apiDir = path.join(dir, 'orm/dist/generator/src');
  fs.mkdirSync(apiDir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'an5Schema'));
  fs.writeFileSync(path.join(dir, 'an5Schema/model.an5'), 'invalid local schema');
  fs.writeFileSync(path.join(apiDir, 'api.js'), `exports.providerForProject = () => 'sqlite';
    exports.SchemaParser = class { constructor(dir, provider) { if (provider !== 'sqlite') throw Error('Wrong provider'); }
      async parse() { return [{ name: 'FromInstalledGenerator', schemaName: 'main', tableName: 'real', fields: [], relations: [] }]; } };`);
  try {
    const ws = { ...resolveWorkspace(dir), ormDir: path.join(dir, 'orm') };
    const result = JSON.parse(await createTools(() => ws).find(t => t.name === 'an5_list_models').handler({}));
    assert.equal(result.models[0].name, 'FromInstalledGenerator');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('installed ORM schema models preserve relation targets, unique fields and schema-less table names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-real-parser-'));
  fs.mkdirSync(path.join(dir, 'an5Schema'));
  fs.writeFileSync(path.join(dir, 'an5Schema', 'models.an5'), `model User {
    id INTEGER @id
    email TEXT @unique
    posts Post[]
    @@map("users")
  }
  model Post {
    id INTEGER @id
    authorId INTEGER
    author User @relation(fields: [authorId], references: [id])
  }`);
  try {
    fs.mkdirSync(path.join(dir, 'an5Schema', 'nested'));
    fs.writeFileSync(path.join(dir, 'an5Schema', 'nested', 'other.an5'), 'model Nested {\n id INTEGER @id\n}');
    const ws = { ...resolveWorkspace(dir), ormDir: path.dirname(require.resolve('@an5/orm/package.json')), connectionString: 'sqlite::memory:' };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));
    const listed = JSON.parse(await tools.an5_list_models.handler({}));
    assert.equal(listed.totalModels, 3, 'Nested schema files must not be silently omitted');
    const user = JSON.parse(await tools.an5_describe_model.handler({ model: 'User' }));
    assert.equal(user.table, 'users');
    assert.equal(user.fields.find(f => f.name === 'email').unique, true);
    assert.equal(user.relations[0].target, 'Post');
    const graph = JSON.parse(await tools.an5_get_relations.handler({}));
    assert.ok(graph.relations.every(r => r.to));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('migration script runs in workspace with a single argument delimiter and selected environment', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-command-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    scripts: {
      'db:migrate:diff': 'node inspect.js',
      'db:migrate:generate': 'node inspect.js',
      'db:migrate:rollback': 'node inspect.js',
    },
  }));
  fs.writeFileSync(path.join(dir, 'inspect.js'), 'console.log("AN5_ARGS=" + JSON.stringify(process.argv.slice(2))); console.log("AN5_ROOT=" + process.cwd()); console.log("AN5_ENV=" + process.env.DATABASE_URL);');
  try {
    const ws = { ...resolveWorkspace(dir), ormDir: undefined, connectionString: 'sqlite:temporary.sqlite' };
    const tool = createTools(() => ws).find(t => t.name === 'an5_migrate');
    await assert.rejects(tool.handler({ action: 'rollback', unknownOption: true, confirm: true }), /Unknown migration option/);
    await assert.rejects(tool.handler({ action: 'rollback', steps: 1, to: '20260101_init.sql', confirm: true }), /not both/);
    await assert.rejects(tool.handler({ action: 'apply', to: '20260101_init.sql', confirm: true }), /only supported for the rollback/);
    await assert.rejects(tool.handler({ action: 'rollback', steps: 0, confirm: true }), /positive integer/);
    await assert.rejects(tool.handler({ action: 'rollback', to: '../20260101_init.sql', confirm: true }), /migration filename/);
    await assert.rejects(tool.handler({ action: 'diff', allowDestructive: 'yes', confirm: true }), /must be a boolean/);
    await assert.rejects(tool.handler({ action: 'apply', allowDestructive: true, confirm: true }), /only supported for diff and generate/);
    const diffDestructive = await tool.handler({ action: 'diff', allowDestructive: true, confirm: true });
    assert.match(diffDestructive, /AN5_ARGS=\["--allow-destructive"\]/);
    const genDestructive = await tool.handler({ action: 'generate', allowDestructive: true, confirm: true });
    assert.match(genDestructive, /AN5_ARGS=\["--allow-destructive"\]/);
    const result = await tool.handler({ action: 'rollback', steps: 2, preview: true, confirm: true });
    assert.match(result, /AN5_ARGS=\["--preview","2"\]/);
    const toResult = await tool.handler({ action: 'rollback', to: '20260101_init.sql', preview: true, confirm: true });
    assert.match(toResult, /AN5_ARGS=\["--preview","--to","20260101_init.sql"\]/);
    assert.ok(result.includes(`AN5_ROOT=${dir}`));
    assert.ok(result.includes('AN5_ENV=sqlite:temporary.sqlite'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an5_migrate runs the published ORM CLI with Node when no npm script exists (issue #3)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-published-cli-'));
  const ormDir = path.join(dir, 'node_modules', '@an5', 'orm');
  fs.mkdirSync(path.join(ormDir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(ormDir, 'dist', 'cli.js'), 'console.log("AN5_CLI=" + JSON.stringify(process.argv.slice(2))); console.log("AN5_ENV=" + process.env.DATABASE_URL);');
  try {
    const ws = { ...resolveWorkspace(dir), ormDir, connectionString: 'sqlite:published.sqlite' };
    const tool = createTools(() => ws).find(t => t.name === 'an5_migrate');
    const result = await tool.handler({ action: 'status', confirm: true });
    assert.match(result, /AN5_CLI=\["db:migrate:status"\]/);
    assert.ok(result.includes('AN5_ENV=sqlite:published.sqlite'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('MCP generation honors language/output and rejects symlink escapes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-generation-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-outside-'));
  fs.mkdirSync(path.join(dir, 'an5Schema'));
  fs.writeFileSync(path.join(dir, 'an5Schema', 'model.an5'), 'model Example {\n id INTEGER @id\n value TEXT\n}');
  fs.mkdirSync(path.join(dir, 'untouched')); fs.writeFileSync(path.join(dir, 'untouched', 'keep.ts'), 'do not modify');
  const escapeLinked = linkOrCopy(outside, path.join(dir, 'escape'), 'junction');
  const ws = { ...resolveWorkspace(dir), ormDir: path.dirname(require.resolve('@an5/orm/package.json')), connectionString: 'sqlite::memory:', config: { outputs: { typescript: { outputDir: 'untouched', metadataFile: 'untouched/metadata.ts' } } } };
  const tool = createTools(() => ws).find(t => t.name === 'an5_generate_client');
  try {
    const result = JSON.parse(await tool.handler({ language: 'python', outputDir: 'generated/python', confirm: true }));
    assert.equal(result.language, 'python');
    assert.ok(fs.existsSync(path.join(dir, 'generated/python/an5_metadata.py')));
    assert.equal(fs.readFileSync(path.join(dir, 'untouched/keep.ts'), 'utf8'), 'do not modify');
    assert.equal(fs.readdirSync(path.join(dir, 'untouched')).length, 1);
    if (escapeLinked) {
      await assert.rejects(tool.handler({ language: 'typescript', outputDir: 'escape/generated', confirm: true }), /symlinks/);
      assert.equal(fs.readdirSync(outside).length, 0);
    }
    await assert.rejects(tool.handler({ language: 'rust', outputDir: '../escape', confirm: true }), /inside the workspace/);
    await assert.rejects(tool.handler({ language: 'python', confirm: false }), /confirm: true/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

test('cleanup MCP tools validate options and pass preview flag to workspace db:cleanup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-cleanup-cmd-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'db:cleanup': 'node cleanup-inspect.js' } }));
  fs.writeFileSync(path.join(dir, 'cleanup-inspect.js'), 'console.log("CLEANUP_ARGS=" + JSON.stringify(process.argv.slice(2))); console.log("CLEANUP_ENV=" + process.env.DATABASE_URL);');
  try {
    const ws = { ...resolveWorkspace(dir), ormDir: undefined, connectionString: 'sqlite:cleanup-test.sqlite' };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));

    await assert.rejects(tools.an5_preview_cleanup.handler({ extra: true }), /does not accept parameters/);
    await assert.rejects(tools.an5_cleanup.handler({}), /confirm: true/);
    await assert.rejects(tools.an5_cleanup.handler({ confirm: false }), /confirm: true/);
    await assert.rejects(tools.an5_cleanup.handler({ confirm: true, extra: true }), /Unknown cleanup option/);
    await assert.rejects(tools.an5_cleanup.handler({ confirm: true, preview: 'yes' }), /must be a boolean/);

    const previewOut = await tools.an5_preview_cleanup.handler({});
    assert.match(previewOut, /CLEANUP_ARGS=\["--preview"\]/);
    assert.ok(previewOut.includes('CLEANUP_ENV=sqlite:cleanup-test.sqlite'));

    const cleanupPreviewOut = await tools.an5_cleanup.handler({ preview: true, confirm: true });
    assert.match(cleanupPreviewOut, /CLEANUP_ARGS=\["--preview"\]/);

    const cleanupExecOut = await tools.an5_cleanup.handler({ confirm: true });
    assert.match(cleanupExecOut, /CLEANUP_ARGS=\[\]/);

    // Also verify missing db:cleanup entry point reports a clear message when no npm script exists.
    const noScriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-cleanup-missing-'));
    try {
      const legacyOrmDir = path.join(noScriptDir, 'orm');
      fs.mkdirSync(path.join(legacyOrmDir, 'dist'), { recursive: true });
      const missingWs = { ...resolveWorkspace(noScriptDir), ormDir: legacyOrmDir, connectionString: 'sqlite::memory:' };
      const missingTools = Object.fromEntries(createTools(() => missingWs).map(t => [t.name, t]));
      await assert.rejects(missingTools.an5_preview_cleanup.handler({}), /does not provide a runnable "db:cleanup"/);
    } finally {
      fs.rmSync(noScriptDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const installedOrmDir = path.dirname(require.resolve('@an5/orm/package.json'));
const hasOrmCleanup =
  fs.existsSync(path.join(installedOrmDir, 'dist', 'cleanup.js')) ||
  fs.existsSync(path.join(installedOrmDir, 'cleanup.ts'));

test('cleanup MCP tools execute preview/cleanup against SQLite via @an5/orm', { skip: !hasOrmCleanup && 'installed @an5/orm lacks db:cleanup' }, async () => {
  const { createAn5Adapter } = require('@an5/adapters');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-cleanup-'));
  const dbFile = path.join(dir, 'cleanup.sqlite');
  const connectionString = `sqlite:${dbFile}`;
  fs.mkdirSync(path.join(dir, 'an5Schema'));
  fs.writeFileSync(path.join(dir, 'an5Schema', 'models.an5'), 'model KeepUser {\n  id INTEGER @id\n  @@map("keep_users")\n}\n');
  fs.writeFileSync(path.join(dir, 'an5Orm.config.js'), `module.exports = { schemaDir: 'an5Schema' };\n`);

  const adapter = createAn5Adapter({ connectionString });
  try {
    await adapter.$connect();
    await adapter.exec('CREATE TABLE keep_users (id INTEGER PRIMARY KEY)');
    await adapter.exec('CREATE TABLE stale_orphan (id INTEGER PRIMARY KEY)');
  } finally {
    await adapter.$disconnect();
  }

  try {
    const ws = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));

    const previewOutput = await tools.an5_preview_cleanup.handler({});
    assert.match(previewOutput, /stale_orphan/);
    assert.match(previewOutput, /Preview complete/);

    const mutatingPreviewOutput = await tools.an5_cleanup.handler({ preview: true, confirm: true });
    assert.match(mutatingPreviewOutput, /stale_orphan/);
    assert.match(mutatingPreviewOutput, /Preview complete/);

    const verifyStillExists = createAn5Adapter({ connectionString });
    try {
      await verifyStillExists.$connect();
      const rowsBefore = await verifyStillExists.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'stale_orphan'");
      assert.equal(rowsBefore.length, 1);
    } finally {
      await verifyStillExists.$disconnect();
    }

    const cleanupOutput = await tools.an5_cleanup.handler({ confirm: true });
    assert.match(cleanupOutput, /Cleanup completed/);

    const verifyAfter = createAn5Adapter({ connectionString });
    try {
      await verifyAfter.$connect();
      const orphanAfter = await verifyAfter.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'stale_orphan'");
      const keepAfter = await verifyAfter.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'keep_users'");
      assert.equal(orphanAfter.length, 0);
      assert.equal(keepAfter.length, 1);
    } finally {
      await verifyAfter.$disconnect();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshot MCP tools and noSnapshot options validate inputs and forward flags', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-snapshot-cmd-'));
  const scriptBody = (label) =>
    `console.log("${label}_ARGS=" + JSON.stringify(process.argv.slice(2))); console.log("${label}_ENV=" + process.env.DATABASE_URL);`;
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    scripts: {
      'db:snapshot': 'node snapshot-inspect.js',
      'db:restore': 'node restore-inspect.js',
      'db:push': 'node push-inspect.js',
      'db:migrate:apply': 'node migrate-inspect.js',
      'db:cleanup': 'node cleanup-inspect.js',
    },
  }));
  fs.writeFileSync(path.join(dir, 'snapshot-inspect.js'), scriptBody('SNAP'));
  fs.writeFileSync(path.join(dir, 'restore-inspect.js'), scriptBody('RESTORE'));
  fs.writeFileSync(path.join(dir, 'push-inspect.js'), scriptBody('PUSH'));
  fs.writeFileSync(path.join(dir, 'migrate-inspect.js'), scriptBody('MIGRATE'));
  fs.writeFileSync(path.join(dir, 'cleanup-inspect.js'), scriptBody('CLEANUP'));

  try {
    const ws = { ...resolveWorkspace(dir), ormDir: undefined, connectionString: 'sqlite:snap-test.sqlite' };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));

    await assert.rejects(tools.an5_list_snapshots.handler({ extra: true }), /does not accept parameters/);
    await assert.rejects(tools.an5_preview_restore.handler({ extra: true }), /Unknown restore preview option/);
    await assert.rejects(tools.an5_preview_restore.handler({ file: '../escape.bak' }), /filename without path separators/);
    await assert.rejects(tools.an5_preview_restore.handler({ file: '--flag' }), /filename without path separators/);

    await assert.rejects(tools.an5_snapshot.handler({ action: 'create' }), /confirm: true/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'create', confirm: false }), /confirm: true/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'list', confirm: true }), /must be "create" or "restore"/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'create', file: 'a.bak', confirm: true }), /only supported for snapshot restore/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'create', preview: true, confirm: true }), /only supported for snapshot restore/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'restore', compress: true, confirm: true }), /only supported for snapshot create/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'restore', tables: ['users'], confirm: true }), /only supported for snapshot create/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'create', compress: 'yes', confirm: true }), /must be a boolean/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'create', pageSize: 0, confirm: true }), /positive integer/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'create', tables: ['bad;drop'], confirm: true }), /valid table identifier/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'restore', noSnapshot: 'yes', confirm: true }), /must be a boolean/);
    await assert.rejects(tools.an5_snapshot.handler({ action: 'restore', file: 'sub/a.bak', confirm: true }), /filename without path separators/);

    await assert.rejects(tools.an5_push_schema.handler({ noSnapshot: 'yes', confirm: true }), /must be a boolean/);
    await assert.rejects(tools.an5_migrate.handler({ action: 'diff', noSnapshot: true, confirm: true }), /only supported for apply and rollback/);
    await assert.rejects(tools.an5_cleanup.handler({ noSnapshot: 'yes', confirm: true }), /must be a boolean/);

    const listOut = await tools.an5_list_snapshots.handler({});
    assert.match(listOut, /SNAP_ARGS=\["list"\]/);
    assert.ok(listOut.includes('SNAP_ENV=sqlite:snap-test.sqlite'));

    const previewOut = await tools.an5_preview_restore.handler({ file: 'app.sqlite.2026.bak' });
    assert.match(previewOut, /RESTORE_ARGS=\["app\.sqlite\.2026\.bak","--preview"\]/);

    const createOut = await tools.an5_snapshot.handler({ action: 'create', confirm: true });
    assert.match(createOut, /SNAP_ARGS=\["create"\]/);

    const createLogicalOut = await tools.an5_snapshot.handler({
      action: 'create',
      tables: ['dbo.users', 'orders'],
      pageSize: 250,
      maxRows: 1000,
      compress: true,
      confirm: true,
    });
    assert.match(createLogicalOut, /SNAP_ARGS=\["create","--tables","dbo\.users,orders","--page-size","250","--max-rows","1000","--compress"\]/);

    const restoreOut = await tools.an5_snapshot.handler({
      action: 'restore',
      file: 'app.sqlite.2026.bak',
      preview: true,
      noSnapshot: true,
      confirm: true,
    });
    assert.match(restoreOut, /RESTORE_ARGS=\["app\.sqlite\.2026\.bak","--preview","--no-snapshot"\]/);

    const confirmedRestoreOut = await tools.an5_snapshot.handler({
      action: 'restore',
      file: 'data-dump-postgres.json.gz',
      confirm: true,
    });
    assert.match(confirmedRestoreOut, /RESTORE_ARGS=\["data-dump-postgres\.json\.gz","--yes"\]/);

    const pushOut = await tools.an5_push_schema.handler({ noSnapshot: true, confirm: true });
    assert.match(pushOut, /PUSH_ARGS=\["--no-snapshot"\]/);

    const migrateOut = await tools.an5_migrate.handler({ action: 'apply', noSnapshot: true, confirm: true });
    assert.match(migrateOut, /MIGRATE_ARGS=\["--no-snapshot"\]/);

    const cleanupOut = await tools.an5_cleanup.handler({ noSnapshot: true, confirm: true });
    assert.match(cleanupOut, /CLEANUP_ARGS=\["--no-snapshot"\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const hasOrmSnapshot =
  fs.existsSync(path.join(installedOrmDir, 'dist', 'snapshot.js')) ||
  fs.existsSync(path.join(installedOrmDir, 'snapshot.ts'));

test('snapshot MCP tools create, list, preview, and restore SQLite backups via @an5/orm', { skip: !hasOrmSnapshot && 'installed @an5/orm lacks db:snapshot' }, async () => {
  const { createAn5Adapter } = require('@an5/adapters');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-snapshot-e2e-'));
  const dbFile = path.join(dir, 'app.sqlite');
  const connectionString = `sqlite:${dbFile}`;
  fs.writeFileSync(path.join(dir, 'an5Orm.config.js'), `module.exports = { schemaDir: 'an5Schema' };\n`);

  const adapter = createAn5Adapter({ connectionString });
  try {
    await adapter.$connect();
    await adapter.exec('CREATE TABLE widgets (id INTEGER PRIMARY KEY, label TEXT)');
    await adapter.exec("INSERT INTO widgets (id, label) VALUES (1, 'initial')");
  } finally {
    await adapter.$disconnect();
  }

  try {
    const ws = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));

    const createOut = await tools.an5_snapshot.handler({ action: 'create', confirm: true });
    assert.match(createOut, /Saved SQLite snapshot:/);

    const listOut = await tools.an5_list_snapshots.handler({});
    assert.match(listOut, /app\.sqlite\..*\.bak/);
    const snapMatch = listOut.match(/(app\.sqlite\.[^\s)]+\.bak)/);
    assert.ok(snapMatch, `Expected snapshot filename in output: ${listOut}`);
    const snapFile = snapMatch[1];

    const mutate = createAn5Adapter({ connectionString });
    try {
      await mutate.$connect();
      await mutate.exec("UPDATE widgets SET label = 'mutated' WHERE id = 1");
    } finally {
      await mutate.$disconnect();
    }

    const previewOut = await tools.an5_preview_restore.handler({ file: snapFile });
    assert.match(previewOut, /Dry-run preview complete/);

    const verifyStillMutated = createAn5Adapter({ connectionString });
    try {
      await verifyStillMutated.$connect();
      const rows = await verifyStillMutated.exec('SELECT label FROM widgets WHERE id = 1');
      assert.equal(rows[0].label, 'mutated');
    } finally {
      await verifyStillMutated.$disconnect();
    }

    const restoreOut = await tools.an5_snapshot.handler({ action: 'restore', file: snapFile, confirm: true });
    assert.match(restoreOut, /Restored SQLite database/);

    const verifyRestored = createAn5Adapter({ connectionString });
    try {
      await verifyRestored.$connect();
      const rows = await verifyRestored.exec('SELECT label FROM widgets WHERE id = 1');
      assert.equal(rows[0].label, 'initial');
    } finally {
      await verifyRestored.$disconnect();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an5_describe_table and describeColumns/describeIndexes support schema-qualified tables and 8-language client metadata', async () => {
  const { describeColumns, describeIndexes, parseTableReference } = require('../dist/mcp/describe-table');
  assert.deepEqual(parseTableReference('sales.orders'), { table: 'orders', schema: 'sales' });
  assert.deepEqual(parseTableReference('[sales].[orders]'), { table: 'orders', schema: 'sales' });
  assert.deepEqual(parseTableReference('"analytics"."events"'), { table: 'events', schema: 'analytics' });
  assert.deepEqual(parseTableReference('"analytics""v2"."user""events"'), { table: 'user"events', schema: 'analytics"v2' });
  assert.deepEqual(parseTableReference('[a]]b].[c]]d]'), { table: 'c]d', schema: 'a]b' });
  assert.deepEqual(parseTableReference('`rep``1`.`met``2`'), { table: 'met`2', schema: 'rep`1' });

  const calls = [];
  const makeStub = (dialect) => ({
    dialect,
    async exec(sql, params) {
      calls.push({ dialect, sql, params });
      if (/pg_index|sys\.indexes|INFORMATION_SCHEMA\.STATISTICS|pragma_index_list/.test(sql)) {
        return [{ index_name: 'ix_events_code', is_unique: 1, is_primary_key: 0, column_name: 'code' }];
      }
      if (/pragma_index_info/.test(sql)) {
        return [{ name: 'code' }];
      }
      return [{ name: 'id', type: 'int', nullable: 'NO', primary_key: 1 }];
    },
  });
  await describeColumns(makeStub('mssql'), '[sales].[orders]');
  assert.deepEqual(calls.at(-1).params, { p_0: 'orders', p_1: 'sales' });
  await describeColumns(makeStub('postgres'), '"analytics"."events"');
  assert.deepEqual(calls.at(-1).params, { p_0: 'events', p_1: 'analytics' });
  await describeColumns(makeStub('postgres'), 'events');
  assert.deepEqual(calls.at(-1).params, { p_0: 'events' });
  assert.match(calls.at(-1).sql, /c\.TABLE_SCHEMA = current_schema\(\)/);
  await describeColumns(makeStub('mysql'), '`reporting`.`metrics`');
  assert.deepEqual(calls.at(-1).params, { p_0: 'metrics', p_1: 'reporting' });
  assert.match(calls.at(-1).sql, /c\.TABLE_SCHEMA = @p_1/);

  const pgIdx = await describeIndexes(makeStub('postgres'), 'events');
  assert.deepEqual(pgIdx, [{ name: 'ix_events_code', columns: ['code'], isUnique: true, isPrimary: false }]);
  assert.match(calls.at(-1).sql, /n\.nspname = current_schema\(\) AND ix\.indisvalid/);
  const mssqlIdx = await describeIndexes(makeStub('mssql'), '[sales].[orders]');
  assert.deepEqual(mssqlIdx[0].name, 'ix_events_code');
  assert.deepEqual(calls.at(-1).params, { p_0: 'orders', p_1: 'sales' });
  const mysqlIdx = await describeIndexes(makeStub('mysql'), '`reporting`.`metrics`');
  assert.deepEqual(mysqlIdx[0].name, 'ix_events_code');
  assert.match(calls.at(-1).sql, /TABLE_SCHEMA = @p_1/);

  const sqliteIdx = await describeIndexes({
    dialect: 'sqlite',
    async exec(sql) {
      if (/pragma_index_list/.test(sql)) return [{ name: 'sqlite_autoindex_users_1', is_unique: 1, origin: 'u' }];
      return [{ name: 'email' }];
    },
  }, 'users');
  assert.deepEqual(sqliteIdx, [{ name: 'sqlite_autoindex_users_1', columns: ['email'], isUnique: true, isPrimary: false }]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-schema-qual-'));
  try {
    fs.mkdirSync(path.join(dir, 'an5Schema'));
    fs.writeFileSync(
      path.join(dir, 'an5Schema', 'sales.an5'),
      'model SalesOrder {\n  id INT @id\n  code VARCHAR(64) @unique\n  total DECIMAL(10, 2)\n  @@schema("sales")\n  @@map("orders")\n}\n',
    );
    const ws = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'sqlserver://localhost:1433;database=app' };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));
    const described = JSON.parse(await tools.an5_describe_table.handler({ table: 'sales.orders' }));
    assert.equal(described.source, 'schema');
    assert.equal(described.name, 'SalesOrder');
    assert.equal(described.table, 'sales.orders');
    const codeCol = described.columns.find((c) => c.name === 'code');
    assert.ok(codeCol && codeCol.unique === true);

    assert.match(tools.an5_generate_client.description, /Java, Kotlin or Swift/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an5_database_health checks $vectorHealth for vector-only adapters', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-vec-health-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', '@an5', 'adapters'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'node_modules', '@an5', 'adapters', 'index.js'),
      `module.exports = {
        createAn5Adapter({ connectionString }) {
          const isBad = String(connectionString).includes('down');
          return {
            dialect: 'qdrant',
            vectorStoreOnly: true,
            async $connect() {},
            async $disconnect() {},
            async $vectorHealth() {
              return isBad
                ? { ok: false, provider: 'qdrant', endpoint: 'http://localhost:6333', error: 'Qdrant 503 unavailable' }
                : { ok: true, provider: 'qdrant', endpoint: 'http://localhost:6333' };
            },
          };
        },
      };`,
    );

    const unhealthyWs = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'qdrant://down:6333/docs' };
    const unhealthyTools = Object.fromEntries(createTools(() => unhealthyWs).map(t => [t.name, t]));
    const downRes = JSON.parse(await unhealthyTools.an5_database_health.handler({}));
    assert.equal(downRes.connected, false);
    assert.equal(downRes.provider, 'qdrant');
    assert.match(downRes.error, /Qdrant 503 unavailable/);

    const healthyWs = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'qdrant://localhost:6333/docs' };
    const healthyTools = Object.fromEntries(createTools(() => healthyWs).map(t => [t.name, t]));
    const upRes = JSON.parse(await healthyTools.an5_database_health.handler({}));
    assert.equal(upRes.connected, true);
    assert.equal(upRes.provider, 'qdrant');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an5_list_vector_collections and an5_vector_search support NBase BM25/hybrid search with strict input guards', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-vec-search-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', '@an5', 'adapters'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'node_modules', '@an5', 'adapters', 'index.js'),
      `const calls = [];
      module.exports = {
        createAn5Adapter() {
          return {
            dialect: 'nbase',
            vectorStoreOnly: true,
            async $connect() {},
            async $disconnect() {},
            nbaseClient() {
              return {
                config: { collection: 'default_docs' },
                client: {
                  async listCollections() {
                    return { collections: [{ name: 'docs_bm25' }, { name: 'docs_hybrid' }] };
                  },
                },
              };
            },
            table(name) {
              return {
                async vectorSearch(args) {
                  calls.push({ table: name, args });
                  return [{ id: 'doc1', title: 'Neural Search', distance: 0.08 }];
                },
              };
            },
            __calls: calls,
          };
        },
        getCalls() { return calls; },
      };`,
    );

    const ws = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'nbase://localhost:1307' };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));

    const listed = JSON.parse(await tools.an5_list_vector_collections.handler({}));
    assert.equal(listed.provider, 'nbase');
    assert.equal(listed.vectorOnly, true);
    assert.deepEqual(listed.collections, ['docs_bm25', 'docs_hybrid']);

    const bm25 = JSON.parse(await tools.an5_vector_search.handler({
      table: 'docs_bm25',
      text: 'neural search',
      take: 3,
      rerank: true,
      includeText: true,
    }));
    assert.equal(bm25.count, 1);
    assert.equal(bm25.rows[0].id, 'doc1');

    const hyb = JSON.parse(await tools.an5_vector_search.handler({
      table: '2026-docs',
      vector: [0.2, 0.8],
      text: 'hybrid neural',
      take: 5,
      collection: 'custom_col',
      namespace: 'ns_a',
      alpha: 0.7,
      rrfK: 60,
      rerank: true,
      includeText: true,
    }));
    assert.equal(hyb.count, 1);

    const calls = require(path.join(dir, 'node_modules', '@an5', 'adapters')).getCalls();
    assert.deepEqual(calls[0], {
      table: 'docs_bm25',
      args: {
        take: 3,
        text: 'neural search',
        collection: 'docs_bm25',
        rerank: true,
        includeText: true,
      },
    });
    assert.deepEqual(calls[1], {
      table: '2026-docs',
      args: {
        take: 5,
        vector: [0.2, 0.8],
        text: 'hybrid neural',
        collection: 'custom_col',
        namespace: 'ns_a',
        alpha: 0.7,
        rrfK: 60,
        rerank: true,
        includeText: true,
      },
    });

    await assert.rejects(() => tools.an5_vector_search.handler({ table: 'docs_bm25' }), /non-empty vector or text/i);
    await assert.rejects(() => tools.an5_vector_search.handler({ table: 'docs_bm25', text: 'q', alpha: 1.5 }), /alpha/i);
    await assert.rejects(() => tools.an5_vector_search.handler({ table: 'docs_bm25', vector: [0.1, Number.NaN] }), /finite number/i);
    await assert.rejects(() => tools.an5_list_vector_collections.handler({ extra: true }), /does not accept parameters/i);

    const qdrantWs = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'qdrant://localhost:6333/docs' };
    const qdrantDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-qdrant-cols-'));
    try {
      fs.mkdirSync(path.join(qdrantDir, 'node_modules', '@an5', 'adapters'), { recursive: true });
      fs.writeFileSync(
        path.join(qdrantDir, 'node_modules', '@an5', 'adapters', 'index.js'),
        `module.exports = {
          createAn5Adapter() {
            return {
              dialect: 'qdrant',
              vectorStoreOnly: true,
              async $connect() {},
              async $disconnect() {},
              async $listVectorCollections() { return ['qdrant_docs', 'qdrant_faq']; },
            };
          },
        };`,
      );
      const qTools = Object.fromEntries(createTools(() => ({ ...qdrantWs, root: qdrantDir })).map(t => [t.name, t]));
      const qListed = JSON.parse(await qTools.an5_list_vector_collections.handler({}));
      assert.equal(qListed.provider, 'qdrant');
      assert.equal(qListed.vectorOnly, true);
      assert.deepEqual(qListed.collections, ['qdrant_docs', 'qdrant_faq']);
    } finally {
      fs.rmSync(qdrantDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an5_verify_query and an5_database_health redact credentials from adapter errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-redact-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', '@an5', 'adapters'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'node_modules', '@an5', 'adapters', 'index.js'),
      `module.exports = {
        createAn5Adapter({ connectionString }) {
          if (String(connectionString).startsWith('qdrant:')) {
            return {
              dialect: 'qdrant',
              vectorStoreOnly: true,
              async $connect() {},
              async $disconnect() {},
              async $vectorHealth() {
                return {
                  ok: false,
                  provider: 'qdrant',
                  endpoint: 'https://user:endpoint-secret@qdrant.example:6333',
                  error: 'Failed calling https://user:vector-secret@qdrant.example:6333?apiKey=key-secret',
                };
              },
            };
          }
          return {
            dialect: 'postgres',
            async $connect() {
              throw new Error(
                'Cannot connect to postgres://admin:p@ss@s3cr3t@localhost:5432/app;Password="q secret;1";clientSecret=cs123;Authorization: Bearer tok_xyz_999',
              );
            },
            async $disconnect() {},
            async exec() {
              throw new Error('Unreachable');
            },
          };
        },
      };`,
    );

    const pgWs = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'postgres://admin:p@ss@s3cr3t@localhost:5432/app' };
    const pgTools = Object.fromEntries(createTools(() => pgWs).map(t => [t.name, t]));

    const verifyRes = JSON.parse(await pgTools.an5_verify_query.handler({ sql: 'SELECT 1' }));
    assert.equal(verifyRes.valid, false);
    assert.ok(!verifyRes.error.includes('p@ss'));
    assert.ok(!verifyRes.error.includes('s3cr3t'));
    assert.ok(!verifyRes.error.includes('q secret;1'));
    assert.ok(!verifyRes.error.includes('cs123'));
    assert.ok(!verifyRes.error.includes('tok_xyz_999'));
    assert.match(verifyRes.error, /postgres:\/\/admin:••••••••@localhost:5432\/app/);
    assert.match(verifyRes.error, /Password=••••••••;clientSecret=••••••••;Authorization: Bearer ••••••••/);

    const healthRes = JSON.parse(await pgTools.an5_database_health.handler({}));
    assert.equal(healthRes.connected, false);
    assert.ok(!healthRes.error.includes('p@ss'));
    assert.ok(!healthRes.error.includes('s3cr3t'));
    assert.ok(!healthRes.error.includes('q secret;1'));
    assert.ok(!healthRes.error.includes('tok_xyz_999'));
    assert.match(healthRes.error, /postgres:\/\/admin:••••••••@localhost:5432\/app/);

    const qWs = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'qdrant://localhost:6333/docs' };
    const qTools = Object.fromEntries(createTools(() => qWs).map(t => [t.name, t]));

    const vecHealthRes = JSON.parse(await qTools.an5_database_health.handler({}));
    assert.equal(vecHealthRes.connected, false);
    assert.ok(!vecHealthRes.endpoint.includes('endpoint-secret'));
    assert.ok(!vecHealthRes.error.includes('vector-secret'));
    assert.ok(!vecHealthRes.error.includes('key-secret'));
    assert.match(vecHealthRes.error, /apiKey=••••••••/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP an5_describe_table and an5_database_health resolve PostgreSQL UDT_NAME types and Google Sheets metadata', async () => {
  const { describeColumns, describeIndexes } = require('../dist/mcp/describe-table');
  const pgQueries = [];
  const pgCols = await describeColumns(
    {
      dialect: 'postgres',
      async exec(sql, params) {
        pgQueries.push({ sql, params });
        return [
          { name: 'id', type: 'integer', nullable: 'NO', primary_key: 1 },
          { name: 'embedding', type: 'vector', nullable: 'YES', primary_key: 0 },
          { name: 'labels', type: '_text', nullable: 'YES', primary_key: 0 },
        ];
      },
    },
    'embeddings',
  );
  assert.match(pgQueries[0].sql, /UDT_NAME/);
  assert.equal(pgCols.find((c) => c.name === 'embedding').type, 'vector');
  assert.equal(pgCols.find((c) => c.name === 'labels').type, '_text');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-sheets-'));
  const downDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mcp-sheets-down-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', '@an5', 'adapters'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'node_modules', '@an5', 'adapters', 'index.js'),
      `module.exports = {
        createAn5Adapter() {
          return {
            config: { spreadsheetId: 'sp_mcp_123' },
            async $connect() {},
            async $disconnect() {},
            async listSheets() { return ["Team's Sheet", 'Empty']; },
            async readRange(range) {
              if (range === "'Team''s Sheet'!A1:ZZ1") {
                return [['id', 'owner', 'status']];
              }
              return [];
            },
            table(name) {
              return {
                async vectorSearch(args) {
                  return [{ id: 'row_1', sheet: name, take: args.take }];
                },
              };
            },
          };
        },
      };`,
    );

    const ws = { ...resolveWorkspace(dir), ormDir: installedOrmDir, connectionString: 'googlesheets://sp_mcp_123;apiKey=test' };
    const tools = Object.fromEntries(createTools(() => ws).map(t => [t.name, t]));

    const described = JSON.parse(await tools.an5_describe_table.handler({ table: "Team's Sheet" }));
    assert.equal(described.source, 'database');
    assert.equal(described.table, "Team's Sheet");
    assert.deepEqual(described.columns, [
      { name: 'id', type: 'string', isNullable: false, isPrimaryKey: true },
      { name: 'owner', type: 'string', isNullable: true, isPrimaryKey: false },
      { name: 'status', type: 'string', isNullable: true, isPrimaryKey: false },
    ]);
    assert.deepEqual(described.indexes, []);

    const emptyCols = await describeColumns(
      {
        dialect: 'googlesheets',
        async readRange() { return []; },
      },
      'Empty',
    );
    assert.deepEqual(emptyCols, []);
    const emptyIdx = await describeIndexes({ dialect: 'googlesheets' }, 'Empty');
    assert.deepEqual(emptyIdx, []);

    const sheetVec = JSON.parse(await tools.an5_vector_search.handler({
      table: "Team's Sheet",
      vector: [0.25, 0.75],
      take: 2,
    }));
    assert.equal(sheetVec.provider, 'googlesheets');
    assert.equal(sheetVec.vectorOnly, false);
    assert.equal(sheetVec.table, "Team's Sheet");
    assert.equal(sheetVec.count, 1);
    assert.deepEqual(sheetVec.rows, [{ id: 'row_1', sheet: "Team's Sheet", take: 2 }]);
    await assert.rejects(
      () => tools.an5_vector_search.handler({ table: 'Bad\nSheet', vector: [0.25, 0.75] }),
      /Invalid table or collection name/i,
    );

    const health = JSON.parse(await tools.an5_database_health.handler({}));
    assert.equal(health.connected, true);
    assert.equal(health.provider, 'googlesheets');
    assert.equal(health.spreadsheetId, 'sp_mcp_123');
    assert.equal(health.sheetCount, 2);

    fs.mkdirSync(path.join(downDir, 'node_modules', '@an5', 'adapters'), { recursive: true });
    fs.writeFileSync(
      path.join(downDir, 'node_modules', '@an5', 'adapters', 'index.js'),
      `module.exports = {
        createAn5Adapter() {
          return {
            config: { spreadsheetId: 'sp_mcp_down' },
            async $connect() {},
            async $disconnect() {},
            async listSheets() {
              throw new Error('GET https://svc:secret-pass@sheets.googleapis.com/v4/spreadsheets?key=my-sheet-key failed Bearer tok_live_123');
            },
          };
        },
      };`,
    );
    const downWs = { ...resolveWorkspace(downDir), ormDir: installedOrmDir, connectionString: 'googlesheets://sp_mcp_down;apiKey=secret' };
    const downTools = Object.fromEntries(createTools(() => downWs).map(t => [t.name, t]));
    const downHealth = JSON.parse(await downTools.an5_database_health.handler({}));
    assert.equal(downHealth.connected, false);
    assert.doesNotMatch(downHealth.error, /secret-pass|my-sheet-key|tok_live_123/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(downDir, { recursive: true, force: true });
  }
});
