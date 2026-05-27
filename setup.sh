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

# ---- 1. サブプロジェクトの確認 / clone ----

if [[ ! -d openpbx/apps/web ]]; then
  echo "📦 OpenPBX をダウンロード中..."
  if [[ -d ../command-room-stack/OpenPBX ]]; then
    ln -sf ../command-room-stack/OpenPBX openpbx
    echo "   → ローカルの OpenPBX にリンクしました"
  else
    git clone https://github.com/tanimurahifukka/OpenPBX.git openpbx
  fi
fi

if [[ ! -d voicebox/src ]]; then
  echo "📦 VoiceBox をダウンロード中..."
  if [[ -d ../command-room-stack-voicebox ]]; then
    ln -sf ../command-room-stack-voicebox voicebox
    echo "   → ローカルの VoiceBox にリンクしました"
  else
    git clone https://github.com/tanimurahifukka/command-room-stack-voicebox.git voicebox
  fi
fi

# ---- 2. データディレクトリ ----
echo ""
echo "📁 データディレクトリを作成..."
mkdir -p data/{db,recordings,inbox,outbox-v1,asterisk-cdr,signals,stt-results}
mkdir -p openpbx/asterisk/{pjsip.d,dialplan.d}

# ---- 3. .env 生成 ----
if [[ ! -f .env ]]; then
  echo ""
  echo "🔑 セキュリティ用のパスワードを自動生成..."
  AMI_SECRET=$(openssl rand -hex 20)
  ENCRYPTION_KEY=$(openssl rand -hex 32)
  VOICEBOX_TOKEN=$(openssl rand -hex 32)

  cat > .env <<EOF
# === OpenPBX Stack 設定 ===
# このファイルは setup.sh が自動生成しました。

# ---- 電話システム (必須) ----
AMI_SECRET=${AMI_SECRET}
AMI_USERNAME=openpbx
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=${ENCRYPTION_KEY}

# ---- 管理者アカウント ----
# 空欄の場合は初回アクセス時にブラウザで作成できます (ウィザード)
BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_PASSWORD=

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
echo "初回は管理者アカウントの作成ウィザードが表示されます。"
echo ""
echo "注意:"
echo "  - 初回起動は Docker イメージのビルドとダウンロードに"
echo "    5〜15 分かかります (whisper モデル: 約 3GB)"
echo "  - 文字起こしは CPU で動きます (GPU なしで OK)"
echo ""
