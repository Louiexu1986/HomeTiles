#!/usr/bin/env bash
# One-time flash for the CJK-enabled HomeTiles firmware (Waveshare 4B, ESP32-P4 rev3).
#
# Prerequisites:
#   - Device in download mode and visible (run: esptool --chip esp32p4 --port $PORT chip-id)
#   - A compiled `waveshare_b4_rev3` app binary and its partition table (see README.md)
#   - fonts.bin (tools/generate-cjk-fonts.mjs output)
#
# What this writes (and, critically, what it does NOT):
#   0x8000     partitions.bin       NEW partition table (adds the `fonts` partition)
#   0xe000     boot_app0.bin        reset OTA state -> boot app0
#   0x10000    HomeTiles.ino.bin    app image
#   0x1000000  fonts.bin            CJK font blob
#   (nvs @0x9000 and spiffs @0xD10000 are left untouched -> settings/config preserved)
#
# Usage:
#   HT_PORT=/dev/cu.usbmodemXXXX HT_APP=.../HomeTiles.ino.bin HT_PART=.../HomeTiles.ino.partitions.bin \
#     HT_FONT=build/cjk/fonts.bin HT_BOOTAPP=.../boot_app0.bin bash tools/cjk/flash-cjk.sh
#
# The script only prints the commands by default. Set EXECUTE=1 to actually run them.

set -euo pipefail

PORT="${HT_PORT:?set HT_PORT (serial/DFU port)}"
APP="${HT_APP:?set HT_APP (app .bin)}"
PART="${HT_PART:?set HT_PART (partitions .bin)}"
FONT="${HT_FONT:?set HT_FONT (fonts.bin)}"
BOOTAPP="${HT_BOOTAPP:?set HT_BOOTAPP (boot_app0.bin)}"
EXECUTE="${EXECUTE:-0}"

CHIP=esp32p4

run() {
  echo "\$ $*"
  if [ "$EXECUTE" = "1" ]; then "$@"; fi
}

echo "== 1. Identify chip (expect a rev3.0+ ESP32-P4) =="
run esptool --chip "$CHIP" --port "$PORT" chip-id

echo
echo "== 2. (optional) back up NVS 0x9000..0xe000 to nvs-backup.bin =="
run esptool --chip "$CHIP" --port "$PORT" read_flash 0x9000 0x5000 nvs-backup.bin

echo
echo "== 3. Write partition table + reset OTA to app0 + app + fonts =="
run esptool --chip "$CHIP" --port "$PORT" --baud 921600 \
  write_flash \
  0x8000 "$PART" \
  0xe000 "$BOOTAPP" \
  0x10000 "$APP" \
  0x1000000 "$FONT"

echo
echo "== 4. Reboot and verify (Web Admin should now render Chinese titles; serial logs show 'loaded ..px CJK font') =="
echo "Done (EXECUTE=$EXECUTE)."
