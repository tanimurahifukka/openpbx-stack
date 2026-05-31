// worker.test.mjs — STT worker テスト (node:test)
// 設計仕様: INBOX_DIR/*.meta.json を起点に whisper へ送信し RESULTS_DIR/<uniqueId>.json を書く
//
// テストは worker.mjs の export 順にグルーピングしている:
//   parseMeta → buildOutput → atomicWriteJson → isProcessed → transcribeFile → processMeta

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  parseMeta,
  buildOutput,
  atomicWriteJson,
  isProcessed,
  transcribeFile,
  processMeta,
} from './worker.mjs';

// ── ヘルパー ──────────────────────────────────────────────────────────────────

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stt-test-'));
}

/** >1KB のダミー WAV バッファを生成する */
function fakeLargeWav() {
  return Buffer.alloc(1500, 0x00);
}

/** 正常系 meta オブジェクト */
const GOOD_META = {
  schema: 'command-room-pbx/v1',
  source: 'asterisk',
  kind: 'same_day_reservation',
  extension: '9001',
  callerId: '1002',
  callerName: 'Doctor 1002',
  uniqueId: '1779358229.10',
  recordingFile: '1779358229.10-9001-1002.wav',
  receivedAt: '2026-05-21T10:10:45Z',
};

// ── parseMeta ─────────────────────────────────────────────────────────────────

test('parseMeta: 正常な JSON から全フィールドを抽出する', () => {
  const result = parseMeta(JSON.stringify(GOOD_META));
  assert.equal(result.schema, 'command-room-pbx/v1');
  assert.equal(result.uniqueId, '1779358229.10');
  assert.equal(result.recordingFile, '1779358229.10-9001-1002.wav');
  assert.equal(result.kind, 'same_day_reservation');
  assert.equal(result.callerId, '1002');
  assert.equal(result.callerName, 'Doctor 1002');
  assert.equal(result.receivedAt, '2026-05-21T10:10:45Z');
  assert.equal(result.extension, '9001');
});

test('parseMeta: 不正な JSON は例外を投げる', () => {
  assert.throws(() => parseMeta('not-json'), /SyntaxError|JSON/i);
});

// ── buildOutput ───────────────────────────────────────────────────────────────

test('buildOutput: status が error のとき error フィールドを含む', () => {
  const now = new Date('2026-05-31T00:00:00Z');
  const out = buildOutput({
    meta: { uniqueId: 'u1', recordingFile: 'r.wav' },
    transcript: '',
    model: 'large-v3',
    language: 'ja',
    status: 'error',
    error: 'boom',
    elapsedMs: 5,
    now,
  });
  assert.equal(out.status, 'error');
  assert.equal(out.error, 'boom');
  assert.equal(out.uniqueId, 'u1');
  assert.equal(out.processedAt, now.toISOString());
});

test('buildOutput: status が ok のとき error フィールドを含まない', () => {
  const now = new Date('2026-05-31T00:00:00Z');
  const out = buildOutput({
    meta: { uniqueId: 'u1', recordingFile: 'r.wav' },
    transcript: 'hi',
    model: 'large-v3',
    language: 'ja',
    status: 'ok',
    elapsedMs: 5,
    now,
  });
  assert.equal(out.status, 'ok');
  assert.equal(out.transcript, 'hi');
  assert.equal('error' in out, false, 'error フィールドは存在しないこと');
});

// ── atomicWriteJson ─────────────────────────────────────────────────────────────

test('atomicWriteJson: パース可能な JSON を書き .tmp ファイルを残さない', () => {
  const dir = makeTmpDir();
  const filePath = path.join(dir, 'out.json');
  atomicWriteJson(filePath, { hello: 'world', num: 42 });

  // .tmp が残っていないこと
  assert.equal(fs.existsSync(filePath + '.tmp'), false);
  // ファイルが存在し JSON としてパースできること
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.hello, 'world');
  assert.equal(parsed.num, 42);
});

// ── isProcessed ──────────────────────────────────────────────────────────────

test('isProcessed: 結果ファイルが存在すれば true を返す', () => {
  const dir = makeTmpDir();
  const uid = 'test-uid-123';
  // まだ存在しない
  assert.equal(isProcessed(dir, uid), false);
  // ファイルを作成
  fs.writeFileSync(path.join(dir, `${uid}.json`), '{}');
  assert.equal(isProcessed(dir, uid), true);
});

// ── transcribeFile ───────────────────────────────────────────────────────────

test('transcribeFile: WHISPER_MODEL の値を multipart フィールド model として送信する', async () => {
  const dir = makeTmpDir();
  const wavPath = path.join(dir, 'test.wav');
  fs.writeFileSync(wavPath, fakeLargeWav());

  let capturedFormData;
  const fakeFetch = async (_url, opts) => {
    capturedFormData = opts.body; // FormData
    return {
      ok: true,
      json: async () => ({ text: 'テスト' }),
    };
  };

  await transcribeFile({
    wavPath,
    whisperUrl: 'http://fake-whisper',
    model: 'medium',
    language: 'ja',
    fetchImpl: fakeFetch,
  });

  // FormData から model フィールドを取得
  const modelValue = capturedFormData.get('model');
  assert.equal(modelValue, 'medium');
});

