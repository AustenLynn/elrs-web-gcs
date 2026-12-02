// Gateway settings: a JSON file merged over these defaults.
import { validatePresets } from '../../web/js/voicemaneuver.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULTS = Object.freeze({
  listen: { host: '0.0.0.0', port: 8443 },
  tls: null, // { cert: '/etc/gcs/tls/cert.pem', key: '/etc/gcs/tls/key.pem' }; null = plain HTTP (tests only)
  coreSocket: '/run/crsf-core/core.sock',
  webRoot: path.resolve(here, '../../web'),
  maxCommandAgeMs: 200,
  voice: null,
  video: null, // { whep: 'http://127.0.0.1:8889/fpv/whep' }; null = no video
  auth: { usersFile: '/var/lib/gcs/users.json' },
  eventLog: null, // connection log file (JSON lines); null = stdout (journal)
  controlTrace: false, // per-command timing events in eventLog; bench measurements only
  relay: null, // { url: 'wss://relay.example.org/relay', room: 'pi1', token: '...', insecure: false }
});

export function validateConfig(cfg) {
  const problems = [];
  if (cfg.voice != null) {
    try {
      if (typeof cfg.voice !== 'object' || Array.isArray(cfg.voice)) throw Error();
      const voice = { execution: 'dry-run', shortMs: 250, mediumMs: 500, strength: 50, ...cfg.voice };
      if (!['dry-run', 'enabled'].includes(voice.execution) || Object.keys(voice).some(k => !['execution','shortMs','mediumMs','strength','turn','move','climb','visionModel','logTranscripts'].includes(k))) throw Error();
      if (voice.logTranscripts !== undefined && typeof voice.logTranscripts !== 'boolean') throw Error();
      if (voice.visionModel !== undefined && (typeof voice.visionModel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(voice.visionModel))) throw Error();
      validatePresets(voice);
      cfg.voice = voice;
    } catch { problems.push('voice must contain valid execution and bounded presets'); }
  }
  if (!Number.isInteger(cfg.listen?.port) || cfg.listen.port < 0 || cfg.listen.port > 65535) problems.push('listen.port must be 0..65535');
  if (typeof cfg.listen?.host !== 'string') problems.push('listen.host must be a string');
  if (cfg.tls !== null && (typeof cfg.tls?.cert !== 'string' || typeof cfg.tls?.key !== 'string')) problems.push('tls must be null or { cert, key }');
  if (typeof cfg.coreSocket !== 'string') problems.push('coreSocket must be a path');
  if (typeof cfg.webRoot !== 'string') problems.push('webRoot must be a path');
  if (typeof cfg.maxCommandAgeMs !== 'number' || cfg.maxCommandAgeMs < 20 || cfg.maxCommandAgeMs > 1000) problems.push('maxCommandAgeMs must be 20..1000');
  if (cfg.video !== null && !/^http:\/\/[^/]+\/.+/.test(cfg.video?.whep ?? '')) problems.push('video must be null or { whep: "http://host:port/path/whep" }');
  if (cfg.relay !== null && (!/^wss?:\/\//.test(cfg.relay?.url ?? '') || typeof cfg.relay?.room !== 'string' ||
      !/^[0-9a-f]{32,}$/i.test(cfg.relay?.token ?? ''))) problems.push('relay must be null or { url: "wss://...", room, token: 32+ hex chars }');
  if (cfg.eventLog !== null && typeof cfg.eventLog !== 'string') problems.push('eventLog must be null or a file path');
  if (typeof cfg.controlTrace !== 'boolean') problems.push('controlTrace must be boolean');
  if (cfg.controlTrace && !cfg.eventLog) problems.push('controlTrace needs an eventLog file');
  if (typeof cfg.auth?.usersFile !== 'string') problems.push('auth.usersFile must be a path');
  if (problems.length) throw new Error(`invalid gateway config: ${problems.join('; ')}`);
  return cfg;
}

export async function loadConfig(file) {
  const raw = JSON.parse(await readFile(file, 'utf8'));
  const cfg = { ...DEFAULTS, ...raw, listen: { ...DEFAULTS.listen, ...raw.listen }, auth: { ...DEFAULTS.auth, ...raw.auth } };
  return validateConfig(cfg);
}
