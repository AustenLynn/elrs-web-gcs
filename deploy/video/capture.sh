#!/usr/bin/env bash
# Started by MediaMTX (runOnInit): capture the FPV receiver's HDMI output through the
# USB dongle (MJPEG), encode H.264 on the Pi 4's hardware encoder, publish to MediaMTX.
# Settings come from /etc/gcs/video.env. VIDEO_SOURCE=test uses a generated test pattern
# instead of the dongle (to check the video path without the receiver).
#
# Stall watchdog: a dongle that comes up broken (uvcvideo "-71" at boot) leaves ffmpeg
# waiting forever with no picture, and MediaMTX restarts the command only once it exits.
# So ffmpeg reports its frame count every second, and when the count stays the same for
# VIDEO_STALL_S seconds (or ffmpeg prints nothing) this script stops ffmpeg and exits;
# runOnInitRestart then starts a fresh capture.
#
# A card that comes up wedged (seen after a Pi reboot: empty frames, uvcvideo -71) is not cured
# by a new ffmpeg, only by a USB reset. After VIDEO_RESET_AFTER stalls in a row (frames that flow
# clear the count) this script stops MediaMTX; gcs-video.service (Restart=always) starts again and
# its root ExecStartPre (reset-card.sh) resets the card first.
set -euo pipefail
: "${VIDEO_DEVICE:=/dev/video0}" "${VIDEO_SIZE:=1280x720}" "${VIDEO_FPS:=30}" "${VIDEO_BITRATE:=2500k}" "${VIDEO_SOURCE:=device}"
: "${VIDEO_STALL_S:=5}" "${VIDEO_RESET_AFTER:=3}" "${VIDEO_STATE_DIR:=/var/lib/gcs-video}" "${VIDEO_RESTART_PID:=$PPID}"
stalls_file="$VIDEO_STATE_DIR/capture-stalls"
read_stalls() { local n; n=$(cat "$stalls_file" 2>/dev/null || true); [[ $n =~ ^[0-9]+$ ]] && echo "$n" || echo 0; }
write_stalls() { { echo "$1" > "$stalls_file.tmp" && mv "$stalls_file.tmp" "$stalls_file"; } 2>/dev/null || true; }

if [[ "$VIDEO_SOURCE" == "test" ]]; then
  input=(-re -f lavfi -i "testsrc2=size=${VIDEO_SIZE}:rate=${VIDEO_FPS}")
else
  input=(-fflags nobuffer -f v4l2 -input_format mjpeg -video_size "$VIDEO_SIZE" -framerate "$VIDEO_FPS" -i "$VIDEO_DEVICE")
fi

# ffmpeg runs in the background; its progress report (key=value lines) arrives on fd 3
exec 3< <(exec ffmpeg -hide_banner -loglevel warning -nostdin -stats_period 1 -progress pipe:1 "${input[@]}" \
  -vf format=yuv420p -c:v h264_v4l2m2m -b:v "$VIDEO_BITRATE" -g "$VIDEO_FPS" -bf 0 \
  -f rtsp -rtsp_transport tcp "rtsp://127.0.0.1:${RTSP_PORT:-8554}/${MTX_PATH:-fpv}")
ffmpeg_pid=$!

# SIGINT first (ffmpeg closes the stream cleanly), SIGKILL if it is stuck in the driver
stop_ffmpeg() {
  kill -INT "$ffmpeg_pid" 2>/dev/null || return 0
  for _ in {1..30}; do
    kill -0 "$ffmpeg_pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL "$ffmpeg_pid" 2>/dev/null || true
  # let the kernel release the device before MediaMTX starts the next capture
  for _ in {1..10}; do kill -0 "$ffmpeg_pid" 2>/dev/null || return 0; sleep 0.1; done
}
trap 'stop_ffmpeg; exit 130' INT
trap 'stop_ffmpeg; exit 143' TERM HUP

now_us() { echo "${EPOCHREALTIME//[.,]/}"; }

# Returns when frames stop (stalled=1, restart needed) or ffmpeg ends (it printed its own error).
# The first real increase of the frame count marks the card as working and clears the stall count.
stalled=0
watch_frames() {
  local key val last= since rc flowing=0
  since=$(now_us)
  while :; do
    rc=0
    IFS='=' read -r -t "$VIDEO_STALL_S" key val <&3 || rc=$?
    if (( rc > 128 )); then
      echo "capture.sh: ffmpeg silent for ${VIDEO_STALL_S} s, restarting" >&2
      stalled=1
      return
    fi
    (( rc == 0 )) || return
    [[ "$key" == frame ]] || continue
    if [[ "$val" != "$last" ]]; then
      if [[ -n "$last" ]] && (( ! flowing )); then flowing=1; write_stalls 0; fi
      last=$val
      since=$(now_us)
    elif (( $(now_us) - since >= VIDEO_STALL_S * 1000000 )); then
      echo "capture.sh: no new frames for ${VIDEO_STALL_S} s, restarting" >&2
      stalled=1
      return
    fi
  done
}

watch_frames
stop_ffmpeg
if (( stalled )) && [[ "$VIDEO_SOURCE" == device ]] && (( VIDEO_RESET_AFTER > 0 )); then
  stalls=$(( $(read_stalls) + 1 ))
  if (( stalls >= VIDEO_RESET_AFTER )); then
    write_stalls 0
    echo "capture.sh: $stalls stalls in a row: restarting the video service to reset the capture card" >&2
    (( VIDEO_RESTART_PID > 1 )) && kill -TERM "$VIDEO_RESTART_PID" 2>/dev/null
  else
    write_stalls "$stalls"
  fi
fi
exit 1
