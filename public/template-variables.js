// 命令與篩選規則共用同一份變數名稱，避免前後端的設定不一致。
export const variables = [
  { key: 'host.address', shell: 'VM_HOST', label: '主機位址' },
  { key: 'host.name', shell: 'VM_HOST_NAME', label: '主機名稱' },
  { key: 'host.env', shell: 'VM_ENV', label: '環境' },
  { key: 'service.name', shell: 'VM_SERVICE_NAME', label: '服務名稱' },
  { key: 'service.port', shell: 'VM_SERVICE_PORT', label: '服務 Port' },
  { key: 'service.address', shell: 'VM_SERVICE_ADDRESS', label: '服務檢查目標' },
  { key: 'service.pm2Name', shell: 'VM_PM2_NAME', label: 'PM2 程序名稱' },
  { key: 'service.pm2Home', shell: 'VM_PM2_HOME', label: 'PM2_HOME' },
];

// 依選取的目標取得實際值，僅在 PM2 服務提供程序資料。
export function targetVariables({ host, record }, target) {
  const values = { 'host.address': host.host, 'host.name': host.name, 'host.env': host.env };
  if (target === 'service') {
    values['service.name'] = record.name;
    if (record.port != null) values['service.port'] = record.port;
    values['service.address'] = record.address;
    if (record.check === 'pm2') {
      values['service.pm2Name'] = record.address;
      values['service.pm2Home'] = record.pm2Home ?? '';
    }
  }
  return values;
}

// 只辨識變數名稱，實際值在執行或預覽時才代入。
export function variableKeys(text) {
  return [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map(match => match[1]);
}

// 取得篩選條件引用的目標資料，供驗證及群查共用。
export function outputVariableKeys(field) {
  const keys = field.filterVariables ? variableKeys(field.filter) : [];
  if (field.parser === 'jsonMatch') keys.push(...variableKeys(field.matchValue));
  return keys;
}

// 命令及輸出規則任一處需要 PM2 資料時，都要限制服務類型。
export function requiresPm2({ mode, command, fields }) {
  return (mode === 'ssh' && /\$\{?VM_PM2_(?:NAME|HOME)\b/.test(command)) ||
    fields.some(field => outputVariableKeys(field).some(key => key.startsWith('service.pm2')));
}

// HTTP 內容加密後，仍可用儲存時記錄的需求檢查整批目標。
export function requiresServicePort({ mode, command, http, fields = [] }) {
  if (mode === 'ssh' && /\$\{?VM_SERVICE_PORT\b/.test(command)) return true;
  if (mode === 'http' && http && (http.requiresPort || [http.url, http.headers, http.body]
    .some(value => variableKeys(value ?? '').includes('service.port')))) return true;
  return fields.some(field => outputVariableKeys(field).includes('service.port'));
}
