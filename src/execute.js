import { Client } from 'ssh2';
import { createHash, randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';

const outputLimit = 64 * 1024;

export class ExecutionError extends Error {
  // 建立含結果代碼的執行錯誤。
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// 依 ID 取得並解密本次連線所需的憑證。
function secretFor(store, config, id) {
  const credential = config.credentials.find(item => item.id === id);
  if (!credential) throw new ExecutionError('configuration', '找不到執行所需的憑證。');
  return {
    kind: credential.kind,
    value: store.decrypt(credential.secret),
    passphrase: credential.passphrase ? store.decrypt(credential.passphrase) : undefined,
  };
}

// 建立 SSH 連線，收到中止訊號時關閉連線。
async function connect(client, options, signal) {
  signal.throwIfAborted();
  let abort;
  try {
    await new Promise((resolve, reject) => {
      client.once('ready', resolve);
      client.on('error', reject);
      client.once('close', () => reject(new ExecutionError('connection', 'SSH 連線已關閉。')));
      abort = () => { reject(signal.reason); client.destroy(); };
      signal.addEventListener('abort', abort, { once: true });
      client.connect(options);
    });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// 透過目前的跳板開啟通往下一站的 SSH 通道。
async function forward(client, host, port, signal) {
  signal.throwIfAborted();
  let abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      client.forwardOut('127.0.0.1', 0, host, port, (error, stream) => error ? reject(error) : resolve(stream));
    });
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// 將文字包成可安全傳入 shell 的單一參數。
function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

// 執行遠端命令並收集 stdout、stderr 與退出碼。
function collect(client, command, password, signal) {
  return new Promise((resolve, reject) => {
    const marker = password ? 'VM_SUDO_' + randomBytes(16).toString('hex') : '';
    const invocation = marker ? 'sudo -S -p ' + shellQuote(marker) + ' -- sh -c ' +
      shellQuote('exec </dev/null\n' + command) : command;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    client.once('end', () => reject(new ExecutionError('connection', 'SSH 連線在取得結果前關閉。')));
    client.exec(invocation, (error, stream) => {
      if (error) return reject(new ExecutionError('command', 'SSH 伺服器拒絕執行命令。'));
      let size = 0;
      let sent = false;
      let stdout = '';
      let stderr = '';
      stream.setEncoding('utf8');
      stream.stderr.setEncoding('utf8');
      // 累加輸出和檢查大小，並在收到 sudo 提示時送出密碼。
      function append(data, errorOutput) {
        size += Buffer.byteLength(data);
        if (size > outputLimit) {
          reject(new ExecutionError('output-limit', '命令輸出超過 64 KiB。'));
          stream.close();
          return;
        }
        if (errorOutput) {
          stderr += data;
          if (marker && !sent && stderr.includes(marker)) {
            sent = true;
            stream.end(password + '\n');
          }
        } else {
          stdout += data;
        }
      }
      if (!marker) stream.end();
      stream.on('data', data => append(data, false));
      stream.stderr.on('data', data => append(data, true));
      stream.on('error', reject);
      stream.on('close', (exitCode, exitSignal) => {
        if (!Number.isInteger(exitCode)) {
          reject(new ExecutionError('command', exitSignal ? '命令已收到終止訊號。' : 'SSH 未回傳退出碼。'));
          return;
        }
        resolve({ stdout, stderr: marker ? stderr.replaceAll(marker, '') : stderr, exitCode });
      });
    });
  });
}

// 將輸出中的憑證原文與各行內容遮蔽。
function redact(value, secrets) {
  let result = value;
  const variants = new Set(secrets.filter(Boolean).flatMap(secret => [secret, ...secret.split(/\r?\n/).filter(Boolean)]));
  for (const secret of variants) result = result.replaceAll(secret, '[已遮蔽]');
  return result;
}

// 傳遞已確認的 SSH 連線，或只觀察目的地主機金鑰。
async function withSshRoute(store, config, host, signal, action, discover = false) {
  const clients = [];
  const secrets = [];
  try {
    const route = [...host.jumps.map(id => config.jumps.find(jump => jump.id === id)), host];
    for (const [index, hop] of route.entries()) {
      if (!hop) throw new ExecutionError('configuration', '找不到設定中的跳板。');
      const destination = index === route.length - 1;
      const observe = discover && destination;
      const label = destination ? '目的主機' : '跳板「' + hop.name + '」';
      const previous = clients.at(-1);
      const expected = hop.fingerprint?.replace(/=$/, '');
      let fingerprint;
      try {
        const credential = observe ? null : secretFor(store, config, hop.credentialId);
        if (credential) secrets.push(credential.value, credential.passphrase);
        const socket = previous ? await forward(previous, hop.host, hop.port, signal) : undefined;
        const client = new Client();
        clients.push(client);
        await connect(client, {
          host: hop.host, port: hop.port, sock: socket, username: observe ? 'host-key-check' : hop.username,
          readyTimeout: 120000,
          password: credential?.kind === 'password' ? credential.value : undefined,
          privateKey: credential?.kind === 'privateKey' ? credential.value : undefined,
          passphrase: credential?.passphrase,
          // 讀取指紋時拒絕握手，避免進入登入驗證。
          hostVerifier(key) {
            fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=$/, '');
            return !observe && fingerprint === expected;
          },
        }, signal);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (observe && fingerprint) return fingerprint;
        if (fingerprint && fingerprint !== expected) {
          throw new ExecutionError('host-key', label + '的指紋與已確認的指紋不同。請核對主機金鑰後再重新取得指紋。');
        }
        if (error.level === 'client-authentication') {
          throw new ExecutionError('authentication', label + '拒絕登入。請確認 SSH 帳號及登入資料。');
        }
        if (error instanceof ExecutionError) throw error;
        throw new ExecutionError('connection', '無法連線至' + label + '。請確認位址、SSH 埠與跳板路徑。');
      }
    }
    return await action(clients.at(-1), secrets);
  } finally {
    for (const client of clients.reverse()) client.destroy();
  }
}

// 依序連過跳板，再執行一般或提權的 SSH 命令。
async function runSsh(store, config, host, command, elevated, signal) {
  return withSshRoute(store, config, host, signal, async (client, secrets) => {
    let sudoPassword;
    if (elevated && host.sudoCredentialId) {
      sudoPassword = secretFor(store, config, host.sudoCredentialId).value;
      secrets.push(sudoPassword);
    }
    const invocation = elevated && !sudoPassword ? 'sudo -n -- sh -c ' + shellQuote(command) : command;
    try {
      signal.throwIfAborted();
      const result = await collect(client, invocation, sudoPassword, signal);
      result.stdout = redact(result.stdout, secrets);
      result.stderr = redact(result.stderr, secrets);
      return result;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof ExecutionError) throw error;
      throw new ExecutionError('command', 'SSH 命令執行中斷。');
    }
  });
}

// 取得主機指紋、驗證 SSH 登入，或確認 sudo 身分為 root。
export async function testSsh(store, config, target, discover, elevated = false) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new ExecutionError('timeout', 'SSH 連線逾時。請確認位址、埠號及跳板路徑。')), 20000);
  try {
    if (elevated) {
      const result = await runSsh(store, config, target, 'id -u', true, controller.signal);
      if (result.exitCode !== 0 || result.stdout.trim() !== '0') {
        throw new ExecutionError('privilege', target.sudoCredentialId
          ? 'sudo 提權失敗。請確認密碼正確，而且 SSH 帳號有權使用 sudo。'
          : '免密碼 sudo 提權失敗。若主機會要求密碼，請選「使用 sudo 密碼」後再測試。');
      }
      return { ok: true };
    }
    const result = await withSshRoute(store, config, target, controller.signal, () => ({ ok: true }), discover);
    return discover ? { fingerprint: result } : result;
  } finally {
    clearTimeout(timeout);
  }
}

