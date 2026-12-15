import { html, button, select, option, options, names, credentialKinds, sshOptions, sshCredentialName,
  editorFields, formValue, configureRoster } from './forms.js';

const root = document.querySelector('#app');
let config;
let refreshTimer;
const targets = { host: '主機', service: '服務' };
const managementSections = [
  { label: '主機與服務', sections: ['hosts', 'services'] },
  { label: '查詢設定', sections: ['templates', 'suites'] },
  { label: '帳號與進階', sections: ['users', 'environments', 'credentials', 'jumps', 'host-json'] },
];
const statusNames = {
  queued: '等待', running: '執行中', completed: '已完成', success: '成功', failed: '失敗',
  attention: '需留意', unhealthy: '服務異常', timeout: '逾時', connection: '無法連線',
  'host-key': '主機指紋不符', authentication: 'SSH 登入失敗',
  configuration: '設定錯誤', command: '命令失敗', privilege: '提權失敗', parse: '解析失敗',
  'output-limit': '輸出超過上限', error: '執行失敗',
};
// 將執行狀態轉成有中文標籤的樣式。
const status = value => '<span class="pill status-' + html(value) + '">' + html(statusNames[value] || value) + '</span>';
// 以繁體中文格式顯示時間，沒有資料時顯示破折號。
const date = value => value ? new Date(value).toLocaleString('zh-TW') : '—';
// 將路徑片段編碼成網頁內的導覽路徑。
const path = (...parts) => '#/' + parts.map(encodeURIComponent).join('/');
// 產生帶有連結和標籤的導覽元素。
const anchor = (url, label, style = '') => '<a class="' + style + '" href="' + html(url) + '">' + html(label) + '</a>';
// 產生外觀像按鈕的導覽連結。
const action = (url, label) => anchor(url, label, 'btn btn-outline-secondary');
// 判斷登入者是否為管理員。
const admin = () => config.user.role === 'admin';
// 判斷介面是否應顯示執行表單，實際授權由後端確認。
const allowedToRun = () => config.user.role !== 'viewer';
// 依服務的主機 ID 查找所在主機。
const hostFor = service => config.hosts.find(host => host.id === service.hostId);
// 依資料種類與 ID 取得指定項目。
const byId = (kind, id) => config[kind]?.find(item => item.id === id);

// 呼叫網站 API，解析 JSON 並將 HTTP 錯誤交給呼叫端。
async function api(url, method = 'GET', body) {
  const response = await fetch('/api/' + url, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-VM-Overview': '1' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '無法完成請求。');
    error.status = response.status;
    throw error;
  }
  return result;
}

// 產生網站標誌與首頁連結。
function brand() {
  return '<a href="#/" class="brand"><span aria-hidden="true" class="brandmark">▦</span>VM Overview</a>';
}

// 更新表單的提示訊息，訊息為空時隱藏提示。
function alert(container, message, warning = true) {
  const element = container.querySelector('[data-alert]');
  element.className = warning ? 'alert alert-danger' : 'alert';
  element.textContent = message;
  element.hidden = !message;
}

const banner = '<div role="alert" data-alert hidden></div>';
// 產生清單沒有資料時顯示的訊息。
const blank = (notice, detail = '') => '<div class="empty"><strong>' + html(notice) + '</strong>' + (detail ? '<p>' + html(detail) + '</p>' : '') + '</div>';
// 建立頁面標題與簡短說明。
const pageTitle = (title, description) => '<h1 class="page-title">' + html(title) + '</h1>' +
  (description ? '<p class="page-intro">' + html(description) + '</p>' : '');
// 將頁面內容包在共用樣式的面板內。
const panel = content => '<section class="panel panel-body">' + content + '</section>';
// 將同一組操作按鈕或連結排在一起。
const actionRow = content => '<div class="actions">' + content + '</div>';

