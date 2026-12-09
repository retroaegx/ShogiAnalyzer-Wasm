import { openStore } from "./browser-store.js";
import { createBoard } from "./board.js";
import { UsiEngine, MODEL, downloadModel } from "./engine.js";
import { appendMove, currentLine, exportGame, importGame, newGame, positionCommand } from "./game.js";
import { kifMove, kifPv, moveTarget } from "./shogi.js";
import { DEFAULT_START_SFEN, parseSfen } from "./vendor/sfen.js";
import { recordApi } from "./record-api.js";
import { openWorkspace } from "./workspace.js";

const $ = id => document.getElementById(id);
let session, store, records, workspace, game, board, revision = null;
let engine, loading = false, enabled = false, batch = false, busy = false, generation = 0;
let cacheTimer, toastTimer, workspaceDirty = false, recordSave = null, flipped = false;
const authChannel = new BroadcastChannel("shogi-analyzer-web-session");

const node = () => game.nodes[game.current];
const position = () => parseSfen(node().sfen);
const linesFor = id => game.evals[id] || [];

function toast(message) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").textContent = ""; }, 4300);
}

function sessionActive() {
  if (session && Date.now() < session.expiresAt) return true;
  leave();
  return false;
}

function leave() {
  session = null;
  clearTimeout(cacheTimer);
  generation++;
  document.querySelector(".workspace").hidden = true;
  engine?.close();
  location.replace("/login");
}

async function validateSession() {
  if (!sessionActive()) return;
  const response = await fetch("/api/session", { cache: "no-store" });
  if (response.status === 401 || response.ok && (await response.json()).account !== session?.account) leave();
}

function prepared() {
  const ready = Boolean(engine) && !loading;
  $("toggleAnalysis").disabled = !ready;
  $("toggleAnalysis").setAttribute("aria-checked", String(enabled));
  $("toggleAnalysis").querySelector("b").textContent = enabled ? "ON" : "OFF";
  $("analyzeAll").disabled = !ready || busy && !batch;
  $("analyzeAll").textContent = batch ? "中止" : "全解析";
  $("modelDownload").disabled = loading || !session?.engineReady;
  $("modelDownload").hidden = Boolean(engine);
  $("modelHelp").hidden = Boolean(engine);
  $("modelDelete").hidden = !engine;
  $("saveGame").disabled = Boolean(recordSave);
}

function choosePromotion() {
  const dialog = $("promotion");
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
}

function play(move) {
  if (!sessionActive()) return;
  try { appendMove(game, move); } catch (error) { toast(error.message); return; }
  changePosition();
  scheduleCache();
}

function changePosition() {
  const interruptedBatch = batch;
  generation++;
  batch = false;
  engine?.stop();
  render();
  if (interruptedBatch) {
    $("engineStatus").textContent = "全解析を中止しました。";
    markWorkspace();
    syncWorkspace();
  }
  if (enabled) runAnalysis();
}

function jump(id) {
  if (!id || !game.nodes[id] || id === game.current || !sessionActive()) return;
  game.current = id;
  let child = node();
  while (child.parent) {
    game.preferred[child.parent] = child.id;
    child = game.nodes[child.parent];
  }
  changePosition();
  scheduleCache();
}

function byPly(change) {
  const path = currentLine(game);
  const next = Math.min(path.length - 1, Math.max(0, path.indexOf(game.current) + change));
  jump(path[next]);
}

function labelMove(id) {
  const item = game.nodes[id];
  const parent = game.nodes[item.parent];
  return parent ? kifMove(parent.sfen, item.move, moveTarget(parent.move)) : "開始局面";
}

function scoreText(line, sfen) {
  if (line.type === "mate") return (parseSfen(sfen).currentPlayer === "sente") === (line.value >= 0) ?
    `▲詰${Math.abs(line.value)}` : `△詰${Math.abs(line.value)}`;
  const value = line.value * (parseSfen(sfen).currentPlayer === "sente" ? 1 : -1);
  return value > 0 ? "+" + value : String(value);
}

