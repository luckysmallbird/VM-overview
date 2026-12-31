import { variables } from './template-variables.js';

const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// 以自然順序比較名稱，讓 mi2 排在 mi10 前面。
export const compareNames = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' }).compare;

// 只排序顯示用的副本，保留設定及已選項目的順序。
export function byName(items) {
  return [...items].sort((a, b) => compareNames(a.name ?? a.username, b.name ?? b.username));
}
// 轉義文字中的 HTML 特殊字元。
export const html = value => String(value ?? '').replace(/[&<>"']/g, symbol => escapeMap[symbol]);

const statusNames = {
  queued: '等待', running: '執行中', completed: '已完成', success: '成功', failed: '失敗',
  attention: '有異常', skipped: '未執行', interrupted: '執行中斷', restricted: '無權查看',
  unhealthy: '服務異常', timeout: '逾時', connection: '無法連線',
  'host-key': '主機指紋不符', authentication: 'SSH 登入失敗',
  configuration: '設定錯誤', command: '命令失敗', privilege: '提權失敗', parse: '解析失敗',
  'output-limit': '輸出超過上限', error: '執行失敗',
};

// 只有明確成功的結果使用綠色，未知狀態也要提醒使用者。
function statusTone(value) {
  if (value === 'success' || value === 'completed') return 'success';
  if (['queued', 'running', 'skipped', 'restricted'].includes(value)) return 'neutral';
  return 'failed';
}

// 執行紀錄、明細和模板測試共用同一套標籤。
export function status(value, label) {
  const name = Object.hasOwn(statusNames, value) ? statusNames[value] : '執行失敗';
  return '<span class="pill status-' + statusTone(value) + '">' + html(label ?? name) + '</span>';
}

// 失敗說明沿用標籤的警示色，保留原始訊息內容。
export function statusMessage(value, message) {
  if (!message) return '';
  const style = statusTone(value) === 'failed' ? 'result-error' : 'muted';
  return '<p class="' + style + '">' + html(message) + '</p>';
}

// 產生一個選項，依目前的值決定是否選取。
export const option = (value, label, current, unpublished = false) =>
  '<option value="' + html(value) + '"' + (value === current ? ' selected' : '') +
  (unpublished ? ' data-unpublished' : '') + '>' + html(label) + '</option>';
// 將值和標籤清單轉成下拉選項。
export const options = (values, current) => values.map(([value, label, unpublished]) => option(value, label, current, unpublished)).join('');
// 產生指定樣式和類型的按鈕。
export const button = (label, type = 'submit', variant = 'primary') =>
  '<button type="' + type + '" class="btn btn-' + variant + '">' + html(label) + '</button>';

// 產生帶有標籤的下拉欄位。
export function select(name, label, values, current = '', optional = false) {
  return '<label class="field"><span>' + html(label) + '</span><select class="form-select" name="' + name + '"' +
    (optional ? '' : ' required') + '>' + option('', optional ? '無' : '請選擇', current) +
    options(values, current) + '</select></label>';
}

// 產生帶有標籤的單行輸入欄位。
function input(name, label, value = '', type = 'text', required = true, minLength = 0) {
  return '<label class="field"><span>' + html(label) + '</span><input class="form-control" type="' + type +
    '" name="' + name + '" value="' + html(value) + '"' + (required ? ' required' : '') +
    (minLength ? ' minlength="' + minLength + '"' : '') + '></label>';
}

// 產生帶有標籤的多行文字欄位。
function textarea(name, label, value = '', required = false) {
  return '<label class="field full"><span>' + html(label) + '</span><textarea class="form-control" rows="4" name="' + name +
    '"' + (required ? ' required' : '') + '>' + html(value) + '</textarea></label>';
}

// 產生可設定預設勾選狀態的核取方塊。
function checkbox(name, label, enabled) {
  return '<label class="check"><input name="' + name + '" type="checkbox"' + (enabled ? ' checked' : '') +
    '><span>' + html(label) + '</span></label>';
}

// 產生一列可選取、移動或刪除的清單項目。
const rosterRow = (values, current) => '<div class="roster-row"><span data-position></span><select class="form-select" aria-label="選擇項目">' +
  option('', '請選擇', '') + options(values, current) + '</select>' +
  '<button type="button" class="btn btn-outline-secondary" data-move="-1">上移</button>' +
  '<button type="button" class="btn btn-outline-secondary" data-move="1">下移</button>' +
  '<button type="button" class="btn btn-outline-secondary" data-remove>移除</button></div>';

// 產生可新增項目並調整順序的表單清單。
function roster(name, label, values, selected = []) {
  return '<fieldset class="field full" data-roster="' + name + '"><legend>' + html(label) + '</legend><div class="roster">' +
    selected.map(value => rosterRow(values, value)).join('') + '</div><template>' + rosterRow(values, '') +
    '</template><div><button type="button" class="btn btn-outline-secondary" data-add>加入項目</button></div></fieldset>';
}

// 處理清單項目的新增、移除及順序調整。
export function configureRoster(form) {
  // 新增、移動或移除後，依畫面順序更新編號和邊界按鈕。
  function updatePositions(list) {
    const rows = [...list.children];
    rows.forEach((row, index) => {
      row.querySelector('[data-position]').textContent = index + 1;
      row.querySelector('select').setAttribute('aria-label', '第 ' + (index + 1) + ' 項');
      row.querySelector('[data-move="-1"]').disabled = index === 0;
      row.querySelector('[data-move="1"]').disabled = index === rows.length - 1;
    });
  }
  form.querySelectorAll('.roster').forEach(updatePositions);
  form.addEventListener('click', event => {
    const control = event.target.closest('button');
    const field = control?.closest('[data-roster]');
    if (!field) return;
    const list = field.querySelector('.roster');
    if (control.hasAttribute('data-add')) {
      list.append(field.querySelector('template').content.cloneNode(true));
      updatePositions(list);
      list.lastElementChild.querySelector('select').focus();
      return;
    }
    const row = control.closest('.roster-row');
    if (!row) return;
    if (control.hasAttribute('data-remove')) row.remove();
    if (control.dataset.move === '-1') row.previousElementSibling?.before(row);
    if (control.dataset.move === '1') row.nextElementSibling?.after(row);
    updatePositions(list);
    if (control.dataset.move) (control.disabled ? row.querySelector('select') : control).focus();
  });
}

// 讀取表單，轉換布林值、數字及有順序的清單欄位。
export function formValue(form) {
  const result = Object.fromEntries(new FormData(form));
  for (const field of form.querySelectorAll('input[type=checkbox][name]')) result[field.name] = field.checked;
  for (const field of form.querySelectorAll('input[type=number]')) {
    if (field.name === 'port' && !field.required && field.value === '') continue;
    result[field.name] = Number(field.value);
  }
  for (const field of form.querySelectorAll('[data-roster]')) {
    result[field.dataset.roster] = [...field.querySelectorAll('.roster select')].map(item => item.value).filter(Boolean);
  }
  const members = form.querySelector('[data-members]');
  if (members) result.members = [...members.querySelectorAll('[data-selected-id]')].map(item => item.dataset.selectedId);
  const envs = form.querySelector('[data-environments]');
  if (envs) result.envs = [...envs.querySelectorAll('input:checked')].map(item => item.value);
  const grants = form.querySelector('[data-grants]');
  if (grants && result.role !== 'admin' && !result.keepLegacy) {
    result.hostIds = [...grants.querySelectorAll('[data-host-grant]:checked')].map(input => input.value);
    result.serviceIds = [...grants.querySelectorAll('[data-service-grant]:checked')].map(input => input.value);
  }
  return result;
}

// 將資料清單轉成 ID 和顯示名稱的選項。
const listed = values => byName(values).map(item => [item.id, item.name || item.username]);
// 確認訊息用純文字列出主機資料。
export function hostOption(host) {
  if (!host) return '—';
  return host.name + (host.rootEnabled ? ' [root]' : '') + (host.host ? ' · ' + host.host : '');
}

// 選項和已選成員共用欄位，讓長短不同的名稱也能對齊位址。
function pickerColumns({ service, host, env }) {
  const name = html(host.name) + (host.rootEnabled ? ' <span class="pill root-badge">root</span>' : '');
  return '<span class="picker-columns">' + (service ? '<span>' + html(service) + '</span> ' : '') +
    '<span>' + name + '</span> <span class="host-address">' + html(host.host || '—') + '</span> ' +
    '<span class="muted">' + html(env) + '</span></span>';
}

// 依服務的所在主機提供環境與提權標記，保留原始 ID 供提交。
export function targetPicker(config, target, name, label, selected = [], groups = []) {
  const multiple = name === 'members';
  const hosts = new Map(config.hosts.map(host => [host.id, host]));
  const records = target === 'host' ? config.hosts : config.services;
  const choices = byName(records).map(item => {
    const host = target === 'host' ? item : hosts.get(item.hostId);
    const service = target === 'service' ? item.name : '';
    const title = (service ? service + ' · ' : '') + host.name + (host.rootEnabled ? ' [root]' : '');
    const text = title + ' · ' + (host.host || '—') + ' · ' + host.env;
    return { id: name === 'selection' ? 'single:' + item.id : item.id, text, title, service, host, env: host.env };
  });
  const selectedIds = new Set(selected);
  const byId = new Map(choices.map(item => [item.id, item]));
  const groupChoices = byName(groups).map(group => ({ id: 'group:' + group.id, text: group.name + '（' + group.members.length + ' 項）' }));
  const type = target === 'host' ? '主機' : '服務';
  const switcher = groups.length ? '<div class="actions" data-target-mode>' +
    '<button type="button" class="btn btn-outline-secondary" data-mode="single" aria-pressed="true">單一' + type + '</button>' +
    '<button type="button" class="btn btn-outline-secondary" data-mode="group" aria-pressed="false">已存群組</button></div>' : '';
  const picked = multiple ? '<div class="actions" data-picked>' + selected.map(id => {
    const item = byId.get(id);
    return item ? memberButton(id, item.text, pickerColumns(item)) : '';
  }).join('') + '</div>' : '';
  const rows = [...choices, ...groupChoices].map(choice => {
    const { id, text, env } = choice;
    return '<label class="check picker-row" data-label="' + html(text) + '" data-name="' + html(choice.title || text) +
    '" data-env="' + html(env) + '"' + (env ? '' : ' hidden') + '>' +
    '<input type="' + (multiple ? 'checkbox' : 'radio') + '"' + (multiple ? '' : ' name="' + name + '"') +
    (name === 'hostId' ? ' required' : '') + ' value="' + html(id) + '"' + (selectedIds.has(id) ? ' checked' : '') + '>' +
    (env ? pickerColumns(choice) : '<span>' + html(text) + '</span>') + '</label>';
  }).join('');
  return '<fieldset class="field full target-picker" data-picker data-target="' + target + '"' + (multiple ? ' data-members' : '') + '>' +
    '<legend>' + html(label) + '</legend>' + switcher +
    '<div class="picker-filters"><input type="search" class="form-control" aria-label="搜尋名稱或主機位址" placeholder="搜尋名稱或主機位址">' +
    '<select class="form-select" aria-label="篩選環境" data-env-filter>' + option('', '全部環境', '') +
    options([...config.environments].sort(compareNames).map(env => [env, env])) + '</select></div>' +
    '<div class="tool-row"><span class="muted" role="status" data-picked-summary></span>' +
    (multiple ? '<button type="button" class="btn btn-outline-secondary" data-select-all>勾選篩選結果</button>' : '') + '</div>' +
    picked + '<div class="picker-list">' + rows + '<p class="muted" data-empty hidden>找不到符合的項目。</p></div>' +
    '<p class="text-danger" role="alert" data-picker-error hidden></p></fieldset>';
}

// 已選成員依加入順序排列，可直接點選移除。
function memberButton(id, label, columns) {
  return '<button type="button" class="pill" data-selected-id="' + html(id) + '" aria-label="移除 ' +
    html(label) + '">' + columns + ' ×</button>';
}

// 搜尋和篩選只改變可見項目，已選成員仍保留在清單上方。
export function configureTargetPicker(form) {
  const picker = form.querySelector('[data-picker]');
  if (!picker) return;
  const search = picker.querySelector('input[type=search]');
  const environment = picker.querySelector('[data-env-filter]');
  const rows = [...picker.querySelectorAll('.picker-row')];
  const inputs = new Map(rows.map(row => {
    const input = row.querySelector('input');
    return [input.value, input];
  }));
  const summary = picker.querySelector('[data-picked-summary]');
  const picked = picker.querySelector('[data-picked]');
  const selectAll = picker.querySelector('[data-select-all]');
  const error = picker.querySelector('[data-picker-error]');
  const modes = picker.querySelectorAll('[data-mode]');
  let groupMode = false;

  // 更新選取摘要和可見範圍，避免篩選時遺失選擇。
  function refresh() {
    const query = search.value.trim().toLocaleLowerCase();
    const env = environment.value;
    environment.hidden = groupMode;
    for (const row of rows) {
      const inMode = groupMode ? !row.dataset.env : Boolean(row.dataset.env);
      const inEnvironment = !env || row.dataset.env === env;
      row.hidden = !inMode || !inEnvironment || !row.dataset.label.toLocaleLowerCase().includes(query);
    }
    const visible = rows.filter(row => !row.hidden);
    picker.querySelector('[data-empty]').hidden = visible.length > 0;
    error.hidden = true;
    if (picked) {
      summary.textContent = '已選 ' + picked.children.length + ' / 100 項';
      selectAll.disabled = !visible.some(row => !row.querySelector('input').checked);
    } else {
      const selected = picker.querySelector('input[type=radio]:checked');
      const row = selected?.closest('label');
      summary.textContent = row ? '已選 ' + row.dataset.name : '請選擇一項';
      if (row?.dataset.env) {
        const address = row.querySelector('.host-address').textContent;
        summary.textContent += ' · ' + row.dataset.env + '\n主機位址 ' + address;
      }
    }
  }

  // 批次加入前先檢查上限，避免只加入部分結果。
  function addMembers(items) {
    if (picked.children.length + items.length > 100) {
      items.forEach(input => { input.checked = false; });
      error.textContent = '群組最多 100 項，請縮小篩選範圍或移除部分成員。';
      error.hidden = false;
      return;
    }
    for (const input of items) {
      input.checked = true;
      const row = input.closest('label');
      picked.insertAdjacentHTML('beforeend', memberButton(input.value, row.dataset.label, row.querySelector('.picker-columns').outerHTML));
    }
    refresh();
  }

  search.addEventListener('input', refresh);
  environment.addEventListener('change', refresh);
  picker.addEventListener('change', event => {
    const input = event.target;
    if (input.type === 'radio') refresh();
    if (input.type !== 'checkbox') return;
    if (input.checked) return addMembers([input]);
    [...picked.children].find(item => item.dataset.selectedId === input.value)?.remove();
    refresh();
  });
  selectAll?.addEventListener('click', () => {
    addMembers(rows.filter(row => !row.hidden).map(row => row.querySelector('input')).filter(input => !input.checked));
  });
  picked?.addEventListener('click', event => {
    const item = event.target.closest('[data-selected-id]');
    if (!item) return;
    inputs.get(item.dataset.selectedId).checked = false;
    item.remove();
    refresh();
  });
  // 切換單一目標或群組時，清除上一個模式的搜尋條件。
  function switchMode(mode) {
    groupMode = mode === 'group';
    search.value = environment.value = '';
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }

  for (const button of modes) {
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      switchMode(button.dataset.mode);
      const selected = picker.querySelector('input[type=radio]:checked');
      if (selected) {
        selected.checked = false;
        selected.dispatchEvent(new Event('change', { bubbles: true }));
      }
      refresh();
    });
  }
  refresh();

  // 清單捷徑直接選取對應的單一目標或群組，沿用手動選擇的事件。
  return value => {
    const input = inputs.get(value);
    if (!input || input.type !== 'radio') return;
    switchMode(value.startsWith('group:') ? 'group' : 'single');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const row = input.closest('label');
    picker.querySelector('.picker-list').scrollTop = row.offsetTop - row.parentElement.offsetTop;
  };
}

