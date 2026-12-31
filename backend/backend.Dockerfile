FROM python:3.12-slim-trixie

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    procps \
    libglib2.0-0 \
    libgl1 \
    libgomp1 \
    ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# uv from PyPI: a remote ADD is re-checked by BuildKit on every build, which
# would make every rebuild need network even when nothing changed.
RUN pip install --no-cache-dir uv==0.13.9

WORKDIR /app
COPY pyproject.toml ./
# The Mobilint SDK (qb Runtime, mobilint-ml, transformers-mblt, mblt-vision-python) is the PyPI release.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system --torch-backend=cpu torch torchaudio torchvision torchcodec && \
    uv pip install --system -r pyproject.toml && \
    python -c 'import qbruntime, mbltml, transformers_mblt, mblt_vision, fastapi, openai; assert hasattr(mbltml, "MBLTML_TARGET_DEVICE_ARIES_RB")'

# Track A server: vllm-mblt (vLLM 0.32.0, Python 3.11+) in its own venv so its pins never touch the backend.
# --torch-backend=cpu as in aries-multi-vlm-demo: without it the x86_64 vLLM wheel resolves CUDA torch plus the
# nvidia-* stack (several GB, ~10 min of build). The NPU path never touches CUDA. When this stage fails or is skipped
# (--build-arg QBLAB_INSTALL_VLLM=0) /opt/vllm/bin/vllm is absent and the runner starts tracks/a/server_fallback.py.
ARG QBLAB_INSTALL_VLLM=1
RUN --mount=type=cache,target=/root/.cache/uv \
    if [ "$QBLAB_INSTALL_VLLM" = "1" ]; then \
        ( uv venv /opt/vllm --python 3.12 && \
          uv pip install --python /opt/vllm/bin/python --torch-backend=cpu vllm-mblt "mobilint-qb-runtime>=1.7.0,<2" && \
          test -x /opt/vllm/bin/vllm ) || { echo "vllm-mblt not installed; Track A will use server_fallback.py"; rm -rf /opt/vllm; }; \
    else echo "vllm-mblt skipped (QBLAB_INSTALL_VLLM=0)"; fi

# Visitor code never runs as root: the backend starts every script (and the Track A server) as this account, which
# owns nothing in the image (src/sandbox.py). Its home is a per-run directory, so it gets no home here.
RUN groupadd --gid 10001 visitor && \
    useradd --uid 10001 --gid visitor --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin visitor

# The compose file mounts ./backend/src -> /src and ./backend/tracks -> /tracks (read-only) over these copies.
COPY src/ /src/
COPY tracks/ /tracks/

ENV PYTHONUNBUFFERED=1 \
    HF_HUB_OFFLINE=1 \
    HF_HUB_CACHE=/hf/hub \
    QBLAB_TRACKS_DIR=/tracks \
    QBLAB_RUN_ROOT=/run/qblab \
    QBLAB_VISION_CACHE_SRC=/mblt_model_zoo \
    QBLAB_SANDBOX_USER=visitor

EXPOSE 5000
CMD ["uvicorn", "server:app", "--app-dir", "/src", "--host", "0.0.0.0", "--port", "5000"]
