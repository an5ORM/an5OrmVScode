const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

function createVscodeMock() {
  const infoMessages = [];
  const warningMessages = [];
  const executedCommands = [];
  const openedExternals = [];
  let infoHandler = async () => undefined;

  const mock = {
    ProgressLocation: { Notification: 15 },
    Uri: {
      parse: (value) => ({ scheme: 'https', toString: () => String(value), raw: value }),
      file: (fsPath) => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` }),
    },
    env: {
      openExternal: async (uri) => {
        openedExternals.push(uri);
        return true;
      },
    },
    window: {
      showInformationMessage: async (message, ...items) => {
        infoMessages.push({ message, items });
        return infoHandler(message, items);
      },
      showWarningMessage: async (message) => {
        warningMessages.push(message);
        return undefined;
      },
      withProgress: async (_options, task) => task(),
    },
    commands: {
      executeCommand: async (command, ...args) => {
        executedCommands.push({ command, args });
        return undefined;
      },
    },
  };

  return {
    mock,
    infoMessages,
    warningMessages,
    executedCommands,
    openedExternals,
    setInfoHandler: (fn) => {
      infoHandler = fn;
    },
    reset: () => {
      infoMessages.length = 0;
      warningMessages.length = 0;
      executedCommands.length = 0;
      openedExternals.length = 0;
      infoHandler = async () => undefined;
    },
  };
}

const vscodeHarness = createVscodeMock();
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeHarness.mock;
  return originalLoad.call(this, request, parent, isMain);
};
const { cmpSemver, isAllowedUrl, parseSha256Sum, checkForExtensionUpdate } = require('../dist/updater');
Module._load = originalLoad;

function makeContext(version = '1.3.13') {
  return { extension: { packageJSON: { version } } };
}

function makeZipBuffer(payload = 'fake-vsix-payload') {
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(payload)]);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function withStubFetch(fn, body) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fn;
  vscodeHarness.reset();
  try {
    await body();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('cmpSemver compares major, minor, patch, v-prefix, equal and older versions', () => {
  assert.equal(cmpSemver('1.3.13', '1.3.13'), 0);
  assert.equal(cmpSemver('v1.3.13', '1.3.13'), 0);
  assert.equal(cmpSemver('2.0.0', '1.9.9'), 1);
  assert.equal(cmpSemver('1.4.0', '1.3.9'), 1);
  assert.equal(cmpSemver('v1.3.14', '1.3.13'), 1);
  assert.equal(cmpSemver('1.3.12', '1.3.13'), -1);
  assert.equal(cmpSemver('1.2.9', '1.3.0'), -1);
  assert.equal(cmpSemver('0.9.9', '1.0.0'), -1);
});

test('isAllowedUrl accepts only HTTPS GitHub release hosts without userinfo', () => {
  assert.equal(isAllowedUrl('https://github.com/an5ORM/an5OrmVScode/releases/tag/v1.3.14'), true);
  assert.equal(isAllowedUrl('https://objects.githubusercontent.com/github-production-release-asset/123'), true);
  assert.equal(isAllowedUrl('https://release-assets.githubusercontent.com/github-production-release-asset/456'), true);
  assert.equal(isAllowedUrl('https://GITHUB.COM/an5ORM/an5OrmVScode'), true);

  assert.equal(isAllowedUrl('http://github.com/an5ORM/an5OrmVScode'), false);
  assert.equal(isAllowedUrl('https://github.com.evil.com/an5ORM/an5OrmVScode'), false);
  assert.equal(isAllowedUrl('https://evil-github.com/an5ORM/an5OrmVScode'), false);
  assert.equal(isAllowedUrl('https://user:pass@github.com/an5ORM/an5OrmVScode'), false);
  assert.equal(isAllowedUrl('https://user@objects.githubusercontent.com/asset'), false);
  assert.equal(isAllowedUrl('https://api.github.com/repos/an5ORM/an5OrmVScode'), false);
  assert.equal(isAllowedUrl('not a url'), false);
});

test('parseSha256Sum matches exact filenames, supports binary marker, and rejects spoofs', () => {
  const validHex = 'A'.repeat(64);
  const lowerHex = 'a'.repeat(64);
  const otherHex = 'b'.repeat(64);

  assert.equal(
    parseSha256Sum(`${validHex}  an5-orm-vscode-1.3.14.vsix\n`, 'an5-orm-vscode-1.3.14.vsix'),
    lowerHex
  );
  assert.equal(
    parseSha256Sum(`${validHex} *an5-orm-vscode-1.3.14.vsix\r\n`, 'an5-orm-vscode-1.3.14.vsix'),
    lowerHex
  );
  assert.equal(
    parseSha256Sum(
      `${otherHex}  evil-an5-orm-vscode-1.3.14.vsix\n${validHex}  an5-orm-vscode-1.3.14.vsix`,
      'an5-orm-vscode-1.3.14.vsix'
    ),
    lowerHex
  );
  // Reject suffix spoof when exact entry is missing
  assert.equal(
    parseSha256Sum(`${otherHex}  evil-an5-orm-vscode-1.3.14.vsix`, 'an5-orm-vscode-1.3.14.vsix'),
    null
  );
  // Reject malformed hashes
  assert.equal(
    parseSha256Sum('not-a-hash  an5-orm-vscode-1.3.14.vsix', 'an5-orm-vscode-1.3.14.vsix'),
    null
  );
  assert.equal(
    parseSha256Sum(`${'a'.repeat(63)}  an5-orm-vscode-1.3.14.vsix`, 'an5-orm-vscode-1.3.14.vsix'),
    null
  );
});

test('checkForExtensionUpdate stays quiet when silent and up to date, notifies when manual', async () => {
  const release = { tag_name: 'v1.3.13', assets: [] };
  await withStubFetch(
    async () => Response.json(release),
    async () => {
      await checkForExtensionUpdate(makeContext('1.3.13'), true);
      assert.equal(vscodeHarness.infoMessages.length, 0);

      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.infoMessages.length, 1);
      assert.match(vscodeHarness.infoMessages[0].message, /up to date/i);
    }
  );
});

test('checkForExtensionUpdate validates rel.html_url before offering or opening external link', async () => {
  const badRelease = {
    tag_name: 'v1.3.14',
    html_url: 'https://github.com.evil.com/release',
    assets: [],
  };
  await withStubFetch(
    async () => Response.json(badRelease),
    async () => {
      vscodeHarness.setInfoHandler(async () => 'Open Release');
      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.infoMessages[0].items.includes('Open Release'), false);
      assert.equal(vscodeHarness.openedExternals.length, 0);
    }
  );

  const goodRelease = {
    tag_name: 'v1.3.14',
    html_url: 'https://github.com/an5ORM/an5OrmVScode/releases/tag/v1.3.14',
    assets: [],
  };
  await withStubFetch(
    async () => Response.json(goodRelease),
    async () => {
      vscodeHarness.setInfoHandler(async () => 'Open Release');
      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.openedExternals.length, 1);
      assert.equal(
        vscodeHarness.openedExternals[0].raw,
        'https://github.com/an5ORM/an5OrmVScode/releases/tag/v1.3.14'
      );
    }
  );
});

test('checkForExtensionUpdate follows allowed redirect, verifies SHA-256, installs and cleans temp dir', async () => {
  const vsixBuf = makeZipBuffer('valid-release');
  const vsixName = 'an5-orm-vscode-1.3.14.vsix';
  const vsixUrl = `https://github.com/an5ORM/an5OrmVScode/releases/download/v1.3.14/${vsixName}`;
  const cdnUrl = 'https://release-assets.githubusercontent.com/assets/12345';
  const sumsUrl = 'https://github.com/an5ORM/an5OrmVScode/releases/download/v1.3.14/SHA256SUMS.txt';
  let capturedDest;

  await withStubFetch(
    async (url, init) => {
      if (String(url).includes('api.github.com')) {
        return Response.json({
          tag_name: 'v1.3.14',
          assets: [
            { name: vsixName, browser_download_url: vsixUrl },
            { name: 'SHA256SUMS.txt', browser_download_url: sumsUrl },
          ],
        });
      }
      assert.equal(init?.redirect, 'manual');
      if (url === vsixUrl) {
        return new Response(null, { status: 302, headers: { location: cdnUrl } });
      }
      if (url === cdnUrl) {
        return new Response(vsixBuf, { status: 200 });
      }
      if (url === sumsUrl) {
        return new Response(`${sha256(vsixBuf)}  ${vsixName}\n`, { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    },
    async () => {
      vscodeHarness.setInfoHandler(async (_msg, items) =>
        items.includes('Install Update') ? 'Install Update' : undefined
      );
      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.warningMessages.length, 0);
      assert.equal(vscodeHarness.executedCommands.length, 1);
      assert.equal(
        vscodeHarness.executedCommands[0].command,
        'workbench.extensions.installExtension'
      );
      capturedDest = vscodeHarness.executedCommands[0].args[0].fsPath;
      assert.match(path.basename(path.dirname(capturedDest)), /^an5-update-/);
      assert.equal(fs.existsSync(path.dirname(capturedDest)), false);
      assert.match(vscodeHarness.infoMessages[1].message, /SHA-256 verified/);
    }
  );
});

test('checkForExtensionUpdate rejects redirect to disallowed host', async () => {
  const vsixName = 'an5-orm-vscode-1.3.14.vsix';
  const vsixUrl = `https://github.com/an5ORM/an5OrmVScode/releases/download/v1.3.14/${vsixName}`;

  await withStubFetch(
    async (url) => {
      if (String(url).includes('api.github.com')) {
        return Response.json({
          tag_name: 'v1.3.14',
          assets: [{ name: vsixName, browser_download_url: vsixUrl }],
        });
      }
      if (url === vsixUrl) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/payload.vsix' },
        });
      }
      throw new Error(`Should not follow disallowed redirect: ${url}`);
    },
    async () => {
      vscodeHarness.setInfoHandler(async () => 'Install Update');
      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.executedCommands.length, 0);
      assert.equal(vscodeHarness.warningMessages.length, 1);
      assert.match(vscodeHarness.warningMessages[0], /disallowed host/i);
    }
  );
});

