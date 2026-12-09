import { openStore } from "./browser-store.js";
import { createBoard } from "./board.js?v=engine-compat";
import { UsiEngine, MODEL, downloadModel } from "./engine.js?v=live-pv";
import { appendMove, currentLine, exportGame, importGame, newGame, positionCommand } from "./game.js";
import { kifMove, kifPv, moveTarget } from "./shogi.js";
import { DEFAULT_START_SFEN, parseSfen } from "./vendor/sfen.js";
import { recordApi } from "./record-api.js";
import { openWorkspace } from "./workspace.js";
import { displaySettings } from "./display-settings.js?v=engine-compat";
import { createDialogs } from "./dialogs.js";
import { wireShareDialog } from "./share_dialog.js";
import { HANDICAPS } from "./handicaps.js";

const $ = id => document.getElementById(id);
let session, store, records, workspace, game, board, revision = null;
let engine, loading = false, enabled = false, batch = false, busy = false, generation = 0;
let analysisFrame = 0;
const changedScores = new Set();
let cacheTimer, toastTimer, workspaceDirty = false, recordSave = null, flipped = false;
let options = { showNext: true, showCandidates: true };
let batchSeconds = 3;
const authChannel = new BroadcastChannel("shogi-analyzer-web-session");

const node = () => game.nodes[game.current];
const position = () => parseSfen(node().sfen);
const linesFor = id => game.evals[id] || [];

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
  $("analyzeAllBtn").disabled = !ready || busy && !batch;
  $("analyzeAllBtn").querySelector("span").textContent = batch ? "中止" : "全解析";
  $("analyzeAllBtn").setAttribute("aria-label", batch ? "中止" : "全解析");
  $("modelDownload").disabled = loading || !session?.engineReady;
  const showDownload = !engine && !loading && Boolean(session?.engineReady);
  if ($("engineSetup").hidden === showDownload) {
    $("engineSetup").hidden = !showDownload;
    board?.layout();
  }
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
    else renderGraph();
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
  const sfen = node().sfen, side = position().currentPlayer;
  const [best] = lines;
  const score = best ? scoreText(best, sfen) : "—";
  const value = best ? best.value * (side === "sente" ? 1 : -1) : 0;
  const gote = value < 0;
  const advantage = Math.abs(value);
  const verdict = best?.type === "mate" ? (gote ? "後手勝ち" : "先手勝ち") :
    advantage < 150 ? "互角" : (gote ? "後手" : "先手") + (advantage >= 2000 ? "勝勢" : advantage >= 800 ? "優勢" : "有利");
  const percent = best?.type === "mate" ? (gote ? 0 : 100) : Math.round(100 / (1 + Math.exp(-value / 650)));
  $("evalScore").textContent = $("miniScore").textContent = score;
  $("evalScore").classList.toggle("minus", gote);
  $("miniScore").classList.toggle("minus", gote);
  $("evalVerdict").textContent = best ? verdict : "解析停止中";
  $("evalVerdict").dataset.side = best && (best.type === "mate" || advantage >= 150) ? (gote ? "gote" : "sente") : "";
  $("miniVerdict").textContent = best ? verdict : "";
  $("wrSente").textContent = percent + "%";
  $("wrGote").textContent = (100 - percent) + "%";
  $("wrFill").style.width = percent + "%";
  $("evalMeta").textContent = best ? `深さ ${best.depth}` : "";
  $("miniDepth").textContent = best?.depth ?? "";
  $("miniBest").textContent = best && best.pv.length ? kifPv(best.pv.slice(0, 1), sfen, moveTarget(node().move))[0]?.text ?? "" : "";
  $("pvHead").hidden = !lines.length;
  $("pvList").replaceChildren(...lines.map(line => {
    const item = element("li", "pv");
    const [first, ...rest] = kifPv(line.pv.slice(0, 7), sfen, moveTarget(node().move)).map(move => move.text);
    const text = scoreText(line, sfen);
    const moves = element("span", "pv-moves");
    moves.append(element("b", "", first ?? ""), element("span", "pv-continuation", rest.join(" ")));
    const depth = element("span", "pv-metrics");
    depth.append(element("span", "pv-depth", line.depth));
    const playButton = button("", () => play(line.pv[0]));
    playButton.className = "pv-play";
    playButton.setAttribute("aria-label", first ? `${first}を指す` : "候補手を指す");
    playButton.append(icon("play"));
    item.append(element("span", "pv-idx", line.index), element("span", "pv-score " + (/^[-△]/.test(text) ? "minus" : "plus"), text),
      moves, depth, playButton);
    return item;
  }));
  board.setOverlay(overlaySpecs(lines));
  renderGraph();
}