// 用欄名與列資料產生表格，清單為空時顯示提示。
function table(headings, rows, notice = '目前沒有資料') {
  if (!rows.length) return blank(notice);
  return '<div class="table-responsive"><table class="table"><thead><tr>' +
    headings.map(heading => '<th scope="col">' + html(heading) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(cells => '<tr>' + cells.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>';
}

// 產生標示 DEV、NXT、PRD 等環境的標籤。
function envBadge(env) {
  return '<span class="pill env-' + html(env.toLowerCase()) + '">' + html(env) + '</span>';
}

// 建立共用側欄和內容區，並接上登出操作。
function layout(page) {
  const nav = [['', '總覽'], ['hosts', '主機'], ['services', '服務'], ['groups', '群組'], ['runs', '執行結果']];
  if (admin()) nav.push(['manage', '管理']);
  const links = nav.map(([key, label]) =>
    '<a href="' + path(key) + '"' + (page === key ? ' aria-current="page"' : '') + '>' + label + '</a>').join('');
  root.innerHTML = '<div class="layout"><aside class="sidebar">' + brand() +
    '<nav class="navlinks" aria-label="主選單">' + links + '</nav><div class="account"><strong>' + html(config.user.username) +
    '</strong><small>' + html(config.user.role) + '</small><button class="btn btn-outline-secondary" id="logout" type="button">登出</button>' +
    '</div></aside><main id="content" class="content"></main></div>';
  root.querySelector('#logout').addEventListener('click', async () => {
    try {
      await api('logout', 'POST');
      config = null;
      loginPage();
    } catch (error) { window.alert(error.message); }
  });
  return root.querySelector('#content');
}

// 顯示登入表單並處理登入結果。
function loginPage(message = '') {
  root.innerHTML = '<main class="login-wrap"><section class="login-card panel panel-body">' + brand() +
    '<h1>登入</h1><p class="muted">使用帳號查看主機與服務。</p>' + banner +
    '<form id="login"><label class="field"><span>帳號</span><input class="form-control" name="username" autocomplete="username" required></label>' +
    '<label class="field"><span>密碼</span><input class="form-control" name="password" type="password" autocomplete="current-password" required></label>' +
    button('登入') + '</form></section></main>';
  alert(root, message);
  root.querySelector('#login').addEventListener('submit', async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    try {
      await api('login', 'POST', formValue(event.currentTarget));
      config = await api('config');
      if (location.hash !== '#/') location.hash = '#/';
      else await render();
    } catch (error) { alert(root, error.message); }
    finally { submit.disabled = false; }
  });
}

// 用已載入的設定呈現主機與服務部署關係。
function overview(main) {
  main.innerHTML = pageTitle('主機與服務總覽', '在同一頁查看各環境的主機與服務部署關係。') +
    '<section class="panel"><header class="panel-body tool-row"><div class="inline-count"><span><strong>' + config.hosts.length +
    '</strong> 台主機</span><span><strong>' + config.services.length + '</strong> 項服務</span></div>' +
    '<input aria-label="搜尋主機或服務" id="search" class="search form-control" type="search" placeholder="搜尋主機、環境或服務"></header><div id="overview-table"></div></section>';
  const search = main.querySelector('#search');
  const listing = main.querySelector('#overview-table');
  // 依搜尋條件重新顯示主機與服務對照表。
  function draw() {
    const query = search.value.trim().toLocaleLowerCase();
    const rows = [];
    for (const host of config.hosts) {
      const services = config.services.filter(service => service.hostId === host.id);
      const terms = [host.name, host.env, ...services.map(service => service.name)];
      if (!terms.some(term => term.toLocaleLowerCase().includes(query))) continue;
      const labels = services.map(service => anchor(path('services', service.id), service.name, 'pill')).join('');
      rows.push([anchor(path('hosts', host.id), host.name), envBadge(host.env), '<div class="pills">' + (labels || '—') + '</div>']);
    }
    listing.innerHTML = rows.length ? table(['主機', '環境', '部署的服務'], rows)
      : blank(query ? '找不到符合的主機或服務' : '目前沒有可查看的主機', admin() && !query ? '可從管理頁新增憑證、主機與服務。' : '');
  }
  draw();
  search.addEventListener('input', draw);
}

// 處理表單送出、避免重複點擊，並顯示錯誤訊息。
function attachSubmit(form, handler) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = event.submitter;
    if (submit) submit.disabled = true;
    alert(form, '');
    try { await handler(formValue(form)); }
    catch (error) { alert(form, error.message); }
    finally { if (submit) submit.disabled = false; }
  });
}