test('checkForExtensionUpdate rejects checksum mismatch and non-ZIP payloads', async () => {
  const vsixBuf = makeZipBuffer('tampered');
  const vsixName = 'an5-orm-vscode-1.3.14.vsix';
  const vsixUrl = `https://github.com/an5ORM/an5OrmVScode/releases/download/v1.3.14/${vsixName}`;
  const sumsUrl = 'https://github.com/an5ORM/an5OrmVScode/releases/download/v1.3.14/SHA256SUMS.txt';

  await withStubFetch(
    async (url) => {
      if (String(url).includes('api.github.com')) {
        return Response.json({
          tag_name: 'v1.3.14',
          assets: [
            { name: vsixName, browser_download_url: vsixUrl },
            { name: 'SHA256SUMS.txt', browser_download_url: sumsUrl },
          ],
        });
      }
      if (url === vsixUrl) return new Response(vsixBuf, { status: 200 });
      if (url === sumsUrl) return new Response(`${'0'.repeat(64)}  ${vsixName}\n`, { status: 200 });
      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      vscodeHarness.setInfoHandler(async () => 'Install Update');
      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.executedCommands.length, 0);
      assert.equal(vscodeHarness.warningMessages.length, 1);
      assert.match(vscodeHarness.warningMessages[0], /SHA-256 verification failed/);
    }
  );

  await withStubFetch(
    async (url) => {
      if (String(url).includes('api.github.com')) {
        return Response.json({
          tag_name: 'v1.3.14',
          assets: [{ name: vsixName, browser_download_url: vsixUrl }],
        });
      }
      if (url === vsixUrl) return new Response('not-a-zip', { status: 200 });
      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      vscodeHarness.setInfoHandler(async () => 'Install Update');
      await checkForExtensionUpdate(makeContext('1.3.13'), false);
      assert.equal(vscodeHarness.executedCommands.length, 0);
      assert.equal(vscodeHarness.warningMessages.length, 1);
      assert.match(vscodeHarness.warningMessages[0], /not a valid VSIX archive/);
    }
  );
});

