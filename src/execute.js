import { Client } from 'ssh2';
import { createHash, randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { httpSettings, sshRoute, templateMode } from './config.js';
import { targetVariables, variables } from '../public/template-variables.js';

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
function collect(client, command, password, signal, diagnosis) {
  return new Promise((resolve, reject) => {
    const marker = password ? 'VM_SUDO_' + randomBytes(16).toString('hex') : '';
    const invocation = marker ? 'sudo -S -p ' + shellQuote(marker) + ' -- sh -c ' +
      shellQuote('exec </dev/null\n' + command) : command;
    if (diagnosis) diagnosis.waitingForSudo = true;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    client.exec(invocation, (error, stream) => {
      if (signal.aborted) return stream?.close();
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
            if (diagnosis) diagnosis.promptMatched = true;
            stream.end(password + '\n');
            if (diagnosis) diagnosis.passwordSent = true;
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
        if (diagnosis) diagnosis.waitingForSudo = false;
        if (!Number.isInteger(exitCode)) {
          reject(new ExecutionError('command', exitSignal ? '命令已收到終止訊號。' : 'SSH 未回傳退出碼。'));
          return;
        }
        resolve({ stdout, stderr: marker ? stderr.replaceAll(marker, '') : stderr, exitCode });
      });
    });
  });
}

// 只在確認關閉回顯並收到 su 密碼提示後送出一次密碼。
function collectSu(client, command, password, signal, diagnosis) {
  const token = 'VM_SU_' + randomBytes(16).toString('hex');
  const ready = token + '_READY\n';
  const start = token + '_START\n';
  const end = '\n' + token + '_END\n';
  const script = [
    'test "$(id -u)" = 0 || exit 1',
    'printf "\\n%s\\n" ' + shellQuote(start.trim()),
    'sh -c ' + shellQuote(command) + ' </dev/null',
    'status=$?',
    'printf "\\n%s\\n" ' + shellQuote(end.trim()),
    'exit "$status"',
  ].join('\n');
  const invocation = 'stty -echo && printf "\\n%s\\n" ' + shellQuote(ready.trim()) +
    ' && LC_ALL=C su root -c ' + shellQuote(script);
  const pty = { term: 'dumb', modes: { ECHO: 0, ECHONL: 0 } };
  return new Promise((resolve, reject) => {
    diagnosis.waitingForSu = true;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    client.exec(invocation, { pty }, (error, stream) => {
      if (signal.aborted) return stream?.close();
      if (error) return reject(new ExecutionError('privilege', '無法開啟 su root 所需的 SSH 終端機或執行命令。'));
      let output = '';
      let size = 0;
      stream.setEncoding('utf8');
      stream.stderr.setEncoding('utf8');
      // 終端機的換行可能拆成兩個封包，先累積再比對提示和標記。
      function append(data) {
        if (signal.aborted) return;
        size += Buffer.byteLength(data);
        if (size > outputLimit) {
          reject(new ExecutionError('output-limit', '命令輸出超過 64 KiB。'));
          stream.close();
          return;
        }
        output = (output + data).replaceAll('\r\n', '\n');
        const offset = output.indexOf(ready);
        if (offset < 0 || diagnosis.promptMatched || output.includes(start)) return;
        const prompt = output.slice(offset + ready.length);
        if (!/(?:^|\n)[ \t]*(?:password|密碼|密码|パスワード)[：:][ \t]*$/i.test(prompt)) return;
        diagnosis.promptMatched = true;
        stream.write(password + '\n');
        diagnosis.passwordSent = true;
      }
      stream.on('data', append);
      stream.stderr.on('data', append);
      stream.on('error', reject);
      stream.on('close', exitCode => {
        diagnosis.waitingForSu = false;
        if (!Number.isInteger(exitCode)) return reject(new ExecutionError('command', 'SSH 未回傳退出碼。'));
        diagnosis.exitCode = exitCode;
        const first = output.indexOf(start);
        const last = output.lastIndexOf(end);
        if (first < 0 || last < first + start.length) {
          return reject(new ExecutionError('privilege', suFailure(output, diagnosis, first >= 0)));
        }
        resolve({ stdout: output.slice(first + start.length, last), stderr: '', exitCode });
      });
    });
  });
}

