export function renderPositionNavigation(current, last, currentPlayer) {
  const slider = document.getElementById("plySlider");
  slider.max = last;
  slider.value = current;
  slider.style.setProperty("--p", `${last ? current / last * 100 : 0}%`);
  document.getElementById("plyNow").textContent = current;
  document.getElementById("plyMax").textContent = last;
  document.getElementById("turnChip").textContent = currentPlayer === "sente" ? "▲先手番" : "△後手番";
}

export function wirePositionNavigation({ start, previous, next, end, seek, flip }) {
  document.getElementById("btnStart").onclick = start;
  document.getElementById("btnPrev").onclick = previous;
  document.getElementById("btnNext").onclick = next;
  document.getElementById("btnEnd").onclick = end;
  document.getElementById("plySlider").oninput = event => seek(event.currentTarget.valueAsNumber);
  document.getElementById("flipBtn").onclick = flip;
}

export function wireKifuDrawer({ modalBackground } = {}) {
  const toggle = document.getElementById("kifuDrawerBtn");
  const backdrop = document.getElementById("kifuBackdrop");
  const panel = document.getElementById("kifuCard");
  const close = document.getElementById("kifuDrawerClose");
  const setOpen = open => {
    const wasOpen = document.body.classList.contains("kifu-open");
    document.body.classList.toggle("kifu-open", open);
    backdrop.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (modalBackground) {
      for (const element of modalBackground) element.inert = open;
      if (open) {
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
      } else {
        panel.removeAttribute("role");
        panel.removeAttribute("aria-modal");
      }
      if (open) close.focus();
      else if (wasOpen) toggle.focus();
    }
  };
  toggle.onclick = () => setOpen(!document.body.classList.contains("kifu-open"));
  close.onclick = backdrop.onclick = () => setOpen(false);
  setOpen(false);
  return setOpen;
}