// 建立手動查詢表單，讓使用者選擇目標與命令。
function runForm(container, target, record) {
  if (!allowedToRun()) return;
  const key = target === 'host' ? 'hosts' : 'services';
  const groups = config.groups.filter(group => group.target === target);
  const choices = record ? [[record.id, record.name]] : config[key].map(item =>
    [item.id, item.name + ' · ' + (target === 'host' ? item.env : hostFor(item)?.name)]);
  const presets = config.templates.filter(item => item.target === target && item.published !== false)
    .map(item => ['template:' + item.id, item.name + (item.elevated ? '（sudo）' : '')]);
  for (const suite of config.suites.filter(item => item.target === target)) presets.push(['suite:' + suite.id, suite.name + '（命令群）']);
  if (!choices.length || !presets.length) return;
  container.insertAdjacentHTML('beforeend', panel(
    '<h2 class="panel-title">' + (target === 'host' ? '查詢主機' : '檢查服務') + '</h2><form id="run-form">' + banner +
    '<div class="form-grid form-actions">' + select('selection', '執行目標', [
      ...choices.map(([id, name]) => ['single:' + id, name]),
      ...(!record ? groups.map(group => ['group:' + group.id, group.name + '（群組）']) : []),
    ], record ? 'single:' + record.id : '', false) +
    select('preset', '命令模板或命令群', presets, presets.length === 1 ? presets[0][0] : '') +
    '</div><div class="form-actions">' + button(target === 'host' ? '執行查詢' : '執行檢查') + '</div></form>'));
  attachSubmit(container.querySelector('#run-form'), async data => {
    // 拆開選項中的類型與 ID。
    const split = value => [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
    const [selection, id] = split(data.selection);
    const [preset, command] = split(data.preset);
    const response = await api('runs', 'POST', {
      target, ...(selection === 'group' ? { groupId: id } : { ids: [id] }),
      ...(preset === 'suite' ? { suiteId: command } : { templateId: command }),
    });
    location.hash = path('runs', response.id);
  });
}

// 顯示主機或服務清單，指定 ID 時切換至明細。
function inventory(main, key, id) {
  const target = key === 'hosts' ? 'host' : 'service';
  if (id) {
    const record = byId(key, id);
    if (!record) return missing(main);
    const host = target === 'host' ? record : hostFor(record);
    const services = target === 'host' ? config.services.filter(service => service.hostId === id) : [];
    const details = '<dl class="facts"><dt>環境</dt><dd>' + envBadge(host.env) + '</dd>' +
      (target === 'host' ? '<dt>部署的服務</dt><dd class="pills">' +
        (services.map(service => anchor(path('services', service.id), service.name, 'pill')).join('') || '—') + '</dd>'
        : '<dt>所在主機</dt><dd>' + anchor(path('hosts', host.id), host.name) + '</dd>') + '</dl>';
    main.innerHTML = pageTitle(record.name, targets[target] + '明細') + panel(details +
      actionRow(action(path(key), '回到清單') + (admin() ? action(path('manage', key, id), '編輯設定') : '')));
    runForm(main, target, record);
    return;
  }
  main.innerHTML = pageTitle(target === 'host' ? '主機清單' : '服務清單', '瀏覽詳細資料，或選擇單一目標及群組執行。') +
    '<section class="panel">' + (target === 'host'
      ? table(['主機', '環境', '服務數'], config.hosts.map(host => [anchor(path(key, host.id), host.name), envBadge(host.env),
        String(config.services.filter(service => service.hostId === host.id).length)]))
      : table(['服務', '所在主機', '環境'], config.services.map(service => {
        const host = hostFor(service);
        return [anchor(path(key, service.id), service.name), anchor(path('hosts', host.id), host.name), envBadge(host.env)];
      }))) + '</section>';
  runForm(main, target);
}

// 顯示查無資料的提示及返回首頁的連結。
function missing(main) {
  main.innerHTML = pageTitle('找不到資料', '這筆資料可能已變更，或目前帳號沒有查看權限。') + action(path(''), '回到首頁');
}

// 顯示主機群組與服務群組，或開啟指定群組的編輯表單。
function groupPage(main, target, id) {
  if (target && id) {
    if (!allowedToRun() || !targets[target]) return missing(main);
    return renderEditor(main, 'groups', id, target, path('groups'));
  }
  main.innerHTML = pageTitle('群組', '儲存常用的主機或服務組合。');
  for (const type of Object.keys(targets)) {
    const items = config.groups.filter(group => group.target === type);
    main.insertAdjacentHTML('beforeend', '<section class="panel"><header class="panel-body tool-row"><h2 class="panel-title">' +
      targets[type] + '群組</h2>' + (allowedToRun() ? action(path('groups', type, 'new'), '新增群組') : '') + '</header>' +
      table(['名稱', '成員', '操作'], items.map(group => [html(group.name), html(group.members.map(id =>
        byId(type === 'host' ? 'hosts' : 'services', id)?.name || '—').join('、')),
      (admin() || group.owner === config.user.id) ? action(path('groups', type, group.id), '編輯') : '—'])) + '</section>');
  }
}

// 在原表單內新增 SSH 登入資料，成功後選用該筆資料。
function configureSshLogin(form, credentialForm) {
  const method = form.elements.sshMethod;
  const selection = form.elements.credentialId;
  const fields = form.querySelector('[data-ssh-fields]');
  const add = form.querySelector('[data-add-ssh]');
  const cancel = form.querySelector('[data-cancel-ssh]');
  const feedback = form.querySelector('[data-ssh-feedback]');
  const empty = form.querySelector('[data-ssh-empty]');
  const save = form.querySelector('[data-save-settings]');
  const name = credentialForm.elements.name;
  const password = fields.querySelector('[data-ssh-password]');
  const key = fields.querySelector('[data-ssh-key]');
  const selections = new Map([[method.value, selection.value]]);
  const credentials = config.credentials;
  let suggestedName = '';
  method.options[0].disabled = true;

  // 只更新自動帶入的名稱，保留使用者自己輸入的內容。
  function updateSuggestedName() {
    const previous = suggestedName;
    suggestedName = sshCredentialName(form.elements.name.value, form.elements.username.value, method.value);
    if (name.value === previous) name.value = suggestedName;
  }

  // 依目前方式更新下拉選項，以及新增區塊裡可用的欄位。
  function updateFields() {
    const choices = sshOptions(credentials, method.value);
    const selected = selections.get(method.value) || '';
    selection.innerHTML = option('', '請選擇', selected) + options(choices, selected);
    empty.hidden = choices.length > 0;
    const usesKey = method.value === 'privateKey';
    password.hidden = usesKey;
    password.querySelector('input').disabled = usesKey;
    key.hidden = !usesKey;
    for (const field of key.querySelectorAll('input, textarea')) field.disabled = !usesKey;
  }

  // 開啟或收合新增區塊，讓兩個表單可以分開儲存。
  function showFields(open) {
    fields.hidden = !open;
    fields.disabled = !open;
    save.disabled = open;
    add.hidden = open;
    add.setAttribute('aria-expanded', String(open));
    alert(fields, '');
    if (open) {
      suggestedName = '';
      name.value = '';
      updateSuggestedName();
      feedback.hidden = true;
      name.focus();
    } else {
      credentialForm.reset();
    }
  }

  add.addEventListener('click', () => showFields(true));
  cancel.addEventListener('click', () => { showFields(false); add.focus(); });
  form.addEventListener('input', event => {
    if (!fields.hidden && (event.target === form.elements.name || event.target === form.elements.username)) {
      updateSuggestedName();
    }
  });
  method.addEventListener('change', () => {
    const draftName = name.value;
    credentialForm.reset();
    if (!fields.hidden) {
      name.value = draftName;
      updateSuggestedName();
    }
    feedback.hidden = true;
    alert(fields, '');
    updateFields();
  });
  selection.addEventListener('change', () => {
    selections.set(method.value, selection.value);
    feedback.hidden = true;
  });
  credentialForm.addEventListener('submit', async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(credentialForm));
    const kind = method.value;
    const submit = fields.querySelector('button[type="submit"]');
    submit.disabled = true;
    cancel.disabled = true;
    method.disabled = true;
    selection.disabled = true;
    let saved = false;
    alert(fields, '');
    try {
      const { id, createdAt } = await api('config/credentials', 'POST', { ...data, kind });
      const record = { id, name: data.name.trim(), kind, createdAt };
      credentials.push(record);
      if (config?.credentials && config.credentials !== credentials) config.credentials.push(record);
      selections.set(kind, id);
      showFields(false);
      updateFields();
      feedback.textContent = '已儲存並選用 ' + record.name + '。';
      feedback.hidden = false;
      saved = true;
    } catch (error) {
      alert(fields, error.message);
    } finally {
      submit.disabled = false;
      cancel.disabled = false;
      method.disabled = false;
      selection.disabled = false;
      if (saved) {
        selection.dispatchEvent(new Event('change', { bubbles: true }));
        feedback.hidden = false;
        selection.focus();
      }
    }
  });
  updateFields();
}

