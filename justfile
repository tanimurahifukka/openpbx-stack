# OpenPBX Stack タスクランナー
# 一覧: just --list  /  各タスク: just <task>
# docker compose / setup.sh / node --test への統一エントリ。

set shell := ["bash", "-uc"]

# デフォルト: タスク一覧を表示
default:
    @just --list

# 初回セットアップ (.env 生成 + データディレクトリ作成 + 管理者パスワード生成)
setup:
    ./setup.sh

# 起動 (PBX + 文字起こし)
up:
    docker compose up -d

# 起動 (TTS 込み: voicebox + voicevox)
up-tts:
    docker compose --profile tts up -d

# 停止 (コンテナ削除、データは保持)
down:
    docker compose down

# ログを追尾 (例: just logs stt-worker / 引数なしで全サービス)
logs service="":
    docker compose logs -f {{service}}

# STT ワーカーのユニットテスト
test:
    cd stt && node --test

# docker compose 設定の構文検証 (base + tts profile)
config:
    docker compose config -q
    docker compose --profile tts config -q
    @echo "compose config: OK"

# PHI 保持期間ローテーション。
#   just prune-phi              -> DAYS 日より古いファイルを一覧 (dry-run、削除しない)
#   just prune-phi 90 --force   -> 確認後に実削除
# 対象: data/recordings, data/stt-results, data/inbox
prune-phi days="90" mode="dry-run":
    #!/usr/bin/env bash
    set -euo pipefail
    dirs=(data/recordings data/stt-results data/inbox)
    echo "対象: ${dirs[*]} (最終更新が {{days}} 日より古いファイル)"
    count=0
    while IFS= read -r -d '' f; do
      count=$((count + 1))
      if [[ "{{mode}}" == "--force" ]]; then
        rm -f -- "$f"
      else
        echo "  $f"
      fi
    done < <(find "${dirs[@]}" -type f -mtime +{{days}} -print0 2>/dev/null)
    if [[ "{{mode}}" == "--force" ]]; then
      echo "削除しました: ${count} 件"
    elif [[ "${count}" -eq 0 ]]; then
      echo "該当ファイルなし。"
    else
      echo ""
      echo "[dry-run] ${count} 件が対象です。実削除するには: just prune-phi {{days}} --force"
    fi
