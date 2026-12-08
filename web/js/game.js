import { DEFAULT_START_SFEN, parseSfen } from "./vendor/sfen.js";
import { buildUsiDrop, buildUsiMove, parseUsi } from "./vendor/usi.js";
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

function checkedSfen(sfen) {
  const fields = sfen.split(/\s+/);
  const position = parseSfen(sfen);
  if (fields.length !== 4 || !position || !/^[bw]$/.test(fields[1]) ||
      !/^(?:-|(?:[1-9]\d{0,2})?[RBGSNLPrbgsnlp](?:(?:[1-9]\d{0,2})?[RBGSNLPrbgsnlp])*)$/.test(fields[2]) ||
      !/^[1-9]\d{0,5}$/.test(fields[3])) {
    throw new Error("SFENを読み込めません。");
  }
  const limits = { king: 2, rook: 2, bishop: 2, gold: 4, silver: 4, knight: 4, lance: 4, pawn: 18 };
  const count = {};
  const kings = { sente: 0, gote: 0 };
  for (const piece of position.board.flat().filter(Boolean)) {
    const type = piece.piece === "horse" ? "bishop" : piece.piece === "dragon" ? "rook" :
      piece.piece.replace("promoted_", "");
    count[type] = (count[type] || 0) + 1;
    if (type === "king") kings[piece.owner]++;
  }
  for (const hands of Object.values(position.capturedPieces)) {
    for (const [type, value] of Object.entries(hands)) count[type] = (count[type] || 0) + value;
  }
  if (Object.values(kings).some(value => value > 1) ||
      Object.entries(count).some(([type, value]) => value > limits[type])) {
    throw new Error("SFENに将棋の駒の上限を超える枚数が含まれています。");
  }
  return fields.join(" ");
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

const PIECES = { 歩:"pawn", 香:"lance", 桂:"knight", 銀:"silver", 金:"gold", 角:"bishop", 飛:"rook" };
const FULL = "０１２３４５６７８９";
const KANJI = "〇一二三四五六七八九";
const digit = c => FULL.includes(c) ? FULL.indexOf(c) : KANJI.includes(c) ? KANJI.indexOf(c) : Number(c);

function parseKifMove(body, preceding) {
  const match = body.match(/^(同|[１-９1-9][一二三四五六七八九１-９1-9])\s*(.*)$/);
  if (!match) throw new Error("棋譜の指し手を認識できません。");
  const [, square, notation] = match;
  const to = square === "同" ? moveTarget(preceding) : { row: digit(square[1]) - 1, col: 9 - digit(square[0]) };
  if (!to) throw new Error("棋譜の「同」の移動先がありません。");
  if (/打/.test(notation)) return buildUsiDrop({ pieceType: PIECES[notation[0]], toRow: to.row, toCol: to.col });
  const from = notation.match(/\(([1-9])([1-9])\)/);
  if (!from) throw new Error("移動元座標のあるKIF、またはUSI形式を指定してください。");
  return buildUsiMove({ fromRow: Number(from[2]) - 1, fromCol: 9 - Number(from[1]), toRow: to.row,
    toCol: to.col, promote: /(?<!不)成\(/.test(notation) });
}

export function importGame(text) {
  text = text.replace(/^\uFEFF/, "").trim();
  if (!text) throw new Error("棋譜を入力してください。");
  if (text.length > 2000000) throw new Error("棋譜は2MB以下のテキストを指定してください。");
  if (!text.includes("手合割") && !/手数-+指手/.test(text)) {
    const raw = text.replace(/^position\s+/, "");
    const [head, tail] = raw.split(/\s+moves\s+/, 2);
    const sfen = head.startsWith("sfen ") ? head.slice(5) : head.includes("/") ? head : DEFAULT_START_SFEN;
    const moves = tail ?? (head === "startpos" || head.includes("/") ? "" : head);
    const game = newGame("読み込んだ棋譜", checkedSfen(sfen));
    for (const move of moves.split(/\s+/).filter(Boolean)) appendMove(game, move);
    return game;
  }
  const lines = text.split(/\r?\n/);
  if (lines.some(line => /^\s*[|｜]/.test(line)) ||
      lines.some(line => /^手合割[：:]\s*(?!平手\s*$)\S/.test(line))) {
    throw new Error("盤面図・駒落ちの棋譜は、SFENとUSIの形式で読み込んでください。");
  }
  const title = lines.find(line => /^(表題|棋戦|タイトル)[：:]/.test(line))?.split(/[：:]/).slice(1).join("：").slice(0, 200);
  const game = newGame(title || "読み込んだ棋譜");
  let branchLine = ["root"];
  const main = branchLine;
  let variation = false;
  for (const line of lines) {
    const branch = line.match(/^変化[：:]\s*(\d+)手/);
    if (branch) {
      const before = Number(branch[1]) - 1;
      game.current = branchLine[before] || main[before];
      if (!game.current) throw new Error("KIFの変化開始手数が不正です。");
      branchLine = (branchLine[before] ? branchLine : main).slice(0, before + 1);
      variation = true;
      continue;
    }
    if (line.startsWith("*")) {
      const node = game.nodes[game.current];
      node.comment = [node.comment, line.slice(1)].filter(Boolean).join("\n");
      continue;
    }
    const row = line.match(/^\s*(\d+)\s+(\S.*)$/);
    if (!row || /^(投了|中断|千日手|持将棋|詰み|時間切れ|反則|切れ負け|入玉勝ち|勝ち宣言)/.test(row[2])) continue;
    try {
      appendMove(game, parseKifMove(row[2], game.nodes[game.current].move));
    } catch (error) {
      throw new Error(`${row[1]}手目: ${error.message}`);
    }
    branchLine.push(game.current);
  }
  game.preferred = Object.fromEntries(main.slice(1).map((id, i) => [main[i], id]));
  game.current = main.at(-1);
  return game;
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