// 取得指紋並等待確認，成功登入後才將指紋交給主機表單。
function configureSshTest(form, kind) {
  const section = form.querySelector('[data-ssh-test]');
  const fingerprint = form.elements.fingerprint;
  const test = section.querySelector('[data-test-ssh]');
  const refresh = section.querySelector('[data-refresh-fingerprint]');
  const confirm = section.querySelector('[data-confirm-fingerprint]');
  const review = section.querySelector('[data-fingerprint-review]');
  const instruction = section.querySelector('[data-fingerprint-instruction]');
  const observedText = section.querySelector('[data-observed-fingerprint]');
  const status = section.querySelector('[data-connection-status]');
  let observed = '';
  let pending = false;

  // 依位址、埠號和跳板辨識目前的連線路徑。
  const routeKey = data => JSON.stringify([data.host?.trim(), data.port, data.jumps || []]);
  // 連線路徑和登入資料一起用來判斷測試結果是否仍適用。
  const loginKey = data => JSON.stringify([data.username?.trim(), data.credentialId]);
  let route = routeKey(formValue(form));
  let login = loginKey(formValue(form));

  // 更新提示及各測試按鈕的可用狀態。
  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
    refresh.hidden = !fingerprint.value;
    review.hidden = !observed;
  }

  // 位址或跳板有變更時撤銷先前確認；只有帳密變更時保留指紋。
  function syncConnection(data = formValue(form)) {
    const nextRoute = routeKey(data);
    const nextLogin = loginKey(data);
    if (nextRoute === route && nextLogin === login) return;
    if (nextRoute !== route) {
      fingerprint.value = '';
      observed = '';
    }
    route = nextRoute;
    login = nextLogin;
    alert(section, '');
    showStatus(fingerprint.value ? '已確認主機指紋。' : '');
  }

  // 一次只送出一個測試，將結果套用到原先的路徑或登入資料。
  async function runTest(step) {
    if (pending) return;
    const data = formValue(form);
    syncConnection(data);
    const discover = step === 'discover' || (step === 'test' && !fingerprint.value);
    const pin = step === 'confirm' ? observed : fingerprint.value;
    if (!discover && (!pin || !data.username?.trim() || !data.credentialId)) {
      alert(section, '請填寫 SSH 登入帳號並選擇登入資料，再測試連線。');
      return;
    }
    const currentRoute = route;
    const currentLogin = login;
    let focus;
    const input = { kind, host: data.host, port: data.port, jumps: data.jumps };
    if (discover) observed = '';
    pending = true;
    test.disabled = refresh.disabled = confirm.disabled = true;
    alert(section, '');
    showStatus(discover ? '正在取得主機指紋…' : '正在測試 SSH 登入…');
    try {
      if (discover) {
        const result = await api('ssh/fingerprint', 'POST', input);
        if (currentRoute !== route) return;
        observed = result.fingerprint;
        observedText.textContent = observed;
        instruction.textContent = fingerprint.value && fingerprint.value.replace(/=$/, '') !== observed
          ? '取得的指紋與已確認的指紋不同。請確認主機金鑰確實有變更，再測試登入。'
          : '請確認這是你要連線的主機，再測試登入。';
        showStatus('');
        focus = confirm;
      } else {
        await api('ssh/test', 'POST', {
          ...input, fingerprint: pin, username: data.username, credentialId: data.credentialId,
        });
        if (currentRoute !== route || currentLogin !== login) return;
        fingerprint.value = pin;
        observed = '';
        showStatus('SSH 登入成功，可以儲存設定。');
        focus = test;
      }
    } catch (error) {
      if (currentRoute === route && (discover || currentLogin === login)) {
        showStatus('');
        alert(section, error.message);
      }
    } finally {
      pending = false;
      test.disabled = refresh.disabled = confirm.disabled = false;
      focus?.focus();
    }
  }

  form.addEventListener('input', () => syncConnection());
  form.addEventListener('change', () => syncConnection());
  form.addEventListener('click', event => {
    if (event.target.closest('[data-add], [data-move], [data-remove]')) syncConnection();
  });
  test.addEventListener('click', () => runTest('test'));
  refresh.addEventListener('click', () => runTest('discover'));
  confirm.addEventListener('click', () => runTest('confirm'));
  showStatus(fingerprint.value ? '已確認主機指紋。' : '');

  // 儲存前確認表單指紋仍對應目前的連線路徑。
  return data => {
    syncConnection(data);
    if (pending) throw new Error('請等 SSH 連線測試完成後再儲存。');
    if (!fingerprint.value) throw new Error('請先按「測試 SSH 連線」並確認主機指紋。');
    data.fingerprint = fingerprint.value;
  };
}

