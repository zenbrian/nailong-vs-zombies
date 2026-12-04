/**
 * localStorage key 前綴從舊名改成 `naiwa-vs-zombies.`。
 * 模組載入時把舊前綴的存檔（最佳紀錄、奶糖存款、角色、音量設定）搬到新 key，舊 key 保留不刪。
 * 新 key 已經有值時不覆蓋。SaveData 與 Audio 都會 import 這個模組，確保讀取前已經搬好。
 */

export const STORAGE_PREFIX = 'naiwa-vs-zombies.';
const LEGACY_PREFIX = 'nailong-vs-zombies.';

function migrate(): void {
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LEGACY_PREFIX)) legacyKeys.push(k);
    }
    for (const oldKey of legacyKeys) {
      const newKey = STORAGE_PREFIX + oldKey.slice(LEGACY_PREFIX.length);
      if (localStorage.getItem(newKey) !== null) continue;
      const v = localStorage.getItem(oldKey);
      if (v !== null) localStorage.setItem(newKey, v);
    }
  } catch {
    // 無痕模式或 localStorage 不可用時略過
  }
}

migrate();
