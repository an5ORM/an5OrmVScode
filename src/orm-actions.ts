/**
 * Shared metadata for AN5 ORM CLI actions exposed in the VS Code UI
 * (Command Palette, Status Bar QuickPick, Project Actions sidebar, and
 * Workspace Tooling webview).
 */
export interface OrmActionSpec {
  id: string;
  command: string;
  commandTitle: string;
  menuLabel: string;
  menuDescription: string;
  sidebarLabel: string;
  icon: string;
  script: string;
  args: readonly string[];
  requiresSchema: boolean;
  confirm?: {
    buttonLabel: string;
    description: string;
  };
}

export const ORM_ACTIONS: readonly OrmActionSpec[] = [
  {
    id: 'generate',
    command: 'an5.generate',
    commandTitle: 'AN5: Generate Client Code',
    menuLabel: '$(gear) Generate Client Code',
    menuDescription: 'Run npm run generate / an5 generate',
    sidebarLabel: 'Generate client',
    icon: 'gear',
    script: 'generate',
    args: [],
    requiresSchema: true,
  },
  {
    id: 'pushPreview',
    command: 'an5.pushPreview',
    commandTitle: 'AN5: Preview Database Schema Push',
    menuLabel: '$(eye) Preview Schema Push',
    menuDescription: 'Run npm run db:push -- --dry-run (dry-run)',
    sidebarLabel: 'Preview push',
    icon: 'eye',
    script: 'db:push',
    args: ['--dry-run'],
    requiresSchema: true,
  },
  {
    id: 'push',
    command: 'an5.push',
    commandTitle: 'AN5: Push Database Schema',
    menuLabel: '$(cloud-upload) Push Database Schema',
    menuDescription: 'Run npm run db:push / an5 push',
    sidebarLabel: 'Push schema',
    icon: 'cloud-upload',
    script: 'db:push',
    args: [],
    requiresSchema: true,
    confirm: {
      buttonLabel: 'Push schema',
      description: 'This can change database tables and columns.',
    },
  },
  {
    id: 'pull',
    command: 'an5.pull',
    commandTitle: 'AN5: Pull Database Schema',
    menuLabel: '$(cloud-download) Pull Database Schema',
    menuDescription: 'Run npm run db:pull / an5 pull',
    sidebarLabel: 'Pull schema',
    icon: 'cloud-download',
    script: 'db:pull',
    args: [],
    requiresSchema: false,
    confirm: {
      buttonLabel: 'Pull schema',
      description: 'This can overwrite schema files.',
    },
  },
  {
    id: 'migrateStatus',
    command: 'an5.migrateStatus',
    commandTitle: 'AN5: Check Migration Status',
    menuLabel: '$(list-ordered) Check Migration Status',
    menuDescription: 'Run npm run db:migrate:status',
    sidebarLabel: 'Migration status',
    icon: 'list-ordered',
    script: 'db:migrate:status',
    args: [],
    requiresSchema: false,
  },
  {
    id: 'migrateDiff',
    command: 'an5.migrateDiff',
    commandTitle: 'AN5: Diff Schema vs Database',
    menuLabel: '$(diff) Diff Schema vs Database',
    menuDescription: 'Run npm run db:migrate:diff',
    sidebarLabel: 'Diff schema',
    icon: 'diff',
    script: 'db:migrate:diff',
    args: [],
    requiresSchema: true,
  },
  {
    id: 'migrateGenerate',
    command: 'an5.migrateGenerate',
    commandTitle: 'AN5: Generate Migration',
    menuLabel: '$(file-add) Generate Migration',
    menuDescription: 'Run npm run db:migrate:generate',
    sidebarLabel: 'Generate migration',
    icon: 'file-add',
    script: 'db:migrate:generate',
    args: [],
    requiresSchema: true,
  },
  {
    id: 'migrateApplyPreview',
    command: 'an5.migrateApplyPreview',
    commandTitle: 'AN5: Preview Pending Migrations',
    menuLabel: '$(eye) Preview Pending Migrations',
    menuDescription: 'Run npm run db:migrate:apply -- --preview (dry-run)',
    sidebarLabel: 'Preview apply',
    icon: 'eye',
    script: 'db:migrate:apply',
    args: ['--preview'],
    requiresSchema: false,
  },
  {
    id: 'migrateApply',
    command: 'an5.migrateApply',
    commandTitle: 'AN5: Apply Pending Migrations',
    menuLabel: '$(play) Apply Pending Migrations',
    menuDescription: 'Execute pending SQL migrations against the database',
    sidebarLabel: 'Apply migrations',
    icon: 'play',
    script: 'db:migrate:apply',
    args: ['--yes'],
    requiresSchema: false,
    confirm: {
      buttonLabel: 'Apply migrations',
      description: 'This will execute pending SQL migrations against the database.',
    },
  },
  {
    id: 'migrateRollbackPreview',
    command: 'an5.migrateRollbackPreview',
    commandTitle: 'AN5: Preview Migration Rollback',
    menuLabel: '$(eye) Preview Migration Rollback',
    menuDescription: 'Run npm run db:migrate:rollback -- --preview (dry-run)',
    sidebarLabel: 'Preview rollback',
    icon: 'eye',
    script: 'db:migrate:rollback',
    args: ['--preview'],
    requiresSchema: false,
  },
  {
    id: 'migrateRollback',
    command: 'an5.migrateRollback',
    commandTitle: 'AN5: Roll Back Latest Migration',
    menuLabel: '$(debug-step-back) Roll Back Latest Migration',
    menuDescription: 'Roll back the latest applied SQL migration',
    sidebarLabel: 'Roll back migration',
    icon: 'debug-step-back',
    script: 'db:migrate:rollback',
    args: ['--yes'],
    requiresSchema: false,
    confirm: {
      buttonLabel: 'Roll back migration',
      description: 'This will roll back the latest applied migration in the database.',
    },
  },
  {
    id: 'seed',
    command: 'an5.seed',
    commandTitle: 'AN5: Seed Database',
    menuLabel: '$(database) Seed Database',
    menuDescription: 'Run npm run db:seed / an5 db:seed',
    sidebarLabel: 'Seed database',
    icon: 'database',
    script: 'db:seed',
    args: [],
    requiresSchema: false,
    confirm: {
      buttonLabel: 'Seed database',
      description: 'This will run the project seed script against the database.',
    },
  },
  {
    id: 'cleanupPreview',
    command: 'an5.cleanupPreview',
    commandTitle: 'AN5: Preview Database Cleanup',
    menuLabel: '$(eye) Preview Database Cleanup',
    menuDescription: 'Run npm run db:cleanup -- --preview (dry-run)',
    sidebarLabel: 'Preview cleanup',
    icon: 'eye',
    script: 'db:cleanup',
    args: ['--preview'],
    requiresSchema: true,
  },
  {
    id: 'cleanup',
    command: 'an5.cleanup',
    commandTitle: 'AN5: Clean Up Database Schema',
    menuLabel: '$(trash) Clean Up Database Schema',
    menuDescription: 'Drop extra tables and views not in schema',
    sidebarLabel: 'Clean up schema',
    icon: 'trash',
    script: 'db:cleanup',
    args: [],
    requiresSchema: true,
    confirm: {
      buttonLabel: 'Clean up schema',
      description: 'This will drop orphan views, blocking foreign keys, and tables not defined in your .an5 schema.',
    },
  },
  {
    id: 'snapshotList',
    command: 'an5.snapshotList',
    commandTitle: 'AN5: List Database Snapshots',
    menuLabel: '$(history) List Database Snapshots',
    menuDescription: 'Run npm run db:snapshot -- list',
    sidebarLabel: 'List snapshots',
    icon: 'history',
    script: 'db:snapshot',
    args: ['list'],
    requiresSchema: false,
  },
  {
    id: 'snapshotCreate',
    command: 'an5.snapshotCreate',
    commandTitle: 'AN5: Create Database Snapshot',
    menuLabel: '$(archive) Create Database Snapshot',
    menuDescription: 'Save a SQLite .bak or logical .json snapshot in .an5/snapshots/',
    sidebarLabel: 'Create snapshot',
    icon: 'archive',
    script: 'db:snapshot',
    args: ['create'],
    requiresSchema: false,
  },
  {
    id: 'restorePreview',
    command: 'an5.restorePreview',
    commandTitle: 'AN5: Preview Snapshot Restore',
    menuLabel: '$(eye) Preview Snapshot Restore',
    menuDescription: 'Run npm run db:restore -- --preview (dry-run)',
    sidebarLabel: 'Preview restore',
    icon: 'eye',
    script: 'db:restore',
    args: ['--preview'],
    requiresSchema: false,
  },
  {
    id: 'restore',
    command: 'an5.restore',
    commandTitle: 'AN5: Restore Latest Snapshot',
    menuLabel: '$(discard) Restore Latest Snapshot',
    menuDescription: 'Restore the latest SQLite .bak or logical .json/.json.gz backup',
    sidebarLabel: 'Restore snapshot',
    icon: 'discard',
    script: 'db:restore',
    args: ['--yes'],
    requiresSchema: false,
    confirm: {
      buttonLabel: 'Restore snapshot',
      description: 'This will restore the latest snapshot in .an5/snapshots/ (replacing current database data after saving a pre-restore backup).',
    },
  },
];

