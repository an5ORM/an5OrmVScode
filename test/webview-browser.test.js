const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const chrome = process.env.AN5_TEST_CHROME || '/usr/bin/google-chrome';

function runChromeDomDump(chromePath, fileUrl, baseDir) {
  let lastResult;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = spawnSync(
      chromePath,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-extensions',
        '--metrics-recording-only',
        '--mute-audio',
        '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider',
        '--allow-file-access-from-files',
        `--user-data-dir=${path.join(baseDir, `chrome-${attempt}`)}`,
        '--window-size=420,1000',
        '--virtual-time-budget=1500',
        '--dump-dom',
        fileUrl,
      ],
      { encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024 }
    );
    lastResult = result;
    const stdout = result.stdout || '';
    if (/data-test-result="passed"/.test(stdout) || /data-test-result="failed:/.test(stdout)) {
      return result;
    }
  }
  return lastResult;
}

test('connection webview handles edits, XSS names, busy state and narrow layouts in Chromium', { skip: !fs.existsSync(chrome) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-webview-browser-'));
  try {
    const media = path.resolve(__dirname, '../media');
    for (const name of ['connections.js', 'connections.css']) fs.copyFileSync(path.join(media, name), path.join(dir, name));
    const fixture = { type: 'state', workspace: 'Test project', root: '/tmp/project', trusted: true, busy: false, profiles: [{ id: 'p1', name: '<img src=x onerror="window.injected=true">', provider: 'sqlite' }], activeId: 'p1' };
    const stub = `window.sent=[];window.fixture=${JSON.stringify(fixture)};window.acquireVsCodeApi=()=>({postMessage:m=>{window.sent.push(m);if(m.type==='ready')setTimeout(()=>window.dispatchEvent(new MessageEvent('message',{data:window.fixture})),10)}});`;
    const assertions = `setTimeout(()=>{try {
      const check=(value,message)=>{if(!value)throw Error(message)};
      check(document.querySelector('.profile-name').textContent.includes('<img'), 'Names must be text');
      check(!document.querySelector('#profiles img')&&!window.injected, 'Names must not inject HTML');
      document.querySelectorAll('.profile-actions button')[2].click();
      check(document.getElementById('name').value===window.fixture.profiles[0].name, 'Edit must load metadata');
      check(document.getElementById('connectionString').value==='', 'Edit must not reveal saved secrets');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,configureMode:true}}));
      check(document.getElementById('pageTitle').textContent==='Configure connection', 'Configure must open its own screen');
      check(getComputedStyle(document.getElementById('projectSettings')).display==='none', 'Configure screen must hide project tooling');
      check(document.getElementById('formTitle').textContent==='Configure Test project connection', 'Configure entry must switch form mode in the same project');
      check(document.getElementById('name').value==='Test project · PostgreSQL', 'Configure entry must start a fresh draft');
      document.getElementById('name').value='Draft to preserve';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,configureMode:true,busy:true}}));
      check(document.getElementById('name').value==='Draft to preserve', 'State refresh must preserve the current draft');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,configureMode:false}}));
      check(document.getElementById('pageTitle').textContent==='Workspace Tooling', 'Tooling must open the overview');
      check(getComputedStyle(document.getElementById('connectionEditor')).display==='none', 'Tooling overview must hide the connection editor');
      check(document.getElementById('formTitle').textContent==='New connection', 'Workspace Tooling must leave configure mode');
      check(document.getElementById('name').value==='', 'Mode change must clear the previous draft');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,configureMode:true}}));
      window.dispatchEvent(new MessageEvent('message',{data:{type:'focusConnection'}}));
      check(document.activeElement.id==='name', 'Configure entry must focus the connection form');
      window.dispatchEvent(new MessageEvent('message',{data:window.fixture}));
      document.querySelectorAll('.profile-actions button')[2].click();
      document.getElementById('name').value='Renamed';
      document.getElementById('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
      const save=window.sent.find(m=>m.type==='save');check(save.id==='p1'&&save.name==='Renamed'&&save.connectionString==='', 'Blank edit must keep stored credentials');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,busy:true}}));
      check([...document.querySelectorAll('button')].every(b=>b.disabled), 'Busy operations must disable buttons');
      check(document.documentElement.scrollWidth<=window.innerWidth+1, 'Narrow layout must not overflow');
      document.getElementById('name').value='Old workspace draft';
      document.getElementById('connectionString').value='Draft credential';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[],busy:false}}));
      check(document.getElementById('name').value===''&&document.getElementById('connectionString').value==='', 'Workspace switch must clear credential drafts');
      const project={id:'project',name:'Project connection',provider:'sqlite',project:true,source:'.env'};
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[project],activeId:'project',busy:false}}));
      check(document.querySelector('.active-badge')&&document.getElementById('active').textContent==='Project connection', 'Discovered project connection must be active by default');
      const labels=[...document.querySelectorAll('.profile-actions button')].map(b=>b.textContent);
      check(labels.includes('Open source')&&labels.includes('Edit')&&!labels.includes('Delete'), 'Project sources have Edit and Open source but not Delete');
      const editBtn = [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit');
      editBtn.click();
      check(document.getElementById('name').value==='Project connection', 'Project edit must load name');
      check(document.querySelector('input[name="target"]:checked').value==='env', 'Project edit must select env target');
      check(document.querySelector('.target-card.active input').value==='env', 'Active card styling must match selected target');
      check(document.querySelector('img.brand').naturalWidth>0, 'Shared AN5 logo must load');
      document.getElementById('add').click();
      document.getElementById('sqlitePreset').click();
      document.getElementById('name').value='Local SQLite';
      document.getElementById('fSqlitePath').value='./local.db';
      document.getElementById('fSqlitePath').dispatchEvent(new Event('input',{bubbles:true}));
      document.getElementById('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
      check(window.sent.filter(m=>m.type==='save').at(-1).connectionString==='sqlite:./local.db', 'SQLite builder must submit selected file');
      document.getElementById('tabRaw').click();
      document.getElementById('connectionString').value='googlesheets://sheet;apiKey=private-api;accessToken=private-access';
      document.getElementById('connectionString').dispatchEvent(new Event('input',{bubbles:true}));
      check(!document.getElementById('previewUri').textContent.includes('private-'), 'URI preview must mask Google credentials');
      document.getElementById('tabBuilder').click();
      check(!document.getElementById('rawSection').classList.contains('hidden'), 'Unsupported raw options must remain intact');
      document.getElementById('add').click();
      document.querySelector('[data-provider="googlesheets"]').click();
      document.getElementById('tabRaw').click();
      document.getElementById('tabBuilder').click();
      check(!document.getElementById('builderSection').classList.contains('hidden'), 'Empty Sheets builder must round-trip through raw mode');
      document.getElementById('fSpreadsheetId').value='sheet-fixture';
      document.getElementById('fClientEmail').value='fixture@example.com';
      document.getElementById('fPrivateKey').value='line one\\nline two;=key';
      document.getElementById('fApiKey').value='api;=fixture';
      document.getElementById('fPrivateKey').dispatchEvent(new Event('input',{bubbles:true}));
      const expectedSheetsKey=document.getElementById('fPrivateKey').value;
      const sheetsUri=document.getElementById('connectionString').value;
      document.getElementById('tabRaw').click();
      document.getElementById('tabBuilder').click();
      check(!document.getElementById('builderSection').classList.contains('hidden'), 'Supported Sheets options must return to the builder');
      check(document.getElementById('fPrivateKey').value===expectedSheetsKey&&document.getElementById('fApiKey').value==='api;=fixture', 'Sheets credentials must survive tab changes');
      check(document.getElementById('connectionString').value===sheetsUri, 'Tab changes must preserve the Sheets URI');
      document.getElementById('googleSignIn').click();
      check(document.getElementById('googleSetup').open, 'Missing OAuth config must open setup');
      document.getElementById('googleClientId').value='fixture.apps.googleusercontent.com';
      document.getElementById('googleClientSecret').value='fixture-secret';
      document.getElementById('googleSaveClient').click();
      check(window.sent.some(m=>m.type==='googleSaveClient'&&m.clientId==='fixture.apps.googleusercontent.com'), 'OAuth setup must send application configuration');
      window.dispatchEvent(new MessageEvent('message',{data:{type:'googleConfigured'}}));
      check(document.getElementById('googleClientSecret').value==='', 'OAuth secret must clear after successful configuration');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',googleConfigured:true,busy:false}}));
      document.getElementById('googleSignIn').click();
      check(window.sent.some(m=>m.type==='googleSignIn'&&m.root==='/other/workspace'), 'Google sign-in must use the selected project');
      const pgUri='postgresql://alice:secret@db.example.com:5433/appdb?sslmode=require';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'pg1',name:'Prod PG',provider:'postgres',connectionString:pgUri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('builderSection').classList.contains('hidden'), 'Edit with connectionString must open Visual Builder');
      check(document.getElementById('connectionString').value===pgUri, 'Edit must load connectionString URL');
      check(document.getElementById('fHost').value==='db.example.com'&&document.getElementById('fPort').value==='5433'&&document.getElementById('fDatabase').value==='appdb'&&document.getElementById('fUser').value==='alice'&&document.getElementById('fPassword').value==='secret'&&document.getElementById('fSsl').value==='require', 'Edit must populate Visual Builder fields');
      const mysql2Uri='mysql2://alice:secret@mysql.example.com:3307/appdb';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'my2',name:'App MySQL2',provider:'mysql',connectionString:mysql2Uri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('builderSection').classList.contains('hidden'), 'Edit with mysql2 URI must open Visual Builder');
      check(document.getElementById('fHost').value==='mysql.example.com'&&document.getElementById('fPort').value==='3307'&&document.getElementById('fDatabase').value==='appdb'&&document.getElementById('fUser').value==='alice'&&document.getElementById('fPassword').value==='secret', 'Edit must populate MySQL2 fields');
      const mssqlUri='sqlserver://localhost:1433;database=mydb;user=sa;password=secret;trustServerCertificate=true;encrypt=false';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'ms1',name:'Local MSSQL',provider:'mssql',connectionString:mssqlUri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('builderSection').classList.contains('hidden'), 'Edit with semicolon sqlserver URI must open Visual Builder');
      check(document.getElementById('fHost').value==='localhost'&&document.getElementById('fPort').value==='1433'&&document.getElementById('fDatabase').value==='mydb'&&document.getElementById('fUser').value==='sa'&&document.getElementById('fPassword').value==='secret'&&document.getElementById('fTrustServerCertificate').checked&&!document.getElementById('fEncrypt').checked, 'Edit must populate MSSQL semicolon fields');
      const qdrantUri='qdrant:https://cloud.qdrant.io:6333?collection=docs&timeoutMs=5000&apiKey=qsecret';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'qd1',name:'Qdrant Cloud',provider:'qdrant',connectionString:qdrantUri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('builderSection').classList.contains('hidden'), 'Edit with qdrant URI must open Visual Builder');
      check(document.getElementById('fVectorHost').value==='cloud.qdrant.io'&&document.getElementById('fVectorPort').value==='6333'&&document.getElementById('fVectorHttps').checked&&document.getElementById('fVectorCollection').value==='docs'&&document.getElementById('fVectorExtra').value==='5000'&&document.getElementById('fVectorToken').value==='qsecret', 'Edit must populate vector DB fields');
      check(!document.getElementById('previewUri').textContent.includes('qsecret'), 'Vector URI preview must mask API key');
      document.getElementById('add').click();
      document.querySelector('[data-provider="nbase"]').click();
      document.getElementById('fVectorCollection').value='docs';
      document.getElementById('fVectorExtra').value='hnsw';
      document.getElementById('fVectorToken').value='nbsecret';
      document.getElementById('fVectorToken').dispatchEvent(new Event('input',{bubbles:true}));
      check(document.getElementById('connectionString').value==='nbase://localhost:1307?collection=docs&method=hnsw&token=nbsecret', 'NBase builder must serialize collection, method, and token');
      check(!document.getElementById('previewUri').textContent.includes('nbsecret')&&document.getElementById('previewUri').textContent.includes('collection=docs'), 'NBase URI preview must keep collection while masking token');
      document.getElementById('tabRaw').click();
      document.getElementById('tabBuilder').click();
      check(!document.getElementById('builderSection').classList.contains('hidden')&&document.getElementById('fVectorCollection').value==='docs'&&document.getElementById('fVectorExtra').value==='hnsw'&&document.getElementById('fVectorToken').value==='nbsecret', 'NBase builder must round-trip collection, method, and token through raw mode');
      const nbaseHttpsUri='nbase:https://vec.example.com:1307?collection=knowledge&method=clustered&apiKey=nb-api-key';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'nb1',name:'NBase Cloud',provider:'nbase',connectionString:nbaseHttpsUri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('builderSection').classList.contains('hidden')&&document.getElementById('fVectorHost').value==='vec.example.com'&&document.getElementById('fVectorPort').value==='1307'&&document.getElementById('fVectorHttps').checked&&document.getElementById('fVectorCollection').value==='knowledge'&&document.getElementById('fVectorExtra').value==='clustered'&&document.getElementById('fVectorToken').value==='nb-api-key', 'Edit must populate NBase HTTPS, collection, method, and apiKey fields');
      check(!document.getElementById('previewUri').textContent.includes('nb-api-key'), 'NBase URI preview must mask apiKey');
      const nbaseNsUri='nbase://localhost:1307?namespace=ns_docs&apiKey=ns-key';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'nb2',name:'NBase Namespace',provider:'nbase',connectionString:nbaseNsUri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('builderSection').classList.contains('hidden')&&document.getElementById('fVectorCollection').value==='ns_docs'&&document.getElementById('fVectorToken').value==='ns-key', 'Edit must populate NBase namespace and apiKey fields');
      const nbaseAdvancedUri='nbase://localhost:1307?collection=docs&timeoutMs=5000';
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',profiles:[{id:'nb3',name:'NBase Advanced',provider:'nbase',connectionString:nbaseAdvancedUri}],busy:false}}));
      [...document.querySelectorAll('.profile-actions button')].find(b=>b.textContent==='Edit').click();
      check(!document.getElementById('rawSection').classList.contains('hidden'), 'NBase URIs with unrepresented options like timeoutMs must remain in raw mode');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,root:'/other/workspace',configureMode:false,models:[{name:'Document',tableName:'documents',hasVector:true,fields:[{name:'embedding',sqlType:'Vector(4)'}]}],busy:false}}));
      check(document.getElementById('explorerModel').value==='documents', 'Explorer must select loaded schema model');
      window.dispatchEvent(new MessageEvent('message',{data:{type:'explorerResult',action:'rows',table:'documents',latencyMs:4,rows:[{id:1,title:'<img src=x onerror="window.explorerInjected=true">',embedding:[0.25,0.5,0.75,1]}]}}));
      check(!document.getElementById('explorerResults').classList.contains('hidden')&&!document.querySelector('#explorerResults img')&&!window.explorerInjected, 'Explorer rows must render safely as text');
      check([...document.getElementById('explorerVectorMode').options].some(o=>o.value==='row:0'), 'Explorer must detect row vector arrays');
      document.getElementById('explorerVectorMode').value='row:0';
      document.getElementById('explorerVectorSearch').click();
      const vecMsg=window.sent.filter(m=>m.type==='explorer'&&m.action==='vector').at(-1);
      check(vecMsg&&vecMsg.table==='documents'&&JSON.stringify(vecMsg.vector)==='[0.25,0.5,0.75,1]', 'Explorer vector search must send selected row vector');
      document.getElementById('explorerVectorMode').value='text';
      document.getElementById('explorerVectorMode').dispatchEvent(new Event('change'));
      document.getElementById('explorerVectorText').value='neural search';
      document.getElementById('explorerRerank').checked=true;
      document.getElementById('explorerVectorSearch').click();
      const bm25Msg=window.sent.filter(m=>m.type==='explorer'&&m.action==='vector').at(-1);
      check(bm25Msg&&bm25Msg.vector===undefined&&bm25Msg.text==='neural search'&&bm25Msg.rerank===true&&bm25Msg.includeText===true, 'Explorer text mode must send BM25 parameters without dense vector');
      document.getElementById('explorerVectorMode').value='hybrid';
      document.getElementById('explorerVectorMode').dispatchEvent(new Event('change'));
      document.getElementById('explorerVector').value='[0.1, 0.9]';
      document.getElementById('explorerAlpha').value='0.75';
      document.getElementById('explorerVectorSearch').click();
      const hybridMsg=window.sent.filter(m=>m.type==='explorer'&&m.action==='vector').at(-1);
      check(hybridMsg&&JSON.stringify(hybridMsg.vector)==='[0.1,0.9]'&&hybridMsg.text==='neural search'&&hybridMsg.alpha===0.75&&hybridMsg.rerank===true, 'Explorer hybrid mode must send vector, text, alpha, and rerank');
      check(document.getElementById('tabBuilder').getAttribute('role')==='tab'&&document.getElementById('tabBuilder').getAttribute('aria-selected')==='true', 'Builder sub-tab must expose tab ARIA state');
      check(getComputedStyle(document.getElementById('workspaceTabs')).display!=='none', 'Overview must show workspace tabs');
      check(document.getElementById('tabCount').textContent===String(document.getElementById('count').textContent), 'Connections tab badge must match profile count');
      const tabChecks=[
        ['wsTabExplorer','explorer','explorerSection'],
        ['wsTabActions','actions','actionsSection'],
        ['wsTabSettings','settings','projectSettings'],
        ['wsTabMcp','mcp','mcpSection'],
        ['wsTabConnections','connections','panelConnections']
      ];
      for(const [btnId,tabName,panelId] of tabChecks){
        document.getElementById(btnId).click();
        check(document.body.dataset.wsTab===tabName, 'Clicking tab must switch active workspace tab to '+tabName);
        check(document.getElementById(btnId).getAttribute('aria-selected')==='true', 'Active tab must set aria-selected=true for '+tabName);
        check(getComputedStyle(document.getElementById(panelId)).display!=='none', 'Active panel must be visible for '+tabName);
        check(document.documentElement.scrollWidth<=window.innerWidth+1, 'Narrow layout must not overflow on tab '+tabName);
      }
      document.getElementById('wsTabActions').click();
      check(document.querySelectorAll('#actionsSection .action-group').length===3, 'Actions tab must organize buttons into 3 groups');
      document.getElementById('wsTabConnections').click();
      document.getElementById('wsTabConnections').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
      check(document.body.dataset.wsTab==='explorer'&&document.activeElement.id==='wsTabExplorer', 'ArrowRight must navigate to next workspace tab');
      window.dispatchEvent(new MessageEvent('message',{data:{...window.fixture,configureMode:true,busy:false}}));
      check(getComputedStyle(document.getElementById('workspaceTabs')).display==='none', 'Configure screen must hide workspace tabs');

      document.body.dataset.testResult='passed';
    }catch(e){document.body.dataset.testResult='failed: '+e.message}},200);`;
    let html = fs.readFileSync(path.join(media, 'connections.html'), 'utf8').replaceAll('__CSP__', 'file:').replaceAll('__NONCE__', 'testnonce').replace('__LOGO__', 'file://' + path.resolve(media, '../icons/an5-64x64.svg')).replace('__CSS__', 'connections.css').replace('__SCRIPT__', 'connections.js');
    html = html.replace('<script nonce="testnonce" src=', `<script nonce="testnonce">${stub}</script><script nonce="testnonce" src=`).replace('</body>', `<script nonce="testnonce">${assertions}</script></body>`);
    const file = path.join(dir, 'index.html'); fs.writeFileSync(file, html);
    const result = runChromeDomDump(chrome, `file://${file}`, dir);
    assert.ifError(result.error);
    assert.equal(result.signal, null, `Chrome terminated by signal ${result.signal}: ${result.stderr || ''}`);
    assert.equal(result.status, 0, result.stderr || 'Chrome exited with non-zero status');
    const statusAttr = result.stdout.match(/data-test-result="[^"]+"/)?.[0];
    assert.match(
      result.stdout,
      /data-test-result="passed"/,
      statusAttr || `Browser assertions did not complete (stderr: ${(result.stderr || '').trim().slice(0, 500)})`
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
