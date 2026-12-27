#!/bin/bash
set -euo pipefail

echo ""
echo "╔══════════════════════════════════════════════╗"
echo "║   OpenPBX Stack セットアップ                 ║"
echo "║   PBX + 文字起こし + 音声作成                ║"
echo "╚══════════════════════════════════════════════╝"
echo ""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

# ---- 0. 必要ツールの確認 ----
for _cmd in docker git openssl; do
  if ! command -v "${_cmd}" >/dev/null 2>&1; then
    echo "❌ エラー: '${_cmd}' がインストールされていません。インストール後に再実行してください。" >&2
    exit 1
  fi
done

# ---- 1. サブプロジェクトの確認 / clone ----
# OPENPBX_REF: openpbx 本体の Git ref (デフォルト main)。
# 文字起こしの「閲覧 UI」(/transcripts ページ) は OSS の main にはまだ無く、
# feat/stt-transcript-viewer ブランチでのみ有効。閲覧 UI を使う場合は
#   OPENPBX_REF=feat/stt-transcript-viewer ./setup.sh
# のように指定すること。main にマージされたら main (デフォルト) に戻してよい。
OPENPBX_REF="${OPENPBX_REF:-main}"
VOICEBOX_REF="${VOICEBOX_REF:-main}"

if [[ ! -d openpbx/apps/web ]]; then
  echo "📦 OpenPBX をダウンロード中..."
  if [[ -d ../command-room-stack/OpenPBX ]]; then
    ln -sf ../command-room-stack/OpenPBX openpbx
    echo "   → ローカルの OpenPBX にリンクしました"
  else
    git clone https://github.com/tanimurahifukka/OpenPBX.git openpbx
    git -C openpbx checkout "${OPENPBX_REF}"
  fi
elif [[ ! -L openpbx && -d openpbx/.git ]]; then
  git -C openpbx fetch --quiet
  git -C openpbx checkout "${OPENPBX_REF}"
fi

if [[ ! -d voicebox/src ]]; then
  echo "📦 VoiceBox をダウンロード中..."
  if [[ -d ../command-room-stack-voicebox ]]; then
    ln -sf ../command-room-stack-voicebox voicebox
    echo "   → ローカルの VoiceBox にリンクしました"
  else
    git clone https://github.com/tanimurahifukka/command-room-stack-voicebox.git voicebox
    git -C voicebox checkout "${VOICEBOX_REF}"
  fi
elif [[ ! -L voicebox && -d voicebox/.git ]]; then
  git -C voicebox fetch --quiet
  git -C voicebox checkout "${VOICEBOX_REF}"
fi

# ---- 2. データディレクトリ ----
echo ""
echo "📁 データディレクトリを作成..."
mkdir -p data/{db,recordings,inbox,outbox-v1,asterisk-cdr,signals,stt-results}
mkdir -p openpbx/asterisk/{pjsip.d,dialplan.d}

# ---- 3. .env 生成 ----
_ENV_CREATED=0
if [[ ! -f .env ]]; then
  _ENV_CREATED=1
  echo ""
  echo "🔑 セキュリティ用のパスワードを自動生成..."
  AMI_SECRET=$(openssl rand -hex 20)
  ENCRYPTION_KEY=$(openssl rand -hex 32)
  VOICEBOX_TOKEN=$(openssl rand -hex 32)
  ADMIN_PASSWORD=$(openssl rand -hex 12)

  # Tailscale IP があればそれをデフォルトに、なければループバックで fail-closed
  BIND_ADDR_DEFAULT="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
  [[ -z "$BIND_ADDR_DEFAULT" ]] && BIND_ADDR_DEFAULT="127.0.0.1"

  cat > .env <<EOF
# === OpenPBX Stack 設定 ===
# このファイルは setup.sh が自動生成しました。

# ---- バインドアドレス ----
# ホストの Tailscale IP を設定するとその IP だけにリッスンします。
# 127.0.0.1 のままにするとループバックのみ (fail-closed) です。
BIND_ADDR=${BIND_ADDR_DEFAULT}

# ---- 電話システム (必須) ----
AMI_SECRET=${AMI_SECRET}
AMI_USERNAME=openpbx
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=${ENCRYPTION_KEY}

# ---- 管理者アカウント ----
BOOTSTRAP_ADMIN_USERNAME=admin
# 初回ログイン後にパスワードを変更したらこの行は削除して構いません。
BOOTSTRAP_ADMIN_PASSWORD=${ADMIN_PASSWORD}

# ---- 文字起こし (STT) ----
STT_LANGUAGE=ja
STT_POLL_INTERVAL=10

# ---- 音声作成 (TTS, --profile tts で有効化) ----
VOICEBOX_TOKEN=${VOICEBOX_TOKEN}

# ---- HTTPS (default: off) ----
COOKIE_SECURE=0

# ---- インスタンス識別 ----
OPENPBX_INSTANCE_ID=pbx-01
OPENPBX_WORKSPACE_KEY=default
EOF
  chmod 600 .env
  echo "   → .env を作成しました"
else
  echo "   .env は既に存在します (スキップ)"
fi

# ---- 4. 起動方法の案内 ----
echo ""
echo "══════════════════════════════════════════════════"
echo ""
echo "✅ セットアップ完了！"
echo ""
echo "起動コマンド:"
echo ""
echo "  ● 基本 (PBX + 文字起こし):"
echo "    docker compose up -d"
echo ""
echo "  ● 音声作成も含める (PBX + 文字起こし + TTS):"
echo "    docker compose --profile tts up -d"
echo ""
echo "管理画面: http://localhost:3000"
echo ""

if [[ "${_ENV_CREATED}" -eq 1 ]]; then
  echo "╔══════════════════════════════════════════════╗"
  echo "║   🔐 管理者アカウント (自動生成)             ║"
  echo "╠══════════════════════════════════════════════╣"
  echo "║   ユーザー名 : admin                         ║"
  printf "║   パスワード : %-30s║\n" "${ADMIN_PASSWORD}"
  echo "╠══════════════════════════════════════════════╣"
  echo "║   ※ .env にも保存されています               ║"
  echo "║   ※ 初回ログイン後にパスワードを変更して    ║"
  echo "║     ください                                 ║"
  echo "╚══════════════════════════════════════════════╝"
  echo ""
fi

echo "注意:"
echo "  - 初回起動は Docker イメージのビルドとダウンロードに"
echo "    5〜15 分かかります (whisper モデル: 約 3GB)"
echo "  - 文字起こしは CPU で動きます (GPU なしで OK)"
echo ""
