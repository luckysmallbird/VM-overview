import { formValue, html, option, options } from './forms.js';
import { targetVariables, variables, variableKeys, requiresPm2 } from './template-variables.js';

// 取得輸出欄位內的指定控制項。
const control = (row, name) => row.querySelector('[name="' + name + '"]');

// 依表單目前的執行方式整理要儲存或測試的模板。
export function templateFormValue(form) {
  const data = formValue(form);
  const template = { name: data.name, target: data.target, mode: data.mode, timeout: data.timeout,
    published: data.published, envs: data.envs };
  if (data.mode === 'service') return template;
  const scope = form.elements.serviceCheck?.value;
  if (scope && scope !== 'all') template.serviceCheck = scope;
  if (data.mode === 'ssh') Object.assign(template, { command: data.command, shell: data.shell, elevated: data.elevated });
  else Object.assign(template, { method: data.method, url: data.url, headers: data.headers,
    body: ['GET', 'HEAD'].includes(data.method) ? '' : data.body });
  template.fields = [...form.querySelectorAll('[data-output-field]')].map(row => {
    const value = name => control(row, name).value;
    const lineMode = value('ruleLineMode');
    const field = { name: value('ruleName'), source: value('ruleSource'), filter: value('ruleFilter'),
      line: lineMode === 'first' ? 1 : lineMode === 'last' ? -1 : lineMode === 'specific' ? Number(value('ruleLine')) : 0,
      parser: value('ruleParser') };
    if (field.parser === 'split') Object.assign(field, { separator: value('ruleSeparator'), delimiter: value('ruleDelimiter'), column: Number(value('ruleColumn')) });
    if (control(row, 'ruleFilterVariables').checked) field.filterVariables = true;
    if (field.parser === 'jsonMatch') {
      field.arrayPath = value('ruleArrayPath');
      field.matchPath = value('ruleMatchPath');
      field.matchValue = value('ruleMatchValue');
    }
    if (['json', 'jsonMatch', 'key', 'regex'].includes(field.parser)) field.selector = value('ruleSelector');
    return field;
  });
  template.condition = { type: data.conditionType, expected: data.conditionExpected, field: data.conditionField };
  return template;
}

// 將單一解析值或錯誤轉成可安全顯示的文字。
export function fieldValue(field) {
  if (!field) return '—';
  if (field.error) return '<span class="text-danger">' + html(field.error) + '</span>';
  const value = typeof field.value === 'string' ? field.value : JSON.stringify(field.value, null, 2);
  return '<span class="output-value">' + html(value) + '</span>';
}

// 顯示預覽或測試回傳的欄位、完整輸出與判定結果。
function resultMarkup(result) {
  const labels = { success: '成功', unhealthy: '未符合成功判定', parse: '解析異常', command: '命令失敗' };
  const status = labels[result.status] || '執行失敗';
  return '<div class="actions"><span class="pill status-' + (result.status === 'success' ? 'success' : 'attention') + '">' + html(status) + '</span></div>' +
    (result.message ? '<p class="muted">' + html(result.message) + '</p>' : '') +
    (result.fields?.length ? '<dl class="facts settings-body">' + result.fields.map(field => '<dt>' + html(field.name) + '</dt><dd>' + fieldValue(field) + '</dd>').join('') + '</dl>'
      : result.value !== undefined ? '<pre>' + fieldValue({ value: result.value }) + '</pre>' : '');
}

// 切換區塊及必填欄位，避免隱藏的控制項擋住表單送出。
function showGroup(group, show) {
  group.hidden = !show;
  group.querySelectorAll('input, select, textarea, button').forEach(element => { element.disabled = !show; });
}

// 依解析方式切換欄位設定與範例說明。
function updateRule(row, mode) {
  const source = control(row, 'ruleSource');
  const allowed = mode === 'http' ? ['stdout', 'httpStatus'] : ['stdout', 'stderr', 'exitCode'];
  for (const choice of source.options) {
    choice.disabled = choice.hidden = !allowed.includes(choice.value);
    if (choice.value === 'stdout') choice.textContent = mode === 'http' ? 'HTTP Response Body' : 'stdout';
  }
  if (!allowed.includes(source.value)) source.value = 'stdout';
  const parser = control(row, 'ruleParser').value;
  showGroup(row.querySelector('[data-rule-line]'), control(row, 'ruleLineMode').value === 'specific');
  showGroup(row.querySelector('[data-rule-split]'), parser === 'split');
  showGroup(row.querySelector('[data-rule-delimiter]'), parser === 'split' && control(row, 'ruleSeparator').value === 'custom');
  showGroup(row.querySelector('[data-rule-match]'), parser === 'jsonMatch');
  showGroup(row.querySelector('[data-rule-selector]'), ['json', 'jsonMatch', 'key', 'regex'].includes(parser));
  const selector = control(row, 'ruleSelector');
  const hints = {
    json: ['JSON 欄位路徑（留空取整份 JSON）', '例如 data.version、items.0.name，可從範例 JSON 自動提示欄位。'],
    jsonMatch: ['每筆要取的欄位（留空取完整項目）', '例如 pm2_env.status。結果會依原始順序列出每筆的值。'],
    key: ['鍵名', '例如 VERSION，從 VERSION=Ubuntu 取出 Ubuntu。'],
    regex: ['正規表示式', '例如 ^Version:\\s*(.+)，會優先取第一個捕獲群組。'],
  };
  if (hints[parser]) {
    selector.closest('label').querySelector('span').textContent = hints[parser][0];
    row.querySelector('[data-selector-help]').textContent = hints[parser][1];
  }
  selector.required = parser === 'key' || parser === 'regex';
  if (parser === 'json') selector.setAttribute('list', 'json-paths');
  else selector.removeAttribute('list');
}

