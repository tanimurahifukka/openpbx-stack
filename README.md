# OpenPBX Stack

電話システム (PBX) + 文字起こし (STT) + 音声作成 (TTS) を 1 コマンドで起動できるパッケージです。

## できること

- **内線通話**: SIP 電話アプリ (Groundwire 等) から内線発信・着信
- **IVR 自動応答**: 着信時に音声案内 → 番号分岐 → 転送
- **通話録音**: 全通話を自動録音、Web 管理画面で再生
- **文字起こし**: 録音を自動で文字に起こす (faster-whisper, 日本語対応)
- **音声作成 (任意)**: 文章を入力すると電話案内用の音声ファイルを自動生成

## セットアップ

```sh
git clone https://github.com/tanimurahifukka/openpbx-stack.git
cd openpbx-stack
chmod +x setup.sh
./setup.sh
```

## 起動

```sh
# 基本 (PBX + 文字起こし)
docker compose up -d

# 音声作成も使う場合
docker compose --profile tts up -d
```

初回は Docker イメージのビルドとダウンロードに 5〜15 分かかります。

## 管理画面

**http://localhost:3000** をブラウザで開いてください。

初回は管理者アカウントの作成ウィザードが表示されます。ユーザー名とパスワードを入力すると、そのまま管理画面に入れます。

## 電話アプリの接続

管理画面の「概要」ページに接続先 IP が表示されます。SIP 電話アプリに以下を入力してください:

| 項目 | 値 |
|------|-----|
| サーバー | 表示された IP アドレス |
| ポート | 5060 |
| ユーザー名 | 内線番号 (例: 1001) |
| パスワード | 内線の secret |

内線は管理画面の「内線」ページから追加・編集できます。

## 構成

```
┌─────────────┐     ┌──────────────┐     ┌──────────────┐
│  SIP 電話   │────▶│  Asterisk    │────▶│  録音 (wav)  │
│  アプリ     │◀────│  (PBX 本体)  │     │              │
└─────────────┘     └──────┬───────┘     └──────┬───────┘
                           │                     │
                    ┌──────▼───────┐     ┌───────▼──────┐
                    │  Web 管理    │     │  STT Worker  │
                    │  画面        │     │  (whisper)   │
                    │ :3000        │     └──────────────┘
                    └──────────────┘
```

| サービス | 役割 | Docker イメージ |
|----------|------|----------------|
| asterisk | 電話システム本体 | ローカルビルド |
| web | 管理画面 (Next.js) | ローカルビルド |
| whisper | 文字起こしエンジン | fedirz/faster-whisper-server |
| stt-worker | 録音 → 文字起こしブリッジ | ローカルビルド (Node.js) |
| voicebox | 音声作成 API | ローカルビルド (--profile tts) |
| voicevox | 音声合成エンジン | voicevox/voicevox_engine (--profile tts) |

## 動作環境

- Docker Desktop (Mac / Windows / Linux)
- メモリ 8 GB 以上推奨 (whisper large-v3 モデル使用時)
- GPU なしで動作します (CPU 版を使用)

## ファイル構成

```
openpbx-stack/
├ docker-compose.yml    すべてのサービス定義
├ setup.sh              初回セットアップ (パスワード自動生成)
├ .env                  設定ファイル (setup.sh が生成, gitignored)
├ openpbx/              PBX + 管理画面
├ voicebox/             音声作成サーバー
├ stt/                  文字起こしワーカー
│  ├ Dockerfile
│  └ worker.mjs
└ data/                 データ (gitignored)
   ├ db/                管理画面の DB
   ├ recordings/        通話録音
   ├ stt-results/       文字起こし結果
   └ ...
```

## カスタマイズ

### 文字起こしの言語を変える

`.env` の `STT_LANGUAGE` を変更:
```
STT_LANGUAGE=en    # 英語
STT_LANGUAGE=zh    # 中国語
```

### whisper モデルを軽くする

`docker-compose.yml` の whisper サービスで:
```yaml
environment:
  WHISPER__MODEL: base    # large-v3 → base に変更 (軽量・低精度)
```

### 音声作成 (TTS) を後から有効にする

```sh
docker compose --profile tts up -d voicebox voicevox
```

管理画面の「セットアップ」→「接続設定」で VoiceBox を接続してください。

## ライセンス

- OpenPBX: MIT
- VOICEVOX: [利用規約](https://voicevox.hiroshiba.jp/term/) に従ってください
- faster-whisper: MIT
