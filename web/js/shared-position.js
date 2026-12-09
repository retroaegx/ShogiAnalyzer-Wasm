import { createBoard } from "./board.js?v=share-replay";
import { appendMove, exportGame, newGame } from "./game.js";
import { createDialogs } from "./dialogs.js";
import { displaySettings } from "./display-settings.js?v=account-preferences";
import { copyKifu } from "./kifu-copy.js";
import { renderPositionNavigation, wireKifuDrawer, wirePositionNavigation } from "./position-navigation.js";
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
    document.body.setAttribute("data-replay-missing", "");
    $("sharedReplayNotice").hidden = false;
    $("sharedReplayNotice").textContent = shared.replay
      ? "棋譜を読み込めませんでした。駒を動かしてこの局面を検討できます。"
      : "このリンクには共有局面だけが保存されています。棋譜を最初から再生するには、共有元でリンクを作り直してください。";
  }
  let line = recorded;
  let ply = sharedPly;
  let selectedRow;
  let options = {};
  game.current = line[ply];
  const node = () => game.nodes[game.current];
  const position = () => parseSfen(node().sfen);
  const setDrawer = wireKifuDrawer();
  const board = createBoard(position, move => {
    try {
      appendMove(game, move);
      if (game.current !== line[ply + 1]) line = [...line.slice(0, ply + 1), game.current];
      ply++;
      render();
    } catch (error) {
      $("sharedStatus").textContent = error.message;
    }
  }, () => {
    const dialog = $("sharedPromotion");
    dialog.returnValue = "cancel";
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
  }, { shared: true });
  let flipped = false;
  function flip() {
    flipped = !flipped;
    board.flip();
    $("flipBtn").classList.toggle("on", flipped);
    $("flipBtn").setAttribute("aria-pressed", String(flipped));
  }
  if (shared.flipped) flip();

  const rootLabel = hasReplay ? "開始局面" : "共有局面";
  const moves = document.createDocumentFragment();
  const rows = recorded.map((id, index) => {
    const item = game.nodes[id];
    const parent = game.nodes[item.parent];
    const row = document.createElement("li");
    row.className = index ? "mv" : "mv root";
    const button = document.createElement("button");
    button.className = "mv-go";
    button.type = "button";
    button.onclick = () => { seekRecorded(index); setDrawer(false); };
    const number = document.createElement("span");
    number.className = "mv-no";
    number.textContent = index || "";
    const label = document.createElement("span");
    label.className = "mv-text";
    label.textContent = parent ? kifMove(parent.sfen, item.move, moveTarget(parent.move)) : rootLabel;
    button.append(number, label);
    row.append(button);
    moves.append(row);
    return row;
  });
  $("moveList").append(moves);
  $("kifuSub").textContent = hasReplay ? `${recorded.length - 1}手` : "共有局面のみ";

  function render() {
    const atShared = game.current === recorded[sharedPly];
    const currentPlayer = position().currentPlayer;
    board.update(atShared ? shared.lastMove : node().move);
    const next = line[ply + 1];
    board.setOverlay(options.showNext && next ? [[game.nodes[next].move, "next", 1, options.showLabels ? "指し手" : ""]] : []);
    renderPositionNavigation(ply, line.length - 1, currentPlayer);
    document.querySelector(".ply-display").hidden = !hasReplay && line.length === 1;
    const onRecord = game.current === recorded[ply];
    $("sharedTitle").textContent = atShared ? shared.title || "共有局面" :
      onRecord ? (ply ? `${ply}手目 ${rows[ply].querySelector(".mv-text").textContent}` : "開始局面") : "検討中の局面";
    $("sharedReset").disabled = atShared && line === recorded;
    $("btnStart").disabled = !ply && line === recorded;
    $("btnPrev").disabled = !ply;
    $("btnEnd").disabled = $("btnNext").disabled = ply === line.length - 1;
    $("plySlider").disabled = line.length === 1;
    const turn = `${currentPlayer === "sente" ? "先手" : "後手"}の手番`;
    $("sharedStatus").textContent = atShared && shared.evaluation ? `${turn}　${shared.evaluation}` : turn;
    selectedRow?.classList.remove("cur");
    selectedRow?.firstElementChild.removeAttribute("aria-current");
    selectedRow = onRecord ? rows[ply] : null;
    selectedRow?.classList.add("cur");
    selectedRow?.firstElementChild.setAttribute("aria-current", "step");
    const list = $("moveList");
    if (selectedRow && list.clientHeight) {
      const top = selectedRow.offsetTop;
      const bottom = top + selectedRow.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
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
  await displaySettings(board, { showNext: false, ...shared.theme }, current => { options = current; render(); }, () => {});
  $("settingsBtn").disabled = false;
  $("settingsBtn").onclick = () => dialogs.showDialog($("dlgSettings"));
  wirePositionNavigation({ start: () => seekRecorded(0), previous: () => seek(ply - 1), next: () => seek(ply + 1),
    end: () => seek(line.length - 1), seek, flip });
  $("sharedReset").onclick = () => seekRecorded(sharedPly);
  document.addEventListener("keydown", event => {
    if ($("sharedPromotion").open || event.altKey || event.ctrlKey || event.metaKey) return;
    if (dialogs.isDialogOpen()) {
      if (event.key === "Escape") {
        dialogs.closeDialog(null);
        $("settingsBtn").focus();
      }
      return;
    }
    if (event.key === "Escape") setDrawer(false);
    if (event.target.matches("input,button,select,textarea")) return;
    const controls = { Home: "btnStart", End: "btnEnd", ArrowLeft: "btnPrev", ArrowRight: "btnNext", f: "flipBtn" };
    if (!Object.hasOwn(controls, event.key)) return;
    event.preventDefault();
    $(controls[event.key]).click();
  });
}
start().catch(() => { $("sharedStatus").textContent = "共有局面を読み込めませんでした。"; });
