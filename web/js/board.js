import { HAND_ORDER, PIECE_JA, canPromote, legalDrops, legalMovesFrom, moveTarget, mustPromote } from "./shogi.js";
import { buildUsiDrop, buildUsiMove } from "./vendor/usi.js";
import { createBoardLayout } from "./board-layout.js?v=shared-view-controls";
import { createBoardOverlay } from "./board-overlay.js";
import { createPromotionPicker } from "./promotion-picker.js";
import { makeShareImage } from "./share-image.js";

export function createBoard(getPosition, chooseMove, { shared = false } = {}) {
  const els = Object.fromEntries(["board", "boardArea", "boardStage", "boardBg", "boardGrid", "coordFiles",
    "coordRanks", "boardOverlay", "dragGhost", "miniEval"].map(id => [id, document.getElementById(id)]));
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
  const promotion = createPromotionPicker(els.board, els.boardGrid, pieceImage);
  let drag, suppressClick = false;

  function display(value) { return flipped ? 8 - value : value; }
  const upsideDown = owner => (owner === "gote") !== flipped;
  const drawOverlay = createBoardOverlay(els.boardOverlay, (row, col) => ({ vr: display(row), vc: display(col) }), upsideDown);
  const layout = createBoardLayout(els, geom => {
    geometry = geom;
    drawOverlay(geometry, specs, getPosition());
  }, { shared });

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
          const target = squares[displayRow * 9 + displayCol];
          promotion.pick(target, moving).then(choice => {
            if (choice !== null && getPosition().sfen === p.sfen) chooseMove(move(choice));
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

  function render() {
    const p = getPosition();
    squares.forEach((button, i) => {
      const row = display(Math.floor(i / 9)), col = display(i % 9);
      const piece = p.board[row][col];
      button.setAttribute("aria-label", `${9 - col}${"一二三四五六七八九"[row]} ${piece ? PIECE_JA[piece.piece] : "空き"}`);
      const elements = [];
      const lastTo = showLast && last?.row === row && last?.col === col;
      if (piece) elements.push(lastTo ? lastMovePiece(piece.piece, piece.owner) : pieceImage(piece.piece, piece.owner, true));
      button.classList.add("sq");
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
          if (!button.disabled && event.button === 0) startDrag(event, { drop: type, targets: legalDrops(p.board, type, side) }, type, side);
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

  function startDrag(event, selected, type, owner, source) {
    drag = { selected, type, owner, source, x: event.clientX, y: event.clientY, pointer: event.pointerId };
  }
  function squareAtPointer(event) {
    return document.elementFromPoint(event.clientX, event.clientY)?.closest("#boardGrid .sq");
  }
  function clearDrag() {
    drag?.source?.classList.remove("lifted");
    drag?.target?.classList.remove("drop-target");
    els.dragGhost.classList.remove("on");
    drag = null;
  }
  window.addEventListener("pointermove", event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!drag.active) {
      if (Math.hypot(x - drag.x, y - drag.y) < 6) return;
      drag.active = true;
      drag.source?.classList.add("lifted");
      els.dragGhost.src = pieceImage(drag.type, drag.owner).src;
      els.dragGhost.classList.add("on");
    }
    const size = els.boardGrid.getBoundingClientRect().width / 9;
    els.dragGhost.style.width = els.dragGhost.style.height = `${size * 1.08}px`;
    const rotation = upsideDown(drag.owner) ? " rotate(180deg)" : "";
    els.dragGhost.style.transform = `translate(${x - size * .54}px, ${y - size * .62}px)${rotation}`;

    const square = squareAtPointer(event);
    const index = Number(square?.dataset.square);
    const row = display(Math.floor(index / 9)), col = display(index % 9);
    const target = drag.selected.targets.some(move => move.row === row && move.col === col) ? square : null;
    if (drag.target === target) return;
    drag.target?.classList.remove("drop-target");
    target?.classList.add("drop-target");
    drag.target = target;
  });
  els.boardGrid.addEventListener("pointerdown", event => {
    const index = event.target.closest(".sq")?.dataset.square;
    if (index == null || event.button !== 0 || choosing) return;
    const r = display(Math.floor(Number(index) / 9)), c = display(Number(index) % 9);
    const p = getPosition(), piece = p.board[r][c];
    if (piece?.owner !== p.currentPlayer) return;
    const source = squares[index].querySelector(".piece, .piece-wrap");
    startDrag(event, { r, c, targets: legalMovesFrom(p.board, r, c, piece) }, piece.piece, piece.owner, source);
  });
  window.addEventListener("pointerup", event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { x, y, selected } = drag;
    clearDrag();
    if (Math.hypot(event.clientX - x, event.clientY - y) < 6) return;
    const index = squareAtPointer(event)?.dataset.square;
    if (index == null) return;
    selection = selected;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    tap(Math.floor(Number(index) / 9), Number(index) % 9);
  });
  window.addEventListener("pointercancel", event => { if (event.pointerId === drag?.pointer) clearDrag(); });
  els.boardStage.addEventListener("click", event => {
    if (suppressClick) event.stopImmediatePropagation();
  }, true);
  window.addEventListener("resize", () => { promotion.cancel(); clearDrag(); layout.layout(); });

  return {
    update(move) {
      promotion.cancel();
      last = moveTarget(move);
      selection = null;
      clearDrag();
      render();
    },
    setOverlay(value) { specs = value; drawOverlay(geometry, specs, getPosition()); },
    captureImage(header) {
      return makeShareImage({ ...header, geometry, squares, hands, coordinates, background: els.boardBg, overlay: els.boardOverlay });
    },
    flip() {
      promotion.cancel();
      clearDrag();
      flipped = !flipped;
      renderCoordinates();
      render();
    },
    async theme(background, pieceSet, options) {
      promotion.cancel();
      clearDrag();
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