function renderGraph() {
  const canvas = $("evalGraph"), ratio = window.devicePixelRatio || 1;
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
  const theme = getComputedStyle(document.documentElement);
  ctx.font = "11px sans-serif";
  for (const value of [3000, 1500, 0, -1500, -3000]) {
    ctx.fillStyle = theme.getPropertyValue("--muted");
    ctx.fillText(value > 0 ? "+" + value : String(value), 2, y(value) + 4);
    ctx.strokeStyle = "#48605a";
    ctx.beginPath(); ctx.moveTo(plot.left, y(value)); ctx.lineTo(plot.right, y(value)); ctx.stroke();
  }
  ctx.strokeStyle = theme.getPropertyValue("--accent");
  ctx.lineWidth = 2;
  let previous = false;
  ctx.beginPath();
  path.forEach((id, index) => {
    const data = linesFor(id)[0];
    if (!data) { previous = false; return; }
    const sign = game.nodes[id].sfen.split(" ", 2)[1] === "b" ? 1 : -1;
    const value = data.type === "mate" ? Math.sign(data.value) * 3000 : data.value;
    const py = y(sign * value);
    if (previous) ctx.lineTo(x(index), py);
    else { ctx.moveTo(x(index) - 1, py); ctx.lineTo(x(index), py); }
    previous = true;
  });
  ctx.stroke();
  path.forEach((id, index) => {
    if (game.nodes[id].children.length < 2) return;
    ctx.fillStyle = theme.getPropertyValue("--accent");
    ctx.fillText("⑂", x(index) - 5, plot.bottom - 5);
  });
  ctx.strokeStyle = theme.getPropertyValue("--accent");
  ctx.lineWidth = 1;
  ctx.beginPath();
  const current = x(path.indexOf(game.current));
  ctx.moveTo(current, plot.top); ctx.lineTo(current, plot.bottom); ctx.stroke();
}