// 只回傳固定訊息，登入提示與驗證過程不會寫入執行紀錄。
function suFailure(output, diagnosis, started) {
  if (started) return '已取得 root 身分，但命令未完整結束。';
  if (/authentication failure|authentication failed|incorrect password|sorry, try again|驗證失敗/i.test(output)) {
    return '主機拒絕 su root 驗證。請確認 root 密碼及帳號是否允許切換身分。';
  }
  if (/permission denied|not allowed|access denied|account is locked/i.test(output)) {
    return '主機拒絕切換到 root。請確認帳號權限及主機的 su 規則。';
  }
  if (/stty:|not a tty/i.test(output)) return '無法關閉終端機回顯，為保護密碼已停止提權。';
  if (!diagnosis.promptMatched) return '未辨識到 su root 的密碼提示。請確認主機是否允許 su root -c 或使用自訂提示。';
  return '未取得 root 身分。請確認主機是否允許 su root -c，或僅允許互動式 su root。';
}

// 將輸出中的憑證原文與各行內容遮蔽。
function redact(value, secrets) {
  let result = value;
  const variants = new Set(secrets.filter(Boolean).flatMap(secret => [secret, ...secret.split(/\r?\n/).filter(Boolean)]));
  // 登入密碼若是提權密碼的一部分，先遮蔽完整的較長密碼。
  for (const secret of [...variants].sort((a, b) => b.length - a.length)) {
    result = result.replaceAll(secret, '[已遮蔽]');
  }
  return result;
}

