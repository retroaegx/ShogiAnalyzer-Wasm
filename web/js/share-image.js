const BOARD_WIDTH = 760;
const PAD = 28;
const HEADER = 56;

function drawContained(ctx, image, x, y, w, h, rotated = false) {
  const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
  const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  if (rotated) ctx.rotate(Math.PI);
  ctx.drawImage(image, -width / 2, -height / 2, width, height);
  ctx.restore();
}

async function loadedImage(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

function snapshotOverlay(overlay) {
  if (!overlay.childElementCount) return null;
  const clone = overlay.cloneNode(true);
  const nodes = [...overlay.querySelectorAll("*")];
  const styles = ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "stroke-dasharray", "stroke-linecap",
    "stroke-linejoin", "paint-order", "opacity", "font-family", "font-size", "font-weight", "text-anchor", "dominant-baseline"];
  clone.querySelectorAll("*").forEach((el, index) => {
    const css = getComputedStyle(nodes[index]);
    for (const key of styles) el.style.setProperty(key, css.getPropertyValue(key));
  });
  clone.setAttribute("width", overlay.viewBox.baseVal.width);
  clone.setAttribute("height", overlay.viewBox.baseVal.height);
  return new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" });
}

export async function makeShareImage({ background, geometry, squares, hands, overlay, coordinates, title, evaluation }) {
  const css = getComputedStyle(document.documentElement);
  const color = name => css.getPropertyValue(name).trim();
  const bg = color("--bg"), ink = color("--text"), secondary = color("--muted"), line = color("--line"), accent = color("--accent");
  const backdropUrl = /url\(["']?([^"')]+)["']?\)/.exec(color("--app-bg"))?.[1];
  const { natW, natH, xs, ys, rx, ry, rw, rh } = geometry;
  const scale = BOARD_WIDTH / natW, boardHeight = natH * scale;
  const cell = rw * scale / 9, standWidth = Math.round(cell * 1.9), gap = Math.round(cell * .3);
  const band = coordinates === "outside" ? 20 : 0;
  const boardX = PAD + standWidth + gap, boardY = PAD + HEADER + band;
  const canvas = document.createElement("canvas");
  canvas.width = 2 * boardX + BOARD_WIDTH + band;
  canvas.height = Math.ceil(boardY + boardHeight + PAD);
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  const pieces = squares.map(square => ({ image: square.querySelector(".piece, .piece-wrap .outline"),
    flipped: !!square.querySelector(".gote"), last: square.classList.contains("last-to"), from: !!square.querySelector(".ind-from") }));
  const stands = hands.map(hand => ({
    label: hand.parentElement.querySelector(".stand-label").textContent,
    turn: hand.parentElement.classList.contains("to-move"),
    pieces: [...hand.querySelectorAll(".hand-piece")].map(piece => ({
      image: piece.querySelector("img"), flipped: piece.classList.contains("gote"), count: piece.querySelector(".cnt")?.textContent,
    })),
  }));
  const overlayFile = snapshotOverlay(overlay);
  const [backdrop] = await Promise.all([
    backdropUrl ? loadedImage(backdropUrl).catch(() => null) : null,
    ...[background, ...pieces.map(piece => piece.image), ...stands.flatMap(stand => stand.pieces.map(piece => piece.image))]
      .filter(Boolean).map(img => img.decode()),
  ]);

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  if (backdrop) {
    const ratio = Math.max(width / backdrop.naturalWidth, height / backdrop.naturalHeight);
    const w = backdrop.naturalWidth * ratio, h = backdrop.naturalHeight * ratio;
    ctx.drawImage(backdrop, (width - w) / 2, (height - h) / 2, w, h);
  }
  ctx.fillStyle = "#09191290";
  ctx.fillRect(0, 0, width, HEADER + 8);
  ctx.font = "600 24px system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff";
  ctx.fillText(title, PAD, HEADER / 2 + 4, width * .47);
  ctx.textAlign = "right";
  ctx.fillText(evaluation, width - PAD, HEADER / 2 + 4, width * .47);
  ctx.textAlign = "left";

  ctx.drawImage(background, boardX, boardY, BOARD_WIDTH, boardHeight);
  if (squares[0].parentElement.classList.contains("draw-lines")) {
    ctx.strokeStyle = getComputedStyle(squares[0].parentElement).getPropertyValue("--grid-color").trim() || "#543c30";
    ctx.beginPath();
    for (const x of xs) { ctx.moveTo(boardX + x * scale, boardY + ry * scale); ctx.lineTo(boardX + x * scale, boardY + (ry + rh) * scale); }
    for (const y of ys) { ctx.moveTo(boardX + rx * scale, boardY + y * scale); ctx.lineTo(boardX + (rx + rw) * scale, boardY + y * scale); }
    ctx.stroke();
  }
  pieces.forEach(({ image, flipped, last, from }, index) => {
    const row = Math.floor(index / 9), col = index % 9;
    const x = boardX + xs[col] * scale, y = boardY + ys[row] * scale;
    const w = (xs[col + 1] - xs[col]) * scale, h = (ys[row + 1] - ys[row]) * scale;
    if (last) { ctx.fillStyle = "#f0444455"; ctx.fillRect(x, y, w, h); }
    if (from) {
      ctx.strokeStyle = "#ef444499";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x + w / 2, y + h / 2, cell * .17, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (image) drawContained(ctx, image, x + .03 * w, y + .03 * h, .94 * w, .94 * h, flipped);
  });

  if (overlayFile) {
    const url = URL.createObjectURL(overlayFile);
    try {
      const arrows = await loadedImage(url);
      ctx.drawImage(arrows, boardX + rx * scale, boardY + ry * scale, rw * scale, rh * scale);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  if (coordinates !== "off") {
    const frame = squares[0].closest(".board-frame");
    const files = [...frame.querySelectorAll(".coords-files span")];
    const ranks = [...frame.querySelectorAll(".coords-ranks span")];
    ctx.textAlign = "center";
    ctx.font = "bold 15px system-ui, sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#171711";
    ctx.fillStyle = coordinates === "outside" ? ink : "#fff";
    const put = (label, x, y) => {
      if (coordinates === "overlay") ctx.strokeText(label, x, y);
      ctx.fillText(label, x, y);
    };
    const rankX = boardX + BOARD_WIDTH + (band || -(natW - xs[9]) * scale) / 2;
    files.forEach((label, i) => put(label.textContent, boardX + (xs[i] + xs[i + 1]) * scale / 2,
      boardY + (band ? -band / 2 : ry * scale / 2)));
    ranks.forEach((label, i) => put(label.textContent, rankX, boardY + (ys[i] + ys[i + 1]) * scale / 2));
  }

  ctx.textAlign = "center";
  stands.forEach((stand, i) => {
    const x = i ? width - PAD - standWidth : PAD;
    const h = cell * 4.4, y = i ? boardY + boardHeight - h - 16 : boardY + 16;
    ctx.fillStyle = "#09191299";
    ctx.strokeStyle = stand.turn ? accent : line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, standWidth, h, 8);
    ctx.fill();
    ctx.stroke();
    ctx.font = "600 16px system-ui, sans-serif";
    ctx.fillStyle = stand.turn ? accent : secondary;
    ctx.fillText(stand.label, x + standWidth / 2, i ? y + h - 16 : y + 16);
    stand.pieces.forEach((piece, j) => {
      const px = x + 5 + j % 2 * (standWidth - 10) / 2;
      const py = y + (i ? h - 32 - Math.ceil(stand.pieces.length / 2) * cell * .86 : 30) + Math.floor(j / 2) * cell * .86;
      drawContained(ctx, piece.image, px, py, (standWidth - 10) / 2, cell * .84, piece.flipped);
      if (piece.count) {
        const cx = px + standWidth / 2 - 14, cy = py + cell * .72;
        ctx.fillStyle = accent;
        ctx.beginPath(); ctx.arc(cx, cy, 11, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = bg;
        ctx.font = "bold 14px system-ui, sans-serif";
        ctx.fillText(piece.count, cx, cy);
      }
    });
  });
  return canvas;
}
