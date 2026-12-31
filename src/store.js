import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
export const environments = ['DEV', 'NXT', 'PRD'];
export const minPasswordLength = 6;
export const maxPasswordLength = 256;

const initial = {
  environments,
  pacing: { seconds: 60, finishedAt: null, active: false },
  users: [], hosts: [], services: [], jumps: [], credentials: [], groups: [], suites: [], runs: [],
  templates: [
    { id: 'kernel', name: 'Kernel 版本', target: 'host', command: 'uname -r', parser: 'text' },
    { id: 'os', name: '作業系統', target: 'host', command: 'cat /etc/os-release', parser: 'regex', selector: '^PRETTY_NAME="?([^"\\r\\n]+)' },
    { id: 'cpu', name: 'CPU', target: 'host', command: 'lscpu', parser: 'regex', selector: '^Model name:\\s*(.+)' },
    { id: 'disk', name: '磁碟容量', target: 'host', command: 'df -h /', parser: 'text' },
    { id: 'service-status', name: '服務健康檢查', target: 'service' },
  ].map(template => ({ ...template, timeout: 15, envs: [], elevated: false, published: true, version: 1 })),
};
initial.suites.push({ id: 'overview', name: '主機基本資訊', target: 'host', templates: ['kernel', 'os', 'cpu', 'disk'] });

export class InputError extends Error {
  // 建立帶有 HTTP 狀態碼的輸入錯誤。
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// 建立 JSON 資料存取與憑證加解密介面。
export function createStore(directory = process.env.DATA_DIR || './data', secret = process.env.CREDENTIAL_KEY || '') {
  const root = resolve(directory);
  const key = /^[0-9a-f]{64}$/i.test(secret) ? Buffer.from(secret, 'hex') : null;
  let writes = Promise.resolve();

  // 讓寫入操作依序執行，並在單次失敗後繼續處理後續操作。
  function transaction(operation) {
    const write = writes.then(operation);
    writes = write.catch(() => {});
    return write;
  }

  // 將資料名稱轉成儲存目錄內的 JSON 路徑。
  const file = name => join(root, name + '.json');

  // 從 JSON 讀取資料，檔案尚未建立時使用預設值。
  async function read(name) {
    try {
      return JSON.parse(await readFile(file(name), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return structuredClone(initial[name]);
      throw error;
    }
  }

  // 先寫入暫存檔，再原子替換原本的 JSON 檔案。
  async function save(name, value) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const temp = file(name) + '.tmp';
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await rename(temp, file(name));
  }

  // 載入各類 JSON 資料，組成一份設定物件。
  async function configuration() {
    const names = Object.keys(initial);
    const values = await Promise.all(names.map(read));
    return Object.fromEntries(names.map((name, index) => [name, values[index]]));
  }

  // 用 AES-GCM 加密憑證，並保留解密所需的資訊。
  function encrypt(value) {
    if (!key) throw new InputError('請先設定 64 位十六進位的 CREDENTIAL_KEY。');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const payload = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), payload].map(part => part.toString('base64')).join('.');
  }

  // 驗證並解密已儲存的憑證。
  function decrypt(value) {
    if (!key) throw new Error('憑證加密金鑰未設定。');
    const [iv, tag, payload] = value.split('.').map(part => Buffer.from(part, 'base64'));
    const cipher = createDecipheriv('aes-256-gcm', key, iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(payload), cipher.final()]).toString('utf8');
  }

  return { read, save, transaction, configuration, encrypt, decrypt };
}

// 確認新增或更新的登入密碼符合長度限制。
export function hasValidPasswordLength(password) {
  return typeof password === 'string' && password.length >= minPasswordLength && password.length <= maxPasswordLength;
}

// 使用隨機鹽值與 scrypt 產生登入密碼的雜湊。
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 64);
  return salt + ':' + hash.toString('hex');
}

// 用固定時間比較登入密碼雜湊，查無帳號時仍執行雜湊計算。
export async function verifyPassword(password, stored) {
  const [salt, hash] = (stored || '0'.repeat(32) + ':' + '0'.repeat(128)).split(':');
  const actual = await derive(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex')) && Boolean(stored);
}