// 在獨立工作執行緒擷取正規表示式的結果，避免逾時拖住主程式。
function regexValue(source, selector) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./regex-worker.js', import.meta.url), { workerData: { source, selector } });
    const timeout = setTimeout(() => {
      void worker.terminate();
      reject(new ExecutionError('parse', '正規表示式解析逾時。'));
    }, 600);
    worker.once('message', result => {
      clearTimeout(timeout);
      if (result.value === undefined) reject(new ExecutionError('parse', '找不到相符欄位。'));
      else resolve(result.value);
    });
    worker.once('error', () => {
      clearTimeout(timeout);
      reject(new ExecutionError('parse', '正規表示式解析失敗。'));
    });
  });
}

// 使用純文字、鍵值、JSON 路徑或正規表示式取出所需的結果。
export async function parseOutput(source, parser, selector) {
  if (parser === 'text') return source.trim();
  if (parser === 'regex') return regexValue(source, selector);
  if (parser === 'key') {
    const line = source.split(/\r?\n/).find(value => value.startsWith(selector + '='));
    if (!line) throw new ExecutionError('parse', '找不到指定欄位。');
    return line.slice(selector.length + 1);
  }
  try {
    let value = JSON.parse(source);
    for (const key of selector ? selector.split('.') : []) {
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error();
      value = value[key];
    }
    return value;
  } catch {
    throw new ExecutionError('parse', 'JSON 格式不符或找不到指定欄位。');
  }
}

// 執行單一主機命令或服務檢查，回傳整理後的狀態與結果。
export async function execute(store, config, candidate, template) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new ExecutionError('timeout', '執行逾時。')), template.timeout * 1000);
  const { record, host } = candidate;
  let output = {};
  try {
    if (template.target === 'service' && record.check === 'http') {
      let response;
      try {
        response = await fetch(record.address, { signal: controller.signal, redirect: 'manual' });
        await response.body?.cancel();
      } catch {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw new ExecutionError('connection', 'HTTP 端點無法連線。');
      }
      return { status: response.ok ? 'success' : 'unhealthy', value: 'HTTP ' + response.status };
    }

    const command = template.target === 'service'
      ? 'systemctl is-active -- ' + shellQuote(record.address)
      : template.command;
    output = await runSsh(store, config, host, command, template.elevated, controller.signal);
    if (template.target === 'service') {
      const value = output.stdout.trim();
      const known = ['inactive', 'failed', 'activating', 'deactivating', 'reloading', 'unknown'].includes(value);
      if (known) return { ...output, status: 'unhealthy', value };
    }

    if (output.exitCode !== 0) {
      const sudoError = template.elevated && /sudo:|incorrect password/i.test(output.stderr);
      throw new ExecutionError(sudoError ? 'privilege' : 'command', sudoError ? '提權執行失敗。' : '命令回傳錯誤。');
    }
    const value = await parseOutput(output.stdout, template.target === 'service' ? 'text' : template.parser, template.selector);
    return { ...output, status: 'success', value };
  } catch (error) {
    return { ...output, status: error instanceof ExecutionError ? error.code : 'error',
      message: error instanceof ExecutionError ? error.message : '執行失敗。' };
  } finally {
    clearTimeout(timeout);
  }
}
