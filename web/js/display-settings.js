import { UI_THEMES, THEME_NAMES } from "./theme_catalog.js";

const STORAGE_KEY = "shogi-wasm-display";
const switches = ["showCoords", "showLegal", "showNext", "showCandidates"];
const defaults = { uiTheme: "emerald", boardTheme: "kaya_sansui", pieceTheme: "mokume",
  showCoords: true, showLegal: true, showNext: true, showCandidates: true };

export async function displaySettings(board, onChange) {
  const response = await fetch("/board-theme/config.json");
  if (!response.ok) throw new Error("盤と駒の設定を読み込めませんでした。");
  const config = await response.json();
  let preferences = { ...defaults };
  try { preferences = { ...preferences, ...JSON.parse(localStorage.getItem(STORAGE_KEY)) }; } catch {}

  const group = {
    uiTheme: UI_THEMES.map(theme => [theme.id, theme.name]),
    boardTheme: config.background_sets.map(theme => [theme.name, THEME_NAMES[theme.displayName] ?? theme.name]),
    pieceTheme: config.piece_sets.map(theme => [theme.name, THEME_NAMES[theme.displayName] ?? theme.name]),
  };
  for (const [id, values] of Object.entries(group)) {
    const select = document.getElementById(id);
    select.replaceChildren(...values.map(([value, label]) => new Option(label, value)));
    select.value = values.some(([value]) => value === preferences[id]) ? preferences[id] : defaults[id];
  }
  for (const id of switches) document.getElementById(id).checked = preferences[id] !== false;

  async function apply() {
    preferences = Object.fromEntries([
      ...Object.keys(group).map(id => [id, document.getElementById(id).value]),
      ...switches.map(id => [id, document.getElementById(id).checked]),
    ]);
    const theme = UI_THEMES.find(item => item.id === preferences.uiTheme);
    document.documentElement.dataset.theme = theme.id;
    document.querySelector('meta[name="theme-color"]').content = theme.themeColor;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)); } catch {}
    await board.theme(config.background_sets.find(item => item.name === preferences.boardTheme),
      config.piece_sets.find(item => item.name === preferences.pieceTheme), preferences);
    onChange(preferences);
  }

  for (const id of [...Object.keys(group), ...switches]) {
    document.getElementById(id).onchange = apply;
  }
  await apply();
}