function render() {
  const path = currentLine(game);
  const current = path.indexOf(game.current);
  $("titleLabel").textContent = game.title;
  $("commentInput").value = node().comment;
  $("plySlider").max = path.length - 1;
  $("plySlider").value = current;
  $("plyNow").textContent = current;
  $("plyMax").textContent = path.length - 1;
  $("kifuSub").textContent = `${path.length - 1}手`;
  $("turnChip").textContent = position().currentPlayer === "sente" ? "▲先手番" : "△後手番";
  $("btnStart").disabled = $("btnPrev").disabled = current === 0;
  $("btnEnd").disabled = $("btnNext").disabled = current === path.length - 1;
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
  if (!sessionActive() || id === "root" || !window.confirm("この指し手と、その先の変化を削除しますか？")) return;
  const parent = game.nodes[game.nodes[id].parent];
  parent.children = parent.children.filter(child => child !== id);
  if (game.preferred[parent.id] === id) delete game.preferred[parent.id];
  const pending = [id];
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
      await engine.search(positionCommand(data, id), Number($("multipvSel").value), analyzingAll ? batchSeconds * 1000 : 3000, info => {
        if (target !== generation) return;
        scores.set(info.index, info);
        data.evals[id] = [...scores.values()].sort((a, b) => a.index - b.index);
        markWorkspace();
        renderSearchUpdates(id);
      });
    }
    if (target === generation) {
      $("engineStatus").textContent = analyzingAll ? "全解析が完了しました。" :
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
    if (!files) {
      $("engineStatus").textContent = "GitHubから評価関数を取得しています…";
      files = await downloadModel();
      await store.saveModel(MODEL, files);
    }
    const singleThread = !window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined";
    if (singleThread && !session.singleThreadReady) throw new Error("評価関数は保存済みです。このブラウザ用のエンジンを利用できません。");
    $("engineStatus").textContent = "エンジンを準備しています…";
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
    $("engineStatus").textContent = "つようら王11micro";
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
  function setDrawer(open) {
    document.body.classList.toggle("kifu-open", open);
    $("kifuBackdrop").hidden = !open;
    $("kifuDrawerBtn").setAttribute("aria-expanded", String(open));
  }
  $("kifuDrawerBtn").onclick = () => setDrawer(!document.body.classList.contains("kifu-open"));
  $("kifuDrawerClose").onclick = $("kifuBackdrop").onclick = () => setDrawer(false);
  $("titleEditBtn").onclick = () => {
    $("title").value = game.title;
    $("titleDialog").returnValue = "";
    $("titleDialog").showModal();
    $("title").select();
  };
  $("titleDialog").onclose = () => {
    if ($("titleDialog").returnValue !== "apply") return;
    game.title = $("title").value;
    $("titleLabel").textContent = game.title;
    scheduleCache();
  };
  const dialogs = createDialogs({ dialogHost: $("dialogHost") }, element);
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
    const item = event.target.closest("[data-act]");
    if (item) runMenuAction(item.dataset.act);
  };
  window.addEventListener("resize", () => setMenuLoad(false));
  $("settingsBtn").onclick = () => dialogs.showDialog($("dlgSettings"));
  $("licenseBtn").onclick = () => { location.href = "/license"; };
  $("engineSettingsBtn").onclick = () => $("modelDialog").showModal();
  wireShareDialog({
    els: Object.fromEntries(["shareBtn", "dlgShare", "shareImg", "shareStatus", "shareText", "shareNative", "shareCopy",
      "shareNote", "shareSave", "shareX", "shareBsky"].map(id => [id, $(id)])),
    getPayload: () => sessionActive() ? { title: game.title,
      eval: linesFor(game.current)[0] ? scoreText(linesFor(game.current)[0], node().sfen) : "" } : null,
    renderImage: () => board.captureImage(),
    showDialog: dialogs.showDialog,
    toast: (_, message) => toast(message),
  });
  $("batchSeconds").value = batchSeconds;
  $("batchSeconds").onchange = () => {
    batchSeconds = Math.min(120, Math.max(.5, Number($("batchSeconds").value) || 3));
    $("batchSeconds").value = batchSeconds;
    try { localStorage.setItem("shogi-wasm-batch-seconds", String(batchSeconds)); } catch {}
  };
  function openLoadMenu(open) {
    $("loadPop").hidden = !open;
    $("loadBtn").setAttribute("aria-expanded", String(open));
  }
  $("loadBtn").onclick = () => openLoadMenu($("loadPop").hidden);
  document.addEventListener("pointerdown", event => {
    if (!$("loadMenu").contains(event.target)) openLoadMenu(false);
  });
  function importDialog(file) {
    openLoadMenu(false);
    $("importError").textContent = "";
    $("importDialog").showModal();
    if (file) $("importFile").click();
    else $("importText").focus();
  }
  $("importBtn").onclick = () => importDialog(true);
  $("pasteBtn").onclick = async () => {
    importDialog(false);
    try {
      const text = await navigator.clipboard.readText();
      if (text && $("importDialog").open && !$("importText").value) $("importText").value = text;
    } catch {}
  };
  $("btnStart").onclick = () => jump("root");
  $("btnPrev").onclick = () => byPly(-1);
  $("btnNext").onclick = () => byPly(1);
  $("btnEnd").onclick = () => jump(currentLine(game).at(-1));
  $("flipBtn").onclick = () => { flipped = !flipped; board.flip(); scheduleCache(); };
  $("plySlider").oninput = event => jump(currentLine(game)[Number(event.target.value)]);
  $("evalGraph").onclick = event => {
    const path = currentLine(game);
    const x = Math.max(0, Math.min(1, (event.offsetX - 39) / Math.max(1, $("evalGraph").clientWidth - 47)));
    jump(path[Math.round(x * (path.length - 1))]);
  };
  $("commentInput").oninput = event => { node().comment = event.target.value; scheduleCache(); };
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
  $("openBtn").onclick = () => library().catch(error => toast(error.message));
  $("loadOpenItem").onclick = () => { openLoadMenu(false); $("openBtn").click(); };
  $("kifuCopyBtn").onclick = async () => {
    try {
      await navigator.clipboard.writeText(exportGame(game));
      toast(game.start === DEFAULT_START_SFEN ? "KIFをコピーしました。" : "USIをコピーしました。");
    } catch { toast("棋譜をコピーできませんでした。"); }
  };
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
  $("exportBtn").onclick = () => {
    if (!sessionActive()) return;
    const url = URL.createObjectURL(new Blob([exportGame(game)], { type: "text/plain;charset=utf-8" }));
    download(url, (game.title.replace(/[\\/:*?"<>|]/g, "_").trim() || "棋譜") +
      (game.start === DEFAULT_START_SFEN ? ".kif" : ".usi"));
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
  };
  showMultiPv();
  $("analyzeAllBtn").onclick = () => {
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
    if (event.target.matches("textarea,input,select,button") || (document.querySelector("dialog[open]") || dialogs.isDialogOpen())) return;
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
  window.addEventListener("blur", background);
  window.addEventListener("pagehide", background);
  window.addEventListener("online", syncWorkspace);
  new ResizeObserver(renderGraph).observe($("evalGraph"));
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
  workspace = await openWorkspace(records, store, session.account, toast);
  let restored = workspace.state;
  if (!restored) {
    const [recent] = await records.list();
    if (recent) restored = await records.get(recent.id);
  }
  game = restored?.game || newGame();
  revision = restored?.revision ?? null;
  flipped = restored?.flipped ?? false;
  $("multipvSel").value = restored?.multipv ?? 1;
  try { batchSeconds = Math.min(120, Math.max(.5, Number(localStorage.getItem("shogi-wasm-batch-seconds")) || 3)); } catch {}
  board = createBoard(position, play, choosePromotion);
  if (flipped) board.flip();
  wire();
  await displaySettings(board, value => { options = value; render(); });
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
  else {
    $("modelDownload").disabled = true;
    $("engineStatus").textContent = "ブラウザの保存領域を利用できません。";
  }
}

main().catch(error => toast(error.message));