// 環境授權只需勾選，無須指定順序。
function environmentChecks(label, environments, selected = []) {
  return '<fieldset class="full field" data-environments><legend>' + html(label) + '</legend><div class="actions">' +
    [...environments].sort(compareNames).map(env => '<label class="check"><input type="checkbox" value="' + html(env) + '"' +
      (selected.includes(env) ? ' checked' : '') + '><span>' + html(env) + '</span></label>').join('') + '</div></fieldset>';
}
export const credentialKinds = { password: 'SSH 密碼', privateKey: 'SSH 私鑰', sudo: 'sudo 提權密碼', su: 'su root 密碼' };
export const roles = { admin: '管理員', dev: '操作者', viewer: '檢視者' };
export const names = {
  hosts: '主機', services: '服務', jumps: '跳板', credentials: '登入資料', groups: '群組', suites: '命令群',
  templates: '命令模板', users: '使用者',
};

// 依登入方式建立選項，名稱已表明是登入密碼時直接顯示全名。
export function sshOptions(credentials, method) {
  const label = method === 'password' ? '密碼' : method === 'su' ? 'root 密碼' : method === 'sudo' ? 'sudo 密碼' : '私鑰';
  return byName(credentials.filter(item => item.kind === method)).map(item => [
    item.id, item.name.endsWith(method === 'password' ? '登入密碼' : label) ? item.name : item.name + '（' + label + '）',
  ]);
}

