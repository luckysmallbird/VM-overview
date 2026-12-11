import { parentPort, workerData } from 'node:worker_threads';

// 擷取第一個捕獲群組，沒有群組時回傳完整的相符文字。
const match = workerData.source.match(new RegExp(workerData.selector, 'm'));
parentPort.postMessage({ value: match?.[1] ?? match?.[0] });
