(() => {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  let state = { profiles: [] };
  let editing;
  let lastSelection;
  let lastRoot;
  let lastConfigureMode;
  let currentProvider = 'postgres';
  let activeTab = 'builder';
  let draftChanged = false;
  let settingsDirty = false;
  const settingKeys = ['schemaDir', 'typescriptDir', 'typescriptMetadata', 'pythonMetadata', 'dotnetDir', 'golangDir', 'rustDir', 'javaDir', 'kotlinDir', 'swiftDir'];
  const vectorProviders = ['nbase', 'qdrant', 'chroma', 'pinecone', 'weaviate', 'milvus'];
  const wsTabs = ['connections', 'explorer', 'actions', 'settings', 'mcp'];

  function setWorkspaceTab(tab, focusTab = false) {
    const nextTab = wsTabs.includes(tab) ? tab : 'connections';
    document.body.dataset.wsTab = nextTab;
    document.querySelectorAll('#workspaceTabs .ws-tab').forEach(btn => {
      const selected = btn.dataset.wsTab === nextTab;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
      if (selected && focusTab) btn.focus();
    });
    if (nextTab === 'settings') $('projectSettings').open = true;
  }

  const send = (type, data = {}) => vscode.postMessage({ type, root: state.root, ...data });

  const defaultPorts = {
    postgres: '5432',
    mysql: '3306',
    mssql: '1433',
    nbase: '1307',
    qdrant: '6333',
    chroma: '8000',
    pinecone: '',
    weaviate: '8080',
    milvus: '19530'
  };

  const providerNames = {
    postgres: 'PostgreSQL',
    mysql: 'MySQL',
    mssql: 'SQL Server',
    sqlite: 'SQLite',
    googlesheets: 'Google Sheets',
    nbase: 'NBase',
    qdrant: 'Qdrant',
    chroma: 'Chroma',
    pinecone: 'Pinecone',
    weaviate: 'Weaviate',
    milvus: 'Milvus'
  };

  function updateFormAvailability() {
    const sections = {
      sqlFields: ['postgres', 'mysql', 'mssql'].includes(currentProvider),
      sqliteFields: currentProvider === 'sqlite',
      sheetsFields: currentProvider === 'googlesheets',
      vectorFields: vectorProviders.includes(currentProvider)
    };
    Object.entries(sections).forEach(([id, visible]) => $(id).querySelectorAll('input,select').forEach(input => { input.disabled = !!state.busy || activeTab !== 'builder' || !visible; }));
    $('connectionString').disabled = !!state.busy || activeTab !== 'raw';
  }

  function setProvider(provider, skipUriUpdate = false) {
    currentProvider = provider;
    $('name').placeholder = `Development · ${providerNames[provider]}`;
    $('presetToolbar').classList.toggle('hidden', provider === 'googlesheets');
    document.querySelectorAll('.chip').forEach(el => {
      el.classList.toggle('active', el.dataset.provider === provider);
    });

    // Toggle field visibility
    const isSql = ['postgres', 'mysql', 'mssql'].includes(provider);
    const isVector = vectorProviders.includes(provider);
    $('sqlFields').classList.toggle('hidden', !isSql);
    $('sqliteFields').classList.toggle('hidden', provider !== 'sqlite');
    $('sheetsFields').classList.toggle('hidden', provider !== 'googlesheets');
    $('vectorFields').classList.toggle('hidden', !isVector);

    // Toggle provider specific options
    $('postgresOptions').classList.toggle('hidden', provider !== 'postgres');
    $('mssqlOptions').classList.toggle('hidden', provider !== 'mssql');

    // Update port placeholder and value if default
    if (isSql && defaultPorts[provider]) {
      const portInput = $('fPort');
      portInput.placeholder = defaultPorts[provider];
      if (!portInput.value || Object.values(defaultPorts).includes(portInput.value)) {
        portInput.value = defaultPorts[provider];
      }
    }

    if (isVector) {
      const vPort = $('fVectorPort');
      vPort.placeholder = defaultPorts[provider] || '443';
      if (!vPort.value || Object.values(defaultPorts).includes(vPort.value)) {
        vPort.value = defaultPorts[provider];
      }
      const labels = {
        nbase: { col: 'Partition / Collection (Optional)', extra: 'Index Method (hnsw / lsh / knn)', host: 'localhost' },
        qdrant: { col: 'Collection', extra: 'Timeout ms (Optional)', host: 'localhost' },
        chroma: { col: 'Collection', extra: 'Tenant (Optional)', host: 'localhost' },
        pinecone: { col: 'Namespace (Optional)', extra: 'Timeout ms (Optional)', host: 'my-index.svc.region.pinecone.io' },
        weaviate: { col: 'Class Name', extra: 'Tenant (Optional)', host: 'localhost' },
        milvus: { col: 'Collection', extra: 'Database Name (Optional)', host: 'localhost' },
      }[provider];
      if (labels) {
        $('lVectorCollection').textContent = labels.col;
        $('lVectorExtra').textContent = labels.extra;
        $('fVectorHost').placeholder = labels.host;
      }
      if (!skipUriUpdate && provider === 'pinecone' && $('fVectorHost').value === 'localhost') {
        $('fVectorHttps').checked = true;
      }
    }

    updateFormAvailability();
    if (!skipUriUpdate) {
      updateUriFromBuilder();
    }
  }

  function setTab(tab) {
    if (tab === 'builder' && activeTab === 'raw' && $('connectionString').value && !parseUriToBuilder($('connectionString').value)) {
      showError('This connection uses advanced options. Keep it in connection string mode to preserve them.'); return;
    }
    activeTab = tab;
    $('connectionString').required = tab === 'raw' && !editing;
    $('tabBuilder').setAttribute('aria-pressed', String(tab === 'builder'));
    $('tabRaw').setAttribute('aria-pressed', String(tab === 'raw'));
    $('tabBuilder').setAttribute('aria-selected', String(tab === 'builder'));
    $('tabRaw').setAttribute('aria-selected', String(tab === 'raw'));
    $('tabBuilder').classList.toggle('active', tab === 'builder');
    $('tabRaw').classList.toggle('active', tab === 'raw');
    $('builderSection').classList.toggle('hidden', tab !== 'builder');
    $('rawSection').classList.toggle('hidden', tab !== 'raw');
    updateFormAvailability();
  }

  function getRawPassword() {
    return $('fPassword').value;
  }

  function buildUri(mask = false) {
    const host = ($('fHost').value || 'localhost').trim();
    const port = ($('fPort').value || defaultPorts[currentProvider] || '').trim();
    const db = ($('fDatabase').value || '').trim();
    const user = ($('fUser').value || '').trim();
    const rawPass = getRawPassword();
    const pass = mask ? (rawPass ? '••••••••' : '') : encodeURIComponent(rawPass);
    const auth = user ? (pass ? `${encodeURIComponent(user)}:${pass}@` : `${encodeURIComponent(user)}@`) : '';
    const hostPort = port ? `${host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host}:${port}` : host;

    switch (currentProvider) {
      case 'postgres': {
        const ssl = $('fSsl').value;
        const sslQuery = ssl && ssl !== 'disable' ? `?sslmode=${ssl}` : '';
        return `postgresql://${auth}${hostPort}/${encodeURIComponent(db || 'postgres')}${sslQuery}`;
      }
      case 'mysql': {
        return `mysql://${auth}${hostPort}/${encodeURIComponent(db || 'mysql')}`;
      }
      case 'mssql': {
        const tsc = $('fTrustServerCertificate').checked;
        const enc = $('fEncrypt').checked;
        const params = [];
        params.push(`trustServerCertificate=${tsc}`);
        params.push(`encrypt=${enc}`);
        const q = params.length ? `?${params.join('&')}` : '';
        return `sqlserver://${auth}${hostPort}/${encodeURIComponent(db || 'master')}${q}`;
      }
      case 'sqlite': {
        const p = ($('fSqlitePath').value || './dev.sqlite').trim();
        return `sqlite:${p}`;
      }
      case 'googlesheets': {
        const sid = ($('fSpreadsheetId').value || '').trim();
        const email = ($('fClientEmail').value || '').trim();
        const key = mask && $('fPrivateKey').value ? '••••••••' : ($('fPrivateKey').value || '').trim();
        const apiKey = mask && $('fApiKey').value ? '••••••••' : ($('fApiKey').value || '').trim();
        let uri = `googlesheets://${sid}`;
        const parts = [];
        if (email) parts.push(`clientEmail=${encodeURIComponent(email)}`);
        if (key) parts.push(`privateKey=${encodeURIComponent(key)}`);
        if (apiKey) parts.push(`apiKey=${encodeURIComponent(apiKey)}`);
        return parts.length ? `${uri};${parts.join(';')}` : uri;
      }
      case 'nbase':
      case 'qdrant':
      case 'chroma':
      case 'pinecone':
      case 'weaviate':
      case 'milvus': {
        const vHost = ($('fVectorHost').value || 'localhost').trim();
        const vPort = ($('fVectorPort').value || '').trim();
        const vHttps = $('fVectorHttps').checked;
        const vCol = ($('fVectorCollection').value || '').trim();
        const vExtra = ($('fVectorExtra').value || '').trim();
        const rawTok = ($('fVectorToken').value || '').trim();
        const vTok = mask && rawTok ? '••••••••' : rawTok;
        const vHostPort = vPort ? `${vHost.includes(':') && !vHost.startsWith('[') ? '[' + vHost + ']' : vHost}:${vPort}` : vHost;
        const base = vHttps ? `${currentProvider}:https://${vHostPort}` : `${currentProvider}://${vHostPort}`;
        const params = [];
        if (currentProvider === 'nbase') {
          const vColVal = $('fVectorCollection').value.trim();
          if (vColVal) params.push(`collection=${encodeURIComponent(vColVal)}`);
          if (vExtra) params.push(`method=${encodeURIComponent(vExtra)}`);
          if (vTok) params.push(`token=${encodeURIComponent(vTok)}`);
        } else if (currentProvider === 'qdrant') {
          if (vCol) params.push(`collection=${encodeURIComponent(vCol)}`);
          if (vExtra) params.push(`timeoutMs=${encodeURIComponent(vExtra)}`);
          if (vTok) params.push(`apiKey=${encodeURIComponent(vTok)}`);
        } else if (currentProvider === 'chroma') {
          if (vCol) params.push(`collection=${encodeURIComponent(vCol)}`);
          if (vExtra) params.push(`tenant=${encodeURIComponent(vExtra)}`);
          if (vTok) params.push(`token=${encodeURIComponent(vTok)}`);
        } else if (currentProvider === 'pinecone') {
          if (vCol) params.push(`namespace=${encodeURIComponent(vCol)}`);
          if (vExtra) params.push(`timeoutMs=${encodeURIComponent(vExtra)}`);
          if (vTok) params.push(`apiKey=${encodeURIComponent(vTok)}`);
        } else if (currentProvider === 'weaviate') {
          if (vCol) params.push(`className=${encodeURIComponent(vCol)}`);
          if (vExtra) params.push(`tenant=${encodeURIComponent(vExtra)}`);
          if (vTok) params.push(`apiKey=${encodeURIComponent(vTok)}`);
        } else if (currentProvider === 'milvus') {
          if (vCol) params.push(`collection=${encodeURIComponent(vCol)}`);
          if (vExtra) params.push(`dbName=${encodeURIComponent(vExtra)}`);
          if (vTok) params.push(`token=${encodeURIComponent(vTok)}`);
        }
        return params.length ? `${base}?${params.join('&')}` : base;
      }
      default:
        return $('connectionString').value;
    }
  }

  function updateUriFromBuilder() {
    if (editing && !draftChanged) {
      // Editing existing profile, keep blank placeholder
      $('previewUri').textContent = 'Saved credentials preserved';
      return;
    }
    const uri = buildUri(false);
    $('connectionString').value = uri;
    $('previewUri').textContent = buildUri(true);
  }

  function showError(text) {
    $('notice').textContent = text; $('notice').classList.remove('hidden'); $('notice').classList.add('error');
    $('notice').scrollIntoView({ block: 'nearest' });
  }
  function maskUri(value) {
    return value.replace(/(:\/\/[^@/]*:)[^@]*@/g, '$1••••••••@').replace(/((?:password|pwd|privateKey|apiKey|token|accessToken|refreshToken|oauthClientSecret)=)[^;&]*/gi, '$1••••••••');
  }
  function parseUriToBuilder(uri) {
    const cs = uri.trim(); if (!cs) return true;
    try {
      if (/^(?:sqlite:|file:|:memory:$)/i.test(cs)) { setProvider('sqlite', true); $('fSqlitePath').value = cs.replace(/^(?:sqlite|file):(?:\/\/)?/i, ''); return true; }
      if (/^googlesheets:\/\//i.test(cs)) {
        const [spreadsheetId, ...options] = cs.slice('googlesheets://'.length).split(';');
        if (/[?#/]/.test(spreadsheetId)) return false;
        const fields = { clientEmail: 'fClientEmail', privateKey: 'fPrivateKey', apiKey: 'fApiKey' };
        const values = {};
        for (const option of options) {
          const separator = option.indexOf('=');
          if (separator < 1) return false;
          const key = option.slice(0, separator);
          if (!Object.hasOwn(fields, key) || Object.hasOwn(values, key)) return false;
          values[key] = decodeURIComponent(option.slice(separator + 1));
        }
        setProvider('googlesheets', true);
        $('fSpreadsheetId').value = spreadsheetId;
        Object.entries(fields).forEach(([key, id]) => { $(id).value = values[key] || ''; });
        return true;
      }
      const vecMatch = cs.match(/^(nbase|qdrant|chroma|pinecone|weaviate|milvus):(.*)$/i);
      if (vecMatch) {
        const vp = vecMatch[1].toLowerCase();
        let rest = vecMatch[2];
        let isHttps = false;
        if (/^https:\/\//i.test(rest)) { isHttps = true; rest = rest.slice('https://'.length); }
        else if (/^http:\/\//i.test(rest)) { rest = rest.slice('http://'.length); }
        else if (rest.startsWith('//')) { rest = rest.slice(2); }
        const parsed = new URL(`http://${rest}`);
        if (parsed.hash) return false;
        const allowedVec = {
          nbase: ['collection', 'namespace', 'method', 'apiKey', 'token'],
          qdrant: ['collection', 'apiKey', 'timeoutMs'],
          chroma: ['collection', 'tenant', 'token'],
          pinecone: ['namespace', 'apiKey', 'timeoutMs'],
          weaviate: ['className', 'collection', 'tenant', 'apiKey'],
          milvus: ['collection', 'dbName', 'token'],
        }[vp];
        if ([...parsed.searchParams.keys()].some(k => !allowedVec.includes(k))) return false;
        setProvider(vp, true);
        $('fVectorHost').value = parsed.hostname;
        $('fVectorPort').value = parsed.port || (isHttps ? '' : defaultPorts[vp] || '');
        $('fVectorHttps').checked = isHttps;
        $('fVectorCollection').value = parsed.searchParams.get('collection') || parsed.searchParams.get('className') || parsed.searchParams.get('namespace') || '';
        $('fVectorExtra').value = parsed.searchParams.get('method') || parsed.searchParams.get('tenant') || parsed.searchParams.get('dbName') || parsed.searchParams.get('timeoutMs') || '';
        $('fVectorToken').value = parsed.searchParams.get('apiKey') || parsed.searchParams.get('token') || '';
        return true;
      }
      const mssqlSemi = cs.match(/^(?:sqlserver|mssql):\/\/([^;?]+);(.+)$/i);
      if (mssqlSemi) {
        const parsedAuthHost = new URL(`http://${mssqlSemi[1]}`);
        const values = {};
        const allowedKeys = new Set(['database', 'initial catalog', 'user', 'user id', 'uid', 'password', 'pwd', 'trustservercertificate', 'encrypt']);
        for (const part of mssqlSemi[2].split(';')) {
          if (!part.trim()) continue;
          const eq = part.indexOf('=');
          if (eq < 1) return false;
          const k = part.slice(0, eq).trim().toLowerCase();
          if (!allowedKeys.has(k)) return false;
          values[k] = part.slice(eq + 1).trim();
        }
        setProvider('mssql', true);
        $('fHost').value = parsedAuthHost.hostname;
        $('fPort').value = parsedAuthHost.port || defaultPorts.mssql;
        $('fDatabase').value = values.database || values['initial catalog'] || '';
        $('fUser').value = values.user || values['user id'] || values.uid || decodeURIComponent(parsedAuthHost.username);
        $('fPassword').value = values.password || values.pwd || decodeURIComponent(parsedAuthHost.password);
        $('fTrustServerCertificate').checked = (values.trustservercertificate || '').toLowerCase() === 'true';
        $('fEncrypt').checked = (values.encrypt || '').toLowerCase() === 'true';
        return true;
      }
      const url = new URL(cs);
      const provider = { 'postgres:':'postgres', 'postgresql:':'postgres', 'mysql:':'mysql', 'mysql2:':'mysql', 'mariadb:':'mysql', 'sqlserver:':'mssql', 'mssql:':'mssql' }[url.protocol];
      if (!provider || url.hash) return false;
      const allowed = provider === 'postgres' ? ['sslmode'] : provider === 'mssql' ? ['trustServerCertificate', 'encrypt'] : [];
      if ([...url.searchParams.keys()].some(key => !allowed.includes(key))) return false;
      setProvider(provider, true);
      $('fHost').value = url.hostname; $('fPort').value = url.port || defaultPorts[provider];
      $('fDatabase').value = decodeURIComponent(url.pathname.slice(1));
      $('fUser').value = decodeURIComponent(url.username); $('fPassword').value = decodeURIComponent(url.password);
      $('fSsl').value = url.searchParams.get('sslmode') || 'disable';
      if (provider === 'postgres' && !$('fSsl').value) return false;
      if (provider === 'mssql') {
        $('fTrustServerCertificate').checked = url.searchParams.get('trustServerCertificate') === 'true';
        $('fEncrypt').checked = url.searchParams.get('encrypt') === 'true';
      }
      return true;
    } catch { return false; }
  }

  function edit(profile) {
    if (!state.configureMode) setWorkspaceTab('connections');
    document.body.classList.add('editor-open');
    $('form').reset();
    editing = profile?.id; draftChanged = false;
    $('fPassword').type = 'password'; $('togglePassword').textContent = '👁';
    $('fVectorToken').type = 'password'; $('toggleVectorToken').textContent = '👁';
    $('editingHelp').classList.toggle('hidden', !profile);
    $('testBox').classList.add('hidden');
    $('formTitle').textContent = profile
      ? (profile.project ? `Edit ${profile.name}` : 'Edit connection')
      : (state.configureMode ? `Configure ${state.workspace} connection` : 'New connection');

    $('name').value = profile?.name || (state.configureMode ? `${state.workspace} · ${providerNames.postgres}` : '');
    $('connectionString').value = '';
    $('connectionString').required = false;
    $('connectionString').placeholder = profile
      ? 'Leave blank to keep saved credentials'
      : 'postgresql://user:password@host:5432/database';
    $('save').textContent = profile ? 'Save changes' : 'Save connection';

    if (profile?.project) {
      const src = (profile.source || '').toLowerCase();
      const targetVal = src.includes('env') ? 'env' : src.includes('config') ? 'config' : 'env';
      const radio = document.querySelector(`input[name="target"][value="${targetVal}"]`);
      if (radio) radio.checked = true;
    } else if (profile) {
      const radio = document.querySelector('input[name="target"][value="secret"]');
      if (radio) radio.checked = true;
    }
    document.querySelectorAll('.target-card').forEach(card => card.classList.toggle('active', !!card.querySelector('input:checked')));

    if (profile) {
      const p = providerNames[profile.provider] ? profile.provider : 'postgres';
      const cs = typeof profile.connectionString === 'string' ? profile.connectionString.trim() : '';
      if (cs) {
        $('connectionString').value = cs;
        if (parseUriToBuilder(cs)) {
          setTab('builder');
        } else {
          setProvider(p, true);
          setTab('raw');
        }
        $('previewUri').textContent = maskUri(cs);
      } else {
        setProvider(p, true);
        setTab('raw');
        $('previewUri').textContent = 'Saved credentials preserved';
      }
    } else {
      setProvider('postgres', true); setTab('builder');
      $('previewUri').textContent = buildUri(true);
    }
  }

  function button(label, callback) {
    const el = document.createElement('button'); el.className = 'link'; el.textContent = label;
    el.addEventListener('click', callback); return el;
  }

  function render(next) {
    const viewChanged = next.root !== lastRoot || !!next.configureMode !== lastConfigureMode || next.selectedId !== lastSelection;
    state = next;
    document.body.classList.toggle('configure-view', !!next.configureMode);
    $('pageTitle').textContent = next.configureMode ? 'Configure connection' : 'Workspace Tooling';
    $('pageHelp').textContent = next.configureMode ? 'Enter database details, test the connection, and choose where to save it.' : 'Manage project settings, connections, schema, clients and agent tools.';
    if (next.root !== lastRoot) { settingsDirty = false; edit(); lastSelection = undefined; lastRoot = next.root; }
    if (!settingsDirty) settingKeys.forEach(key => { $(key).value = next.settings?.[key] || ''; });
    const modelSel = $('explorerModel');
    if (modelSel) {
      const prev = modelSel.value;
      const seen = new Set();
      modelSel.innerHTML = '<option value="">Select table / model...</option>';
      for (const md of (Array.isArray(next.models) ? next.models : [])) {
        const val = md.tableName || md.name;
        if (!val || seen.has(val)) continue;
        seen.add(val);
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = md.hasVector ? `${md.name} (Vector model)` : `${md.name} (Schema model)`;
        modelSel.appendChild(opt);
      }
      for (const tbl of (Array.isArray(window.__an5LiveTables) ? window.__an5LiveTables : [])) {
        if (!tbl || seen.has(tbl)) continue;
        seen.add(tbl);
        const opt = document.createElement('option');
        opt.value = tbl;
        opt.textContent = `${tbl} (Database table)`;
        modelSel.appendChild(opt);
      }
      if (prev && [...modelSel.options].some(o => o.value === prev)) modelSel.value = prev;
      else if (modelSel.options.length > 1) modelSel.selectedIndex = 1;
    }
    const connKey = `${next.root || ''}:${next.activeId || ''}`;
    if (next.trusted && !next.configureMode && window.__an5LoadedConn !== connKey) {
      window.__an5LoadedConn = connKey;
      send('explorer', { action: 'tables' });
    }
    $('googleStatus').textContent = next.googleLocal === false ? 'Desktop Google sign-in is available in a local VS Code window.' : next.googleConfigured ? 'OAuth application ready. Sign in to select a spreadsheet.' : 'First, import or enter your Google Desktop OAuth application.';
    $('project').textContent = next.workspace;
    $('root').textContent = next.root;
    $('workspace').textContent = next.workspace + ' ▾';
    $('config').textContent = next.configPath || 'Not created';
    $('active').textContent = next.profiles.find(p => p.id === next.activeId)?.name || 'Project default';
    $('count').textContent = String(next.profiles.length);
    if ($('tabCount')) $('tabCount').textContent = String(next.profiles.length);
    $('empty').classList.toggle('hidden', !!next.profiles.length);
    $('restricted').classList.toggle('hidden', next.trusted);
    $('profiles').replaceChildren();
    for (const profile of next.profiles) {
      const row = document.createElement('div'); row.className = 'profile' + (profile.id === next.activeId ? ' active' : '');
      const head = document.createElement('div'); head.className = 'profile-head';
      const name = document.createElement('span'); name.className = 'profile-name'; name.textContent = profile.name; head.append(name);
      if (profile.id === next.activeId) { const badge = document.createElement('span'); badge.className = 'active-badge'; badge.textContent = '● ACTIVE'; head.append(badge); }
      const meta = document.createElement('div'); meta.className = 'profile-meta'; meta.textContent = profile.provider + ' · ' + (profile.status || 'Not tested');
      const actions = document.createElement('div'); actions.className = 'profile-actions';
      actions.append(button('Test', () => send('test', { id: profile.id })), button('Use connection', () => send('use', { id: profile.id })));
      actions.append(button('Edit', () => edit(profile)));
      if (profile.project) actions.append(button('Open source', () => send('projectSource')));
      else actions.append(button('Delete', () => send('remove', { id: profile.id })));
      row.append(head, meta, actions); $('profiles').append(row);
    }
    if (next.selectedId !== lastSelection || !!next.configureMode !== lastConfigureMode) {
      edit(next.profiles.find(p => p.id === next.selectedId));
      lastSelection = next.selectedId; lastConfigureMode = !!next.configureMode;
    }
    if (editing && !next.profiles.some(p => p.id === editing)) edit();
    if (viewChanged) document.body.classList.toggle('editor-open', !!next.configureMode || !!next.selectedId);
    document.querySelectorAll('button,input,select').forEach(el => { el.disabled = next.busy; });
    updateFormAvailability();
    if (!next.trusted) document.querySelectorAll('#saveSettings,#save,#testDraft,#googleSignIn,#googleConfigure,#googleSaveClient,#import,[data-action="generate"],[data-action="push"],[data-action="pull"],[data-action="schema"]').forEach(el => { el.disabled = true; });
  }

  // Event Listeners for form inputs
  $('form').addEventListener('submit', event => {
    event.preventDefault();
    const target = document.querySelector('input[name="target"]:checked')?.value || 'secret';
    let cs = $('connectionString').value.trim();
    if (activeTab === 'builder' && (!editing || draftChanged)) cs = buildUri(false);
    if (!cs && !editing) { showError('Enter database details or a connection string.'); return; }
    if (!state.trusted || state.busy) return;
    send('save', { id: editing, name: $('name').value, connectionString: cs, target });
  });

  // Builder inputs change
  ['fHost', 'fPort', 'fDatabase', 'fUser', 'fPassword', 'fSsl', 'fSqlitePath', 'fSpreadsheetId', 'fClientEmail', 'fApiKey', 'fPrivateKey', 'fVectorHost', 'fVectorPort', 'fVectorCollection', 'fVectorExtra', 'fVectorToken'].forEach(id => {
    $(id)?.addEventListener('input', () => { draftChanged = true; $('testBox').classList.add('hidden'); updateUriFromBuilder(); });
  });
  ['fTrustServerCertificate', 'fEncrypt', 'fVectorHttps'].forEach(id => {
    $(id)?.addEventListener('change', () => { draftChanged = true; $('testBox').classList.add('hidden'); updateUriFromBuilder(); });
  });

  // Raw connection string change
  $('connectionString').addEventListener('input', () => {
    const val = $('connectionString').value;
    draftChanged = true; $('testBox').classList.add('hidden'); $('previewUri').textContent = maskUri(val);
  });

  // Provider chips
  document.querySelectorAll('.chip').forEach(el => {
    el.addEventListener('click', () => {
      draftChanged = true; setProvider(el.dataset.provider);
      if (!editing && state.configureMode) {
        $('name').value = `${state.workspace} · ${providerNames[currentProvider]}`;
      }
    });
  });

  // Workspace Tabs
  document.querySelectorAll('#workspaceTabs .ws-tab').forEach(btn => {
    btn.addEventListener('click', () => setWorkspaceTab(btn.dataset.wsTab));
    btn.addEventListener('keydown', event => {
      const idx = wsTabs.indexOf(btn.dataset.wsTab);
      if (idx === -1) return;
      if (event.key === 'ArrowRight') { event.preventDefault(); setWorkspaceTab(wsTabs[(idx + 1) % wsTabs.length], true); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); setWorkspaceTab(wsTabs[(idx - 1 + wsTabs.length) % wsTabs.length], true); }
      else if (event.key === 'Home') { event.preventDefault(); setWorkspaceTab(wsTabs[0], true); }
      else if (event.key === 'End') { event.preventDefault(); setWorkspaceTab(wsTabs[wsTabs.length - 1], true); }
    });
  });

  // Mode Tabs
  $('tabBuilder').addEventListener('click', () => setTab('builder'));
  $('tabRaw').addEventListener('click', () => setTab('raw'));

  // Password toggles
  $('togglePassword').addEventListener('click', () => {
    const input = $('fPassword');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    $('togglePassword').textContent = isPass ? '🙈' : '👁';
  });
  $('toggleVectorToken').addEventListener('click', () => {
    const input = $('fVectorToken');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    $('toggleVectorToken').textContent = isPass ? '🙈' : '👁';
  });

  // Quick SQLite presets
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      $('fSqlitePath').value = btn.dataset.sqlite;
      updateUriFromBuilder();
    });
  });

  // Browse SQLite file
  $('browseSqlite').addEventListener('click', () => send('browseSqlite'));

  // Test draft connection
  $('testDraft').addEventListener('click', () => {
    let cs = $('connectionString').value.trim();
    if (activeTab === 'builder' && (!editing || draftChanged)) cs = buildUri(false);
    if (!cs && !editing) {
      $('notice').textContent = 'Enter connection details to test.';
      $('notice').classList.remove('hidden');
      $('notice').classList.add('error');
      return;
    }
    const box = $('testBox');
    const status = $('testStatus');
    box.classList.remove('hidden');
    status.className = 'test-status loading';
    status.textContent = '⏳ Testing connection...';
    send('testDraft', { id: editing, connectionString: cs });
  });

  // Target radio styling
  document.querySelectorAll('.target-card input[type="radio"]').forEach(radio => {
    radio.addEventListener('change', () => {
      document.querySelectorAll('.target-card').forEach(c => c.classList.remove('active'));
      radio.closest('.target-card').classList.add('active');
    });
  });

  // Copy URI
  $('copyUri').addEventListener('click', async () => {
    const uri = activeTab === 'raw' ? $('connectionString').value : editing && !draftChanged ? '' : buildUri(false);
    if (!uri) { showError('Saved credentials are private. Enter a new connection to copy it.'); return; }
    try {
      await navigator.clipboard.writeText(uri);
      const prev = $('copyUri').textContent;
      $('copyUri').textContent = 'Copied!';
      setTimeout(() => { $('copyUri').textContent = prev; }, 1500);
    } catch { /* ignore */ }
  });

  for (const id of ['add', 'emptyAdd', 'cancel']) $(id).addEventListener('click', () => { edit(); $('name').focus(); });
  for (const id of ['import', 'default', 'reference', 'workspace']) $(id).addEventListener('click', () => send(id));
  document.querySelectorAll('[data-action]').forEach(el => el.addEventListener('click', () => send('action', { action: el.dataset.action })));

  $('explorerRefreshTables')?.addEventListener('click', () => {
    $('explorerStatus').textContent = 'Loading tables & collections...';
    $('explorerStatus').classList.remove('hidden');
    send('explorer', { action: 'tables' });
  });
  const syncExplorerVectorInputs = () => {
    const mode = $('explorerVectorMode')?.value || 'auto';
    const vecInput = $('explorerVector');
    if (vecInput) {
      vecInput.classList.toggle('hidden', mode !== 'custom' && mode !== 'hybrid');
      vecInput.placeholder = mode === 'hybrid'
        ? 'Optional vector JSON (auto-sampled if blank), e.g. [0.1, 0.2, 0.3, 0.4]'
        : 'Vector query JSON, e.g. [0.1, 0.2, 0.3, 0.4]';
    }
    const hybridBox = $('explorerHybridControls');
    if (hybridBox) {
      hybridBox.classList.toggle('hidden', mode !== 'text' && mode !== 'hybrid');
    }
    const alphaInput = $('explorerAlpha');
    if (alphaInput) {
      alphaInput.classList.toggle('hidden', mode !== 'hybrid');
    }
  };

  $('explorerVectorMode')?.addEventListener('change', syncExplorerVectorInputs);
  $('explorerLoadRows')?.addEventListener('click', () => {
    const table = ($('explorerModel')?.value || '').trim();
    if (!table) { showError('Select a table or model first.'); return; }
    $('explorerStatus').textContent = `Loading rows from ${table}...`;
    $('explorerStatus').classList.remove('hidden');
    send('explorer', { action: 'rows', table });
  });
  $('explorerSeedRow')?.addEventListener('click', () => {
    const table = ($('explorerModel')?.value || '').trim();
    if (!table) { showError('Select a table or model first.'); return; }
    $('explorerStatus').textContent = `Seeding sample row in ${table}...`;
    $('explorerStatus').classList.remove('hidden');
    send('explorer', { action: 'seed', table });
  });
  $('explorerVectorSearch')?.addEventListener('click', () => {
    const table = ($('explorerModel')?.value || '').trim();
    if (!table) { showError('Select a table or collection first.'); return; }
    const mode = $('explorerVectorMode')?.value || 'auto';
    const sampleAutoVector = () => {
      const md = (state.models || []).find(m => (m.tableName || m.name) === table);
      const vecField = md?.fields?.find(f => /^Vector/i.test(f.sqlType));
      const dimMatch = vecField?.sqlType?.match(/Vector\((\d+)\)/i);
      const dim = dimMatch ? Math.min(Number(dimMatch[1]), 1536) : 4;
      return Array.from({ length: dim }, (_, i) => Number((((i % 4) + 1) * 0.1).toFixed(2)));
    };

    let vector;
    let text;
    let alpha;
    let rerank;
    let includeText;

    if (mode === 'text' || mode === 'hybrid') {
      const rawText = ($('explorerVectorText')?.value || '').trim();
      if (!rawText) {
        showError('Enter a text query for BM25 or hybrid search.');
        return;
      }
      text = rawText;
      if ($('explorerRerank')?.checked) rerank = true;
      includeText = true;
    }

    if (mode === 'custom' || (mode === 'hybrid' && ($('explorerVector')?.value || '').trim())) {
      const rawVec = ($('explorerVector')?.value || '').trim();
      try {
        const parsed = JSON.parse(rawVec);
        if (!Array.isArray(parsed) || !parsed.length || parsed.some(v => typeof v !== 'number' || !Number.isFinite(v))) throw new Error();
        vector = parsed;
      } catch {
        showError('Vector query must be a JSON array of numbers, e.g. [0.1, 0.2, 0.3, 0.4].');
        return;
      }
    } else if (mode === 'hybrid' || mode === 'auto') {
      vector = sampleAutoVector();
    } else if (mode.startsWith('row:')) {
      const idx = Number(mode.slice(4));
      const rowVec = window.__an5RowVectors?.[idx];
      vector = Array.isArray(rowVec) && rowVec.length ? rowVec.map(Number) : sampleAutoVector();
    }

    if (mode === 'hybrid') {
      const rawAlpha = ($('explorerAlpha')?.value || '').trim();
      if (rawAlpha !== '') {
        const parsedAlpha = Number(rawAlpha);
        if (!Number.isFinite(parsedAlpha) || parsedAlpha < 0 || parsedAlpha > 1) {
          showError('Hybrid alpha must be a number between 0 and 1.');
          return;
        }
        alpha = parsedAlpha;
      }
    }

    const topK = Number($('explorerTopK')?.value || 5);
    $('explorerStatus').textContent = `Running ${mode === 'text' ? 'BM25 text' : mode === 'hybrid' ? 'hybrid' : 'vector'} search on ${table}...`;
    $('explorerStatus').classList.remove('hidden');
    send('explorer', {
      action: 'vector',
      table,
      ...(vector ? { vector } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(alpha !== undefined ? { alpha } : {}),
      ...(rerank !== undefined ? { rerank } : {}),
      ...(includeText !== undefined ? { includeText } : {}),
      topK
    });
  });

  window.addEventListener('message', event => {
    const m = event.data;
    if (m.type === 'state') render(m);
    if (m.type === 'focusConnection') { $('form').scrollIntoView({ block: 'start' }); $('name').focus({ preventScroll: true }); }
    if (m.type === 'googleConfigured') { $('googleClientSecret').value = ''; $('googleSetup').open = false; }
    if (m.type === 'settingsSaved') { settingsDirty = false; $('settingsStatus').textContent = 'Project settings saved.'; }
    if (m.type === 'connectionSaved') { edit(); }
    if (m.type === 'notice') {
      $('notice').textContent = m.text;
      $('notice').classList.remove('hidden');
      $('notice').classList.toggle('error', !!m.error);
    }
    if (m.type === 'testDraftResult') {
      const box = $('testBox');
      const status = $('testStatus');
      box.classList.remove('hidden');
      if (m.success) {
        status.className = 'test-status success';
        status.textContent = `🟢 Connected · ${m.latencyMs} ms (${m.provider})`;
      } else {
        status.className = 'test-status error';
        status.textContent = `🔴 Failed: ${m.error || 'Connection failed'}`;
      }
    }
    if (m.type === 'sqliteChosen') {
      $('fSqlitePath').value = m.path;
      updateUriFromBuilder();
    }
    if (m.type === 'explorerError') {
      $('explorerStatus').textContent = m.error;
      $('explorerStatus').classList.remove('hidden');
      $('explorerResults').classList.add('hidden');
    }
    if (m.type === 'explorerResult') {
      const st = $('explorerStatus');
      const box = $('explorerResults');
      st.classList.remove('hidden');
      if (m.action === 'tables') {
        window.__an5LiveTables = Array.isArray(m.tables) ? m.tables : [];
        render(state);
        st.textContent = `Loaded ${window.__an5LiveTables.length} table(s)/collection(s) (${m.latencyMs || 0} ms).`;
        return;
      }
      if (m.action === 'seed' && !Array.isArray(m.rows)) {
        st.textContent = `Seeded sample row in ${m.table} (${m.latencyMs || 0} ms).`;
        return;
      }
      const rows = Array.isArray(m.rows) ? m.rows : [];
      window.__an5RowVectors = [];
      const vecMode = $('explorerVectorMode');
      if (vecMode) {
        const prevMode = vecMode.value || 'auto';
        vecMode.innerHTML = '<option value="auto">Vector: Auto sample (match schema)</option>';
        rows.forEach((r, idx) => {
          if (!r || typeof r !== 'object') return;
          for (const v of Object.values(r)) {
            let arr = Array.isArray(v) ? v : null;
            if (!arr && typeof v === 'string' && v.startsWith('[')) {
              try { const p = JSON.parse(v); if (Array.isArray(p) && p.length && typeof p[0] === 'number') arr = p; } catch {}
            }
            if (arr && arr.length && typeof arr[0] === 'number') {
              const slot = window.__an5RowVectors.push(arr) - 1;
              const opt = document.createElement('option');
              opt.value = `row:${slot}`;
              opt.textContent = `Vector: From row #${idx + 1}${r.id !== undefined ? ` (id=${r.id})` : ''}`;
              vecMode.appendChild(opt);
              break;
            }
          }
        });
        for (const [val, label] of [
          ['custom', 'Vector: Custom JSON...'],
          ['text', 'Text: BM25 query (NBase)'],
          ['hybrid', 'Hybrid: Vector + BM25 (NBase)']
        ]) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = label;
          vecMode.appendChild(opt);
        }
        if ([...vecMode.options].some(o => o.value === prevMode)) vecMode.value = prevMode;
        syncExplorerVectorInputs();
      }
      st.textContent = m.note || `${rows.length} row(s) from ${m.table} (${m.latencyMs || 0} ms)`;
      box.innerHTML = '';
      if (!rows.length) { box.classList.add('hidden'); return; }
      const cols = [...new Set(rows.flatMap(r => (r && typeof r === 'object' ? Object.keys(r) : [])))];
      const tbl = document.createElement('table');
      tbl.className = 'explorer-table';
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const c of cols) { const th = document.createElement('th'); th.textContent = c; htr.appendChild(th); }
      thead.appendChild(htr);
      tbl.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (const r of rows) {
        const tr = document.createElement('tr');
        for (const c of cols) {
          const td = document.createElement('td');
          const v = r?.[c];
          td.textContent = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      box.appendChild(tbl);
      box.classList.remove('hidden');
    }
  });

  settingKeys.forEach(key => $(key).addEventListener('input', () => { settingsDirty = true; $('settingsStatus').textContent = 'Unsaved changes'; }));
  $('settingsForm').addEventListener('submit', event => {
    event.preventDefault(); if (state.busy || !state.trusted) return;
    send('saveSettings', { settings: Object.fromEntries(settingKeys.map(key => [key, $(key).value.trim()])) });
  });
  $('resetSettings').addEventListener('click', () => { settingsDirty = false; render(state); $('settingsStatus').textContent = 'Settings restored.'; });
  $('localPreset').addEventListener('click', () => {
    if (vectorProviders.includes(currentProvider)) {
      $('fVectorHost').value = 'localhost';
      $('fVectorPort').value = defaultPorts[currentProvider] || '';
      $('fVectorHttps').checked = false;
      $('fVectorToken').value = '';
    } else {
      if (!['postgres', 'mysql', 'mssql'].includes(currentProvider)) setProvider('postgres', true);
      $('fHost').value = 'localhost'; $('fPort').value = defaultPorts[currentProvider];
      $('fDatabase').value = {postgres:'postgres',mysql:'mysql',mssql:'master'}[currentProvider];
      $('fUser').value = {postgres:'postgres',mysql:'root',mssql:'sa'}[currentProvider];
      $('fPassword').value = '';
    }
    draftChanged = true; $('testBox').classList.add('hidden'); updateUriFromBuilder();
  });
  $('sqlitePreset').addEventListener('click', () => { draftChanged = true; setProvider('sqlite'); });

  $('googleSignIn').addEventListener('click', () => {
    if (state.googleLocal === false) { showError('Open a local VS Code window to sign in with Google.'); return; }
    if (!state.googleConfigured) { $('googleSetup').open = true; $('googleClientId').focus(); return; }
    send('googleSignIn', { name: $('name').value.trim() });
  });
  $('googleConfigure').addEventListener('click', () => send('googleConfigure'));
  $('googleHelp').addEventListener('click', () => send('googleHelp'));
  $('googleSaveClient').addEventListener('click', () => {
    const clientId = $('googleClientId').value.trim();
    if (!clientId.endsWith('.apps.googleusercontent.com')) { showError('Enter the Client ID for a Google Desktop OAuth application.'); return; }
    send('googleSaveClient', { clientId, clientSecret: $('googleClientSecret').value.trim() });
  });

  edit();
  send('ready');
})();
