import { createHash, randomUUID } from 'node:crypto';
import { variables, outputVariableKeys, requiresPm2, requiresServicePort } from '../public/template-variables.js';
import { InputError, hashPassword, hasValidPasswordLength, minPasswordLength, maxPasswordLength } from './store.js';

export const entities = ['hosts', 'services', 'jumps', 'credentials', 'groups', 'templates', 'suites', 'users'];
const removableEntities = ['hosts', 'services', 'jumps', 'credentials', 'groups', 'templates', 'suites'];
const entityLabels = { hosts: '主機', services: '服務', jumps: '跳板', credentials: '登入資料', users: '使用者',
  groups: '群組', templates: '命令模板', suites: '命令群' };
// 依 ID 找出對應的資料。
const find = (items, id) => items.find(item => item.id === id);
// 舊帳號沿用環境授權，逐項授權的服務必須同時符合所在主機權限。
export function canAccessTarget(user, target, record, host) {
  if (!record || !host) return false;
  if (user.role === 'admin') return true;
  if (user.hostIds === undefined) return user.envs?.includes(host.env) === true;
  return user.hostIds.includes(host.id) && (target === 'host' || user.serviceIds.includes(record.id));
}
// 找出目標主機，服務目標則透過主機 ID 查找。
export const hostFor = (config, target, record) =>
  target === 'host' ? record : find(config.hosts, record?.hostId);

// 找出使用這筆登入資料的主機、跳板及 SSH 帳號。
function credentialReferences(config, credentialId) {
  const hosts = config.hosts.filter(host => [host.credentialId, host.sudoCredentialId, host.suCredentialId].includes(credentialId))
    .map(({ id, name, username }) => ({ target: 'hosts', id, name, username }));
  const jumps = config.jumps.filter(jump => jump.credentialId === credentialId)
    .map(({ id, name, username }) => ({ target: 'jumps', id, name, username }));
  return [...hosts, ...jumps];
}

// 找出刪除前必須先調整的設定，歷史執行紀錄保留原樣。
function entityReferences(config, kind, id) {
  const references = [];
  const add = (target, records) => references.push(...records.map(({ id, name }) => ({ target, id, name })));
  if (kind === 'credentials') return credentialReferences(config, id);
  if (kind === 'hosts') add('services', config.services.filter(service => service.hostId === id));
  if (kind === 'hosts' || kind === 'services') {
    const target = kind === 'hosts' ? 'host' : 'service';
    add('groups', config.groups.filter(group => group.target === target && group.members.includes(id)));
    // 防止刪除後重新匯入相同 ID 時，舊授權指向另一台主機。
    const key = target === 'host' ? 'hostIds' : 'serviceIds';
    references.push(...config.users.filter(user => user[key]?.includes(id))
      .map(user => ({ target: 'users', id: user.id, name: user.username })));
  }
  if (kind === 'jumps') add('hosts', config.hosts.filter(host => (host.jumps || []).includes(id)));
  if (kind === 'templates') add('suites', config.suites.filter(suite => suite.templates.includes(id)));
  return references;
}

// 依使用者權限篩選設定，整理成可回傳給網頁的資料。
export function visibleConfiguration(config, user) {
  const { hosts, services, templates, suites, groups } = config;
  const admin = user.role === 'admin';
  const allowedHosts = hosts.filter(host => canAccessTarget(user, 'host', host, host));
  const environments = new Set(user.hostIds === undefined ? user.envs : allowedHosts.map(host => host.env));
  const visible = {
    environments: admin ? config.environments : config.environments.filter(env => environments.has(env)),
    hosts: allowedHosts.map(host => ({
      ...(admin ? host : { id: host.id, name: host.name, host: host.host, env: host.env }),
      rootEnabled: hasElevation(host),
    })),
    services: services.filter(service => {
      const host = hostFor(config, 'service', service);
      return canAccessTarget(user, 'service', service, host);
    }).map(service => admin ? service : { id: service.id, name: service.name, hostId: service.hostId, port: service.port }),
  };
  visible.templates = templates.filter(template =>
    admin || (template.published && (!template.envs.length || template.envs.some(env => environments.has(env)))))
    .map(template => admin ? (template.http?.payload ? { ...template, http: {
      method: template.http.method, url: template.http.url, protected: true,
    } } : template) : {
      id: template.id, name: template.name, target: template.target, elevated: template.elevated,
    });
  const authorizedTemplates = new Set(visible.templates.map(item => item.id));
  visible.suites = suites.filter(suite => admin || suite.templates.every(id => authorizedTemplates.has(id)));
  const allowedIds = {
    host: new Set(visible.hosts.map(host => host.id)),
    service: new Set(visible.services.map(service => service.id)),
  };
  visible.groups = groups.filter(group => admin || ((group.owner === user.id || group.shared) &&
    group.members.every(id => allowedIds[group.target].has(id))));

  if (admin) {
    visible.jumps = config.jumps;
    visible.credentials = config.credentials.map(({ id, name, kind, createdAt }) =>
      ({ id, name, kind, createdAt, references: credentialReferences(config, id) }));
    visible.users = config.users.map(({ id, username, role, envs, active, elevated, hostIds, serviceIds }) =>
      ({ id, username, role, envs, active, elevated, hostIds, serviceIds }));
    visible.references = Object.fromEntries(removableEntities.filter(kind => kind !== 'credentials').map(kind => [kind,
      Object.fromEntries(config[kind].map(item => [item.id, entityReferences(config, kind, item.id)]))]));
  }
  return visible;
}

