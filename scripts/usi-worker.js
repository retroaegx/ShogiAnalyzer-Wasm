// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 retroaegx
// Standalone YaneuraOu worker. Commands across the worker boundary are USI text.
const singleThread = new URL(self.location.href).searchParams.get("mode") === "single";
const engineScript = singleThread ? "yaneuraou-single.js" : "yaneuraou.js";
importScripts("./" + engineScript);

let engine;
self.onmessage = async ({ data }) => {
  try {
    if (typeof data === "string") {
      if (engine) engine.postMessage(data);
      return;
    }
    if (data.type !== "load" || engine) return;
    engine = await YaneuraOu({
      locateFile: (name) => "/engine/" + name,
      mainScriptUrlOrBlob: new URL("./" + engineScript, self.location.href).href,
    });
    engine.addMessageListener((line) => self.postMessage(line));
    engine.FS.mkdir("/eval");
    for (const name of ["nn.bin", "progress.bin"]) {
      engine.FS.writeFile("/eval/" + name, new Uint8Array(data.files[name]));
    }
    engine.FS.writeFile("/eval/eval_options.txt", "FV_SCALE 24\n");
    self.postMessage({ type: "ready" });
  } catch (error) {
    self.postMessage({ type: "error", message: String(error) });
  }
};
