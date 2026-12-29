const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ConnectionStore, providerOf } = require('../dist/connections/store');
const { normalizeConnectionString, sanitizeStderr, testConnection } = require('../dist/connections/runtime');
const { nodeRuntime } = require('../dist/node-runtime');
const { resolveWorkspace } = require('../dist/mcp/workspace');
const { stdioSpec, mcpJsonEntry } = require('../dist/mcp/definition');
const { linkOrCopy } = require('./symlink-helper');
function memory() {
  const states = new Map(), secrets = new Map();
  const state = { get: (k, fallback) => states.get(k) || fallback, update: async (k, v) => states.set(k, v) };
  const vault = { get: async k => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async k => secrets.delete(k) };
  return { states, secrets, state, vault, store: new ConnectionStore(state, vault) };
}

test('workspace profiles persist metadata without credentials, isolate roots and keep blank edits', async () => {
  const { store, states, secrets } = memory();
  const secret = 'postgresql://review:private-password@localhost/test';
  const p = await store.save('root-a', 'Development', secret);
  await store.activate('root-a', p.id);
  assert.equal(await store.secret('root-a'), secret);
  assert.equal(await store.secret('root-b', p.id), undefined);
  assert.equal(store.list('root-b').profiles.length, 0);
  assert.ok(!JSON.stringify([...states.values()]).includes('private-password'));
  assert.equal(secrets.size, 1);
  await store.save('root-a', 'Renamed', '', p.id);
  assert.equal(await store.secret('root-a'), secret);
  await store.activate('root-a');
  assert.equal(await store.secret('root-a'), undefined);
  await store.activate('root-a', p.id);
  await store.remove('root-a', p.id);
  assert.equal(store.list('root-a').activeId, undefined);
  assert.equal(secrets.size, 0);
});

test('profile validation and serialized writes prevent duplicates and lost edits', async () => {
  const { store } = memory();
  await Promise.all([store.save('a', 'One', ':memory:'), store.save('a', 'Two', 'mysql://user:pass@localhost/db')]);
  assert.equal(store.list('a').profiles.length, 2);
  await assert.rejects(store.save('a', 'one', ':memory:'), /already exists/);
  await assert.rejects(store.save('a', '', ':memory:'));
  await assert.rejects(store.save('a', 'Bad', 'unsupported connection'));
  await assert.rejects(store.save('a', 'Newline', 'postgresql://a\npassword'));
  await assert.rejects(store.save('a', 'Stale', ':memory:', 'missing'));
  await assert.rejects(store.activate('a', 'missing'));
});

test('failed metadata update restores the previous secret', async () => {
  const m = memory();
  const p = await m.store.save('a', 'One', ':memory:');
  m.state.update = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(m.store.save('a', 'One', 'mysql://new-secret@localhost/db', p.id));
  assert.equal(await m.store.secret('a', p.id), ':memory:');
});