// 顯示設定表單，處理儲存以及模板解析預覽。
function renderEditor(main, kind, id, target, back) {
  const item = id === 'new' ? {} : byId(kind, id);
  if (!item || (kind === 'groups' && id !== 'new' && !admin() && item.owner !== config.user.id)) return missing(main);
  const supportsSsh = kind === 'hosts' || kind === 'jumps';
  main.innerHTML = pageTitle((id === 'new' ? '新增' : '編輯') + (kind === 'groups' ? targets[target] : '') + names[kind], item.name || item.username || '填寫設定並儲存。') +
    panel('<form id="editor">' + banner + '<div class="form-grid">' + editorFields(config, kind, item, item.target || target) +
      '</div><div class="form-actions actions"><button type="submit" class="btn btn-primary" data-save-settings>儲存</button>' +
      action(back, '返回') + '</div></form>' + (supportsSsh ? '<form id="ssh-credential-form"></form>' : ''));
  const form = main.querySelector('#editor');
  configureRoster(form);
  if (supportsSsh) configureSshLogin(form, main.querySelector('#ssh-credential-form'));
  const verifySsh = supportsSsh ? configureSshTest(form, kind) : null;
  if (kind === 'credentials') {
    const type = form.elements.kind;
    const keyField = form.querySelector('[data-secret="privateKey"]');
    const passwordField = form.querySelector('[data-secret="password"]');
    // 依憑證類型切換密碼或私鑰欄位。
    function updateFields() {
      const usesKey = type.value === 'privateKey';
      keyField.hidden = !usesKey;
      passwordField.hidden = usesKey;
      for (const field of keyField.querySelectorAll('input, textarea')) field.disabled = !usesKey;
      passwordField.querySelector('input').disabled = usesKey;
    }
    if (item.id) type.querySelectorAll('option').forEach(choice => { choice.disabled = choice.value !== item.kind; });
    type.addEventListener('change', updateFields);
    updateFields();
  }
  form.querySelector('[data-preview]')?.addEventListener('click', async () => {
    const { parser, selector, sample } = formValue(form);
    const result = form.querySelector('[data-preview-result]');
    result.hidden = false;
    try {
      const preview = await api('preview', 'POST', { parser, selector, sample });
      result.textContent = typeof preview.value === 'string' ? preview.value : JSON.stringify(preview.value, null, 2);
    } catch (error) { result.textContent = error.message; }
  });
  attachSubmit(form, async data => {
    verifySsh?.(data);
    delete data.sample;
    delete data.sshMethod;
    await api('config/' + kind + (id === 'new' ? '' : '/' + encodeURIComponent(id)), id === 'new' ? 'POST' : 'PUT', data);
    config = await api('config');
    location.hash = back;
  });
}