// 每批只建立一次各段連線。失敗或斷線也保留紀錄，避免下一條命令重新登入。
export function sshSession(store, config) {
  const connections = new Map();

  // 首次使用才連線，純 HTTP 查詢不會建立 SSH 連線。
  async function open(host, signal, discover = false) {
    const route = sshRoute(config, host);
    const secrets = [];
    let previous;
    for (const { hop, key } of route) {
      const destination = hop === host;
      const observe = discover && destination;
      const label = destination ? '目的主機' : '跳板「' + hop.name + '」';
      const expected = hop.fingerprint?.replace(/=$/, '');
      let fingerprint;
      try {
        signal.throwIfAborted();
        const credential = observe ? null : secretFor(store, config, hop.credentialId);
        if (credential) secrets.push(credential.value, credential.passphrase);
        if (connections.has(key)) {
          previous = connections.get(key);
          previous.lifetime.signal.throwIfAborted();
          continue;
        }
        const lifetime = new AbortController();
        const client = new Client();
        connections.set(key, { client, lifetime });
        const disconnected = () => lifetime.abort(new ExecutionError('connection', 'SSH 連線已中斷，未重新登入。'));
        client.on('error', disconnected);
        client.once('end', disconnected);
        client.once('close', disconnected);
        const socket = previous ? await forward(previous.client, hop.host, hop.port, signal) : undefined;
        socket?.once('close', disconnected);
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
        previous = connections.get(key);
      } catch (error) {
        const failed = connections.get(key);
        if (failed) {
          failed.lifetime.abort(error);
          failed.client.destroy();
        }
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
    return { ...previous, secrets };
  }

  // 已完成的主機立即斷線，後面仍會使用的共用跳板保留到最後一次使用。
  function close(keep = new Set()) {
    for (const [key, { client, lifetime }] of [...connections].reverse()) {
      if (keep.has(key)) continue;
      lifetime.abort(new ExecutionError('connection', 'SSH 連線已關閉。'));
      client.destroy();
      connections.delete(key);
    }
  }
  // 只要有一段連線中斷，就停止派送這台主機的剩餘命令。
  const unavailable = route => route.some(({ key }) => connections.get(key)?.lifetime.signal.aborted);
  return { open, close, unavailable };
}

// 每條命令各自開啟通道，提權密碼只用於當次執行。
async function runSsh(store, config, host, command, elevated, signal, session, diagnosis) {
  const connection = await session.open(host, signal);
  const { client, secrets, lifetime } = connection;
  const channel = new AbortController();
  const abort = () => channel.abort(signal.reason || lifetime.signal.reason);
  signal.addEventListener('abort', abort);
  lifetime.signal.addEventListener('abort', abort);
  try {
    if (diagnosis) diagnosis.sshConnected = true;
    const useSu = elevated && host.suCredentialId;
    const credentialId = elevated && (host.suCredentialId || host.sudoCredentialId);
    let password;
    if (credentialId) {
      const credential = secretFor(store, config, credentialId);
      if (credential.kind !== (useSu ? 'su' : 'sudo') || !credential.value) {
        throw new ExecutionError('configuration', '提權密碼與主機設定不符。');
      }
      password = credential.value;
      secrets.push(password);
    }
    const invocation = elevated && !password ? 'sudo -n -- sh -c ' + shellQuote(command) : command;
    try {
      signal.throwIfAborted();
      lifetime.signal.throwIfAborted();
      const result = useSu
        ? await collectSu(client, command, password, channel.signal, diagnosis || {})
        : await collect(client, invocation, password, channel.signal, diagnosis);
      if (diagnosis) return result;
      result.stdout = redact(result.stdout, secrets);
      result.stderr = redact(result.stderr, secrets);
      return result;
    } catch (error) {
      if (signal.aborted || error.code === 'output-limit') {
        lifetime.abort(error);
        client.destroy();
      }
      if (signal.aborted) throw signal.reason;
      if (lifetime.signal.aborted && error.code !== 'output-limit') throw lifetime.signal.reason;
      if (error instanceof ExecutionError) throw error;
      throw new ExecutionError('command', 'SSH 命令執行中斷。');
    }
  } finally {
    signal.removeEventListener('abort', abort);
    lifetime.signal.removeEventListener('abort', abort);
  }
}

// 依 sudo 的回應提供固定的診斷訊息，避免回傳遠端輸出或密碼。
function sudoFailure(result, diagnosis, marker) {
  const message = result.stderr + '\n' + result.stdout;
  if (/must have a tty|requiretty|a terminal is required|no tty present|no terminal available/i.test(message)) {
    return '主機要求終端機（TTY）。目前的 sudo 測試未申請終端機。';
  }
  if (/not in the sudoers|not allowed to (?:execute|run)|may not run sudo|not permitted to (?:execute|run)|is not allowed to run sudo/i.test(message)) {
    return '主機的 sudo 規則拒絕此帳號或測試命令（sh -c）。請確認允許的命令範圍。';
  }
  if (/incorrect password|sorry, try again|authentication (?:failure|failed)|authentication error/i.test(message)) {
    return '主機拒絕 sudo 驗證。請確認提權密碼及主機的驗證方式。';
  }
  if (result.exitCode === 0) {
    return result.stdout.includes(marker)
      ? '測試命令已執行，但未確認身分為 root（UID 0）。'
      : '命令已結束，但未收到本次測試的身分確認結果。';
  }
  if (!diagnosis.usesPassword) return '免密碼 sudo 失敗。請確認主機是否允許免密碼執行這個命令。';
  if (!diagnosis.promptMatched) return '未收到指定的 sudo 提示，密碼尚未送出。主機可能使用自訂提示或提前拒絕命令。';
  return 'sudo 已結束，但未能確認提權成功。請檢查主機的 sudo 設定。';
}

// 只比對本次測試的 UID，避免登入訊息或其他輸出干擾判斷。
async function testElevation(store, config, target, signal, session) {
  const diagnosis = {
    sshConnected: false, usesPassword: Boolean(target.suCredentialId || target.sudoCredentialId),
    promptMatched: false, passwordSent: false, exitCode: null,
  };
  const marker = 'VM_UID_' + randomBytes(16).toString('hex') + '=';
  const command = 'uid=$(id -u) || exit 1\nprintf "\\n%s%s\\n" ' + shellQuote(marker) + ' "$uid"';
  try {
    const result = await runSsh(store, config, target, command, true, signal, session, diagnosis);
    diagnosis.exitCode = result.exitCode;
    if (result.exitCode === 0 && result.stdout.split(/\r?\n/).includes(marker + '0')) {
      return { ok: true, diagnosis };
    }
    const error = target.suCredentialId ? 'su root 已執行，但未能確認身分為 root（UID 0）。'
      : sudoFailure(result, diagnosis, marker);
    return { ok: false, diagnosis, error };
  } catch (error) {
    let message = error instanceof ExecutionError ? error.message : '無法完成提權測試。請確認登入資料及主機設定。';
    if (error.code === 'timeout' && diagnosis.waitingForSu) {
      message = diagnosis.promptMatched ? '已送出 root 密碼，等待 su root 測試結果逾時。'
        : '等待 su root 密碼提示逾時。請確認是否使用自訂提示或需要互動式登入。';
    }
    if (error.code === 'timeout' && diagnosis.waitingForSudo) {
      message = diagnosis.usesPassword && !diagnosis.promptMatched
        ? '等待 sudo 提示逾時。主機可能使用自訂提示，密碼尚未送出。'
        : 'SSH 已登入，等待 sudo 測試結果逾時。';
    }
    return { ok: false, diagnosis, error: message };
  } finally {
    delete diagnosis.waitingForSudo;
    delete diagnosis.waitingForSu;
  }
}

// 取得主機指紋、驗證 SSH 登入，或確認 sudo 身分為 root。
export async function testSsh(store, config, target, discover, elevated = false) {
  const session = sshSession(store, config);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new ExecutionError('timeout', 'SSH 連線逾時。請確認位址、埠號及跳板路徑。')), 20000);
  try {
    if (elevated) return await testElevation(store, config, target, controller.signal, session);
    const result = await session.open(target, controller.signal, discover);
    return discover ? { fingerprint: result } : { ok: true };
  } finally {
    clearTimeout(timeout);
    session.close();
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
    const value = jsonValue(JSON.parse(source), selector);
    if (value === undefined) throw new Error();
    return value;
  } catch {
    throw new ExecutionError('parse', 'JSON 格式不符或找不到指定欄位。');
  }
}