function button(text, action) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.onclick = action;
  return element;
}

function renderAnalysis() {
  const lines = linesFor(game.current);
  $("candidates").replaceChildren();
  for (const line of lines) {
    const item = document.createElement("li");
    const playButton = button("", () => play(line.pv[0]));
    const score = document.createElement("b");
    score.textContent = scoreText(line, node().sfen);
    const pv = document.createElement("span");
    pv.textContent = kifPv(line.pv.slice(0, 7), node().sfen, moveTarget(node().move)).map(move => move.text).join(" ");
    playButton.title = pv.textContent;
    playButton.append(score, pv);
    item.append(playButton);
    $("candidates").append(item);
  }
  board.setLines(lines);
  renderGraph();
}

function renderGraph() {
  const canvas = $("graph"), ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const plot = { left: 39, right: width - 8, top: 11, bottom: height - 12 };
  const path = currentLine(game);
  const x = index => plot.left + index * (plot.right - plot.left) / Math.max(1, path.length - 1);
  const y = value => plot.top + (3000 - Math.max(-3000, Math.min(3000, value))) * (plot.bottom - plot.top) / 6000;
  ctx.font = "11px sans-serif";
  for (const value of [3000, 0, -3000]) {
    ctx.fillStyle = "#a9bdb4";
    ctx.fillText(String(value), 2, y(value) + 4);
    ctx.strokeStyle = "#48605a";
    ctx.beginPath(); ctx.moveTo(plot.left, y(value)); ctx.lineTo(plot.right, y(value)); ctx.stroke();
  }
  ctx.strokeStyle = "#ecc17b";
  ctx.lineWidth = 2;
  let previous = false;
  ctx.beginPath();
  path.forEach((id, index) => {
    const data = linesFor(id)[0];
    if (!data) { previous = false; return; }
    const sign = parseSfen(game.nodes[id].sfen).currentPlayer === "sente" ? 1 : -1;
    const value = data.type === "mate" ? Math.sign(data.value) * 3000 : data.value;
    const py = y(sign * value);
    if (previous) ctx.lineTo(x(index), py);
    else { ctx.moveTo(x(index) - 1, py); ctx.lineTo(x(index), py); }
    previous = true;
  });
  ctx.stroke();
  ctx.strokeStyle = "#8ed7c0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  const current = x(path.indexOf(game.current));
  ctx.moveTo(current, plot.top); ctx.lineTo(current, plot.bottom); ctx.stroke();
}

function render() {
  const path = currentLine(game);
  const current = path.indexOf(game.current);
  $("title").value = game.title;
  $("comment").value = node().comment;
  $("seek").max = path.length - 1;
  $("seek").value = current;
  $("ply").textContent = `${current}/${path.length - 1}`;
  $("first").disabled = $("prev").disabled = current === 0;
  $("last").disabled = $("next").disabled = current === path.length - 1;
  const moves = $("moves"), scrollTop = moves.scrollTop;
  moves.replaceChildren(...path.map((id, i) => {
    const row = document.createElement("li");
    const move = button(`${i ? i + "　" : ""}${labelMove(id)}`, () => jump(id));
    move.setAttribute("aria-current", String(id === game.current));
    if (game.nodes[id].children.length > 1) {
      const marker = document.createElement("span");
      marker.textContent = "⑂";
      marker.setAttribute("aria-label", "次の手に分岐あり");
      move.append(marker);
    }
    row.append(move);
    return row;
  }));
  moves.scrollTop = scrollTop;
  moves.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest", container: "nearest" });
  const branches = $("branches");
  branches.hidden = node().children.length < 2;
  branches.replaceChildren(...node().children.map(id => button(labelMove(id), () => jump(id))));
  board.update(node().move);
  renderAnalysis();
  prepared();
}

