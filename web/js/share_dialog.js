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
    els.shareImg.hidden = els.shareNote.hidden = els.shareLinkOption.hidden = true;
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
    els.shareNote.hidden = false;
    els.shareNote.textContent = els.shareWithLink.checked
      ? "リンクを知っている人は、表示中の棋譜を最初から最後まで再生できます。棋譜名・コメント・別の分岐は公開されません。古いリンクは削除される場合があります。"
      : "投稿画面で画像を貼り付けるか、保存した画像を添付してください。";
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
      window.open(intent(site, text), "_blank", "noopener");
      const copied = await copyImage(share);
      if (!copied) saveImage(share);
      toast(copied ? "画像をコピーしました。投稿画面に貼り付けてください。" : "画像を保存しました。投稿画面で添付してください。");
      return;
    }

    // Start clipboard access before the popup can take focus.
    const copying = site === "x" ? copyImage(share) : null;
    // Reserve the window while the user gesture is active, then navigate after publishing.
    const tab = window.open("about:blank", "_blank");
    if (!tab) { els.shareNote.textContent = "投稿画面を開けませんでした。「リンクをコピー」も使えます。"; return; }
    tab.opener = null;
    els.shareNote.textContent = "公開リンクを作成しています…";
    try {
      const url = await publicUrl(share);
      const copied = copying && await copying;
      tab.location.replace(intent(site, text, url));
      if (share === prepared) {
        if (copying) {
          els.shareNote.textContent = copied
            ? "盤面画像をコピーしました。Xで画像が表示されない場合は、投稿欄に貼り付けてください。"
            : "Xで画像が表示されない場合は、「画像を保存」で保存した画像を投稿に添付できます。";
        } else describe();
      }
    } catch {
      tab.close();
      if (share === prepared) els.shareNote.textContent = "公開リンクを作成できませんでした。もう一度お試しください。";
    }
  }

  els.shareBtn.onclick = openShare;
  els.shareWithLink.onchange = () => {
    els.shareLink.disabled = !els.shareWithLink.checked;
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
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": url.then(text => new Blob([text], { type: "text/plain" })) })]);
      } else await navigator.clipboard.writeText(await url);
      toast("公開リンクをコピーしました。");
    } catch {
      try {
        const link = await url;
        if (share === prepared) {
          const input = document.createElement("input");
          input.className = "field";
          input.readOnly = true;
          input.setAttribute("aria-label", "公開リンク");
          input.value = link;
          els.shareNote.replaceChildren(input);
          input.select();
        }
      } catch {
        if (share === prepared) els.shareNote.textContent = "公開リンクを作成できませんでした。";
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
