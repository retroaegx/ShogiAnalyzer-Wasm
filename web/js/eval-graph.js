// ShogiAnalyzer's evaluation graph, fed by the Wasm app's local game state.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** The eval graph's colours, from the UI theme's CSS variables (fallbacks: the 墨金 theme). */
function graphPalette(css) {
  const v = (name, fb) => css.getPropertyValue(name).trim() || fb;
  return {
    line: v("--g-line", "#f3cf86"),
    up: v("--g-up-rgb", "240,198,116"),
    down: v("--g-down-rgb", "130,155,230"),
    grid: v("--g-grid-rgb", "227,178,90"),
    label: v("--g-label-rgb", "154,161,173"),
    // themes on busy backgrounds: labels at least this opaque, with a dark shadow
    labelMin: parseFloat(v("--g-label-min", "0")) || 0,
    labelShadow: v("--g-label-shadow", ""),
    plate: v("--g-plate-rgb", "255,255,255"),
    dot: v("--g-dot", "#f6dc9c"),
    cur: v("--g-cur", "#fff1cf"),
    pin: v("--g-pin", "#f6dc9c"),
    pinLit: v("--g-pin-lit", "#d9a646"),
    pinInk: v("--g-pin-ink", "#3a2606"),
    discTop: v("--g-disc-top", "rgba(46,52,72,0.98)"),
    discBottom: v("--g-disc-bottom", "rgba(10,14,26,0.98)"),
  };
}

