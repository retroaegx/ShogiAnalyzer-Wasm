const canvasBlob = (canvas, type, quality) => new Promise((resolve, reject) => {
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("画像を作成できませんでした。")), type, quality);
});

async function encodeImage(canvas) {
  const blob = await canvasBlob(canvas, "image/jpeg", .86);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",", 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function wireShareDialog({ els, getPayload, renderImage, publish, showDialog, toast }) {
  let prepared, imageUrl, sequence = 0;
  const buttons = [els.shareLink, els.shareSave, els.shareCopy, els.shareNative, els.shareX, els.shareBsky];
  const canCopyImage = () => Boolean(navigator.clipboard?.write && typeof ClipboardItem !== "undefined");
  function canShareImage() {
    try {
      return Boolean(navigator.canShare?.({ files: [new File([], "shogi.png", { type: "image/png" })] }));
    } catch { return false; }
  }

  async function openShare() {
    const payload = getPayload();
    if (!payload) return;
    const id = ++sequence;
    prepared = null;
    els.shareImg.hidden = els.shareNote.hidden = els.shareLinkOption.hidden = els.shareLinkResult.hidden = true;
    els.shareLinkResult.value = "";
    els.shareStatus.hidden = false;
    els.shareStatus.textContent = "画像を作成しています…";
    els.shareText.value = [payload.title, payload.evaluation].filter(Boolean).join("　");
    els.shareNative.hidden = !canShareImage();
    els.shareCopy.hidden = !canCopyImage();
    els.shareWithLink.checked = true;
    els.shareLink.hidden = !navigator.clipboard?.writeText;
    buttons.forEach(button => { button.disabled = true; });
    showDialog(els.dlgShare);
    try {
      const canvas = await renderImage(payload);
      const blob = await canvasBlob(canvas, "image/png");
      if (id !== sequence) return;
      prepared = { canvas, blob, payload };
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageUrl = URL.createObjectURL(blob);
      els.shareImg.src = imageUrl;
      els.shareImg.hidden = false;
      els.shareStatus.hidden = true;
      els.shareLinkOption.hidden = false;
      buttons.forEach(button => { button.disabled = false; });
      describe();
    } catch (error) {
      if (id === sequence) els.shareStatus.textContent = error.message || "画像を作成できませんでした。";
    }
  }

  function describe() {
    els.shareNote.textContent = "リンクを知っている人に棋譜と解析結果を公開します。";
    els.shareNote.hidden = !els.shareWithLink.checked;
  }

  function showNote(message) {
    els.shareNote.textContent = message;
    els.shareNote.hidden = false;
  }

  function name() {
    return `shogi_${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.png`;
  }

  function saveImage({ blob }) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = name();
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }

  async function copyImage({ blob }) {
    if (!canCopyImage()) return false;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    } catch { return false; }
  }

  function publicUrl(share) {
    share.publication ??= encodeImage(share.canvas)
      .then(image => publish({ ...share.payload, image }))
      .then(({ path }) => new URL(path, location.origin).href)
      .catch(error => { share.publication = null; throw error; });
    return share.publication;
  }

  function intent(site, text, url) {
    const postText = [text, url].filter(Boolean).join("\n");
    const params = new URLSearchParams({ text: postText });
    return (site === "x" ? "https://x.com/intent/post?" : "https://bsky.app/intent/compose?") + params;
  }

  async function post(site) {
    const share = prepared;
    if (!share) return;
    const text = els.shareText.value.trim();
    if (!els.shareWithLink.checked) {
      const copying = copyImage(share);
      window.open(intent(site, text), "_blank", "noopener");
      const copied = await copying;
      if (!copied) saveImage(share);
      toast(copied ? "画像をコピーしました。投稿画面に貼り付けてください。" : "画像を保存しました。投稿画面で添付してください。");
      return;
    }

    // Reserve the window while the user gesture is active, then navigate after publishing.
    const tab = window.open("about:blank", "_blank");
    if (!tab) { showNote("投稿画面を開けませんでした。リンクをコピーできます。"); return; }
    tab.opener = null;
    showNote("公開リンクを作成しています…");
    try {
      tab.location.replace(intent(site, text, await publicUrl(share)));
      if (share === prepared) describe();
    } catch {
      tab.close();
      if (share === prepared) showNote("公開リンクを作成できませんでした。");
    }
  }

  els.shareBtn.onclick = openShare;
  els.shareWithLink.onchange = () => {
    els.shareLink.disabled = !els.shareWithLink.checked;
    els.shareLinkResult.hidden = true;
    describe();
  };
  els.shareSave.onclick = () => { if (prepared) saveImage(prepared); };
  els.shareCopy.onclick = async () => {
    if (!prepared) return;
    toast(await copyImage(prepared) ? "画像をコピーしました。" : "画像をコピーできませんでした。");
  };
  els.shareLink.onclick = async () => {
    const share = prepared;
    if (!share) return;
    const url = publicUrl(share);
    try {
      if (typeof ClipboardItem !== "undefined") {
        const data = url.then(text => new Blob([text], { type: "text/plain" }));
        // Browsers may reject the clipboard write before reading the promised payload.
        data.catch(() => {});
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
      } else await navigator.clipboard.writeText(await url);
      toast("公開リンクをコピーしました。");
    } catch {
      try {
        const link = await url;
        if (share === prepared) {
          const input = els.shareLinkResult;
          input.value = link;
          showNote("公開リンクを選択してコピーできます。");
          input.hidden = false;
          input.focus();
          input.select();
        }
      } catch {
        if (share === prepared) showNote("公開リンクを作成できませんでした。");
      }
    }
  };
  els.shareNative.onclick = async () => {
    if (!prepared) return;
    try {
      await navigator.share({ files: [new File([prepared.blob], name(), { type: "image/png" })], text: els.shareText.value.trim() });
    } catch (error) {
      if (error.name !== "AbortError") toast("共有できませんでした。");
    }
  };
  els.shareX.onclick = () => post("x");
  els.shareBsky.onclick = () => post("bluesky");
}