function scheduleCache() {
  markWorkspace();
  if (!(enabled || batch)) cacheTimer = setTimeout(syncWorkspace, 600);
}

function markWorkspace() {
  workspaceDirty = true;
  clearTimeout(cacheTimer);
}

function syncWorkspace() {
  return checkpointWorkspace().catch(error => toast("作業状態の同期に失敗しました。 " + error.message));
}

function checkpointWorkspace() {
  clearTimeout(cacheTimer);
  if (!workspace || !game || !session || Date.now() >= session.expiresAt) return Promise.resolve();
  if (!workspaceDirty) return workspace.flush();
  workspaceDirty = false;
  const snapshot = { game: structuredClone(game), revision, flipped, multipv: Number($("multipv").value) };
  return workspace.save(snapshot);
}

function saveRecord() {
  if (recordSave || !sessionActive()) return;
  const document = structuredClone(game);
  recordSave = records.save(document, revision).then(result => {
    if (game.id === document.id) {
      revision = result.revision;
      markWorkspace();
      syncWorkspace();
    }
    toast("棋譜一覧に保存しました。");
  }).catch(error => toast(error.message)).finally(() => {
    recordSave = null;
    prepared();
  });
  prepared();
}

function pauseAnalysis() {
  enabled = batch = false;
  generation++;
  engine?.stop();
}

function stopAnalysis(message) {
  pauseAnalysis();
  if (message) $("engineStatus").textContent = message;
  prepared();
  return syncWorkspace();
}

function background() {
  if (enabled || batch) stopAnalysis("画面を離れたため解析を停止しました。");
  else syncWorkspace();
}

function loadGame(next, recordRevision = null) {
  clearTimeout(cacheTimer);
  game = next;
  revision = recordRevision;
  changePosition();
  scheduleCache();
}

async function runAnalysis() {
  if (busy || !engine || !(enabled || batch) || document.hidden || !sessionActive()) return;
  busy = true;
  clearTimeout(cacheTimer);
  prepared();
  const target = generation, analyzingAll = batch, data = game;
  const plan = analyzingAll ? currentLine(game) : [game.current];
  let failed = false;
  try {
    for (const [index, id] of plan.entries()) {
      if (target !== generation || !sessionActive()) break;
      $("engineStatus").textContent = analyzingAll ? `全解析中 ${index + 1}/${plan.length}` : "解析中…";
      const scores = new Map();
      await engine.search(positionCommand(data, id), Number($("multipv").value), analyzingAll ? 750 : 3000, info => {
        if (target !== generation) return;
        scores.set(info.index, info);
        data.evals[id] = [...scores.values()].sort((a, b) => a.index - b.index);
        markWorkspace();
        renderAnalysis();
      });
    }
    if (target === generation) {
      if (target === generation) $("engineStatus").textContent = analyzingAll ? "全解析が完了しました。" :
        `解析完了 · 深さ ${linesFor(game.current)[0]?.depth ?? "—"}`;
      syncWorkspace();
    }
  } catch (error) {
    if (target !== generation && !enabled && !batch) return;
    failed = true;
    enabled = false;
    batch = false;
    engine?.close();
    engine = null;
    $("engineStatus").textContent = error.message;
    syncWorkspace();
  } finally {
    busy = false;
    if (target === generation && analyzingAll) batch = false;
    prepared();
    if (!failed && target !== generation && (enabled || batch)) runAnalysis();
  }
}