// 只讀取 JSON 本身的欄位，支援巢狀物件和陣列索引。
function jsonValue(value, path) {
  for (const key of path ? path.split('.') : []) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

// 逐筆比對陣列，保留所有符合的項目及原始順序。
function matchJson(source, field, values) {
  let data;
  try { data = JSON.parse(source); }
  catch { throw new ExecutionError('parse', '請確認輸出是完整的 JSON。'); }
  const rows = jsonValue(data, field.arrayPath);
  if (!Array.isArray(rows)) throw new ExecutionError('parse', '請指定 JSON 陣列所在的路徑。');
  const expected = substitute(field.matchValue, values);
  const matches = rows.filter(row => {
    const value = jsonValue(row, field.matchPath);
    return value !== undefined && typeof value !== 'object' && String(value) === expected;
  });
  if (!matches.length) throw new ExecutionError('parse', '找不到符合「' + field.matchPath + '」的項目。');
  const result = matches.map(row => jsonValue(row, field.selector));
  if (result.includes(undefined)) throw new ExecutionError('parse', '部分符合的項目缺少欄位「' + field.selector + '」。');
  return result;
}

// 先篩選文字與行數，再套用指定的欄位解析方式。
async function extractField(output, field, values) {
  const raw = output[field.source];
  if (raw === undefined) throw new ExecutionError('parse', '此輸出來源沒有資料。');
  let source = String(raw);
  const filter = field.filterVariables ? substitute(field.filter, values) : field.filter;
  if (field.filter && !filter) throw new ExecutionError('parse', '篩選變數的值為空，請確認目標設定。');
  if (filter || field.line) {
    let lines = source.replace(/(?:\r?\n)+$/, '').split(/\r?\n/);
    if (filter) lines = lines.filter(line => line.includes(filter));
    if (!lines.length) throw new ExecutionError('parse', '找不到符合關鍵字的行。');
    if (field.line) {
      const index = field.line > 0 ? field.line - 1 : lines.length + field.line;
      if (index < 0 || index >= lines.length) throw new ExecutionError('parse', '指定行數超出範圍。');
      lines = [lines[index]];
    }
    source = lines.join('\n');
  }
  if (field.parser === 'jsonMatch') return matchJson(source, field, values);
  if (field.parser === 'split') {
    const separator = { whitespace: /\s+/, comma: ',', tab: '\t', custom: field.delimiter }[field.separator];
    const parts = field.separator === 'whitespace' ? source.trim().split(separator) : source.split(separator);
    if (field.column > parts.length) throw new ExecutionError('parse', '指定欄位位置超出範圍。');
    return parts[field.column - 1].trim();
  }
  return parseOutput(source, field.parser, field.selector);
}

// 解析各個顯示欄位，保留個別失敗原因並套用成功判定。
export async function evaluateOutput(output, { fields = [], condition = { type: 'default' } }, mode, variables = {}) {
  const values = [];
  for (const field of fields) {
    try { values.push({ name: field.name, value: await extractField(output, field, variables) }); }
    catch (error) { values.push({ name: field.name, error: error instanceof ExecutionError ? error.message : '無法解析欄位。' }); }
  }
  const defaultSuccess = mode === 'http' ? output.httpStatus >= 200 && output.httpStatus < 300 : output.exitCode === 0;
  let passed = defaultSuccess;
  if (condition.type === 'exitCode') passed = output.exitCode === condition.expected;
  if (condition.type === 'httpStatus') passed = output.httpStatus === condition.expected;
  if (condition.type === 'contains') passed = defaultSuccess && String(output.stdout ?? '').includes(condition.expected);
  if (['fieldEquals', 'fieldContains'].includes(condition.type)) {
    const field = values.find(value => value.name === condition.field);
    const value = field && !field.error ? (typeof field.value === 'object' ? JSON.stringify(field.value) : String(field.value)) : undefined;
    passed = defaultSuccess && value !== undefined && (condition.type === 'fieldEquals' ? value === condition.expected : value.includes(condition.expected));
  }
  const result = { fields: values, ...(values.length ? {} : { value: String(output.stdout ?? '').trim() }) };
  if ((defaultSuccess || passed) && values.some(field => field.error)) {
    return { ...result, status: 'parse', message: '部分輸出欄位無法解析，請查看欄位說明。' };
  }
  if (!passed) {
    const status = mode === 'ssh' && condition.type === 'default' ? 'command' : 'unhealthy';
    return { ...result, status, message: condition.type === 'default' ? (mode === 'http' ? 'HTTP 回應狀態異常。' : '命令回傳錯誤。') : '回傳結果未符合成功判定。' };
  }
  return { ...result, status: 'success' };
}

// 將目標資料傳入腳本，只有 Bash 登入環境會主動載入登入設定。
function shellCommand(candidate, template) {
  const values = targetVariables(candidate, template.target);
  const exports = variables.filter(item => Object.hasOwn(values, item.key))
    .map(item => 'export ' + item.shell + '=' + shellQuote(String(values[item.key] ?? '')));
  if (template.serviceCheck === 'pm2' && values['service.pm2Home']) exports.push('export PM2_HOME="$VM_PM2_HOME"');
  const script = [...exports, template.command].join('\n');
  if (template.shell === 'login') return script;
  const shells = { sh: 'sh -c', bash: 'bash -c', 'bash-login': 'bash -lc' };
  return (shells[template.shell] ?? shells.sh) + ' ' + shellQuote(script);
}

// 代入 HTTP 或篩選變數，缺少的目標資料會回報設定錯誤。
function substitute(value, variables) {
  return value.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    if (!Object.hasOwn(variables, key)) throw new ExecutionError('configuration', '無法取得變數 ' + key + '，請選擇有此設定的目標。');
    return String(variables[key]);
  });
}

