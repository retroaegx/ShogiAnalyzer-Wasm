// Arrow rendering and label collision handling from ShogiAnalyzer.
import { groupDropSpecs, placeOverlayLabel } from "./overlayLayout.js";
import { moveTarget } from "./shogi.js";

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function createBoardOverlay(boardOverlay, toView, upsideDown) {
  const els = { boardOverlay };
  const state = {};
  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs) {
    const e = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
    return e;
  }

  // Center of a *visual* square in overlay (image px, relative to the first grid line).
  function cellCenter(vr, vc) {
    const { xs, ys } = state.geom;
    return { x: (xs[vc] + xs[vc + 1]) / 2 - xs[0], y: (ys[vr] + ys[vr + 1]) / 2 - ys[0] };
  }

  // on-screen px per overlay unit (the overlay viewBox is in board-image pixels)
  function overlayPxPerUnit() {
    const rw = state.geom.rw;
    return (els.boardOverlay.getBoundingClientRect().width || rw) / rw;
  }

  // rough text width: CJK ~1em, ASCII ~0.56em
  function textWidth(text, fs) {
    let w = 0;
    for (const ch of text) w += /[\u0000-\u007f]/.test(ch) ? 0.56 : 1.0;
    return w * fs;
  }

  // label boxes placed in the current overlay render (to keep labels from overlapping)
  let overlayLabels = [];
  // boxes along every arrow / marker drawn in this render ({x, y, w, h, owner}): labels keep off them
  let overlayObstacles = [];

  /** Arrow sizes for a move (shared by the drawing and the label avoidance). */
  function arrowSize(weight) {
    const cell = state.geom.rw / 9;
    const s = Math.max(weight, 0.7);
    return { shaftW: cell * 0.085 * s, headW: cell * 0.32 * s, headL: cell * 0.32 * s };
  }

  /** Register the area an arrow (or drop marker) covers, as a row of small boxes along it. */
  function addArrowObstacles(usi, weight, owner) {
    const t = moveTarget(usi);
    if (!t || !state.geom) return;
    const cell = state.geom.rw / 9;
    const to = toView(t.row, t.col);
    const p1 = cellCenter(to.vr, to.vc);
    if (t.fromRow == null) {
      const r = cell * 0.34 * Math.max(weight, 0.8);
      overlayObstacles.push({ x: p1.x - r, y: p1.y - r, w: 2 * r, h: 2 * r, owner });
      return;
    }
    const fr = toView(t.fromRow, t.fromCol);
    const p0 = cellCenter(fr.vr, fr.vc);
    const { shaftW, headW } = arrowSize(weight);
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const steps = Math.max(2, Math.ceil(dist / (cell * 0.25)));
    for (let k = 0; k <= steps; k++) {
      const f = k / steps;
      const half = (f > 0.75 ? headW : shaftW * 1.6) / 2;
      const x = p0.x + (p1.x - p0.x) * f;
      const y = p0.y + (p1.y - p0.y) * f;
      overlayObstacles.push({ x: x - half, y: y - half, w: 2 * half, h: 2 * half, owner });
    }
  }

  /**
   * Small pill label beside a move ("候補手 -134" / "指し手" ...), nudged away from other labels.
   * score: optional {text, cls} shown after the name in the same pill (one pill per move,
   * so the name and the evaluation can never collide).
   */
  function moveLabelSize(text, primary, score) {
    const cell = state.geom.rw / 9;
    const fs = Math.max(cell * (primary ? 0.17 : 0.15), (primary ? 9.5 : 8.5) / overlayPxPerUnit());
    const sfs = fs * 1.12;
    const gap = fs * 0.35;
    const pfs = fs * 0.78;
    const promoW = score?.promo ? gap * 0.6 + textWidth(score.promo, pfs) : 0;
    const w = textWidth(text, fs) + (score ? (text ? gap : 0) + textWidth(score.text, sfs) * 0.92 + promoW : 0) + fs * 0.9;
    return { w, h: fs * 1.5, fs, sfs, gap, pfs };
  }

  function moveLabel(anchor, normal, dist, text, cls, primary, score = null, owner = null, along = null, fixedBox = null, linked = false) {
    const { rw, rh } = state.geom;
    const cell = rw / 9;
    const size = moveLabelSize(text, primary, score);
    const box = fixedBox || placeOverlayLabel({ anchor, normal, dist, along, ...size, rw, rh, cell,
      labels: overlayLabels, obstacles: overlayObstacles, owner: linked ? null : owner });
    const { w, h } = box;
    const { fs, sfs, gap, pfs } = size;
    if (!fixedBox) overlayLabels.push(box);
    const g = svgEl("g", { class: `mv-label ${cls}` });
    if (linked) {
      const end = { x: clamp(anchor.x, box.x, box.x + w), y: clamp(anchor.y, box.y, box.y + h) };
      g.appendChild(svgEl("path", { class: "label-link", d: `M ${anchor.x} ${anchor.y} L ${end.x} ${end.y}`,
        "stroke-width": cell * .022 }));
    }
    g.appendChild(svgEl("rect", { x: box.x, y: box.y, width: w, height: h, rx: h * 0.35, "stroke-width": cell * 0.016 }));
    const t = svgEl("text", { x: box.x + w / 2, y: box.y + h / 2, "font-size": fs });
    const name = svgEl("tspan", {});
    name.textContent = text;
    t.appendChild(name);
    if (score) {
      const sc = svgEl("tspan", { class: `lab-score ${score.cls || ""}`.trim(), dx: text ? gap : 0, "font-size": sfs });
      sc.textContent = score.text;
      t.appendChild(sc);
      if (score.promo) {
        const pr = svgEl("tspan", { class: "lab-promo", dx: gap * 0.6, "font-size": pfs });
        pr.textContent = score.promo;
        t.appendChild(pr);
      }
    }
    g.appendChild(t);
    return g;
  }

  function dropGroupShape({ spec, rows, owner }) {
    const [usi, kind, weight] = spec;
    const g = overlayShape(usi, kind, weight, "", null, owner);
    g.querySelector("text").textContent = "打";
    const target = moveTarget(usi);
    const view = toView(target.row, target.col);
    const anchor = cellCenter(view.vr, view.vc);
    const { rw, rh } = state.geom;
    const cell = rw / 9;
    const gap = cell * .045;
    const sizes = rows.map((row) => moveLabelSize(row.text, row.primary, row.score));
    const w = Math.max(...sizes.map((size) => size.w));
    const h = sizes.reduce((total, size) => total + size.h, 0) + gap * (rows.length - 1);
    const radius = cell * .34 * Math.max(weight, .8);
    const box = placeOverlayLabel({ anchor, normal: { x: 0, y: -1 }, dist: radius + cell * .1,
      along: { x: 1, y: 0 }, w, h, rw, rh, cell, labels: overlayLabels, obstacles: overlayObstacles, owner: null });
    overlayLabels.push(box);
    const end = { x: clamp(anchor.x, box.x, box.x + w), y: clamp(anchor.y, box.y, box.y + h) };
    const length = Math.hypot(end.x - anchor.x, end.y - anchor.y);
    if (length > radius) g.appendChild(svgEl("path", { class: "drop-link",
      d: `M ${anchor.x + (end.x - anchor.x) * radius / length} ${anchor.y + (end.y - anchor.y) * radius / length} L ${end.x} ${end.y}`,
      "stroke-width": cell * .025 }));
    let y = box.y;
    rows.forEach((row, i) => {
      const cls = `lab-${row.kind.split(" ")[0]}${row.kind.includes("sub") ? " lab-sub" : ""}`;
      g.appendChild(moveLabel(anchor, { x: 0, y: -1 }, 0, row.text, cls, row.primary, row.score, owner, null,
        { x: box.x, y, w, h: sizes[i].h }));
      y += sizes[i].h + gap;
    });
    return g;
  }

  /**
   * Arrow (shaft + head) for a move, or a marker for a drop, with a small label.
   * kind: "best" | "best sub" | "next" | "branch"; score: optional {text, cls} for candidates
   */
  // Arrow animations: a light streak runs from the moving piece to the destination (a ripple for
  // drops). The overlay is rebuilt on every analysis update, so each animation starts at the phase
  // of a shared clock and keeps running smoothly; only arrows that were not shown before fade in.
  const ARROW_FLOW_MS = 1300;
  let arrowClipSeq = 0;
  let shownArrowKeys = new Set();
  let drawnArrowKeys = new Set();
  const flowPhase = (el, ms = ARROW_FLOW_MS) => (el.style.animationDelay = `${-(performance.now() % ms).toFixed(0)}ms`);

  function overlayShape(usi, kind, weight = 1, labelText = "", score = null, owner = null) {
    const t = moveTarget(usi);
    if (!t || !state.geom) return null;
    const cell = state.geom.rw / 9;
    const to = toView(t.row, t.col);
    const p1 = cellCenter(to.vr, to.vc);
    const g = svgEl("g", { class: kind });
    const key = `${kind}:${usi}`;
    drawnArrowKeys.add(key);
    const fresh = !shownArrowKeys.has(key);
    const labelCls = `lab-${kind.split(" ")[0]}${kind.includes("sub") ? " lab-sub" : ""}`;
    const primary = kind === "best" || kind === "next";

    if (t.fromRow == null) {
      // drop: a marker with the dropped piece's character at the destination
      const type = String(usi[0] || "");
      const name = { P: "歩", L: "香", N: "桂", S: "銀", G: "金", B: "角", R: "飛" }[type] || "打";
      const r = cell * 0.34 * Math.max(weight, 0.8);
      g.setAttribute("class", `mk ${kind}${fresh ? " enter" : ""}`);
      if (kind !== "branch") {
        const ripple = svgEl("circle", { class: "ripple", cx: p1.x, cy: p1.y, r, "stroke-width": cell * 0.035 });
        flowPhase(ripple);
        g.appendChild(ripple);
      }
      g.appendChild(svgEl("circle", { cx: p1.x, cy: p1.y, r, "stroke-width": cell * 0.05 }));
      const text = svgEl("text", { x: p1.x, y: p1.y, "font-size": r * 1.2, "stroke-width": cell * 0.045 });
      // oriented like the dropping side's pieces (upside down for the side at the top)
      if (upsideDown(state.parsed?.currentPlayer || "sente")) text.setAttribute("transform", `rotate(180 ${p1.x} ${p1.y})`);
      text.textContent = name;
      g.appendChild(text);
      if (labelText || score) g.appendChild(moveLabel(p1, { x: 0, y: -1 }, r + cell * 0.04, labelText, labelCls, primary, score, owner));
      // a marker is swept from the bottom of the screen to the top
      g.sweep = { a: { x: p1.x, y: p1.y + r * 1.15 }, b: { x: p1.x, y: p1.y - r * 1.15 }, u: { x: 0, y: -1 }, n: { x: 1, y: 0 }, w: r * 1.2, outline: ["circle", { cx: p1.x, cy: p1.y, r: r * 1.05 }] };
      return g;
    }

    const fr = toView(t.fromRow, t.fromCol);
    const p0 = cellCenter(fr.vr, fr.vc);
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (dist < 1) return null;
    const u = { x: (p1.x - p0.x) / dist, y: (p1.y - p0.y) / dist };
    const n = { x: -u.y, y: u.x };
    const size = arrowSize(weight);
    const shaftW = size.shaftW;
    const headW = size.headW;
    const start = { x: p0.x + u.x * cell * 0.22, y: p0.y + u.y * cell * 0.22 };
    const tip = { x: p1.x + u.x * cell * 0.04, y: p1.y + u.y * cell * 0.04 };
    const len = Math.hypot(tip.x - start.x, tip.y - start.y);
    const headL = Math.min(size.headL, len * 0.6);
    const base = { x: tip.x - u.x * headL, y: tip.y - u.y * headL };
    const P = (p, k) => `${(p.x + n.x * k).toFixed(1)} ${(p.y + n.y * k).toFixed(1)}`;
    const d = [
      `M ${P(start, shaftW / 2)}`,
      `L ${P(base, shaftW / 2)}`,
      `L ${P(base, headW / 2)}`,
      `L ${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`,
      `L ${P(base, -headW / 2)}`,
      `L ${P(base, -shaftW / 2)}`,
      `L ${P(start, -shaftW / 2)}`,
      "Z",
    ].join(" ");
    // an arrow is swept from its tail to its tip
    g.sweep = {
      a: { x: start.x - u.x * cell * 0.06, y: start.y - u.y * cell * 0.06 },
      b: { x: tip.x + u.x * cell * 0.06, y: tip.y + u.y * cell * 0.06 },
      u,
      n,
      w: headW,
      outline: ["path", { d }],
    };
    g.appendChild(
      svgEl("path", {
        class: "arrow",
        d,
        "stroke-width": cell * 0.03,
        ...(kind === "branch" ? { "stroke-dasharray": `${cell * 0.1} ${cell * 0.07}` } : {}),
      }),
    );
    if (fresh) g.classList.add("enter");
    if (kind !== "branch") {
      // the streak: a short dash along the arrow's center line, cut to the arrow's outline
      const id = `arclip${++arrowClipSeq}`;
      const clip = svgEl("clipPath", { id });
      clip.appendChild(svgEl("path", { d }));
      g.appendChild(clip);
      const flow = svgEl("path", {
        class: "flow",
        d: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`,
        "clip-path": `url(#${id})`,
        "stroke-width": (headW * 1.3).toFixed(1),
        pathLength: 100,
      });
      flowPhase(flow);
      g.appendChild(flow);
    }

    if (labelText || score) {
      // Anchor to the destination, with a short leader so avoidance never loses the move's identity.
      g.appendChild(moveLabel(tip, { x: 0, y: -1 }, headW / 2 + cell * .08,
        labelText, labelCls, primary, score, owner, { x: 1, y: 0 }, null, true));
    }
    return g;
  }

  // 指し手 and a candidate on the same move: both arrows are drawn (same shape) and a streak of light
  // runs along them; behind the streak the upper arrow is cut away (or comes back), so the color
  // changes as the light passes. Driven by a shared clock: the overlay is rebuilt often.
  // Every run of the light changes the color, on the beat of the other arrows' streaks (ARROW_FLOW_MS).
  const DUP_CYCLE_MS = ARROW_FLOW_MS * 2; // candidate color -> 指し手 color -> candidate color
  const DUP_SWEEP_MS = 750; // the light's run from tail to tip
  let dupSweeps = [];
  let dupSweepRaf = 0;
  let dupClipSeq = 0;

  /** top: the candidate's arrow, bottom: the 指し手's; each shows only its own part, so no color mixes. */
  function setupDupSweep(svg, top, bottom) {
    const s = top.sweep;
    if (!s) return;
    const cell = state.geom.rw / 9;
    const id = `dupclip${++dupClipSeq}`;
    const clip = svgEl("clipPath", { id });
    const poly = svgEl("polygon", { points: "" });
    clip.appendChild(poly);
    svg.appendChild(clip);
    top.setAttribute("clip-path", `url(#${id})`);
    const rest = svgEl("clipPath", { id: `${id}b` });
    const restPoly = svgEl("polygon", { points: "" });
    rest.appendChild(restPoly);
    svg.appendChild(rest);
    bottom?.setAttribute("clip-path", `url(#${id}b)`);
    // the sweep is this pair's only light: no streak / ripple of their own
    for (const g of [top, bottom]) g?.querySelectorAll(":scope > .flow, :scope > circle.ripple").forEach((e) => e.remove());
    // the light, cut to the shape's outline
    const oid = `dupout${dupClipSeq}`;
    const outline = svgEl("clipPath", { id: oid });
    outline.appendChild(svgEl(s.outline[0], s.outline[1]));
    svg.appendChild(outline);
    const light = svgEl("line", { class: "dup-light", "clip-path": `url(#${oid})`, "stroke-width": (cell * 0.11).toFixed(1), opacity: 0 });
    dupSweeps.push({ s, poly, restPoly, light });
    return light;
  }

  function drawDupSweeps() {
    dupSweepRaf = 0;
    if (!dupSweeps.length) return;
    const t = performance.now() % DUP_CYCLE_MS;
    const half = DUP_CYCLE_MS / 2;
    const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
    // which part of the upper arrow shows: "all", "none", or the part ahead of / behind the light
    let mode;
    let p = 0;
    if (t < DUP_SWEEP_MS) {
      mode = "ahead"; // upper arrow leaves: the lower color appears behind the light
      p = ease(t / DUP_SWEEP_MS);
    } else if (t < half) {
      mode = "none";
    } else if (t < half + DUP_SWEEP_MS) {
      mode = "behind"; // upper arrow comes back behind the light
      p = ease((t - half) / DUP_SWEEP_MS);
    } else {
      mode = "all";
    }
    const sweeping = mode === "ahead" || mode === "behind";
    const fade = sweeping ? Math.min(1, p / 0.12, (1 - p) / 0.12) : 0;
    for (const { s, poly, restPoly, light } of dupSweeps) {
      const W = s.w * 1.4;
      const at = (q, k, along = 0) => `${(q.x + s.n.x * k + s.u.x * along).toFixed(1)},${(q.y + s.n.y * k + s.u.y * along).toFixed(1)}`;
      const pos = { x: s.a.x + (s.b.x - s.a.x) * p, y: s.a.y + (s.b.y - s.a.y) * p };
      const none = "0,0 0,0 0,0";
      const all = [at(s.a, W, -W), at(s.b, W, W), at(s.b, -W, W), at(s.a, -W, -W)].join(" ");
      const aheadPart = [at(pos, W), at(s.b, W, W), at(s.b, -W, W), at(pos, -W)].join(" ");
      const behindPart = [at(s.a, W, -W), at(pos, W), at(pos, -W), at(s.a, -W, -W)].join(" ");
      const [mine, theirs] = { all: [all, none], none: [none, all], ahead: [aheadPart, behindPart], behind: [behindPart, aheadPart] }[mode];
      poly.setAttribute("points", mine);
      restPoly.setAttribute("points", theirs);
      light.setAttribute("opacity", fade.toFixed(2));
      if (sweeping) {
        const [x1, y1] = at(pos, W).split(",");
        const [x2, y2] = at(pos, -W).split(",");
        light.setAttribute("x1", x1);
        light.setAttribute("y1", y1);
        light.setAttribute("x2", x2);
        light.setAttribute("y2", y2);
      }
    }
    dupSweepRaf = requestAnimationFrame(drawDupSweeps);
  }

  function renderOverlay() {
    const svg = els.boardOverlay;
    svg.replaceChildren();
    overlayLabels = [];
    overlayObstacles = [];
    shownArrowKeys = drawnArrowKeys;
    drawnArrowKeys = new Set();
    dupSweeps = [];
    if (dupSweepRaf) cancelAnimationFrame(dupSweepRaf);
    dupSweepRaf = 0;
    if (!state.geom) return;
    // collect every arrow first, so each label can keep off all of them
    const specs = state.specs;
    const units = groupDropSpecs(specs);
    units.forEach(({ spec: [usi, kind, weight], owner }) => addArrowObstacles(usi, weight, owner));
    // Reserve a whole list before placing individual arrow labels.
    const shapes = units.sort((a, b) => Number(Boolean(b.rows)) - Number(Boolean(a.rows))).map((unit) => {
      const { spec: [usi, kind, weight, name, score, dup], rows, owner } = unit;
      return { g: rows ? dropGroupShape(unit) : overlayShape(usi, kind, weight, name, score, owner), kind, dup: rows ? false : dup };
    });

    // draw weaker shapes first so the best move / main line stay on top; a candidate on the 指し手
    // comes right above it
    const order = { "best sub": 0, branch: 1, next: 2, best: 3 };
    const rank = ({ kind, dup }) => (dup && kind !== "next" ? 2.5 : order[kind]);
    const lights = [];
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const nextShape = shapes.find((x) => x.g && x.dup && x.kind === "next")?.g;
    shapes
      .filter((s) => s.g)
      .sort((x, y) => rank(x) - rank(y))
      .forEach(({ g, kind, dup }) => {
        svg.appendChild(g);
        if (dup && kind !== "next" && !still) lights.push(setupDupSweep(svg, g, nextShape));
      });
    // the light above every arrow, the labels above everything
    lights.filter(Boolean).forEach((l) => svg.appendChild(l));
    svg.querySelectorAll(".mv-label").forEach((l) => svg.appendChild(l));
    if (dupSweeps.length) drawDupSweeps();
  }

  return (geom, specs, position) => {
    state.geom = geom;
    state.specs = specs;
    state.parsed = position;
    renderOverlay();
  };
}
