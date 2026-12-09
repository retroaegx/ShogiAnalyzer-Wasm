const STORAGE_KEY = "shogi-wasm-install-prompt";
const TWO_WEEKS = 14 * 24 * 60 * 60 * 1000;
let pendingPrompt;
let installed = false;
let update = () => {};

// The browser can announce installability while the account and board are still loading.
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  pendingPrompt = event;
  update();
});
window.addEventListener("appinstalled", () => {
  installed = true;
  pendingPrompt = null;
  update();
});

function helpForBrowser() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios) return "ブラウザの共有メニューから「ホーム画面に追加」を選んでください。";
  if (/Android/.test(ua)) return "ブラウザのメニュー（⋮）から「アプリをインストール」または「ホーム画面に追加」を選んでください。";
  if (/Edg\//.test(ua)) return "Edgeのメニューから「アプリ」→「このサイトをアプリとしてインストール」を選んでください。";
  if (/Chrome\//.test(ua)) return "Chromeのアドレスバーにあるインストールアイコン、またはメニューの「ShogiAnalyzer Wasm をインストール」を選んでください。";
  if (/Macintosh.*Version\/.*Safari/.test(ua)) return "Safariの「ファイル」メニューから「Dockに追加」を選んでください。";
  return "";
}

export function setupInstallSuggestion(isDialogOpen) {
  const $ = id => document.getElementById(id);
  const card = $("installCard"), body = $("installBody"), go = $("installGo");
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone || !window.isSecureContext) return;

  const help = helpForBrowser();
  // Chromium reports eligibility through beforeinstallprompt, including whether it is installed.
  const browserReportsInstallability = /Chrome\//.test(navigator.userAgent) && !/iPhone|iPad|iPod/.test(navigator.userAgent);
  let saved;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch {}
  let dismissed = saved === "never" || Number(saved) > Date.now();
  let timer = 0;
  const hide = () => { card.hidden = true; };
  function dismiss(value) {
    dismissed = true;
    try { localStorage.setItem(STORAGE_KEY, value); } catch {}
    hide();
  }
  function show() {
    if (installed || (!pendingPrompt && !help)) return;
    body.textContent = pendingPrompt ? "アプリに追加すると、アイコンからすぐに開けます。" : help;
    card.hidden = false;
  }
  function suggest() {
    timer = 0;
    if (installed || dismissed || (!pendingPrompt && browserReportsInstallability)) return;
    if (isDialogOpen() || document.hidden) timer = setTimeout(suggest, 3000);
    else show();
  }
  update = () => {
    const available = !installed && Boolean(pendingPrompt || help);
    $("installBtn").hidden = $("menuInstall").hidden = !available;
    go.hidden = installed || !pendingPrompt;
    if (!available) hide();
    else if (!card.hidden) show();
    else if ((pendingPrompt || !browserReportsInstallability) && !dismissed && !timer) timer = setTimeout(suggest, 6000);
  };
  $("installBtn").onclick = show;
  $("installLater").onclick = () => dismiss(String(Date.now() + TWO_WEEKS));
  $("installNever").onclick = () => dismiss("never");
  go.onclick = async () => {
    const event = pendingPrompt;
    if (!event) return;
    pendingPrompt = null;
    go.hidden = true;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === "accepted") installed = true;
      else dismiss(String(Date.now() + TWO_WEEKS));
    } catch {
      // Use the browser menu instructions when its native prompt is no longer available.
      if (help) { show(); $("installLater").focus(); }
    }
    update();
  };
  update();
}
