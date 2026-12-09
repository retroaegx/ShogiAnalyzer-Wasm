export const MODEL = "tsuyouraou11micro-20261001";
const MODEL_URL = "https://raw.githubusercontent.com/retroaegx/ShogiAnalyzer-Wasm/8dc288af207582779e66b776f19154218bc78424/";
const FILES = {
  "nn.bin": [3864610, "7f9545dbf73b87acf312146daabf59c4f17d0845c87d587fa19caed51707dddb"],
  "progress.bin": [1003104, "a2d18f0564639c945b5d6469e9b437cd64a526ad4fbcef02ab1d8f547d08e5f1"],
};

export async function downloadModel() {
  const entries = await Promise.all(Object.entries(FILES).map(async ([name, [size, expected]]) => {
    const response = await fetch(MODEL_URL + name, { credentials: "omit", referrerPolicy: "no-referrer",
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
  const pvAt = line.indexOf(" pv ");
  const fields = pvAt < 0 ? line : line.slice(0, pvAt);
  const match = fields.match(/^info depth (\d+).*\bscore (cp|mate) ([+-]?\d+|[+-])(?: |$)/);
  if (!match) return null;
  const [, depth, type, value] = match;
  // A mated position reports "info depth 0 score mate 0" without a PV.
  if (pvAt < 0 && type !== "mate") return null;
  const index = Number(fields.match(/\bmultipv (\d+)/)?.[1] || 1);
  const metrics = {};
  for (const [, name, raw] of fields.matchAll(/\b(seldepth|nodes|nps|time) (\d+)(?= |$)/g)) {
    const metric = Number(raw);
    if (Number.isSafeInteger(metric)) metrics[name] = metric;
  }
  const pv = [];
  for (const move of (pvAt < 0 ? "" : line.slice(pvAt + 4).trim()).split(/ +/)) {
    // Stop at the engine's terminal marker (e.g. resign, win, repetition).
    if (!/^(?:[1-9][a-i][1-9][a-i]\+?|[RBGSNLP]\*[1-9][a-i])$/.test(move)) break;
    pv.push(move);
  }
  return { ...metrics, index, depth: Number(depth), type, value: Number(value) || (value === "-" ? -999 : value === "+" ? 999 : 0), pv };
}

export class UsiEngine {
  constructor({ singleThread = false } = {}) {
    this.singleThread = singleThread;
    this.files = null;
    this.stopped = false;
    this.createWorker();
  }

  createWorker() {
    const mode = this.singleThread ? "single" : "threaded";
    this.worker = new Worker("/engine/usi-worker.js?mode=" + mode);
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
    if (this.singleThread && files) this.files = files;
    const input = this.singleThread ? structuredClone(this.files) : files;
    const transfer = Object.values(input);
    await this.waitFor(() => this.worker.postMessage({ type: "load", files: input }, transfer),
      data => data.type === "ready", 45000);
    await this.waitFor(() => this.send("usi"), line => line === "usiok", 12000);
    this.send("setoption name EvalDir value /eval");
    this.send("setoption name EvalFile value nn.bin");
    this.send("setoption name BookFile value no_book");
    this.send("setoption name Threads value 1");
    this.send("setoption name USI_Hash value 16");
    this.send("setoption name PvInterval value 100");
    await this.waitFor(() => this.send("isready"), line => line === "readyok", 30000);
  }

  async search(position, count, milliseconds, onInfo) {
    this.stopped = false;
    if (!this.worker) {
      this.createWorker();
      try { await this.ready(); } catch (error) {
        if (this.stopped) return;
        throw error;
      }
    }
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
    } catch (error) {
      if (!this.stopped) throw error;
    } finally { this.searching = false; }
  }

  stop() {
    if (this.singleThread && (this.searching || this.pending)) {
      this.stopped = true;
      this.close();
    } else if (this.searching) this.send("stop");
  }

  close() {
    this.pending?.reject(new Error("エンジンを終了しました。"));
    this.worker?.terminate();
    this.worker = null;
  }
}
