# Gateway-origin bilingual voice demo

Voice is disabled in the shipped `deploy/gateway.json` (`"voice": null`). This is an experimental timed-input demo, with real microphone recognition and aircraft calibration still pending operator validation. Start with simulation and follow [the evaluation and calibration procedure](../procedures/voice-demo.md).

## Connection and microphone

Use the authenticated gateway pilot page over HTTPS with a certificate trusted by the PC/Android device. A certificate warning bypass alone may not make microphone access available; install the local CA correctly or use a trusted HTTPS origin. Plain HTTP on a LAN IP is not a microphone secure context. Localhost can be used for development. The page needs `navigator.mediaDevices.getUserMedia` and `MediaRecorder.isTypeSupported`.

The capture implementation chooses `audio/webm;codecs=opus`, otherwise `audio/mp4`; the gateway also accepts their supported normalized MIME forms. Desktop/Android browser support must be checked on the actual device: a browser name alone does not guarantee these codecs. Unsupported media or denied permission gives no maneuver. Automated Firefox tests use substituted media and do not certify actual microphone behavior. Keep the page visible and focused. Locking/suspending the phone cancels pending/executing work.

Voice works at the gateway origin, including the existing tunnel to that origin. `?room=` relay and observer pages cannot use voice. Do not route the audio endpoint through the relay. Local control remains on the existing WebSocket path; voice requires outgoing internet HTTPS from the gateway to `api.openai.com`.

## Server settings and credential

Node.js 22 or newer and the existing gateway dependencies are sufficient. In the deployed `/etc/gcs/gateway.json`, replace only the voice property for simulation:

```json
"voice": { "execution": "dry-run", "shortMs": 250, "mediumMs": 500, "strength": 50 }
```

An empty voice object also selects those simulation defaults. `"execution": "enabled"` permits real timed overlays only after recognition, provided all readiness checks pass. Only enable it after the props-off checks below. Set `"voice": null` to disable again. Configuration changes take effect at gateway startup; they are not hot-reloaded.

The systemd unit optionally reads `/etc/gcs/openai.env`. During an explicitly authorized operator setup session, an administrator must create this file outside the checkout, owned by root with mode `0600`, containing one assignment:

```text
OPENAI_API_KEY=<operator-provided API key>
```

Use an editor or credential manager that does not echo the key into shell history, logs, screenshots or chat. Do not put it in JSON, browser storage, URLs, service command arguments, repository files or version control. Systemd reads the root-managed file before starting the service as `gcs`; do not make the file world-readable. Install the updated unit and reload systemd only in an authorized deployment session, then restart the gateway when control is safely disarmed. A restart loses the pilot session and requires reconnecting and following the existing recovery/arming procedure. This guide does not itself authorize a service restart or deployment.

For a local development process, provide `OPENAI_API_KEY` through its environment using your credential tooling, then run `node gateway/src/main.js /path/to/gateway.json`. The key must permit the implementation's transcription and Decisions calls (`gpt-transcribe` at `/v1/audio/transcriptions`, then `gpt-6-luna` at `/v1/decisions`); account/model availability must be checked before evaluation. Requests incur API usage, including in simulation. Missing credentials preserve gateway startup and manual control; a submitted voice request reports `provider_unconfigured`. Public `/voice/config` contains only execution, presets and limits, never the key or pilot capability.

## Controls and bounds

While disarmed, choose **Micrófono** (prepare while disarmed) and grant permission. With the pilot engaged, tap **Hablar**, speak one short command, then tap **Enviar** to submit. Releasing the first tap keeps recording. On desktop, hold **V** and release to submit. Button and V recordings have separate ownership: the other input cannot submit them, and busy activations are ignored. **C**, the cancel button or deliberate manual control cancels locally immediately. V/C shortcuts ignore text inputs and modifiers. Cancel does not promise that already-started provider billing stops. No second confirmation is shown: enabled mode executes a validated result on the next existing control tick. Simulation shows the result and never overlays movement; practice while disarmed.

Examples: `adelante`, `move right a little`, `gira izquierda moderado`, `forward un poco`. Plain directions select short; qualitative medium requests select medium. `otra vez`/`repeat` repeats the last successfully completed direction at short duration. Cancellation clears that history. Arming, throttle/altitude, modes, landing, turtle and failsafe clearing stay manual. Negation, distances/meters, numeric durations, compound actions, hypothetical speech and ambiguity should produce no action; validate this empirically before any live demo.

Defaults are 250/500 ms and strength 50 per mille. Hard bounds are positive integer durations up to 1000 ms and strength up to 100 per mille, with short ≤ medium. They are engineering input bounds, not measured distances. Horizontal/yaw overlays preserve manual throttle. Normal mode plus fresh armed status and actual Normal telemetry, exact active pilot ownership, engagement, focus/visibility/connection and neutral horizontal/yaw controls with no held manual controls are required for live execution. Keep manual control ready throughout.