// 去除文字前後空白，並檢查必填和長度限制。
function string(value, label, limit = 255, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((required && !text) || text.length > limit) throw new InputError(label + '格式不正確。');
  return text;
}

// 確認輸入值位於允許的選項中。
function choice(value, options, label) {
  if (!options.includes(value)) throw new InputError(label + '無效。');
  return value;
}

// 將輸入轉成整數並檢查範圍。
function number(value, low, high, label) {
  const parsed = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < low || parsed > high) throw new InputError(label + '超出範圍。');
  return parsed;
}

// 保留原始文字中的空白，適用於腳本、分隔符號及比對內容。
function literal(value, label, limit, required = false) {
  const text = typeof value === 'string' ? value : '';
  if ((required && !text) || text.length > limit) throw new InputError(label + '格式不正確。');
  return text;
}

// 驗證 ID 清單的長度、重複項目與參照是否有效。
function ids(value, allowed, label, min = 0, max = 100) {
  if (!Array.isArray(value) || value.length < min || value.length > max
      || new Set(value).size !== value.length || value.some(id => !allowed.includes(id))) {
    throw new InputError(label + '包含無效或重複的項目。');
  }
  return value;
}

// 僅允許既有帳號保留原授權，新增帳號和角色變更都須明確指定目標。
function userPermissions(config, input, old, record) {
  if (record.role === 'admin') return { envs: [] };
  if (input.keepLegacy === true) {
    if (!old || old.role !== record.role || old.hostIds !== undefined) {
      throw new InputError('請重新選擇授權主機與服務。');
    }
    return { envs: old.envs };
  }
  const hostIds = ids(input.hostIds, config.hosts.map(host => host.id), '授權主機', 0, config.hosts.length);
  const serviceIds = ids(input.serviceIds, config.services.map(service => service.id), '授權服務', 0, config.services.length);
  if (record.active && !hostIds.length) throw new InputError('請至少勾選一台主機，再啟用帳號。');
  const selectedHosts = new Set(hostIds);
  const selectedServices = new Set(serviceIds);
  for (const service of config.services) {
    if (selectedServices.has(service.id) && !selectedHosts.has(service.hostId)) {
      throw new InputError('請一併授權「' + service.name + '」所在的主機，或取消該服務。');
    }
  }
  return { envs: [], hostIds, serviceIds };
}

// 舊版主機模板使用 SSH，舊版服務模板使用內建檢查。
export function templateMode(template) {
  return template.mode || (template.target === 'service' ? 'service' : 'ssh');
}

// 依實際連線路徑識別主機，同一台機器的多個服務一起執行。
export function sshRoute(config, host) {
  const hops = [...(host.jumps || []).map(id => find(config.jumps, id)), host];
  if (hops.some(hop => !hop)) throw new InputError('找不到設定中的跳板。');
  const addresses = hops.map(hop => [hop.host.toLowerCase(), hop.port ?? 22]);
  return hops.map((hop, index) => ({
    hop, key: JSON.stringify(addresses.slice(0, index + 1)),
  }));
}

// 同一路徑只能用一組登入資料，避免重複連線或誤用其他帳號。
export function hostBatches(config, candidates) {
  const batches = new Map();
  const logins = new Map();
  for (const [index, candidate] of candidates.entries()) {
    const route = sshRoute(config, candidate.host);
    for (const { hop, key } of route) {
      const login = JSON.stringify([hop.username, hop.credentialId, hop.fingerprint?.replace(/=$/, '')]);
      if (logins.has(key) && logins.get(key) !== login) {
        throw new InputError('同一 SSH 路徑有不同的登入設定，請分開執行。');
      }
      logins.set(key, login);
    }
    const key = route.at(-1).key;
    if (!batches.has(key)) batches.set(key, { route, indices: [] });
    batches.get(key).indices.push(index);
  }
  return [...batches.values()];
}

