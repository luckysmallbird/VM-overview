import 'dotenv/config';
import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createStore, InputError, maxPasswordLength, verifyPassword } from './store.js';
import { canAccessTarget, deleteEntity, hasElevation, hostFor, httpSettings, planHostImport, resolveRun, runOptions, saveEntity, sshTestTarget,
  serviceTemplateIssue, templateSettings, templateOutputSettings, visibleConfiguration } from './config.js';
import { targetVariables } from '../public/template-variables.js';
import { ExecutionError, evaluateOutput, execute, parseOutput, testSsh, sshSession } from './execute.js';

const publicPath = fileURLToPath(new URL('../public/', import.meta.url));
const sessionDuration = 8 * 60 * 60 * 1000;

// 標記中斷的批次，以及還沒執行或尚未完成的目標。
function failRun(run, message) {
  run.status = 'failed';
  delete run.waitUntil;
  run.message = message;
  run.finishedAt = new Date().toISOString();
  for (const result of run.results) {
    if (result.status === 'queued') result.status = 'skipped';
    if (result.status === 'running') result.status = 'interrupted';
  }
}

// 建立網站、API 路由、登入工作階段與查詢佇列。
export function createApp({ store = createStore(), executor = execute } = {}) {
  const app = express();
  const sessions = new Map();
  const attempts = new Map();
  const pending = new Map();
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true' };
  let queue = Promise.resolve();
  let testing = false;

  // 全站共用一個執行時段，先記下開始狀態，避免重啟後立即再次連線。
  async function reserveHost() {
    return store.transaction(async () => {
      const pacing = await store.read('pacing');
      const now = Date.now();
      const until = (pacing.finishedAt || 0) + pacing.seconds * 1000;
      if (pacing.active) throw new InputError('上一台主機尚未結束，請稍後再試。', 429);
      if (until > now) return until;
      await store.save('pacing', { ...pacing, active: true });
      return 0;
    });
  }

  // 從主機全部命令結束後才開始計算間隔，失敗也適用。
  async function finishHost() {
    await store.transaction(async () => {
      const pacing = await store.read('pacing');
      await store.save('pacing', { ...pacing, active: false, finishedAt: Date.now() });
    });
  }

  // 互動式測試只接受立即可執行的請求，避免使用者離開後才連線。
  async function runTest(action) {
    if (testing || pending.size) throw new InputError('已有測試或批次執行中，請等候結束後再按一次。', 429);
    testing = true;
    try {
      const until = await reserveHost();
      if (until) {
        const remaining = Math.max(1, Math.ceil((until - Date.now()) / 1000));
        throw new InputError('主機連線間隔中，請等 ' + remaining + ' 秒後再按一次。', 429);
      }
      try { return await action(); }
      finally { await finishHost(); }
    } finally {
      testing = false;
    }
  }

  app.disable('x-powered-by');
  app.set('query parser', false);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' https://cdn.jsdelivr.net; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method) && (req.get('X-VM-Overview') !== '1' || !req.is('application/json'))) {
      throw new InputError('請求格式不符。', 403);
    }
    next();
  });
  app.use(express.json({ limit: '512kb', inflate: false }));

  // 驗證登入資料，成功後建立工作階段與 Cookie。
  app.post('/api/login', async (req, res) => {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
    for (const [key, value] of sessions) if (value.until <= now) sessions.delete(key);
    const rate = attempts.get(req.ip) || { count: 0, until: now + 60_000 };
    if (rate.count >= 10) throw new InputError('登入嘗試過多，請稍後再試。', 429);
    rate.count += 1;
    attempts.set(req.ip, rate);
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 64 || password.length > maxPasswordLength) {
      throw new InputError('帳號或密碼不正確。', 401);
    }
    const user = (await store.read('users')).find(item => item.username === username && item.active);
    if (!await verifyPassword(password, user?.passwordHash)) throw new InputError('帳號或密碼不正確。', 401);
    attempts.delete(req.ip);
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { userId: user.id, until: now + sessionDuration, passwordHash: user.passwordHash });
    res.cookie('vm_session', token, { ...cookieOptions, maxAge: sessionDuration }).json({ ok: true });
  });

  // 以 Cookie 驗證工作階段，並重新確認帳號與密碼雜湊。
  app.use('/api', async (req, res, next) => {
    const token = (req.get('Cookie') || '').match(/(?:^|;\s*)vm_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    const session = token && sessions.get(token);
    const user = session && session.until > Date.now() &&
      (await store.read('users')).find(item => item.id === session.userId && item.active && item.passwordHash === session.passwordHash);
    if (!user) {
      if (token) sessions.delete(token);
      throw new InputError('請先登入。', 401);
    }
    req.account = user;
    req.token = token;
    next();
  });

  // 使目前的工作階段失效並清除 Cookie。
  app.post('/api/logout', (req, res) => {
    sessions.delete(req.token);
    res.clearCookie('vm_session', cookieOptions).json({ ok: true });
  });
  // 回傳目前使用者的基本資料與有權查看的設定。
  app.get('/api/config', async (req, res) => {
    const { id, username, role, elevated } = req.account;
    const config = await store.configuration();
    res.json({ user: { id, username, role, elevated }, intervalSeconds: config.pacing.seconds,
      ...visibleConfiguration(config, req.account) });
  });

  // 只有管理員能設定全站的主機間隔，保留目前執行狀態與上次結束時間。
  app.put('/api/pacing', async (req, res) => {
    const seconds = req.body?.seconds;
    if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86400) {
      throw new InputError('主機間隔須為 60 至 86400 秒的整數。');
    }
    await store.transaction(async () => {
      const account = (await store.read('users')).find(user => user.id === req.account.id && user.active);
      if (account?.role !== 'admin') throw new InputError('權限不足。', 403);
      await store.save('pacing', { ...await store.read('pacing'), seconds });
    });
    res.json({ seconds });
  });

  // 讓管理員取得指紋、測試 SSH 登入或提權。
  app.post('/api/ssh/:step', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const { step } = req.params;
    if (!['fingerprint', 'test', 'sudo', 'su'].includes(step)) throw new InputError('找不到這個測試步驟。', 404);
    const discover = step === 'fingerprint';
    const elevated = step === 'sudo' || step === 'su';
    const config = await store.configuration();
    const target = sshTestTarget(req.body, config, discover, elevated);
    if (elevated && (step === 'su') !== Boolean(target.suCredentialId)) throw new InputError('提權方式與測試項目不符。');
    try {
      const result = await runTest(() => testSsh(store, config, target, discover, elevated));
      res.status(result.ok === false ? 400 : 200).json(result);
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError(error instanceof ExecutionError ? error.message : '無法測試 SSH 連線。請確認登入資料及主機設定。');
    }
  });

  // 讓管理員用範例文字預覽解析結果。
  app.post('/api/preview', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const { parser, selector = '', sample } = req.body || {};
    if (!['text', 'json', 'regex', 'key'].includes(parser) || typeof sample !== 'string'
        || Buffer.byteLength(sample) > 64 * 1024 || typeof selector !== 'string' || selector.length > 250
        || (['regex', 'key'].includes(parser) && !selector.trim())) {
      throw new InputError('請提供有效的解析方式、取值設定及範例輸出。');
    }
    try {
      res.json({ value: await parseOutput(sample, parser, selector) });
    } catch (error) {
      throw new InputError(error.code === 'parse' ? error.message : '無法解析範例輸出。');
    }
  });

  // 取得管理員編輯時需要的完整模板，HTTP 內容只在此處解密。
  app.get('/api/templates/:id', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const template = (await store.read('templates')).find(item => item.id === req.params.id);
    if (!template) throw new InputError('找不到命令模板。', 404);
    res.json(template.http ? { ...template, http: httpSettings(store, template) } : template);
  });

  // 測試和預覽只接受設定檔中的目標，避免使用過期或自行填入的變數值。
  function testCandidate(config, target, id) {
    if (!['host', 'service'].includes(target)) throw new InputError('請選擇有效的目標類型。');
    const record = config[target === 'host' ? 'hosts' : 'services'].find(item => item.id === id);
    const host = record && hostFor(config, target, record);
    if (!host) throw new InputError('請選擇有效的測試目標。');
    return { record, host };
  }

  // 用貼上的文字和模擬狀態碼預覽多欄位解析及成功判定。
  app.post('/api/templates/preview', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const { mode, stdout = '', stderr = '', exitCode = 0, httpStatus = 200 } = req.body || {};
    if (!['ssh', 'http'].includes(mode) || typeof stdout !== 'string' || typeof stderr !== 'string' ||
        Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > 64 * 1024 ||
        (mode === 'ssh' && (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)) ||
        (mode === 'http' && (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599))) {
      throw new InputError('請提供有效的範例文字與狀態碼，輸出合計最多 64 KiB。');
    }
    const settings = templateOutputSettings(req.body, mode);
    const output = mode === 'http' ? { stdout, httpStatus } : { stdout, stderr, exitCode };
    const { target, id } = req.body;
    const candidate = id ? testCandidate(await store.configuration(), target, id) : null;
    if (candidate) {
      const issue = serviceTemplateIssue({ target, mode, fields: settings.fields }, [candidate]);
      if (issue) throw issue;
    }
    const values = candidate ? targetVariables(candidate, target) : {};
    res.json(await evaluateOutput(output, settings, mode, values));
  });

  // 管理員可手動對單一目標測試尚未儲存或發布的模板。
  app.post('/api/templates/test', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const config = await store.configuration();
    const template = templateSettings(config, req.body?.template);
    const candidate = testCandidate(config, template.target, req.body?.id);
    const { host } = candidate;
    const issue = serviceTemplateIssue(template, [candidate]);
    if (issue) throw issue;
    if (template.envs.length && !template.envs.includes(host.env)) throw new InputError('測試目標不在模板開放的環境。');
    if (template.elevated && !hasElevation(host)) throw new InputError('測試主機尚未啟用提權。');
    res.json(await runTest(() => executor(store, config, candidate, template)));
  });

  // 新增環境，並檢查名稱格式與重複項目。
  app.put('/api/environments', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const environment = typeof req.body?.name === 'string' ? req.body.name.trim().toUpperCase() : '';
    if (!/^[A-Z][A-Z0-9_-]{0,23}$/.test(environment)) throw new InputError('環境名稱須使用英文、數字、底線或連字號。');
    await store.transaction(async () => {
      const current = await store.read('environments');
      if (current.includes(environment)) throw new InputError('環境已存在。');
      await store.save('environments', [...current, environment]);
    });
    res.json({ ok: true });
  });

  // 匯出主機設定 JSON，保留憑證的 ID 引用。
  app.get('/api/hosts/export', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    res.attachment('hosts.json').json(await store.read('hosts'));
  });

  // 預覽主機匯入內容，驗證整批資料但不寫入。
  app.post('/api/hosts/import/preview', async (req, res) => {
    const { rows, valid, revision } = await planHostImport(await store.configuration(), req.account, req.body);
    res.json({ rows, valid, revision });
  });

  // 確認預覽後重新驗證，設定有變動時要求重新預覽。
  app.post('/api/hosts/import', async (req, res) => {
    if (req.account.role !== 'admin') throw new InputError('權限不足。', 403);
    const { records, revision } = req.body || {};
    if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) throw new InputError('請先預覽匯入內容。');
    await store.transaction(async () => {
      const config = await store.configuration();
      const account = config.users.find(user => user.id === req.account.id && user.active);
      if (account?.role !== 'admin') throw new InputError('權限不足。', 403);
      const plan = await planHostImport(config, account, records);
      if (plan.revision !== revision) throw new InputError('匯入內容或相關設定已變動，請重新預覽。', 409);
      if (!plan.valid) throw new InputError('匯入資料仍有錯誤，請修正後重新預覽。');
      if (plan.rows.some(row => row.action !== 'unchanged')) await store.save('hosts', plan.hosts);
    });
    res.json({ ok: true, count: records.length });
  });

  // 新增一筆指定類型的設定。
  app.post('/api/config/:kind', async (req, res) => {
    const saved = await saveEntity(store, req.account, req.params.kind, req.body);
    res.status(201).json(saved);
  });
  // 更新指定 ID 的設定。
  app.put('/api/config/:kind/:id', async (req, res) => {
    const saved = await saveEntity(store, req.account, req.params.kind, req.body, req.params.id);
    res.json(saved);
  });

  // 刪除有權管理且沒有其他設定引用的資料。
  app.delete('/api/config/:kind/:id', async (req, res) => {
    await deleteEntity(store, req.account, req.params.kind, req.params.id);
    res.json({ ok: true });
  });

  // 依現有授權篩選結果，並只向有權查看的使用者提供提權輸出。
  function visibleRun(run, user, config) {
    const { submittedById, results: recorded, groupName, suiteName, commands, ...summary } = run;
    const admin = user.role === 'admin';
    const mayReadElevated = admin || (user.role === 'dev' && user.elevated && submittedById === user.id);
    const results = recorded.flatMap(result => {
      const record = config[run.target === 'host' ? 'hosts' : 'services'].find(item => item.id === result.targetId);
      const currentHost = hostFor(config, run.target, record);
      if (!admin && !canAccessTarget(user, run.target, record, currentHost)) return [];
      // 服務搬遷後，避免把新主機的標籤套到紀錄中的舊主機。
      const sameHost = currentHost && (!result.hostId || currentHost.id === result.hostId) &&
        (run.target === 'host' || currentHost.name === result.hostName) &&
        (!result.hostAddress || currentHost.host === result.hostAddress);
      if (!admin && user.hostIds === undefined && !user.envs.includes(result.env)) return [];
      if (!admin && user.hostIds !== undefined && run.target === 'service' &&
          (result.hostId ? result.hostId !== currentHost.id : !sameHost || result.env !== currentHost.env)) return [];
      const status = run.status === 'failed' && result.status === 'queued' ? 'skipped' : result.status;
      const steps = result.steps.map(step => step.elevated && !mayReadElevated
        ? { name: '提權結果', status: 'restricted', checkedAt: step.checkedAt }
        : step);
      return [{ ...result, status, steps, rootEnabled: Boolean(sameHost && hasElevation(currentHost)) }];
    });
    if (!results.length && !admin) return null;
    const counts = { success: 0, attention: 0, skipped: 0, interrupted: 0, queued: 0, running: 0 };
    for (const result of results) {
      // 尚在執行的目標若已有失敗，立即提醒，但每個目標只計算一次。
      const abnormal = result.status === 'running' && result.steps.some(step => !['success', 'restricted'].includes(step.status));
      const status = abnormal ? 'attention' : result.status;
      if (Object.hasOwn(counts, status)) counts[status] += 1;
    }
    // 舊紀錄只有已執行的步驟，取最完整的一筆，保留當時的命令順序。
    const steps = results.reduce((longest, result) => result.steps.length > longest.length ? result.steps : longest, []);
    const visibleCommands = commands
      ? commands.map(command => command.elevated && !mayReadElevated ? '提權結果' : command.name)
      : steps.map(step => step.name);
    const complete = results.length === recorded.length;
    if (!complete) {
      delete summary.currentHost;
      delete summary.hostCount;
      delete summary.waitUntil;
    }
    if (summary.waitUntil) summary.waitSeconds = Math.max(0, Math.ceil((summary.waitUntil - Date.now()) / 1000));
    const showSuite = complete && !commands?.some(command => command.elevated && !mayReadElevated);
    return { ...summary, results, resultsCount: results.length, counts, commandNames: visibleCommands,
      groupName: complete ? groupName : undefined, suiteName: showSuite ? suiteName : undefined,
      legacy: !commands };
  }

  // 列出使用者有權查看的執行紀錄摘要。
  app.get('/api/runs', async (req, res) => {
    const config = await store.configuration();
    const runs = config.runs.slice().reverse().map(run => visibleRun(run, req.account, config)).filter(Boolean);
    // 清單只需要已授權的名稱及位址，原始輸出留在明細頁。
    res.json(runs.map(({ results, ...summary }) => ({
      ...summary,
      members: results.map(({ name, hostName, hostAddress, rootEnabled }) => ({ name, hostName, hostAddress, rootEnabled })),
    })));
  });

  // 讀取單次執行的授權結果與明細。
  app.get('/api/runs/:id', async (req, res) => {
    const config = await store.configuration();
    const data = config.runs.find(run => run.id === req.params.id);
    const run = data && visibleRun(data, req.account, config);
    if (!run) throw new InputError('找不到執行紀錄。', 404);
    res.json(run);
  });

  // 透過寫入佇列更新指定的執行紀錄。
  async function updateRun(id, change) {
    return store.transaction(async () => {
      const runs = await store.read('runs');
      const run = runs.find(item => item.id === id);
      if (!run) return;
      change(run);
      await store.save('runs', runs);
    });
  }

  // 每條命令都重新檢查整批的授權、目標、連線資料及模板。
  async function verifyRun(userId, request, signature) {
    const config = await store.configuration();
    const user = config.users.find(item => item.id === userId && item.active);
    if (!user) throw new InputError('帳號已停用。', 403);
    const selected = resolveRun(config, user, request);
    if (signature !== runSignature(selected, config)) throw new InputError('目標或模板已有更新，請重新送出。', 409);
    return { config, selected };
  }

  // 等待期間顯示倒數，醒來時重新核對最新設定。
  async function waitForHost(id) {
    while (true) {
      const until = await reserveHost();
      if (!until) return;
      await updateRun(id, run => { run.waitUntil = until; });
      await wait(Math.max(0, until - Date.now()));
    }
  }

  // 同一台主機的所有目標依序執行，每條命令完成就儲存結果。
  async function dispatch(id, userId, request, signature) {
    let session;
    try {
      const { config, selected } = await verifyRun(userId, request, signature);
      session = sshSession(store, config);
      await updateRun(id, run => { run.status = 'running'; });
      const { batches, templates } = selected;
      for (const [position, batch] of batches.entries()) {
        await waitForHost(id);
        try {
          await updateRun(id, run => {
            delete run.waitUntil;
            run.currentHost = position + 1;
          });
          for (const index of batch.indices) {
            await updateRun(id, run => { run.results[index].status = 'running'; });
            for (const [stepIndex, template] of templates.entries()) {
              const current = await verifyRun(userId, request, signature);
              const result = session.unavailable(batch.route)
                ? { status: 'skipped', message: 'SSH 連線已中斷，未重新登入。' }
                : await executor(store, current.config, current.selected.candidates[index], template, session);
              await updateRun(id, run => {
                const target = run.results[index];
                target.steps.push({ ...result, name: template.name, version: template.version,
                  elevated: template.elevated, checkedAt: new Date().toISOString() });
                if (stepIndex === templates.length - 1) {
                  target.status = target.steps.every(step => step.status === 'success') ? 'success' : 'attention';
                }
              });
            }
          }
        } finally {
          const keep = new Set(batches.slice(position + 1).flatMap(item => item.route.map(hop => hop.key)));
          session.close(keep);
          await finishHost();
        }
      }
      await updateRun(id, run => { run.status = 'completed'; run.finishedAt = new Date().toISOString(); });
    } catch (error) {
      await updateRun(id, run => failRun(run, error instanceof InputError ? error.message : '無法完成這次執行。'));
    } finally {
      session?.close();
    }
  }

  // 僅在記憶體比較本次使用的設定，不把憑證內容寫入紀錄。
  function runSignature(selected, config) {
    const hops = selected.batches.flatMap(batch => batch.route.map(item => item.hop));
    const credentials = new Set(hops.flatMap(hop => [hop.credentialId, hop.suCredentialId, hop.sudoCredentialId]));
    return JSON.stringify({
      targets: selected.candidates, hops, templates: selected.templates,
      credentials: config.credentials.filter(item => credentials.has(item.id)),
    });
  }

  // 依目標回傳可執行選項，不建立執行紀錄。
  app.post('/api/runs/options', async (req, res) => {
    res.json(runOptions(await store.configuration(), req.account, req.body || {}));
  });

  // 驗證查詢目標，建立新的執行紀錄並加入佇列。
  app.post('/api/runs', async (req, res) => {
    const request = req.body || {};
    const config = await store.configuration();
    const selected = resolveRun(config, req.account, request);
    if (testing) throw new InputError('目前正在測試連線，請稍後再送出。', 429);
    if (pending.size >= 20) throw new InputError('查詢佇列已滿，請稍後再試。', 429);
    const run = {
      id: randomUUID(), target: selected.target, submittedBy: req.account.username, submittedById: req.account.id, status: 'queued',
      createdAt: new Date().toISOString(),
      hostCount: selected.batches.length, currentHost: 0,
      // 保存提交時的名稱和順序，避免日後修改設定影響歷史紀錄。
      groupName: selected.group?.name, suiteName: selected.suite?.name,
      commands: selected.templates.map(({ name, elevated }) => ({ name, elevated })),
      results: selected.candidates.map(({ record, host }) => ({
        targetId: record.id, name: record.name, hostId: host.id, hostName: host.name, hostAddress: host.host,
        env: host.env, status: 'queued', steps: [],
      })),
    };
    pending.set(run.id, true);
    try {
      await store.transaction(async () => store.save('runs', [...await store.read('runs'), run]));
    } catch (error) {
      pending.delete(run.id);
      throw error;
    }
    const signature = runSignature(selected, config);
    queue = queue.then(() => dispatch(run.id, req.account.id, request, signature))
      .catch(error => console.error('執行紀錄寫入失敗', error.code || error.name))
      .finally(() => pending.delete(run.id));
    res.status(202).json({ id: run.id });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: '找不到資料。' }));
  // 每次載入頁面都確認前端版本，未變更的檔案仍可使用快取。
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-cache');
    next();
  });
  app.use(express.static(publicPath));
  app.get(/.*/, (req, res) => res.sendFile('index.html', { root: publicPath }));
  // 統一回傳 API 錯誤，並將未預期的錯誤記入伺服器日誌。
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof InputError ? error.status : [400, 413, 415].includes(error.status) ? error.status : 500;
    if (status === 500) console.error('應用程式錯誤', error.code || error.name);
    res.status(status).json({ error: status === 500 ? '伺服器暫時無法完成請求。'
      : error instanceof InputError ? error.message : 'JSON 無效、資料過大或編碼不受支援。' });
  });

  return app;
}

// 標記前次中斷的執行紀錄，然後啟動網站。
async function start() {
  const store = createStore();
  await store.transaction(async () => {
    const pacing = await store.read('pacing');
    if (pacing.active) await store.save('pacing', { ...pacing, active: false, finishedAt: Date.now() });
    const runs = await store.read('runs');
    const unfinished = runs.filter(run => ['queued', 'running'].includes(run.status));
    if (!unfinished.length) return;
    for (const run of unfinished) {
      failRun(run, '執行因應用程式停止而中斷。');
    }
    await store.save('runs', runs);
  });
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 35800);
  createApp({ store }).listen(port, host, () => console.log('VM Overview http://' + host + ':' + port));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await start();