// 直接從網站伺服器發送 HTTP 請求，限制輸出大小並保留回應狀態碼。
async function runHttp(store, candidate, template, signal) {
  let url, headers, body;
  const variables = targetVariables(candidate, template.target);
  let settings;
  try { settings = httpSettings(store, template); }
  catch (error) { throw new ExecutionError('configuration', error.message); }
  try {
    const address = variables['host.address'];
    const urlVariables = { ...variables, 'host.address': address.includes(':') && !address.startsWith('[') ? '[' + address + ']' : address };
    url = new URL(substitute(settings.url, urlVariables));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    headers = new Headers();
    for (const line of settings.headers.split(/\r?\n/).filter(Boolean)) {
      const colon = line.indexOf(':');
      headers.append(line.slice(0, colon), substitute(line.slice(colon + 1).trim(), variables));
    }
    body = settings.body ? substitute(settings.body, variables) : undefined;
  } catch (error) {
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError('configuration', 'HTTP 網址或 Header 格式不正確。');
  }
  let response;
  let text = '';
  try {
    response = await fetch(url, { method: settings.method, headers, body, signal, redirect: 'manual' });
    let size = 0;
    const decoder = new TextDecoder();
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > outputLimit) throw new ExecutionError('output-limit', 'HTTP 回應超過 64 KiB。');
        text += decoder.decode(chunk, { stream: true });
      }
      text += decoder.decode();
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError('connection', 'HTTP 請求無法完成，請確認網址及網路連線。');
  }
  const secrets = [...headers].filter(([name]) => /authorization|cookie|token|api[-_]?key|secret/i.test(name))
    .flatMap(([, value]) => [value, value.replace(/^(Bearer|Basic)\s+/i, '')]);
  return { stdout: redact(text, secrets), httpStatus: response.status };
}

