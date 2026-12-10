import { createBoard } from "./board.js?v=shared-view-controls";
import { fmtNum, scoreText, senteScore, verdict } from "./analysis-display.js?v=shared-view-controls";
import { appendMove, exportGame, newGame } from "./game.js";
import { createDialogs } from "./dialogs.js";
import { createEvalGraph } from "./eval-graph.js?v=batch-lock";
import { displaySettings } from "./display-settings.js?v=account-preferences";
import { copyKifu } from "./kifu-copy.js";
import { renderPositionNavigation, wireKifuDrawer, wirePositionNavigation } from "./position-navigation.js?v=shared-view-controls";
import { kifMove, moveTarget } from "./shogi.js";
import { parseSfen } from "./vendor/sfen.js";

const $ = id => document.getElementById(id);

function loadReplay(shared) {
  if (shared.replay) {
    const { start, moves, ply } = shared.replay;
    const game = newGame(undefined, start);
    const recorded = [game.current];
    try {
      for (const move of moves) {
        appendMove(game, move);
        recorded.push(game.current);
      }
      if (game.nodes[recorded[ply]].sfen === shared.sfen) return { game, recorded, ply, hasReplay: true };
    } catch {
      // Retain the saved position if its continuation cannot be replayed.
    }
  }
  return { game: newGame(undefined, shared.sfen), recorded: ["root"], ply: 0, hasReplay: false };
}