test('checkForExtensionUpdate cleans up temp dir even when installExtension fails', async () => {
  const vsixBuf = makeZipBuffer('install-failure');
  const vsixName = 'an5-orm-vscode-1.3.14.vsix';
  const vsixUrl = `https://github.com/an5ORM/an5OrmVScode/releases/download/v1.3.14/${vsixName}`;
  let capturedDir;
  const origExec = vscodeHarness.mock.commands.executeCommand;
  vscodeHarness.mock.commands.executeCommand = async (_cmd, uri) => {
    capturedDir = path.dirname(uri.fsPath);
    throw new Error('install exploded');
  };

  try {
    await withStubFetch(
      async (url) => {
        if (String(url).includes('api.github.com')) {
          return Response.json({
            tag_name: 'v1.3.14',
            assets: [{ name: vsixName, browser_download_url: vsixUrl }],
          });
        }
        return new Response(vsixBuf, { status: 200 });
      },
      async () => {
        vscodeHarness.setInfoHandler(async () => 'Install Update');
        await checkForExtensionUpdate(makeContext('1.3.13'), false);
        assert.ok(capturedDir);
        assert.equal(fs.existsSync(capturedDir), false);
        assert.equal(vscodeHarness.warningMessages.length, 1);
        assert.match(vscodeHarness.warningMessages[0], /install exploded/);
      }
    );
  } finally {
    vscodeHarness.mock.commands.executeCommand = origExec;
  }
});
