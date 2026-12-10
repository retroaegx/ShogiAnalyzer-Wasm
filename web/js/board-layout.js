// Board geometry and responsive fitting from ShogiAnalyzer.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function createBoardLayout(els, onLayout, { shared = false } = {}) {
  const state = {};
  let coordinateMode = "overlay";
  let themeRequest = 0;

  async function loadTheme(theme) {
    const request = ++themeRequest;
    const t = theme;
    const reg = t.board_region;
    els.boardBg.src = t.background || "";
    try {
      await els.boardBg.decode();
    } catch {
      // fall back to defaults below
    }
    if (request !== themeRequest) return;
    const natW = els.boardBg.naturalWidth || 1000;
    const natH = els.boardBg.naturalHeight || 1000;
    // Grid line positions (image px). The drawn lines in the board images are not
    // perfectly uniform, so themes carry measured `grid_lines`; fall back to an even split.
    const even = (a, b) => Array.from({ length: 10 }, (_, i) => a + ((b - a) * i) / 9);
    const valid = (v) => Array.isArray(v) && v.length === 10 && v.every((n) => Number.isFinite(Number(n)));
    let xs;
    let ys;
    if (valid(t.grid_lines?.x) && valid(t.grid_lines?.y)) {
      xs = t.grid_lines.x.map(Number);
      ys = t.grid_lines.y.map(Number);
    } else if (reg?.start && reg?.end) {
      xs = even(Number(reg.start.x || 0), Number(reg.end.x || natW));
      ys = even(Number(reg.start.y || 0), Number(reg.end.y || natH));
    } else {
      xs = even(0, natW);
      ys = even(0, natH);
    }
    state.geom = { natW, natH, xs, ys, rx: xs[0], ry: ys[0], rw: xs[9] - xs[0], rh: ys[9] - ys[0] };
    const tracks = (v) => v.slice(1).map((n, i) => `${(n - v[i]).toFixed(2)}fr`).join(" ");
    els.boardGrid.style.gridTemplateColumns = tracks(xs);
    els.boardGrid.style.gridTemplateRows = tracks(ys);
    els.coordFiles.style.gridTemplateColumns = tracks(xs);
    els.coordRanks.style.gridTemplateRows = tracks(ys);
    els.boardOverlay.setAttribute("viewBox", `0 0 ${state.geom.rw} ${state.geom.rh}`);
    const grid = t.grid || {};
    els.boardGrid.classList.toggle("draw-lines", Boolean(grid.show));
    if (grid.color) els.boardGrid.style.setProperty("--grid-color", grid.color);
    layoutBoard();
  }

  function isMobile() {
    return window.matchMedia("(max-width: 900px)").matches;
  }

  function placeMiniEval(inCtl) {
    const mini = els.miniEval;
    if (inCtl && mini.parentElement !== els.analysisCtl) els.analysisCtl.insertBefore(mini, els.analyzeAllBtn);
    else if (!inCtl && mini.parentElement !== els.navbar) els.navbar.appendChild(mini);
  }

  // phones: smallest scale of the top bar / panels, and the least graph height worth showing
  const PHONE_ZOOM_MIN = 0.62;
  const PHONE_GRAPH_MIN = 76;
  // tall phones: the graph stops growing at this share of the screen width; the height beyond that
  // makes the stands taller (up to PHONE_STAND_MAX of a square instead of 0.82)
  const PHONE_GRAPH_MAX_W = 0.3;
  const PHONE_STAND_K = 0.82;
  const PHONE_STAND_MAX = 1.35;
  const PHONE_ZOOM_MAX = 1.35;
  // the top bar grows less than the panels (its title must not get cut)
  const PHONE_TOP_ZOOM_MAX = 1.1;

  function layoutBoard() {
    const g = state.geom;
    if (!g) return;
    const root = document.documentElement;
    // Measure with the original controls first, so their visual compacting never resizes the board.
    root.classList.remove("desktop-nav-compact");
    const frac = g.rw / g.natW; // region width relative to image
    const cellPerBs = frac / 9;
    const mobile = isMobile();
    // coordinate band: a fraction of a square, clamped (slimmer on phones)
    const coordRatio = mobile ? 0.34 : 0.42;
    const coordMin = mobile ? 11 : 14;
    const coordMax = mobile ? 16 : 26;
    // only "outside" reserves a band next to the board; "overlay" draws on the board frame
    const coordsOutside = coordinateMode === "outside";
    const coordK = coordsOutside ? cellPerBs * coordRatio : 0;

    let bs;
    let phoneStandK = PHONE_STAND_K;
    if (shared && mobile) {
      const area = els.boardArea;
      const main = area.parentElement;
      const side = main.querySelector(".side");
      const uiHeight = [...area.children].reduce((height, item) => item === els.boardStage ? height : height + item.offsetHeight, 0);
      const coord = coordsOutside ? coordMax : 0;
      const available = main.clientHeight - side.offsetHeight - uiHeight - coord - 6;
      if (main.clientHeight < 470) phoneStandK = 0.68;
      bs = Math.min(area.clientWidth - coord, available / (g.natH / g.natW + 2 * cellPerBs * phoneStandK));
    } else if (shared) {
      const stands = 2 * cellPerBs * 1.9;
      const width = els.boardArea.clientWidth - 24 - (coordsOutside ? coordMin : 0);
      const height = els.boardArea.clientHeight - els.navbar.offsetHeight - 42;
      bs = Math.min(width / (1 + stands + coordK), height / (g.natH / g.natW + coordK));
    } else if (mobile) {
      // Phone: nothing scrolls and the panels touch. The board takes the full screen width; the top
      // bar and the panels under it (move buttons, 候補手 row) scale down with CSS zoom until board,
      // stands, panels and a readable graph all fit. Screens too short for that (iPhone SE in the
      // browser…) drop the graph instead. Height to spare goes to taller stands, then (tall phones)
      // to larger panels; the graph itself stops at PHONE_GRAPH_MAX_W of the width.
      const main = els.boardArea.parentElement;
      const ana = document.querySelector(".analysis-card");
      // short phones (iPhone SE…): one row less. The 解析 summary moves from under the move buttons
      // into the 候補手 row, where 候補手 becomes a pull-down.
      // Account for browser chrome and narrow screens without collapsing the full layout early.
      const compact = window.innerHeight < main.clientWidth * 1.17 + 195;
      root.classList.toggle("phone-compact", compact);
      placeMiniEval(compact);
      els.boardStage.classList.remove("stands-side");
      const setZoom = (zoom) => {
        root.style.setProperty("--ui-zoom", zoom.toFixed(3));
        root.style.setProperty("--top-zoom", Math.min(zoom, PHONE_TOP_ZOOM_MAX).toFixed(3));
      };
      const fit = (zoom, graphH, standK) => {
        setZoom(zoom);
        root.classList.toggle("phone-no-graph", !graphH);
        const ms = getComputedStyle(main);
        const mainH = main.clientHeight - parseFloat(ms.paddingTop) - parseFloat(ms.paddingBottom);
        const navH = els.boardArea.querySelector(".navbar").getBoundingClientRect().height || 54;
        const anaH = ana ? ana.getBoundingClientRect().height : 0;
        const availW = main.clientWidth;
        // panels touch each other (no gaps on phones); 2px of slack against rounding
        const availH = mainH - navH - anaH - graphH - 2;
        const coordPx = coordsOutside ? Math.max(coordMin, Math.min(coordMax, (availW * cellPerBs * coordRatio) / (1 + coordK))) : 0;
        const w = availW - coordPx;
        const denom = g.natH / g.natW + 2 * cellPerBs * standK;
        const fitH = (availH - coordPx) / denom;
        // spare: height left once the full-width board, its stands and the graph are placed
        return { bs: Math.min(w, fitH), full: fitH >= w, w, spare: Math.max(0, (fitH - w) * denom) };
      };
      // largest zoom in lo…hi at which the board is full width
      const best = (lo, hi, graphH, standK) => {
        let r = fit(hi, graphH, standK);
        if (r.full) return { ...r, zoom: hi };
        r = fit(lo, graphH, standK);
        if (!r.full) return { ...r, zoom: lo };
        for (let i = 0; i < 7; i++) {
          const mid = (lo + hi) / 2;
          if (fit(mid, graphH, standK).full) lo = mid;
          else hi = mid;
        }
        return { ...fit(lo, graphH, standK), zoom: lo };
      };
      const graphMax = Math.round(main.clientWidth * PHONE_GRAPH_MAX_W);
      let r = best(PHONE_ZOOM_MIN, 1, PHONE_GRAPH_MIN, PHONE_STAND_K);
      // the graph only when the board stays (nearly) full width
      const graph = r.bs >= r.w * 0.95;
      if (!graph) r = best(PHONE_ZOOM_MIN, 1, 0, PHONE_STAND_K);
      let toStands = graph ? Math.max(0, PHONE_GRAPH_MIN + r.spare - graphMax) : r.spare;
      if (graph && r.zoom >= 1 && fit(1, graphMax, PHONE_STAND_MAX).full) {
        // tall phones (Pro Max…): stands at their largest and the graph at its cap still leave
        // room, so the top bar and panels grow (up to PHONE_ZOOM_MAX) instead of the graph
        r = best(1, PHONE_ZOOM_MAX, graphMax, PHONE_STAND_MAX);
        toStands = Infinity;
      }
      bs = r.bs;
      const cellPx = Math.floor(bs) * cellPerBs;
      phoneStandK = clamp(PHONE_STAND_K + toStands / 2 / cellPx, PHONE_STAND_K, PHONE_STAND_MAX);
      // fit() left its last trial values behind: apply the chosen ones
      setZoom(r.zoom);
      root.classList.toggle("phone-no-graph", !graph);
    } else {
      root.style.setProperty("--ui-zoom", "1");
      root.style.setProperty("--top-zoom", "1");
      root.classList.remove("phone-no-graph", "phone-compact");
      placeMiniEval(false);
      const area = els.boardArea.getBoundingClientRect();
      const nav = els.navbar.getBoundingClientRect().height || 54;
      els.boardStage.classList.remove("stands-side");
      const standK = cellPerBs * 1.9; // matches --stand-w (fixed 2-column stands)
      const fixedW = 2 * 12; // gaps between the two stands and board
      const bsW = (area.width - fixedW) / (1 + 2 * standK + coordK);
      const bsH = (area.height - nav - 14) / (1 + coordK);
      bs = Math.min(bsW, bsH);
    }
    root.classList.toggle("desktop-nav-compact", !mobile);
    bs = Math.floor(clamp(bs, mobile ? (shared ? 72 : 160) : 220, 1400));
    const scale = bs / g.natW;
    const cell = (g.rw * scale) / 9;
    const coord = coordsOutside ? Math.round(clamp(cell * coordRatio, coordMin, coordMax)) : 0;
    // overlay: font from the square size; strips at least as wide as the text
    const covFont = Math.round(clamp(cell * 0.22, 9, 14));
    const rightMargin = bs - (g.rx + g.rw) * scale;
    root.style.setProperty("--cov-font", `${covFont}px`);
    // strips a little narrower than the frame margin: the text sits slightly toward the outer edge
    root.style.setProperty("--cov-x", `${Math.max(rightMargin * 0.84, covFont * 1.1)}px`);
    root.style.setProperty("--cov-y", `${Math.max(g.ry * scale * 0.84, covFont * 1.05)}px`);
    root.style.setProperty("--bs", `${bs}px`);
    root.style.setProperty("--stand-k", phoneStandK.toFixed(3));
    root.style.setProperty("--cell", `${cell}px`);
    root.style.setProperty("--coord", `${coord}px`);
    root.style.setProperty("--rl", `${g.rx * scale}px`);
    root.style.setProperty("--rt", `${g.ry * scale}px`);
    root.style.setProperty("--rw", `${g.rw * scale}px`);
    root.style.setProperty("--rh", `${g.rh * scale}px`);
    els.board.style.height = `${Math.round(g.natH * scale)}px`;
    onLayout(state.geom);
  }
  return { loadTheme, layout: layoutBoard, setCoordinateMode(value) { coordinateMode = value; } };
}
