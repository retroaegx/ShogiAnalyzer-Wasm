import { DEFAULT_START_SFEN } from "./vendor/sfen.js";

export async function copyKifu(text, start, notify) {
  try {
    await navigator.clipboard.writeText(text);
    notify(start === DEFAULT_START_SFEN ? "KIFをコピーしました。" : "USIをコピーしました。");
  } catch {
    notify("棋譜をコピーできませんでした。");
  }
}