// 產生目前管理分區的導覽連結。
function managementLink(section, label, current) {
  const selected = section === current;
  return '<a class="btn ' + (selected ? 'btn-primary' : 'btn-outline-secondary') + '" href="' + path('manage', section) +
    '"' + (selected ? ' aria-current="page"' : '') + '>' + html(label) + '</a>';
}

// 顯示管理清單及對應的新增、編輯操作。
function managementList(main, section) {
  const targeted = section === 'templates' || section === 'suites';
  const detailLabel = targeted ? '目標類型' : section === 'users' ? '角色' : section === 'hosts' ? '環境'
    : section === 'services' ? '所在主機' : '位址';
  const rows = config[section].map(item => {
    const detail = targeted ? targets[item.target] : item.role || item.env ||
      (section === 'services' ? hostFor(item)?.name : item.host);
    return [html(item.name || item.username), html(detail || '—'), action(path('manage', section, item.id), '編輯')];
  });
  const additions = targeted ? Object.keys(targets).map(target =>
    action(path('manage', section, 'new', target), '新增' + targets[target] + names[section])).join('')
    : action(path('manage', section, 'new'), '新增' + names[section]);
  main.insertAdjacentHTML('beforeend',
    '<section class="panel"><header class="panel-body tool-row"><h2 class="panel-title">' + names[section] + '</h2>' + actionRow(additions) + '</header>' +
    table(['名稱', detailLabel, '操作'], rows) + '</section>');
}