// 以主機名稱和 SSH 帳號帶入登入密碼的預設名稱。
export function sshCredentialName(hostName, username, method) {
  const host = hostName.trim();
  if (method === 'privateKey') return host;
  const account = method === 'su' ? 'root' : username.trim();
  if (!host && !account) return '';
  const suffix = method === 'sudo' ? 'sudo 密碼' : method === 'su' ? '密碼' : '登入密碼';
  const available = 100 - suffix.length - 1;
  const accountLimit = host ? Math.max(Math.floor(available / 2), available - host.length - 1) : available;
  const accountPart = account.slice(0, accountLimit).trimEnd();
  const hostLimit = available - (accountPart ? accountPart.length + 1 : 0);
  return [host.slice(0, hostLimit).trimEnd(), accountPart, suffix].filter(Boolean).join(' ');
}

// 產生同頁新增登入資料的欄位，使用獨立表單儲存。
function inlineCredential(formId, label, usesKey) {
  const fieldsId = formId + '-fields';
  const owner = ' form="' + formId + '"';
  return '<div class="full actions"><button type="button" class="btn btn-outline-secondary" data-add-ssh aria-controls="' + fieldsId +
    '" aria-expanded="false">新增' + label + '</button>' +
    '<span class="muted" data-ssh-empty>尚無此類登入資料。</span></div>' +
    '<p class="full muted ssh-feedback" role="status" data-ssh-feedback hidden></p>' +
    '<fieldset class="full form-grid settings-section" id="' + fieldsId + '" data-ssh-fields hidden disabled>' +
    '<legend>新增' + label + '</legend><div class="full" role="alert" data-alert hidden></div>' +
    '<label class="field full"><span>資料名稱</span><input class="form-control" name="name"' + owner + ' required></label>' +
    '<label class="field full" data-ssh-password><span>' + (usesKey ? 'SSH 登入密碼' : label.trim()) + '</span>' +
    '<input class="form-control" name="secret" type="password"' + owner + ' autocomplete="new-password" required></label>' +
    (usesKey ? '<div class="full form-grid" data-ssh-key hidden>' +
      '<label class="field full"><span>SSH 私鑰</span><textarea class="form-control" name="secret"' + owner + ' rows="4" required disabled></textarea></label>' +
      '<label class="field"><span>私鑰密語（選填）</span><input class="form-control" name="passphrase" type="password"' +
      owner + ' autocomplete="new-password" disabled></label></div>' : '') +
    '<div class="full actions"><button class="btn btn-primary" type="submit"' + owner + '>儲存並選用</button>' +
    '<button class="btn btn-outline-secondary" type="button" data-cancel-ssh>取消</button></div></fieldset>';
}

