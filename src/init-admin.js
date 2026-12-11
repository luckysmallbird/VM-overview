import 'dotenv/config';
import { createStore, hashPassword, hasValidPasswordLength, minPasswordLength, maxPasswordLength } from './store.js';
import { randomUUID } from 'node:crypto';

// 讀取帳號參數及標準輸入的密碼，以建立第一個管理員。
const username = process.argv[2]?.trim();
let password = '';
for await (const chunk of process.stdin) password += chunk;
password = password.replace(/\r?\n$/, '');

try {
  if (!/^[a-z0-9_.-]{1,64}$/i.test(username || '') || !hasValidPasswordLength(password)) {
    throw new Error(`請提供有效帳號，並從標準輸入傳入 ${minPasswordLength} 至 ${maxPasswordLength} 字元的密碼。`);
  }
  const store = createStore();
  await store.transaction(async () => {
    if ((await store.read('users')).length) throw new Error('已有帳號，請從網站管理帳號。');
    await store.save('users', [{
      id: randomUUID(), username, role: 'admin', envs: [], active: true, elevated: true,
      passwordHash: await hashPassword(password),
    }]);
  });
  console.log('已建立管理員帳號。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
