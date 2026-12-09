import { RecordConflict } from "./record-api.js?v=account-preferences";

const KEEPALIVE_LIMIT = 60_000;

export async function openWorkspace(api, store, account, report) {
  const writer = crypto.randomUUID();
  let sequence = 0, pending, inFlight = null, inFlightState = null;
  const remote = await api.workspace();
  let version = remote.version;
  const local = await store?.pendingWorkspace(account).catch(() => null);
  const sameWriter = local && local.writer === remote.state?.writer;
  const useLocal = local && (sameWriter ? local.sequence > remote.state.sequence : local.version === version);
  if (useLocal) pending = local;
  else if (local) await store.forgetWorkspace(account, local).catch(() => {});

  async function send(state) {
    const body = JSON.stringify(state);
    const keepalive = new Blob([body]).size <= KEEPALIVE_LIMIT;
    try {
      const result = await api.saveWorkspace(body, keepalive);
      version = Math.max(version, result.version);
      if (pending === state) pending = null;
      await store?.forgetWorkspace(account, state).catch(() => {});
    } catch (error) {
      if (!(error instanceof RecordConflict)) throw error;
      const latest = await api.workspace();
      version = Math.max(version, latest.version);
      if (pending === state) pending = null;
      await store?.forgetWorkspace(account, state).catch(() => {});
      report("別のタブや端末で作業状態が更新されました。この画面で次に操作したときに同期します。");
    }
  }

  function flush() {
    if (!pending || inFlightState === pending) return inFlight ?? Promise.resolve();
    const state = pending;
    inFlightState = state;
    const task = send(state).finally(() => {
      if (inFlight === task) {
        inFlight = null;
        inFlightState = null;
      }
    });
    inFlight = task;
    return task;
  }

  return {
    state: useLocal ? local : remote.state,
    flush,
    save(snapshot) {
      pending = { ...snapshot, writer, version, sequence: ++sequence };
      // Start the local transaction before initiating a request that may outlive the page.
      store?.saveWorkspace(account, pending).catch(() => {});
      return flush();
    },
  };
}