// 顯示登入方式及可重複使用的 SSH 資料。
function sshLogin(credentials, credentialId) {
  const method = credentials.find(item => item.id === credentialId)?.kind || 'password';
  return '<div class="full settings-section" data-credential-picker="ssh"><div class="form-grid">' +
    select('sshMethod', 'SSH 登入方式', [['password', '密碼'], ['privateKey', '私鑰']], method) +
    select('credentialId', 'SSH 登入資料', sshOptions(credentials, method), credentialId) +
    inlineCredential('ssh-credential-form', ' SSH 登入資料', true) + '</div></div>';
}

// 根據主機設定顯示提權方式，並讓管理員在同一頁測試。
function elevationSettings(config, item) {
  const mode = item.suCredentialId ? 'su' : !item.sudo ? 'off' : item.sudoCredentialId ? 'sudo' : 'passwordless';
  const credential = mode === 'su' ? item.suCredentialId : item.sudoCredentialId;
  const label = mode === 'su' ? 'root 密碼' : 'sudo 密碼';
  return '<div class="full settings-section" data-elevation-settings><div class="form-grid">' +
    select('elevationMode', '提權方式', [['off', '不提權'], ['su', '使用 su root 提權'], ['passwordless', '免密碼 sudo'], ['sudo', '使用 sudo 密碼']], mode) +
    '<div class="full form-grid" data-credential-picker="elevation"' + (credential ? '' : ' hidden') + '>' +
    select('elevationCredentialId', label, sshOptions(config.credentials, mode), credential) +
    inlineCredential('elevation-credential-form', ' ' + label, false) + '</div>' +
    '<p class="full muted ssh-feedback" data-elevation-help></p>' +
    '<div class="full"><button class="btn btn-outline-secondary" type="button" data-test-elevation>測試提權</button></div>' +
    '<p class="full muted ssh-feedback" role="status" data-elevation-status hidden></p>' +
    '<div class="full" data-elevation-feedback><div role="alert" data-alert hidden></div></div>' +
    '</div></div>';
}

