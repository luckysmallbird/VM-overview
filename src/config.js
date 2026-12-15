import { randomUUID } from 'node:crypto';
import { InputError, hashPassword, hasValidPasswordLength, minPasswordLength, maxPasswordLength } from './store.js';

export const entities = ['hosts', 'services', 'jumps', 'credentials', 'groups', 'templates', 'suites', 'users'];
// 依 ID 找出對應的資料。
const find = (items, id) => items.find(item => item.id === id);
// 判斷帳號能否查看指定環境。
export const canView = (user, env) => user.role === 'admin' || user.envs.includes(env);
// 找出目標主機，服務目標則透過主機 ID 查找。
export const hostFor = (config, target, record) =>
  target === 'host' ? record : find(config.hosts, record?.hostId);

// 找出使用這筆登入資料的主機、跳板及 SSH 帳號。
function credentialReferences(config, credentialId) {
  const hosts = config.hosts.filter(host => host.credentialId === credentialId || host.sudoCredentialId === credentialId)
    .map(({ id, name, username }) => ({ target: 'hosts', id, name, username }));
  const jumps = config.jumps.filter(jump => jump.credentialId === credentialId)
    .map(({ id, name, username }) => ({ target: 'jumps', id, name, username }));
  return [...hosts, ...jumps];
}

// 依使用者權限篩選設定，整理成可回傳給網頁的資料。
export function visibleConfiguration(config, user) {
  const { hosts, services, templates, suites, groups } = config;
  const admin = user.role === 'admin';
  const visible = {
    environments: admin ? config.environments : config.environments.filter(env => canView(user, env)),
    hosts: hosts.filter(host => canView(user, host.env)).map(host =>
      admin ? host : { id: host.id, name: host.name, env: host.env }),
    services: services.filter(service => {
      const host = hostFor(config, 'service', service);
      return host && canView(user, host.env);
    }).map(service => admin ? service : { id: service.id, name: service.name, hostId: service.hostId }),
  };
  visible.templates = templates.filter(template =>
    admin || (template.published && (!template.envs.length || template.envs.some(env => canView(user, env)))))
    .map(template => admin ? template : {
      id: template.id, name: template.name, target: template.target, elevated: template.elevated,
    });
  const authorizedTemplates = new Set(visible.templates.map(item => item.id));
  visible.suites = suites.filter(suite => admin || suite.templates.every(id => authorizedTemplates.has(id)));
  visible.groups = groups.filter(group => admin || (
    (group.owner === user.id || group.shared) && group.members.every(id => {
      const host = hostFor(config, group.target, find(group.target === 'host' ? hosts : services, id));
      return host && canView(user, host.env);
    })
  ));

  if (admin) {
    visible.jumps = config.jumps;
    visible.credentials = config.credentials.map(({ id, name, kind, createdAt }) =>
      ({ id, name, kind, createdAt, references: credentialReferences(config, id) }));
    visible.users = config.users.map(({ id, username, role, envs, active, elevated }) =>
      ({ id, username, role, envs, active, elevated }));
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
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < low || parsed > high) throw new InputError(label + '超出範圍。');
  return parsed;
}

// 驗證 ID 清單的長度、重複項目與參照是否有效。
function ids(value, allowed, label, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > 100
      || new Set(value).size !== value.length || value.some(id => !allowed.includes(id))) {
    throw new InputError(label + '包含無效或重複的項目。');
  }
  return value;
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
  if (!credential || credential.kind === 'sudo') throw new InputError('請選擇 SSH 登入資料。');
  return {
    ...address, fingerprint, credentialId: credential.id,
    username: string(input.username, 'SSH 登入帳號', 100),
  };
}

// 依設定順序驗證跳板清單。
function sshJumps(input, config) {
  return ids(input.jumps || [], config.jumps.map(jump => jump.id), '跳板順序');
}

// 依測試步驟驗證位址、跳板及登入資料。
export function sshTestTarget(input, config, discover) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('請提供有效的連線設定。');
  const kind = choice(input.kind, ['hosts', 'jumps'], '連線類型');
  return {
    ...(discover ? sshAddress(input) : connection(input, config)),
    jumps: kind === 'hosts' ? sshJumps(input, config) : [],
  };
}

// 在同一次寫入交易中檢查引用，再刪除未使用的登入資料。
export async function deleteCredential(store, user, id) {
  if (user.role !== 'admin') throw new InputError('權限不足。', 403);
  await store.transaction(async () => {
    const config = await store.configuration();
    if (!find(config.credentials, id)) throw new InputError('找不到這筆登入資料。', 404);
    const references = credentialReferences(config, id);
    if (references.length) {
      const locations = references.map(({ target, name }) => (target === 'hosts' ? '主機 ' : '跳板 ') + name);
      throw new InputError('請先更換以下項目的登入或提權設定：' + locations.join('、') + '。', 409);
    }
    await store.save('credentials', config.credentials.filter(credential => credential.id !== id));
  });
}