async function start() {
  const shared = JSON.parse($("sharedData").textContent);
  const { game, recorded, ply: sharedPly, hasReplay } = loadReplay(shared);
  const evals = hasReplay ? shared.replay.evals || {} : {};
  const hasAnalysis = Object.values(evals).some(lines => lines.length);
  const recordedPly = new Map(recorded.map((id, index) => [id, index]));
  const linesFor = id => evals[recordedPly.get(id)] || [];
  const side = $("sharedSide");
  side.hidden = !hasReplay;
  $("kifuDrawerBtn").hidden = !hasReplay;
  $("kifuDrawerBtn").setAttribute("aria-controls", "kifuCard");
  const phone = matchMedia("(max-width: 900px)");
  const setDrawer = wireKifuDrawer({
    modalBackground: document.querySelectorAll(".topbar, #boardArea, .shared-footer"),
  });
  phone.addEventListener("change", () => setDrawer(false));

  const toggle = $("sharedShowAnalysis");
  toggle.checked = false;
  $("sharedAnalysisToggle").hidden = !hasAnalysis && !shared.evaluation;
  const kifu = hasReplay ? exportGame(game) : "";
  const copy = $("kifuCopyBtn");
  copy.hidden = !hasReplay;
  let toastTimer;
  copy.onclick = () => copyKifu(kifu, game.start, message => {
    const toast = $("toast");
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4300);
  });
  if (!hasReplay) {
    $("sharedReplayNotice").hidden = false;
    $("sharedReplayNotice").textContent = shared.replay
      ? "棋譜を読み込めませんでした。駒を動かしてこの局面を検討できます。"
      : "このリンクには共有局面だけが保存されています。棋譜を最初から再生するには、共有元でリンクを作り直してください。";
  }
  let line = recorded;
  let ply = sharedPly;
  let options = {};
  let activeRow;
  game.current = line[ply];
  const node = () => game.nodes[game.current];
  const position = () => parseSfen(node().sfen);
  const board = createBoard(position, play, () => {
    const dialog = $("sharedPromotion");
    dialog.returnValue = "cancel";
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
  }, { shared: true });
  function play(move) {
    try {
      appendMove(game, move);
      if (game.current !== line[ply + 1]) line = [...line.slice(0, ply + 1), game.current];
      ply++;
      render();
    } catch (error) {
      $("sharedStatus").textContent = error.message;
      $("sharedStatus").hidden = false;
      board.layout();
    }
  }
  let flipped = false;
  function flip() {
    flipped = !flipped;
    board.flip();
    $("flipBtn").classList.toggle("on", flipped);
    $("flipBtn").setAttribute("aria-pressed", String(flipped));
  }
  if (shared.flipped) flip();

  const moves = document.createDocumentFragment();
  const rows = recorded.map((id, index) => {
    const row = document.createElement("li");
    row.className = index ? "mv" : "mv root";
    const button = document.createElement("button");
    button.className = "mv-go";
    button.type = "button";
    const number = document.createElement("span");
    number.className = "mv-no";
    number.textContent = index || "";
    const label = document.createElement("span");
    label.className = "mv-text";
    label.textContent = moveLabel(game.nodes[id]);
    const best = linesFor(id)[0];
    const evaluation = document.createElement("span");
    evaluation.className = "mv-eval shared-kifu-eval";
    if (best) {
      const sfen = game.nodes[id].sfen;
      evaluation.textContent = scoreText(best, sfen);
      evaluation.classList.add(senteScore(best, sfen) < 0 ? "minus" : "plus");
    }
    button.append(number, label, evaluation);
    button.onclick = () => { seekRecorded(index); setDrawer(false); };
    row.append(button);
    moves.append(row);
    return row;
  });
  $("moveList").append(moves);
  $("kifuSub").textContent = `${recorded.length - 1}手`;
  function moveLabel(item) {
    const parent = game.nodes[item.parent];
    return parent ? kifMove(parent.sfen, item.move, moveTarget(parent.move)) : "開始局面";
  }

  $("kifuDrawerBtn").addEventListener("click", () => {
    if (document.body.classList.contains("kifu-open")) activeRow?.scrollIntoView({ block: "nearest", container: "nearest" });
  });

  const graphCard = $("graphCard");
  graphCard.hidden = true;
  const graph = createEvalGraph($("evalGraph"), {
    current: () => game.current,
    path: () => recorded,
    evaluation: id => senteScore(linesFor(id)[0], game.nodes[id].sfen),
    branchCount: () => 0,
    jump: id => seekRecorded(recordedPly.get(id)),
    canSeek: () => !phone.matches && toggle.checked,
  });
  toggle.addEventListener("change", render);

  function render() {
    const atShared = game.current === recorded[sharedPly];
    const currentPlayer = position().currentPlayer;
    board.update(atShared ? shared.lastMove : node().move);
    const next = line[ply + 1];
    const lines = linesFor(game.current);
    const specs = [];
    if (toggle.checked) lines.forEach((entry, index) => {
      const [move] = entry.pv;
      if (!move) return;
      const text = scoreText(entry, node().sfen);
      specs.push([move, index ? "best sub" : "best", index ? .6 : 1,
        options.showLabels ? (index ? `候補${index + 1}` : "候補手") : "",
        { text, cls: senteScore(entry, node().sfen) < 0 ? "minus" : "plus", promo: move.endsWith("+") ? "成" : "" }]);
    });
    if (toggle.checked && options.showNext && next && !specs.some(spec => spec[0] === game.nodes[next].move)) {
      specs.push([game.nodes[next].move, "next", 1, options.showLabels ? "指し手" : ""]);
    }
    board.setOverlay(specs);
    const [best] = lines;
    const snapshot = atShared && !best ? shared.evaluation : "";
    const summary = $("sharedBest");
    const hideSummary = !toggle.checked || (!best && !snapshot);
    const needsLayout = summary.hidden !== hideSummary || !$("sharedStatus").hidden;
    summary.hidden = hideSummary;
    summary.toggleAttribute("data-snapshot", Boolean(snapshot));
    if (!summary.hidden) {
      const sfen = node().sfen;
      const value = senteScore(best, sfen);
      $("sharedScore").textContent = best ? scoreText(best, sfen) : snapshot;
      $("sharedScore").classList.toggle("minus", value < 0);
      $("sharedVerdict").textContent = best ? verdict(value) : "";
      $("sharedVerdict").dataset.side = Math.abs(value) < 150 ? "even" : value > 0 ? "sente" : "gote";
      $("sharedDepth").textContent = best?.depth ? `深さ ${best.depth}/${best.seldepth || "-"}` : "";
      $("sharedNodes").textContent = best?.nodes ? `${fmtNum(best.nodes)} nodes` : "";
    }
    graphCard.hidden = !toggle.checked || !hasAnalysis;
    side.toggleAttribute("data-show-evaluation", toggle.checked && hasAnalysis);
    if (!graphCard.hidden) graph.render();
    renderPositionNavigation(ply, line.length - 1, currentPlayer);
    document.querySelector(".ply-display").hidden = !hasReplay && line.length === 1;
    const onRecord = game.current === recorded[ply];
    $("sharedTitle").textContent = atShared ? shared.title || "共有局面" :
      onRecord ? (ply ? `${ply}手目 ${moveLabel(node())}` : "開始局面") : "検討中の局面";
    $("sharedReset").disabled = atShared && line === recorded;
    $("btnStart").disabled = !ply && line === recorded;
    $("btnPrev").disabled = !ply;
    $("btnEnd").disabled = $("btnNext").disabled = ply === line.length - 1;
    $("plySlider").disabled = line.length === 1;
    $("sharedStatus").hidden = true;
    activeRow?.classList.remove("cur");
    activeRow?.firstElementChild.removeAttribute("aria-current");
    activeRow = onRecord ? rows[ply] : null;
    activeRow?.classList.add("cur");
    activeRow?.firstElementChild.setAttribute("aria-current", "step");
    if (!phone.matches) activeRow?.scrollIntoView({ block: "nearest", container: "nearest" });
    if (needsLayout) board.layout();
  }

  function seek(index) {
    if (!line[index]) return;
    ply = index;
    game.current = line[ply];
    render();
  }

  function seekRecorded(index) {
    line = recorded;
    seek(index);
  }

  const dialogs = createDialogs({ dialogHost: $("dialogHost") });
  $("optBestMove").closest("label").hidden = true;
  await displaySettings(board, { showNext: false, ...shared.theme }, current => { options = current; render(); }, () => {});
  $("settingsBtn").disabled = false;
  $("settingsBtn").onclick = () => dialogs.showDialog($("dlgSettings"));
  wirePositionNavigation({ start: () => seekRecorded(0), previous: () => seek(ply - 1), next: () => seek(ply + 1),
    end: () => seek(line.length - 1), seek, flip });
  $("sharedReset").onclick = () => seekRecorded(sharedPly);
  document.querySelector(".navbar").inert = false;
  toggle.disabled = false;
  document.addEventListener("keydown", event => {
    if ($("sharedPromotion").open || event.altKey || event.ctrlKey || event.metaKey) return;
    if (document.body.classList.contains("kifu-open")) {
      if (event.key === "Escape") setDrawer(false);
      return;
    }
    if (dialogs.isDialogOpen()) {
      if (event.key === "Escape") {
        dialogs.closeDialog(null);
        $("settingsBtn").focus();
      }
      return;
    }
    if (event.target.matches("input,button,select,textarea")) return;
    const controls = { Home: "btnStart", End: "btnEnd", ArrowLeft: "btnPrev", ArrowRight: "btnNext", f: "flipBtn" };
    if (!Object.hasOwn(controls, event.key)) return;
    event.preventDefault();
    $(controls[event.key]).click();
  });
}
start().catch(() => {
  $("sharedStatus").textContent = "共有局面を読み込めませんでした。";
  $("sharedStatus").hidden = false;
});