// 顯示連線測試和指紋確認，將已確認的指紋交由表單儲存。
function sshConnectionTest(fingerprint) {
  return '<section class="full settings-section" data-ssh-test>' +
    '<h2 class="panel-title">SSH 連線測試</h2>' +
    '<input type="hidden" name="fingerprint" value="' + html(fingerprint) + '">' +
    '<div class="settings-body actions"><button class="btn btn-outline-secondary" type="button" data-test-ssh>測試 SSH 連線</button>' +
    '<button class="btn btn-outline-secondary" type="button" data-refresh-fingerprint hidden>重新取得指紋</button></div>' +
    '<p class="settings-body muted" role="status" data-connection-status hidden></p>' +
    '<div role="alert" data-alert hidden></div>' +
    '<div class="settings-body" data-fingerprint-review hidden><p data-fingerprint-instruction></p>' +
    '<p><code data-observed-fingerprint></code></p>' +
    '<button class="btn btn-primary" type="button" data-confirm-fingerprint>確認指紋並測試登入</button></div></section>';
}

// 使用相同的目標資料，依輸入位置插入 Shell 或篩選語法。
function variablePicker(target, field) {
  const shell = field === 'command';
  const choices = variables.filter(item => target === 'service' || item.key.startsWith('host.'));
  const entries = choices.map(item => {
    const token = shell ? '"$' + item.shell + '"' : '{{' + item.key + '}}';
    return [token, item.label + '  ' + token];
  });
  return '<select class="form-select" aria-label="插入變數" data-insert-variable="' + field + '">' +
    option('', '插入變數', '') + options(entries) + '</select>';
}

// 產生一個可組合關鍵字、行數與解析方式的輸出欄位。
function outputField(target, field = {}) {
  const line = field.line ?? 0;
  const lineMode = line === 0 ? 'all' : line === 1 ? 'first' : line === -1 ? 'last' : 'specific';
  return '<fieldset class="settings-section form-grid" data-output-field><div class="full tool-row">' +
    '<strong>輸出欄位</strong><button class="btn btn-outline-secondary" type="button" data-remove-field>移除</button></div>' +
    input('ruleName', '顯示名稱', field.name) +
    select('ruleSource', '資料來源', [['stdout', 'stdout / HTTP Body'], ['stderr', 'stderr'], ['exitCode', 'Exit Code'], ['httpStatus', 'HTTP 狀態碼']], field.source ?? 'stdout') +
    '<div class="full form-grid template-filter">' +
    input('ruleFilter', '只保留包含此文字的行（選填）', field.filter, 'text', false) +
    variablePicker(target, 'ruleFilter') + checkbox('ruleFilterVariables', '代入目標變數', field.filterVariables) + '</div>' +
    select('ruleLineMode', '擷取行數', [['all', '全部'], ['first', '第一行'], ['last', '最後一行'], ['specific', '指定行數']], lineMode) +
    select('ruleParser', '取值方式', [['text', '文字'], ['split', '以分隔符號取欄位'], ['json', 'JSON 欄位'], ['jsonMatch', 'JSON 陣列篩選'], ['key', '鍵值（KEY=value）'], ['regex', '正規表示式']], field.parser ?? 'text') +
    '<div class="full" data-rule-line>' + input('ruleLine', '行數（負數從最後往前算）', line || 1, 'number') + '</div>' +
    '<div class="full form-grid" data-rule-match>' +
    input('ruleArrayPath', '陣列路徑（最外層可留空）', field.arrayPath, 'text', false) +
    input('ruleMatchPath', '比對欄位（例如 name）', field.matchPath) +
    input('ruleMatchValue', '等於（文字或變數）', field.matchValue) +
    variablePicker(target, 'ruleMatchValue') +
    '<p class="full muted">逐筆精確比對，保留所有符合的項目。' +
    (target === 'service' ? '例如 pm2 jlist 可用 name 等於 {{service.pm2Name}}，再取 pm2_env.status。' : '') + '</p></div>' +
    '<div class="full form-grid" data-rule-split>' + select('ruleSeparator', '分隔符號', [['whitespace', '空白（連續空白合併）'], ['comma', '逗號'], ['tab', 'Tab'], ['custom', '自訂']], field.separator ?? 'whitespace') +
    input('ruleColumn', '第幾個欄位（從 1 開始）', field.column ?? 1, 'number') +
    '<div class="full" data-rule-delimiter>' + input('ruleDelimiter', '自訂分隔符號', field.delimiter) + '</div></div>' +
    '<div class="full" data-rule-selector>' + input('ruleSelector', '取值設定', field.selector, 'text', false) + '<small class="muted" data-selector-help></small></div></fieldset>';
}

