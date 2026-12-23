// Offline úložiště v telefonu (IndexedDB): poslední stažená data pro čtení bez signálu.
// Ukládá se jen to, co přihlášený uživatel smí vidět; při odhlášení se vše smaže.
const OfflineDB = (() => {
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB není k dispozici')); return; }
        const r = indexedDB.open('kalendar-offline', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      dbp.catch(() => { dbp = null; });
    }
    return dbp;
  }
  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('kv', mode);
      const req = fn(t.objectStore('kv'));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  return {
    get: key => run('readonly', s => s.get(key)).catch(() => undefined),
    set: (key, val) => run('readwrite', s => s.put(val, key)).catch(() => {}),
    clear: () => run('readwrite', s => s.clear()).catch(() => {})
  };
})();
