import { DEFAULT_START_SFEN, parseSfen } from "./vendor/sfen.js";
import { parseUsi } from "./vendor/usi.js";
import { canPromote, kifMove, legalDrops, legalMovesFrom, moveTarget, mustPromote, sfenAfterMove } from "./shogi.js";

export function newGame(title = "無題の棋譜", sfen = DEFAULT_START_SFEN) {
  const root = { id: "root", parent: null, sfen, move: null, children: [], comment: "" };
  return { id: crypto.randomUUID(), title, start: sfen, nodes: { root }, current: "root", preferred: {}, evals: {} };
}

export function appendMove(game, usi) {
  const parent = game.nodes[game.current];
  const mv = parseUsi(usi);
  const position = parseSfen(parent.sfen);
  if (!mv.ok || !position) throw new Error("指し手または局面を読み込めません。");
  const piece = mv.isDrop ? null : position.board[mv.fromRow]?.[mv.fromCol];
  let destinations = [];
  if (mv.isDrop && position.capturedPieces[position.currentPlayer][mv.pieceType] > 0) {
    destinations = legalDrops(position.board, mv.pieceType, position.currentPlayer);
  } else if (piece?.owner === position.currentPlayer &&
    (mv.promote ? canPromote(piece, mv.fromRow, mv.toRow) : !mustPromote(piece, mv.toRow))) {
    destinations = legalMovesFrom(position.board, mv.fromRow, mv.fromCol, piece);
  }
  if (!destinations.some(({ row, col }) => row === mv.toRow && col === mv.toCol)) {
    throw new Error(`合法手として読み込めません (${usi})。`);
  }
  let child = parent.children.find(id => game.nodes[id].move === usi);
  if (!child) {
    child = crypto.randomUUID();
    game.nodes[child] = { id: child, parent: parent.id, sfen: sfenAfterMove(parent.sfen, usi),
      move: usi, children: [], comment: "" };
    parent.children.push(child);
  }
  game.preferred[parent.id] = child;
  game.current = child;
}

export function currentLine(game, preferred = game.preferred) {
  const path = ["root"];
  let node = game.nodes.root;
  while (node.children.length) {
    node = game.nodes[preferred[node.id] || node.children[0]];
    path.push(node.id);
  }
  return path;
}

export function positionCommand(game, id) {
  const moves = [];
  let node = game.nodes[id];
  while (node.parent) {
    moves.push(node.move);
    node = game.nodes[node.parent];
  }
  return "position sfen " + game.start + (moves.length ? " moves " + moves.reverse().join(" ") : "");
}

export function exportGame(game) {
  if (game.start !== DEFAULT_START_SFEN) return positionCommand(game, currentLine(game).at(-1)) + "\n";
  const lines = ["#KIF version=2.0 encoding=UTF-8", `表題：${game.title.replace(/[\r\n]/g, " ")}`, "手合割：平手",
    "手数----指手---------消費時間--"];
  function comments(node) {
    if (node.comment) lines.push(...node.comment.split(/\r?\n/).map(line => "*" + line));
  }
  comments(game.nodes.root);
  const variations = [];
  function lineFrom(first, ply) {
    for (let id = first; id; ply++) {
      const node = game.nodes[id];
      const parent = game.nodes[node.parent];
      lines.push(`${String(ply).padStart(4)} ${kifMove(parent.sfen, node.move, moveTarget(parent.move)).slice(1)}`);
      comments(node);
      const main = game.preferred[id] || node.children[0];
      variations.push(...node.children.filter(child => child !== main).map(child => [child, ply + 1]));
      id = main;
    }
  }
  const root = game.nodes.root;
  const first = game.preferred.root || root.children[0];
  variations.push(...root.children.filter(id => id !== first).map(id => [id, 1]));
  lineFrom(first, 1);
  for (const [id, ply] of variations) {
    lines.push("", `変化：${ply}手`);
    lineFrom(id, ply);
  }
  return lines.join("\n") + "\n";
}
