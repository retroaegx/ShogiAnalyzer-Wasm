import { HAND_ORDER, PIECE_JA, canPromote, legalDrops, legalMovesFrom, moveTarget, mustPromote } from "./shogi.js";
import { buildUsiDrop, buildUsiMove } from "./vendor/usi.js";

const SVG = "http://www.w3.org/2000/svg";

export function createBoard(getPosition, chooseMove, choosePromotion) {
  const board = document.getElementById("board");
  const arrows = document.getElementById("arrows");
  const hands = [document.getElementById("handTop"), document.getElementById("handBottom")];
  const squares = Array.from({ length: 81 }, (_, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.onclick = () => tap(Math.floor(i / 9), i % 9);
    board.append(button);
    return button;
  });
  let selection;
  let flipped = false;
  let last;
  let lines = [];
  let choosing = false;

  function display(value) { return flipped ? 8 - value : value; }

  function pieceImage(type, rotate) {
    const image = new Image();
    image.src = `/board-theme/images/pieces/mokume/${type}.webp`;
    image.alt = "";
    if (rotate) image.style.transform = "rotate(180deg)";
    return image;
  }

  function tap(displayRow, displayCol) {
    if (choosing) return;
    const r = display(displayRow), c = display(displayCol);
    const p = getPosition(), piece = p.board[r][c];
    if (selection?.targets.some(to => to.row === r && to.col === c)) {
      const selected = selection;
      selection = null;
      if (selected.drop) chooseMove(buildUsiDrop({ pieceType: selected.drop, toRow: r, toCol: c }));
      else {
        const move = promote => buildUsiMove({ fromRow: selected.r, fromCol: selected.c, toRow: r, toCol: c, promote });
        const moving = p.board[selected.r][selected.c];
        if (mustPromote(moving, r)) chooseMove(move(true));
        else if (canPromote(moving, selected.r, r)) {
          choosing = true;
          choosePromotion().then(choice => {
            if (choice !== "cancel" && getPosition().sfen === p.sfen) chooseMove(move(choice === "yes"));
          }).finally(() => { choosing = false; });
        } else chooseMove(move(false));
      }
    } else {
      selection = piece?.owner === p.currentPlayer ? { r, c, targets: legalMovesFrom(p.board, r, c, piece) } : null;
    }
    render();
  }

  function drawArrows() {
    arrows.replaceChildren();
    for (let i = lines.length - 1; i >= 0; i--) {
      const move = moveTarget(lines[i].pv[0]);
      if (!move) continue;
      const end = { x: display(move.col) * 10 + 5, y: display(move.row) * 10 + 5 };
      const color = i === 0 ? "#72ffde" : i === 1 ? "#ffe298" : "#b9c8ff";
      const shape = document.createElementNS(SVG, "path");
      if (move.fromRow == null) {
        shape.setAttribute("d", `M ${end.x + 3.8} ${end.y} a 3.8 3.8 0 1 1 -7.6 0 a 3.8 3.8 0 1 1 7.6 0`);
      } else {
        const x = display(move.fromCol) * 10 + 5, y = display(move.fromRow) * 10 + 5;
        const angle = Math.atan2(end.y - y, end.x - x);
        const wing = (direction) => [end.x - 4 * Math.cos(angle + direction * .5), end.y - 4 * Math.sin(angle + direction * .5)];
        shape.setAttribute("d", `M ${x} ${y} L ${end.x} ${end.y} M ${wing(-1).join(" ")} L ${end.x} ${end.y} L ${wing(1).join(" ")}`);
      }
      shape.setAttribute("fill", "none");
      shape.setAttribute("stroke", color);
      shape.setAttribute("stroke-width", i === 0 ? "1.05" : ".8");
      shape.setAttribute("stroke-linecap", "round");
      shape.setAttribute("stroke-linejoin", "round");
      arrows.append(shape);
    }
  }

  function render() {
    const p = getPosition();
    squares.forEach((button, i) => {
      const row = display(Math.floor(i / 9)), col = display(i % 9);
      const piece = p.board[row][col];
      button.setAttribute("aria-label", `${9 - col}${"一二三四五六七八九"[row]} ${piece ? PIECE_JA[piece.piece] : "空き"}`);
      button.className = "";
      button.classList.toggle("selected", selection?.r === row && selection?.c === col);
      button.classList.toggle("last", last?.row === row && last?.col === col);
      button.classList.toggle("legal", Boolean(selection?.targets.some(to => to.row === row && to.col === col)));
      const key = piece ? piece.owner + piece.piece + flipped : "";
      if (button.dataset.piece !== key) {
        button.dataset.piece = key;
        button.replaceChildren(...(piece ? [pieceImage(piece.piece, (piece.owner === "gote") !== flipped)] : []));
      }
    });
    const sides = flipped ? ["sente", "gote"] : ["gote", "sente"];
    hands.forEach((hand, index) => {
      const side = sides[index];
      hand.replaceChildren(side === "sente" ? "▲先手" : "△後手");
      for (const type of HAND_ORDER) {
        const count = p.capturedPieces[side][type];
        if (!count) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.disabled = p.currentPlayer !== side;
        button.setAttribute("aria-label", `${PIECE_JA[type]}を打つ（${count}枚）`);
        button.classList.toggle("selected", selection?.drop === type && p.currentPlayer === side);
        button.append(pieceImage(type, index === 0));
        if (count > 1) {
          const badge = document.createElement("small");
          badge.textContent = count;
          button.append(badge);
        }
        button.onclick = () => {
          selection = { drop: type, targets: legalDrops(p.board, type, side) };
          render();
        };
        hand.append(button);
      }
    });
    drawArrows();
  }

  return {
    update(move) { last = moveTarget(move); selection = null; render(); },
    setLines(value) { lines = value; drawArrows(); },
    flip() { flipped = !flipped; render(); },
  };
}
