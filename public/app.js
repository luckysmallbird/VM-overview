import { html, button, select, option, options, names, roles, credentialKinds, sshOptions, sshCredentialName, byName, compareNames,
  editorFields, formValue, configureRoster, hostOption, targetPicker, configureTargetPicker, status, statusMessage } from './forms.js?v=2';
import { configureTemplateEditor, templateFormValue, fieldValue } from './template-editor.js?v=2';

const root = document.querySelector('#app');
let config;
let refreshTimer;
const targets = { host: '主機', service: '服務' };
const targetsPerPage = 10;
const templateModes = { ssh: 'SSH Script', http: 'HTTP Request', service: '內建服務檢查' };
const commandSections = ['templates', 'suites'];
const managementSections = [
  { label: '主機與服務', sections: ['hosts', 'services'] },
  { label: '帳號與進階', sections: ['users', 'pacing', 'environments', 'credentials', 'jumps', 'host-json'] },
];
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

// 標籤只反映主機設定，與目前使用者的提權授權分開判斷。
function rootBadge(host) {
  return host?.rootEnabled ? '<span class="pill root-badge" title="此主機已設定 root 提權">root</span>' : '';
}

// 主機名稱旁保留提權標籤，位址由各頁的獨立欄位顯示。
function hostLabel(host, url, prefix = '') {
  if (!host) return '—';
  const name = prefix + host.name;
  return '<span data-sort-value="' + html(host.name) + '">' + (url ? anchor(url, name) : html(name)) + '</span>' + rootBadge(host);
}

// 主機與服務清單共用相同的位址欄位。
function hostAddress(host) {
  return '<span class="host-address">' + html(host?.host || '—') + '</span>';
}

// 在編輯頁及設定引用清單中分行顯示名稱和位址。
function hostContext(host, label) {
  return label + '<div class="muted">主機位址 ' + hostAddress(host) + '</div>';
}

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
    if (result.diagnosis) error.diagnosis = result.diagnosis;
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
const pageTitle = (title, description, host) => '<h1 class="page-title">' + (host ? hostLabel(host) : html(title)) + '</h1>' +
  (description ? '<p class="page-intro">' + html(description) + '</p>' : '');
// 將頁面內容包在共用樣式的面板內。
const panel = content => '<section class="panel panel-body">' + content + '</section>';
// 將同一組操作按鈕或連結排在一起。
const actionRow = content => '<div class="actions">' + content + '</div>';

// 分頁時只更新表格內容，保留欄位標題及鍵盤焦點。
function tableRows(rows) {
  return rows.map(cells => '<tr>' + cells.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('');
}

// 短欄位保留固定寬度，名稱與內容欄平均分配剩餘空間。單位為 rem。
const columnWidths = {
  主機位址: 12, 環境: 6, 服務數: 6, '服務 Port': 7, 操作: 9,
  類型: 9, 建立時間: 15, 時間: 15, 結果: 7, 狀態: 9, 執行者: 6,
  序號: 5, 匯入結果: 8, 設定內容: 18, 目標與發布狀態: 17,
};

// 自訂輸出欄位可與系統欄位同名，依位置區分並允許長標題換行。
function table(headings, rows, { initial = 0, descending = false, actions = false, sortable = true,
  outputStart = headings.length, outputEnd = headings.length, hasIPv6 = false } = {}) {
  if (!rows.length) return blank('目前沒有資料');
  const widths = headings.map((heading, index) => {
    if (index >= outputStart && index < outputEnd) return undefined;
    if (heading === '主機位址' && (hasIPv6 || rows.some(row => row[index].includes(':')))) return 26;
    return columnWidths[heading];
  });
  const minWidth = widths.reduce((sum, width) => sum + (width ?? 9), 0);
  const columns = widths.map(width => width ? '<col style="width:' + width + 'rem">' : '<col>').join('');
  const headers = headings.map((heading, index) => {
    const label = '<span>' + html(heading) + '</span>';
    if (!sortable || (actions && index === headings.length - 1)) return '<th scope="col">' + label + '</th>';
    const direction = index === initial ? ' aria-sort="' + (descending ? 'descending' : 'ascending') + '"' : '';
    return '<th scope="col"' + direction + '><button type="button" data-sort-column>' + label + '</button></th>';
  });
  return '<div class="table-responsive"><table class="table" style="min-width:' + minWidth + 'rem">' +
    '<colgroup>' + columns + '</colgroup><thead><tr>' +
    headers.join('') +
    '</tr></thead><tbody>' + tableRows(rows) +
    '</tbody></table></div>';
}

// 以原始時間及名稱排序，避免日期格式和 root 標籤影響比較。
function cellValue(cell) {
  const time = cell.querySelector('time');
  if (time) return Date.parse(time.dateTime);
  const value = cell.querySelector('[data-sort-value]')?.dataset.sortValue ?? cell.textContent.trim();
  if (!value || value === '—' || value === '未記錄' || value === '位址未記錄') return null;
  return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
}

// 更新欄位標題的排序方向，供一般清單及分頁清單共用。
function changeSort(header) {
  const table = header.closest('table');
  const direction = header.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
  table.querySelector('th[aria-sort]')?.removeAttribute('aria-sort');
  header.setAttribute('aria-sort', direction);
  return direction;
}

// 數字依大小比較，其他欄位沿用名稱的自然排序。
function compareValues(a, b, direction) {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : compareNames(a, b);
  return direction === 'ascending' ? order : -order;
}

// 移動已有的表格列，保留篩選結果、連結及操作按鈕的事件。
function sortTable(header) {
  const body = header.closest('table').tBodies[0];
  const direction = changeSort(header);
  const rows = Array.from(body.rows, row => ({ row, value: cellValue(row.cells[header.cellIndex]) }));
  rows.sort((a, b) => compareValues(a.value, b.value, direction));
  body.append(...rows.map(item => item.row));
}

root.addEventListener('click', event => {
  const button = event.target.closest('button[data-sort-column]');
  if (button && !button.closest('[data-host-list]')) sortTable(button.closest('th'));
});

// 產生標示 DEV、NXT、PRD 等環境的標籤。
function envBadge(env) {
  return '<span class="pill env-' + html(env.toLowerCase()) + '">' + html(env) + '</span>';
}

// 建立共用側欄和內容區，並接上登出操作。
function layout(page, section) {
  const nav = [['', '總覽'], ['hosts', '主機'], ['services', '服務'], ['groups', '群組']];
  if (admin()) nav.push(['script', 'Script', path('manage', commandSections[0])]);
  nav.push(['runs', '執行結果']);
  if (admin()) nav.push(['manage', '管理']);
  // 命令設定沿用原網址，清單與編輯頁都標示 Script。
  const current = page === 'manage' && commandSections.includes(section) ? 'script' : page;
  const links = nav.map(([key, label, url = path(key)]) =>
    '<a href="' + url + '"' + (current === key ? ' aria-current="page"' : '') + '>' + label + '</a>').join('');
  root.innerHTML = '<div class="layout"><aside class="sidebar">' + brand() +
    '<nav class="navlinks" aria-label="主選單">' + links + '</nav><div class="account"><strong>' + html(config.user.username) +
    '</strong><small>' + html(roles[config.user.role]) + '</small><button class="btn btn-outline-secondary" id="logout" type="button">登出</button>' +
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
function loginPage(message = '', warning = true) {
  root.innerHTML = '<main class="login-wrap"><section class="login-card panel panel-body">' + brand() +
    '<h1>登入</h1><p class="muted">使用帳號查看主機與服務。</p>' + banner +
    '<form id="login"><label class="field"><span>帳號</span><input class="form-control" name="username" autocomplete="username" required></label>' +
    '<label class="field"><span>密碼</span><input class="form-control" name="password" type="password" autocomplete="current-password" required></label>' +
    button('登入') + '</form></section></main>';
  alert(root, message, warning);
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

// 總覽與主機頁使用相同的環境標籤和複選方式。
function environmentFilters() {
  const filters = [...config.environments].sort(compareNames).map(env =>
    '<button type="button" class="pill env-' + html(env.toLowerCase()) + '" data-env="' + html(env) +
    '" aria-pressed="false">' + html(env) + '</button>').join('');
  return '<div class="pills env-filters" role="group" aria-label="篩選環境">' +
    '<button type="button" class="pill" data-env="" aria-pressed="true">全部</button>' + filters + '</div>';
}

// 以空集合表示全部環境，選取多個環境時取聯集。
function bindEnvironmentFilters(container, draw) {
  const buttons = container.querySelectorAll('.env-filters button');
  const selected = new Set();
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const env = button.dataset.env;
      if (!env) selected.clear();
      else if (selected.has(env)) selected.delete(env);
      else selected.add(env);
      for (const item of buttons) {
        item.setAttribute('aria-pressed', String(item.dataset.env ? selected.has(item.dataset.env) : !selected.size));
      }
      draw();
    });
  }
  return selected;
}

// 依所在主機整理可查看的服務，供清單與搜尋共用。
function servicesByHost() {
  const deployments = new Map();
  for (const service of byName(config.services)) {
    if (!deployments.has(service.hostId)) deployments.set(service.hostId, []);
    deployments.get(service.hostId).push(service);
  }
  return deployments;
}