// 解密 HTTP 請求的內容，供實際執行與管理員編輯使用。
export function httpSettings(store, template) {
  const { method, url, payload, headers = '', body = '' } = template.http;
  if (!payload) return { method, url, headers, body };
  try {
    return { method, url, ...JSON.parse(store.decrypt(payload)) };
  } catch {
    throw new InputError('無法解密 HTTP 請求內容，請確認 CREDENTIAL_KEY。');
  }
}

// 驗證每個輸出欄位的來源、篩選、行數和解析規則。
export function templateOutputSettings(input, mode) {
  const sources = mode === 'http' ? ['stdout', 'httpStatus'] : ['stdout', 'stderr', 'exitCode'];
  const rows = input.fields ?? [];
  if (!Array.isArray(rows) || rows.length > 16) throw new InputError('最多可設定 16 個輸出欄位。');
  const fields = rows.map(field => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) throw new InputError('輸出欄位格式不正確。');
    const name = string(field.name, '輸出欄位名稱', 100);
    const source = choice(field.source ?? 'stdout', sources, '「' + name + '」的輸出來源');
    const parser = choice(field.parser ?? 'text', ['text', 'split', 'json', 'jsonMatch', 'regex', 'key'], '解析方式');
    const result = { name, source, parser, filter: literal(field.filter, '關鍵字', 250),
      line: number(field.line ?? 0, -10000, 10000, '行數') };
    if (parser === 'split') {
      result.separator = choice(field.separator ?? 'whitespace', ['whitespace', 'comma', 'tab', 'custom'], '分隔方式');
      result.delimiter = result.separator === 'custom' ? literal(field.delimiter, '自訂分隔符號', 50, true) : '';
      result.column = number(field.column ?? 1, 1, 10000, '欄位位置');
    }
    if (field.filterVariables === true) result.filterVariables = true;
    if (parser === 'jsonMatch') {
      result.arrayPath = string(field.arrayPath, 'JSON 陣列路徑', 250, false);
      result.matchPath = string(field.matchPath, 'JSON 比對欄位', 250);
      result.matchValue = literal(field.matchValue, 'JSON 比對值', 250, true);
    }
    if (['json', 'jsonMatch', 'regex', 'key'].includes(parser)) {
      result.selector = literal(field.selector, '取值設定', 250, parser === 'regex' || parser === 'key');
      if (parser === 'regex') {
        try { new RegExp(result.selector, 'm'); } catch { throw new InputError('「' + name + '」的正規表示式格式有誤。'); }
      }
    }
    return result;
  });
  if (new Set(fields.map(field => field.name)).size !== fields.length) throw new InputError('輸出欄位名稱不可重複。');

  const definition = input.condition ?? {};
  if (typeof definition !== 'object' || Array.isArray(definition)) throw new InputError('成功判定格式不正確。');
  const types = ['default', 'contains', 'fieldEquals', 'fieldContains', mode === 'http' ? 'httpStatus' : 'exitCode'];
  const type = choice(definition.type ?? 'default', types, '成功判定方式');
  const condition = { type };
  if (type === 'exitCode') condition.expected = number(definition.expected, 0, 255, '退出碼');
  if (type === 'httpStatus') condition.expected = number(definition.expected, 100, 599, 'HTTP 狀態碼');
  if (['contains', 'fieldEquals', 'fieldContains'].includes(type)) condition.expected = literal(definition.expected, '預期內容', 1000, type !== 'fieldEquals');
  if (['fieldEquals', 'fieldContains'].includes(type)) condition.field = choice(definition.field, fields.map(field => field.name), '判定欄位');
  // 既有文字篩選預設保留原文，只有啟用變數的規則才會代入。
  const allowed = variables.filter(item => input.target === 'service' || item.key.startsWith('host.'));
  for (const field of fields) {
    for (const key of outputVariableKeys(field)) {
      if (!allowed.some(item => item.key === key)) throw new InputError('「' + field.name + '」無法使用變數 ' + key + '。');
    }
  }
  return { fields, condition };
}