export const ORM_ACTION_BY_ID: Readonly<Record<string, OrmActionSpec>> = Object.fromEntries(
  ORM_ACTIONS.map((action) => [action.id, action]),
);

export const WEBVIEW_ALLOWED_COMMANDS: Readonly<Record<string, string>> = {
  skills: 'an5.agentSkills.sync',
  skillsAll: 'an5.agentSkills.syncAllIdes',
  config: 'an5.openConfig',
  mcp: 'an5.mcp.install',
  servers: 'workbench.mcp.listServer',
  ...Object.fromEntries(ORM_ACTIONS.map((action) => [action.id, action.command])),
};

export function defaultOrmConfigContent(): string {
  return `/**
 * AN5 ORM Configuration
 */
module.exports = {
  connectionString: process.env.DATABASE_URL,
  schemaDir: 'an5Schema',
  outputs: {
    typescript: {
      outputDir: 'an5Client/typescript',
      metadataFile: 'an5Client/typescript/an5Metadata.ts',
    },
    python: {
      metadataFile: 'an5Client/python/an5_metadata.py',
    },
    dotnet: {
      outputDir: 'an5Client/dotnet',
    },
    golang: { outputDir: 'an5Client/golang' },
    rust: { outputDir: 'an5Client/rust' },
    java: { outputDir: 'an5Client/java' },
    kotlin: { outputDir: 'an5Client/kotlin' },
    swift: { outputDir: 'an5Client/swift' },
  },
  pull: {
    exclude: ['^__', '^sys\\\\.', '^migrations'],
    preserveRelations: true,
  },
  generation: {
    generateMetadata: true,
  },
};
`;
}
