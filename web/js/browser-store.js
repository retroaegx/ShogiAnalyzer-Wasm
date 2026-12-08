const DATABASE = "shogi-analyzer-web";

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openStore() {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore("games", { keyPath: ["account", "id"] })
      .createIndex("account", "account");
    request.result.createObjectStore("models");
  };
  const db = await requestResult(request);
  function write(store, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      action(tx.objectStore(store));
    });
  }
  return {
    async list(account) {
      const games = await requestResult(db.transaction("games").objectStore("games").index("account").getAll(account));
      return games.filter(item => item.expiresAt > Date.now()).sort((a, b) => b.savedAt - a.savedAt);
    },
    purgeExpired() {
      const now = Date.now();
      return write("games", (store) => {
        const request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if (cursor.value.expiresAt <= now) cursor.delete();
          cursor.continue();
        };
      });
    },
    save(record) { return write("games", store => store.put(record)); },
    deleteGame(account, id) { return write("games", store => store.delete([account, id])); },
    getModel(id) { return requestResult(db.transaction("models").objectStore("models").get(id)); },
    saveModel(id, files) { return write("models", store => store.put(files, id)); },
    deleteModel(id) { return write("models", store => store.delete(id)); },
  };
}
