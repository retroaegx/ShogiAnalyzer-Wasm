import { kifPv } from "./shogi.js";

const $ = id => document.getElementById(id);

export function senteScore(line, sfen) {
  if (!line) return null;
  const sign = sfen.split(" ", 2)[1] === "b" ? 1 : -1;
  if (line.type === "cp") return sign * line.value;
  return sign * (line.value > 0 ? 1 : -1) * (32000 - Math.min(Math.abs(line.value), 999));
}

export function scoreText(line, sfen) {
  const value = senteScore(line, sfen);
  if (line.type === "mate") {
    const distance = Math.abs(line.value);
    return `${value > 0 ? "▲" : "△"}詰${distance && distance < 999 ? distance : ""}`;
  }
  return value > 0 ? "+" + value : String(value);
}

export function verdict(value) {
  const cp = Math.abs(value);
  const side = value > 0 ? "先手" : "後手";
  if (cp >= 30000) return side + "勝ち";
  if (cp < 150) return "互角";
  if (cp < 500) return side + "やや有利";
  if (cp < 1200) return side + "有利";
  if (cp < 2500) return side + "優勢";
  return side + "勝勢";
}

export function fmtNum(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}k`;
  return String(n);
}

function button(text, action) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.onclick = action;
  return element;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "/icons/ui.svg#i-" + name);
  svg.append(use);
  return svg;
}

export function renderEvaluation({ lines, sfen, previousTo, status, empty, enabled = false, live = false, batchPosition, play }) {
  const [best] = lines;
  const value = senteScore(best, sfen);
  const side = Math.abs(value) < 150 ? "even" : value > 0 ? "sente" : "gote";
  const summary = best ? verdict(value) : status;
  for (const id of ["evalScore", "miniScore"]) {
    if (!$(id)) continue;
    $(id).textContent = best ? scoreText(best, sfen) : "±0";
    $(id).classList.toggle("minus", value < 0);
    $(id).classList.toggle("no-score", !best);
  }
  for (const id of ["evalVerdict", "miniVerdict"]) {
    if (!$(id)) continue;
    $(id).textContent = summary;
    $(id).dataset.side = side;
  }
  const winRate = 100 / (1 + Math.exp(-value / 600));
  $("wrSente").textContent = Math.round(winRate) + "%";
  $("wrGote").textContent = (100 - Math.round(winRate)) + "%";
  $("wrFill").style.width = winRate.toFixed(1) + "%";
  $("winRate").classList.toggle("none", !best);
  if ($("miniDepth")) {
    $("miniDepth").textContent = best?.depth ? `${best.depth}/${best.seldepth || "-"}` : "";
    const firstMove = best?.pv[0] ? kifPv(best.pv.slice(0, 1), sfen, previousTo)[0]?.text : "";
    $("miniBest").replaceChildren();
    if (batchPosition) $("miniBest").append(element("small", "", "全解析"), `${batchPosition.index + 1}/${batchPosition.total}`);
    else if (firstMove) $("miniBest").append(element("small", "", "最善"), firstMove);
  }
  const meta = $("evalMeta");
  meta.replaceChildren();
  if (best) {
    const row = element("div", "meta-depth");
    if (!live && enabled) row.append(element("small", "meta-state", "自動停止"));
    else if (!live) row.append(element("small", "meta-state", "保存済み"));
    row.append(element("small", "", "深さ"), element("b", "", best.depth), element("span", "", `/${best.seldepth || "-"}`));
    if (live && best.time != null) row.append(element("small", "meta-time", `${(best.time / 1000).toFixed(1)}s`));
    meta.append(row);
    if (best.nodes) meta.append(element("div", "", `${fmtNum(best.nodes)} nodes${live && best.nps ? ` · ${fmtNum(best.nps)} nps` : ""}`));
  }

  $("pvHead").hidden = !lines.length;
  $("pvList").replaceChildren(...(lines.length ? lines.map(line => {
    const item = element("li", "pv");
    const movesText = kifPv(line.pv.slice(0, 14), sfen, previousTo).map(move => move.text);
    const [first, ...rest] = movesText;
    const text = scoreText(line, sfen);
    const moves = element("span", "pv-moves");
    moves.append(element("b", "", first ?? ""), element("span", "pv-continuation", rest.join(" ")));
    moves.title = movesText.join(" ");
    const metrics = element("span", "pv-metrics");
    metrics.append(element("span", "pv-depth", line.depth || "-"), element("span", "pv-nodes", line.nodes ? fmtNum(line.nodes) : "-"));
    const playButton = button("", () => play(line.pv[0]));
    playButton.className = "pv-play";
    playButton.disabled = !first;
    playButton.setAttribute("aria-label", first ? `${first}を指す` : "候補手を指す");
    playButton.append(icon("play"));
    item.append(element("span", "pv-idx", line.index), element("span", "pv-score " + (/^[-△]/.test(text) ? "minus" : "plus"), text),
      moves, metrics);
    if (play) item.append(playButton);
    return item;
  }) : [element("li", "pv-empty", empty)]));
}