test('transcribeFile: whisper が非 2xx を返したら HTTP ステータス付きで例外を投げる', async () => {
  const dir = makeTmpDir();
  const wavPath = path.join(dir, 'test.wav');
  fs.writeFileSync(wavPath, fakeLargeWav());

  const fakeFetch = async () => ({
    ok: false,
    status: 503,
    text: async () => 'service unavailable',
  });

  await assert.rejects(
    () => transcribeFile({
      wavPath,
      whisperUrl: 'http://fake-whisper',
      model: 'large-v3',
      language: 'ja',
      fetchImpl: fakeFetch,
    }),
    /whisper HTTP 503/,
  );
});

// ── processMeta: happy path ───────────────────────────────────────────────────

test('processMeta: happy path — ok ステータスで正しいフィールドを持つ結果を書く', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const wavName = GOOD_META.recordingFile;
  const wavPath = path.join(inboxDir, wavName);
  fs.writeFileSync(wavPath, fakeLargeWav());

  const metaPath = path.join(inboxDir, '1779358229.10.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify(GOOD_META));

  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({ text: 'こんにちは' }),
  });

  const fixedNow = new Date('2026-05-31T00:00:00Z');
  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => fixedNow,
  });

  const resultPath = path.join(resultsDir, `${GOOD_META.uniqueId}.json`);
  assert.equal(fs.existsSync(resultPath), true, 'result JSON が存在すること');

  // .tmp が残っていないこと
  assert.equal(fs.existsSync(resultPath + '.tmp'), false, '.tmp が残っていないこと');

  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  assert.equal(result.status, 'ok');
  assert.equal(result.transcript, 'こんにちは');
  assert.equal(result.uniqueId, GOOD_META.uniqueId);
  assert.equal(result.recordingFile, GOOD_META.recordingFile);
  assert.equal(result.kind, GOOD_META.kind);
  assert.equal(result.callerId, GOOD_META.callerId);
  assert.equal(result.callerName, GOOD_META.callerName);
  assert.equal(result.receivedAt, GOOD_META.receivedAt);
  assert.equal(result.language, 'ja');
  assert.equal(result.model, 'large-v3');
  assert.equal(result.processedAt, fixedNow.toISOString());
  assert.ok(typeof result.elapsedMs === 'number');
});

// ── processMeta: recordingFile が空 ────────────────────────────────────────────

test('processMeta: recordingFile が空なら status:no_recording を書き fetch を呼ばない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const meta = { ...GOOD_META, uniqueId: 'uid-norecording', recordingFile: '' };
  const metaPath = path.join(inboxDir, 'uid-norecording.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, 'fetch は呼ばれないこと');

  const resultPath = path.join(resultsDir, 'uid-norecording.json');
  assert.equal(fs.existsSync(resultPath), true);
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  assert.equal(result.status, 'no_recording');
  assert.equal(result.transcript, '');
});

// ── processMeta: WAV が極小(無音) ─────────────────────────────────────────────

test('processMeta: WAV が極小(<1000B)なら status:empty を書き fetch を呼ばない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const uid = 'uid-empty';
  const meta = { ...GOOD_META, uniqueId: uid, recordingFile: `${uid}.wav` };
  // 極小 WAV (500 bytes < 1000)
  fs.writeFileSync(path.join(inboxDir, meta.recordingFile), Buffer.alloc(500, 0x00));
  const metaPath = path.join(inboxDir, `${uid}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, 'fetch は呼ばれないこと');
  const result = JSON.parse(fs.readFileSync(path.join(resultsDir, `${uid}.json`), 'utf8'));
  assert.equal(result.status, 'empty');
  assert.equal(result.transcript, '');
});

// ── processMeta: WAV がディスクに存在しない ────────────────────────────────────

test('processMeta: WAV がディスクに存在しなければ結果を書かない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const metaPath = path.join(inboxDir, 'uid-nowav.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify({ ...GOOD_META, uniqueId: 'uid-nowav', recordingFile: 'missing.wav' }));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false);
  assert.equal(fs.existsSync(path.join(resultsDir, 'uid-nowav.json')), false, '結果ファイルが書かれていないこと');
});

// ── processMeta: 既に処理済み ──────────────────────────────────────────────────

test('processMeta: 結果ファイルが既に存在するなら fetch を呼ばない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const uid = GOOD_META.uniqueId;
  // 結果ファイルを事前に作成
  fs.writeFileSync(path.join(resultsDir, `${uid}.json`), JSON.stringify({ status: 'ok' }));

  const wavPath = path.join(inboxDir, GOOD_META.recordingFile);
  fs.writeFileSync(wavPath, fakeLargeWav());
  const metaPath = path.join(inboxDir, `${uid}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(GOOD_META));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, '既処理の場合 fetch を呼ばないこと');
});

