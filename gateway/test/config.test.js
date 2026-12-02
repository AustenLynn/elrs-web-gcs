import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DEFAULTS, loadConfig, validateConfig } from '../src/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('the shipped deploy/gateway.json is valid', async () => {
  const cfg = await loadConfig(path.resolve(here, '../../deploy/gateway.json'));
  assert.equal(cfg.listen.port, 8443);
  assert.equal(cfg.tls.cert, '/etc/gcs/tls/cert.pem');
  assert.equal(cfg.coreSocket, '/run/crsf-core/core.sock');
});

test('missing keys fall back to defaults, listen is merged field by field', async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'gcs-cfg-')), 'g.json');
  writeFileSync(file, JSON.stringify({ listen: { port: 9000 } }));
  const cfg = await loadConfig(file);
  assert.equal(cfg.listen.port, 9000);
  assert.equal(cfg.listen.host, DEFAULTS.listen.host);
  assert.equal(cfg.maxCommandAgeMs, 200);
  assert.equal(cfg.tls, null);
});

test('bad values are reported together', () => {
  assert.throws(() => validateConfig({ ...DEFAULTS, listen: { host: 1, port: 70000 }, maxCommandAgeMs: 5000, tls: {} }),
    /listen.port.*listen.host.*tls.*maxCommandAgeMs/);
});

test('relay settings need a wss/ws URL, a room and a hex token', () => {
  const good = { url: 'wss://relay.example.org/relay', room: 'pi1', token: 'ab'.repeat(32) };
  assert.equal(validateConfig({ ...DEFAULTS, relay: good }).relay.room, 'pi1');
  assert.throws(() => validateConfig({ ...DEFAULTS, relay: { ...good, token: 'REPLACE with: openssl rand -hex 32' } }), /relay/);
  assert.throws(() => validateConfig({ ...DEFAULTS, relay: { ...good, url: 'https://x' } }), /relay/);
});

test('auth.usersFile is required and must be a string', () => {
  assert.equal(validateConfig({ ...DEFAULTS, auth: { usersFile: '/tmp/u.json' } }).auth.usersFile, '/tmp/u.json');
  assert.throws(() => validateConfig({ ...DEFAULTS, auth: undefined }), /auth\.usersFile/);
  assert.throws(() => validateConfig({ ...DEFAULTS, auth: {} }), /auth\.usersFile/);
  assert.throws(() => validateConfig({ ...DEFAULTS, auth: { usersFile: 5 } }), /auth\.usersFile/);
});

test('eventLog is null or a path', () => {
  assert.equal(validateConfig({ ...DEFAULTS, eventLog: null }).eventLog, null);
  assert.equal(validateConfig({ ...DEFAULTS, eventLog: '/tmp/e.jsonl' }).eventLog, '/tmp/e.jsonl');
  assert.throws(() => validateConfig({ ...DEFAULTS, eventLog: 5 }), /eventLog/);
});

test('voice defaults to disabled and enabling defaults to bounded dry-run',()=>{
  assert.equal(DEFAULTS.voice,null);
  const cfg=validateConfig({...DEFAULTS,voice:{}});
  assert.deepEqual(cfg.voice,{execution:'dry-run',shortMs:250,mediumMs:500,strength:50});
  for(const voice of [{strength:101},{shortMs:501,mediumMs:500},{execution:'auto'},{apiKey:'secret'},{shortMs:NaN},[]])assert.throws(()=>validateConfig({...DEFAULTS,voice}),/voice/);
});

test('voice accepts an optional turn calibration and vision model, and rejects bad ones',()=>{
  const cfg=validateConfig({...DEFAULTS,voice:{turn:{strength:300,degPerS:90},visionModel:'gpt-5.5'}});
  assert.deepEqual(cfg.voice.turn,{strength:300,degPerS:90});
  assert.equal(cfg.voice.visionModel,'gpt-5.5');
  assert.equal(validateConfig({...DEFAULTS,voice:{logTranscripts:true}}).voice.logTranscripts,true);
  assert.throws(()=>validateConfig({...DEFAULTS,voice:{logTranscripts:'yes'}}),/voice/);
  const d=validateConfig({...DEFAULTS,voice:{move:{strength:300,mPerS:1},climb:{strength:250,mPerS:0.5}}});
  assert.deepEqual([d.voice.move,d.voice.climb],[{strength:300,mPerS:1},{strength:250,mPerS:0.5}]);
  for(const voice of [{move:{strength:900,mPerS:1}},{climb:{strength:250,mPerS:9}},{turn:{strength:1001,degPerS:90}},{turn:{strength:300,degPerS:10}},{turn:'fast'},{visionModel:''},{visionModel:'a b'},{visionModel:42}])
    assert.throws(()=>validateConfig({...DEFAULTS,voice}),/voice/,JSON.stringify(voice));
});