// 驗證模板的執行設定，既有模板仍可使用原本的資料格式。
export function templateSettings(config, input, old) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('請提供有效的模板設定。');
  const target = choice(input.target, ['host', 'service'], '目標類型');
  if (old && old.target !== target) throw new InputError('請新增一筆模板以使用不同目標類型。');
  const mode = choice(input.mode ?? templateMode({ target }), target === 'service' ? ['ssh', 'http', 'service'] : ['ssh', 'http'], '執行方式');
  const settings = { target, version: (old?.version || 0) + 1, published: input.published === true,
    elevated: mode === 'ssh' && input.elevated === true, envs: ids(input.envs || [], config.environments, '開放環境'),
    timeout: number(input.timeout ?? 15, 1, 120, '逾時秒數') };
  // 相容既有 API 的單一解析欄位及內建服務檢查。
  if (input.mode === undefined && input.fields === undefined) {
    if (target === 'host') {
      settings.command = string(input.command, '命令', 4096);
      settings.parser = choice(input.parser || 'text', ['text', 'json', 'regex', 'key'], '解析方式');
      settings.selector = string(input.selector, '取值設定', 250, ['regex', 'key'].includes(settings.parser));
      if (settings.parser === 'regex') {
        try { new RegExp(settings.selector, 'm'); } catch { throw new InputError('正規表示式格式有誤。'); }
      }
    }
    return settings;
  }
  settings.mode = mode;
  if (mode === 'service') return settings;
  if (target === 'service' && input.serviceCheck && input.serviceCheck !== 'all') {
    settings.serviceCheck = choice(input.serviceCheck, ['pm2', 'systemd', 'http', 'custom'], '適用服務類型');
  }
  if (mode === 'ssh') {
    settings.command = literal(input.command, 'Shell Script', 16384, true).replace(/\r\n/g, '\n');
    if (!settings.command.trim()) throw new InputError('請輸入 Shell Script。');
    settings.shell = choice(input.shell ?? 'sh', ['sh', 'bash', 'bash-login', 'login'], 'Shell 類型');
  } else {
    const method = choice(input.method ?? 'GET', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], 'HTTP 方法');
    const url = string(input.url, 'HTTP 網址', 2048);
    // 代入範例值驗證網址結構，實際發送前再驗證完整網址。
    const sampleValues = { 'host.address': 'example.test', 'host.name': 'host', 'host.env': 'DEV',
      ...(target === 'service' ? { 'service.name': 'service', 'service.port': '8080', 'service.address': 'http://example.test/health' } : {}) };
    function checkVariables(value) {
      return value.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
        if (!Object.hasOwn(sampleValues, key)) throw new InputError('無效的 HTTP 模板變數 ' + key + '。');
        return sampleValues[key];
      });
    }
    let parsed;
    try { parsed = new URL(checkVariables(url)); }
    catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError('請填寫完整的 HTTP(S) 網址或服務網址變數。');
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new InputError('請填寫不含帳密的 HTTP(S) 網址。');
    const headers = string(input.headers, 'HTTP Headers', 16384, false);
    for (const line of headers.split(/\r?\n/).filter(Boolean)) {
      if (!/^[!#$%&'*+.^_`|~\w-]+:\s*[^\r\n]*$/.test(line)) throw new InputError('HTTP Header 請每行使用 Name: value 的格式。');
      checkVariables(line);
    }
    const body = typeof input.body === 'string' ? input.body : '';
    if (body.length > 32768) throw new InputError('HTTP Body 過長。');
    if (['GET', 'HEAD'].includes(method) && body) throw new InputError('GET 和 HEAD 請留空 Body。');
    checkVariables(body);
    settings.http = { method, url, headers, body };
  }
  const output = templateOutputSettings(input, mode);
  if (target === 'host' && requiresServicePort(settings)) {
    throw new InputError('服務 Port 變數只能用於服務模板。');
  }
  if (requiresPm2({ ...settings, ...output })) {
    if (target !== 'service' || (settings.serviceCheck && settings.serviceCheck !== 'pm2')) {
      throw new InputError('使用 PM2 變數時，請選擇 SSH / PM2 服務。');
    }
    settings.serviceCheck = 'pm2';
  }
  return { ...settings, ...output };
}

// 驗證 SSH 位址和埠號。
function sshAddress(input) {
  const host = string(input.host, '主機位址');
  if (!/^[a-z0-9_.:\[\]-]+$/i.test(host)) throw new InputError('主機位址格式不正確。');
  return { host, port: number(input.port ?? 22, 1, 65535, 'SSH 埠') };
}

// 驗證 SSH 登入資料與已確認的主機指紋。
function connection(input, config) {
  const address = sshAddress(input);
  const fingerprint = string(input.fingerprint, 'SSH 主機指紋', 255, false);
  if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(fingerprint)) throw new InputError('請先確認 SSH 主機指紋。');
  const credential = find(config.credentials, input.credentialId);
  if (!['password', 'privateKey'].includes(credential?.kind)) throw new InputError('請選擇 SSH 登入資料。');
  return {
    ...address, fingerprint, credentialId: credential.id,
    username: string(input.username, 'SSH 登入帳號', 100),
  };
}

// 依設定順序驗證跳板清單。
function sshJumps(input, config) {
  return ids(input.jumps || [], config.jumps.map(jump => jump.id), '跳板順序');
}

