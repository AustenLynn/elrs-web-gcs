// deploy/video/capture.sh restarts the capture when frames stop: a dongle that comes up
// broken at boot (uvcvideo -71) leaves ffmpeg waiting forever with no picture, and MediaMTX
// only restarts the command once it exits. A fake ffmpeg on PATH plays each failure.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const bashMajor = Number(execFileSync('bash', ['-c', 'echo ${BASH_VERSINFO[0]}']).toString());
const btest = (name, options, fn) => test(name, { ...options, skip: bashMajor < 5 && `needs bash 5, found ${bashMajor}` }, fn);
const capture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../deploy/video/capture.sh');
const dir = mkdtempSync(path.join(tmpdir(), 'gcs-capture-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// FAKE_MODE: stall (progress, frame count frozen), silent (no output at all),
// flow (frames advance for 3 s, then ffmpeg ends), deaf (frozen and ignores SIGINT)
writeFileSync(path.join(dir, 'ffmpeg'), `#!/usr/bin/env bash
echo $$ > "$FAKE_DIR/pid"
printf '%s\\n' "$@" > "$FAKE_DIR/args"
child=
trap '[[ -n $child ]] && kill $child; exit 0' INT
case $FAKE_MODE in
  stall) while :; do echo frame=7; echo progress=continue; sleep 0.2; done ;;
  silent) sleep 30 & child=$!; wait ;;
  flow) for i in $(seq 1 15); do echo frame=$i; echo progress=continue; sleep 0.2; done; echo progress=end ;;
  deaf) trap '' INT; while :; do echo frame=7; sleep 0.2; done ;;
esac
`);
chmodSync(path.join(dir, 'ffmpeg'), 0o755);

// Each run gets its own stall counter directory unless a test shares one on purpose.
function run(mode, { stallS = 1, env = {} } = {}) {
  const fakeDir = mkdtempSync(path.join(dir, `${mode}-`));
  const started = Date.now();
  const p = spawn('bash', [capture], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: fakeDir, FAKE_MODE: mode, VIDEO_STALL_S: String(stallS),
      VIDEO_STATE_DIR: fakeDir, VIDEO_RESTART_PID: '0', ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  p.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve) => p.on('exit', (code, signal) => resolve({ code, signal, stderr, ms: Date.now() - started })));
  return { p, done, fakeDir };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(fakeDir, ms = 3000) {
  const pid = Number(readFileSync(path.join(fakeDir, 'pid'), 'utf8'));
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (!alive(pid)) return true;
  return false;
}
const pidWritten = async (fakeDir) => {
  for (const end = Date.now() + 3000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (existsSync(path.join(fakeDir, 'pid'))) return;
  throw new Error('fake ffmpeg never started');
};

btest('frozen frame count: capture.sh stops ffmpeg and exits so MediaMTX restarts it', { timeout: 10000 }, async () => {
  const { done, fakeDir } = run('stall');
  const r = await done;
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /no new frames for 1 s, restarting/);
  assert.ok(r.ms < 4000, `took ${r.ms} ms`);
  assert.ok(await gone(fakeDir), 'ffmpeg still running');
});

btest('ffmpeg that prints nothing at all is restarted too', { timeout: 10000 }, async () => {
  const { done, fakeDir } = run('silent');
  const r = await done;
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /ffmpeg silent for 1 s, restarting/);
  assert.ok(await gone(fakeDir), 'ffmpeg still running');
});

btest('advancing frames are left alone for longer than the stall limit', { timeout: 10000 }, async () => {
  const { done, fakeDir } = run('flow');
  const r = await done;
  assert.ok(r.ms >= 2500, `stopped after ${r.ms} ms while frames were flowing`);
  assert.doesNotMatch(r.stderr, /restarting/);
  const args = readFileSync(path.join(fakeDir, 'args'), 'utf8').split('\n');
  assert.ok(args.includes('-nostdin'));
  assert.equal(args[args.indexOf('-progress') + 1], 'pipe:1');
});

btest('ffmpeg that ignores SIGINT is killed', { timeout: 10000 }, async () => {
  const { done, fakeDir } = run('deaf');
  const r = await done;
  assert.notEqual(r.code, 0);
  assert.ok(await gone(fakeDir, 5000), 'ffmpeg survived');
});

btest('stopping capture.sh (MediaMTX sends SIGINT) stops ffmpeg', { timeout: 10000 }, async () => {
  const { p, done, fakeDir } = run('flow', { stallS: 30 });
  await pidWritten(fakeDir);
  p.kill('SIGINT');
  await done;
  assert.ok(await gone(fakeDir), 'ffmpeg left running after capture.sh stopped');
});

// A card that comes up wedged (uvcvideo -71, empty frames) is not cured by restarting ffmpeg: only a
// USB reset is. After VIDEO_RESET_AFTER stalls in a row capture.sh stops MediaMTX (the video
// service restarts, and its root ExecStartPre resets the card). Frames that flow clear the count.
function bystander() {
  const p = spawn('sleep', ['30']);
  after(() => p.kill('SIGKILL'));
  return p;
}
btest('three stalls in a row stop the video service so it restarts and resets the card', { timeout: 30000 }, async () => {
  const state = mkdtempSync(path.join(dir, 'state-'));
  const mediamtx = bystander();
  const env = { VIDEO_STATE_DIR: state, VIDEO_RESET_AFTER: '3', VIDEO_RESTART_PID: String(mediamtx.pid) };
  for (const n of [1, 2]) {
    const r = await run('stall', { env }).done;
    assert.doesNotMatch(r.stderr, /resetting the capture card/, `stall ${n}`);
    assert.equal(mediamtx.exitCode ?? mediamtx.signalCode, null);
  }
  const r = await run('silent', { env }).done;
  assert.match(r.stderr, /3 stalls in a row: restarting the video service to reset the capture card/);
  await new Promise((resolve) => (mediamtx.signalCode ? resolve() : mediamtx.on('exit', resolve)));
  assert.equal(mediamtx.signalCode, 'SIGTERM');
  assert.equal(readFileSync(path.join(state, 'capture-stalls'), 'utf8').trim(), '0');
});
btest('flowing frames clear the stall count; the test pattern never escalates', { timeout: 30000 }, async () => {
  const state = mkdtempSync(path.join(dir, 'state-'));
  const mediamtx = bystander();
  const env = { VIDEO_STATE_DIR: state, VIDEO_RESET_AFTER: '2', VIDEO_RESTART_PID: String(mediamtx.pid) };
  await run('stall', { env }).done;
  await run('flow', { env }).done;
  assert.equal(readFileSync(path.join(state, 'capture-stalls'), 'utf8').trim(), '0');
  await run('stall', { env }).done;
  assert.equal(mediamtx.exitCode ?? mediamtx.signalCode, null);
  for (const n of [1, 2, 3]) await run('stall', { env: { ...env, VIDEO_SOURCE: 'test' } }).done;
  assert.equal(mediamtx.exitCode ?? mediamtx.signalCode, null);
});

const reset = path.resolve(path.dirname(capture), 'reset-card.sh');
btest('reset-card.sh re-authorizes the USB device behind the video node and never blocks start-up', { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(dir, 'sys-'));
  const usb = path.join(root, 'devices/usb1/1-1/1-1.4');
  mkdirSync(path.join(usb, '1-1.4:1.0'), { recursive: true });
  writeFileSync(path.join(usb, 'authorized'), '1\n');
  mkdirSync(path.join(root, 'class/video4linux/video0'), { recursive: true });
  symlinkSync(path.join(usb, '1-1.4:1.0'), path.join(root, 'class/video4linux/video0/device'));
  const node = path.join(root, 'video0');
  writeFileSync(node, '');
  const go = (env) => new Promise((resolve) => {
    const p = spawn('bash', [reset], { env: { ...process.env, SYSFS: root, RESET_PAUSE_S: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (code) => resolve({ code, out }));
  });
  const ok = await go({ VIDEO_DEVICE: node });
  assert.equal(ok.code, 0);
  assert.match(ok.out, /reset USB device 1-1\.4/);
  assert.equal(readFileSync(path.join(usb, 'authorized'), 'utf8').trim(), '1');
  for (const env of [{ VIDEO_DEVICE: path.join(root, 'video9') }, { VIDEO_DEVICE: node, VIDEO_SOURCE: 'test' }]) {
    const r = await go(env);
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.out, /reset USB device/);
  }
});