test('provider detection and relative SQLite paths match supported adapter formats', () => {
  assert.equal(providerOf('POSTGRESQL://host/db'), 'postgres');
  assert.equal(providerOf('Server=localhost;Database=db;Password=test'), 'mssql');
  assert.equal(providerOf('Data Source=sqlhost,1433;Initial Catalog=app;User ID=sa'), 'mssql');
  assert.equal(providerOf('mysql2://host/db'), 'mysql');
  assert.equal(providerOf('mariadb://host/db'), 'mysql');
  assert.equal(providerOf('Server=db.internal;Port=3306;Database=app;Uid=root;Pwd=pw'), 'mysql');
  assert.equal(providerOf('Server=db.internal;AllowPublicKeyRetrieval=True;Database=app'), 'mysql');
  assert.equal(providerOf('Host=pg.internal;Port=5432;DbName=app;Username=postgres'), 'postgres');
  assert.equal(providerOf('Host=pg.internal;Database=app;Username=postgres;Password=sec'), 'postgres');
  assert.equal(providerOf('file:./test.sqlite?mode=rwc'), 'sqlite');
  assert.equal(providerOf('Data Source=./test.sqlite;Mode=ReadWrite'), 'sqlite');
  assert.equal(providerOf('Data Source=:memory:'), 'sqlite');
  assert.equal(providerOf('nbase://localhost:1307'), 'nbase');
  assert.equal(providerOf('qdrant://localhost:6333?collection=articles'), 'qdrant');
  assert.equal(providerOf('qdrant:https://cloud.qdrant.io:6333?apiKey=secret'), 'qdrant');
  assert.equal(providerOf('chroma://localhost:8000?collection=articles'), 'chroma');
  assert.equal(providerOf('pinecone:https://my-index.svc.region.pinecone.io?apiKey=pcsk'), 'pinecone');
  assert.equal(providerOf('weaviate://localhost:8080?className=Article'), 'weaviate');
  assert.equal(providerOf('milvus://localhost:19530?collection=articles'), 'milvus');
  assert.equal(normalizeConnectionString('/tmp/project', 'sqlite:./test.sqlite'), `sqlite:${path.resolve('/tmp/project', 'test.sqlite')}`);
  assert.equal(normalizeConnectionString('/tmp/project', 'file:./test.sqlite?mode=rwc'), `sqlite:${path.resolve('/tmp/project', 'test.sqlite')}`);
  assert.equal(normalizeConnectionString('/tmp/project', 'Data Source=./test.sqlite;Mode=ReadWrite'), `sqlite:${path.resolve('/tmp/project', 'test.sqlite')}`);
  assert.equal(normalizeConnectionString('/tmp/project', 'Data Source=:memory:'), ':memory:');
  assert.equal(normalizeConnectionString('/tmp/project', 'sqlite::memory:'), ':memory:');
});

test('configuration refresh and DATABASE_URL precedence use the current workspace', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-config-ui-'));
  const old = process.env.DATABASE_URL; delete process.env.DATABASE_URL;
  try {
    const config = path.join(root, 'an5Orm.config.cjs');
    fs.writeFileSync(config, 'module.exports={connectionString:"sqlite:first.sqlite"}');
    assert.equal(resolveWorkspace(root).connectionString, 'sqlite:first.sqlite');
    fs.writeFileSync(config, 'module.exports={connectionString:"sqlite:second.sqlite"}');
    assert.equal(resolveWorkspace(root).connectionString, 'sqlite:second.sqlite');
    fs.writeFileSync(path.join(root, '.env'), 'export DATABASE_URL = "sqlite:env.sqlite" # comment');
    assert.equal(resolveWorkspace(root).connectionString, 'sqlite:env.sqlite');
    process.env.DATABASE_URL = 'sqlite:process.sqlite';
    assert.equal(resolveWorkspace(root).connectionString, 'sqlite:process.sqlite');
  } finally { if (old === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = old; fs.rmSync(root, { recursive: true, force: true }); }
});

test('Electron fallback supplies Node mode in both MCP definitions and installed config', () => {
  const runtime = nodeRuntime(undefined, '/editor/code', { PATH: '' });
  assert.deepEqual(runtime.env, { ELECTRON_RUN_AS_NODE: '1' });
  const entry = mcpJsonEntry(stdioSpec({ extensionPath: '/extension', nodePath: runtime.command, env: runtime.env }));
  assert.equal(entry.env.ELECTRON_RUN_AS_NODE, '1');
  assert.throws(() => nodeRuntime('relative/node'), /absolute/);
});

