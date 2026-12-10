import { promotedTypeOf } from "./shogi.js";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Small 成/不成 picker anchored next to the destination square (above it when it fits,
// otherwise below), kept inside the 9x9 area. Resolves true / false, or null on cancel.
export function createPromotionPicker(board, grid, pieceImage) {
  let closePromotion = null;

  function pick(target, piece) {
    closePromotion?.(null);
    return new Promise((resolve) => {
      const boardRect = board.getBoundingClientRect();
      const gridRect = grid.getBoundingClientRect();
      const sqRect = target.getBoundingClientRect();
      const cell = gridRect.width / 9;
      const gap = Math.max(6, Math.floor(cell * 0.1));
      const opt = Math.max(44, Math.min(Math.floor(cell * 0.95), Math.floor((gridRect.width - gap) / 2)));
      const panelW = opt * 2 + 1;
      const panelH = Math.round(opt * 1.12);

      // geometry in grid coordinates, then shifted into the board element
      const sqL = sqRect.left - gridRect.left;
      const sqT = sqRect.top - gridRect.top;
      const left = clamp(sqL + (sqRect.width - panelW) / 2, 0, Math.max(0, gridRect.width - panelW));
      let top = sqT - panelH - gap;
      if (top < 0 && sqT + sqRect.height + gap + panelH <= gridRect.height) top = sqT + sqRect.height + gap;
      top = clamp(top, 0, Math.max(0, gridRect.height - panelH));
      const offX = gridRect.left - boardRect.left;
      const offY = gridRect.top - boardRect.top;

      const panel = document.createElement("div")
      panel.className = "promo";
      panel.style.left = `${left + offX}px`;
      panel.style.top = `${top + offY}px`;
      panel.style.width = `${panelW}px`;
      panel.style.height = `${panelH}px`;
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "成りの選択");

      const option = (type, label, value) => {
        const b = document.createElement("button")
        b.className = "promo-opt";
        b.type = "button";
        b.title = label;
        b.setAttribute("aria-label", label);
        // always upright in the picker, even for the side drawn upside down on the board
        const pe = pieceImage(type, piece.owner);
        pe.className = "promo-piece";
        b.appendChild(pe);
        const caption = document.createElement("span");
        caption.className = "promo-cap";
        caption.textContent = label;
        b.appendChild(caption);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          finish(value);
        });
        return b;
      };
      // 成 on the left (easier to hit on tablets), 不成 on the right — same as the reference board
      const separator = document.createElement("div");
      separator.className = "promo-sep";
      panel.append(option(promotedTypeOf(piece.piece), "成", true), separator, option(piece.piece, "不成", false));
      panel.addEventListener("pointerdown", (e) => e.stopPropagation());
      board.appendChild(panel);
      panel.querySelector("button")?.focus({ preventScroll: true });
      target.classList.add("promo-target");

      const onOutside = (e) => {
        if (!panel.contains(e.target)) finish(null);
      };
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          finish(null);
        }
      };
      function finish(value) {
        window.removeEventListener("pointerdown", onOutside, true);
        window.removeEventListener("keydown", onKey, true);
        panel.remove();
        target.classList.remove("promo-target");
        closePromotion = null;
        resolve(value);
      }
      closePromotion = finish;
      window.addEventListener("pointerdown", onOutside, true);
      window.addEventListener("keydown", onKey, true);
    });
  }

  return { pick, cancel: () => closePromotion?.(null) };
}
