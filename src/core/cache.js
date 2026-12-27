// IndexedDB 翻译缓存：同一视频 + 同一语言 + 同一模型的结果直接复用。

const DB_NAME = 'vt-cache';
const STORE = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    try {
      result = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    t.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    t.onerror = () => reject(t.error);
  });
}

export async function get(key) {
  try {
    const value = await tx('readonly', (store) => store.get(key));
    return value === undefined ? null : value;
  } catch (_) {
    return null;
  }
}

export async function put(key, value) {
  try {
    await tx('readwrite', (store) => store.put(value, key));
    return true;
  } catch (_) {
    return false;
  }
}

export async function remove(key) {
  try {
    await tx('readwrite', (store) => store.delete(key));
    return true;
  } catch (_) {
    return false;
  }
}

export async function clearAll() {
  try {
    await tx('readwrite', (store) => store.clear());
    return true;
  } catch (_) {
    return false;
  }
}

export function cacheKey(videoId, targetLang, model) {
  // v3：分段规则再次变更（持续合并到成句 + 按句末标点二次拆分），
  // 旧缓存的分段 id 与新规则对不上，直接隔离，避免恢复出半截译文。
  return [videoId, targetLang, model, 'v3'].join('|');
}