// 主機只能選一種提權方式，舊版 sudo 設定仍可直接使用。
function elevationSettings(input, config) {
  const sudo = input.sudo === true;
  if (input.suCredentialId) {
    if (sudo || input.sudoCredentialId) throw new InputError('請擇一使用 su root 或 sudo。');
    const suCredentialId = choice(input.suCredentialId, config.credentials.filter(item => item.kind === 'su').map(item => item.id), 'root 密碼');
    return { sudo: false, sudoCredentialId: '', suCredentialId };
  }
  const sudoCredentialId = sudo && input.sudoCredentialId
    ? choice(input.sudoCredentialId, config.credentials.filter(item => item.kind === 'sudo').map(item => item.id), 'sudo 提權密碼')
    : '';
  return { sudo, sudoCredentialId };
}

// 讓模板測試、執行選單及批次派送使用相同的提權條件。
export function hasElevation(host) {
  return host.sudo === true || Boolean(host.suCredentialId);
}

// 依測試步驟驗證位址、跳板及登入資料。
export function sshTestTarget(input, config, discover, elevated = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('請提供有效的連線設定。');
  const kind = choice(input.kind, ['hosts', 'jumps'], '連線類型');
  if (elevated && (kind !== 'hosts' || !hasElevation(input))) throw new InputError('請先在主機設定選擇提權方式。');
  return {
    ...(discover ? sshAddress(input) : connection(input, config)),
    jumps: sshJumps(input, config),
    ...(elevated ? elevationSettings(input, config) : {}),
  };
}

// 在同一次寫入交易中確認權限和引用，再刪除設定。
export async function deleteEntity(store, user, kind, id) {
  if (!removableEntities.includes(kind)) throw new InputError('此設定類型不支援刪除。', 404);
  if (user.role !== 'admin' && (kind !== 'groups' || user.role !== 'dev')) throw new InputError('權限不足。', 403);
  await store.transaction(async () => {
    const config = await store.configuration();
    const account = find(config.users, user.id);
    if (!account?.active || (account.role !== 'admin' && (kind !== 'groups' || account.role !== 'dev'))) {
      throw new InputError('權限不足。', 403);
    }
    const record = find(config[kind], id);
    if (!record) throw new InputError('找不到這筆資料。', 404);
    if (account.role !== 'admin' && (record.owner !== account.id || !visibleConfiguration(config, account).groups.some(group => group.id === id))) {
      throw new InputError('權限不足。', 403);
    }
    const references = entityReferences(config, kind, id);
    if (references.length) {
      const locations = references.map(({ target, name }) => entityLabels[target] + '「' + name + '」');
      throw new InputError('這筆資料仍被使用。請先調整以下項目的設定：' + locations.join('、') + '。', 409);
    }
    await store.save(kind, config[kind].filter(item => item.id !== id));
  });
}