// 從範例 JSON 建立欄位路徑提示，包含陣列索引。
function jsonPaths(sample) {
  const paths = [];
  function visit(value, prefix, depth) {
    if (depth > 8 || value === null || typeof value !== 'object') return;
    for (const key of Object.keys(value)) {
      if (paths.length >= 150) return;
      if (key.includes('.')) continue;
      const path = prefix ? prefix + '.' + key : key;
      paths.push(path);
      visit(value[key], path, depth + 1);
    }
  }
  try { visit(JSON.parse(sample), '', 0); } catch { /* 非 JSON 範例可照常手動輸入取值設定。 */ }
  return paths;
}

// 接上執行類型切換、欄位新增、即時預覽和單一目標測試。
export function configureTemplateEditor(form, api, config) {
  const mode = form.elements.mode;
  const fieldList = form.querySelector('[data-output-fields]');
  const condition = form.elements.conditionType;
  const sample = form.elements.sample;
  const preview = form.querySelector('[data-preview-result]');
  const test = form.querySelector('[data-test-template]');
  const testMessage = form.querySelector('[data-template-test-message]');
  const testResult = form.querySelector('[data-template-test-result]');
  const target = form.elements.target.value;
  const targetValues = form.querySelector('[data-target-values]');
  const scope = form.elements.serviceCheck;
  let previousScope;
  let version = 0;
  let timer;
  let previewEnabled = false;
  let testing = false;

  // 切換測試目標時，顯示此服務或主機實際提供的變數。
  function showTargetValues() {
    const id = form.querySelector('[name="testTarget"]:checked')?.value;
    const record = (target === 'host' ? config.hosts : config.services).find(item => item.id === id);
    const host = target === 'host' ? record : config.hosts.find(item => item.id === record?.hostId);
    if (!host || mode.value === 'service') {
      targetValues.textContent = '';
      return;
    }
    const values = targetVariables({ record, host }, target);
    targetValues.textContent = variables.filter(item => Object.hasOwn(values, item.key) ||
      (target === 'service' && item.key === 'service.port')).map(item => {
      const token = '{{' + item.key + '}}';
      const name = mode.value === 'ssh' ? '$' + item.shell + '  /  ' + token : token;
      const value = values[item.key] || (item.key === 'service.pm2Home' ? '未指定，沿用登入環境' : '未設定');
      return name + ' = ' + value;
    }).join('\n');
  }

  // 依執行方式及現有欄位更新可選的成功判定與輸入項目。
  function update() {
    const custom = mode.value !== 'service';
    const http = mode.value === 'http';
    if (target === 'service') showGroup(form.querySelector('[data-service-check]'), custom);
    showTargetValues();
    for (const group of form.querySelectorAll('[data-template-mode]')) showGroup(group, group.dataset.templateMode === mode.value);
    showGroup(form.querySelector('[data-template-output]'), custom);
    showGroup(form.querySelector('[data-template-condition]'), custom);
    showGroup(form.querySelector('[data-template-sample]'), custom);
    showGroup(form.querySelector('[data-http-body]'), http && !['GET', 'HEAD'].includes(form.elements.method.value));
    if (!custom) return;
    const rows = [...fieldList.querySelectorAll('[data-output-field]')];
    for (const row of rows) updateRule(row, mode.value);
    if (scope) {
      const pm2 = requiresPm2(templateFormValue(form));
      if (pm2 && previousScope === undefined) previousScope = scope.value;
      if (!pm2 && previousScope !== undefined) {
        scope.value = previousScope;
        previousScope = undefined;
      }
      if (pm2) scope.value = 'pm2';
      scope.disabled = pm2;
    }
    form.querySelector('[data-add-field]').disabled = rows.length >= 16;
    for (const choice of condition.options) {
      choice.disabled = choice.hidden = (choice.value === 'exitCode' && http) || (choice.value === 'httpStatus' && !http);
    }
    if (condition.selectedOptions[0]?.disabled) condition.value = 'default';
    const compare = ['fieldEquals', 'fieldContains'].includes(condition.value);
    showGroup(form.querySelector('[data-condition-field]'), compare);
    showGroup(form.querySelector('[data-condition-expected]'), condition.value !== 'default');
    const fieldChoice = form.elements.conditionField;
    const current = fieldChoice.value;
    const names = rows.map(row => control(row, 'ruleName').value.trim()).filter(Boolean);
    fieldChoice.innerHTML = option('', '請選擇', current) + options([...new Set(names)].map(name => [name, name]), current);
    form.elements.conditionExpected.required = !['default', 'fieldEquals'].includes(condition.value);
    form.querySelector('[data-sample-label]').textContent = http ? 'HTTP Response Body' : 'stdout';
    showGroup(form.querySelector('[data-sample-ssh]'), !http);
    showGroup(form.querySelector('[data-sample-http]'), http);
    form.querySelector('#json-paths').innerHTML = jsonPaths(sample.value).map(path => option(path, path, '')).join('');
  }

  // 只使用範例資料解析，不會向主機或 HTTP 服務發送請求。
  async function parsePreview(request) {
    if (mode.value === 'service') return;
    const data = templateFormValue(form);
    try {
      const id = form.querySelector('[name="testTarget"]:checked')?.value;
      const result = await api('templates/preview', 'POST', { target, id, mode: data.mode, fields: data.fields, condition: data.condition,
        stdout: sample.value, ...(data.mode === 'http' ? { httpStatus: Number(form.elements.sampleHttpStatus.value) }
          : { stderr: form.elements.sampleStderr.value, exitCode: Number(form.elements.sampleExitCode.value) }) });
      if (version === request) preview.innerHTML = resultMarkup(result);
    } catch (error) {
      if (version === request) preview.textContent = error.message;
    }
  }

  // 文字輸入或規則調整後延遲預覽，忽略較早的回應。
  function schedule(immediate = false) {
    const request = ++version;
    clearTimeout(timer);
    if (!previewEnabled || mode.value === 'service') return;
    preview.textContent = '正在解析…';
    if (immediate) void parsePreview(request);
    else timer = setTimeout(() => void parsePreview(request), 300);
  }

  form.addEventListener('input', event => {
    if (event.target.closest('[data-picker]') || event.target.matches('[data-insert-variable]')) return;
    if (event.target.name === 'ruleFilter' && variableKeys(event.target.value).length) {
      control(event.target.closest('[data-output-field]'), 'ruleFilterVariables').checked = true;
    }
    if (event.target.closest('[data-template-sample]')) previewEnabled = true;
    update();
    schedule();
  });
  form.addEventListener('change', event => {
    if (event.target.name === 'testTarget') {
      showTargetValues();
      schedule(true);
      return;
    }
    if (event.target.closest('[data-picker]')) return;
    if (event.target.matches('[data-insert-variable]')) {
      const picker = event.target;
      const row = picker.closest('[data-output-field]') || form;
      const input = control(row, picker.dataset.insertVariable);
      if (!picker.value) return;
      input.setRangeText(picker.value, input.selectionStart, input.selectionEnd, 'end');
      picker.value = '';
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    update();
    schedule();
  });
  form.querySelector('[data-add-field]').addEventListener('click', () => {
    if (fieldList.children.length >= 16) return;
    fieldList.append(form.querySelector('[data-output-field-template]').content.cloneNode(true));
    update();
    fieldList.lastElementChild.querySelector('input').focus();
    schedule();
  });
  fieldList.addEventListener('click', event => {
    if (!event.target.closest('[data-remove-field]')) return;
    event.target.closest('[data-output-field]').remove();
    update();
    schedule();
  });
  form.querySelector('[data-preview]').addEventListener('click', () => { previewEnabled = true; schedule(true); });

  // 實際測試只在使用者確認後發送，原始輸出可直接拿來繼續調整規則。
  test.addEventListener('click', async () => {
    const selected = form.querySelector('[name="testTarget"]:checked');
    if (testing) return;
    if (!selected) { testMessage.textContent = '請先選擇實際測試目標。'; return; }
    const data = templateFormValue(form);
    const label = selected.closest('label').dataset.label;
    if (!window.confirm('確定要對「' + label + '」實際執行目前的模板？')) return;
    testing = true;
    test.disabled = true;
    testMessage.textContent = '測試執行中…';
    testResult.innerHTML = '';
    try {
      const result = await api('templates/test', 'POST', { template: data, id: selected.value });
      testMessage.textContent = '測試完成。執行目標為 ' + label + '。';
      testResult.innerHTML = resultMarkup(result);
      if (selected.checked && mode.value === data.mode && data.mode !== 'service' && result.stdout !== undefined) {
        sample.value = result.stdout;
        form.elements.sampleStderr.value = result.stderr ?? '';
        form.elements.sampleExitCode.value = result.exitCode ?? 0;
        form.elements.sampleHttpStatus.value = result.httpStatus ?? 200;
        previewEnabled = true;
        update();
        schedule(true);
      }
    } catch (error) { testMessage.textContent = error.message; }
    finally { testing = false; test.disabled = false; }
  });
  update();
}
