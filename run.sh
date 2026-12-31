#!/bin/bash
set -euo pipefail

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! compgen -G "hf/hub/models--mobilint--*" >/dev/null || [ ! -d hf/mblt_model_zoo ]; then
  echo "No models in ./hf/hub. Run ./update.sh first." >&2
  exit 1
fi
# The backend container is given this one device node (docker-compose.yml) and cannot start without it.
NPU_DEVICE="${QBLAB_NPU_DEVICE:-}"
if [ -z "$NPU_DEVICE" ] && [ -f .env ]; then
  # The value as Compose reads it: optional `export`, quotes, trailing comment, spaces or CR removed.
  NPU_DEVICE="$(sed -n -E 's/\r$//; s/^[[:space:]]*(export[[:space:]]+)?QBLAB_NPU_DEVICE[[:space:]]*=[[:space:]]*//p' .env | tail -n 1 |
    sed -E "s/[[:space:]]+#.*\$//; s/[[:space:]]+\$//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/")"
fi
NPU_DEVICE="${NPU_DEVICE:-/dev/aries0}"
if [ ! -e "$NPU_DEVICE" ]; then
  printf '\033[1;31mERROR: %s not found. Is the aries driver loaded? (sudo modprobe aries)\033[0m\n' "$NPU_DEVICE" >&2
  exit 1
fi
# Scripts open the NPU as an unprivileged account without groups (uid 10001), so the node must allow "others".
case "$(stat -c %a "$NPU_DEVICE")" in
  *6|*7) ;;
  *)
    printf '\033[1;31mERROR: %s is not readable and writable for all users (mode %s).\033[0m\n' "$NPU_DEVICE" "$(stat -c %A "$NPU_DEVICE")" >&2
    echo "The ARIES driver creates it as crw-rw-rw-; restore that (sudo chmod a+rw $NPU_DEVICE) or reinstall the driver." >&2
    exit 1
    ;;
esac

# Same as the other Mobilint demos: start the containers and leave the browser to the operator.
# Open http://localhost:3000 (F11 for fullscreen) once the frontend answers.
# All images and model weights were prepared online by update.sh.
docker compose up --no-build --pull never --remove-orphans
