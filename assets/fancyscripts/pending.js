/* Per-account outbox. A design can be 8 MB, larger than localStorage.
   Each editor has its own slot, so another tab's edits remain independent.
   A response only clears the exact revision the server acknowledged. */
export async function designOutbox(owner) {
  if (!owner || !window.indexedDB) return null;
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('botc-design-outbox', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('pending', { keyPath: 'slot' }).createIndex('owner', 'owner');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  function change(fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      fn(tx.objectStore('pending'));
    });
  }
  return {
    list: () => new Promise((resolve, reject) => {
      const req = db.transaction('pending').objectStore('pending').index('owner').getAll(owner);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }),
    put: (item) => change(store => store.put({ ...item, owner })),
    acknowledge: (item, at) => change(store => {
      const req = store.get(item.slot);
      req.onsuccess = () => {
        const next = req.result;
        if (!next || next.owner !== owner) return;
        if (next.rev === item.rev) store.delete(item.slot);
        else if (at && next.base === item.base) store.put({ ...next, base: at });
      };
    }),
  };
}
