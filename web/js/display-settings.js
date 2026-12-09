import { UI_THEMES, THEME_NAMES } from "./theme_catalog.js";

const STORAGE_KEY = "shogi-wasm-display";
const switches = {
  optLegal: "showLegal", optLastMove: "showLast", optBestMove: "showCandidates",
  optNextMove: "showNext", optArrowLabels: "showLabels",
};
const defaults = {
  uiTheme: "emerald", boardTheme: "kaya_sansui", pieceTheme: "mokume", coords: "overlay",
  showLegal: true, showLast: true, showNext: true, showCandidates: true, showLabels: true,
};
const $ = id => document.getElementById(id);

function part(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

export async function displaySettings(board, onChange) {
  const response = await fetch("/board-theme/config.json");
  if (!response.ok) throw new Error("盤と駒の設定を読み込めませんでした。");
  const config = await response.json();
  let preferences = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    preferences = { ...preferences, ...saved };
    if (saved?.showCoords === false && !saved?.coords) preferences.coords = "off";
    delete preferences.showCoords;
  } catch {}

  const groups = [
    ["uiThemeChoices", "uiTheme", UI_THEMES, theme => theme.id, theme => theme.name, (thumb, theme) => {
      const mock = part("span", "ui-mock");
      mock.dataset.theme = theme.id;
      for (const name of ["m-save", "m-board", "m-card", "m-title", "m-score", "m-bar", "m-line"]) mock.append(part("i", name));
      thumb.append(mock);
    }],
    ["bgChoices", "boardTheme", config.background_sets, theme => theme.name, theme => THEME_NAMES[theme.displayName] || theme.name,
      (thumb, theme) => { thumb.style.backgroundImage = `url("${theme.background}")`; }],
    ["pieceChoices", "pieceTheme", config.piece_sets, theme => theme.name, theme => THEME_NAMES[theme.displayName] || theme.name,
      (thumb, theme) => {
        const set = theme.pieces.sente || theme.pieces;
        const img = part("img");
        img.src = set.king || set.rook;
        img.alt = "";
        thumb.append(img);
      }],
  ];

  for (const [id, key, themes, value, label, preview] of groups) {
    if (!themes.some(theme => value(theme) === preferences[key])) preferences[key] = defaults[key];
    $(id).replaceChildren(...themes.map(theme => {
      const button = part("button", "theme-opt");
      button.type = "button";
      button.dataset.value = value(theme);
      const thumbnail = part("span", "thumb");
      preview(thumbnail, theme);
      button.append(thumbnail, part("span", "", label(theme)));
      button.onclick = () => update(key, value(theme));
      return button;
    }));
  }
  for (const [id, key] of Object.entries(switches)) {
    $(id).checked = preferences[key] !== false;
    $(id).onchange = () => update(key, $(id).checked);
  }
  const coordinates = [...$("optCoordsSeg").querySelectorAll("button")];
  for (const button of coordinates) button.onclick = () => update("coords", button.dataset.v);
  if (!coordinates.some(button => button.dataset.v === preferences.coords)) preferences.coords = defaults.coords;

  function update(key, value) {
    preferences[key] = value;
    return apply();
  }

  async function apply() {
    const current = { ...preferences };
    const theme = UI_THEMES.find(item => item.id === current.uiTheme);
    document.documentElement.dataset.theme = theme.id;
    document.querySelector('meta[name="theme-color"]').content = theme.themeColor;
    for (const [id, key] of groups) {
      for (const button of $(id).children) {
        const selected = button.dataset.value === current[key];
        button.classList.toggle("on", selected);
        button.setAttribute("aria-pressed", String(selected));
      }
    }
    for (const button of coordinates) {
      const selected = button.dataset.v === current.coords;
      button.classList.toggle("on", selected);
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(selected));
    }
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch {}
    await board.theme(config.background_sets.find(item => item.name === current.boardTheme),
      config.piece_sets.find(item => item.name === current.pieceTheme), current);
    onChange(preferences);
  }

  await apply();
}
