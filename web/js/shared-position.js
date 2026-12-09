import { createBoard } from "./board.js?v=shared-position";
import { appendMove, newGame } from "./game.js";
import { parseSfen } from "./vendor/sfen.js";
import { UI_THEMES } from "./theme_catalog.js";

const $ = id => document.getElementById(id);

async function start() {
  const shared = JSON.parse($("sharedData").textContent);
  const display = shared.theme;
  const theme = UI_THEMES.find(item => item.id === display.uiTheme) || UI_THEMES.find(item => item.id === "emerald");
  document.documentElement.dataset.theme = theme.id;
  $("sharedTitle").textContent = shared.title || "共有局面";
  $("sharedEvaluation").textContent = shared.evaluation;
  $("sharedEvaluation").hidden = !shared.evaluation;
  const game = newGame(undefined, shared.sfen);
  const node = () => game.nodes[game.current];
  const board = createBoard(() => parseSfen(node().sfen), move => {
    try {
      appendMove(game, move);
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
  const config = await fetch("/board-theme/config.json").then(response => {
    if (!response.ok) throw new Error();
    return response.json();
  });
  const boardTheme = config.background_sets.find(item => item.name === display.boardTheme) || config.background_sets[0];
  const pieceTheme = config.piece_sets.find(item => item.name === display.pieceTheme) || config.piece_sets[0];
  if (shared.flipped) board.flip();
  await board.theme(boardTheme, pieceTheme, { coords: display.coords, showLast: true, showLegal: true });

  function render() {
    const atStart = game.current === "root";
    board.update(atStart ? shared.lastMove : node().move);
    $("sharedEvaluation").hidden = !atStart || !shared.evaluation;
    $("sharedUndo").disabled = $("sharedReset").disabled = atStart;
    $("sharedStatus").textContent = `${parseSfen(node().sfen).currentPlayer === "sente" ? "先手" : "後手"}の手番`;
  }
  $("sharedUndo").onclick = () => {
    if (!node().parent) return;
    game.current = node().parent;
    render();
  };
  $("sharedReset").onclick = () => { game.current = "root"; render(); };
  $("sharedFlip").onclick = () => board.flip();
  render();
}
start().catch(() => { $("sharedStatus").textContent = "共有局面を読み込めませんでした。"; });