test('isolated SQLite connection probe succeeds with project adapters', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-probe-'));
  fs.mkdirSync(path.join(root, 'node_modules', '@an5'), { recursive: true });
  linkOrCopy(path.dirname(path.dirname(require.resolve('@an5/adapters'))), path.join(root, 'node_modules', '@an5', 'adapters'), 'junction');
  try {
    const result = await testConnection(root, 'sqlite:./probe.sqlite');
    assert.equal(result.provider, 'sqlite');
    assert.ok(fs.existsSync(path.join(root, 'probe.sqlite')));
    const secret = 'mysql://user:must-not-be-reported@127.0.0.1:1/database';
    await assert.rejects(testConnection(root, secret), error => !error.message.includes('must-not-be-reported') && /Connection failed/.test(error.message));
    const { runExplorer } = require('../dist/connections/runtime');
    const explorerSecret = 'mysql2://user:must-not-leak-explorer@127.0.0.1:1/database';
    await assert.rejects(
      runExplorer(root, explorerSecret, { action: 'tables' }),
      error => !error.message.includes('must-not-leak-explorer')
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('connection probe resolves transitive @an5/adapters via @an5/orm (pnpm virtual store)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-pnpm-probe-'));
  try {
    const ormDir = path.join(root, 'node_modules', '@an5', 'orm');
    fs.mkdirSync(path.join(ormDir, 'node_modules', '@an5'), { recursive: true });
    fs.writeFileSync(path.join(ormDir, 'package.json'), JSON.stringify({ name: '@an5/orm', version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(ormDir, 'index.js'), 'module.exports = {};');
    linkOrCopy(path.dirname(path.dirname(require.resolve('@an5/adapters'))), path.join(ormDir, 'node_modules', '@an5', 'adapters'), 'junction');

    const { createRequire } = require('module');
    assert.throws(() => createRequire(path.join(root, 'package.json')).resolve('@an5/adapters'));

    const result = await testConnection(root, 'sqlite:./pnpm-probe.sqlite');
    assert.equal(result.provider, 'sqlite');
    assert.ok(fs.existsSync(path.join(root, 'pnpm-probe.sqlite')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('project command plans keep workspace cwd and do not retry failed scripts', () => {
  const { projectCommand } = require('../dist/project-command');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-command-plan-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'db:migrate:rollback': 'node rollback.js' } }));
    const ws = { root, ormDir: '/dependency/orm', connectionString: 'sqlite:test.sqlite' };
    const plan = projectCommand(ws, 'db:migrate:rollback', ['2', '--preview']);
    assert.equal(plan.cwd, root);
    if (process.platform === 'win32') {
      assert.deepEqual(plan.args.slice(-5), ['run', 'db:migrate:rollback', '--', '2', '--preview']);
      assert.match(plan.args[0], /npm-cli\.js$/);
    } else {
      assert.deepEqual(plan.args, ['run', 'db:migrate:rollback', '--', '2', '--preview']);
    }
    assert.equal(plan.env.DATABASE_URL, 'sqlite:test.sqlite');
    assert.throws(() => projectCommand(ws, 'db:push'), /does not provide a runnable/);
    const entry = path.join(root, 'orm', 'dist', 'generator', 'src', 'index.js');
    fs.mkdirSync(path.dirname(entry), { recursive: true }); fs.writeFileSync(entry, '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows npm scripts run through Node npm-cli.js instead of spawning npm.cmd (issue #3)', () => {
  const { projectCommand } = require('../dist/project-command');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-win-npm-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'db:migrate:status': 'an5 db:migrate status' } }));
    const nodeDir = path.join(root, 'nodejs');
    const npmCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    fs.mkdirSync(path.dirname(npmCli), { recursive: true }); fs.writeFileSync(npmCli, '');
    const ws = { root, connectionString: 'sqlite:test.sqlite' };
    const win = { platform: 'win32', env: { PATH: '' } };

    const plan = projectCommand(ws, 'db:migrate:status', [], { command: path.join(nodeDir, 'node.exe'), env: {} }, win);
    assert.equal(plan.command, path.join(nodeDir, 'node.exe'));
    assert.deepEqual(plan.args, [npmCli, 'run', 'db:migrate:status']);
    assert.ok(!plan.shell);
    assert.equal(plan.env.DATABASE_URL, 'sqlite:test.sqlite');

    const viaExecPath = projectCommand(ws, 'db:migrate:status', [], { command: path.join(root, 'electron'), env: { ELECTRON_RUN_AS_NODE: '1' } }, { platform: 'win32', env: { npm_execpath: npmCli } });
    assert.deepEqual(viaExecPath.args.slice(0, 2), [npmCli, 'run']);
    assert.equal(viaExecPath.env.ELECTRON_RUN_AS_NODE, '1');

    // Last resort: npm.cmd only through a shell, with arguments that cmd.exe cannot reinterpret.
    const noNpm = { command: path.join(root, 'missing', 'node.exe'), env: {} };
    const shellPlan = projectCommand(ws, 'db:migrate:status', ['--preview', '2'], noNpm, win);
    assert.equal(shellPlan.command, 'npm.cmd');
    assert.equal(shellPlan.shell, true);
    assert.throws(() => projectCommand(ws, 'db:migrate:status', ['2&calc'], noNpm, win), /Cannot pass/);

    const posix = projectCommand(ws, 'db:migrate:status', [], noNpm, { platform: 'linux', env: {} });
    assert.equal(posix.command, 'npm');
    assert.ok(!posix.shell);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('published ORM packages fall back to compiled dist entry points (issue #3)', () => {
  const { projectCommand } = require('../dist/project-command');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-published-orm-'));
  try {
    const ormDir = path.join(root, 'node_modules', '@an5', 'orm');
    fs.mkdirSync(path.join(ormDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(ormDir, 'dist', 'migrate.js'), '');
    const runtime = { command: '/usr/bin/node', env: { ELECTRON_RUN_AS_NODE: '1' } };
    const ws = { root, ormDir, connectionString: 'sqlite:test.sqlite' };
    for (const platform of ['win32', 'linux']) {
      const compiled = projectCommand(ws, 'db:migrate:rollback', ['2'], runtime, { platform, env: {} });
      assert.equal(compiled.command, '/usr/bin/node');
      assert.deepEqual(compiled.args, [path.join(ormDir, 'dist', 'migrate.js'), 'rollback', '2']);
      assert.equal(compiled.cwd, root);
      assert.equal(compiled.env.ELECTRON_RUN_AS_NODE, '1');
    }
    const cli = path.join(ormDir, 'dist', 'cli.js');
    fs.writeFileSync(cli, '');
    assert.deepEqual(projectCommand(ws, 'db:migrate:status', [], runtime, { platform: 'win32', env: {} }).args, [cli, 'db:migrate:status']);
    assert.deepEqual(projectCommand(ws, 'db:push', ['--dry-run'], runtime).args, [cli, 'db:push', '--dry-run']);
    assert.deepEqual(projectCommand(ws, 'db:seed', [], runtime).args, [cli, 'db:seed']);
    assert.deepEqual(projectCommand(ws, 'db:cleanup', ['--preview'], runtime).args, [cli, 'db:cleanup', '--preview']);
    assert.deepEqual(projectCommand(ws, 'db:snapshot', ['list'], runtime).args, [cli, 'db:snapshot', 'list']);
    assert.deepEqual(projectCommand(ws, 'db:restore', ['--preview'], runtime).args, [cli, 'db:restore', '--preview']);
    fs.unlinkSync(cli);
    fs.writeFileSync(path.join(ormDir, 'dist', 'cleanup.js'), '');
    assert.deepEqual(projectCommand(ws, 'db:cleanup', ['--preview'], runtime).args, [path.join(ormDir, 'dist', 'cleanup.js'), '--preview']);
    fs.writeFileSync(path.join(ormDir, 'dist', 'snapshot.js'), '');
    assert.deepEqual(projectCommand(ws, 'db:snapshot', ['create'], runtime).args, [path.join(ormDir, 'dist', 'snapshot.js'), 'create']);
    assert.deepEqual(projectCommand(ws, 'db:restore', ['app.sqlite.bak', '--preview'], runtime).args, [path.join(ormDir, 'dist', 'snapshot.js'), 'restore', 'app.sqlite.bak', '--preview']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('project connections appear without import, refresh file values and isolate config environment', () => {
  const { projectConnection } = require('../dist/connections/project');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-auto-project-'));
  const a = path.join(dir, 'a'), b = path.join(dir, 'b'); fs.mkdirSync(a); fs.mkdirSync(b);
  const old = process.env.DATABASE_URL; delete process.env.DATABASE_URL;
  const oldCustom = process.env.AN5_REVIEW_CUSTOM; delete process.env.AN5_REVIEW_CUSTOM;
  try {
    fs.writeFileSync(path.join(a, '.env'), 'DATABASE_URL=sqlite:first.sqlite\nAN5_REVIEW_CUSTOM=mysql://user:private-secret@localhost/a');
    fs.writeFileSync(path.join(a, 'an5Orm.config.js'), 'process.env.DATABASE_URL="sqlite:contamination.sqlite"; module.exports={connectionString:process.env.AN5_REVIEW_CUSTOM};');
    fs.writeFileSync(path.join(b, 'an5Orm.config.cjs'), 'module.exports={connectionString:"postgresql://user:private-secret@localhost/b"};');
    const first = projectConnection(a);
    assert.equal(first.profile.project, true);
    assert.equal(first.profile.source, '.env');
    assert.equal(first.connectionString, 'sqlite:first.sqlite');
    assert.equal(process.env.DATABASE_URL, undefined);
    assert.equal(process.env.AN5_REVIEW_CUSTOM, undefined);
    assert.ok(!JSON.stringify(first.profile).includes('private-secret'));
    assert.equal(projectConnection(b).profile.source, 'an5Orm.config.cjs');
    assert.equal(projectConnection(b).profile.provider, 'postgres');
    fs.writeFileSync(path.join(a, '.env'), 'DATABASE_URL=sqlite:updated.sqlite');
    assert.equal(projectConnection(a).connectionString, 'sqlite:updated.sqlite');
    fs.unlinkSync(path.join(a, '.env'));
    fs.writeFileSync(path.join(a, 'an5Orm.config.js'), 'module.exports={connectionString:"sqlite:config.sqlite"};');
    assert.equal(projectConnection(a).profile.source, 'an5Orm.config.js');
    assert.equal(projectConnection(a).connectionString, 'sqlite:config.sqlite');
    fs.unlinkSync(path.join(a, 'an5Orm.config.js'));
    assert.equal(projectConnection(a), undefined);
  } finally {
    if (old === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = old;
    if (oldCustom === undefined) delete process.env.AN5_REVIEW_CUSTOM; else process.env.AN5_REVIEW_CUSTOM = oldCustom;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('configured subprojects are discovered without dependency folders or symlink traversal', () => {
  const { projectRoots } = require('../dist/connections/project');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-project-roots-'));
  try {
    for (const rel of ['apps/example', 'node_modules/ignored', 'external']) {
      const full = path.join(dir, rel); fs.mkdirSync(full, { recursive: true });
      fs.writeFileSync(path.join(full, 'an5Orm.config.js'), 'throw Error("Discovery must not execute config")');
    }
    linkOrCopy(path.join(dir, 'external'), path.join(dir, 'linked'), 'junction');
    const roots = projectRoots(dir);
    assert.ok(roots.includes(dir)); assert.ok(roots.includes(path.join(dir, 'apps/example')));
    assert.ok(!roots.includes(path.join(dir, 'node_modules/ignored')));
    assert.ok(!roots.includes(path.join(dir, 'linked')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('explorer actions list vector collections via nbaseClient/vectorStore and pass take for topK', async () => {
  const { runExplorerAction } = require('../dist/connections/probe');
  const searchCalls = [];

  const nbaseAdapter = {
    dialect: 'nbase',
    nbaseOnly: true,
    vectorStoreOnly: true,
    nbaseClient() {
      return {
        config: { collection: 'fallback_col' },
        client: {
          async listCollections() {
            return { collections: [{ name: 'docs_v2' }, { name: 'notes-2026' }] };
          },
        },
      };
    },
    table(name) {
      return {
        async vectorSearch(args) {
          searchCalls.push({ name, args });
          return [{ id: '1', distance: 0.1 }];
        },
      };
    },
  };

  const listed = await runExplorerAction(nbaseAdapter, JSON.stringify({ action: 'tables' }));
  assert.deepEqual(listed, { tables: ['docs_v2', 'notes-2026'], provider: 'nbase' });

  const searched = await runExplorerAction(nbaseAdapter, JSON.stringify({
    action: 'vector',
    table: '2026-docs',
    vector: [0.5, 0.5],
    topK: 3,
  }));
  assert.equal(searched.rows.length, 1);
  assert.deepEqual(searchCalls[0], {
    name: '2026-docs',
    args: { vector: [0.5, 0.5], take: 3, collection: '2026-docs' },
  });

  const hybSearched = await runExplorerAction(nbaseAdapter, JSON.stringify({
    action: 'vector',
    table: '2026-docs',
    vector: [0.2, 0.8],
    text: 'hybrid query',
    alpha: 0.7,
    rrfK: 60,
    rerank: true,
    includeText: true,
    topK: 4,
  }));
  assert.equal(hybSearched.rows.length, 1);
  assert.deepEqual(searchCalls[1], {
    name: '2026-docs',
    args: {
      vector: [0.2, 0.8],
      text: 'hybrid query',
      alpha: 0.7,
      rrfK: 60,
      rerank: true,
      includeText: true,
      take: 4,
      collection: '2026-docs',
    },
  });

  const textSearched = await runExplorerAction(nbaseAdapter, JSON.stringify({
    action: 'vector',
    table: '2026-docs',
    text: 'bm25 only',
    rerank: false,
    topK: 2,
  }));
  assert.equal(textSearched.rows.length, 1);
  assert.deepEqual(searchCalls[2], {
    name: '2026-docs',
    args: {
      text: 'bm25 only',
      rerank: false,
      take: 2,
      collection: '2026-docs',
    },
  });

  const qdrantAdapter = {
    dialect: 'qdrant',
    vectorStoreOnly: true,
    vectorStore() {
      return { provider: 'qdrant', collection: 'kb_items' };
    },
  };
  const qListed = await runExplorerAction(qdrantAdapter, JSON.stringify({ action: 'tables' }));
  assert.deepEqual(qListed, { tables: ['kb_items'], provider: 'qdrant' });

  const qdrantDynamic = {
    dialect: 'qdrant',
    vectorStoreOnly: true,
    async $listVectorCollections() {
      return ['live_docs', 'live_chunks'];
    },
    vectorStore() {
      return { provider: 'qdrant', collection: 'kb_items' };
    },
  };
  assert.deepEqual(await runExplorerAction(qdrantDynamic, JSON.stringify({ action: 'tables' })), {
    tables: ['live_docs', 'live_chunks'],
    provider: 'qdrant',
  });

  const milvusStoreDynamic = {
    dialect: 'milvus',
    vectorStoreOnly: true,
    vectorStore() {
      return {
        provider: 'milvus',
        collection: 'fallback_col',
        async listCollections() {
          return ['milvus_a', 'milvus_b'];
        },
      };
    },
  };
  assert.deepEqual(await runExplorerAction(milvusStoreDynamic, JSON.stringify({ action: 'tables' })), {
    tables: ['milvus_a', 'milvus_b'],
    provider: 'milvus',
  });
});

test('sanitizeStderr redacts URL passwords with @, quoted key-value secrets, and bearer tokens', () => {
  assert.equal(sanitizeStderr(undefined), '');
  assert.equal(sanitizeStderr('   '), '');

  // URL password containing unencoded '@' must not leak the suffix after the first '@'.
  assert.equal(
    sanitizeStderr('connect failed for postgres://admin:p@ss@word@db.internal:5432/app?email=a@b.com'),
    'connect failed for postgres://admin:••••••••@db.internal:5432/app?email=a@b.com'
  );

  // Quoted key-value secrets containing spaces, semicolons, and escaped quotes must be fully redacted.
  assert.equal(
    sanitizeStderr('Server=db.internal;Password="my secret;pass\\"1";User=sa'),
    'Server=db.internal;Password=••••••••;User=sa'
  );
  assert.equal(
    sanitizeStderr("pwd='single quoted secret';clientSecret=abc123&authToken=xyz789;secret=topsecret"),
    'pwd=••••••••;clientSecret=••••••••&authToken=••••••••;secret=••••••••'
  );

  // Bearer tokens must be redacted without altering surrounding error text.
  assert.equal(
    sanitizeStderr('HTTP 401 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig'),
    'HTTP 401 Authorization: Bearer ••••••••'
  );

  // Multiple URLs on one line must each be redacted independently without crossing whitespace.
  assert.equal(
    sanitizeStderr('from postgres://u1:p@1@h1/db to mysql://u2:p@2@h2/db'),
    'from postgres://u1:••••••••@h1/db to mysql://u2:••••••••@h2/db'
  );

  // Non-secret URLs with port and email text should remain untouched.
  assert.equal(
    sanitizeStderr('see https://host:8080/path contact user@domain.com'),
    'see https://host:8080/path contact user@domain.com'
  );
});

test('runExplorerAction lists PostgreSQL tables relative to current_schema() without toast/temp schemas', async () => {
  const { runExplorerAction } = require('../dist/connections/probe');
  let capturedSql = '';
  const pgStub = {
    dialect: 'postgres',
    async exec(sql) {
      capturedSql = sql;
      return [
        { schema_name: 'analytics', name: 'events', is_default_schema: true },
        { schema_name: 'public', name: 'legacy', is_default_schema: false },
      ];
    },
  };
  const listed = await runExplorerAction(pgStub, JSON.stringify({ action: 'tables' }));
  assert.match(capturedSql, /current_schema\(\)/);
  assert.match(capturedSql, /pg_toast%/);
  assert.match(capturedSql, /pg_temp_%/);
  assert.deepEqual(listed, { tables: ['events', 'public.legacy'], provider: 'postgres' });
});

test('probeConnection and runExplorerAction support Google Sheets listSheets and spaced tab rows without SQL SELECT 1', async () => {
  const { probeConnection, runExplorerAction } = require('../dist/connections/probe');
  const ranges = [];
  const sheetsStub = {
    config: { spreadsheetId: 'sp_probe_456' },
    async listSheets() {
      return ["Team's Sheet", 'Leads'];
    },
    async readRange(range) {
      ranges.push(range);
      return [
        ['id', 'email'],
        ['1', 'ada@example.com'],
      ];
    },
    async exec() {
      throw new Error('SQL exec must not be called on Google Sheets probe/tables');
    },
  };

  const probe = await probeConnection(sheetsStub);
  assert.equal(probe.provider, 'googlesheets');
  assert.equal(probe.sheetCount, 2);
  assert.equal(probe.spreadsheetId, 'sp_probe_456');

  const listed = await runExplorerAction(sheetsStub, JSON.stringify({ action: 'tables' }));
  assert.deepEqual(listed, { tables: ["Team's Sheet", 'Leads'], provider: 'googlesheets' });

  const rows = await runExplorerAction(sheetsStub, JSON.stringify({ action: 'rows', table: "Team's Sheet" }));
  assert.equal(rows.provider, 'googlesheets');
  assert.deepEqual(rows.rows, [{ id: '1', email: 'ada@example.com' }]);
  assert.equal(ranges[0], "'Team''s Sheet'!A1:ZZ51");
});