// 在遠端確認 PM2 已啟動，再擷取指定程序的實例數，避免傳回環境變數。
const pm2Probe = String.raw`
const path = require('path');
const home = process.env.PM2_HOME || path.join(require('os').homedir(), '.pm2');
const socket = require('net').connect(path.join(home, 'rpc.sock'));
socket.once('error', () => process.exit(21));
socket.once('connect', () => {
  socket.destroy();
  require('child_process').execFile('pm2', ['jlist'], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
    if (error) process.exit(error.code === 'ENOENT' ? 20 : 22);
    let processes;
    try {
      processes = JSON.parse(stdout);
    } catch (error) {
      // 部分 PM2 版本會在 JSON 前面印出提示。
      const start = stdout.lastIndexOf('\n[');
      if (start < 0) process.exit(23);
      try { processes = JSON.parse(stdout.slice(start)); }
      catch (error) { process.exit(23); }
    }
    if (!Array.isArray(processes)) process.exit(23);
    const matches = processes.filter(item => item && item.name === process.argv[1]);
    const online = matches.filter(item => item.pm2_env && item.pm2_env.status === 'online').length;
    console.log('VM_PM2 ' + online + '/' + matches.length);
  });
});`;

// 以登入帳號的 Bash 環境查詢 PM2，名稱與路徑只作為資料傳入。
async function checkPm2(store, config, host, record, signal, session) {
  const script = [
    'command -v pm2 >/dev/null || exit 20',
    'command -v node >/dev/null || exit 24',
    record.pm2Home ? 'export PM2_HOME=' + shellQuote(record.pm2Home) : '',
    'node -e ' + shellQuote(pm2Probe) + ' -- ' + shellQuote(record.address),
  ].join('\n');
  const output = await runSsh(store, config, host, 'bash -lc ' + shellQuote(script), false, signal, session);
  const errors = {
    20: '找不到 PM2，請確認 SSH 登入帳號的 Bash 登入環境可以執行 pm2。',
    21: '無法連到 PM2，請確認服務已啟動，並檢查 SSH 帳號與 PM2_HOME。',
    22: 'PM2 查詢失敗，請確認登入帳號能執行 pm2 jlist。',
    23: '無法解析 PM2 程序清單，請確認 pm2 jlist 能輸出 JSON。',
    24: '找不到 Node.js，請確認 Bash 登入環境可以執行 node。',
  };
  if (output.exitCode !== 0) {
    throw new ExecutionError('command', errors[output.exitCode] || 'PM2 檢查失敗，請確認主機可執行 Bash。');
  }
  const counts = output.stdout.match(/^VM_PM2 (\d+)\/(\d+)$/m);
  if (!counts) throw new ExecutionError('command', '未取得 PM2 程序狀態。');
  const online = Number(counts[1]);
  const total = Number(counts[2]);
  if (!total) return { status: 'unhealthy', value: '找不到指定的 PM2 程序，請確認名稱、SSH 帳號與 PM2_HOME。' };
  return { status: online === total ? 'success' : 'unhealthy', value: online + '/' + total + ' 個實例在線' };
}