// 顯示共用登入資料的用途與帳號，提供未使用資料的刪除操作。
function credentialManagement(main) {
  const rows = config.credentials.map(credential => {
    const references = credential.references || [];
    const usage = references.map(({ target, id, name, username }) =>
      '<div>' + anchor(path('manage', target, id), names[target] + ' ' + name) + ' · ' + html(username || '帳號未設定') + '</div>').join('');
    const remove = references.length ? '<span class="muted">使用中</span>'
      : '<button type="button" class="btn btn-outline-secondary" data-delete-credential="' + html(credential.id) +
        '" aria-label="' + html('刪除 ' + credential.name) + '">刪除</button>';
    const created = credential.createdAt
      ? '<time datetime="' + html(credential.createdAt) + '">' + html(date(credential.createdAt)) + '</time>'
      : '<span class="muted">未記錄</span>';
    return [html(credential.name), html(credentialKinds[credential.kind]), usage || '<span class="muted">尚未使用</span>',
      created, actionRow(action(path('manage', 'credentials', credential.id), '編輯') + remove)];
  });
  main.insertAdjacentHTML('beforeend', '<section class="panel" id="credential-management">' +
    '<header class="panel-body"><div class="tool-row"><h2 class="panel-title">共用登入資料</h2>' +
    action(path('manage', 'credentials', 'new'), '新增登入資料') + '</div>' + banner + '</header>' +
    table(['名稱', '類型', '使用位置與 SSH 帳號', '建立時間', '操作'], rows) + '</section>');
  const panel = main.querySelector('#credential-management');
  panel.addEventListener('click', async event => {
    const control = event.target.closest('[data-delete-credential]');
    if (!control) return;
    const credential = byId('credentials', control.dataset.deleteCredential);
    if (!credential || !window.confirm('確定要刪除「' + credential.name + '」？')) return;
    control.disabled = true;
    alert(panel, '');
    try {
      await api('config/credentials/' + encodeURIComponent(credential.id), 'DELETE');
      if (config?.credentials) config.credentials = config.credentials.filter(item => item.id !== credential.id);
      if (main.isConnected) {
        management(main, 'credentials');
        alert(main.querySelector('#credential-management'), '已刪除「' + credential.name + '」。', false);
      }
    } catch (error) {
      alert(panel, error.message);
    } finally {
      control.disabled = false;
    }
  });
}

// 顯示現有環境，並提供新增環境的表單。
function environmentSettings(main) {
  main.insertAdjacentHTML('beforeend', panel('<h2 class="panel-title">環境</h2><div class="pills settings-body">' +
    config.environments.map(envBadge).join('') + '</div><form id="environment" class="form-actions">' + banner +
    '<label class="field"><span>環境名稱</span><input class="form-control" name="name" required></label><div class="form-actions">' +
    button('新增環境') + '</div></form>'));
  attachSubmit(main.querySelector('#environment'), async data => {
    await api('environments', 'PUT', data);
    config = await api('config');
    management(main, 'environments');
    alert(main.querySelector('#environment'), '已新增環境。', false);
  });
}

// 提供主機 JSON 的匯入和匯出操作。
function hostJsonSettings(main) {
  main.insertAdjacentHTML('beforeend', panel('<h2 class="panel-title">主機 JSON</h2><form id="import" class="form-actions">' + banner +
    '<label class="field"><span>選擇設定檔</span><input class="form-control" type="file" name="file" accept=".json,application/json" required></label><div class="form-actions actions">' +
    button('匯入') + anchor('/api/hosts/export', '匯出主機 JSON', 'btn btn-outline-secondary') + '</div></form>'));
  attachSubmit(main.querySelector('#import'), async data => {
    const records = JSON.parse(await data.file.text());
    await api('hosts/import', 'POST', records);
    config = await api('config');
    main.querySelector('#import').reset();
    alert(main.querySelector('#import'), '已匯入主機設定。', false);
  });
}