async function initEngine(download) {
  if (loading || engine || !sessionActive() || !session.engineReady) return;
  loading = true;
  prepared();
  try {
    let files = await store.getModel(MODEL);
    if (!files && !download) return;
    if (!window.crossOriginIsolated) throw new Error("エンジンを使うにはHTTPSとCOOP・COEPヘッダーが必要です。");
    if (!files) {
      $("engineStatus").textContent = "GitHubから評価関数を取得しています…";
      files = await downloadModel();
      await store.saveModel(MODEL, files);
    }
    $("engineStatus").textContent = "エンジンを準備しています…";
    engine = new UsiEngine();
    await engine.ready(files);
    $("engineStatus").textContent = "つようら王11micro · ブラウザ内で解析";
  } catch (error) {
    engine?.close();
    engine = null;
    $("engineStatus").textContent = error.message;
  } finally {
    loading = false;
    prepared();
  }
}

async function library() {
  if (!sessionActive()) return;
  const items = await records.list();
  const list = $("library");
  list.replaceChildren();
  for (const item of items) {
    const row = document.createElement("li");
    row.append(button(item.title, async () => {
      try {
        const data = await records.get(item.id);
        pauseAnalysis();
        loadGame(data.game, data.revision);
        $("libraryDialog").close();
      } catch (error) { toast(error.message); }
    }),
      button("削除", async () => {
        if (!sessionActive() || !window.confirm("この棋譜と解析結果をサーバーから削除しますか？")) return;
        try {
          if (item.id === game.id) {
            await recordSave;
            pauseAnalysis();
            prepared();
          }
          await records.delete(item.id, item.id === game.id ? revision : item.revision);
          if (item.id === game.id) {
            loadGame(newGame());
            syncWorkspace();
          }
          row.remove();
        } catch (error) {
          prepared();
          toast(error.message);
        }
      }));
    list.append(row);
  }
  if (!items.length) list.textContent = "保存した棋譜はありません。";
  $("cachePolicy").textContent = "「保存」を押した棋譜を、このアカウントに期限なしで保管します。";
  $("libraryDialog").showModal();
}

