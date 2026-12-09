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
    legacyGames(account) {
      return requestResult(db.transaction("games").objectStore("games").index("account").getAll(account));
    },
    forgetLegacy(account, id) { return write("games", store => store.delete([account, id])); },
    getModel(id) { return requestResult(db.transaction("models").objectStore("models").get(id)); },
    saveModel(id, files) { return write("models", store => store.put(files, id)); },
    deleteModel(id) { return write("models", store => store.delete(id)); },
  };
}
