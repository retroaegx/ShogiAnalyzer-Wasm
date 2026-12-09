export class RecordConflict extends Error {
  constructor() { super("別のタブや端末で棋譜が更新されました。棋譜一覧から開き直してください。"); }
}

export function recordApi(account, onSignOut) {
  async function request(path, options) {
    const response = await fetch("/api/" + path, {
      ...options, cache: "no-store",
      headers: { "X-Shogi-Account": account, ...options?.headers },
    });
    if (response.status === 401 || response.status === 403) {
      onSignOut();
      throw new Error("ログインをやり直してください。");
    }
    if (response.status === 412) throw new RecordConflict();
    if (response.status === 413) throw new Error("棋譜と解析結果が保存サイズの上限（8MB）を超えています。");
    if (response.status === 507) throw new Error("このアカウントのサーバー保存上限に達しました。");
    if (!response.ok) throw new Error(path === "preferences" ? "設定の読み込み・保存に失敗しました。" :
      "サーバーの棋譜を読み込み、または保存できませんでした。");
    return response.json();
  }

  return {
    list: () => request("games"),
    get: id => request("games/" + encodeURIComponent(id)),
    workspace: () => request("workspace"),
    preferences: () => request("preferences"),
    savePreferences: changes => request("preferences", {
      method: "PATCH", keepalive: true, body: JSON.stringify(changes), headers: { "Content-Type": "application/json" },
    }),
    saveWorkspace: (body, keepalive) => request("workspace", {
      method: "PUT", body, keepalive, headers: { "Content-Type": "application/json" },
    }),
    save: (game, revision = null) => request("games/" + encodeURIComponent(game.id), {
      method: "PUT", body: JSON.stringify(game), headers: {
        "Content-Type": "application/json",
        ...(revision === null ? { "If-None-Match": "*" } : { "If-Match": `"${revision}"` }),
      },
    }),
    delete: (id, revision) => request("games/" + encodeURIComponent(id), {
      method: "DELETE", headers: { "If-Match": `"${revision}"` },
    }),
  };
}
