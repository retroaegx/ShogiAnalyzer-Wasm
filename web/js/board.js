import { HAND_ORDER, PIECE_JA, canPromote, legalDrops, legalMovesFrom, moveTarget, mustPromote } from "./shogi.js";
import { buildUsiDrop, buildUsiMove } from "./vendor/usi.js";
import { createBoardLayout } from "./board-layout.js?v=ui-parity";
import { createBoardOverlay } from "./board-overlay.js";

export function createBoard(getPosition, chooseMove, choosePromotion) {
  const els = Object.fromEntries(["board", "boardArea", "boardStage", "boardBg", "boardGrid", "coordFiles",
    "coordRanks", "boardOverlay", "miniEval"].map(id => [id, document.getElementById(id)]));
  els.navbar = document.querySelector(".navbar");
  els.analysisCtl = document.querySelector(".analysis-ctl");
  els.analyzeAllBtn = document.getElementById("analyzeAllBtn");
  const frame = document.getElementById("boardFrame");
  const hands = [document.getElementById("handTop"), document.getElementById("handBottom")];
  const squares = Array.from({ length: 81 }, (_, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.onclick = () => tap(Math.floor(i / 9), i % 9);
    els.boardGrid.append(button);
    return button;
  });
  let selection;
  let flipped = false;
  let last;
  let specs = [];
  let geometry, pieces;
  let coordinates = "overlay", showLegal = true, showLast = true;
  let choosing = false;
  let drag, suppressClick = false;

  function display(value) { return flipped ? 8 - value : value; }
  const upsideDown = owner => (owner === "gote") !== flipped;
  const drawOverlay = createBoardOverlay(els.boardOverlay, (row, col) => ({ vr: display(row), vc: display(col) }), upsideDown);
  const layout = createBoardLayout(els, geom => {
    geometry = geom;
    drawOverlay(geometry, specs, getPosition());
  });

  function pieceImage(type, owner, onBoard = false) {
    const image = new Image();
    image.src = pieces?.[owner]?.[type] || pieces?.[type] || `/board-theme/images/pieces/mokume/${type}.webp`;
    image.alt = "";
    image.draggable = false;
    if (onBoard) image.className = upsideDown(owner) ? "piece gote" : "piece";
    return image;
  }

  function lastMovePiece(type, owner) {
    const wrap = document.createElement("span");
    wrap.className = upsideDown(owner) ? "piece-wrap gote" : "piece-wrap";
    for (const layer of ["ripple", "outline"]) {
      const image = pieceImage(type, owner);
      image.className = layer;
      wrap.append(image);
    }
    return wrap;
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

  function renderCoordinates() {
    for (const [list, labels] of [[els.coordFiles, "９８７６５４３２１"], [els.coordRanks, "一二三四五六七八九"]]) {
      list.replaceChildren(...Array.from({ length: 9 }, (_, index) => {
        const label = document.createElement("span");
        label.textContent = labels[display(index)];
        return label;
      }));
    }
    frame.classList.toggle("no-coords", coordinates === "off");
    frame.classList.toggle("coords-overlay", coordinates === "overlay");
  }

  function indicator(className) {
    const element = document.createElement("span");
    element.className = "ind " + className;
    element.setAttribute("aria-hidden", "true");
    return element;
  }

  function captureImage() {
    const canvas = document.createElement("canvas");
    const { natW, natH, xs, ys } = geometry;
    canvas.width = natW;
    canvas.height = natH;
    const context = canvas.getContext("2d");
    context.drawImage(els.boardBg, 0, 0, natW, natH);
    squares.forEach((square, index) => {
      const piece = square.querySelector(".piece, .piece-wrap .outline");
      if (!piece?.naturalWidth) return;
      const row = Math.floor(index / 9), col = index % 9;
      const width = (xs[col + 1] - xs[col]) * .94;
      const height = (ys[row + 1] - ys[row]) * .94;
      const scale = Math.min(width / piece.naturalWidth, height / piece.naturalHeight);
      const w = piece.naturalWidth * scale, h = piece.naturalHeight * scale;
      context.save();
      context.translate((xs[col + 1] + xs[col]) / 2, (ys[row + 1] + ys[row]) / 2);
      if (piece.closest(".gote")) context.rotate(Math.PI);
      context.drawImage(piece, -w / 2, -h / 2, w, h);
      context.restore();
    });
    return new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  }

  function render() {
    const p = getPosition();
    squares.forEach((button, i) => {
      const row = display(Math.floor(i / 9)), col = display(i % 9);
      const piece = p.board[row][col];
      button.setAttribute("aria-label", `${9 - col}${"一二三四五六七八九"[row]} ${piece ? PIECE_JA[piece.piece] : "空き"}`);
      const elements = [];
      const lastTo = showLast && last?.row === row && last?.col === col;
      if (piece) elements.push(lastTo ? lastMovePiece(piece.piece, piece.owner) : pieceImage(piece.piece, piece.owner, true));
      button.className = "sq";
      button.classList.toggle("sel", selection?.r === row && selection?.c === col);
      button.classList.toggle("last-to", lastTo);
      if (showLast && last?.fromRow === row && last?.fromCol === col) elements.push(indicator("ind-from"));
      if (showLegal && selection?.targets.some(to => to.row === row && to.col === col)) elements.push(indicator("ind-move"));
      button.replaceChildren(...elements);
      button.dataset.square = String(i);
    });
    const sides = flipped ? ["sente", "gote"] : ["gote", "sente"];
    hands.forEach((hand, index) => {
      const side = sides[index];
      const stand = hand.parentElement;
      stand.querySelector(".mark").textContent = side === "sente" ? "☗" : "☖";
      stand.querySelector(".stand-label span:last-child").textContent = side === "sente" ? "先手" : "後手";
      stand.classList.toggle("to-move", side === p.currentPlayer);
      hand.replaceChildren();
      for (const type of HAND_ORDER) {
        const count = p.capturedPieces[side][type];
        if (!count) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.disabled = p.currentPlayer !== side;
        button.setAttribute("aria-label", `${PIECE_JA[type]}を打つ（${count}枚）`);
        button.classList.toggle("selected", selection?.drop === type && p.currentPlayer === side);
        button.classList.add("hand-piece");
        button.classList.toggle("gote", upsideDown(side));
        button.append(pieceImage(type, side));
        if (count > 1) {
          const badge = document.createElement("span");
          badge.className = "cnt";
          badge.textContent = count;
          button.append(badge);
        }
        button.onclick = () => {
          selection = { drop: type, targets: legalDrops(p.board, type, side) };
          render();
        };
        button.onpointerdown = event => {
          if (!button.disabled && event.button === 0) startDrag(event, { drop: type, targets: legalDrops(p.board, type, side) });
        };
        hand.append(button);
      }
      if (!hand.children.length) {
        const empty = document.createElement("div");
        empty.className = "stand-empty";
        empty.textContent = "なし";
        hand.append(empty);
      }
    });
    drawOverlay(geometry, specs, p);
  }

  function startDrag(event, selected) {
    drag = { selected, x: event.clientX, y: event.clientY, pointer: event.pointerId };
  }
  els.boardGrid.addEventListener("pointerdown", event => {
    const index = event.target.closest(".sq")?.dataset.square;
    if (index == null || event.button !== 0 || choosing) return;
    const r = display(Math.floor(Number(index) / 9)), c = display(Number(index) % 9);
    const p = getPosition(), piece = p.board[r][c];
    if (piece?.owner === p.currentPlayer) startDrag(event, { r, c, targets: legalMovesFrom(p.board, r, c, piece) });
  });
  window.addEventListener("pointerup", event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { x, y, selected } = drag;
    drag = null;
    if (Math.hypot(event.clientX - x, event.clientY - y) < 6) return;
    const index = document.elementFromPoint(event.clientX, event.clientY)?.closest(".sq")?.dataset.square;
    if (index == null) return;
    selection = selected;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    tap(Math.floor(Number(index) / 9), Number(index) % 9);
  });
  window.addEventListener("pointercancel", () => { drag = null; });
  els.boardStage.addEventListener("click", event => {
    if (suppressClick) event.stopImmediatePropagation();
  }, true);
  window.addEventListener("resize", layout.layout);

  return {
    update(move) { last = moveTarget(move); selection = null; drag = null; render(); },
    setOverlay(value) { specs = value; drawOverlay(geometry, specs, getPosition()); },
    captureImage,
    flip() { flipped = !flipped; renderCoordinates(); render(); },
    async theme(background, pieceSet, options) {
      const reloadBoard = els.boardBg.getAttribute("src") !== background.background;
      pieces = pieceSet.pieces;
      coordinates = options.coords;
      layout.setCoordinateMode(coordinates);
      showLegal = options.showLegal;
      showLast = options.showLast;
      renderCoordinates();
      if (reloadBoard) await layout.loadTheme(background);
      else layout.layout();
      render();
    },
    layout: layout.layout,
  };
}
