#!/usr/bin/env node
// STT Worker — /inbox/*.meta.json を起点に whisper で文字起こし。
//
// 動作:
//   1. INBOX_DIR の *.meta.json を列挙して処理対象を特定
//   2. 未処理の録音を WHISPER_URL (OpenAI 互換) へ送信
//   3. 結果を RESULTS_DIR/<uniqueId>.json にアトミックに保存
//   4. POLL_INTERVAL_SEC 秒ごとにループ
//
// バグ修正 (B/C) 録音完了シグナル (/inbox) 起点に変更 — 途中ファイルを掴まない
// バグ修正 (D) model を WHISPER_MODEL 環境変数から読む
// バグ修正 (E) リトライ上限 + アトミック書き込みでクラッシュ耐性確保

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 環境変数 ──────────────────────────────────────────────────────────────────

const WHISPER_URL      = process.env.WHISPER_URL       ?? 'http://whisper:8000';
const INBOX_DIR        = process.env.INBOX_DIR          ?? '/inbox';
const RESULTS_DIR      = process.env.RESULTS_DIR        ?? '/results';
const WHISPER_MODEL    = process.env.WHISPER_MODEL      ?? 'large-v3';
const WHISPER_LANGUAGE = process.env.WHISPER_LANGUAGE   ?? 'ja';
const POLL_INTERVAL      = (parseInt(process.env.POLL_INTERVAL_SEC ?? '10', 10) || 10) * 1000;
const MAX_RETRIES        = parseInt(process.env.MAX_RETRIES ?? '3', 10) || 3;
const WHISPER_TIMEOUT_MS = parseInt(process.env.WHISPER_TIMEOUT_MS ?? '120000', 10) || 120000;
// healthcheck 用ハートビート出力先 (poll ループのたびに mtime を更新する)
const HEARTBEAT_FILE     = process.env.HEARTBEAT_FILE ?? '/tmp/stt-heartbeat';

// メタフィールドのパストラバーサル対策: 安全な ID 文字のみ許可
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

// ── 純粋関数 / 注入可能な関数 (テスト用エクスポート) ─────────────────────────

/**
 * meta.json 文字列を解析して JS オブジェクトを返す。
 * 不正な JSON は SyntaxError を投げる。
 */
export function parseMeta(str) {
  return JSON.parse(str);
}

/**
 * 結果 JSON オブジェクトを構築する。
 */
export function buildOutput({ meta, transcript, model, language, status, error, elapsedMs, now }) {
  const output = {
    uniqueId:      meta.uniqueId,
    recordingFile: meta.recordingFile ?? '',
    transcript:    transcript ?? '',
    language,
    model,
    kind:          meta.kind          ?? '',
    callerId:      meta.callerId      ?? '',
    callerName:    meta.callerName    ?? '',
    receivedAt:    meta.receivedAt    ?? '',
    processedAt:   now.toISOString(),
    elapsedMs:     elapsedMs ?? 0,
    status,
  };
  if (status === 'error' && error != null) {
    output.error = error;
  }
  return output;
}

/**
 * obj を path に JSON として書く。
 * クラッシュ耐性のため path+'.tmp' に書いてから rename する。
 */
export function atomicWriteJson(filePath, obj) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, filePath);
}

/**
 * resultsDir/<uniqueId>.json が存在すれば処理済みと判定する。
 */
export function isProcessed(resultsDir, uniqueId) {
  return fs.existsSync(path.join(resultsDir, `${uniqueId}.json`));
}

/**
 * whisper へ WAV を送信して文字起こし結果を返す。
 * fetchImpl はテスト時にモックを注入できる。
 */