function drawGraph(cv, line, shownPly, evaluation, branchCount) {
  const rect = cv.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(rect.width * dpr);
  cv.height = Math.round(rect.height * dpr);
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = rect.width;
  const H = rect.height;
  ctx.clearRect(0, 0, W, H);

  const css = getComputedStyle(cv);
  const accent = css.getPropertyValue("--accent").trim() || "#e3b25a";
  // colours follow the UI theme (CSS variables; the fallbacks are the 墨金 theme's)
  const g = graphPalette(css);

  const n = Math.max(line.length - 1, 1);

  // evaluations along the main line (sente's view, centipawns; mate = huge)
  const evs = [];
  line.forEach((id, i) => {
    const cp = evaluation(id);
    if (cp != null) evs.push([i, cp]);
  });

  // symmetric scale: ±1000 at least, then in 500 steps up to ±3000; beyond that the line sticks to the edge
  const peak = evs.reduce((m, [, cp]) => Math.max(m, Math.abs(cp)), 0);
  const lim = clamp(Math.ceil(peak / 500) * 500, 1000, 3000);

  // text and margins follow the graph's size
  // very low graphs (short phones): only ±max and 0, no 先手/後手 captions, so nothing overlaps
  const compact = H < 56;
  const fs = compact ? 8 : clamp(Math.round(H * 0.08), 9, 12);
  const font = `${fs}px system-ui, sans-serif`;
  ctx.font = font;
  const fmt = (v) => (v > 0 ? `+${v}` : `${v}`);
  const gutter = Math.ceil(ctx.measureText(fmt(-lim)).width) + 8;
  const padY = Math.ceil(fs / 2) + 3;
  const x0 = gutter;
  const x1 = W - 6;
  const x = (i) => x0 + (i / n) * (x1 - x0);
  // move-number axis under the plot when there is room for it
  const showAxis = H >= 56;
  const yBottom = H - padY;
  const y = (cp) => padY + ((lim - clamp(cp, -lim, lim)) / (2 * lim)) * (yBottom - padY);

  // background: sente half, grid lines with values (±lim, ±lim/2, 0)
  ctx.fillStyle = `rgba(${g.plate},0.025)`;
  ctx.fillRect(x0, padY, x1 - x0, y(0) - padY);
  ctx.lineWidth = 1;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of compact ? [lim, 0, -lim] : [lim, lim / 2, 0, -lim / 2, -lim]) {
    const gy = Math.round(y(v)) + 0.5;
    ctx.strokeStyle = v === 0 ? `rgba(${g.grid},0.32)` : `rgba(${g.grid},0.11)`;
    ctx.beginPath();
    ctx.moveTo(x0, gy);
    ctx.lineTo(x1, gy);
    ctx.stroke();
    ctx.fillStyle = `rgba(${g.label},${Math.max(v === 0 ? 0.85 : 0.7, g.labelMin)})`;
    labelShadow(ctx, g, true);
    ctx.fillText(fmt(v), gutter - 5, gy);
    labelShadow(ctx, g, false);
  }
  ctx.textBaseline = "alphabetic";

  // points
  const pts = evs.map(([i, cp]) => [x(i), y(cp), i]);

  if (pts.length) {
    // area to the 50% line
    const mid = y(0);
    const grad = ctx.createLinearGradient(0, padY, 0, yBottom);
    const midStop = clamp((mid - padY) / Math.max(yBottom - padY, 1), 0, 1);
    grad.addColorStop(0, `rgba(${g.up},0.46)`);
    grad.addColorStop(midStop, `rgba(${g.up},0.05)`);
    grad.addColorStop(midStop, `rgba(${g.down},0.05)`);
    grad.addColorStop(1, `rgba(${g.down},0.38)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], mid);
    for (const [px, py] of pts) ctx.lineTo(px, py);
    ctx.lineTo(pts[pts.length - 1][0], mid);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = g.line;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = "round";
    ctx.shadowColor = `rgba(${g.up},0.75)`;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    pts.forEach(([px, py], k) => (k ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (pts.length < 40) {
      ctx.fillStyle = g.dot;
      for (const [px, py] of pts) {
        ctx.beginPath();
        ctx.arc(px, py, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.fillStyle = `rgba(${g.label},0.7)`;
    ctx.font = "12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.font = font;
    ctx.fillText("解析した局面の評価値がここに表示されます", (x0 + x1) / 2, y(lim / 4));
  }

  // current ply marker
  const cx = x(shownPly);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, padY);
  ctx.lineTo(cx, yBottom);
  ctx.stroke();
  const curPt = pts.find((p) => p[2] === shownPly);
  if (curPt) {
    ctx.fillStyle = `rgba(${g.up},0.28)`;
    ctx.beginPath();
    ctx.arc(curPt[0], curPt[1], 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = g.cur;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(curPt[0], curPt[1], 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  drawGraphBranches(ctx, line, shownPly, branchCount, { pal: g, x, pts, y, padY, yBottom, x0, fs, font, compact, axisTop: showAxis ? H - Math.max(8, fs - 2) - 2 : H });

  // labels
  ctx.fillStyle = `rgba(${g.label},${Math.max(0.75, g.labelMin)})`;
  labelShadow(ctx, g, true);
  ctx.font = font;
  ctx.textAlign = "left";
  if (!compact) {
    ctx.textBaseline = "top";
    ctx.fillText("☗先手", x0 + 4, padY + 2);
    ctx.textBaseline = "bottom";
    ctx.fillText("☖後手", x0 + 4, yBottom - 2);
  }
  if (showAxis) {
    // 0, 10, 20 … plies (step grows for long games)
    const step = n <= 60 ? 10 : n <= 150 ? 20 : 50;
    ctx.textBaseline = "bottom";
    ctx.textAlign = "center";
    ctx.fillStyle = `rgba(${g.label},${Math.max(0.7, g.labelMin)})`;
    ctx.font = `${Math.max(8, fs - 2)}px system-ui, sans-serif`;
    for (let i = step; i <= n; i += step) ctx.fillText(String(i), clamp(x(i), x0 + 8, x1 - 8), H);
  }
  labelShadow(ctx, g, false);
  ctx.textBaseline = "alphabetic";
  return { n, x0, x1 };
}

function labelShadow(ctx, g, on) {
  ctx.shadowColor = on && g.labelShadow ? g.labelShadow : "transparent";
  ctx.shadowBlur = on && g.labelShadow ? 3 : 0;
  ctx.shadowOffsetY = on && g.labelShadow ? 1 : 0;
}

/**
 * Branch pins mark the position where the next move can be chosen, before entering a variation.
 * At every position with multiple next moves, a short gold stem
 * rises from just above the evaluation line to a small round badge with a fork glyph (and the
 * number of other moves when more than one). The stem starts a little off the line, so nothing
 * covers it; with no room above, the pin hangs below the line instead. Pins at nearby moves are
 * staggered so they don't overlap; the current move's pin is lit.
 */
function drawGraphBranches(ctx, line, shownPly, branchCount, g) {
  const R = g.compact ? 6 : 8.5; // badge radius
  const gap = 3; // between the line and the stem
  const stem0 = g.compact ? 5 : 8;
  // the evaluation line's height at a ply (between analysed points: straight, as drawn)
  const lineY = (i) => {
    const p = g.pts;
    if (!p.length) return g.y(0);
    if (i <= p[0][2]) return p[0][1];
    for (let k = 1; k < p.length; k++) {
      if (i <= p[k][2]) {
        const [, ya, ia] = p[k - 1];
        const [, yb, ib] = p[k];
        return ya + ((yb - ya) * (i - ia)) / Math.max(ib - ia, 1);
      }
    }
    return p[p.length - 1][1];
  };
  const top = g.padY + 1;
  const bottom = Math.min(g.yBottom, g.axisTop) - 1;
  ctx.font = g.font;
  const capW = g.compact ? 0 : ctx.measureText("☖後手").width + 10;
  const caps = g.compact
    ? []
    : [
        { x0: g.x0, x1: g.x0 + capW, y0: g.padY + 2, y1: g.padY + 2 + g.fs }, // ☗先手
        { x0: g.x0, x1: g.x0 + capW, y0: g.yBottom - 2 - g.fs, y1: g.yBottom - 2 }, // ☖後手
      ];
  const perPly = (g.x(line.length - 1) - g.x0) / Math.max(line.length - 1, 1);

  const pins = [];
  const placed = [];
  const hits = (bx, cy) => [...placed, ...caps].some((b) => bx + R > b.x0 && bx - R < b.x1 && cy + R > b.y0 && cy - R < b.y1);
  for (let i = 0; i < line.length; i++) {
    const others = branchCount(line[i]) - 1;
    if (others < 1) continue;
    const bx = g.x(i);
    // the line's extent across the badge's width
    const d = (R + 1) / Math.max(perPly, 0.01);
    const ys = [lineY(i - d), lineY(i), lineY(i + d)];
    const lineTop = Math.min(...ys);
    const lineBottom = Math.max(...ys);
    let pin = null;
    for (let k = 0; k < 4 && !pin; k++) {
      const len = stem0 + k * (R * 2 + 2);
      for (const dir of [-1, 1]) {
        const from = dir < 0 ? lineTop - gap : lineBottom + gap;
        const cy = from + dir * (len + R);
        if (cy - R < top || cy + R > bottom || hits(bx, cy)) continue;
        pin = { i, bx, from, cy, dir, others };
        break;
      }
    }
    if (!pin) continue; // no free spot (very crowded / tiny graph): leave the line readable
    placed.push({ x0: bx - R - 1, x1: bx + R + 1, y0: pin.cy - R - 1, y1: pin.cy + R + 1 });
    pins.push(pin);
  }

  const pal = g.pal;
  const gold = pal.pin;
  for (const p of pins) {
    const cur = p.i === shownPly;
    const edge = p.cy - p.dir * R; // where the stem meets the badge
    ctx.save();
    // stem: fades in from the line towards the badge
    const sg = ctx.createLinearGradient(0, p.from, 0, edge);
    sg.addColorStop(0, `rgba(${pal.up},0)`);
    sg.addColorStop(1, cur ? pal.cur : `rgba(${pal.up},0.75)`);
    ctx.strokeStyle = sg;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(p.bx, p.from);
    ctx.lineTo(p.bx, edge);
    ctx.stroke();
    // badge: dark glass disc with a gold ring and a soft glow
    ctx.shadowColor = cur ? `rgba(${pal.up},0.95)` : `rgba(${pal.up},0.55)`;
    ctx.shadowBlur = cur ? 12 : 7;
    const fill = ctx.createRadialGradient(p.bx - R * 0.35, p.cy - R * 0.45, R * 0.1, p.bx, p.cy, R);
    if (cur) {
      fill.addColorStop(0, pal.cur);
      fill.addColorStop(1, pal.pinLit);
    } else {
      fill.addColorStop(0, pal.discTop);
      fill.addColorStop(1, pal.discBottom);
    }
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(p.bx, p.cy, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = cur ? pal.cur : gold;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    // branch glyph (as in a version-control branch icon): a trunk with a dot at each end and a
    // limb curving off it to a third dot, growing away from the line
    const s = R * 0.48;
    const fwd = p.dir; // -1: the pin stands above the line, so the glyph grows upwards
    const ink = cur ? pal.pinInk : gold;
    const tx = p.bx - s * 0.55;
    const yNear = p.cy - fwd * s;
    const yFar = p.cy + fwd * s;
    const lx = p.bx + s * 0.75;
    const ly = p.cy + fwd * s * 0.35;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = g.compact ? 1 : 1.25;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tx, yNear);
    ctx.lineTo(tx, yFar);
    ctx.moveTo(tx, p.cy - fwd * s * 0.35);
    ctx.quadraticCurveTo(lx, p.cy - fwd * s * 0.2, lx, ly);
    ctx.stroke();
    const dot = g.compact ? 1.2 : 1.55;
    for (const [dx, dy] of [[tx, yNear], [tx, yFar], [lx, ly]]) {
      ctx.beginPath();
      ctx.arc(dx, dy, dot, 0, Math.PI * 2);
      ctx.fill();
    }
    // number of other moves, as a tiny tag beside the badge
    if (p.others > 1 && !g.compact) {
      const t = String(p.others);
      ctx.font = `700 ${Math.max(8, g.fs - 3)}px system-ui, sans-serif`;
      const tw = ctx.measureText(t).width + 6;
      const tx = p.bx + R * 0.55;
      const ty = p.cy - R * 0.95;
      ctx.fillStyle = cur ? pal.cur : pal.pinLit;
      ctx.beginPath();
      ctx.roundRect(tx, ty - 5, tw, 10, 5);
      ctx.fill();
      ctx.fillStyle = pal.pinInk;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t, tx + tw / 2, ty + 0.5);
    }
    ctx.restore();
  }
}

export function createEvalGraph(canvas, { current, path, evaluation, branchCount, jump, canSeek }) {
  let geometry, gesture;
  function render() {
    const line = path();
    if (!line.length) return;
    geometry = drawGraph(canvas, line, gesture?.ply ?? Math.max(0, line.indexOf(current())), evaluation, branchCount);
  }

  function visit() {
    clearTimeout(gesture.timer);
    gesture.timer = null;
    gesture.lastVisit = performance.now();
    const id = gesture.line[gesture.ply];
    if (id !== current()) jump(id);
  }

  function seek(event) {
    const { n, x0, x1 } = geometry;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    const ply = clamp(Math.round(n * (x - x0) / (x1 - x0)), 0, gesture.line.length - 1);
    if (ply === gesture.ply) return;
    gesture.ply = ply;
    render();
    // Follow the pointer without starting a new calculation on every pixel of a drag.
    const wait = 90 - (performance.now() - gesture.lastVisit);
    if (wait <= 0) visit();
    else if (!gesture.timer) gesture.timer = setTimeout(visit, wait);
  }

  canvas.addEventListener("pointerdown", event => {
    if (gesture || !geometry || event.button !== 0 || !canSeek()) return;
    event.preventDefault();
    gesture = { id: event.pointerId, line: path(), ply: -1, lastVisit: -Infinity, timer: null };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add("seeking");
    seek(event);
  });
  canvas.addEventListener("pointermove", event => {
    if (gesture?.id === event.pointerId && geometry) seek(event);
  });
  function finish(event) {
    if (gesture?.id !== event.pointerId) return;
    if (event.type === "pointerup" && gesture.timer) visit();
    clearTimeout(gesture.timer);
    gesture = null;
    canvas.classList.remove("seeking");
    render();
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, finish);
  new ResizeObserver(render).observe(canvas);
  return { render };
}