// 檢查權限及欄位後，新增或更新指定類型的 JSON 資料。
export async function saveEntity(store, user, kind, input, id) {
  if (!entities.includes(kind)) throw new InputError('找不到設定類型。', 404);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('請提供有效的設定。');
  if (user.role !== 'admin' && (kind !== 'groups' || user.role !== 'dev')) throw new InputError('權限不足。', 403);

  return store.transaction(async () => {
    const config = await store.configuration();
    const account = find(config.users, user.id);
    if (!account?.active || (account.role !== 'admin' && (kind !== 'groups' || account.role !== 'dev'))) {
      throw new InputError('權限不足。', 403);
    }
    const rows = config[kind];
    const old = find(rows, id);
    if (id && !old) throw new InputError('找不到資料。', 404);
    if (account.role !== 'admin' && old && (old.owner !== account.id ||
        !visibleConfiguration(config, account).groups.some(group => group.id === id))) {
      throw new InputError('權限不足。', 403);
    }
    const record = { id: id || randomUUID() };
    if (kind !== 'users') record.name = string(input.name, '名稱', 100);

    switch (kind) {
      case 'hosts':
      case 'jumps':
        Object.assign(record, connection(input, config));
        if (kind === 'hosts') {
          record.env = choice(input.env, config.environments, '環境');
          record.jumps = sshJumps(input, config);
          Object.assign(record, elevationSettings(input, config));
        }
        break;
      case 'services': {
        record.hostId = choice(input.hostId, config.hosts.map(host => host.id), '所在主機');
        if (input.port != null && input.port !== '') {
          record.port = number(input.port, 1, 65535, '服務 Port（1～65535）');
        }
        record.check = choice(input.check, ['systemd', 'pm2', 'http', 'custom'], '服務檢查方式');
        record.address = string(input.address, '服務檢查目標', 2048, record.check !== 'custom');
        if (record.check === 'systemd' && !/^[A-Za-z0-9][A-Za-z0-9_.@:-]*$/.test(record.address)) {
          throw new InputError('systemd 單元名稱不正確。');
        }
        if (record.check === 'pm2') {
          const home = string(input.pm2Home, 'PM2_HOME', 2048, false);
          if (/[\x00-\x1f\x7f]/.test(record.address)) throw new InputError('PM2 程序名稱不可包含控制字元。');
          if (home && (!home.startsWith('/') || /[\x00-\x1f\x7f]/.test(home))) {
            throw new InputError('PM2_HOME 請填寫有效的絕對路徑。');
          }
          if (home) record.pm2Home = home;
        }
        if (record.check === 'http') {
          let url;
          try { url = new URL(record.address); } catch { throw new InputError('HTTP 網址不正確。'); }
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new InputError('請填寫不含帳密的 HTTP(S) 網址。');
        }
        break;
      }
      case 'credentials': {
        record.kind = choice(input.kind, ['password', 'privateKey', 'sudo', 'su'], '憑證類型');
        if (old && old.kind !== record.kind) throw new InputError('請新增一筆憑證以使用不同類型。');
        record.createdAt = old ? old.createdAt : new Date().toISOString();
        const secret = typeof input.secret === 'string' ? input.secret : '';
        if (secret.length > 32000) throw new InputError('憑證過長。');
        if (['sudo', 'su'].includes(record.kind) && /[\r\n]/.test(secret)) throw new InputError('提權密碼不可包含換行。');
        if (record.kind === 'su' && /[\x00-\x1f\x7f]/.test(secret)) throw new InputError('root 密碼不可包含終端機控制字元。');
        if (secret) record.secret = store.encrypt(secret);
        else if (old) record.secret = old.secret;
        else throw new InputError('請輸入憑證內容。');
        if (record.kind === 'privateKey') {
          const passphrase = string(input.passphrase, '私鑰密語', 2048, false);
          record.passphrase = passphrase ? store.encrypt(passphrase) : secret ? '' : old?.passphrase || '';
        }
        break;
      }
      case 'groups': {
        record.target = choice(input.target, ['host', 'service'], '目標類型');
        record.owner = old?.owner || user.id;
        record.shared = account.role === 'admin' && input.shared === true;
        const available = config[record.target === 'host' ? 'hosts' : 'services']
          .filter(item => canAccessTarget(account, record.target, item, hostFor(config, record.target, item)));
        record.members = ids(input.members, available.map(member => member.id), '群組成員', 1);
        break;
      }
      case 'templates': {
        Object.assign(record, templateSettings(config, input, old));
        if (record.http) {
          const { method, url, headers, body } = record.http;
          record.http = { method, url };
          if (headers || body) {
            if (requiresServicePort({ mode: 'http', http: { headers, body } })) record.http.requiresPort = true;
            record.http.payload = store.encrypt(JSON.stringify({ headers, body }));
          }
        }
        break;
      }
      case 'suites':
        record.target = choice(input.target, ['host', 'service'], '目標類型');
        record.templates = ids(input.templates, config.templates.filter(item => item.target === record.target).map(item => item.id), '命令模板', 1);
        break;
      case 'users': {
        record.username = string(input.username, '帳號', 64);
        if (!/^[a-z0-9_.-]+$/i.test(record.username)) throw new InputError('帳號格式不正確。');
        if (rows.some(item => item.id !== id && item.username === record.username)) throw new InputError('帳號名稱已使用。');
        record.role = choice(input.role, ['admin', 'dev', 'viewer'], '角色');
        record.active = input.active !== false;
        Object.assign(record, userPermissions(config, input, old, record));
        record.elevated = record.role === 'dev' && input.elevated === true;
        if (old?.active && old.role === 'admin' && (!record.active || record.role !== 'admin') &&
            !rows.some(item => item.id !== id && item.role === 'admin' && item.active)) {
          throw new InputError('至少須保留一位啟用中的管理員。', 409);
        }
        if (id === user.id && (!record.active || record.role !== 'admin')) throw new InputError('請由另一位管理員變更自己的權限。');
        if (input.password) {
          if (!hasValidPasswordLength(input.password)) {
            throw new InputError(`密碼須為 ${minPasswordLength} 至 ${maxPasswordLength} 字元。`);
          }
          record.passwordHash = await hashPassword(input.password);
        } else if (old) record.passwordHash = old.passwordHash;
        else throw new InputError('請輸入密碼。');
        break;
      }
    }

    const next = old ? rows.map(row => row.id === record.id ? record : row) : [...rows, record];
    await store.save(kind, next);
    return { id: record.id, createdAt: record.createdAt };
  });
}