Live voice requires manual arming after preparing the microphone while disarmed. The gateway publishes `status.voice={ready,reason,epoch}` and uses that same computation before and after recognition. Each live recording binds the confirmation epoch at press through `X-Voice-Epoch`. An interruption invalidates older recordings and results even if RF and Normal recover before upload or recognition completes; only a new utterance can execute. Missing/stale epochs fail closed, including an interruption hidden between status updates. “Repite el comando” asks for a fresh recording after a recovered interruption. Simulation remains usable without an epoch, RF or arming. The browser requires `ready === true` alongside its current local safety checks; missing/legacy flags fail closed. A rejection reports one short Spanish prerequisite with a full accessible title, for example “Arma manualmente”, “Sin enlace RF” or “Confirma Normal”. While idle, that prerequisite follows new gateway status and clears when readiness returns, including an identical Normal report; a new utterance is unnecessary to clear the label. Readiness feedback preserves provider errors; live active work is discarded on readiness loss or epoch change. FAILSAFE, HOLD, LANDING and unknown non-operational states use `unsafe_state` / “Recupera el control”, directing the existing manual recovery procedure instead of suggesting arming through a safety latch. Voice never arms the aircraft.

Core status and positive RF link telemetry must each be **less than 500 ms old**. An actual Normal-mode report confirms state; it does not expire simply because the aircraft sends mode reports sparsely. Continuous status/RF never synthesizes a mode report or renews its receipt timestamp. A harmless pilot-session change or manual disarm/rearm preserves physical Normal confirmation while mode/Turtle targets and RF/core liveness remain valid; session ownership and manual arming are still checked separately. RF loss, invalid RF quality, an RF/core gap of 500 ms or more, core reconnect, unsafe flight-state entry, and requested or observed mode/Turtle changes invalidate confirmation. RF recovery alone cannot restore it: a new actual Normal report is required. Even mode/Turtle requests that return to Normal/off before the next status tick invalidate it. If reconfirmation is needed, use the existing manual mode controls **while disarmed**; never automatically cycle modes or clear failsafe. Cached browser telemetry cannot authorize voice. The prior core fix still forwards every actual received mode report, including identical values, without inventing keepalive frames.

Recordings must be shorter than 5 s and ≤512 KiB; overlong speech is discarded rather than truncated. Recorder errors and the 5 s capture limit return immediately to idle with `capture_failed` or `recording_timeout`, so a new tap or V press can start; timeout never submits automatically. Upload deadline is 6 s, provider processing 5 s, result lifetime 6 s from release, and status freshness 500 ms. Late, canceled, stale or invalid results cannot start motion. These differ from the existing 200 ms control-packet-age limit. No command queue exists. Neutral input does not prove stopping, hovering or position hold.

## Presentation commands (added 2026-12-01)

Eight more commands, for demonstrations. Three never move the aircraft; five are yaw-only turns.

| Say (ES / EN) | Choice | What happens |
|---|---|---|
| «¿Qué ves?», «describe lo que ves» / "what do you see" | `describe_view` | The page grabs one frame of the FPV video, sends it to `POST /voice/describe`, and reads the AI's one- or two-sentence description aloud (and shows it). |
| «Dron status» (also «estado del dron», «¿cómo está el dron?») / "drone status" | `status_report` | The page reads its own telemetry aloud: armed state, battery voltage, link quality, flight mode. Missing values are said as missing. |
| «Toma una foto», «captura» / "take a picture" | `take_photo` | The page saves the current video frame as `dron-YYYYMMDD-HHMMSS.jpg` (browser download). |
| «Gira 45 / 90 / 120 / 180 grados a la izquierda / derecha» / "turn left / right 120 degrees" | `turn_left_45` … `turn_right_180` | Yaw only, for angle / `degPerS` seconds. Other angles, or no direction, give no action. |
| «Media vuelta», «mira al público» / "face the audience" | `turn_right_180` | Yaw right for 180 / `degPerS` seconds. |
| «Da una vuelta completa» / "spin around" | `turn_360` | Yaw right for 360 / `degPerS` seconds. |
| «Saluda al público» / "wave to the audience" | `wave` | Yaw left 20°, right 40°, left 20°: back to the starting heading. |

| «Avanza / retrocede un metro / dos metros» / "go forward one meter" | `forward_1m`, `forward_2m`, `backward_1m`, `backward_2m` | Pitch at `move.strength` for metres / `move.mPerS` seconds. |
| «Sube un metro / dos metros», «levanta el dron un metro» / "go up one meter" | `up_1m`, `up_2m` | Throttle = the pilot's own hover stick + `climb.strength`, for metres / `climb.mPerS` seconds, then back to the pilot's stick. |

Any other angle or distance, going down, negation and compound requests still give no action.