export async function transcribeFile({ wavPath, whisperUrl, model, language, fetchImpl = fetch, timeoutMs = 120000 }) {
  const fileBuffer = fs.readFileSync(wavPath);
  const formData = new FormData();
  formData.append('file', new Blob([fileBuffer], { type: 'audio/wav' }), path.basename(wavPath));
  formData.append('model', model);
  formData.append('language', language);
  formData.append('response_format', 'json');

  const res = await fetchImpl(`${whisperUrl}/v1/audio/transcriptions`, {
    method: 'POST',
    body: formData,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`whisper HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * 単一の meta.json を処理する。
 * 副作用: RESULTS_DIR への JSON 書き込み。
 * now は () => Date を注入してテストで固定できる。
 */
export async function processMeta({
  metaPath,
  inboxDir,
  resultsDir,
  whisperUrl,
  model,
  language,
  maxRetries,
  fetchImpl = fetch,
  now = () => new Date(),
  timeoutMs = WHISPER_TIMEOUT_MS,
}) {
  // meta 読み込み
  let meta;
  try {
    meta = parseMeta(fs.readFileSync(metaPath, 'utf8'));
  } catch (e) {
    console.error(`[stt] meta parse error: ${metaPath}:`, e.message);
    return;
  }

  const { uniqueId, recordingFile } = meta;

  // パストラバーサル対策: uniqueId のバリデーション
  if (typeof uniqueId !== 'string' || !SAFE_ID.test(uniqueId) || uniqueId.includes('..')) {
    console.warn(`[stt] meta rejected — invalid uniqueId: ${metaPath}`);
    return;
  }

  const resultPath   = path.join(resultsDir, `${uniqueId}.json`);
  const errorLogPath = path.join(resultsDir, `${uniqueId}.error.json`);

  // 既処理チェック
  if (isProcessed(resultsDir, uniqueId)) {
    return;
  }

  // recordingFile が空 → no_recording として即完了
  if (!recordingFile) {
    console.log(`[stt] no_recording: ${uniqueId}`);
    atomicWriteJson(
      resultPath,
      buildOutput({ meta, transcript: '', model, language, status: 'no_recording', elapsedMs: 0, now: now() }),
    );
    return;
  }

  // パストラバーサル対策: recordingFile のバリデーション (ディレクトリ区切り文字・ドットドット禁止)
  if (typeof recordingFile !== 'string' || recordingFile.includes('/') || recordingFile.includes('\\') || recordingFile.includes('..')) {
    console.warn(`[stt] meta rejected — invalid recordingFile: ${metaPath}`);
    return;
  }

  // WAV の存在確認
  const wavPath = path.join(inboxDir, recordingFile);

  // パストラバーサル最終防衛: wavPath が inboxDir の外を指していないかを確認
  if (!path.resolve(wavPath).startsWith(path.resolve(inboxDir) + path.sep)) {
    console.warn(`[stt] meta rejected — wavPath escapes inboxDir: ${wavPath}`);
    return;
  }
  if (!fs.existsSync(wavPath)) {
    // 次の tick で再試行 (WAV がまだ到着していない可能性)
    console.log(`[stt] wav not yet: ${wavPath} — skipping`);
    return;
  }

  // 極小ファイル = 無音
  const stat = fs.statSync(wavPath);
  if (stat.size < 1000) {
    console.log(`[stt] empty wav: ${recordingFile} (${stat.size} bytes)`);
    atomicWriteJson(
      resultPath,
      buildOutput({ meta, transcript: '', model, language, status: 'empty', elapsedMs: 0, now: now() }),
    );
    return;
  }

  // 文字起こし
  console.log(`[stt] transcribing: ${recordingFile} (${(stat.size / 1024).toFixed(0)} KB)`);
  const start = Date.now();
  try {
    const result  = await transcribeFile({ wavPath, whisperUrl, model, language, fetchImpl, timeoutMs });
    const elapsed = Date.now() - start;
    const transcript = result.text ?? '';

    atomicWriteJson(
      resultPath,
      buildOutput({ meta, transcript, model, language, status: 'ok', elapsedMs: elapsed, now: now() }),
    );
    console.log(`[stt] done: ${recordingFile} → ${transcript.length} chars (${elapsed}ms)`);
  } catch (e) {
    // エラー記録 & リトライ管理
    let errRecord = { uniqueId, error: e.message, attempts: 0, lastTriedAt: '' };
    try {
      if (fs.existsSync(errorLogPath)) {
        errRecord = JSON.parse(fs.readFileSync(errorLogPath, 'utf8'));
      }
    } catch {
      // 壊れた error.json は無視して上書き
    }

    errRecord.attempts += 1;
    errRecord.error       = e.message;
    errRecord.lastTriedAt = now().toISOString();

    atomicWriteJson(errorLogPath, errRecord);
    console.error(`[stt] failed (attempt ${errRecord.attempts}/${maxRetries}): ${recordingFile}:`, e.message);

    if (errRecord.attempts >= maxRetries) {
      // 上限到達 → 最終エラー結果を書いてリトライを止める
      console.error(`[stt] max retries reached for: ${uniqueId}`);
      atomicWriteJson(
        resultPath,
        buildOutput({
          meta,
          transcript: '',
          model,
          language,
          status: 'error',
          error: e.message,
          elapsedMs: Date.now() - start,
          now: now(),
        }),
      );
    }
  }
}

// ── メインループ ──────────────────────────────────────────────────────────────

async function poll({ inboxDir, resultsDir, whisperUrl, model, language, maxRetries, timeoutMs }) {
  let metaFiles;
  try {
    metaFiles = fs.readdirSync(inboxDir).filter((f) => f.endsWith('.meta.json'));
  } catch {
    metaFiles = [];
  }

  if (metaFiles.length === 0) return;

  console.log(`[stt] ${metaFiles.length} meta file(s) found`);
  for (const f of metaFiles) {
    await processMeta({
      metaPath: path.join(inboxDir, f),
      inboxDir,
      resultsDir,
      whisperUrl,
      model,
      language,
      maxRetries,
      timeoutMs,
    });
  }
}

async function main() {
  console.log('[stt] worker started');
  console.log(`[stt] whisper_url=${WHISPER_URL} inbox=${INBOX_DIR} results=${RESULTS_DIR}`);
  console.log(`[stt] model=${WHISPER_MODEL} language=${WHISPER_LANGUAGE} poll=${POLL_INTERVAL / 1000}s max_retries=${MAX_RETRIES}`);

  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  // whisper の起動を待つ (最大 30 回 × 5 秒 = 150 秒; タイムアウトしても続行)
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${WHISPER_URL}/health`, { method: 'GET' });
      if (res.ok) {
        console.log('[stt] whisper is ready');
        break;
      }
    } catch {
      // 未起動
    }
    console.log(`[stt] waiting for whisper... (${i + 1}/30)`);
    await new Promise((r) => setTimeout(r, 5000));
  }

  // メインループ
  while (true) {
    try {
      await poll({ inboxDir: INBOX_DIR, resultsDir: RESULTS_DIR, whisperUrl: WHISPER_URL, model: WHISPER_MODEL, language: WHISPER_LANGUAGE, maxRetries: MAX_RETRIES, timeoutMs: WHISPER_TIMEOUT_MS });
    } catch (e) {
      console.error('[stt] poll error:', e.message);
    }
    // healthcheck 用: poll の成否によらずループが生存していれば mtime を更新する
    try { fs.writeFileSync(HEARTBEAT_FILE, new Date().toISOString()); } catch { /* noop */ }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL));
  }
}

// テスト時はインポートしても main() が起動しないようにガードする
const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) main().catch((e) => { console.error('[stt] fatal:', e); process.exit(1); });