// 整理匯入時會新增或變更的欄位，讓使用者比對設定內容。
function hostImportChanges(config, before, after) {
  const fields = { name: '名稱', env: '環境', host: '位址', port: 'SSH 埠', username: 'SSH 帳號',
    credentialId: 'SSH 登入資料', fingerprint: '主機指紋', jumps: '跳板順序',
    sudo: 'sudo 提權', sudoCredentialId: 'sudo 密碼', suCredentialId: 'su root 密碼' };
  // 將引用 ID 轉成容易辨識的設定名稱。
  function reference(kind, id) {
    const item = find(config[kind], id);
    return item ? `${item.name} (${id})` : id;
  }
  // 使用和表單一致的文字顯示連線及提權設定。
  function display(key, value) {
    if (key === 'jumps') return (value || []).map(id => reference('jumps', id)).join(' → ') || '直連';
    if (key === 'sudo') return value ? '啟用' : '停用';
    if (key.endsWith('CredentialId') || key === 'credentialId') return value ? reference('credentials', value) : '無';
    return String(value ?? '—');
  }
  return Object.entries(fields).filter(([key]) => (key !== 'suCredentialId' || before?.suCredentialId || after[key]) &&
      (!before || JSON.stringify(before[key]) !== JSON.stringify(after[key])))
    .map(([key, label]) => ({ label, before: before ? display(key, before[key]) : null, after: display(key, after[key]) }));
}

// 在記憶體驗證匯入資料，產生預覽與可一次儲存的主機清單。
export async function planHostImport(config, user, records) {
  if (user.role !== 'admin') throw new InputError('權限不足。', 403);
  if (!Array.isArray(records) || !records.length || records.length > 100) throw new InputError('請提供 1 至 100 筆主機設定。');
  const suppliedIds = records.flatMap(row => row?.id === undefined || row.id === '' ? [] : [row.id]);
  const revision = createHash('sha256').update(JSON.stringify([
    records, config.hosts, config.environments, config.jumps, config.credentials,
  ])).digest('hex');
  const stagedConfig = { ...config, hosts: [...config.hosts] };
  const staged = {
    configuration: async () => stagedConfig, transaction: async operation => operation(),
    save: async (kind, value) => { stagedConfig[kind] = value; },
  };
  const rows = [];
  for (const [index, row] of records.entries()) {
    const preview = { row: index + 1, id: typeof row?.id === 'string' ? row.id : '',
      name: typeof row?.name === 'string' ? row.name : '', changes: [] };
    try {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new InputError('請提供主機設定物件。');
      if (row.id !== undefined && row.id !== '' &&
          (typeof row.id !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(row.id) ||
          (row.id === 'new' && !find(config.hosts, row.id)) || suppliedIds.filter(id => id === row.id).length > 1)) {
        throw new InputError('主機 ID 無效或重複。');
      }
      const missing = [];
      if (typeof row.credentialId === 'string' && row.credentialId && !find(config.credentials, row.credentialId)) missing.push('SSH 登入資料 ' + row.credentialId);
      if (row.sudo === true && typeof row.sudoCredentialId === 'string' && row.sudoCredentialId &&
          !find(config.credentials, row.sudoCredentialId)) missing.push('sudo 密碼 ' + row.sudoCredentialId);
      if (Array.isArray(row.jumps)) {
        for (const id of row.jumps) if (typeof id === 'string' && !find(config.jumps, id)) missing.push('跳板 ' + id);
      }
      if (missing.length) throw new InputError('找不到引用的設定：' + missing.join('、') + '。');
      const old = find(config.hosts, row.id);
      const { id } = await saveEntity(staged, user, 'hosts', row, old?.id);
      const saved = find(stagedConfig.hosts, id);
      if (!old && row.id) saved.id = row.id;
      preview.name = saved.name;
      preview.host = saved.host;
      preview.rootEnabled = hasElevation(saved);
      preview.changes = hostImportChanges(config, old, saved);
      preview.action = !old ? 'create' : preview.changes.length ? 'update' : 'unchanged';
      if (preview.action === 'unchanged') stagedConfig.hosts = stagedConfig.hosts.map(host => host.id === id ? old : host);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      preview.action = 'invalid';
      preview.error = error.message;
    }
    rows.push(preview);
  }
  const valid = rows.every(row => row.action !== 'invalid');
  return { rows, valid, revision, hosts: stagedConfig.hosts };
}

