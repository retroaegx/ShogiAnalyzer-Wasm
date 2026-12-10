# ShogiAnalyzer Wasm

Googleでログインし、PC・スマホのブラウザ内で棋譜を検討するShogiAnalyzerの派生版です。サーバーは認証、棋譜・解析結果の保存、画面とエンジンファイルの配信を担当します。解析はブラウザのWeb Workerで実行します。

## できること

PC・スマホの画面、テーマ、駒台と盤の座標、候補手の矢印表示は元の ShogiAnalyzer の画面を使用しています。エンジンの実行、Googleログイン、棋譜と作業状態の保存はWasm版の処理に接続しています。

- 盤面操作、持駒、成・不成、分岐、局面コメント
- KIF・KI2・USI・SFENの読み込み。ファイルを選択、ドラッグ＆ドロップ、またはクリップボードから貼り付け
- 常時解析、全解析、複数候補手と読み筋、評価値グラフ
- 局面画像の保存と共有。X・Blueskyに投稿できる公開リンクから、ログインせずに選択中の棋譜を最初から再生し、駒を動かせます
- 棋譜と解析結果をGoogleアカウント別にサーバー保存し、PC・スマホで同じ棋譜を参照

新規作成時に平手・駒落ちを選べます。駒落ちや盤面図付きのKIFも読み込めます。読み込み時はサーバーで棋譜を変換し、確認後に作業中の棋譜として開きます。KIFの終了情報・対局者・消費時間は保持しません。

## 運営者の初回セットアップ

準備するものは Python 3.10以降、Git、make、Bash です。WindowsでエンジンをビルドするときはWSL 2のUbuntuを使います（Ubuntu内にGit、make、Python 3が必要）。macOSはCommand Line Toolsを入れてください。EmscriptenがPATHに見つからない場合、初回だけセットアップがSDKをダウンロードします。