// 檢查權限及欄位後，新增或更新指定類型的 JSON 資料。
export async function saveEntity(store, user, kind, input, id) {
  if (!entities.includes(kind)) throw new InputError('找不到設定類型。', 404);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('請提供有效的設定。');
  if (user.role !== 'admin' && (kind !== 'groups' || user.role !== 'dev')) throw new InputError('權限不足。', 403);

  return store.transaction(async () => {
    const config = await store.configuration();
    const rows = config[kind];
    const old = find(rows, id);
    if (id && !old) throw new InputError('找不到資料。', 404);
    if (user.role !== 'admin' && old && old.owner !== user.id) throw new InputError('權限不足。', 403);
    const record = { id: id || randomUUID() };
    if (kind !== 'users') record.name = string(input.name, '名稱', 100);

    switch (kind) {
      case 'hosts':
      case 'jumps':
        Object.assign(record, connection(input, config));
        if (kind === 'hosts') {
          record.env = choice(input.env, config.environments, '環境');
          record.jumps = sshJumps(input, config);
          record.sudo = input.sudo === true;
          record.sudoCredentialId = '';
          if (record.sudo && input.sudoCredentialId) {
            record.sudoCredentialId = choice(input.sudoCredentialId,
              config.credentials.filter(credential => credential.kind === 'sudo').map(credential => credential.id), '提權憑證');
          }
        }
        break;
      case 'services': {
        record.hostId = choice(input.hostId, config.hosts.map(host => host.id), '所在主機');
        record.check = choice(input.check, ['systemd', 'http'], '服務檢查方式');
        record.address = string(input.address, '服務單元或 HTTP 網址', 2048);
        if (record.check === 'systemd' && !/^[A-Za-z0-9][A-Za-z0-9_.@:-]*$/.test(record.address)) {
          throw new InputError('systemd 單元名稱不正確。');
        }
        if (record.check === 'http') {
          let url;
          try { url = new URL(record.address); } catch { throw new InputError('HTTP 網址不正確。'); }
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new InputError('請填寫不含帳密的 HTTP(S) 網址。');
        }
        break;
      }
      case 'credentials': {
        record.kind = choice(input.kind, ['password', 'privateKey', 'sudo'], '憑證類型');
        if (old && old.kind !== record.kind) throw new InputError('請新增一筆憑證以使用不同類型。');
        record.createdAt = old ? old.createdAt : new Date().toISOString();
        const secret = typeof input.secret === 'string' ? input.secret : '';
        if (secret.length > 32000) throw new InputError('憑證過長。');
        if (record.kind === 'sudo' && /[\r\n]/.test(secret)) throw new InputError('提權密碼不可包含換行。');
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
        record.shared = user.role === 'admin' && input.shared === true;
        const available = config[record.target === 'host' ? 'hosts' : 'services']
          .filter(item => canView(user, hostFor(config, record.target, item).env));
        record.members = ids(input.members, available.map(member => member.id), '群組成員', 1);
        break;
      }
      case 'templates':
        record.target = choice(input.target, ['host', 'service'], '目標類型');
        if (old && old.target !== record.target) throw new InputError('請新增一筆模板以使用不同目標類型。');
        record.version = (old?.version || 0) + 1;
        record.published = input.published === true;
        record.elevated = record.target === 'host' && input.elevated === true;
        record.envs = ids(input.envs || [], config.environments, '開放環境');
        record.timeout = number(input.timeout ?? 15, 1, 120, '逾時秒數');
        if (record.target === 'host') {
          record.command = string(input.command, '命令', 4096);
          record.parser = choice(input.parser || 'text', ['text', 'json', 'regex', 'key'], '解析方式');
          record.selector = string(input.selector, '取值設定', 250, record.parser === 'regex' || record.parser === 'key');
          if (record.parser === 'regex') {
            try { new RegExp(record.selector, 'm'); } catch { throw new InputError('正規表示式格式有誤。'); }
          }
        }
        break;
      case 'suites':
        record.target = choice(input.target, ['host', 'service'], '目標類型');
        record.templates = ids(input.templates, config.templates.filter(item => item.target === record.target).map(item => item.id), '命令模板', 1);
        break;
      case 'users': {
        record.username = string(input.username, '帳號', 64);
        if (!/^[a-z0-9_.-]+$/i.test(record.username)) throw new InputError('帳號格式不正確。');
        if (rows.some(item => item.id !== id && item.username === record.username)) throw new InputError('帳號名稱已使用。');
        record.role = choice(input.role, ['admin', 'dev', 'viewer'], '角色');
        record.envs = record.role === 'dev' ? ['DEV'] : ids(input.envs || [], config.environments, '授權環境');
        record.active = input.active !== false;
        record.elevated = record.role === 'dev' && input.elevated === true;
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

// 展開目標與命令，逐一檢查環境和提權權限；有越權就拒絕整批。
export function resolveRun(config, user, input) {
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
    if (!record || !host || !canView(user, host.env)) throw new InputError('批次包含未授權的目標，未派送任何檢查。', 403);
    return { record, host };
  });
  const suite = input.suiteId ? find(config.suites, input.suiteId) : null;
  if (input.suiteId && (!suite || suite.target !== target)) throw new InputError('命令群與目標類型不符。');
  const templates = (suite?.templates || [input.templateId]).map(id => find(config.templates, id));

  for (const template of templates) {
    if (!template || !template.published || template.target !== target) throw new InputError('請選擇已發布且符合目標類型的命令。');
    for (const { host } of candidates) {
      if (template.envs.length && !template.envs.includes(host.env)) throw new InputError('命令尚未開放給部分目標環境。', 403);
      if (template.elevated && (!host.sudo || (user.role !== 'admin' && !user.elevated))) {
        throw new InputError('部分目標未設定提權，或目前帳號缺少提權權限。', 403);
      }
    }
  }
  return { target, candidates, templates };
}