// 展開主機或服務群組，逐一確認帳號能否使用。
function runTargets(config, user, input) {
  if (user.role === 'viewer') throw new InputError('此帳號只有查看權限。', 403);
  const target = choice(input.target, ['host', 'service'], '目標類型');
  const group = input.groupId ? find(config.groups, input.groupId) : null;
  if (input.groupId && (!group || group.target !== target ||
      (!group.shared && group.owner !== user.id && user.role !== 'admin'))) {
    throw new InputError('無權存取這個群組。', 403);
  }
  const allowedRecords = target === 'host' ? config.hosts : config.services;
  const requested = group?.members || input.ids;
  if (!Array.isArray(requested) || !requested.length || requested.length > 100 || new Set(requested).size !== requested.length) {
    throw new InputError('請選擇有效的執行目標。');
  }
  const candidates = requested.map(id => {
    const record = find(allowedRecords, id);
    const host = hostFor(config, target, record);
    if (!canAccessTarget(user, target, record, host)) throw new InputError('批次包含未授權的目標，未派送任何檢查。', 403);
    return { record, host };
  });
  return { target, candidates, group };
}

// 在測試或派送前列出不適用的服務，避免只執行部分目標。
export function serviceTemplateIssue(template, candidates) {
  if (template.target !== 'service') return;
  const name = template.name ? '「' + template.name + '」' : '此模板';
  if (requiresServicePort(template)) {
    const missing = candidates.filter(({ record }) => !Number.isInteger(record.port) || record.port < 1 || record.port > 65535);
    if (missing.length) {
      const names = missing.map(({ record, host }) => record.name + '（' + host.name + '）').join('、');
      return new InputError(name + '需要服務 Port。請先設定以下服務的 Port（1～65535）再執行：' + names + '。');
    }
  }
  const labels = { pm2: 'SSH / PM2', systemd: 'SSH / systemd', http: 'HTTP', custom: '自訂命令模板' };
  const invalid = candidates.filter(({ record }) => {
    if (templateMode(template) === 'service') return !['systemd', 'pm2', 'http'].includes(record.check);
    if (!template.serviceCheck) return false;
    return record.check !== template.serviceCheck || (template.serviceCheck === 'pm2' && !record.address?.trim());
  });
  if (!invalid.length) return;
  const names = invalid.map(({ record, host }) => record.name + '（' + host.name + '）').join('、');
  const requirement = template.serviceCheck ? '僅適用於 ' + labels[template.serviceCheck] + ' 服務' : '需設定內建健康檢查方式';
  return new InputError(name + requirement + '。請確認以下服務的檢查方式與目標設定：' + names + '。');
}

// 檢查模板的發布、環境及提權條件，供選單與派送共用。
function templateIssue(template, target, candidates, user) {
  if (!template?.published || template.target !== target) {
    return new InputError('命令或命令群包含未發布的模板。');
  }
  if (template.elevated && user.role !== 'admin' && !user.elevated) {
    return new InputError('目前帳號沒有提權權限。', 403);
  }
  if (candidates.some(({ host }) => template.envs.length && !template.envs.includes(host.env))) {
    return new InputError('命令尚未開放給部分目標環境。', 403);
  }
  if (template.elevated && candidates.some(({ host }) => !hasElevation(host))) {
    return new InputError('部分目標主機尚未開啟提權。', 403);
  }
  return serviceTemplateIssue(template, candidates);
}

// 列出目前目標可執行的命令與命令群。
export function runOptions(config, user, input) {
  const { target, candidates } = runTargets(config, user, input);
  const options = [];
  const reasons = new Set();
  for (const template of config.templates.filter(item => item.target === target && item.published)) {
    const issue = templateIssue(template, target, candidates, user);
    if (issue) reasons.add(issue.message);
    else options.push({ type: 'template', id: template.id, name: template.name, elevated: template.elevated });
  }
  for (const suite of config.suites.filter(item => item.target === target)) {
    const templates = suite.templates.map(id => find(config.templates, id));
    const issue = templates.map(template => templateIssue(template, target, candidates, user)).find(Boolean);
    if (issue) reasons.add(issue.message);
    else if (templates.length) options.push({ type: 'suite', id: suite.id, name: suite.name,
      elevated: templates.some(template => template.elevated) });
  }
  return { options, reasons: [...reasons], hosts: hostBatches(config, candidates).length,
    targets: candidates.length, seconds: config.pacing?.seconds ?? 60 };
}

// 驗證指定命令能對所有目標執行，有越權就拒絕整批。
export function resolveRun(config, user, input) {
  const { target, candidates, group } = runTargets(config, user, input);
  const suite = input.suiteId ? find(config.suites, input.suiteId) : null;
  if (input.suiteId && (!suite?.templates.length || suite.target !== target)) throw new InputError('請選擇有模板且符合目標類型的命令群。');
  const templates = (suite?.templates || [input.templateId]).map(id => find(config.templates, id));

  for (const template of templates) {
    const issue = templateIssue(template, target, candidates, user);
    if (issue) throw issue;
  }
  return { target, candidates, templates, group, suite, batches: hostBatches(config, candidates) };
}
