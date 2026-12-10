const FILE_TYPES = /\.(kif|kifu|ki2|ki2u|usi|sfen|txt)$/i;
const USI_MOVE = /^(?:[1-9][a-i][1-9][a-i]\+?|[PLNSGBR]\*[1-9][a-i])$/;
const FORMAT_NAMES = { kif: "KIF", kif2: "KI2", usi: "USI" };
const $ = id => document.getElementById(id);

function looksLikeKifu(text) {
  const value = text.trim();
  if (!value) return false;
  return /^(?:position\s+)?(?:startpos\b|sfen\s)/i.test(value) || /^(?:[^\s]+\/){8}/.test(value) ||
    value.split(/\s+/).every(move => USI_MOVE.test(move)) || /^(?:#kif|#ki2)/i.test(value) ||
    /[▲△☗☖]\s*(?:[１-９1-9][一二三四五六七八九1-9]|同)/.test(value) ||
    /手数-+指手|手合割|\+---------------------------\+/.test(value);
}

async function decodeFile(file) {
  if (file.size > 6_000_000) throw new Error("棋譜ファイルは6MB以下を指定してください。");
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("shift_jis").decode(bytes); }
}

export function wireKifuImport({ dialogs, closeLoadMenu, canImport, parse, load, toast }) {
  const input = $("importFile"), pasteTarget = $("pasteTarget"), dropzone = $("dropzone");
  let busy = false;
  const ready = () => !busy && canImport();

  async function open({ text = "", file = null, fromPaste = false, quiet = false }) {
    if (!ready()) return;
    busy = true;
    try {
      if (file) text = await decodeFile(file);
      if (quiet && !looksLikeKifu(text)) return;
      if (!text.trim()) throw new Error(fromPaste ? "クリップボードが空です。" : "ファイルが空です。");
      const filename = file?.name.replace(/\.usi\.txt$|\.[^.]+$/i, "") || "";
      const { format, game } = await parse(text, filename);
      if (!canImport()) return;
      await load(game, `${FORMAT_NAMES[format]}形式の棋譜を${fromPaste ? "貼り付けました" : "読み込みました"}。`);
    } catch (error) { toast(error.message); }
    finally { busy = false; }
  }

  $("importBtn").onclick = () => {
    closeLoadMenu();
    if (ready()) dialogs.showDialog($("dlgImport"));
  };
  input.onchange = () => {
    const [file] = input.files;
    input.value = "";
    if (!file) return;
    dialogs.closeDialog(null);
    open({ file });
  };
  $("pasteBtn").onclick = async () => {
    closeLoadMenu();
    if (!ready()) return;
    let text;
    try { text = await navigator.clipboard.readText(); }
    catch {
      dialogs.showDialog($("dlgPaste"));
      pasteTarget.focus();
      return;
    }
    open({ text, fromPaste: true });
  };
  pasteTarget.onbeforeinput = event => event.preventDefault();
  pasteTarget.onpaste = event => {
    event.preventDefault();
    dialogs.closeDialog(null);
    open({ text: event.clipboardData.getData("text/plain"), fromPaste: true });
  };

  window.addEventListener("paste", event => {
    if (dialogs.isDialogOpen() || document.querySelector("dialog[open]") || event.target.closest?.("input,textarea,select,[contenteditable]")) return;
    const file = [...(event.clipboardData?.files || [])].find(item => FILE_TYPES.test(item.name));
    const text = event.clipboardData?.getData("text/plain") || "";
    if (!file && !looksLikeKifu(text)) return;
    event.preventDefault();
    open({ file, text, fromPaste: !file, quiet: true });
  });
  window.addEventListener("dragover", event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = ready() ? "copy" : "none";
  });
  window.addEventListener("drop", event => {
    const files = [...event.dataTransfer.files];
    if (!files.length) return;
    event.preventDefault();
    const file = files.find(item => FILE_TYPES.test(item.name));
    if (!file || document.querySelector("dialog[open]")) return;
    if (dialogs.isDialogOpen() && $("dlgImport").hidden) return;
    if (!$("dlgImport").hidden) dialogs.closeDialog(null);
    open({ file, quiet: !dropzone.contains(event.target) });
  });
}