// 執行單一主機命令或服務檢查，回傳整理後的狀態與結果。
export async function execute(store, config, candidate, template, sharedSession) {
  const session = sharedSession || sshSession(store, config);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new ExecutionError('timeout', '執行逾時。')), template.timeout * 1000);
  const { record, host } = candidate;
  const mode = templateMode(template);
  let output = {};
  try {
    if (mode === 'service' && !['systemd', 'pm2', 'http'].includes(record.check)) {
      throw new ExecutionError('configuration', '此服務使用自訂模板，請選擇 SSH Script 或 HTTP Request。');
    }
    if (mode === 'http') {
      output = await runHttp(store, candidate, template, controller.signal);
      return { ...output, ...await evaluateOutput(output, template, mode, targetVariables(candidate, template.target)) };
    }
    if (mode === 'service' && record.check === 'pm2') {
      return await checkPm2(store, config, host, record, controller.signal, session);
    }
    if (mode === 'service' && record.check === 'http') {
      let response;
      try {
        response = await fetch(record.address, { signal: controller.signal, redirect: 'manual' });
        await response.body?.cancel();
      } catch {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw new ExecutionError('connection', 'HTTP 端點無法連線。');
      }
      return { status: response.ok ? 'success' : 'unhealthy', value: 'HTTP ' + response.status, httpStatus: response.status };
    }

    const command = mode === 'service' ? 'systemctl is-active -- ' + shellQuote(record.address)
      : template.mode ? shellCommand(candidate, template) : template.command;
    output = await runSsh(store, config, host, command, template.elevated, controller.signal, session);
    if (mode === 'service') {
      const value = output.stdout.trim();
      const known = ['inactive', 'failed', 'activating', 'deactivating', 'reloading', 'unknown'].includes(value);
      if (known) return { ...output, status: 'unhealthy', value };
    }

    if (template.mode === 'ssh') {
      if (template.elevated && !host.suCredentialId && output.exitCode !== 0 && /sudo:|incorrect password/i.test(output.stderr)) {
        throw new ExecutionError('privilege', '提權執行失敗。');
      }
      return { ...output, ...await evaluateOutput(output, template, mode, targetVariables(candidate, template.target)) };
    }
    if (output.exitCode !== 0) {
      const sudoError = template.elevated && !host.suCredentialId && /sudo:|incorrect password/i.test(output.stderr);
      throw new ExecutionError(sudoError ? 'privilege' : 'command', sudoError ? '提權執行失敗。' : '命令回傳錯誤。');
    }
    const value = await parseOutput(output.stdout, mode === 'service' ? 'text' : template.parser, template.selector);
    return { ...output, status: 'success', value };
  } catch (error) {
    return { ...output, status: error instanceof ExecutionError ? error.code : 'error',
      message: error instanceof ExecutionError ? error.message : '執行失敗。' };
  } finally {
    clearTimeout(timeout);
    if (!sharedSession) session.close();
  }
}