// 依目前設定顯示三個管理入口與該分區的項目。
function management(main, kind, id, type) {
  if (!admin()) return missing(main);
  const section = kind || 'hosts';
  const active = managementSections.find(group => group.sections.includes(section));
  if (!active) return missing(main);
  if (id) {
    if (!Array.isArray(config[section])) return missing(main);
    return renderEditor(main, section, id, type, path('manage', section));
  }
  const primaryNav = managementSections.map(group =>
    managementLink(group.sections[0], group.label, active.sections[0])).join('');
  const sectionLabels = { ...names, credentials: '共用登入資料', environments: '環境', 'host-json': '主機 JSON' };
  const secondaryNav = active.sections.map(key => managementLink(key, sectionLabels[key], section)).join('');
  main.innerHTML = pageTitle('設定管理', '') + '<nav class="secondary-nav management-sections" aria-label="管理分區">' + primaryNav +
    '</nav><nav class="secondary-nav management-items" aria-label="' + active.label + '設定">' + secondaryNav + '</nav>';
  if (section === 'environments') environmentSettings(main);
  else if (section === 'host-json') hostJsonSettings(main);
  else if (section === 'credentials') credentialManagement(main);
  else managementList(main, section);
}

// 顯示命令步驟的狀態、解析結果和可展開的原始輸出。
function stepDetails(step) {
  const result = step.value === undefined ? '' : '<pre>' + html(typeof step.value === 'string' ? step.value : JSON.stringify(step.value, null, 2)) + '</pre>';
  const output = step.stdout !== undefined ? '<details><summary>原始輸出</summary><p>退出碼 ' + html(step.exitCode) +
    '</p><pre>stdout\n' + html(step.stdout) + '\n\nstderr\n' + html(step.stderr) + '</pre></details>' : '';
  return '<div class="step"><div class="step-title"><strong>' + html(step.name) + '</strong>' + status(step.status) +
    '<small class="muted">' + html(date(step.checkedAt)) + '</small></div>' +
    (step.message ? '<p>' + html(step.message) + '</p>' : '') + result + output + '</div>';
}

// 顯示執行摘要或明細，並更新尚未完成的結果。
async function results(main, id) {
  if (!id) {
    const data = await api('runs');
    main.innerHTML = pageTitle('執行結果', '查看已提交的主機與服務檢查。') + '<section class="panel">' +
      table(['時間', '目標', '提出者', '狀態'], data.map(run => [
        anchor(path('runs', run.id), date(run.createdAt)), html(targets[run.target] + ' · ' + run.resultsCount),
        html(run.submittedBy), status(run.status),
      ])) + '</section>';
    return;
  }
  const run = await api('runs/' + encodeURIComponent(id));
  if (location.hash !== path('runs', id)) return;
  main.innerHTML = pageTitle(targets[run.target] + '執行結果', date(run.createdAt) + ' · ' + run.submittedBy) +
    panel(actionRow(status(run.status) + action(path('runs'), '回到紀錄')) + (run.message ? '<p>' + html(run.message) + '</p>' : '')) +
    run.results.map(result => panel('<div class="tool-row"><h2 class="panel-title">' + html(result.name) +
      (run.target === 'service' ? ' · ' + html(result.hostName) : '') + '</h2>' + actionRow(envBadge(result.env) + status(result.status)) +
      '</div><div class="steps">' + result.steps.map(stepDetails).join('') + '</div>')).join('');
  if (['queued', 'running'].includes(run.status)) {
    refreshTimer = setTimeout(() => {
      if (location.hash === path('runs', id)) void results(main, id).catch(showError);
    }, 1500);
  }
}

// 顯示載入錯誤，登入失效時切換回登入頁。
function showError(error) {
  if (error.status === 401) {
    config = null;
    loginPage(error.message);
    return;
  }
  const main = root.querySelector('#content') || root;
  main.innerHTML = pageTitle('無法載入', error.message) + action(path(''), '回到首頁');
}

// 依網址中的路徑切換頁面，並清除前一頁的更新計時。
async function render() {
  clearTimeout(refreshTimer);
  if (!config) return loginPage();
  const [page = '', one, two, three] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const main = layout(page);
  if (page === '') overview(main);
  else if (page === 'hosts' || page === 'services') inventory(main, page, one);
  else if (page === 'groups') groupPage(main, one, two);
  else if (page === 'manage') management(main, one, two, three);
  else if (page === 'runs') await results(main, one);
  else missing(main);
}

window.addEventListener('hashchange', () => void render().catch(showError));
api('config').then(data => { config = data; return render(); }).catch(error => {
  if (error.status === 401) loginPage();
  else showError(error);
});
