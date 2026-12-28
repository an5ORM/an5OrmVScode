import * as path from 'path';
import { execFile } from 'child_process';
import { nodeRuntime, NodeRuntime } from '../node-runtime';
import { providerOf } from './store';

export function normalizeConnectionString(root: string, value: string): string {
  if (providerOf(value) !== 'sqlite') return value;
  let target = value.trim();
  if (/^(?:data\s*source|datasource)\s*=/i.test(target) || (!/^[a-z]+:/i.test(target) && target.includes(';'))) {
    for (const rawPart of target.split(';')) {
      const part = rawPart.trim();
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) continue;
      const key = part.slice(0, eqIdx).trim().toLowerCase().replace(/\s+/g, '');
      if (key === 'datasource') {
        target = part.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        break;
      }
    }
  }
  if (/^(?:sqlite|file):/i.test(target)) {
    const qIdx = target.indexOf('?');
    if (qIdx !== -1) target = target.slice(0, qIdx);
  }
  const file = target
    .replace(/^(?:sqlite|file):\/\/\//i, '/')
    .replace(/^(?:sqlite|file):\/\//i, '')
    .replace(/^(?:sqlite|file):/i, '');
  if (file === ':memory:') return ':memory:';
  return `sqlite:${path.resolve(root, file)}`;
}
export function sanitizeStderr(stderr: string | undefined): string {
  const detail = (stderr || '').trim();
  if (!detail) return '';
  return detail
    .replace(/(:\/\/[^@/\s]*:)[^\s/]*@/g, '$1••••••••@')
    .replace(/((?:password|pwd|privateKey|apiKey|token|accessToken|refreshToken|clientSecret|authToken|secret)=)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;&\s]*)/gi, '$1••••••••')
    .replace(/(Bearer\s+)\S+/gi, '$1••••••••');
}

export async function testConnection(root: string, connectionString: string, runtime: NodeRuntime = nodeRuntime()): Promise<{ latencyMs: number; provider: string }> {
  const value = normalizeConnectionString(root, connectionString);
  return new Promise((resolve, reject) => {
    execFile(runtime.command, [path.join(__dirname, 'probe.js')], {
      cwd: root, env: { ...process.env, ...runtime.env, DATABASE_URL: value }, timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        const safeDetail = sanitizeStderr(stderr);
        const msg = safeDetail
          ? `Connection failed: ${safeDetail}`
          : 'Connection failed. Check Node/adapter installation, the address, credentials, database and network access.';
        reject(new Error(msg));
        return;
      }
      try {
        const result = JSON.parse(stdout);
        if (typeof result.latencyMs !== 'number' || typeof result.provider !== 'string') throw new Error();
        resolve(result);
      } catch { reject(new Error('The connection probe did not return a valid result.')); }
    });
  });
}

export interface ExplorerRequest {
  action: 'tables' | 'rows' | 'seed' | 'vector';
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
}

export async function runExplorer(
  root: string,
  connectionString: string,
  request: ExplorerRequest,
  runtime: NodeRuntime = nodeRuntime(),
): Promise<Record<string, unknown>> {
  const value = normalizeConnectionString(root, connectionString);
  return new Promise((resolve, reject) => {
    execFile(runtime.command, [path.join(__dirname, 'probe.js')], {
      cwd: root,
      env: { ...process.env, ...runtime.env, DATABASE_URL: value, AN5_EXPLORER_REQ: JSON.stringify(request) },
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        const safeDetail = sanitizeStderr(stderr);
        reject(new Error(safeDetail || 'Explorer query failed.'));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error('Explorer did not return valid JSON.'));
      }
    });
  });
}
