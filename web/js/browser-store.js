const DATABASE = "shogi-analyzer-web";

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openStore() {
  const request = indexedDB.open(DATABASE, 2);
  request.onupgradeneeded = ({ oldVersion }) => {
    if (oldVersion === 0) {
      request.result.createObjectStore("games", { keyPath: ["account", "id"] })
        .createIndex("account", "account");
      request.result.createObjectStore("models");
    }
    request.result.createObjectStore("workspaces");
  };
  const db = await requestResult(request);
  db.onversionchange = () => db.close();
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
    pendingWorkspace(account) {
      return requestResult(db.transaction("workspaces").objectStore("workspaces").get(account));
    },
    saveWorkspace(account, state) { return write("workspaces", store => store.put(state, account)); },
    forgetWorkspace(account, state) {
      return write("workspaces", store => {
        const request = store.get(account);
        request.onsuccess = () => {
          const current = request.result;
          if (current?.writer === state.writer && current.sequence === state.sequence) store.delete(account);
        };
      });
    },
    getModel(id) { return requestResult(db.transaction("models").objectStore("models").get(id)); },
    saveModel(id, files) { return write("models", store => store.put(files, id)); },
    deleteModel(id) { return write("models", store => store.delete(id)); },
  };
}
