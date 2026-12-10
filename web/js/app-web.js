import { openStore } from "./browser-store.js";
import { createBoard } from "./board.js?v=share-replay";
import { UsiEngine, MODEL, MODEL_BYTES, downloadModel } from "./engine.js?v=model-download";
import { appendMove, currentLine, exportGame, newGame, positionCommand } from "./game.js";
import { kifMove, kifPv, moveTarget } from "./shogi.js";
import { DEFAULT_START_SFEN, parseSfen } from "./vendor/sfen.js";
import { recordApi, RecordConflict } from "./record-api.js?v=account-preferences";
import { openWorkspace } from "./workspace.js?v=account-preferences";
import { displaySettings } from "./display-settings.js?v=account-preferences";
import { copyKifu } from "./kifu-copy.js";
import { wireKifuImport } from "./kifu-import.js";
import { createDialogs } from "./dialogs.js";
import { wireShareDialog } from "./share_dialog.js?v=share-actions";
import { HANDICAPS } from "./handicaps.js";
import { createEvalGraph } from "./eval-graph.js?v=batch-lock";
import { setupInstallSuggestion } from "./install-suggestion.js?v=pc-prompt";
import { renderPositionNavigation, wireKifuDrawer, wirePositionNavigation } from "./position-navigation.js";

const $ = id => document.getElementById(id);
let session, store, records, workspace, game, board, revision = null;
let engine, loading = false, enabled = false, batch = false, busy = false, generation = 0;
let analysisFrame = 0, liveNode = null, batchPosition = null;
const changedScores = new Set();
let cacheTimer, toastTimer, workspaceDirty = false, recordSave = null, flipped = false;
let gameEdit = 0, savedEdit = 0;
let options = { showNext: true, showCandidates: true };
const DEFAULT_BATCH_SECONDS = 1;
let batchSeconds = DEFAULT_BATCH_SECONDS;
let preferencesWrite = Promise.resolve();
const authChannel = new BroadcastChannel("shogi-analyzer-web-session");

const node = () => game.nodes[game.current];
const position = () => parseSfen(node().sfen);
const linesFor = id => game.evals[id] || [];
const graph = createEvalGraph($("evalGraph"), {
  current: () => game.current,
  path: () => game ? currentLine(game) : [],
  evaluation: id => senteScore(linesFor(id)[0], game.nodes[id].sfen),
  branchCount: id => game.nodes[id].children.length,
  jump,
  canSeek: () => !batch,
});

function savePreferences(changes) {
  const write = preferencesWrite.then(() => records.savePreferences(changes));
  // Keep writes in input order. A failed request must allow the user to retry.
  preferencesWrite = write.catch(() => {});
  return write;
}

function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = !message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4300);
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
  $("app").hidden = true;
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
  for (const id of ["analysisOnOff", "miniOnOff"]) {
    $(id).disabled = !ready;
    $(id).setAttribute("aria-checked", String(enabled));
  }
  $("analyzeAllBtn").disabled = loading || !session?.engineReady;
  $("analyzeAllBtn").querySelector("span").textContent = batch ? "中止" : "全解析";
  $("analyzeAllBtn").setAttribute("aria-label", batch ? "中止" : "全解析");
  $("modelDownload").disabled = loading || !session?.engineReady || !store;
  $("modelDownload").hidden = Boolean(engine) || loading || !session?.engineReady;
  const showSetup = !$("modelDownload").hidden || Boolean($("engineStatus").textContent);
  if ($("engineSetup").hidden === showSetup) {
    $("engineSetup").hidden = !showSetup;
    board?.layout();
  }
  $("multipvSel").disabled = !ready;
  for (const item of $("multipvSeg").querySelectorAll("button")) item.disabled = !ready;
  $("analyzeAllBtn").classList.toggle("running", batch);
  document.body.classList.toggle("batch-lock", batch);
  $("btnStart").disabled = $("btnPrev").disabled = batch || game.current === "root";
  $("btnEnd").disabled = $("btnNext").disabled = batch || !node().children.length;
  $("plySlider").disabled = batch;
  $("batchProgress").hidden = !batchPosition;
  $("miniEval").classList.toggle("batching", batch);
  if (batchPosition) {
    const { index, total } = batchPosition;
    $("batchText").textContent = `全解析中 ${index + 1} / ${total} 局面`;
    $("batchBar").style.width = `${index / total * 100}%`;
  }
  $("engineBadge").hidden = !ready;
  $("engineBadge").dataset.state = enabled || batch ? "running" : "idle";
  $("modelDelete").hidden = !engine;
  $("saveBtn").disabled = Boolean(recordSave);
}

function choosePromotion() {
  const dialog = $("promotion");
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
}

function play(move) {
  if (batch || !sessionActive()) return;
  try { appendMove(game, move); } catch (error) { toast(error.message); return; }
  gameEdit++;
  changePosition();
  scheduleCache();
}