**Ruling (2026-12-01, requested by the team for the flight demo): voice may now push the throttle,
up only.** `up_1m`/`up_2m` add a bounded push (≤ 400 per mille) on top of the pilot's live throttle
for a calibrated time; Normal mode holds height at the pilot's stick, so the climb ends where the
pilot left it. There is deliberately no voice descent: the aircraft reports no height, and a timed
descent from a low hover would reach the ground. All other voice rules stay: never arms, needs
Normal + armed + live RF + the engaged pilot, any manual input or **C** cancels at once, and no
command queue. Metres are open-loop estimates (stick time × measured speed), never measured
distances; expect wind and battery to change them.

**The three info commands** need the engaged, visible pilot page but not flight readiness. In `enabled`
mode, a recording made while the *only* missing condition is arming (`not_armed`) is still recognized,
and only an info result is acted on: a movement result is refused after recognition with
`not_ready`/`not_armed`. Every other readiness problem still rejects before any provider call. Answers
are spoken with the browser's own speech synthesis (`es-MX` / `en-US`); the page stops speaking when
the pilot presses **Hablar**, so the microphone does not hear it. `/voice/describe` accepts one JPEG
(≤ 1 MiB) from the exact active pilot (same cookie, session and capability headers as
`/voice/command`, plus `X-Voice-Lang: es|en`), one at a time and at most once a second, with a 10 s
provider deadline. Frames and answers are not stored. The description goes to OpenAI's Responses API
with `detail: "low"`; set the model with `"visionModel"` (default `gpt-5.5`; check that your account has
it). The prompt ignores the OSD overlay, never identifies people, and treats text in the picture as
untrusted.

**Practice on the ground (2026-12-01).** In `enabled` mode, a recording made while the only missing
condition is arming is still recognized; a movement (or no-action) result comes back marked
`practice: true`. The page shows it as *Práctica (desarmado): sin movimiento* and says aloud what it
understood («Entendí: Gira 90° a la derecha. Práctica: el dron está desarmado, no se mueve.» or «No
entendí un comando. Escuché: …»), and never executes it, even if the drone is armed by the time the
result arrives. Simulation (`dry-run`) results are spoken the same way. Use this to check recognition
before flying.

**Turns need a calibration** and stay off without one (`turn_uncalibrated`, shown as *sin calibrar*):

```json
"voice": { "execution": "dry-run", "turn": { "strength": 300, "degPerS": 90 }, "visionModel": "gpt-5.5" }
```

`strength` is the yaw deflection in per mille (1–500, half stick at most). `degPerS` is the yaw rate
the aircraft actually reaches at that deflection (45–720, so a full turn lasts at most 8 s). The values
above are placeholders, **not measurements**. Measure in a supervised Normal-mode flight: with a guess
for `degPerS`, command «da una vuelta completa», note the angle actually turned, and set
`degPerS = guess × 360 / angle turned`. Repeat until a full turn ends within about ±20° of the start.
**Distances need their own calibrations** and stay off without them (`distance_uncalibrated`):

```json
"move": { "strength": 300, "mPerS": 1.5 }, "climb": { "strength": 200, "mPerS": 1.0 }
```

`move.strength` (1–500 per mille) is the pitch deflection, `climb.strength` (1–400) the throttle push
above hover; `mPerS` is the speed actually reached (0.25–3 m/s forward, 0.25–2 m/s up, so 2 m lasts at
most 8 s). The first guesses above are deliberately fast, so an uncalibrated command moves *less*
than asked. Calibrate in a supervised Normal-mode flight from a hover at about 1.5 m: say «avanza un
metro», measure the distance flown, set `mPerS = guess × metres flown / 1`; the same with «sube un
metro» for `climb`. Read the hover throttle from the flight's stick log
(`/var/log/crsf-core/events.jsonl`) if the climb looks wrong.

Turns are open-loop timed yaw like the other voice maneuvers: any manual input, **C**, a lost
condition or a hidden page stops them at once, and throttle stays manual. A turn does not change what
«otra vez» repeats.

## Optional timing trace

Add `?measure` (or `&measure`) before loading the page. `window.voiceLatency.snapshot()` returns at most 512 memory-only timing rows; `window.voiceLatency.clear()` clears them. Reload clears them too. Save manually only if required for a bench record. Without the query parameter, no voice trace is constructed or exposed.

Events are release, recognition_start, transcription, decision, recognition_end, maneuver_start, maneuver_end and cancel. `atMs` is browser monotonic time. Transcription/decision rows are recorded when a validated response arrives; `durationMs` is the server-reported duration, not a browser timestamp for the remote stage boundary. Recognition duration includes transport. Maneuver end records when the control loop first observes completion, not a measured aircraft stop. Cancel records a busy operation being invalidated. Rows contain no audio, transcript, request ID, session, capability or API key. They are never automatically persisted, logged or uploaded. Existing `controlLatency` measurements remain separate; neither measures RF or aircraft response.
