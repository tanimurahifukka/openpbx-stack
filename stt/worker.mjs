#!/usr/bin/env node
// STT Worker — 録音ディレクトリを監視して whisper で文字起こし。
//
// 動作:
//   1. INBOX_DIR の .meta.json を読んで録音ファイルを特定
//   2. 未処理の録音を WHISPER_URL (OpenAI 互換) に送信
//   3. 結果を RESULTS_DIR/<uniqueId>.json に保存
//   4. POLL_INTERVAL_SEC 秒ごとにループ

import fs from 'node:fs';
import path from 'node:path';

const WHISPER_URL = process.env.WHISPER_URL ?? 'http://whisper:8000';
const RECORDINGS_DIR = process.env.RECORDINGS_DIR ?? '/recordings';
const RESULTS_DIR = process.env.RESULTS_DIR ?? '/results';
const INBOX_DIR = process.env.INBOX_DIR ?? '/inbox';
const POLL_INTERVAL = (parseInt(process.env.POLL_INTERVAL_SEC ?? '10', 10) || 10) * 1000;
const LANGUAGE = process.env.WHISPER_LANGUAGE ?? 'ja';

fs.mkdirSync(RESULTS_DIR, { recursive: true });

function listRecordings() {
  try {
    return fs.readdirSync(RECORDINGS_DIR).filter((f) => f.endsWith('.wav'));
  } catch {
    return [];
  }
}

function isProcessed(name) {
  const base = name.replace(/\.wav$/, '');
  return fs.existsSync(path.join(RESULTS_DIR, `${base}.json`));
}

async function transcribe(wavPath) {
  const formData = new FormData();
  const fileBuffer = fs.readFileSync(wavPath);
  formData.append('file', new Blob([fileBuffer], { type: 'audio/wav' }), path.basename(wavPath));
  formData.append('model', 'large-v3');
  formData.append('language', LANGUAGE);
  formData.append('response_format', 'json');

  const res = await fetch(`${WHISPER_URL}/v1/audio/transcriptions`, {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`whisper HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function processOne(wavFile) {
  const base = wavFile.replace(/\.wav$/, '');
  const wavPath = path.join(RECORDINGS_DIR, wavFile);
  const resultPath = path.join(RESULTS_DIR, `${base}.json`);

  try {
    const stat = fs.statSync(wavPath);
    if (stat.size < 1000) return; // 無音/極小ファイルはスキップ

    console.log(`[stt] transcribing: ${wavFile} (${(stat.size / 1024).toFixed(0)} KB)`);
    const start = Date.now();
    const result = await transcribe(wavPath);
    const elapsed = Date.now() - start;

    const output = {
      file: wavFile,
      transcript: result.text ?? '',
      language: LANGUAGE,
      model: 'large-v3',
      elapsedMs: elapsed,
      processedAt: new Date().toISOString(),
    };

    fs.writeFileSync(resultPath, JSON.stringify(output, null, 2));
    console.log(`[stt] done: ${wavFile} → ${result.text?.length ?? 0} chars (${elapsed}ms)`);
  } catch (e) {
    console.error(`[stt] failed: ${wavFile}:`, e.message);
  }
}

async function poll() {
  const recordings = listRecordings();
  const unprocessed = recordings.filter((f) => !isProcessed(f));

  if (unprocessed.length > 0) {
    console.log(`[stt] ${unprocessed.length} unprocessed recording(s)`);
    for (const f of unprocessed) {
      await processOne(f);
    }
  }
}

async function main() {
  console.log(`[stt] worker started`);
  console.log(`[stt] whisper_url=${WHISPER_URL} recordings=${RECORDINGS_DIR} results=${RESULTS_DIR}`);
  console.log(`[stt] poll_interval=${POLL_INTERVAL / 1000}s language=${LANGUAGE}`);

  // whisper の起動を待つ
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${WHISPER_URL}/health`, { method: 'GET' });
      if (res.ok) {
        console.log('[stt] whisper is ready');
        break;
      }
    } catch {
      // not ready yet
    }
    console.log(`[stt] waiting for whisper... (${i + 1}/30)`);
    await new Promise((r) => setTimeout(r, 5000));
  }

  // メインループ
  while (true) {
    try {
      await poll();
    } catch (e) {
      console.error('[stt] poll error:', e.message);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL));
  }
}

main().catch((e) => {
  console.error('[stt] fatal:', e);
  process.exit(1);
});