function changePosition() {
  const interruptedBatch = batch;
  generation++;
  batch = false;
  batchPosition = null;
  liveNode = null;
  engine?.stop();
  render();
  if (interruptedBatch) {
    toast("全解析を中止しました。");
    markWorkspace();
    syncWorkspace();
  }
  if (enabled) runAnalysis();
}

function jump(id) {
  if (batch || !id || !game.nodes[id] || id === game.current || !sessionActive()) return;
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

function senteScore(line, sfen) {
  if (!line) return null;
  const sign = sfen.split(" ", 2)[1] === "b" ? 1 : -1;
  if (line.type === "cp") return sign * line.value;
  return sign * (line.value > 0 ? 1 : -1) * (32000 - Math.min(Math.abs(line.value), 999));
}

function scoreText(line, sfen) {
  const value = senteScore(line, sfen);
  if (line.type === "mate") {
    const distance = Math.abs(line.value);
    return `${value > 0 ? "▲" : "△"}詰${distance && distance < 999 ? distance : ""}`;
  }
  return value > 0 ? "+" + value : String(value);
}

function verdict(value) {
  const cp = Math.abs(value);
  const side = value > 0 ? "先手" : "後手";
  if (cp >= 30000) return side + "勝ち";
  if (cp < 150) return "互角";
  if (cp < 500) return side + "やや有利";
  if (cp < 1200) return side + "有利";
  if (cp < 2500) return side + "優勢";
  return side + "勝勢";
}

function fmtNum(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}k`;
  return String(n);
}

function renderMoveScore(id) {
  const score = document.getElementById("eval-" + id);
  if (!score) return;
  const line = linesFor(id)[0];
  const text = line ? scoreText(line, game.nodes[id].sfen) : "";
  score.textContent = text;
  score.className = "mv-eval " + (/^[-△]/.test(text) ? "minus" : "plus");
}

function renderSearchUpdates(id) {
  changedScores.add(id);
  if (analysisFrame) return;
  analysisFrame = requestAnimationFrame(() => {
    analysisFrame = 0;
    for (const nodeId of changedScores) renderMoveScore(nodeId);
    const currentChanged = changedScores.has(game.current);
    changedScores.clear();
    if (currentChanged) renderAnalysis();
    else graph.render();
  });
}

function button(text, action) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.onclick = action;
  return element;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "/icons/ui.svg#i-" + name);
  svg.append(use);
  return svg;
}

function overlaySpecs(lines) {
  const current = node();
  const nextId = game.preferred[game.current] ?? current.children[0];
  const specs = options.showNext ? current.children.map(id => {
    const next = id === nextId;
    return [game.nodes[id].move, next ? "next" : "branch", next ? 1 : .7, options.showLabels ? (next ? "指し手" : "分岐") : "", null, false];
  }) : [];
  const next = specs.find(spec => spec[1] === "next");
  const seen = new Set();
  if (options.showCandidates) lines.forEach((line, index) => {
    const move = line.pv[0];
    if (!move || seen.has(move)) return;
    seen.add(move);
    const duplicate = next?.[0] === move;
    const text = scoreText(line, current.sfen);
    const score = { text, cls: /^[-△]/.test(text) ? "minus" : "plus", promo: move.endsWith("+") ? "成" : "" };
    if (duplicate) {
      next[3] = "";
      next[5] = true;
    }
    specs.push([move, index === 0 ? "best" : "best sub", index === 0 || duplicate ? 1 : .6,
      options.showLabels ? (duplicate ? `指・候${seen.size}` : index === 0 ? "候補手" : `候補${seen.size}`) : "", score, duplicate]);
  });
  return specs;
}

function renderAnalysis() {
  const lines = linesFor(game.current);
  const sfen = node().sfen, previousTo = moveTarget(node().move);
  const [best] = lines;
  const value = senteScore(best, sfen);
  const side = Math.abs(value) < 150 ? "even" : value > 0 ? "sente" : "gote";
  const summary = best ? verdict(value) : batch ? "全解析中…" : enabled ? "思考中…" :
    engine ? "解析停止中" : "エンジン未設定";
  for (const id of ["evalScore", "miniScore"]) {
    $(id).textContent = best ? scoreText(best, sfen) : "±0";
    $(id).classList.toggle("minus", value < 0);
    $(id).classList.toggle("no-score", !best);
  }
  for (const id of ["evalVerdict", "miniVerdict"]) {
    $(id).textContent = summary;
    $(id).dataset.side = side;
  }
  const winRate = 100 / (1 + Math.exp(-value / 600));
  $("wrSente").textContent = Math.round(winRate) + "%";
  $("wrGote").textContent = (100 - Math.round(winRate)) + "%";
  $("wrFill").style.width = winRate.toFixed(1) + "%";
  $("winRate").classList.toggle("none", !best);
  $("miniDepth").textContent = best?.depth ? `${best.depth}/${best.seldepth || "-"}` : "";
  const firstMove = best?.pv[0] ? kifPv(best.pv.slice(0, 1), sfen, previousTo)[0]?.text : "";
  $("miniBest").replaceChildren();
  if (batchPosition) $("miniBest").append(element("small", "", "全解析"), `${batchPosition.index + 1}/${batchPosition.total}`);
  else if (firstMove) $("miniBest").append(element("small", "", "最善"), firstMove);
  const meta = $("evalMeta");
  meta.replaceChildren();
  if (best) {
    const row = element("div", "meta-depth");
    const live = liveNode === game.current;
    if (!live && enabled) row.append(element("small", "meta-state", "自動停止"));
    else if (!live) row.append(element("small", "meta-state", "保存済み"));
    row.append(element("small", "", "深さ"), element("b", "", best.depth), element("span", "", `/${best.seldepth || "-"}`));
    if (live && best.time != null) row.append(element("small", "meta-time", `${(best.time / 1000).toFixed(1)}s`));
    meta.append(row);
    if (best.nodes) meta.append(element("div", "", `${fmtNum(best.nodes)} nodes${live && best.nps ? ` · ${fmtNum(best.nps)} nps` : ""}`));
  }

  $("pvHead").hidden = !lines.length;
  $("pvList").replaceChildren(...(lines.length ? lines.map(line => {
    const item = element("li", "pv");
    const movesText = kifPv(line.pv.slice(0, 14), sfen, previousTo).map(move => move.text);
    const [first, ...rest] = movesText;
    const text = scoreText(line, sfen);
    const moves = element("span", "pv-moves");
    moves.append(element("b", "", first ?? ""), element("span", "pv-continuation", rest.join(" ")));
    moves.title = movesText.join(" ");
    const metrics = element("span", "pv-metrics");
    metrics.append(element("span", "pv-depth", line.depth || "-"), element("span", "pv-nodes", line.nodes ? fmtNum(line.nodes) : "-"));
    const playButton = button("", () => play(line.pv[0]));
    playButton.className = "pv-play";
    playButton.disabled = !first;
    playButton.setAttribute("aria-label", first ? `${first}を指す` : "候補手を指す");
    playButton.append(icon("play"));
    item.append(element("span", "pv-idx", line.index), element("span", "pv-score " + (/^[-△]/.test(text) ? "minus" : "plus"), text),
      moves, metrics, playButton);
    return item;
  }) : [element("li", "pv-empty", enabled ? "読み筋を計算中…" :
    engine ? "解析をONにすると候補手と読み筋を表示します" : "解析エンジンを準備してください")]));
  board.setOverlay(overlaySpecs(lines));
  graph.render();
}

function render() {
  const path = currentLine(game);
  const current = path.indexOf(game.current);
  $("titleLabel").textContent = game.title;
  $("commentInput").value = node().comment;
  renderPositionNavigation(current, path.length - 1, position().currentPlayer);
  $("kifuSub").textContent = `${path.length - 1}手`;
  const moves = $("moveList"), scrollTop = moves.scrollTop;
  moves.replaceChildren(...path.map((id, i) => {
    const row = element("li", "mv");
    row.classList.toggle("cur", id === game.current);
    row.classList.toggle("root", !i);
    const move = button("", () => jump(id));
    move.className = "mv-go";
    move.setAttribute("aria-current", String(id === game.current));
    const number = element("span", "mv-no", i || "");
    const label = element("span", "mv-text", labelMove(id));
    const line = linesFor(id)[0];
    const score = line ? scoreText(line, game.nodes[id].sfen) : "";
    const evaluation = element("span", "mv-eval " + (/^[-△]/.test(score) ? "minus" : "plus"), score);
    evaluation.id = "eval-" + id;
    const marker = element("span", "mv-branch");
    if (game.nodes[id].children.length > 1) {
      marker.setAttribute("aria-label", "次の手に分岐あり");
      marker.append(icon("branch"));
    }
    move.append(number, label, evaluation, marker);
    const remove = button("", () => removeVariation(id));
    remove.className = "mv-del";
    remove.disabled = !i;
    remove.setAttribute("aria-label", `${i}手目から削除`);
    remove.append(icon("close"));
    row.append(remove, move);
    return row;
  }));
  moves.scrollTop = scrollTop;
  moves.querySelector(".cur")?.scrollIntoView({ block: "nearest", container: "nearest" });
  const branches = $("variations");
  branches.hidden = node().children.length < 2;
  $("varChips").replaceChildren(...node().children.map(id => {
    const choice = button(labelMove(id), () => jump(id));
    choice.className = "chip";
    return choice;
  }));
  board.update(node().move);
  renderAnalysis();
  prepared();
}

function removeVariation(id) {
  if (batch || !sessionActive() || id === "root" || !window.confirm("この指し手と、その先の変化を削除しますか？")) return;
  const parent = game.nodes[game.nodes[id].parent];
  parent.children = parent.children.filter(child => child !== id);
  if (game.preferred[parent.id] === id) delete game.preferred[parent.id];
  const pending = [id];
  gameEdit++;
  while (pending.length) {
    const removed = pending.pop();
    pending.push(...game.nodes[removed].children);
    delete game.nodes[removed];
    delete game.evals[removed];
    delete game.preferred[removed];
    if (game.current === removed) game.current = parent.id;
  }
  changePosition();
  scheduleCache();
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
  const snapshot = { game: structuredClone(game), revision, flipped, multipv: Number($("multipvSel").value) };
  return workspace.save(snapshot);
}

function saveRecord() {
  if (recordSave || !sessionActive()) return recordSave;
  const edit = gameEdit;
  const document = structuredClone(game);
  recordSave = records.save(document, revision).then(result => {
    if (game.id === document.id) {
      revision = result.revision;
      savedEdit = edit;
      markWorkspace();
      syncWorkspace();
    }
    toast("棋譜一覧に保存しました。");
    return true;
  }).catch(error => { toast(error.message); return false; }).finally(() => {
    recordSave = null;
    prepared();
  });
  prepared();
  return recordSave;
}

function pauseAnalysis() {
  enabled = batch = false;
  liveNode = batchPosition = null;
  generation++;
  engine?.stop();
}

function stopAnalysis(message) {
  pauseAnalysis();
  if (message) toast(message);
  prepared();
  renderAnalysis();
  return syncWorkspace();
}

function background() {
  if (enabled || batch) stopAnalysis("画面を離れたため解析を停止しました。");
  else syncWorkspace();
}

function loadGame(next, recordRevision = null) {
  clearTimeout(cacheTimer);
  game = next;
  gameEdit = savedEdit = 0;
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
  const count = Number($("multipvSel").value);
  const milliseconds = analyzingAll ? Math.round(batchSeconds * 1000) : 3000;
  let failed = false;
  try {
    for (const [index, id] of plan.entries()) {
      if (target !== generation || !sessionActive()) break;
      liveNode = id;
      if (analyzingAll) {
        batchPosition = { index, total: plan.length };
        // Follow the selected line without calling jump(), which handles manual navigation.
        data.current = id;
        markWorkspace();
        render();
      } else {
        renderAnalysis();
      }
      const scores = new Map();
      await engine.search(positionCommand(data, id), count, milliseconds, info => {
        if (target !== generation) return;
        scores.set(info.index, info);
        data.evals[id] = [...scores.values()].sort((a, b) => a.index - b.index);
        markWorkspace();
        renderSearchUpdates(id);
      });
    }
    if (target === generation) {
      try {
        await checkpointWorkspace();
        if (analyzingAll && target === generation) toast("全解析が完了しました。");
      } catch (error) {
        toast("解析結果の同期に失敗しました。 " + error.message);
      }
    }
  } catch (error) {
    if (target !== generation && !enabled && !batch) return;
    failed = true;
    enabled = false;
    batch = false;
    engine?.close();
    engine = null;
    toast(error.message);
    syncWorkspace();
  } finally {
    busy = false;
    if (target === generation || failed) {
      liveNode = batchPosition = null;
      if (analyzingAll) batch = false;
      renderAnalysis();
    }
    prepared();
    if (!failed && target !== generation && (enabled || batch)) runAnalysis();
  }
}

function modelDownloadStatus(message, received = null) {
  const status = $("modelDownloadStatus");
  const progress = $("modelDownloadProgress");
  status.textContent = message;
  progress.hidden = false;
  if (received === null) progress.removeAttribute("value");
  else {
    progress.max = MODEL_BYTES;
    progress.value = received;
  }
}

async function showInformation(path, heading, { text = false } = {}) {
  const dialog = $("licenseDialog");
  const body = $("licenseDialogBody");
  const title = $("licenseDialogTitle");
  title.textContent = heading;
  const status = element("p", "", "読み込んでいます…");
  status.setAttribute("role", "status");
  body.replaceChildren(status);
  dialog.showModal();
  body.scrollTop = 0;
  try {
    const response = await fetch(path, { cache: "no-cache" });
    if (!response.ok) throw new Error();
    const source = await response.text();
    if (!dialog.open || !body.contains(status)) return;
    if (text) {
      body.replaceChildren(element("pre", "", source));
      return;
    }
    const content = new DOMParser().parseFromString(source, "text/html").querySelector(".information-content, .license-content");
    if (!content) throw new Error();
    for (const link of content.querySelectorAll("a")) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    body.replaceChildren(content);
  } catch {
    status.textContent = `${heading}を読み込めませんでした。`;
  }
}

function openModelDownload() {
  if (loading || engine || !sessionActive() || !session.engineReady || !store) return;
  $("modelDownloadStatus").textContent = "ダウンロードしますか？";
  $("modelDownloadProgress").hidden = true;
  $("modelDownloadClose").textContent = "キャンセル";
  $("modelDownloadConfirm").textContent = "ダウンロード";
  $("modelDownloadOverlay").showModal();
}

async function initEngine(download) {
  if (loading || engine || !sessionActive() || !session.engineReady || !store) return;
  loading = true;
  $("engineStatus").textContent = "";
  if (download) {
    $("modelDownloadOverlay").dataset.loading = "";
    $("modelDownloadConfirm").disabled = $("modelDownloadClose").disabled = true;
    modelDownloadStatus("ブラウザの保存領域を確認しています…");
  }
  prepared();
  try {
    let files = await store.getModel(MODEL);
    if (!files && !download) return;
    if (!files) {
      const total = (MODEL_BYTES / 1_000_000).toFixed(1);
      let shown = -1;
      const received = bytes => {
        const percent = Math.floor(bytes * 100 / MODEL_BYTES);
        if (percent === shown) return;
        shown = percent;
        const size = (bytes / 1_000_000).toFixed(1);
        const message = bytes < MODEL_BYTES ? `評価関数をダウンロード中… ${size} / ${total} MB（${percent}%）` :
          "ダウンロードが完了しました。ファイルを確認しています…";
        modelDownloadStatus(message, bytes);
      };
      received(0);
      files = await downloadModel(received);
      modelDownloadStatus("評価関数をブラウザに保存しています…", MODEL_BYTES);
      await store.saveModel(MODEL, files);
    }
    const singleThread = !window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined";
    if (singleThread && !session.singleThreadReady) throw new Error("評価関数は保存済みです。このブラウザ用のエンジンを利用できません。");
    if (download) modelDownloadStatus("エンジンを準備しています…");
    else {
      $("engineStatus").textContent = "エンジンを準備しています…";
      prepared();
    }
    engine = new UsiEngine({ singleThread });
    try {
      await engine.ready(files);
    } catch (error) {
      if (singleThread || !session?.singleThreadReady) throw error;
      engine.close();
      files = await store.getModel(MODEL);
      if (!files) throw error;
      engine = new UsiEngine({ singleThread: true });
      await engine.ready(files);
    }
    $("engineStatus").textContent = "";
    if (download) {
      $("modelDownloadOverlay").close();
      toast("評価関数の準備が完了しました。");
    }
  } catch (error) {
    engine?.close();
    engine = null;
    $("engineStatus").textContent = error.message;
    if (download) {
      $("modelDownloadStatus").textContent = error.message;
      $("modelDownloadProgress").hidden = true;
      $("modelDownloadClose").textContent = "閉じる";
      $("modelDownloadConfirm").textContent = "再試行";
    }
  } finally {
    if (download) {
      delete $("modelDownloadOverlay").dataset.loading;
      $("modelDownloadConfirm").disabled = $("modelDownloadClose").disabled = false;
    }
    loading = false;
    prepared();
    renderAnalysis();
    if (download) {
      if ($("modelDownloadOverlay").open) $("modelDownloadConfirm").focus();
      else $(window.matchMedia("(max-width: 900px)").matches ? "miniOnOff" : "analysisOnOff").focus();
    }
  }
}

async function library(dialogs, confirmReplace) {
  if (!sessionActive()) return;
  const list = $("gameList"), filter = $("gameFilter");
  filter.value = "";
  filter.oninput = null;
  list.replaceChildren(element("li", "empty", "読み込み中…"));
  dialogs.showDialog($("dlgOpen"));
  const items = await records.list();
  const rows = [];
  for (const item of items) {
    const row = document.createElement("li");
    row.classList.toggle("cur", item.id === game.id);
    const title = item.title || "無題";
    const open = button("", async () => {
      try {
        const data = await records.get(item.id);
        if ($("dlgOpen").hidden || batch || !sessionActive()) return;
        dialogs.closeDialog(null);
        if (!(await confirmReplace())) return;
        pauseAnalysis();
        loadGame(data.game, data.revision);
      } catch (error) { toast(error.message); }
    });
    open.append(element("span", "g-title", title), element("span", "g-date", new Date(item.updated_at).toLocaleDateString("ja-JP")));
    const remove = button("", async () => {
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
          rows.splice(rows.findIndex(entry => entry.row === row), 1);
          draw();
        } catch (error) {
          prepared();
          toast(error.message);
        }
    });
    remove.className = "g-delete";
    remove.setAttribute("aria-label", `「${title}」を削除`);
    remove.append(icon("close"));
    row.append(open, remove);
    rows.push({ row, title: title.toLowerCase() });
  }
  function draw() {
    const search = filter.value.trim().toLowerCase();
    const shown = rows.filter(item => item.title.includes(search));
    const fragment = document.createDocumentFragment();
    for (const item of shown) fragment.append(item.row);
    if (!shown.length) fragment.append(element("li", "empty", "棋譜がありません"));
    list.replaceChildren(fragment);
  }
  filter.oninput = draw;
  draw();
}

function wire() {
  const setDrawer = wireKifuDrawer();
  $("titleEditBtn").onclick = () => {
    $("title").value = game.title;
    $("titleDialog").returnValue = "";
    $("titleDialog").showModal();
    $("title").select();
  };
  $("titleDialog").onclose = () => {
    if ($("titleDialog").returnValue !== "apply") return;
    game.title = $("title").value;
    gameEdit++;
    $("titleLabel").textContent = game.title;
    scheduleCache();
  };
  const dialogs = createDialogs({ dialogHost: $("dialogHost"),
    ...Object.fromEntries(["dlgConfirmTitle", "dlgConfirmMsg", "dlgConfirmExtra", "dlgConfirmActions", "dlgConfirm"].map(id => [id, $(id)])),
  }, element);
  async function confirmReplace() {
    if (gameEdit === savedEdit && (revision !== null || !game.nodes.root.children.length)) return true;
    const previous = game;
    const choice = await dialogs.confirmDialog({
      title: "保存されていない変更があります",
      message: "別の棋譜を開く前に、表示中の棋譜を保存しますか？",
      actions: [{ label: "キャンセル", value: null }, { label: "保存せずに続ける", value: "discard", danger: true },
        { label: "保存して続ける", value: "save", primary: true }],
    });
    if (!choice || (choice === "save" && !(await saveRecord()))) return false;
    return game === previous && !batch && sessionActive();
  }
  function setMenuLoad(open) {
    $("menuLoadLayer").hidden = !open;
    $("menuLoad").setAttribute("aria-expanded", String(open));
    if (!open) return;
    const rect = $("menuLoad").getBoundingClientRect();
    const pop = $("menuLoadPop");
    const width = pop.offsetWidth;
    pop.style.top = "auto";
    pop.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`;
    pop.style.left = `${Math.max(12, Math.min(Math.round(rect.right - width), window.innerWidth - width - 12))}px`;
  }
  function runMenuAction(action) {
    setMenuLoad(false);
    dialogs.closeDialog(null);
    $(action).click();
  }
  $("menuBtn").onclick = () => {
    setMenuLoad(false);
    dialogs.showDialog($("dlgMenu"));
  };
  $("menuLoad").onclick = () => setMenuLoad(true);
  $("menuLoadLayer").onclick = event => {
    const item = event.target.closest("[data-act]");
    if (item) runMenuAction(item.dataset.act);
    else setMenuLoad(false);
  };
  $("dlgMenu").onclick = event => {
    const link = event.target.closest("[data-information-title]");
    if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      dialogs.closeDialog(null);
      showInformation(link.getAttribute("href"), link.dataset.informationTitle);
      return;
    }
    const item = event.target.closest("[data-act]");
    if (item) runMenuAction(item.dataset.act);
  };
  window.addEventListener("resize", () => setMenuLoad(false));
  $("settingsBtn").onclick = () => dialogs.showDialog($("dlgSettings"));
  $("licenseBtn").onclick = () => showInformation("/license", "ライセンスとデータの扱い");
  $("modelLicenseBtn").onclick = () => showInformation("/license/model.txt", "評価関数のライセンス", { text: true });
  $("licenseClose").onclick = () => $("licenseDialog").close();
  $("licenseDialog").addEventListener("close", () => {
    if (document.activeElement !== document.body) return;
    if ($("modelDownloadOverlay").open) $("modelLicenseBtn").focus();
    else if (!window.matchMedia("(max-width: 900px)").matches && $("licenseDialogTitle").textContent === "ライセンスとデータの扱い") $("licenseBtn").focus();
    else $("menuBtn").focus();
  });
  $("engineSettingsBtn").onclick = () => {
    $("batchSeconds").value = batchSeconds;
    $("engineSettingsStatus").textContent = "";
    $("modelDialog").showModal();
  };
  wireShareDialog({
    els: Object.fromEntries(["shareBtn", "dlgShare", "shareImg", "shareStatus", "shareText", "shareNative", "shareCopy",
      "shareNote", "shareSave", "shareX", "shareBsky", "shareLink", "shareLinkOption", "shareWithLink", "shareLinkResult"].map(id => [id, $(id)])),
    getPayload: () => {
      if (!sessionActive()) return null;
      const { id, sfen, move } = node();
      const path = currentLine(game);
      const ply = path.indexOf(id);
      const best = linesFor(id)[0];
      const { uiTheme, boardTheme, pieceTheme, coords } = options;
      return { sfen, flipped, lastMove: options.showLast ? move : null,
        replay: { start: game.start, moves: path.slice(1).map(key => game.nodes[key].move), ply },
        title: ply ? `${ply}手目 ${labelMove(id)}` : "開始局面",
        evaluation: best ? `評価値 ${scoreText(best, sfen)} ${verdict(senteScore(best, sfen))}` : "",
        theme: { uiTheme, boardTheme, pieceTheme, coords } };
    },
    renderImage: payload => board.captureImage(payload),
    publish: async payload => {
      const response = await fetch("/api/shares", {
        method: "POST", cache: "no-store",
        headers: { "X-Shogi-Account": session.account, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error("公開リンクを作成できませんでした。");
      return response.json();
    },
    showDialog: dialogs.showDialog,
    toast,
  });
  const secondsInput = $("batchSeconds");
  const settingsStatus = $("engineSettingsStatus");
  let pendingSeconds;
  function saveBatchSeconds() {
    const seconds = secondsInput.valueAsNumber;
    if (pendingSeconds?.seconds === seconds) return pendingSeconds.saved;
    const saved = savePreferences({ engine: { batchSeconds: seconds } })
      .then(() => { batchSeconds = seconds; })
      .finally(() => { if (pendingSeconds?.saved === saved) pendingSeconds = null; });
    pendingSeconds = { seconds, saved };
    return saved;
  }
  secondsInput.onchange = () => {
    if (!secondsInput.validity.valid) return;
    saveBatchSeconds().catch(error => { settingsStatus.textContent = error.message; });
  };
  $("engineSettingsForm").onsubmit = async event => {
    event.preventDefault();
    const save = $("engineSettingsSave");
    save.disabled = true;
    settingsStatus.textContent = "保存しています…";
    try {
      await saveBatchSeconds();
      $("modelDialog").close();
      toast("エンジン設定を保存しました。");
    } catch (error) {
      settingsStatus.textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };
  $("engineSettingsClose").onclick = () => $("modelDialog").close();
  function openLoadMenu(open) {
    $("loadPop").hidden = !open;
    $("loadBtn").setAttribute("aria-expanded", String(open));
  }
  $("loadBtn").onclick = () => openLoadMenu($("loadPop").hidden);
  document.addEventListener("pointerdown", event => {
    if (!$("loadMenu").contains(event.target)) openLoadMenu(false);
  });
  wireKifuImport({
    dialogs, closeLoadMenu: () => openLoadMenu(false), canImport: () => !batch && sessionActive(),
    parse: async (text, filename) => {
      const response = await fetch("/api/import", {
        method: "POST", cache: "no-store",
        headers: { "X-Shogi-Account": session.account, "Content-Type": "application/json" },
        body: JSON.stringify({ text, filename }),
      });
      if (response.status === 422) throw new Error("棋譜を読み込めませんでした。KIF・KI2・USI・SFEN形式と指し手を確認してください。");
      if (response.status === 413) throw new Error("棋譜ファイルが大きすぎます。");
      if (!response.ok) throw new Error("棋譜の読み込みに失敗しました。");
      return response.json();
    },
    load: async (imported, message) => {
      if (!(await confirmReplace())) return;
      pauseAnalysis();
      loadGame(imported);
      toast(message);
    },
    toast,
  });
  wirePositionNavigation({
    start: () => jump("root"), previous: () => byPly(-1), next: () => byPly(1),
    end: () => jump(currentLine(game).at(-1)), seek: ply => jump(currentLine(game)[ply]),
    flip: () => { flipped = !flipped; board.flip(); scheduleCache(); },
  });
  $("commentInput").oninput = event => { node().comment = event.target.value; gameEdit++; scheduleCache(); };
  $("handicap").replaceChildren(...HANDICAPS.map(([name, sfen]) => new Option(name, sfen ?? "")));
  $("newGameBtn").onclick = () => {
    if (!sessionActive()) return;
    $("handicap").value = "";
    $("newGameDialog").returnValue = "";
    $("newGameDialog").showModal();
  };
  $("newGameDialog").onclose = () => {
    if ($("newGameDialog").returnValue !== "create" || !sessionActive()) return;
    pauseAnalysis();
    loadGame(newGame(undefined, $("handicap").value || DEFAULT_START_SFEN));
  };
  $("saveBtn").onclick = saveRecord;
  $("openBtn").onclick = () => library(dialogs, confirmReplace).catch(error => {
    $("gameList").replaceChildren(element("li", "empty", error.message));
  });
  $("loadOpenItem").onclick = () => { openLoadMenu(false); $("openBtn").click(); };
  $("kifuCopyBtn").onclick = () => copyKifu(exportGame(game), game.start, toast);
  $("exportBtn").onclick = () => {
    if (!sessionActive()) return;
    const url = URL.createObjectURL(new Blob([exportGame(game)], { type: "text/plain;charset=utf-8" }));
    download(url, (game.title.replace(/[\\/:*?"<>|]/g, "_").trim() || "棋譜") +
      (game.start === DEFAULT_START_SFEN ? ".kif" : ".usi"));
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $("modelDownload").onclick = openModelDownload;
  $("modelDownloadConfirm").onclick = () => initEngine(true);
  $("modelDownloadClose").onclick = () => $("modelDownloadOverlay").close();
  $("modelDownloadOverlay").addEventListener("cancel", event => {
    if (loading) event.preventDefault();
  });
  $("modelDelete").onclick = async () => {
    if (busy) { toast("解析を停止してから削除してください。"); return; }
    try {
      await store.deleteModel(MODEL);
      engine?.close(); engine = null; enabled = false;
      toast("評価関数を削除しました。");
      prepared();
      renderAnalysis();
    } catch (error) { toast(error.message); }
  };
  $("analysisOnOff").onclick = () => {
    if (enabled) { stopAnalysis("常時解析を停止しました。"); return; }
    if (batch) stopAnalysis();
    enabled = true;
    generation++;
    engine.stop();
    prepared();
    runAnalysis();
  };
  $("miniOnOff").onclick = () => $("analysisOnOff").click();
  function showMultiPv() {
    for (const item of $("multipvSeg").querySelectorAll("button")) {
      const selected = item.dataset.v === $("multipvSel").value;
      item.classList.toggle("on", selected);
      item.setAttribute("role", "radio");
      item.setAttribute("aria-checked", String(selected));
    }
  }
  for (const item of $("multipvSeg").querySelectorAll("button")) {
    item.onclick = () => {
      $("multipvSel").value = item.dataset.v;
      $("multipvSel").onchange();
    };
  }
  $("multipvSel").onchange = () => {
    showMultiPv();
    if (enabled) changePosition();
    scheduleCache();
    savePreferences({ engine: { multipv: Number($("multipvSel").value) } }).catch(error => toast(error.message));
  };
  showMultiPv();
  $("analyzeAllBtn").onclick = () => {
    if (batch) { stopAnalysis("全解析を中止しました。"); return; }
    if (!engine) {
      toast("全解析を使うには、先に評価関数をダウンロードしてください。");
      $("modelDownload").focus();
      return;
    }
    if (enabled) pauseAnalysis();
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
      await preferencesWrite;
      await stopAnalysis();
      const response = await fetch("/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("ログアウトできませんでした。");
      authChannel.postMessage("logout");
      leave();
    } catch (error) { toast(error.message); }
  };
  document.addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      if (!$("menuLoadLayer").hidden) { setMenuLoad(false); return; }
      openLoadMenu(false);
      setDrawer(false);
      dialogs.closeDialog(null);
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveRecord();
      return;
    }
    if (event.target.matches("textarea,input,select,button") || dialogs.isDialogOpen()) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") byPly(event.key === "ArrowLeft" ? -1 : 1);
    if (event.key === "Home") { event.preventDefault(); $("btnStart").click(); }
    if (event.key === "End") { event.preventDefault(); $("btnEnd").click(); }
    if (event.key.toLowerCase() === "f") $("flipBtn").click();
    if (event.code === "Space") { event.preventDefault(); if (!event.repeat) $("analysisOnOff").click(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) background();
    else validateSession().then(() => syncWorkspace()).catch(() => {});
  });
  window.addEventListener("blur", () => {
    if (!batch) background();
  });
  window.addEventListener("pagehide", background);
  window.addEventListener("online", syncWorkspace);
  setupInstallSuggestion(() => dialogs.isDialogOpen() || Boolean(document.querySelector("dialog[open], .kifu-open")));
}

function download(url, name) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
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
  const [loadedWorkspace, preferences] = await Promise.all([
    openWorkspace(records, store, session.account, toast),
    records.preferences().catch(error => { toast(error.message); return {}; }),
  ]);
  if (!session) return;
  workspace = loadedWorkspace;
  let restored = workspace.state;
  if (!restored) {
    const [recent] = await records.list();
    if (recent) restored = await records.get(recent.id);
  }
  game = restored?.game || newGame();
  revision = restored?.revision ?? null;
  flipped = restored?.flipped ?? false;
  $("multipvSel").value = preferences.engine?.multipv ?? restored?.multipv ?? 1;
  batchSeconds = preferences.engine?.batchSeconds ?? DEFAULT_BATCH_SECONDS;
  board = createBoard(position, play, choosePromotion);
  if (flipped) board.flip();
  wire();
  await displaySettings(board, preferences.display, value => { options = value; render(); },
    display => savePreferences({ display }).catch(error => toast(error.message)));
  $("app").hidden = false;
  board.layout();
  render();
  syncWorkspace();
  setTimeout(sessionActive, Math.max(0, session.expiresAt - Date.now()));
  window.addEventListener("pageshow", async event => {
    if (event.persisted) { $("app").hidden = true; location.reload(); }
  });
  authChannel.onmessage = event => { if (event.data === "logout") leave(); };
  window.addEventListener("focus", () => validateSession().then(() => syncWorkspace()).catch(() => {}));
  if (!session.engineReady) $("engineStatus").textContent = "運営環境でやねうら王Wasmの初回ビルドが必要です。";
  else if (store) initEngine(false);
  else $("engineStatus").textContent = "ブラウザの保存領域を利用できません。";
  prepared();
}

main().catch(error => toast(error.message));
