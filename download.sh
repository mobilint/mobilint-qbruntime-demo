#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="${HF_DOWNLOAD_VENV_DIR:-$SCRIPT_DIR/.hf_venv}"
# Keep model weights in a dedicated cache mounted read-only into the backend.
# Authentication stays in the user's HF home and never enters the container.
export HF_HUB_CACHE="$SCRIPT_DIR/hf/hub"

UV_HOME="${UV_USER_HOME:-}"
if [ -z "$UV_HOME" ] && [ "${SUDO_USER-}" ] && [ "$SUDO_USER" != "root" ]; then
  UV_HOME="$(getent passwd "$SUDO_USER" | cut -d: -f6)"
fi

if [ -n "$UV_HOME" ] && [ -d "$UV_HOME/.local/bin" ]; then
  export PATH="$UV_HOME/.local/bin:$PATH"
fi

if [ -d "$HOME/.local/bin" ]; then
  export PATH="$HOME/.local/bin:$PATH"
fi

if ! command -v uv >/dev/null 2>&1; then
  echo "uv not found. Please install uv before running this script."
  echo "See: https://docs.astral.sh/uv/getting-started/installation/"
  exit 1
fi

echo "Preparing Hugging Face download environment: $VENV_DIR"
if [ ! -d "$VENV_DIR" ]; then
  uv venv "$VENV_DIR"
fi

if [ -x "$VENV_DIR/bin/python" ]; then
  VENV_PYTHON="$VENV_DIR/bin/python"
else
  echo "Cannot find venv python at $VENV_DIR/bin/python"
  exit 1
fi

uv pip install --python "$VENV_PYTHON" 'huggingface-hub>=1.0' pyyaml

mkdir -p "$HF_HUB_CACHE"
# Every mobilint/... repo named in backend/tracks/*/track.yaml (aries-rb builds) into ./hf/hub,
# and the .mxq files of track C into ./hf/mblt_model_zoo/aries-rb/.
status=0
"$VENV_PYTHON" "$SCRIPT_DIR/scripts/download_models.py" || status=$?

# The backend reads the models as an unprivileged account (uid 10001), whatever the umask they were downloaded with.
chmod -R a+rX "$SCRIPT_DIR/hf" || echo "WARNING: could not make ./hf readable for the backend's visitor account" >&2
exit "$status"
