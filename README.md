# OpenPBX Stack

電話システム (PBX) + 文字起こし (STT) + 音声作成 (TTS) を 1 コマンドで起動できるパッケージです。

## できること

- **内線通話**: SIP 電話アプリ (Groundwire 等) から内線発信・着信
- **IVR 自動応答**: 着信時に音声案内 → 番号分岐 → 転送
- **通話録音**: 全通話を自動録音、Web 管理画面で再生
- **文字起こし**: 録音を自動で文字に起こす (faster-whisper, 日本語対応)。結果は管理画面の「文字起こし」ページで閲覧でき、通話履歴 (CDR) から該当録音・文字起こしに辿れます（**閲覧 UI** は `OPENPBX_REF=feat/stt-transcript-viewer` を指定した場合のみ表示されます。デフォルトの `main` では STT 結果はファイル出力 (`data/stt-results`) のみで、閲覧ページは現れません。後述「PHI / 患者データの取り扱い」を参照）
- **音声作成 (任意)**: 文章を入力すると電話案内用の音声ファイルを自動生成

## セットアップ

```sh
git clone https://github.com/tanimurahifukka/openpbx-stack.git
cd openpbx-stack
chmod +x setup.sh
./setup.sh
```

### .env 主要変数

`setup.sh` が `.env` を生成します。必要に応じて以下の変数を編集してください。

| 変数 | デフォルト | 説明 |
|------|-----------|------|
| `BIND_ADDR` | (自動設定) | 公開ポートのバインド先 IP。`setup.sh` が **fail-closed** で設定 — Tailscale IP を検出すればその IP、無ければ `127.0.0.1`(ループバックのみ)。LAN/インターネットに公開する場合のみ `0.0.0.0` や LAN IP に変更 |
| `WHISPER_MODEL` | `large-v3` | Whisper モデル名。サーバーとワーカー両方に適用 |
| `WHISPER_MEM_LIMIT` | `6g` | whisper コンテナのメモリ上限 |
| `STT_MAX_RETRIES` | `3` | STT ワーカーの文字起こしリトライ回数 |
| `COOKIE_SECURE` | `0` | HTTP 運用時は `0`。HTTPS (リバースプロキシ / Tailscale Serve) 使用時は `1` |
| `OPENPBX_REF` | `main` | openpbx サブプロジェクトの Git ref。文字起こし**閲覧 UI** を使うには `feat/stt-transcript-viewer` を指定(「PHI / 患者データの取り扱い」参照) |
| `VOICEBOX_REF` | `main` | voicebox サブプロジェクトの Git ref |

## 起動

```sh
# 基本 (PBX + 文字起こし)
docker compose up -d        # または just up

# 音声作成も使う場合
docker compose --profile tts up -d    # または just up-tts
```

初回は Docker イメージのビルドとダウンロードに 5〜15 分かかります。

## 管理画面

**http://localhost:3000** をブラウザで開いてください。

管理者アカウントは `setup.sh` 実行時に自動で作成されます。初期パスワードはセットアップ完了時にターミナルに表示され、`.env` の `BOOTSTRAP_ADMIN_PASSWORD` にも保存されます。初回ログイン後にパスワードを変更してください。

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

## セキュリティ / 運用

### ネットワーク露出 / Tailscale

公開ポート (SIP: 5060、RTP: 10000-10020、管理画面: 3000、Asterisk HTTP: 8088/8089) のバインド先は `.env` の `BIND_ADDR` で決まります。`setup.sh` は **fail-closed** で初期化します — ホストの Tailscale IP を検出すればその IP、無ければ `127.0.0.1`(ループバックのみ)を設定するため、**初期状態では LAN やインターネットには公開されません**。

LAN 上の SIP 端末などに公開する必要がある場合のみ、`.env` の `BIND_ADDR` を `0.0.0.0`(全インターフェース)または特定の LAN IP に変更してください。

Tailscale 経由でのみアクセスさせたい場合は `.env` の `BIND_ADDR` にホストの Tailscale IP を設定してください:

```sh
# Tailscale IP を確認
tailscale ip -4

# .env に設定 (例)
BIND_ADDR=100.x.x.x
```

これにより SIP 端末・管理画面をクリニック LAN に公開せず tailnet 経由のみに限定できます。  
**注意**: SIP 端末が tailnet 上にある前提です。LAN 上の SIP 端末を使う場合は該当ポートのみ広げ、ホストの firewall で絞ってください。

AMI (5038) はすでに localhost のみにバインドされています。

### 管理画面の HTTPS

デフォルトは平文 HTTP のため `COOKIE_SECURE=0` です。  
独自ドメイン + TLS (リバースプロキシ / Tailscale Serve) を使う場合は `.env` で:
```
COOKIE_SECURE=1
```

### 管理者アカウント

`setup.sh` が初期パスワードを自動生成してターミナルに表示します。初回ログイン後に必ずパスワードを変更してください。

### トールフラウド注意

- SIP (5060) を不用意にインターネットに公開しない
- 内線の `secret` を強固なものに設定する
- 不要な外線発信を許可しない (ダイヤルプランで発信先を絞る)

### PHI / 患者データの取り扱い

文字起こしページ (`/transcripts`) は admin / supervisor ロールのユーザーのみ閲覧できます。
この機能は OpenPBX のデータ境界に対する私的運用の意図的逸脱であり、`.env` で `OPENPBX_REF=feat/stt-transcript-viewer` を設定した場合のみ有効になります (OSS の main ブランチには含まれません)。

通話録音 (`data/recordings`)・文字起こし結果 (`data/stt-results`)・STT 受信ボックス (`data/inbox`) には患者の機微情報が含まれる可能性があります。