// 用已載入的設定呈現主機與服務部署關係。
function overview(main) {
  const deployments = servicesByHost();
  const entries = byName(config.hosts).map(host => {
    const services = deployments.get(host.id) || [];
    const labels = services.map(service => anchor(path('services', service.id), service.name, 'pill')).join('');
    const terms = [host.name, host.host || '', host.env, ...services.map(service => service.name)];
    const cells = [hostLabel(host, path('hosts', host.id)), hostAddress(host), envBadge(host.env),
      '<div class="pills">' + (labels || '—') + '</div>'];
    return { cells, env: host.env, terms: terms.map(term => term.toLocaleLowerCase()), count: services.length };
  });
  const rows = entries.map(entry => entry.cells);
  main.innerHTML = pageTitle('主機與服務總覽', '在同一頁查看各環境的主機與服務部署關係。') +
    '<section class="panel"><header class="panel-body overview-tools"><div class="tool-row">' +
    '<div class="inline-count" role="status"><span><strong data-host-count></strong> 台主機</span>' +
    '<span><strong data-service-count></strong> 項服務</span></div>' +
    environmentFilters() + '</div>' +
    '<input aria-label="搜尋主機、位址、環境或服務" id="search" class="search form-control" type="search" placeholder="搜尋主機、位址、環境或服務"></header>' +
    '<div id="overview-table">' + (rows.length ? table(['主機', '主機位址', '環境', '部署的服務'], rows) : '') + '</div>' +
    '<div data-no-results hidden>' + blank('找不到符合的主機或服務') + '</div>' +
    (rows.length ? '' : blank('目前沒有可查看的主機') +
      (admin() ? '<div class="panel-body">' + action(path('manage', 'hosts', 'new'), '新增主機') + '</div>' : '')) + '</section>';
  const search = main.querySelector('#search');
  const listing = main.querySelector('#overview-table');
  const selected = bindEnvironmentFilters(main, draw);
  // 保留每台主機對應的表格列，排序後仍可直接篩選。
  listing.querySelectorAll('tbody tr').forEach((row, index) => {
    entries[index].row = row;
  });

  // 只隱藏不符合條件的列，保留目前的排序和欄位標示。
  function draw() {
    const query = search.value.trim().toLocaleLowerCase();
    let hostCount = 0;
    let serviceCount = 0;
    for (const { row, env, terms, count } of entries) {
      row.hidden = (selected.size > 0 && !selected.has(env)) || !terms.some(term => term.includes(query));
      if (row.hidden) continue;
      hostCount += 1;
      serviceCount += count;
    }
    main.querySelector('[data-host-count]').textContent = hostCount;
    main.querySelector('[data-service-count]').textContent = serviceCount;
    listing.hidden = !hostCount;
    main.querySelector('[data-no-results]').hidden = hostCount > 0 || !entries.length;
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
  if (!allowedToRun()) {
    container.insertAdjacentHTML('beforeend', panel('<p class="muted">此帳號可查看既有結果。執行查詢需要操作權限。</p>'));
    return;
  }
  const key = target === 'host' ? 'hosts' : 'services';
  const groups = config.groups.filter(group => group.target === target);
  if (!config[key].length) {
    container.insertAdjacentHTML('beforeend', panel('<p class="muted">目前沒有可執行的' + targets[target] + '。</p>' +
      (admin() ? action(path('manage', key, 'new'), '新增' + targets[target]) : '')));
    return;
  }
  const picker = record ? '<input type="hidden" name="selection" value="' + html('single:' + record.id) + '">'
    : targetPicker(config, target, 'selection', '執行目標', [], groups);
  container.insertAdjacentHTML('beforeend', panel(
    '<h2 class="panel-title">' + (target === 'host' ? '查詢主機' : '檢查服務') + '</h2><form id="run-form">' + banner +
    '<div class="form-grid form-actions">' + picker +
    select('preset', '命令模板或命令群', []) +
    '<p class="full muted" data-run-help role="status"></p>' +
    '<p class="full muted" data-run-plan role="status" hidden></p>' +
    '<details class="full run-reasons" hidden><summary>為什麼有些命令不能執行？</summary><ul></ul></details></div><div class="form-actions">' +
    button(target === 'host' ? '執行查詢' : '執行檢查') + '</div></form>'));
  const form = container.querySelector('#run-form');
  const selectTarget = configureTargetPicker(form);
  const selection = form.querySelector('[data-picker]') || form.elements.selection;
  const preset = form.elements.preset;
  const submit = form.querySelector('button[type="submit"]');
  const help = form.querySelector('[data-run-help]');
  const plan = form.querySelector('[data-run-plan]');
  let estimate;
  const restrictions = form.querySelector('.run-reasons');
  let fromShortcut = false;
  let version = 0;
  // 拆開下拉選項中的類型與 ID。
  const split = value => [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
  // 同一台主機只計一次間隔，最後一台完成後不再等待。
  function showPlan() {
    plan.hidden = !preset.value || !estimate;
    if (plan.hidden) return;
    const [mode, id] = split(preset.value);
    const commands = mode === 'suite' ? byId('suites', id)?.templates.length : 1;
    if (!commands || !estimate.hosts) {
      plan.hidden = true;
      return;
    }
    const { hosts, targets, seconds } = estimate;
    const total = (hosts - 1) * seconds;
    const duration = total >= 60 ? Math.floor(total / 60) + ' 分' + (total % 60 ? ' ' + total % 60 + ' 秒' : '') : total + ' 秒';
    plan.textContent = hosts + ' 台主機 · ' + targets * commands + ' 次命令 · ' +
      (total ? '每台完成後等 ' + seconds + ' 秒，合計等待 ' + duration + '（另計排隊和執行時間）' : '單台主機，另計排隊和執行時間');
  }
  // 將個別目標或群組轉成查詢 API 的格式。
  function requested(value) {
    const [mode, id] = split(value);
    return { target, ...(mode === 'group' ? { groupId: id } : { ids: [id] }) };
  }
  // 依所選目標向後端取得可執行的選項，排除已過期的回應。
  async function loadOptions() {
    const request = ++version;
    const autoSelect = !fromShortcut;
    fromShortcut = false;
    preset.innerHTML = option('', '請選擇', '');
    preset.disabled = true;
    plan.hidden = true;
    estimate = undefined;
    submit.disabled = true;
    restrictions.hidden = true;
    restrictions.open = false;
    alert(form, '');
    const value = record ? selection.value : selection.querySelector('input:checked')?.value;
    if (!value) {
      help.textContent = '先選擇單一目標或已儲存的群組。';
      return;
    }
    help.textContent = '正在載入可用命令…';
    try {
      const { options: available, reasons, hosts, targets: targetCount, seconds } = await api('runs/options', 'POST', requested(value));
      if (request !== version) return;
      estimate = { hosts, targets: targetCount, seconds };
      const choices = byName(available).map(item => [item.type + ':' + item.id,
        item.name + (item.type === 'suite' ? '（命令群）' : '') + (item.elevated ? '（root）' : '')]);
      const current = choices.length === 1 && autoSelect ? choices[0][0] : '';
      preset.innerHTML = option('', '請選擇', current) + options(choices, current);
      preset.disabled = !choices.length;
      submit.disabled = !current;
      showPlan();
      help.textContent = choices.length ? '可執行 ' + choices.length + ' 項。' + (current ? '' : '請選擇命令模板或命令群。')
        : '此目標沒有可執行的命令。' + (reasons.length ? '' : '請確認管理員已發布適用的模板。');
      restrictions.hidden = !reasons.length;
      restrictions.open = !choices.length;
      restrictions.querySelector('ul').innerHTML = reasons.map(reason => '<li>' + html(reason) + '</li>').join('');
    } catch (error) {
      if (request !== version) return;
      help.textContent = '重新選擇目標可再載入命令。';
      alert(form, error.message);
    }
  }
  selection.addEventListener('change', event => {
    if (event.target.name === 'selection') void loadOptions();
  });
  preset.addEventListener('change', () => {
    submit.disabled = !preset.value;
    showPlan();
  });
  void loadOptions();
  attachSubmit(form, async data => {
    if (!data.preset) throw new Error('請先選擇可執行的命令。');
    const [mode, command] = split(data.preset);
    selection.disabled = preset.disabled = true;
    try {
      const response = await api('runs', 'POST', { ...requested(data.selection),
        ...(mode === 'suite' ? { suiteId: command } : { templateId: command }) });
      location.hash = path('runs', response.id);
    } finally {
      selection.disabled = preset.disabled = false;
    }
  });

  // 從清單進入時只選目標，命令需由使用者自行選擇。
  return value => {
    if (selection.disabled) return;
    if (value) {
      fromShortcut = true;
      selectTarget(value);
    }
    form.closest('.panel').scrollIntoView({ block: 'start' });
    form.querySelector('input[type=search]').focus({ preventScroll: true });
  };
}

// 先比對全部可見目標，再依目前的排序取出這一頁。
function targetPage(entries, { query, environments, rootOnly, port, page, column, direction }) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = entries.filter(({ host, record, keywords }) =>
    (!environments.size || environments.has(host.env)) && (!rootOnly || host.rootEnabled) &&
    (!port || String(record.port) === port) &&
    terms.every(term => keywords.some(value => value.includes(term))));
  matches.sort((a, b) => compareValues(a.values[column], b.values[column], direction));
  const start = page * targetsPerPage;
  return { rows: matches.slice(start, start + targetsPerPage), total: matches.length, start };
}

// 主機和服務共用分頁與排序，依目標類型提供不同的篩選條件。
function targetList(main, key, target) {
  const label = targets[target];
  const isHost = target === 'host';
  if (!config[key].length) {
    main.insertAdjacentHTML('beforeend', panel(blank('目前沒有可查看的' + label)));
    return;
  }
  const deployments = isHost ? servicesByHost() : null;
  const entries = byName(config[key]).map(record => {
    const host = isHost ? record : hostFor(record);
    const services = deployments?.get(host.id) || [];
    const keywords = [record.name, host.name, host.host || '', host.env, ...services.map(service => service.name)];
    if (!isHost && record.port) keywords.push(String(record.port));
    const values = isHost ? [host.name, host.host || null, host.env, services.length]
      : [record.name, host.name, host.host || null, record.port ?? null, host.env];
    return { record, host, keywords: keywords.map(value => value.toLocaleLowerCase()), values };
  });
  const rows = items => items.map(({ record, host, values }) => {
    const name = hostLabel(host, path('hosts', host.id));
    const cells = isHost ? [name, hostAddress(host), envBadge(host.env), String(values[3])]
      : [anchor(path(key, record.id), record.name), name, hostAddress(host), html(record.port ?? '—'), envBadge(host.env)];
    if (allowedToRun()) cells.push('<button type="button" class="btn btn-outline-secondary script-action" data-run-target="' +
      html('single:' + record.id) + '">執行 Script</button>');
    return cells;
  });
  const headings = isHost ? ['主機', '主機位址', '環境', '服務數'] : ['服務', '所在主機', '主機位址', '服務 Port', '環境'];
  if (allowedToRun()) headings.push('操作');
  const hint = isHost ? '搜尋主機、IP、環境或服務，例如 PRD nginx' : '搜尋服務、主機、IP、環境或 Port';
  const extra = isHost ? '<label class="check"><input type="checkbox" data-root-only>只看可用 root</label>'
    : '<input type="search" class="form-control" data-port-filter aria-label="服務 Port（精確比對）" placeholder="服務 Port（精確）" inputmode="numeric">';
  main.insertAdjacentHTML('beforeend', '<section class="panel" data-host-list><header class="panel-body overview-tools">' +
    '<div class="tool-row"><span class="muted" role="status" data-host-range></span>' + environmentFilters() + '</div>' +
    '<div class="host-search"><input type="search" class="form-control" aria-label="' + hint + '" placeholder="' + hint + '">' + extra +
    '<button type="button" class="btn btn-outline-secondary" data-clear-hosts>清除篩選</button></div></header>' +
    table(headings, rows(entries.slice(0, targetsPerPage)), { actions: allowedToRun(), hasIPv6: entries.some(({ host }) => host.host?.includes(':')) }) +
    '<div data-no-hosts hidden>' + blank('找不到符合條件的' + label, '請調整關鍵字或清除篩選。') + '</div>' +
    '<div class="panel-body actions host-pagination" data-host-pages>' +
    '<button type="button" class="btn btn-outline-secondary" data-previous>上一頁</button>' +
    '<span class="muted" data-page-number></span>' +
    '<button type="button" class="btn btn-outline-secondary" data-next>下一頁</button></div></section>');
  const list = main.querySelector('[data-host-list]');
  const search = list.querySelector('input[type=search]');
  const rootOnly = list.querySelector('[data-root-only]');
  const port = list.querySelector('[data-port-filter]');
  const previous = list.querySelector('[data-previous]');
  const next = list.querySelector('[data-next]');
  const clear = list.querySelector('[data-clear-hosts]');
  const environments = bindEnvironmentFilters(list, firstPage);
  let page = 0;
  let column = 0;
  let direction = 'ascending';

  // 切換條件或排序時回到第一頁，避免停留在超出範圍的頁面。
  function firstPage() {
    page = 0;
    draw();
  }

  function draw() {
    const result = targetPage(entries, { query: search.value, rootOnly: rootOnly?.checked, port: port?.value.trim(),
      environments, page, column, direction });
    const end = result.start + result.rows.length;
    list.querySelector('tbody').innerHTML = tableRows(rows(result.rows));
    list.querySelector('.table-responsive').hidden = !result.total;
    list.querySelector('[data-no-hosts]').hidden = Boolean(result.total);
    const unit = isHost ? '台' : '項';
    list.querySelector('[data-host-range]').textContent = result.total
      ? '第 ' + (result.start + 1) + '–' + end + ' ' + unit + '，共 ' + result.total + ' ' + unit
      : '符合條件的' + label + '共 0 ' + unit;
    const pageCount = Math.ceil(result.total / targetsPerPage);
    list.querySelector('[data-host-pages]').hidden = pageCount <= 1;
    list.querySelector('[data-page-number]').textContent = '第 ' + (page + 1) + ' / ' + pageCount + ' 頁';
    previous.disabled = page === 0;
    next.disabled = end >= result.total;
    clear.disabled = !search.value && !rootOnly?.checked && !port?.value && !environments.size;
  }

  search.addEventListener('input', firstPage);
  rootOnly?.addEventListener('change', firstPage);
  port?.addEventListener('input', firstPage);
  clear.addEventListener('click', () => {
    search.value = '';
    if (rootOnly) rootOnly.checked = false;
    if (port) port.value = '';
    list.querySelector('[data-env=""]').click();
    search.focus();
  });
  previous.addEventListener('click', () => { page -= 1; draw(); });
  next.addEventListener('click', () => { page += 1; draw(); });
  list.querySelectorAll('button[data-sort-column]').forEach(button => {
    button.addEventListener('click', () => {
      const header = button.closest('th');
      column = header.cellIndex;
      direction = changeSort(header);
      firstPage();
    });
  });
  draw();
}

// 顯示主機或服務清單，指定 ID 時切換至明細。
function inventory(main, key, id, groupId) {
  const target = key === 'hosts' ? 'host' : 'service';
  if (groupId) {
    const group = byId('groups', groupId);
    if (!allowedToRun() || group?.target !== target) return missing(main);
  }
  if (id) {
    const record = byId(key, id);
    if (!record) return missing(main);
    const host = target === 'host' ? record : hostFor(record);
    const services = target === 'host' ? byName(config.services.filter(service => service.hostId === id)) : [];
    const details = '<dl class="facts">' +
      (target === 'service' ? '<dt>所在主機</dt><dd>' + hostLabel(host, path('hosts', host.id)) + '</dd>' +
        '<dt>服務 Port</dt><dd>' + html(record.port ?? '—') + '</dd>' : '') +
      '<dt>主機位址</dt><dd>' + hostAddress(host) + '</dd><dt>環境</dt><dd>' + envBadge(host.env) + '</dd>' +
      (target === 'host' ? '<dt>部署的服務</dt><dd class="pills">' +
        (services.map(service => anchor(path('services', service.id), service.name, 'pill')).join('') || '—') + '</dd>'
      : (record.check ? '<dt>檢查方式</dt><dd>' + html({ http: 'HTTP', systemd: 'SSH / systemd', pm2: 'SSH / PM2', custom: '自訂命令模板' }[record.check]) +
          '</dd><dt>檢查目標</dt><dd>' + html(record.address) + '</dd>' +
          (record.pm2Home ? '<dt>PM2_HOME</dt><dd>' + html(record.pm2Home) + '</dd>' : '') : '')) + '</dl>';
    main.innerHTML = pageTitle(record.name, targets[target] + '明細', target === 'host' ? host : null) + panel(details +
      actionRow(action(path(key), '回到清單') + (admin() ? action(path('manage', key, id), '編輯設定') : '')));
    runForm(main, target, record);
    return;
  }
  const add = admin() ? anchor(path('manage', key, 'new'), '新增' + targets[target], 'btn btn-primary') : '';
  const jump = allowedToRun() && config[key].length
    ? '<button type="button" class="btn btn-outline-secondary" data-jump-run>前往執行命令</button>' : '';
  main.innerHTML = '<div class="tool-row">' + pageTitle(targets[target] + '清單') + (jump ? actionRow(jump + add) : add) + '</div>' +
    '<p class="page-intro">瀏覽詳細資料，或選擇單一目標及群組執行。</p>';
  targetList(main, key, target);
  const showRun = runForm(main, target);
  if (jump) {
    main.querySelector('[data-jump-run]').addEventListener('click', () => showRun());
    main.querySelector('[data-host-list]').addEventListener('click', event => {
      const button = event.target.closest('[data-run-target]');
      if (button) showRun(button.dataset.runTarget);
    });
    if (groupId) showRun('group:' + groupId);
  }
}

// 顯示查無資料的提示及返回首頁的連結。
function missing(main) {
  main.innerHTML = pageTitle('找不到資料', '這筆資料可能已變更，或目前帳號沒有查看權限。') + action(path(''), '回到首頁');
}

// 第一次展開時才建立表格，收合後保留使用者選擇的排序。
function groupMemberTable(type, members) {
  const headings = type === 'host' ? ['主機', '主機位址'] : ['服務', '所在主機', '主機位址'];
  const rows = members.map(({ record, host }) => {
    const cells = [hostLabel(host), hostAddress(host)];
    return type === 'host' ? cells : [html(record.name), ...cells];
  });
  return table(headings, rows);
}

// 顯示主機群組與服務群組，或開啟指定群組的編輯表單。
function groupPage(main, target, id) {
  if (target && id) {
    if (!allowedToRun() || !targets[target]) return missing(main);
    return renderEditor(main, 'groups', id, target, path('groups'));
  }
  main.innerHTML = pageTitle('群組') + banner +
    '<div class="group-search"><input class="form-control" type="search" aria-label="搜尋群組" ' +
    'placeholder="搜尋群名、主機、服務或 IP"><span class="muted" role="status"></span></div>';
  const search = main.querySelector('.group-search input');
  const count = main.querySelector('.group-search [role="status"]');
  const entries = [];
  let active = null;

  // 在兩個分區之間共用展開狀態，避免多份成員清單占滿頁面。
  function closeGroup() {
    if (!active) return;
    active.button.setAttribute('aria-expanded', 'false');
    active.panel.hidden = true;
    active = null;
  }

  for (const type of Object.keys(targets)) {
    const items = byName(config.groups.filter(group => group.target === type));
    const groups = items.map((group, index) => {
      const run = allowedToRun() ? action(path(type === 'host' ? 'hosts' : 'services', 'run-group', group.id), '執行 Script') : '';
      const edit = allowedToRun() && (admin() || group.owner === config.user.id)
        ? action(path('groups', type, group.id), '編輯') + deleteControl('groups', group) : '';
      const controls = run || edit ? actionRow(run + edit) : '';
      const panelId = 'group-' + type + '-' + index;
      return '<div class="group-members"><div class="group-row">' +
        '<button type="button" class="group-toggle" aria-expanded="false" aria-controls="' + panelId + '">' +
        '<strong>' + html(group.name) + '</strong><span class="pill">' + group.members.length + ' 個成員</span>' +
        '<span class="group-show">查看成員</span><span class="group-hide">收合成員</span></button>' +
        controls + '</div><div id="' + panelId + '" class="group-list" hidden></div></div>';
    });
    main.insertAdjacentHTML('beforeend', '<section class="panel" data-group-type="' + type + '"><header class="panel-body tool-row"><h2 class="panel-title">' +
      targets[type] + '群組</h2>' + (allowedToRun() ? action(path('groups', type, 'new'), '新增群組') : '') + '</header>' +
      groups.join('') + (items.length ? '<div data-group-empty hidden>' + blank('沒有符合條件的群組') + '</div>'
        : blank('目前沒有資料')) + '</section>');
    const section = main.querySelector('[data-group-type="' + type + '"]');
    section.querySelectorAll('.group-members').forEach((row, index) => {
      const group = items[index];
      const records = group.members.map(id => byId(type === 'host' ? 'hosts' : 'services', id) || { name: '—' });
      const members = byName(records).map(record => ({ record, host: type === 'host' ? record : hostFor(record) }));
      const terms = [group.name, ...members.flatMap(({ record, host }) => [record.name, host?.name, host?.host])];
      const button = row.querySelector('.group-toggle');
      const panel = row.querySelector('.group-list');
      const entry = { row, button, panel, terms: terms.filter(Boolean).map(term => term.toLocaleLowerCase()) };
      entries.push(entry);
      button.addEventListener('click', () => {
        const opening = active !== entry;
        closeGroup();
        if (!opening) return;
        if (!panel.firstElementChild) panel.innerHTML = groupMemberTable(type, members);
        panel.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        active = entry;
        button.scrollIntoView({ block: 'nearest' });
      });
    });
  }

  // 搜尋只篩選群組，展開後仍顯示該群的完整成員。
  function filterGroups() {
    const query = search.value.trim().toLocaleLowerCase();
    let visible = 0;
    for (const { row, terms } of entries) {
      row.hidden = !terms.some(term => term.includes(query));
      if (!row.hidden) visible += 1;
    }
    if (active?.row.hidden) closeGroup();
    count.textContent = visible + ' 個群組';
    for (const empty of main.querySelectorAll('[data-group-empty]')) {
      empty.hidden = Boolean(empty.parentElement.querySelector('.group-members:not([hidden])'));
    }
  }
  search.addEventListener('input', filterGroups);
  filterGroups();
  attachDelete(main, 'groups', () => {
    groupPage(main);
    const next = main.querySelector('.group-search input');
    next.value = search.value;
    next.dispatchEvent(new Event('input'));
  });
}

// 在同頁新增 SSH 或提權 的登入資料，成功後選用該筆資料。
function configureCredentialPicker(form, credentialForm, elevation = false) {
  const picker = form.querySelector(elevation ? '[data-credential-picker="elevation"]' : '[data-credential-picker="ssh"]');
  const method = form.elements[elevation ? 'elevationMode' : 'sshMethod'];
  const selection = form.elements[elevation ? 'elevationCredentialId' : 'credentialId'];
  const fields = picker.querySelector('[data-ssh-fields]');
  const add = picker.querySelector('[data-add-ssh]');
  const cancel = picker.querySelector('[data-cancel-ssh]');
  const feedback = picker.querySelector('[data-ssh-feedback]');
  const empty = picker.querySelector('[data-ssh-empty]');
  const save = form.querySelector('[data-save-settings]');
  const name = credentialForm.elements.name;
  const password = fields.querySelector('[data-ssh-password]');
  const key = fields.querySelector('[data-ssh-key]');
  const selectedKind = () => method.value;
  const needsPassword = () => ['su', 'sudo'].includes(method.value);
  const selections = new Map([[selectedKind(), selection.value]]);
  const credentials = config.credentials;
  let suggestedName = '';
  method.options[0].disabled = true;

  // 只更新自動帶入的名稱，保留使用者自己輸入的內容。
  function updateSuggestedName() {
    const previous = suggestedName;
    suggestedName = sshCredentialName(form.elements.name.value, form.elements.username.value, selectedKind());
    if (name.value === previous) name.value = suggestedName;
  }

  // 依目前方式更新下拉選項，以及新增區塊裡可用的欄位。
  function updateFields() {
    const kind = selectedKind();
    const choices = sshOptions(credentials, kind);
    const selected = selections.get(kind) || '';
    selection.innerHTML = option('', '請選擇', selected) + options(choices, selected);
    empty.hidden = choices.length > 0;
    if (elevation) {
      const label = kind === 'su' ? 'root 密碼' : 'sudo 密碼';
      const help = {
        off: '一般命令會以 SSH 登入帳號執行。',
        su: '先以 SSH 帳號登入，再用 root 帳號的密碼執行 su root。請先測試提權，再儲存主機設定。',
        sudo: '請選用 SSH 登入帳號執行 sudo 時所需的密碼。',
        passwordless: '主機須允許此 SSH 帳號免密碼執行 sudo。',
      };
      form.querySelector('[data-elevation-help]').textContent = help[kind];
      selection.closest('label').querySelector('span').textContent = label;
      add.textContent = fields.querySelector('legend').textContent = '新增 ' + label;
      password.querySelector('span').textContent = label;
      picker.hidden = !needsPassword();
      selection.disabled = picker.hidden;
      return;
    }
    const usesKey = kind === 'privateKey';
    password.hidden = usesKey;
    password.querySelector('input').disabled = usesKey;
    key.hidden = !usesKey;
    for (const field of key.querySelectorAll('input, textarea')) field.disabled = !usesKey;
  }

  // 開啟或收合新增區塊，讓兩個表單可以分開儲存。
  function showFields(open) {
    fields.hidden = !open;
    fields.disabled = !open;
    save.disabled = Boolean(form.querySelector('[data-ssh-fields]:not([hidden])'));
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
    if (elevation && !fields.hidden) showFields(false);
    else if (!fields.hidden) {
      name.value = draftName;
      updateSuggestedName();
    }
    feedback.hidden = true;
    alert(fields, '');
    updateFields();
  });
  selection.addEventListener('change', () => {
    selections.set(selectedKind(), selection.value);
    feedback.hidden = true;
  });
  credentialForm.addEventListener('submit', async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(credentialForm));
    const kind = selectedKind();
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
      if (config?.credentials && config.credentials !== credentials &&
          !config.credentials.some(item => item.id === id)) config.credentials.push(record);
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
      selection.disabled = elevation && !needsPassword();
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

// 只送出所選提權方式的憑證，避免將舊密碼帶入另一種方式。
function applyElevation(data) {
  const { elevationMode: mode, elevationCredentialId: id } = data;
  if (['su', 'sudo'].includes(mode) && !id) {
    throw new Error('請先選擇或新增 ' + (mode === 'su' ? 'root' : 'sudo') + ' 密碼。');
  }
  data.sudo = mode === 'sudo' || mode === 'passwordless';
  data.sudoCredentialId = mode === 'sudo' ? id : '';
  if (mode === 'su') data.suCredentialId = id;
  delete data.elevationMode;
  delete data.elevationCredentialId;
}

// 顯示提權測試的各個階段，讓管理員確認密碼是否已傳送。
function elevationSummary(diagnosis) {
  const login = diagnosis.sshConnected ? 'SSH 已登入' : 'SSH 未連線';
  const prompt = diagnosis.promptMatched ? '已收到指定提示' : '未收到指定提示';
  const password = diagnosis.passwordSent ? '密碼已送出' : '密碼未送出';
  const auth = diagnosis.usesPassword ? prompt + ' · ' + password : '免密碼模式';
  return [login, auth, '退出碼 ' + (diagnosis.exitCode ?? '未取得')].join(' · ');
}

// 使用已確認的主機指紋獨立測試提權，避免顯示過期結果。
function configureElevationTest(form, verifySsh) {
  const section = form.querySelector('[data-elevation-settings]');
  const button = section.querySelector('[data-test-elevation]');
  const status = section.querySelector('[data-elevation-status]');
  const feedback = section.querySelector('[data-elevation-feedback]');
  let pending = false;
  // 辨識會影響提權測試的 SSH 路徑、登入與提權欄位。
  const signature = () => {
    const data = formValue(form);
    return JSON.stringify([data.host, data.port, data.jumps, data.username, data.credentialId,
      data.fingerprint, data.elevationMode, data.elevationCredentialId]);
  };
  let current = signature();
  // 更新按鈕可用狀態，連線資料有變更時清除先前結果。
  function sync() {
    button.disabled = pending || form.elements.elevationMode.value === 'off';
    const updated = signature();
    if (updated === current) return;
    current = updated;
    status.hidden = true;
    alert(feedback, '');
  }
  form.addEventListener('input', sync);
  form.addEventListener('change', sync);
  form.addEventListener('click', sync);
  button.addEventListener('click', async () => {
    if (pending) return;
    const data = formValue(form);
    const atStart = signature();
    alert(feedback, '');
    try {
      if (!data.username?.trim() || !data.credentialId) throw new Error('請先填寫 SSH 登入帳號並選擇登入資料。');
      verifySsh(data);
      applyElevation(data);
      pending = true;
      sync();
      status.hidden = false;
      const method = data.suCredentialId ? 'su root' : 'sudo';
      status.textContent = '正在測試 ' + method + ' 提權…';
      const result = await api(data.suCredentialId ? 'ssh/su' : 'ssh/sudo', 'POST', { kind: 'hosts', ...data });
      if (signature() === atStart) {
        status.textContent = method + ' 提權成功（UID 0），請儲存主機設定。' + elevationSummary(result.diagnosis);
      }
    } catch (error) {
      if (signature() === atStart) {
        status.hidden = !error.diagnosis;
        if (error.diagnosis) status.textContent = elevationSummary(error.diagnosis);
        alert(feedback, error.message);
      }
    } finally {
      pending = false;
      sync();
    }
  });
  sync();
}

// 依服務檢查方式顯示對應的欄名、範例與連線位置。
function configureServiceEditor(form) {
  const method = form.elements.check;
  const address = form.elements.address;
  const label = address.closest('label').querySelector('span');
  const help = form.querySelector('#service-check-help');
  const pm2Settings = form.querySelector('[data-pm2]');
  address.setAttribute('aria-describedby', help.id);
  // 切換服務檢查方式的輸入格式與說明。
  function update() {
    const http = method.value === 'http';
    const custom = method.value === 'custom';
    const pm2 = method.value === 'pm2';
    pm2Settings.hidden = !pm2;
    form.elements.pm2Home.disabled = !pm2;
    if (pm2) pm2Settings.open = Boolean(form.elements.pm2Home.value);
    if (pm2) {
      label.textContent = 'PM2 程序名稱';
      address.placeholder = 'api-server';
      address.type = 'text';
      address.required = true;
      help.textContent = '填入 pm2 list 的 name 欄位。從「服務」頁面執行「服務健康檢查」時，會以 SSH 登入帳號查詢。同名實例須全部 online 才算健康。';
      return;
    }
    label.textContent = http ? 'HTTP(S) 健康檢查網址' : custom ? '服務目標（選填）' : 'systemd 單元名稱';
    address.placeholder = http ? 'http://web.internal:8080/health' : custom ? 'my-container' : 'nginx.service';
    address.type = http ? 'url' : 'text';
    address.required = !custom;
    help.textContent = http
      ? '網站伺服器會直接連到這個網址。HTTP 2xx 表示健康，重新導向與其他狀態會顯示異常。'
      : custom ? '使用自訂的 SSH 或 HTTP 命令模板執行檢查。可填容器名稱、網址等，模板能透過服務目標變數取得。'
        : '網站透過所選主機的 SSH 路徑查詢 systemd。請填入服務單元名稱，例如 nginx.service。';
  }
  method.addEventListener('change', update);
  update();
}

// 依角色說明權限，並顯示該角色需要的欄位。
function configureUserEditor(form) {
  const role = form.elements.role;
  const grants = form.querySelector('[data-grants]');
  const controls = grants.querySelector('[data-grant-controls]');
  const legacy = grants.querySelector('[data-legacy-role]');
  const keepLegacy = form.elements.keepLegacy;
  const elevated = form.elements.elevated.closest('label');
  const help = form.querySelector('[data-role-help]');
  const search = grants.querySelector('input[type=search]');
  const environment = grants.querySelector('[data-env-filter]');
  const summary = grants.querySelector('[data-grant-summary]');
  const rows = [...grants.querySelectorAll('.grant-host')];

  // 篩選只影響顯示，隱藏的主機及服務仍保留勾選狀態。
  function filter() {
    const query = search.value.trim().toLocaleLowerCase();
    for (const row of rows) {
      row.hidden = (environment.value && environment.value !== row.dataset.env) ||
        !row.textContent.toLocaleLowerCase().includes(query);
    }
    grants.querySelector('[data-empty]').hidden = rows.some(row => !row.hidden);
  }

  // 顯示所有已選項目，包含被搜尋條件隱藏的項目。
  function count(message = '') {
    let hosts = 0;
    let services = 0;
    for (const row of rows) {
      const total = row.querySelectorAll('[data-service-grant]').length;
      const selected = row.querySelectorAll('[data-service-grant]:checked').length;
      row.querySelector('[data-service-count]').textContent = '已選 ' + selected + '／' + total + ' 項服務';
      if (row.querySelector('[data-host-grant]').checked) hosts += 1;
      services += selected;
    }
    summary.textContent = '已授權 ' + hosts + ' 台主機、' + services + ' 項服務' + (message ? ' · ' + message : '');
  }

  // 只在直接勾選主機時全選服務，單選服務只連動其所在主機。
  function toggle(event) {
    const input = event.target;
    const row = input.closest('.grant-host');
    if (!row) return;
    const host = row.querySelector('[data-host-grant]');
    const services = [...row.querySelectorAll('[data-service-grant]')];
    let message = '';
    if (input === host) {
      const selected = services.filter(service => service.checked);
      if (!host.checked && selected.length) {
        const names = selected.map(service => service.closest('label').textContent.trim());
        if (!window.confirm('取消「' + row.dataset.name + '」的主機權限，將一併取消以下服務。\n' + names.join('\n'))) {
          host.checked = true;
          return;
        }
      }
      services.forEach(service => { service.checked = host.checked; });
    } else if (input.checked && !host.checked) {
      host.checked = true;
      message = '已一併授權主機 ' + row.dataset.name;
    }
    for (const service of services) {
      const paused = service.closest('label').querySelector('[data-paused]');
      if (paused) paused.hidden = service.checked;
    }
    count(message);
  }

  // 更新角色的權限說明與專用設定。
  function update() {
    grants.hidden = role.value === 'admin';
    if (legacy) {
      legacy.hidden = legacy.dataset.legacyRole !== role.value;
      if (legacy.hidden) keepLegacy.checked = false;
    }
    controls.hidden = keepLegacy?.checked === true;
    elevated.hidden = role.value !== 'dev';
    help.textContent = {
      admin: '管理員可查看和操作所有環境，也能管理帳號與設定。',
      dev: '操作者可在授權目標執行已發布的命令。主機權限也允許執行該主機適用的命令，root 須另外授權。',
      viewer: '檢視者只能查看已授權的主機、服務及執行結果。',
    }[role.value] || '';
  }
  search.addEventListener('input', filter);
  environment.addEventListener('change', filter);
  controls.addEventListener('change', toggle);
  keepLegacy?.addEventListener('change', update);
  role.addEventListener('change', update);
  filter();
  count();
  update();
}

// 顯示設定表單，處理儲存以及模板解析預覽。
async function renderEditor(main, kind, id, target, back) {
  let item = id === 'new' ? {} : byId(kind, id);
  if (!item || (kind === 'groups' && id !== 'new' && !admin() && item.owner !== config.user.id)) return missing(main);
  if (kind === 'templates') {
    if (!(item.target || target) || !targets[item.target || target]) return missing(main);
    if (id !== 'new') {
      item = await api('templates/' + encodeURIComponent(id));
      if (!main.isConnected) return;
    }
  }
  if (kind === 'services' && !config.hosts.length) {
    main.innerHTML = pageTitle('新增服務', '請先建立服務所在的主機。') + action(path('manage', 'hosts', 'new'), '新增主機');
    return;
  }
  const supportsSsh = kind === 'hosts' || kind === 'jumps';
  const title = (id === 'new' ? '新增' : '編輯') + (['groups', 'templates'].includes(kind) ? targets[item.target || target] : '') + names[kind];
  const description = item.name || item.username || '填寫設定並儲存。';
  let context = '';
  if (id !== 'new' && kind === 'hosts') context = hostContext(item, hostLabel(item));
  if (id !== 'new' && kind === 'services') {
    const host = hostFor(item);
    context = hostContext(host, html(item.name) + ' · ' + hostLabel(host));
  }
  main.innerHTML = pageTitle(title, context ? '' : description) +
    (context ? '<div class="page-intro">' + context + '</div>' : '') +
    panel('<form id="editor">' + banner + '<div class="form-grid">' + editorFields(config, kind, item, item.target || target) +
      '</div><div class="form-actions actions"><button type="submit" class="btn btn-primary" data-save-settings>儲存</button>' +
      action(back, '返回') + '</div></form>' + (supportsSsh ? '<form id="ssh-credential-form"></form>' : '') +
      (kind === 'hosts' ? '<form id="elevation-credential-form"></form>' : ''));
  const form = main.querySelector('#editor');
  configureRoster(form);
  configureTargetPicker(form);
  if (supportsSsh) configureCredentialPicker(form, main.querySelector('#ssh-credential-form'));
  const verifySsh = supportsSsh ? configureSshTest(form, kind) : null;
  if (kind === 'hosts') {
    configureCredentialPicker(form, main.querySelector('#elevation-credential-form'), true);
    configureElevationTest(form, verifySsh);
  }
  if (kind === 'services') configureServiceEditor(form);
  if (kind === 'users') configureUserEditor(form);
  if (kind === 'templates') configureTemplateEditor(form, api, config);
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
  attachSubmit(form, async data => {
    if (kind === 'templates') data = templateFormValue(form);
    verifySsh?.(data);
    if (kind === 'hosts') applyElevation(data);
    delete data.sample;
    delete data.sshMethod;
    const changedOwnPassword = kind === 'users' && id === config.user.id && Boolean(data.password);
    await api('config/' + kind + (id === 'new' ? '' : '/' + encodeURIComponent(id)), id === 'new' ? 'POST' : 'PUT', data);
    if (changedOwnPassword) {
      config = null;
      loginPage('密碼已更新，請使用新密碼重新登入。', false);
      return;
    }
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

// 顯示使用中的關聯，或提供可刪除項目的操作按鈕。
function deleteControl(kind, item) {
  const references = kind === 'credentials' ? item.references : config.references?.[kind]?.[item.id];
  if (references?.length) {
    if (kind === 'credentials') return '<span class="muted">使用中</span>';
    return '<details><summary>使用中（' + references.length + '）</summary>' + byName(references).map(({ target, id, name }) => {
      const url = target === 'groups' ? path('groups', byId('groups', id)?.target, id) : path('manage', target, id);
      const prefix = names[target] + ' ';
      if (target === 'hosts') {
        const host = byId('hosts', id);
        return hostContext(host, hostLabel(host, url, prefix));
      }
      const label = anchor(url, prefix + name);
      if (target !== 'services') return '<div>' + label + '</div>';
      const host = hostFor(byId('services', id));
      return hostContext(host, label + ' · ' + hostLabel(host));
    }).join('') + '</details>';
  }
  return '<button type="button" class="btn btn-outline-secondary" data-delete-id="' + html(item.id) +
    '" aria-label="' + html('刪除 ' + item.name) + '">刪除</button>';
}

// 確認刪除、更新設定清單，並顯示後端的引用檢查結果。
function attachDelete(main, kind, redraw) {
  let deleting = false;
  main.querySelectorAll('[data-delete-id]').forEach(control => control.addEventListener('click', async () => {
    if (deleting) return;
    const item = byId(kind, control.dataset.deleteId);
    const label = kind === 'hosts' ? hostOption(item)
      : kind === 'services' && item ? item.name + ' · ' + hostOption(hostFor(item)) : item?.name;
    if (!item || !window.confirm('確定要刪除「' + label + '」？此操作會移除設定，歷史執行紀錄會保留。')) return;
    deleting = true;
    control.disabled = true;
    alert(main, '');
    try {
      await api('config/' + kind + '/' + encodeURIComponent(item.id), 'DELETE');
      config = await api('config');
      if (main.isConnected) {
        redraw();
        alert(main, '已刪除「' + label + '」。', false);
      }
    } catch (error) {
      if (main.isConnected) alert(main, error.message);
    } finally {
      deleting = false;
      control.disabled = false;
    }
  }));
}

// 依命令群的執行順序列出未發布的模板，方便直接從清單確認。
function commandCells(section, item) {
  const name = html(item.name);
  const target = targets[item.target];
  if (section === 'templates') {
    const mode = item.mode || (item.target === 'service' ? 'service' : 'ssh');
    const detail = html(target + ' · ' + templateModes[mode]);
    if (item.published) return [name, detail + ' · 已發布'];
    return ['<strong class="unpublished">' + name + '</strong>',
      detail + ' · <span class="pill unpublished">未發布</span>'];
  }
  const drafts = item.templates.map(id => byId('templates', id)).filter(template => template && !template.published);
  if (!drafts.length) return [name, html(target)];
  const label = '<strong class="unpublished" data-sort-value="' + name + '">' + name + '</strong> ' +
    '<span class="pill unpublished">' + drafts.length + ' 個未發布</span>';
  return [label, html(target) + '<div class="unpublished command-drafts">' + drafts.map(template => html(template.name)).join('、') + '</div>'];
}

// 顯示管理清單及對應的新增、編輯操作。
function managementList(main, section) {
  const targeted = section === 'templates' || section === 'suites';
  const detailLabel = section === 'templates' ? '目標與發布狀態' : targeted ? '目標與未發布模板'
    : section === 'users' ? '角色與狀態' : section === 'hosts' ? '環境'
    : section === 'services' ? '所在主機' : '位址';
  const rows = byName(config[section]).map(item => {
    const remove = section === 'users' ? '' : deleteControl(section, item);
    const controls = actionRow(action(path('manage', section, item.id), '編輯') + remove);
    if (targeted) return [...commandCells(section, item), controls];
    let detail = item.role || item.env || item.host;
    if (section === 'users') {
      detail = roles[item.role] + (item.active ? ' · 已啟用' : ' · 已停用');
      if (item.role !== 'admin') detail += item.hostIds ? ' · 逐項授權' : ' · 環境授權（' + item.envs.join('、') + '）';
    }
    const label = section === 'hosts' ? hostLabel(item) : html(item.name || item.username);
    if (section === 'hosts') return [label, hostAddress(item), envBadge(item.env), controls];
    if (section === 'services') {
      const host = hostFor(item);
      return [label, hostLabel(host), hostAddress(host), html(item.port ?? '—'), envBadge(host.env), controls];
    }
    return [label, html(detail || '—'), controls];
  });
  const additions = targeted ? Object.keys(targets).map(target =>
    action(path('manage', section, 'new', target), '新增' + targets[target] + names[section])).join('')
    : action(path('manage', section, 'new'), '新增' + names[section]);
  const headings = section === 'hosts' ? ['主機', '主機位址', '環境', '操作']
    : section === 'services' ? ['服務', '所在主機', '主機位址', '服務 Port', '環境', '操作'] : ['名稱', detailLabel, '操作'];
  main.insertAdjacentHTML('beforeend',
    '<section class="panel"><header class="panel-body"><div class="tool-row"><h2 class="panel-title">' + names[section] + '</h2>' + actionRow(additions) + '</div>' + banner +
    (section === 'users' ? '' : '<p class="muted">使用中的資料須先移除或更換相關設定，才能刪除。</p>') + '</header>' +
    table(headings, rows, { actions: true }) + '</section>');
  if (section !== 'users') attachDelete(main, section, () => management(main, section));
}

// 顯示共用登入資料的用途與帳號，提供未使用資料的刪除操作。
function credentialManagement(main) {
  const rows = byName(config.credentials).map(credential => {
    const references = credential.references || [];
    const usage = byName(references).map(({ target, id, name, username }) => {
      const url = path('manage', target, id);
      const host = target === 'hosts' ? byId('hosts', id) : null;
      const label = host ? hostLabel(host, url, names[target] + ' ') : anchor(url, names[target] + ' ' + name);
      const account = label + ' · ' + html(username || '帳號未設定');
      return host ? hostContext(host, account) : '<div>' + account + '</div>';
    }).join('');
    const remove = deleteControl('credentials', credential);
    const created = credential.createdAt
      ? '<time datetime="' + html(credential.createdAt) + '">' + html(date(credential.createdAt)) + '</time>'
      : '<span class="muted">未記錄</span>';
    return [html(credential.name), html(credentialKinds[credential.kind]), usage || '<span class="muted">尚未使用</span>',
      created, actionRow(action(path('manage', 'credentials', credential.id), '編輯') + remove)];
  });
  main.insertAdjacentHTML('beforeend', '<section class="panel" id="credential-management">' +
    '<header class="panel-body"><div class="tool-row"><h2 class="panel-title">共用登入資料</h2>' +
    action(path('manage', 'credentials', 'new'), '新增登入資料') + '</div>' + banner + '</header>' +
    table(['名稱', '類型', '使用位置與 SSH 帳號', '建立時間', '操作'], rows, { actions: true }) + '</section>');
  attachDelete(main, 'credentials', () => management(main, 'credentials'));
}

// 管理員設定全站兩台主機之間的等待時間。
function pacingSettings(main) {
  main.insertAdjacentHTML('beforeend', panel('<h2 class="panel-title">主機間隔</h2>' +
    '<p class="muted">同一台主機的命令會連續執行。全部完成後，才開始計算下一台的等待時間。所有帳號、SSH 測試和 HTTP 查詢都共用此設定。</p>' +
    '<form id="pacing" class="form-actions">' + banner +
    '<label class="field"><span>間隔秒數（60 至 86400）</span><input class="form-control" name="seconds" type="number" min="60" max="86400" required value="' +
    html(config.intervalSeconds ?? 60) + '"></label><div class="form-actions">' + button('儲存間隔') + '</div></form>'));
  const form = main.querySelector('#pacing');
  attachSubmit(form, async data => {
    const result = await api('pacing', 'PUT', data);
    config.intervalSeconds = result.seconds;
    alert(form, '已儲存。每台主機完成後等待 ' + result.seconds + ' 秒。', false);
  });
}

// 顯示現有環境，並提供新增環境的表單。
function environmentSettings(main) {
  main.insertAdjacentHTML('beforeend', panel('<h2 class="panel-title">環境</h2><div class="pills settings-body">' +
    [...config.environments].sort(compareNames).map(envBadge).join('') + '</div><form id="environment" class="form-actions">' + banner +
    '<label class="field"><span>環境名稱</span><input class="form-control" name="name" required></label><div class="form-actions">' +
    button('新增環境') + '</div></form>'));
  attachSubmit(main.querySelector('#environment'), async data => {
    await api('environments', 'PUT', data);
    config = await api('config');
    management(main, 'environments');
    alert(main.querySelector('#environment'), '已新增環境。', false);
  });
}

// 呈現每筆匯入結果與實際變更，讓使用者確認後再儲存。
function importPreview(rows) {
  const labels = { create: '新增', update: '更新', unchanged: '無變更', invalid: '驗證失敗' };
  const summary = Object.entries(labels).map(([key, label]) => label + ' ' + rows.filter(row => row.action === key).length).join(' · ');
  const items = byName(rows).map(row => {
    const changes = row.changes.map(({ label, before, after }) => '<dt>' + html(label) + '</dt><dd>' +
      (before === null ? '' : html(before) + ' → ') + html(after) + '</dd>').join('');
    const detail = row.error ? html(row.error) : changes ? '<details' + (row.action === 'update' ? ' open' : '') +
      '><summary>查看設定（' + row.changes.length + ' 個欄位）</summary><dl class="facts settings-body">' + changes + '</dl></details>' : '—';
    return [String(row.row), hostLabel({ ...row, name: row.name || '未命名' }) + '<div class="muted">' + html(row.id || '自動產生 ID') + '</div>', hostAddress(row),
      status(row.action === 'invalid' ? 'attention' : 'success', labels[row.action]), detail];
  });
  return '<p role="status">' + html(summary) + '</p>' + table(['序號', '主機 / ID', '主機位址', '匯入結果', '設定內容'], items, { initial: 1 });
}

// 提供主機 JSON 的匯出、預覽與確認匯入操作。
function hostJsonSettings(main) {
  main.insertAdjacentHTML('beforeend', panel('<h2 class="panel-title">主機 JSON</h2><form id="import" class="form-actions">' + banner +
    '<p class="muted">可先匯出現有主機 JSON 作為範例。第一次使用時，建議先透過主機表單建立並測試一台主機再匯出。每次最多 100 筆，依 ID 更新既有主機，空白或新的 ID 會新增主機。</p>' +
    '<p class="muted">登入資料、跳板及環境須事先建立。從匯出檔複製所需的 ID 即可引用登入資料與跳板。預覽會驗證設定，SSH 連線可於匯入後個別測試。</p>' +
    '<label class="field"><span>選擇設定檔</span><input class="form-control" type="file" name="file" accept=".json,application/json" required></label><div class="form-actions actions">' +
    button('預覽匯入') + anchor('/api/hosts/export', '匯出主機 JSON', 'btn btn-outline-secondary') + '</div>' +
    '<section class="form-actions" data-import-preview hidden><h3 class="panel-title">匯入預覽</h3><div data-import-rows></div>' +
    '<div class="form-actions"><button type="button" class="btn btn-primary" data-confirm-import disabled>確認匯入</button></div></section></form>'));
  const form = main.querySelector('#import');
  const file = form.elements.file;
  const preview = form.querySelector('[data-import-preview]');
  const submit = form.querySelector('button[type="submit"]');
  const confirm = form.querySelector('[data-confirm-import]');
  let pending;
  // 更換檔案或重新預覽時，清除先前的確認內容。
  function clearPreview() {
    pending = null;
    preview.hidden = true;
    confirm.disabled = true;
  }
  file.addEventListener('change', () => { clearPreview(); alert(form, ''); });
  attachSubmit(form, async data => {
    clearPreview();
    file.disabled = true;
    try {
      let records;
      try { records = JSON.parse(await data.file.text()); }
      catch { throw new Error('無法讀取 JSON，請確認檔案格式。'); }
      const result = await api('hosts/import/preview', 'POST', records);
      preview.querySelector('[data-import-rows]').innerHTML = importPreview(result.rows);
      preview.hidden = false;
      if (result.valid && result.rows.some(row => row.action !== 'unchanged')) {
        pending = { records, revision: result.revision };
        confirm.disabled = false;
      } else alert(form, result.valid ? '所有主機設定皆相同，無需匯入。' : '請修正驗證失敗的項目，再重新預覽。', !result.valid);
    } finally { file.disabled = false; }
  });
  confirm.addEventListener('click', async () => {
    if (!pending) return;
    const request = pending;
    alert(form, '');
    confirm.disabled = submit.disabled = file.disabled = true;
    try {
      const result = await api('hosts/import', 'POST', request);
      clearPreview();
      form.reset();
      config = await api('config');
      alert(form, '已確認 ' + result.count + ' 筆主機設定。', false);
    } catch (error) {
      clearPreview();
      alert(form, error.message);
    } finally { submit.disabled = file.disabled = false; }
  });
}

// 共用設定編輯流程，依分區顯示命令設定或管理導覽。
function management(main, kind, id, type) {
  if (!admin()) return missing(main);
  const section = kind || 'hosts';
  const isCommand = commandSections.includes(section);
  const active = managementSections.find(group => group.sections.includes(section));
  if (!active && !isCommand) return missing(main);
  if (id) {
    if (!Array.isArray(config[section])) return missing(main);
    return renderEditor(main, section, id, type, path('manage', section));
  }
  if (isCommand) {
    const tabs = commandSections.map(key => managementLink(key, names[key], section)).join('');
    main.innerHTML = pageTitle('命令設定',
      '在這裡建立、測試及發布命令模板，並編排命令群。正式執行時，請前往「主機」或「服務」頁面，先選擇單一目標或已存群組，再選擇命令模板或命令群。') +
      actionRow(action(path('hosts'), '前往主機頁執行 Script') +
        action(path('services'), '前往服務頁執行 Script')) +
      '<nav class="secondary-nav management-sections" aria-label="命令設定">' + tabs + '</nav>';
    return managementList(main, section);
  }
  const primaryNav = managementSections.map(group =>
    managementLink(group.sections[0], group.label, active.sections[0])).join('');
  const sectionLabels = { ...names, pacing: '主機間隔', credentials: '共用登入資料', environments: '環境', 'host-json': '主機 JSON' };
  const secondaryNav = active.sections.map(key => managementLink(key, sectionLabels[key], section)).join('');
  main.innerHTML = pageTitle('設定管理', '') + '<nav class="secondary-nav management-sections" aria-label="管理分區">' + primaryNav +
    '</nav><nav class="secondary-nav management-items" aria-label="' + active.label + '設定">' + secondaryNav + '</nav>';
  if (section === 'pacing') pacingSettings(main);
  else if (section === 'environments') environmentSettings(main);
  else if (section === 'host-json') hostJsonSettings(main);
  else if (section === 'credentials') credentialManagement(main);
  else managementList(main, section);
}

// 顯示命令步驟的狀態、解析結果和可展開的原始輸出。
function stepDetails(step) {
  if (step.status === 'restricted') return '<div class="step muted">' + html(step.name) + ' · 僅管理員或有權查看的執行者可讀取。</div>';
  const result = step.fields?.length ? table(step.fields.map(field => field.name), [step.fields.map(fieldValue)], { sortable: false, outputStart: 0 })
    : step.value === undefined ? '' : '<pre>' + html(typeof step.value === 'string' ? step.value : JSON.stringify(step.value, null, 2)) + '</pre>';
  const output = step.stdout !== undefined ? '<details><summary>原始輸出</summary><p>' +
    (step.httpStatus !== undefined ? 'HTTP ' + html(step.httpStatus) + '</p><pre>' + html(step.stdout)
      : '退出碼 ' + html(step.exitCode) + '</p><pre>stdout\n' + html(step.stdout) + '\n\nstderr\n' + html(step.stderr)) + '</pre></details>' : '';
  return '<div class="step"><div class="step-title"><strong>' + html(step.name) + '</strong>' + status(step.status) +
    '<small class="muted">' + html(date(step.checkedAt)) + '</small></div>' +
    statusMessage(step.status, step.message) + result + output + '</div>';
}

// 批次比較與單筆結果共用執行當時的主機資料。
function resultCells(target, result) {
  const host = { name: result.hostName || result.name, host: result.hostAddress || '位址未記錄', rootEnabled: result.rootEnabled };
  const cells = [hostLabel(host), hostAddress(host)];
  if (target === 'service') cells.unshift(html(result.name));
  return cells;
}

// 將批次執行的同一模板欄位並排呈現，便於比較不同主機及服務。
function comparisonTables(run) {
  if (run.results.length < 2) return '';
  const count = Math.max(0, ...run.results.map(result => result.steps.length));
  const panels = [];
  for (let index = 0; index < count; index += 1) {
    const steps = run.results.map(result => result.steps[index]);
    const columns = [...new Set(steps.flatMap(step => (step?.fields || []).map(field => field.name)))];
    if (!columns.length) continue;
    const name = steps.find(step => step?.fields?.length).name;
    const headings = run.target === 'service' ? ['服務', '所在主機', '主機位址'] : ['主機', '主機位址'];
    const rows = run.results.map((result, row) => [...resultCells(run.target, result),
      ...columns.map(name => fieldValue(steps[row]?.fields?.find(field => field.name === name))),
      status(steps[row]?.status || result.status)]);
    const comparison = table([...headings, ...columns, '狀態'], rows, {
      outputStart: headings.length, outputEnd: headings.length + columns.length,
    });
    panels.push(panel('<h2 class="panel-title">' + html(name) + ' · 批次比較</h2>' + comparison));
  }
  return panels.join('');
}

// 群名或名稱摘要是展開入口，排序不計入浮層中的完整名單。
function runGroup(id, label, name, contents) {
  return '<div class="run-group" data-sort-value="' + html(name) + '">' +
    '<button type="button" aria-expanded="false" aria-controls="' + html(id) + '">' +
    '<small>' + html(label) + '</small>' + html(name) + '</button>' +
    '<div class="run-group-panel" id="' + html(id) + '" tabindex="0" hidden>' + contents + '</div></div>';
}

// 沒有群名時只列前三項，剩餘項目以數量表示。
function runNamePreview(names) {
  const preview = names.slice(0, 3).join('、');
  return names.length > 3 ? preview + ' · 另有 ' + (names.length - 3) + ' 項' : preview;
}

// 由執行當時的資料組合清單及明細頁的目標與命令。
function runSelection(run) {
  const members = run.members || run.results;
  const type = targets[run.target];
  const commands = run.commandNames;
  let target;
  if (run.groupName || members.length > 1) {
    const label = run.groupName ? type + '群' : run.legacy ? type + '群未記錄' : type;
    const name = run.groupName || runNamePreview(members.map(member => member.name));
    const headings = run.target === 'service' ? ['服務', '所在主機', '主機位址'] : ['主機', '主機位址'];
    const rows = members.map(member => resultCells(run.target, member));
    target = runGroup('targets-' + run.id, label, name, table(headings, rows, { sortable: false }));
  } else if (members.length) {
    const cells = resultCells(run.target, members[0]);
    const name = cells.shift();
    target = '<small>' + type + '</small>' + name + '<small>' + cells.join(' · ') + '</small>';
  } else {
    target = '<small>' + type + '</small>未記錄';
  }
  let command;
  if (run.suiteName || commands.length > 1) {
    const label = run.suiteName ? '命令群' : run.legacy ? '命令群未記錄' : '執行命令';
    const name = run.suiteName || runNamePreview(commands);
    const list = '<ol>' + commands.map(name => '<li>' + html(name) + '</li>').join('') + '</ol>';
    command = runGroup('commands-' + run.id, label, name, list);
  } else {
    command = '<small>命令模板</small>' + html(commands[0] || '未記錄');
  }
  return [target, command];
}

// 將浮層放在群名附近，靠近視窗底部時改往上展開。
function showRunGroup(group) {
  const button = group.querySelector('button');
  const popup = group.querySelector('.run-group-panel');
  const bounds = button.getBoundingClientRect();
  const spaceBelow = window.innerHeight - bounds.bottom;
  const above = spaceBelow < 260 && bounds.top > spaceBelow;
  popup.style.maxHeight = Math.max(80, Math.min(320, (above ? bounds.top : spaceBelow) - 8)) + 'px';
  popup.hidden = false;
  popup.style.top = (above ? bounds.top - popup.offsetHeight : bounds.bottom) + 'px';
  popup.style.left = Math.max(8, Math.min(bounds.left, document.documentElement.clientWidth - popup.offsetWidth - 8)) + 'px';
  button.setAttribute('aria-expanded', 'true');
}

// 滑鼠、鍵盤及觸控共用同一個展開狀態，離開群組或按 Esc 即可收起。
function bindRunGroups(main) {
  let active;
  function close() {
    if (!active) return;
    active.querySelector('button').setAttribute('aria-expanded', 'false');
    active.querySelector('.run-group-panel').hidden = true;
    active = null;
  }
  function open(group) {
    if (active === group) return;
    close();
    active = group;
    showRunGroup(group);
  }
  main.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && event.target.matches('.run-group')) open(event.target);
  }, true);
  main.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse' && active === event.target && !active.contains(document.activeElement)) close();
  }, true);
  main.addEventListener('focusin', event => {
    if (event.target.matches('.run-group > button:focus-visible')) open(event.target.parentElement);
  });
  main.addEventListener('click', event => {
    const button = event.target.closest('.run-group > button');
    if (!button) return;
    if (active === button.parentElement) close();
    else open(button.parentElement);
  });
  main.addEventListener('focusout', event => {
    if (active?.contains(event.target) && !active.contains(event.relatedTarget)) close();
  });
  main.addEventListener('pointerdown', event => { if (active && !active.contains(event.target)) close(); });
  main.addEventListener('keydown', event => {
    if (event.key === 'Escape' && active) {
      if (active.contains(document.activeElement)) active.querySelector('button').focus();
      close();
    }
  });
  main.addEventListener('scroll', event => { if (active && !active.contains(event.target)) close(); }, true);
}