1. [Google Cloud Console](https://console.cloud.google.com/apis/credentials) で OAuth クライアントの種類を **ウェブ アプリケーション** にして作成します。必要に応じて同意画面とテストユーザーを設定してください。
2. 「承認済みのリダイレクト URI」に **`公開URL/auth/callback`** を登録します。ローカル確認なら `http://localhost:31478/auth/callback`。ブラウザで開くURLも同じホスト名とポートにします。
3. 仮想環境を作り、依存パッケージを入れてセットアップします。公開URL、Google OAuthの**クライアントIDとクライアントシークレット**を入力します。GoogleのIDトークンは利用者のログイン時に発行されます。

### Windows（PowerShell）

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade "pip>=26.3"
.\.venv\Scripts\python.exe -m pip install --upgrade -r requirements.txt
.\.venv\Scripts\python.exe setup.py
.\.venv\Scripts\python.exe serve.py
```

### Linux・macOS

```bash
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade "pip>=26.3"
.venv/bin/python -m pip install --upgrade -r requirements.txt
.venv/bin/python setup.py
.venv/bin/python serve.py
```

初回の `setup.py` がやねうら王の固定リビジョンを公式GitHubから取得し、つようら王11micro対応のWasmをビルドします。評価関数は同じリポジトリの [model-downloadsブランチ](https://github.com/retroaegx/ShogiAnalyzer-Wasm/tree/model-downloads) で管理します。セットアップを中断した場合は再実行できます。エンジンだけを入れ直す場合は、Linux・macOSまたはWSLで `bash scripts/install-engine.sh` を実行します。初回のSDK取得は数百MBになる場合があります。これは運営者側のビルド用で、利用者のブラウザに配信するエンジンは約1.1MBです。

公開環境ではHTTPSのリバースプロキシを `serve.py` に接続します。プロキシは公開URLのホスト名を `Host` ヘッダーに渡してください。解析画面の `Cross-Origin-Opener-Policy` と `Cross-Origin-Embedder-Policy` は、スレッド対応のWasmを使うため保持してください。共有メモリを利用できないブラウザでは、同じ評価関数を使うシングルスレッド版を選びます。旧版から更新した場合は、`bash scripts/install-engine.sh` で両方をビルドし直してください。OAuthコールバックの認可コードを残さないよう、前段のプロキシやAPMでも認証URLのクエリ・Cookie・レスポンスの記録を無効にしてください。外部公開する際は、前段でも接続・認証リクエストの頻度とタイムアウトを制限し、データ保存先の空き容量を監視してください。

実行アカウントだけが `instance/` を読み取れるようにします。`instance/config.json` にはOAuthシークレットと署名鍵があり、`instance/records.sqlite3` には棋譜・解析結果が入ります。バックアップ時は、サーバーを停止して両方を保存するか、SQLiteのバックアップ機能でDBを取得してください。署名鍵を変更すると既存の棋譜を照合できなくなります。

## 利用者の初回起動

1. 公開URLを開き、「Googleでログイン」を押します。アプリ独自のログインパスワードはありません。
2. 「評価関数をダウンロード（約4.9MB）」を押します。ブラウザはGitHubの公開URLから固定コミットの `nn.bin` と `progress.bin` を直接取得し、SHA-256を照合してIndexedDBに保存します。
3. 棋譜を開き、常時解析や全解析を実行します。「保存」を押すと、現在の棋譜と解析結果が棋譜一覧に保存されます。評価関数は同一ブラウザ・同一アドレスで再利用できます。
4. 作業中の盤面は、表示中の局面や分岐、解析結果とともに同じアカウントの作業状態として同期します。タブを切り替えたり別のアプリに移ったりすると解析を停止します。手動停止・中止、解析完了、画面を離れたときに、その時点の状態をサーバーと同期します。次に開いたときは作業中の局面から再開できます。同期できなかった状態は、ブラウザの保存領域が使える場合に同じブラウザへ一時保存します。

エンジン設定（全解析の秒数と候補手数）と表示設定は、Googleアカウントごとに保存します。同じアカウントでログインすると、PCとスマホに引き継がれます。全解析の初期値は1局面あたり1秒です。秒数は変更時に自動保存され、エンジン設定の「保存」ボタンでも保存できます。

## プライバシーと保存期間

- Googleの認可コードをサーバーで交換し、IDトークンと `nonce` を検証します。認証で要求するスコープは `openid` です。アプリはメール、プロフィール、Googleの生の`sub`、Googleトークンを保存・ログ出力しません。
- 照合には検証済みの `sub` からサーバーの秘密鍵で計算したアプリ専用の仮名IDを使います。ログインCookieの有効期間は発行から30日間です。ログアウトすると、そのログインで発行されたCookieがサーバー側でも失効します。
- 棋譜・コメント・解析結果は仮名IDごとに保存します。保存期限はなく、同じGoogleアカウントでログインした端末から開けます。保存容量の上限は1棋譜8 MiB、1アカウント128 MiBです。棋譜一覧の「削除」で棋譜と解析結果を削除できます。旧版から再登録されないよう保持する削除済みIDを含めて、1アカウント20,000件までです。
- 棋譜一覧とは別に、作業中の盤面を1アカウントにつき1件、8 MiBまで保管します。
- 旧版の端末内データは、同じURL・ブラウザで該当のGoogleアカウントにログインすると移行します。ブラウザ内に残っている分が対象です。同じ棋譜がサーバーにあるときはサーバー側を優先します。

## ライセンス

| 対象 | ライセンス・著作権 |
| --- | --- |
| アプリ本体・盤面コード | [MIT License](LICENSE)、Copyright (c) 2026 retroaegx。元の [ShogiAnalyzer](https://github.com/retroaegx/ShogiAnalyzer) の素材・コードを使用 |
| やねうら王とWorkerアダプター | GPLv3。エンジンは独立したWorkerで実行し、棋譜UIとの通信は標準USIのテキスト行。管理用のビルド手順は [ENGINE-BUILD.md](licenses/ENGINE-BUILD.md) |
| つようら王11micro | [MIT License](licenses/TSUYOURAOU-MIT.txt)、やねうら王プロジェクト。[作者の配布元](https://yaneurao.fanbox.cc/posts/12761272) |

ShogiAnalyzer Wasmのアプリ本体は **MIT License** です。ビルド済みのやねうら王エンジンはアプリのリポジトリに同梱せず、運営者が初回セットアップを実行したときに[やねうら王の公式GitHub](https://github.com/yaneurao/YaneuraOu)からソースを取得し、Wasmにビルドします。エンジンとWorkerアダプターには **GPLv3** が適用されます。エンジンは独立したWorkerで動作し、MIT Licenseのアプリ本体とは標準USIのテキストメッセージで通信します。

ビルドしたエンジンをブラウザへ配信する運用では、GPLv3の配布条件に対応するため、公開環境の `/license` からGPLv3全文と**配信中のWasmに対応するソースコード、パッチ、Workerアダプター、ビルド手順**を提供します。GPLv3の配布条件は[GNU GPLv3の第6節](https://www.gnu.org/licenses/gpl-3.0.html#section6)を参照してください。

ボード・駒・アイコンは既存のShogiAnalyzerの自作・AI生成素材です。GoogleログインはGoogleのサービスを利用します。

## 開発時のテスト

`python -m pip install -r requirements-test.txt` を実行後、`python -m unittest discover -s tests` で認証・棋譜保存を検証します。棋譜形式とUSIのテストは Node.js 20以降で `npm test` を実行します。