function wire() {
  $("first").onclick = () => jump("root");
  $("prev").onclick = () => byPly(-1);
  $("next").onclick = () => byPly(1);
  $("last").onclick = () => jump(currentLine(game).at(-1));
  $("flip").onclick = () => { flipped = !flipped; board.flip(); scheduleCache(); };
  $("seek").oninput = event => jump(currentLine(game)[Number(event.target.value)]);
  $("graph").onclick = event => {
    const path = currentLine(game);
    const x = Math.max(0, Math.min(1, (event.offsetX - 39) / Math.max(1, $("graph").clientWidth - 47)));
    jump(path[Math.round(x * (path.length - 1))]);
  };
  $("title").oninput = event => { game.title = event.target.value; scheduleCache(); };
  $("comment").oninput = event => { node().comment = event.target.value; scheduleCache(); };
  $("newGame").onclick = () => {
    if (sessionActive()) { pauseAnalysis(); loadGame(newGame()); }
  };
  $("saveGame").onclick = saveRecord;
  $("openLibrary").onclick = () => library().catch(error => toast(error.message));
  $("openImport").onclick = () => { $("importError").textContent = ""; $("importDialog").showModal(); };
  $("applyImport").onclick = async () => {
    try {
      if (!sessionActive()) return;
      const file = $("importFile").files[0];
      let text = $("importText").value;
      if (file) {
        if (file.size > 6_000_000) throw new Error("棋譜ファイルは6MB以下を指定してください。");
        const bytes = await file.arrayBuffer();
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { text = new TextDecoder("shift_jis").decode(bytes); }
      }
      const imported = importGame(text);
      pauseAnalysis();
      loadGame(imported);
      $("importDialog").close();
      $("importFile").value = "";
      $("importText").value = "";
    } catch (error) { $("importError").textContent = error.message; }
  };
  $("exportKif").onclick = () => {
    if (!sessionActive()) return;
    const url = URL.createObjectURL(new Blob([exportGame(game)], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = (game.title.replace(/[\\/:*?"<>|]/g, "_").trim() || "棋譜") +
      (game.start === DEFAULT_START_SFEN ? ".kif" : ".usi");
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $("modelDownload").onclick = () => initEngine(true);
  $("modelDelete").onclick = async () => {
    if (busy) { toast("解析を停止してから削除してください。"); return; }
    try {
      await store.deleteModel(MODEL);
      engine?.close(); engine = null; enabled = false;
      $("engineStatus").textContent = "評価関数を削除しました。";
      prepared();
    } catch (error) { toast(error.message); }
  };
  $("toggleAnalysis").onclick = () => {
    if (enabled) { stopAnalysis("常時解析を停止しました。"); return; }
    if (batch) stopAnalysis();
    enabled = true;
    generation++;
    engine.stop();
    prepared();
    runAnalysis();
  };
  $("multipv").onchange = () => {
    if (enabled) changePosition();
    scheduleCache();
  };
  $("analyzeAll").onclick = () => {
    if (batch) { stopAnalysis("全解析を中止しました。"); return; }
    if (enabled) stopAnalysis();
    batch = true;
    enabled = false;
    generation++;
    engine.stop();
    prepared();
    runAnalysis();
  };
  $("logout").onclick = async () => {
    try {
      await recordSave;
      await stopAnalysis();
      const response = await fetch("/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("ログアウトできませんでした。");
      authChannel.postMessage("logout");
      leave();
    } catch (error) { toast(error.message); }
  };
  document.addEventListener("keydown", event => {
    if (event.target.matches("textarea,input,select,button") || document.querySelector("dialog[open]")) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") byPly(event.key === "ArrowLeft" ? -1 : 1);
    if (event.code === "Space") { event.preventDefault(); if (!event.repeat) $("toggleAnalysis").click(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) background();
    else validateSession().then(() => syncWorkspace()).catch(() => {});
  });
  window.addEventListener("blur", background);
  window.addEventListener("pagehide", background);
  window.addEventListener("online", syncWorkspace);
  new ResizeObserver(renderGraph).observe($("graph"));
}

async function main() {
  const response = await fetch("/api/session", { cache: "no-store" });
  if (response.status === 401) { leave(); return; }
  if (!response.ok) throw new Error("ログイン状態を確認できませんでした。");
  session = await response.json();
  records = recordApi(session.account, leave);
  try {
    store = await openStore();
    for (const entry of await store.legacyGames(session.account)) {
      try {
        await records.save(entry.game);
      } catch (error) {
        if (!(error instanceof RecordConflict)) throw error;
      }
      await store.forgetLegacy(session.account, entry.id);
    }
  } catch (error) {
    toast("以前の端末内データの移行を完了できませんでした。 " + error.message);
  }
  if (!session) return;
  workspace = await openWorkspace(records, store, session.account, toast);
  let restored = workspace.state;
  if (!restored) {
    const [recent] = await records.list();
    if (recent) restored = await records.get(recent.id);
  }
  game = restored?.game || newGame();
  revision = restored?.revision ?? null;
  flipped = restored?.flipped ?? false;
  $("multipv").value = restored?.multipv ?? 1;
  board = createBoard(position, play, choosePromotion);
  if (flipped) board.flip();
  wire();
  document.querySelector(".workspace").hidden = false;
  render();
  syncWorkspace();
  setTimeout(sessionActive, Math.max(0, session.expiresAt - Date.now()));
  window.addEventListener("pageshow", async event => {
    if (event.persisted) { document.querySelector(".workspace").hidden = true; location.reload(); }
  });
  authChannel.onmessage = event => { if (event.data === "logout") leave(); };
  window.addEventListener("focus", () => validateSession().then(() => syncWorkspace()).catch(() => {}));
  if (!session.engineReady) $("engineStatus").textContent = "運営環境でやねうら王Wasmの初回ビルドが必要です。";
  else if (store) initEngine(false);
  else {
    $("modelDownload").disabled = true;
    $("engineStatus").textContent = "ブラウザの保存領域を利用できません。";
  }
}

main().catch(error => toast(error.message));