// ── processMeta: エラー時の retry / MAX_RETRIES ────────────────────────────────

test('processMeta: fetch が失敗したとき caps 未満は .error.json を書き結果を書かない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const uid = 'uid-fail1';
  const meta = { ...GOOD_META, uniqueId: uid, recordingFile: `${uid}.wav` };
  const wavPath = path.join(inboxDir, meta.recordingFile);
  fs.writeFileSync(wavPath, fakeLargeWav());
  const metaPath = path.join(inboxDir, `${uid}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  const fakeFetch = async () => { throw new Error('network error'); };

  const opts = {
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  };

  // 1 回目
  await processMeta(opts);
  const errorPath = path.join(resultsDir, `${uid}.error.json`);
  assert.equal(fs.existsSync(errorPath), true, '.error.json が存在すること');
  let errJson = JSON.parse(fs.readFileSync(errorPath, 'utf8'));
  assert.equal(errJson.attempts, 1);
  assert.equal(fs.existsSync(path.join(resultsDir, `${uid}.json`)), false, '結果ファイルはまだない');

  // 2 回目
  await processMeta(opts);
  errJson = JSON.parse(fs.readFileSync(errorPath, 'utf8'));
  assert.equal(errJson.attempts, 2);
  assert.equal(fs.existsSync(path.join(resultsDir, `${uid}.json`)), false);
});

test('processMeta: MAX_RETRIES 到達で status:error の結果を書く', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const uid = 'uid-fail2';
  const meta = { ...GOOD_META, uniqueId: uid, recordingFile: `${uid}.wav` };
  const wavPath = path.join(inboxDir, meta.recordingFile);
  fs.writeFileSync(wavPath, fakeLargeWav());
  const metaPath = path.join(inboxDir, `${uid}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  const fakeFetch = async () => { throw new Error('boom'); };
  const maxRetries = 3;
  const opts = {
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  };

  // maxRetries 回失敗させる
  for (let i = 0; i < maxRetries; i++) {
    await processMeta(opts);
  }

  const resultPath = path.join(resultsDir, `${uid}.json`);
  assert.equal(fs.existsSync(resultPath), true, 'MAX_RETRIES 到達で結果ファイルが書かれること');
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  assert.equal(result.status, 'error');
  assert.ok(result.error, 'error フィールドが存在すること');
  assert.equal(result.uniqueId, uid);
});

// ── processMeta: パストラバーサル防御 ───────────────────────────────────────────

test('processMeta: recordingFile に ../ が含まれる場合 fetch を呼ばず結果を書かない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const uid = 'uid-traversal-file';
  const meta = { ...GOOD_META, uniqueId: uid, recordingFile: '../../etc/passwd' };
  const metaPath = path.join(inboxDir, `${uid}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, 'fetch は呼ばれないこと');
  // resultsDir に何も書かれていないこと
  const written = fs.readdirSync(resultsDir);
  assert.equal(written.length, 0, 'resultsDir に何も書かれていないこと');
});

test('processMeta: recordingFile にバックスラッシュが含まれる場合 fetch を呼ばず結果を書かない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const uid = 'uid-traversal-backslash';
  // Windows 風セパレータでの脱出も弾くこと
  const meta = { ...GOOD_META, uniqueId: uid, recordingFile: 'sub\\evil.wav' };
  const metaPath = path.join(inboxDir, `${uid}.meta.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, 'fetch は呼ばれないこと');
  const written = fs.readdirSync(resultsDir);
  assert.equal(written.length, 0, 'resultsDir に何も書かれていないこと');
});

test('processMeta: uniqueId に / が含まれる場合 fetch を呼ばず resultsDir の外に書かない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const meta = { ...GOOD_META, uniqueId: 'a/b', recordingFile: 'a-b.wav' };
  const metaPath = path.join(inboxDir, 'traversal-uid.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, 'fetch は呼ばれないこと');
  const written = fs.readdirSync(resultsDir);
  assert.equal(written.length, 0, 'resultsDir に何も書かれていないこと');
});

test('processMeta: uniqueId が ../x の場合も fetch を呼ばず結果を書かない', async () => {
  const inboxDir = makeTmpDir();
  const resultsDir = makeTmpDir();

  const meta = { ...GOOD_META, uniqueId: '../x', recordingFile: 'x.wav' };
  const metaPath = path.join(inboxDir, 'traversal-dotdot.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify(meta));

  let fetchCalled = false;
  const fakeFetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };

  await processMeta({
    metaPath,
    inboxDir,
    resultsDir,
    whisperUrl: 'http://fake',
    model: 'large-v3',
    language: 'ja',
    maxRetries: 3,
    fetchImpl: fakeFetch,
    now: () => new Date(),
  });

  assert.equal(fetchCalled, false, 'fetch は呼ばれないこと');
  const written = fs.readdirSync(resultsDir);
  assert.equal(written.length, 0, 'resultsDir に何も書かれていないこと');
});
