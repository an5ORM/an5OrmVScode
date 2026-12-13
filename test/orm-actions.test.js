const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const {
  ORM_ACTIONS,
  ORM_ACTION_BY_ID,
  WEBVIEW_ALLOWED_COMMANDS,
  defaultOrmConfigContent,
} = require('../dist/orm-actions');
const { projectCommand } = require('../dist/project-command');

test('ORM_ACTIONS stays synchronized with package.json commands, webview buttons, and allow-list', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const html = fs.readFileSync(path.join(root, 'media', 'connections.html'), 'utf8');
  const declared = new Map(pkg.contributes.commands.map((cmd) => [cmd.command, cmd]));

  assert.equal(new Set(ORM_ACTIONS.map((a) => a.id)).size, ORM_ACTIONS.length, 'Action ids must be unique');
  assert.equal(new Set(ORM_ACTIONS.map((a) => a.command)).size, ORM_ACTIONS.length, 'Command ids must be unique');

  for (const action of ORM_ACTIONS) {
    const contributed = declared.get(action.command);
    assert.ok(contributed, `Missing package.json command declaration for ${action.command}`);
    assert.equal(contributed.title, action.commandTitle, `Title mismatch for ${action.command}`);
    assert.equal(WEBVIEW_ALLOWED_COMMANDS[action.id], action.command, `Missing webview command mapping for ${action.id}`);
    assert.ok(
      html.includes(`data-action="${action.id}"`),
      `Missing Project Actions webview button data-action="${action.id}" in media/connections.html`,
    );
  }
});

test('mutating ORM actions require modal confirmation while previews and read-only actions do not', () => {
  const mutating = ['push', 'pull', 'migrateApply', 'migrateRollback', 'seed', 'cleanup', 'restore'];
  const nonMutating = [
    'generate',
    'pushPreview',
    'migrateStatus',
    'migrateDiff',
    'migrateGenerate',
    'migrateApplyPreview',
    'migrateRollbackPreview',
    'cleanupPreview',
    'snapshotList',
    'snapshotCreate',
    'restorePreview',
  ];

  assert.deepEqual([...mutating, ...nonMutating].sort(), ORM_ACTIONS.map((a) => a.id).sort());
  for (const id of mutating) {
    const action = ORM_ACTION_BY_ID[id];
    assert.ok(action.confirm?.buttonLabel && action.confirm?.description, `${id} must require modal confirmation`);
  }
  for (const id of nonMutating) {
    assert.equal(ORM_ACTION_BY_ID[id].confirm, undefined, `${id} must not prompt with destructive confirmation`);
  }

  assert.equal(ORM_ACTION_BY_ID.migrateDiff.requiresSchema, true);
  assert.equal(ORM_ACTION_BY_ID.migrateGenerate.requiresSchema, true);
  assert.equal(ORM_ACTION_BY_ID.pushPreview.requiresSchema, true);
  assert.equal(ORM_ACTION_BY_ID.migrateStatus.requiresSchema, false);
  assert.equal(ORM_ACTION_BY_ID.migrateApply.requiresSchema, false);
  assert.equal(ORM_ACTION_BY_ID.migrateRollback.requiresSchema, false);
  assert.equal(ORM_ACTION_BY_ID.seed.requiresSchema, false);
});

test('projectCommand resolves new migrate, pushPreview, and seed actions across npm scripts and @an5/orm CLI', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-vscode-actions-'));
  try {
    // 1. Workspace with only `db:migrate` script falls back cleanly for `db:migrate:<subcommand>`.
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'db:migrate': 'an5 db:migrate' } }));
    const fallbackPlan = projectCommand({ root: dir, ormDir: undefined, connectionString: 'sqlite:app.sqlite' }, 'db:migrate:apply', ['--preview']);
    if (process.platform === 'win32') {
      assert.deepEqual(fallbackPlan.args.slice(-5), ['run', 'db:migrate', '--', 'apply', '--preview']);
    } else {
      assert.equal(fallbackPlan.command, 'npm');
      assert.deepEqual(fallbackPlan.args, ['run', 'db:migrate', '--', 'apply', '--preview']);
    }

    // 2. Workspace with @an5/orm dist/cli.js resolves every ORM_ACTIONS entry.
    const ormDir = path.join(dir, 'node_modules', '@an5', 'orm');
    fs.mkdirSync(path.join(ormDir, 'dist', 'generator', 'src'), { recursive: true });
    fs.writeFileSync(path.join(ormDir, 'dist', 'cli.js'), '// cli');
    fs.writeFileSync(path.join(ormDir, 'dist', 'generator', 'src', 'index.js'), '// generator');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'test-app' }));

    for (const action of ORM_ACTIONS) {
      const plan = projectCommand({ root: dir, ormDir, connectionString: 'sqlite:app.sqlite' }, action.script, [...action.args]);
      assert.equal(plan.cwd, dir);
      assert.equal(plan.env.DATABASE_URL, 'sqlite:app.sqlite');
      if (action.script === 'generate') {
        assert.match(plan.args[0], /generator[\\/]src[\\/]index\.js$/);
      } else {
        assert.match(plan.args[0], /dist[\\/]cli\.js$/);
        assert.deepEqual(plan.args.slice(1), [action.script, ...action.args]);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('defaultOrmConfigContent produces valid JS config with ^migrations exclude and all 8 output targets', () => {
  const source = defaultOrmConfigContent();
  assert.doesNotMatch(source, /\^igrations/);
  assert.match(source, /'\^migrations'/);

  const mod = { exports: {} };
  vm.runInNewContext(source, { module: mod, exports: mod.exports, process: { env: { DATABASE_URL: 'sqlite:dev.sqlite' } } });
  const cfg = mod.exports;
  assert.equal(cfg.connectionString, 'sqlite:dev.sqlite');
  assert.equal(cfg.schemaDir, 'an5Schema');
  assert.deepEqual(Object.keys(cfg.outputs), ['typescript', 'python', 'dotnet', 'golang', 'rust', 'java', 'kotlin', 'swift']);
  assert.ok(cfg.pull.exclude.includes('^migrations'));
});
