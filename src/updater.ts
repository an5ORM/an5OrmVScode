import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const UPDATE_REPO = 'an5ORM/an5OrmVScode';
const MAX_REDIRECTS = 5;
const ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

interface ReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  assets?: ReleaseAsset[];
}

export function cmpSemver(a: string, b: string): number {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

export function isAllowedUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  return ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
}

export function parseSha256Sum(sumsText: string, filename: string): string | null {
  const target = path.basename(filename);
  for (const raw of sumsText.split(/\r?\n/)) {
    const match = raw.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const entryName = match[2].trim();
    if (entryName === filename || entryName === target) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

async function fetchWithAllowedRedirects(url: string, init?: RequestInit): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedUrl(current)) {
      throw new Error(`Refusing disallowed URL: ${current}`);
    }
    const res = await fetch(current, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`Redirect response (HTTP ${res.status}) missing Location header`);
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, current).toString();
      } catch {
        throw new Error('Redirect response contained an invalid Location URL');
      }
      if (!isAllowedUrl(nextUrl)) {
        throw new Error(`Refusing redirect to disallowed host: ${nextUrl}`);
      }
      current = nextUrl;
      continue;
    }
    return res;
  }
  throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
}

export async function checkForExtensionUpdate(
  context: vscode.ExtensionContext,
  silent: boolean
): Promise<void> {
  try {
    const current = String(context.extension.packageJSON?.version || '0.0.0');
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `an5-orm-vscode-updater/${current}`,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rel = (await res.json()) as GitHubRelease;
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    if (!latest || cmpSemver(latest, current) <= 0) {
      if (!silent) {
        vscode.window.showInformationMessage(`AN5 ORM extension is up to date (v${current}).`);
      }
      return;
    }

    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const vsix = assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.endsWith('.vsix') &&
        typeof a.browser_download_url === 'string' &&
        isAllowedUrl(a.browser_download_url)
    );
    const sums = assets.find(
      (a) =>
        a.name === 'SHA256SUMS.txt' &&
        typeof a.browser_download_url === 'string' &&
        isAllowedUrl(a.browser_download_url)
    );
    const htmlUrl =
      typeof rel.html_url === 'string' && isAllowedUrl(rel.html_url) ? rel.html_url : undefined;

    const buttons: string[] = [];
    if (vsix) buttons.push('Install Update');
    if (htmlUrl) buttons.push('Open Release');
    const choice = await vscode.window.showInformationMessage(
      `AN5 ORM update available: v${current} → v${latest}`,
      ...buttons
    );

    if (choice === 'Open Release' && htmlUrl) {
      await vscode.env.openExternal(vscode.Uri.parse(htmlUrl));
      return;
    }
    if (choice !== 'Install Update' || !vsix || !vsix.name || !vsix.browser_download_url) {
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Updating AN5 ORM to v${latest}...`,
      },
      async () => {
        const vsixRes = await fetchWithAllowedRedirects(vsix.browser_download_url!);
        if (!vsixRes.ok) throw new Error(`Download failed (HTTP ${vsixRes.status})`);
        const buf = Buffer.from(await vsixRes.arrayBuffer());
        if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
          throw new Error('Downloaded file is not a valid VSIX archive');
        }

        let verified = false;
        if (sums?.browser_download_url) {
          const sumsRes = await fetchWithAllowedRedirects(sums.browser_download_url);
          if (!sumsRes.ok) throw new Error(`Failed to fetch SHA256SUMS.txt (HTTP ${sumsRes.status})`);
          const sumsText = await sumsRes.text();
          const expected = parseSha256Sum(sumsText, vsix.name!);
          if (!expected) {
            throw new Error(`Checksum for ${vsix.name} not found in SHA256SUMS.txt`);
          }
          const actual = crypto.createHash('sha256').update(buf).digest('hex');
          if (actual !== expected) {
            throw new Error('SHA-256 verification failed');
          }
          verified = true;
        }

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-update-'));
        try {
          const dest = path.join(tmpDir, path.basename(vsix.name!));
          fs.writeFileSync(dest, buf);
          await vscode.commands.executeCommand(
            'workbench.extensions.installExtension',
            vscode.Uri.file(dest)
          );
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }

        const msg = verified
          ? `AN5 ORM v${latest} installed (SHA-256 verified). Reload window to activate.`
          : `AN5 ORM v${latest} installed. Reload window to activate.`;
        const reload = await vscode.window.showInformationMessage(msg, 'Reload Window');
        if (reload === 'Reload Window') {
          await vscode.commands.executeCommand('workbench.action.reloadWindow');
        }
      }
    );
  } catch (err) {
    if (!silent) {
      const detail = err instanceof Error ? err.message : String(err);
      vscode.window.showWarningMessage(`AN5 ORM update check failed: ${detail}`);
    }
  }
}