// 以目前可查看的目標數量摘要執行結果。
function runCounts(run) {
  const labels = { success: '成功', attention: '異常', skipped: '未執行', interrupted: '中斷', queued: '等待', running: '執行中' };
  return Object.entries(run.counts || {}).filter(([, count]) => count > 0)
    .map(([key, count]) => labels[key] + ' ' + count).join(' · ') || '—';
}

// 批次仍在執行時也要提醒已出現的異常，保留目前的進度文字。
function runStatus(run) {
  const abnormal = run.counts?.attention || run.counts?.interrupted;
  if (abnormal && run.status === 'running') return status('attention', '執行中 · 有異常');
  return status(abnormal && run.status === 'completed' ? 'attention' : run.status);
}

// 以伺服器回報的剩餘秒數顯示進度，避免本機時間差影響倒數。
function hostProgress(run) {
  if (!run.hostCount || run.status !== 'running') return '';
  const progress = run.waitUntil ? '已完成 ' + run.currentHost + ' / ' + run.hostCount + ' 台主機 · ' +
    '距下一台約 ' + run.waitSeconds + ' 秒' : '第 ' + Math.max(1, run.currentHost) + ' / ' + run.hostCount + ' 台主機';
  return '<p class="muted">' + html(progress) + '</p>';
}