// 以同一套頁面編輯主機及服務模板，舊版模板會帶入原先的取值規則。
function templateEditor(config, item, target) {
  const mode = item.mode || (item.id && target === 'service' ? 'service' : 'ssh');
  const fields = item.fields || (item.id && target === 'host' && !item.mode ? [{ name: '結果', parser: item.parser || 'text', selector: item.selector }] : []);
  const condition = item.condition || { type: 'default' };
  const modes = [['ssh', 'SSH Shell Script / curl'], ['http', 'HTTP Request']];
  if (target === 'service') modes.push(['service', '內建服務健康檢查']);
  return '<section class="full settings-section form-grid"><h2 class="panel-title full">執行方式</h2>' +
    input('name', '模板名稱', item.name) + select('mode', '執行類型', modes, mode) +
    (target === 'service' ? '<div class="full field" data-service-check>' +
      select('serviceCheck', '適用服務類型', [['all', '所有服務'], ['pm2', 'SSH / PM2'], ['systemd', 'SSH / systemd'],
        ['http', 'HTTP'], ['custom', '自訂命令模板']], item.serviceCheck ?? 'all') +
      '<small>使用 PM2 變數時會自動限用 SSH / PM2 服務。群組內每個服務都必須符合。</small></div>' : '') +
    '<fieldset class="full form-grid" data-template-mode="ssh">' +
    select('shell', 'Shell', [['sh', 'sh'], ['bash', 'Bash'], ['bash-login', 'Bash 登入環境（bash -lc）'],
      ['login', 'SSH 登入預設 shell']], item.shell ?? (item.id && !item.mode ? 'login' : 'sh')) +
    checkbox('elevated', '以 root 身分執行', item.elevated) +
    '<small class="full muted">依各主機的提權設定執行。使用 su root 時，標準輸出和錯誤訊息會合併在 stdout。</small>' +
    '<label class="field full"><span>Shell Script / curl 命令</span><textarea name="command" class="form-control code-input" rows="9" spellcheck="false" placeholder="uname -r&#10;df -h /" required>' + html(item.command) + '</textarea></label>' +
    '<div class="full template-command-tools">' + variablePicker(target, 'command') +
    '<small class="muted">選擇變數即可插入游標位置。群查時每個目標會帶入自己的值。</small></div>' +
    (target === 'service' ? '<small class="full muted">在服務所在主機查詢本機 API，例如 <code>curl -fsS "http://127.0.0.1:$VM_SERVICE_PORT/health"</code>。每個服務會帶入自己的 Port。</small>'
      : '<small class="full muted">可貼上多行腳本或 curl，例如 <code>curl -sS http://localhost:8080/health</code>。Shell 需安裝在目標主機。</small>') +
    (target === 'service' ? '<small class="full muted">例如 <code>pm2 status "$VM_PM2_NAME"</code>。若服務有設定 PM2_HOME，PM2 模板會自動套用。建議選擇 Bash 登入環境。</small>' : '') +
    '</fieldset>' +
    '<fieldset class="full form-grid" data-template-mode="http">' +
    select('method', 'HTTP 方法', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map(method => [method, method]), item.http?.method ?? 'GET') +
    input('url', 'HTTP(S) 網址', item.http?.url || (target === 'service' ? '{{service.address}}' : '')) +
    '<div class="full">' + textarea('headers', 'Headers（每行一組 Name: value）', item.http?.headers) + '</div>' +
    '<div class="full" data-http-body>' + textarea('body', 'Body（選填）', item.http?.body) + '</div>' +
    '<p class="full muted">由網站伺服器直接發送 HTTP 請求。回應內容可使用下方的文字或 JSON 解析。</p>' +
    '<details class="full"><summary>可用的 HTTP 變數</summary><p class="muted"><code>{{host.address}}</code> 主機位址、<code>{{host.name}}</code> 主機名稱、<code>{{host.env}}</code> 環境' +
    (target === 'service' ? '、<code>{{service.name}}</code> 服務名稱、<code>{{service.address}}</code> 服務的檢查目標、<code>{{service.port}}</code> 服務 Port' : '') + '。可用於網址、Header 及 Body。</p>' +
    (target === 'service' ? '<p class="muted">例如 <code>http://{{host.address}}:{{service.port}}/health</code>。若 API 只接受本機連線，請改用 SSH 執行 curl。</p>' : '') +
    '</details></fieldset>' +
    '<div class="full" data-template-mode="service"><p>依各服務的設定查詢 systemd、PM2 程序狀態或 HTTP 健康檢查網址。</p>' +
    '<a href="#/manage/services" class="btn btn-outline-secondary">開啟服務設定</a></div></section>' +
    '<section class="full settings-section" data-template-output><div class="tool-row"><h2 class="panel-title">輸出欄位</h2>' +
    '<button type="button" class="btn btn-outline-secondary" data-add-field>新增輸出欄位</button></div>' +
    '<p class="muted settings-body">每個欄位可以先篩選文字及行數，再擷取所需資料。未設定欄位時會顯示完整文字。</p>' +
    '<div class="output-fields" data-output-fields>' + fields.map(field => outputField(target, field)).join('') + '</div><template data-output-field-template>' + outputField(target) + '</template><datalist id="json-paths"></datalist></section>' +
    '<section class="full settings-section form-grid" data-template-condition><h2 class="panel-title full">成功判定</h2>' +
    select('conditionType', '判定方式', [['default', '預設（Exit Code 0 / HTTP 2xx）'], ['exitCode', '指定 Exit Code'], ['httpStatus', '指定 HTTP 狀態碼'], ['contains', '回傳文字包含'], ['fieldEquals', '輸出欄位等於'], ['fieldContains', '輸出欄位包含']], condition.type) +
    '<div data-condition-field>' + select('conditionField', '比較欄位', fields.map(field => [field.name, field.name]), condition.field) + '</div>' +
    '<div data-condition-expected>' + input('conditionExpected', '預期值', condition.expected, 'text', false) + '</div>' +
    '<p class="full muted">文字及欄位判定也要求命令正常退出或 HTTP 2xx。</p></section>' +
    '<section class="full settings-section"><h2 class="panel-title">測試與預覽</h2><div class="form-grid settings-body">' +
    targetPicker(config, target, 'testTarget', '測試與預覽目標') +
    '<div class="full template-test-tools"><button type="button" class="btn btn-outline-secondary" data-test-template>執行測試</button>' +
    '<small class="muted" data-template-test-message role="status">使用變數時請先選擇目標。切換目標會用相同的範例重新解析，只有按下「執行測試」才會連線。</small></div>' +
    '<div class="full muted output-value" data-target-values></div>' +
    '<div class="full" data-template-test-result></div><div class="full template-preview" data-template-sample>' +
    '<div><h3 class="panel-title">原始輸出</h3><label class="field settings-body"><span data-sample-label>stdout</span><textarea name="sample" class="form-control code-input" rows="8" spellcheck="false" placeholder="在此貼上範例輸出"></textarea></label>' +
    '<div data-sample-ssh>' + textarea('sampleStderr', 'stderr（選填）') + input('sampleExitCode', 'Exit Code', 0, 'number', false) + '</div>' +
    '<div data-sample-http>' + input('sampleHttpStatus', 'HTTP 狀態碼', 200, 'number', false) + '</div>' +
    '<button type="button" class="btn btn-outline-secondary form-actions" data-preview>預覽解析</button></div>' +
    '<div><h3 class="panel-title">解析結果</h3><div class="settings-body" data-preview-result role="status"><p class="muted">輸入範例或執行測試後顯示。</p></div></div></div></div></section>' +
    '<details class="full settings-section"' + (!item.id ? ' open' : '') + '><summary>發布與權限</summary><div class="form-grid settings-body">' +
    input('timeout', '逾時秒數（1–120）', item.timeout ?? 15, 'number') + checkbox('published', '發布模板', item.published ?? false) +
    environmentChecks('開放環境（未勾選代表不限）', config.environments, item.envs) +
    '<p class="full muted">發布後，符合目標、環境和提權權限的帳號可以執行。</p></div></details>';
}

