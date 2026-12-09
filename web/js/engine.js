export const MODEL = "tsuyouraou11micro-20261001";
const FILES = {
  "nn.bin": [3864610, "7f9545dbf73b87acf312146daabf59c4f17d0845c87d587fa19caed51707dddb"],
  "progress.bin": [1003104, "a2d18f0564639c945b5d6469e9b437cd64a526ad4fbcef02ab1d8f547d08e5f1"],
};

export async function downloadModel() {
  const downloads = await fetch("/api/model/downloads", { cache: "no-store", signal: AbortSignal.timeout(25000) });
  if (downloads.status === 503) throw new Error("評価関数の配信設定を管理者に確認してください。");
  if (!downloads.ok) throw new Error("評価関数のダウンロード先を取得できませんでした。");
  const urls = await downloads.json();
  const entries = await Promise.all(Object.entries(FILES).map(async ([name, [size, expected]]) => {
    const response = await fetch(urls[name], { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`GitHubから ${name} を取得できませんでした。`);
    const file = await response.arrayBuffer();
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", file));
    const actual = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    if (file.byteLength !== size || actual !== expected) throw new Error(`${name} の内容が一致しません。`);
    return [name, file];
  }));
  return Object.fromEntries(entries);
}

export function parseInfo(line) {
  const match = line.match(/^info(?=.*\bdepth (\d+))(?=.*\bscore (cp|mate) ([+-]?\d+|[+-])(?: |$))(?=.*\bpv (.+)$)/);
  if (!match) return null;
  const [, depth, type, value, pv] = match;
  const index = Number(line.match(/\bmultipv (\d+)/)?.[1] || 1);
  return { index, depth: Number(depth), type, value: Number(value) || (value === "-" ? -1 : value === "+" ? 1 : 0),
    pv: pv.trim().split(/ +/) };
}

export class UsiEngine {
  constructor() {
    this.worker = new Worker("/engine/usi-worker.js");
    this.pending = null;
    this.searching = false;
    this.worker.onmessage = ({ data }) => {
      if (data.type === "error" || (typeof data === "string" && /Error!|params read failed|could not read|hash mismatch/i.test(data))) {
        this.pending?.reject(new Error(data.message || data));
        return;
      }
      this.pending?.receive(data);
    };
    this.worker.onerror = () => this.pending?.reject(new Error("Wasmエンジンを読み込めませんでした。"));
    this.worker.onmessageerror = () => this.pending?.reject(new Error("エンジンとの通信に失敗しました。"));
  }

  waitFor(send, accept, ms, each = null) {
    if (this.pending) throw new Error("エンジン処理が重複しました。");
    return new Promise((resolve, reject) => {
      const finish = (fn, result) => {
        clearTimeout(timer);
        this.pending = null;
        fn(result);
      };
      const fail = error => finish(reject, error);
      const timer = setTimeout(() => fail(new Error("エンジンからの応答がありません。")), ms);
      this.pending = {
        receive: message => {
          if (accept(message)) finish(resolve, message);
          else each?.(message);
        },
        reject: fail,
      };
      try { send(); } catch (error) { fail(error); }
    });
  }

  send(line) { this.worker.postMessage(line); }

  async ready(files) {
    const transfer = Object.values(files);
    await this.waitFor(() => this.worker.postMessage({ type: "load", files }, transfer),
      data => data.type === "ready", 45000);
    await this.waitFor(() => this.send("usi"), line => line === "usiok", 12000);
    this.send("setoption name EvalDir value /eval");
    this.send("setoption name EvalFile value nn.bin");
    this.send("setoption name BookFile value no_book");
    this.send("setoption name Threads value 1");
    this.send("setoption name USI_Hash value 16");
    await this.waitFor(() => this.send("isready"), line => line === "readyok", 30000);
  }

  async search(position, count, milliseconds, onInfo) {
    this.send(`setoption name MultiPV value ${count}`);
    this.send(position);
    this.searching = true;
    try {
      await this.waitFor(() => this.send(`go movetime ${milliseconds}`),
        line => typeof line === "string" && line.startsWith("bestmove "), milliseconds + 15000,
        line => {
          const info = typeof line === "string" ? parseInfo(line) : null;
          if (info) onInfo(info);
        });
    } finally { this.searching = false; }
  }

  stop() { if (this.searching) this.send("stop"); }

  close() {
    this.pending?.reject(new Error("エンジンを終了しました。"));
    this.worker.terminate();
  }
}
