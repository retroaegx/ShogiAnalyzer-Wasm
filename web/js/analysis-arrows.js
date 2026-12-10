import { scoreText } from "./analysis-display.js";
import { canPromote } from "./shogi.js";
import { parseSfen } from "./vendor/sfen.js";
import { parseUsi } from "./vendor/usi.js";

export function analysisArrows({ sfen, nextMoves, preferred, candidates, showLabels }) {
  const specs = nextMoves.map(move => {
    const next = move === preferred;
    return [move, next ? "next" : "branch", next ? 1 : .7, showLabels ? (next ? "指し手" : "分岐") : "", null, false];
  });
  const next = specs.find(spec => spec[1] === "next");
  const seen = new Set();
  let position;
  candidates.forEach((line, index) => {
    const move = line.pv[0];
    if (!move || seen.has(move)) return;
    seen.add(move);
    const duplicate = next?.[0] === move;
    const text = scoreText(line, sfen);
    const score = { text, cls: /^[-△]/.test(text) ? "minus" : "plus", promo: promotionMark(move, position ??= parseSfen(sfen)) };
    if (duplicate) {
      next[3] = "";
      next[5] = true;
    }
    specs.push([move, index === 0 ? "best" : "best sub", index === 0 || duplicate ? 1 : .6,
      showLabels ? (duplicate ? `指・候${seen.size}` : index === 0 ? "候補手" : `候補${seen.size}`) : "", score, duplicate]);
  });
  return specs;
}

function promotionMark(usi, position) {
  const move = parseUsi(usi);
  if (!move.ok || move.isDrop) return "";
  const piece = position.board[move.fromRow]?.[move.fromCol];
  if (!piece) return "";
  if (move.promote) return "成";
  return canPromote(piece, move.fromRow, move.toRow) ? "不成" : "";
}