// 依主機列出服務，切換舊帳號時先帶入原環境下的現有項目。
function userGrantFields(config, item) {
  const legacy = item.id && item.role !== 'admin' && item.hostIds === undefined;
  const hosts = new Set(item.hostIds || []);
  const services = new Set(item.serviceIds || []);
  const byHost = new Map();
  for (const service of byName(config.services)) {
    if (!byHost.has(service.hostId)) byHost.set(service.hostId, []);
    byHost.get(service.hostId).push(service);
  }
  const rows = byName(config.hosts).map(host => {
    const selected = legacy ? item.envs.includes(host.env) : hosts.has(host.id);
    const children = (byHost.get(host.id) || []).map(service => {
      const granted = legacy ? selected : services.has(service.id);
      const paused = !selected && granted;
      return '<label class="check"><input type="checkbox" data-service-grant value="' + html(service.id) + '"' +
        (selected && granted ? ' checked' : '') + '><span>' + html(service.name) +
        (paused ? ' <small class="text-danger" data-paused>授權暫停，請重新勾選以授權新主機</small>' : '') + '</span></label>';
    }).join('');
    return '<div class="grant-host" data-env="' + html(host.env) + '" data-name="' + html(host.name) + '">' +
      '<label class="check"><input type="checkbox" data-host-grant value="' + html(host.id) + '"' +
      (selected ? ' checked' : '') + '>' + pickerColumns({ host, env: host.env }) +
      '<small data-service-count></small></label><div class="grant-services">' + children + '</div></div>';
  }).join('');
  const previous = legacy ? '<div data-legacy-role="' + html(item.role) + '">' +
    checkbox('keepLegacy', '保留原環境授權（' + item.envs.join('、') + '）', true) +
    '<small>取消勾選即可逐項設定。儲存後，新增的主機與服務須另行授權。</small></div>' : '';
  const environments = [...config.environments].sort(compareNames);
  return '<fieldset class="field full target-picker" data-grants><legend>主機與服務權限</legend>' + previous +
    '<div class="grant-controls" data-grant-controls><p class="muted">勾選主機會選取目前所有服務，可逐項取消。單獨勾選服務也會授權所在主機。新服務須另行授權。</p>' +
    '<div class="picker-filters"><input type="search" class="form-control" aria-label="搜尋授權目標" placeholder="搜尋主機、位址或服務">' +
    '<select class="form-select" aria-label="篩選授權環境" data-env-filter>' + option('', '全部環境', '') +
    options(environments.map(env => [env, env])) + '</select></div>' +
    '<p role="status" data-grant-summary></p><div class="picker-list">' + rows +
    '<p class="muted" data-empty hidden>找不到符合的主機或服務。</p></div></div></fieldset>';
}