// 顯示執行摘要或明細，並更新尚未完成的結果。
async function results(main, id, previousSelection) {
  if (!id) {
    const data = await api('runs');
    main.innerHTML = pageTitle('執行結果', '移到群名或名稱摘要上查看完整內容，選擇時間開啟明細。') + '<section class="panel run-history">' +
      table(['執行目標', '執行命令', '結果', '執行者', '時間'], data.map(run => [
        ...runSelection(run), runStatus(run) + '<small>' + html(runCounts(run)) + '</small>', html(run.submittedBy),
        '<time datetime="' + html(run.createdAt) + '">' + anchor(path('runs', run.id), date(run.createdAt)) + '</time>',
      ]), { initial: 4, descending: true }) + '</section>';
    bindRunGroups(main);
    return;
  }
  const run = await api('runs/' + encodeURIComponent(id));
  if (location.hash !== path('runs', id)) return;
  const [target, command] = runSelection(run);
  run.results = byName(run.results);
  // 更新執行進度時保留正在查看的群組，授權或顯示內容變更才重建。
  const selection = '<div><strong>執行目標</strong>' + target + '</div>' +
    '<div><strong>執行命令</strong>' + command + '</div>';
  if (previousSelection === undefined) {
    main.innerHTML = pageTitle(targets[run.target] + '執行結果', date(run.createdAt) + ' · ' + run.submittedBy) +
      panel('<div class="run-overview"></div><div data-run-status></div>') + '<div data-run-results></div>';
    bindRunGroups(main);
  }
  if (selection !== previousSelection) main.querySelector('.run-overview').innerHTML = selection;
  main.querySelector('[data-run-status]').innerHTML =
    actionRow(runStatus(run) + '<span>' + html(runCounts(run)) + '</span>' + action(path('runs'), '回到紀錄')) +
    hostProgress(run) + statusMessage(run.status, run.message);
  main.querySelector('[data-run-results]').innerHTML = comparisonTables(run) +
    run.results.map(result => {
      const cells = resultCells(run.target, result);
      const title = cells.shift();
      const host = run.target === 'service' ? '<dt>所在主機</dt><dd>' + cells.shift() + '</dd>' : '';
      return panel('<div class="tool-row"><h2 class="panel-title">' + title + '</h2>' +
        actionRow(envBadge(result.env) + status(result.status)) + '</div><dl class="facts settings-body">' +
        host + '<dt>主機位址</dt><dd>' + cells[0] + '</dd></dl><div class="steps">' + result.steps.map(stepDetails).join('') + '</div>');
    }).join('');
  if (['queued', 'running'].includes(run.status)) {
    refreshTimer = setTimeout(() => {
      if (location.hash === path('runs', id)) void results(main, id, selection).catch(showError);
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
  const main = layout(page, one);
  if (page === '') overview(main);
  else if (page === 'hosts' || page === 'services') {
    if (one === 'run-group' && two) inventory(main, page, undefined, two);
    else inventory(main, page, one);
  }
  else if (page === 'groups') await groupPage(main, one, two);
  else if (page === 'manage') await management(main, one, two, three);
  else if (page === 'runs') await results(main, one);
  else missing(main);
}

window.addEventListener('hashchange', () => void render().catch(showError));
api('config').then(data => { config = data; return render(); }).catch(error => {
  if (error.status === 401) loginPage();
  else showError(error);
});
