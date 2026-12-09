# やねうら王 Wasmの再ビルド

- 上流: https://github.com/yaneurao/YaneuraOu
- 対応リビジョン: `40e267631e1b94b42bfd85c99317afc15d6c4562`
- ライセンス: GNU General Public License version 3。展開後の `source/LICENSE` を参照してください。
- 追加アダプター: `scripts/usi-worker.js`。やねうら王のモジュールをWorker内で起動し、UIとはUSIのテキスト行で通信します。同ファイルはGPL-3.0-onlyです。

このアーカイブを展開し、Emscripten 3.1.43、make、Python 3を用意します。アーカイブのルートで以下を実行します。

```bash
mkdir -p output
cp scripts/usi-worker.js output/
git -C source apply ../scripts/browser-workers.patch
git -C source apply ../scripts/browser-single-thread.patch
cd source/source
for mode in single threaded; do
  if [ "$mode" = single ]; then name=yaneuraou-single; single=1; else name=yaneuraou; single=0; fi
  make -j4 normal COMPILER=em++ PYTHON=python3 TARGET_CPU=WASM \
    YANEURAOU_EDITION=YANEURAOU_ENGINE_SFNN_ka2_2048_8_64_progress8 \
    EVAL_EMBEDDING=OFF EM_INITIAL_MEMORY_SIZE=67108864 WASM_SINGLE_THREAD="$single" \
    OBJDIR="../../obj-$mode" TARGET="../../output/$name.js"
done
```

評価関数を実行時に配置するので、ビルドには評価関数ファイルは不要です。評価関数は別途MITライセンスで配布されています。
