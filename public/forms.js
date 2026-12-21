const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// 轉義文字中的 HTML 特殊字元。
export const html = value => String(value ?? '').replace(/[&<>"']/g, symbol => escapeMap[symbol]);
// 產生一個選項，依目前的值決定是否選取。
export const option = (value, label, current) =>
  '<option value="' + html(value) + '"' + (value === current ? ' selected' : '') + '>' + html(label) + '</option>';
// 將值和標籤清單轉成下拉選項。
export const options = (values, current) => values.map(([value, label]) => option(value, label, current)).join('');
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
const rosterRow = (values, current) => '<div class="roster-row"><select class="form-select" aria-label="選擇項目">' +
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
  form.addEventListener('click', event => {
    const control = event.target.closest('button');
    const field = control?.closest('[data-roster]');
    if (!field) return;
    if (control.hasAttribute('data-add')) field.querySelector('.roster').append(field.querySelector('template').content.cloneNode(true));
    const row = control.closest('.roster-row');
    if (!row) return;
    if (control.hasAttribute('data-remove')) row.remove();
    if (control.dataset.move === '-1' && row.previousElementSibling) row.before(row.previousElementSibling);
    if (control.dataset.move === '1' && row.nextElementSibling) row.after(row.nextElementSibling);
  });
}

// 讀取表單，轉換布林值、數字及有順序的清單欄位。
export function formValue(form) {
  const result = Object.fromEntries(new FormData(form));
  for (const field of form.querySelectorAll('input[type=checkbox]')) result[field.name] = field.checked;
  for (const field of form.querySelectorAll('input[type=number]')) result[field.name] = Number(field.value);
  for (const field of form.querySelectorAll('[data-roster]')) {
    result[field.dataset.roster] = [...field.querySelectorAll('.roster select')].map(item => item.value).filter(Boolean);
  }
  return result;
}

// 將資料清單轉成 ID 和顯示名稱的選項。
const listed = values => values.map(item => [item.id, item.name || item.username]);
// 用相同文字作為選項值和標籤。
const values = choices => choices.map(choice => [choice, choice]);
export const credentialKinds = { password: 'SSH 密碼', privateKey: 'SSH 私鑰', sudo: 'sudo 提權密碼' };
export const names = {
  hosts: '主機', services: '服務', jumps: '跳板', credentials: '登入資料', groups: '群組', suites: '命令群',
  templates: '命令模板', users: '使用者',
};

// 依登入方式建立選項，名稱已表明是登入密碼時直接顯示全名。
export function sshOptions(credentials, method) {
  const label = method === 'password' ? '密碼' : method === 'sudo' ? 'sudo 密碼' : '私鑰';
  return credentials.filter(item => item.kind === method).map(item => [
    item.id, item.name.endsWith(method === 'password' ? '登入密碼' : label) ? item.name : item.name + '（' + label + '）',
  ]);
}

// 以主機名稱和 SSH 帳號帶入登入密碼的預設名稱。
export function sshCredentialName(hostName, username, method) {
  const host = hostName.trim();
  if (method === 'privateKey') return host;
  const account = username.trim();
  if (!host && !account) return '';
  const suffix = method === 'sudo' ? 'sudo 密碼' : '登入密碼';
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
    '<label class="field full" data-ssh-password><span>' + (usesKey ? 'SSH 登入密碼' : 'sudo 提權密碼') + '</span>' +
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

// 明確區分不提權、免密碼提權及需要密碼的 sudo。
function sudoSettings(config, item) {
  const mode = !item.sudo ? 'off' : item.sudoCredentialId ? 'password' : 'passwordless';
  return '<div class="full settings-section" data-sudo-settings><div class="form-grid">' +
    select('sudoMode', 'sudo 提權方式', [['off', '不使用 sudo'], ['passwordless', '免密碼 sudo'], ['password', '使用 sudo 密碼']], mode) +
    '<div class="full form-grid" data-credential-picker="sudo"' + (mode === 'password' ? '' : ' hidden') + '>' +
    select('sudoCredentialId', 'sudo 提權密碼', sshOptions(config.credentials, 'sudo'), item.sudoCredentialId) +
    inlineCredential('sudo-credential-form', ' sudo 密碼', false) + '</div>' +
    '<p class="full muted ssh-feedback">sudo 密碼通常是 SSH 登入帳號在主機上輸入的密碼。選好方式後可獨立測試提權。</p>' +
    '<div class="full"><button class="btn btn-outline-secondary" type="button" data-test-sudo>測試 sudo 提權</button></div>' +
    '<p class="full muted ssh-feedback" role="status" data-sudo-status hidden></p>' +
    '<div class="full" data-sudo-feedback><div role="alert" data-alert hidden></div></div>' +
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

// 依資料種類與目標類型產生設定表單欄位。
export function editorFields(config, kind, item, target) {
  const envs = values(config.environments);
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
        roster('jumps', '跳板順序', listed(config.jumps), item.jumps) + sudoSettings(config, item) +
        '</div></details>' + test;
    }
    case 'services':
      return main + select('hostId', '所在主機', config.hosts.map(host => [host.id, host.name + ' · ' + host.env]), item.hostId) +
        select('check', '檢查方式', [['systemd', 'SSH / systemd'], ['http', 'HTTP 健康檢查']], item.check ?? 'systemd') +
        input('address', '檢查目標', item.address) + '<p class="full muted" id="service-check-help"></p>';
    case 'credentials':
      return main + select('kind', '類型', Object.entries(credentialKinds), item.kind ?? 'password') +
        '<div class="field full" data-secret="password">' + input('secret', item.id ? '新密碼（留空保留）' : '密碼', '', 'password', !item.id) + '</div>' +
        '<div class="field full" data-secret="privateKey">' + textarea('secret', item.id ? '新私鑰（留空保留）' : '私鑰', '', !item.id) +
        input('passphrase', '私鑰密語（選填）', '', 'password', false) + '</div>';
    case 'groups': {
      const available = config[target === 'host' ? 'hosts' : 'services'].map(record => {
        const host = target === 'host' ? record : config.hosts.find(row => row.id === record.hostId);
        return [record.id, target === 'host' ? record.name + ' · ' + host.env : record.name + ' · ' + host?.name];
      });
      return main + targetField + (config.user.role === 'admin' ? checkbox('shared', '開放給具備成員環境權限的使用者', item.shared) : '') +
        roster('members', '群組成員', available, item.members);
    }
    case 'suites':
      return main + targetField + roster('templates', '模板執行順序',
        config.templates.filter(template => template.target === target)
          .map(template => [template.id, template.name + (template.published ? '' : '（草稿）')]), item.templates) +
        '<p class="full muted">命令會依這裡的順序執行。命令群內的每份模板都發布且適用於目標後，才會出現在執行選單。</p>';
    case 'templates':
      return main + targetField + input('timeout', '逾時秒數（1–120）', item.timeout ?? 15, 'number') +
        checkbox('published', '發布模板', item.published ?? false) +
        '<p class="full muted">發布後，符合目標及環境權限的人才可以執行。</p>' +
        (target === 'host' ? checkbox('elevated', '以 sudo 執行', item.elevated) +
          textarea('command', '遠端命令', item.command, true) +
          select('parser', '解析方式', [['text', '純文字'], ['json', 'JSON'], ['key', '鍵值'], ['regex', '正規表示式']], item.parser ?? 'text') +
          input('selector', 'JSON 欄位路徑、鍵名或正規表示式', item.selector, 'text', false) +
          '<p class="full muted">純文字會顯示完整輸出。JSON 欄位可填 system.kernel，鍵值可填 VERSION，正規表示式會優先取第一個捕獲群組。</p>' +
          '<div class="full"><details><summary>預覽輸出解析</summary>' + textarea('sample', '範例輸出') +
          '<button type="button" class="btn btn-outline-secondary" data-preview>預覽解析</button><pre data-preview-result hidden></pre></details></div>'
          : '<p class="full muted">服務模板控制逾時及開放環境。檢查方式和目標在各服務的設定中指定。</p>') +
        roster('envs', '開放環境（留空代表不限）', envs, item.envs);
    case 'users':
      return input('username', '登入帳號', item.username) +
        select('role', '角色', [['admin', 'admin'], ['dev', 'dev'], ['viewer', 'viewer']], item.role ?? 'viewer') +
        input('password', item.id ? '新密碼（至少 6 字元，留空保留）' : '密碼（至少 6 字元）', '', 'password', !item.id, 6) +
        '<p class="full muted" data-role-help></p>' +
        checkbox('active', '啟用帳號', item.active ?? true) + checkbox('elevated', '授權 DEV 提權', item.elevated) +
        roster('envs', 'viewer 授權環境', envs, item.envs);
    default:
      return '';
  }
}
