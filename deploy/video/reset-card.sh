#!/usr/bin/env bash
# Run as root by gcs-video.service (ExecStartPre=+) before MediaMTX opens the capture card.
# The HDMI-to-USB card sometimes comes up wedged (after a Pi reboot USB power stays on): it then
# sends only empty frames. De-authorizing and re-authorizing its USB device re-initializes it, the
# same as unplugging it. Never blocks start-up: anything missing is reported and skipped.
set -uo pipefail
: "${VIDEO_DEVICE:=/dev/video0}" "${VIDEO_SOURCE:=device}" "${SYSFS:=/sys}" "${RESET_PAUSE_S:=2}"
[[ "$VIDEO_SOURCE" == device ]] || exit 0
node=$(readlink -f "$VIDEO_DEVICE" 2>/dev/null)
[[ -n "$node" && -e "$node" ]] || { echo "reset-card: $VIDEO_DEVICE not found, nothing to reset"; exit 0; }
usb=$(readlink -f "$SYSFS/class/video4linux/$(basename "$node")/device/.." 2>/dev/null)
[[ -n "$usb" && -w "$usb/authorized" ]] || { echo "reset-card: no USB device behind $node"; exit 0; }
echo "reset-card: reset USB device $(basename "$usb")"
echo 0 > "$usb/authorized"
sleep "$RESET_PAUSE_S"
echo 1 > "$usb/authorized"
for _ in $(seq 1 40); do [[ -e "$node" ]] && break; sleep 0.25; done
sleep "$RESET_PAUSE_S"   # let uvcvideo finish probing before MediaMTX opens it
exit 0