// 依資料種類與目標類型產生設定表單欄位。
export function editorFields(config, kind, item, target) {
  const envs = [...config.environments].sort(compareNames).map(env => [env, env]);
  const main = kind === 'users' ? '' : input('name', '名稱', item.name);
  const targetField = '<input type="hidden" name="target" value="' + html(target) + '">';
  switch (kind) {
    case 'hosts':
    case 'jumps': {
      const base = main + (kind === 'hosts' ? select('env', '環境', envs, item.env) : '') +
        input('host', '位址', item.host) + input('port', 'SSH 埠', item.port ?? 22, 'number') +
        input('username', 'SSH 登入帳號', item.username) +
        sshLogin(config.credentials, item.credentialId);
      const test = sshConnectionTest(item.fingerprint);
      if (kind === 'jumps') return base +
        '<details class="full settings-section"><summary>透過前置跳板測試</summary><div class="form-grid settings-body">' +
        '<p class="full muted">這台跳板無法直連時，可依序加入已設定的前置跳板。本欄只用於這次測試，使用這條路徑的主機仍需填寫完整跳板順序。</p>' +
        roster('jumps', '前置跳板順序', listed(config.jumps.filter(jump => jump.id !== item.id))) + '</div></details>' + test;
      return base + '<details class="full settings-section"><summary>進階連線設定</summary><div class="form-grid settings-body">' +
        '<p class="full muted">按實際連線順序加入跳板，從離網站最近的一台開始。可直連時留空。</p>' +
        roster('jumps', '跳板順序', listed(config.jumps), item.jumps) + elevationSettings(config, item) +
        '</div></details>' + test;
    }
    case 'services':
      return main + targetPicker(config, 'host', 'hostId', '所在主機', [item.hostId]) +
        '<label class="field"><span>服務 Port（選填）</span><input class="form-control" name="port" type="number" min="1" max="65535" step="1" placeholder="例如 8080" value="' + html(item.port) + '">' +
        '<small class="muted">填寫此服務在這台主機上的連接埠。命令使用 Port 變數時才需要填寫。</small></label>' +
        select('check', '檢查方式', [['systemd', 'SSH / systemd'], ['pm2', 'SSH / PM2'],
          ['http', 'HTTP 健康檢查'], ['custom', '自訂命令模板']], item.check ?? 'systemd') +
        input('address', '檢查目標', item.address) + '<p class="full muted" id="service-check-help"></p>' +
        '<details class="full settings-section" data-pm2 hidden><summary>PM2 進階設定</summary>' +
        '<div class="settings-body">' + input('pm2Home', 'PM2_HOME（選填）', item.pm2Home, 'text', false) +
        '<p class="muted">留空會使用 SSH 登入帳號的 PM2 設定。自訂時請填絕對路徑，例如 /home/node/.pm2。</p></div></details>';
    case 'credentials':
      return main + select('kind', '類型', Object.entries(credentialKinds), item.kind ?? 'password') +
        '<div class="field full" data-secret="password">' + input('secret', item.id ? '新密碼（留空保留）' : '密碼', '', 'password', !item.id) + '</div>' +
        '<div class="field full" data-secret="privateKey">' + textarea('secret', item.id ? '新私鑰（留空保留）' : '私鑰', '', !item.id) +
        input('passphrase', '私鑰密語（選填）', '', 'password', false) + '</div>';
    case 'groups':
      return main + targetField + (config.user.role === 'admin' ? checkbox('shared', '開放給已獲得所有成員權限的使用者', item.shared) : '') +
        targetPicker(config, target, 'members', '群組成員', item.members);
    case 'suites':
      return main + targetField + roster('templates', '模板執行順序',
        byName(config.templates.filter(template => template.target === target))
          .map(template => [template.id, template.name + (template.published ? '' : '（未發布）'), !template.published]), item.templates) +
        '<p class="full muted">命令會依這裡的順序執行。命令群內的每份模板都發布且適用於目標後，才會出現在執行選單。</p>';
    case 'templates':
      return targetField + '<div class="full template-editor">' + templateEditor(config, item, target) + '</div>';
    case 'users':
      return input('username', '登入帳號', item.username) +
        select('role', '角色', Object.entries(roles), item.role ?? 'viewer') +
        input('password', item.id ? '新密碼（至少 6 字元，留空保留）' : '密碼（至少 6 字元）', '', 'password', !item.id, 6) +
        '<p class="full muted" data-role-help></p>' +
        checkbox('active', '啟用帳號', item.active ?? true) + checkbox('elevated', '允許執行 root 命令', item.elevated) +
        userGrantFields(config, item);
    default:
      return '';
  }
}
