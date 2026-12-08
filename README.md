# ShogiAnalyzer Web

Googleでログインし、PC・スマホのブラウザ内で棋譜を検討するShogiAnalyzerの派生版です。サーバーはログインと画面、エンジンファイルの配信を担当します。解析はブラウザのWeb Workerで実行します。

## できること

- 盤面操作、持駒、成・不成、分岐、局面コメント
- 平手のKIFと移動元座標のある手の読み込み、SFEN・USI、KIFの書き出し
- 常時解析、全解析、複数候補手と読み筋、評価値グラフ
- 同じブラウザ・同じGoogleアカウントでの、期限付き棋譜・解析キャッシュ

棋譜の同期は実装していません。端末間で棋譜を移すには書き出したファイルを使います。駒落ちや盤面図付き棋譜は、初期局面をSFENにしてUSIで読み込めます。KI2には対応していません。KIFの終了情報・対局者・消費時間は保持しません。

## 運営者の初回セットアップ

準備するものは Python 3.10以降、Git、make、Bash です。WindowsでエンジンをビルドするときはWSL 2のUbuntuを使います（Ubuntu内にGit、make、Python 3が必要）。macOSはCommand Line Toolsを入れてください。EmscriptenがPATHに見つからない場合、初回だけセットアップがSDKをダウンロードします。

1. [Google Cloud Console](https://console.cloud.google.com/apis/credentials) で OAuth クライアントの種類を **ウェブ アプリケーション** にして作成します。必要に応じて同意画面とテストユーザーを設定してください。
2. 「承認済みのリダイレクト URI」に **`公開URL/auth/callback`** を登録します。ローカル確認なら `http://localhost:31478/auth/callback`。ブラウザで開くURLも同じホスト名とポートにします。
3. 仮想環境を作り、依存パッケージを入れてセットアップします。公開URL、Google OAuthの**クライアントIDとクライアントシークレット**、キャッシュの保持日数を入力します。GoogleのIDトークンは利用者のログイン時に発行されるので、設定時の入力項目はクライアントの認証情報です。

### Windows（PowerShell）

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe setup.py
.\.venv\Scripts\python.exe serve.py
```

### Linux・macOS

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python setup.py
.venv/bin/python serve.py
```

初回の `setup.py` がやねうら王の固定リビジョンを公式GitHubから取得し、つようら王11micro対応のWasmをビルドします。ビルド済みエンジンや評価関数はこのリポジトリに含まれません。セットアップを中断した場合は再実行できます。エンジンだけを入れ直す場合は、Linux・macOSまたはWSLで `bash scripts/install-engine.sh` を実行します。初回のSDK取得は数百MBになる場合があります。これは運営者側のビルド用で、利用者のブラウザに配信するエンジンは約1.1MBです。

公開環境ではHTTPSのリバースプロキシを `serve.py` に接続します。解析画面で返す `Cross-Origin-Opener-Policy` と `Cross-Origin-Embedder-Policy` は、スレッドを持つWasmを使うため保持してください。設定ファイルは `instance/config.json` に保存します。Googleのクライアントシークレットとアプリの署名鍵を含むため、公開ディレクトリに置かず、実行アカウントだけが読み取れるようにしてください。署名鍵を変更すると、既存の端末内棋譜に対応するアプリ専用IDも変わります。OAuthコールバックの認可コードを残さないよう、前段のプロキシやAPMでも認証URLのクエリ・Cookie・レスポンスの記録を無効にしてください。

## 利用者の初回起動

1. 公開URLを開き、「Googleでログイン」を押します。アプリ独自のログインパスワードはありません。
2. 「評価関数をダウンロード（約4.9MB）」を押します。ブラウザは固定コミットのGitHub Rawから `nn.bin` と `progress.bin` を直接取得し、SHA-256を照合してIndexedDBに保存します。
3. 棋譜を開き、常時解析や全解析を実行します。評価関数は同一ブラウザ・同一アドレスで再利用できます。棋譜の保持期間やログインの有効期限とは独立しています。

## プライバシーと保存期間

- Googleの認可コードをサーバーで交換し、IDトークンと `nonce` を検証します。Googleログインのフローでメールがトークンに含まれることはあります。アプリはメール、プロフィール、Googleの生の`sub`、Googleトークンを保存・ログ出力しません。
- 照合には検証済みの `sub` からサーバーの秘密鍵で計算したアプリ専用の仮名IDを使います。ユーザーDBなしで同じアカウントを照合します。ログインCookieは8時間で期限切れになります。
- 棋譜と解析結果はアカウント別にブラウザに保存します。保持期間は最終保存から既定7日です。期限切れデータは読み込み対象から除外し、次にアプリが起動したときなどに削除します。ログアウト後にアプリ内でキャッシュを開くには、同じGoogleアカウントで再ログインします。ブラウザのプロファイルを共有する人に対する暗号化はしていません。
- 認証後の解析・棋譜操作にサーバーへの棋譜送信はありません。ブラウザのサイトデータを消すとキャッシュも消えます。

## ライセンス

| 対象 | ライセンス・著作権 |
| --- | --- |
| アプリ本体・盤面コード | [MIT License](LICENSE)、Copyright (c) 2026 retroaegx。元の [ShogiAnalyzer](https://github.com/retroaegx/ShogiAnalyzer) の素材・コードを使用 |
| やねうら王とWorkerアダプター | GPLv3。エンジンは独立したWorkerで実行し、棋譜UIとの通信は標準USIのテキスト行。管理用のビルド手順は [ENGINE-BUILD.md](licenses/ENGINE-BUILD.md) |
| つようら王11micro | [MIT License](licenses/TSUYOURAOU-MIT.txt)、やねうら王プロジェクト。[作者の配布元](https://yaneurao.fanbox.cc/posts/12761272) と [バイナリミラー](https://github.com/retroaegx/ShogiAnalyzer-Web-Models) |

公開環境の `/license` にはライセンス全文とクレジット、**配信中のWasmに対応するソース・アダプター・ビルド手順のアーカイブ**を置きます。ボード・駒・アイコンは既存のShogiAnalyzerの自作・AI生成素材です。GoogleログインはGoogleのサービスを利用します。

## 開発時のテスト

`python -m pip install -r requirements-test.txt` を実行後、`python -m unittest discover -s tests` で認証を検証します。棋譜とUSIのテストは Node.js 20以降で `npm test` を実行します。