- **ディスク暗号化**: 保存先ボリュームの暗号化を推奨
- **アクセス権**: `data/` ディレクトリのアクセス権を運用担当者のみに制限
- **保持期間**: 保持期間ポリシーを定め、期限切れファイルを定期削除する
- **`data/inbox` の蓄積**: `data/inbox` は誰も自動削除しないため、放置すると増え続けます。`just prune-phi` で定期削除してください。

#### 保持期間ローテーション (90 日)

`just prune-phi` は **dry-run 既定**で、対象ファイルを一覧表示するだけです (誤削除防止)。内容を確認してから `--force` を付けて実削除します:

```sh
just prune-phi              # 90 日より古いファイルを一覧 (dry-run)
just prune-phi 90 --force   # 確認後に実削除
just prune-phi 30 --force   # 保持 30 日で運用する場合
```

cron に登録する場合 (例: 毎日深夜 2 時、90 日保持):
```
0 2 * * * cd /opt/openpbx-stack && just prune-phi 90 --force
```

`just` を導入しない場合は同等の `find` でも可 (実行前に対象を確認すること):
```sh
find data/recordings data/stt-results data/inbox -type f -mtime +90 -delete
```

## 外線発信 (Twilio Elastic SIP トランク)

SIP 電話アプリから外線番号へ発信するには、外線プロバイダの SIP トランクを接続します。ここでは Twilio Elastic SIP Trunking を例に手順を示します。内線同士の通話だけなら不要です。

> **前提**: トランク管理 UI (`/trunks`) は OpenPBX 本体の機能です。`OPENPBX_REF` に該当機能を含む ref を指定して起動してください。

> **重要 (現状の制約)**: このスタックの既存トランク生成は「単一の発信元番号 (`from_user`)」での発信までを想定しています。内線ごとに発信者番号を変える、TCP/TLS を強制する、といった運用には **OpenPBX 本体側の追加対応 (endpoint の `transport` 指定、outbound の `SetCallerID`) が必要**です。まずは単一番号で疎通を確認してください。

### 1. Twilio コンソール

1. **Elastic SIP Trunking → Trunks** で新規トランクを作成。
2. **Termination** (発信: PBX → Twilio → 外線)
   - Termination SIP URI を控える (例: `your-trunk.pstn.twilio.com`)。
   - **Authentication**: Credential List を作成しユーザー名 / パスワードを設定 (固定 IP が無くても使え、IP 認証より手軽)。
3. **発信元番号**: Twilio で購入した電話番号をトランクに割り当てる (発信者番号 = 購入番号)。
4. **Origination** (着信を使う場合のみ: 外線 → Twilio → PBX)
   - Origination URI に `sip:<このホストのグローバル IP>:5060` を設定。

### 2. 管理画面 /trunks

| 項目 | 値 |
|------|-----|
| host | `your-trunk.pstn.twilio.com` |
| username / secret | Credential List のユーザー名 / パスワード |
| from_user | Twilio で購入した発信元番号 (E.164、例 `+81…`) |
| outboundPrefix | 外線発信の接頭番号 (例 `0`) |
| registration | オフ (Twilio Termination は登録不要) |

保存すると pjsip / dialplan 設定が生成され、Asterisk が自動リロードします。以後、SIP 電話アプリから `0` + 外線番号 でダイヤルすると外線発信できます。

### 3. ネットワーク要件

- **発信のみ (Termination)**: SIP シグナリングは Asterisk からの outbound 接続なので、**5060 の inbound 開放は不要**です。ただし音声 (RTP) は双方向のため NAT 越え (`external_media_address` / symmetric RTP) が機能している必要があります。片通話・無音になる場合は RTP ポート (10000-10020/udp) の到達性を確認してください。
- **着信も使う (Origination)**: `BIND_ADDR` をグローバル IP にし、5060 (SIP) と 10000-10020/udp (RTP) を Twilio から到達可能にする必要があります。**Twilio の送信元 IP レンジのみ許可**するファイアウォール設定を強く推奨します (トールフラウド対策)。

### 4. セキュリティ

- トランク認証は Credential List (強固なパスワード) を使用する。
- 着信を開ける場合は Twilio の IP レンジに絞り、不特定の SIP INVITE を受けない。
- 不要な国際発信はダイヤルプランで制限する (トールフラウド対策)。

## ファイル構成

```
openpbx-stack/
├ docker-compose.yml    すべてのサービス定義
├ justfile              タスクランナー (just --list で一覧)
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

### whisper モデルを変える

`.env` の `WHISPER_MODEL` を変更します。この値はサーバーとワーカーの両方に適用されます:
```
WHISPER_MODEL=small    # または base
```

| モデル | 精度 | 速度 (CPU) | メモリ目安 |
|--------|------|------------|------------|
| `large-v3` (デフォルト) | 高精度 | 低速 | 約 6 GB |
| `small` | 中程度 | 中速 | 約 1 GB |
| `base` | 低精度 | 高速 | 約 500 MB |

CPU 環境では `large-v3` は処理が重くなります。メモリが少ない場合や速度優先の場合は `small` または `base` を選択してください。メモリ上限は `WHISPER_MEM_LIMIT` で調整できます。

### 音声作成 (TTS) を後から有効にする

```sh
docker compose --profile tts up -d voicebox voicevox
```

管理画面の「セットアップ」→「接続設定」で VoiceBox を接続してください。

## ライセンス

- OpenPBX: MIT
- VOICEVOX: [利用規約](https://voicevox.hiroshiba.jp/term/) に従ってください
- faster-whisper: MIT
