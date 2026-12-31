"""NPU telemetry through mobilint-ml (mbltml) for the ARIES board the demo ships on (aries-rb).

The reader is aries-llm-demo/backend/src/npu_metrics.py plus utilisation (mbltmlGetTotalUtilization). Every field
is None when it cannot be read, so the frontend shows a dash instead of a wrong number.
"""
import asyncio
import logging
import os
import time
from typing import Any, Callable, Dict, Optional, Set

from tracks import BOARD

try:
    import mbltml  # provided by mobilint-ml
except ImportError:  # pragma: no cover - the SDK wheel is Linux-only
    mbltml = None

log = logging.getLogger("qblab.telemetry")

TARGET_DEVICE_TYPE = "MBLTML_TARGET_DEVICE_ARIES_RB"
NULL_READING: Dict[str, Optional[float]] = {
    "util_pct": None,
    "power_w": None,
    "temp_c": None,
    "mem_used_mb": None,
    "mem_total_mb": None,
}


class NPUMetrics:
    """Reads NPU telemetry through mbltml. Every field falls back to None when it cannot be read."""

    def __init__(self, dev_no: int = 0):
        self.dev_no = dev_no
        self.name: Optional[str] = None
        self.target_device_type = None
        self._failed_fields: Set[str] = set()

        if mbltml is None:
            log.warning("mobilint-ml is not installed; NPU telemetry is disabled")
            return
        try:
            mbltml.mbltmlInit()
            device_type = getattr(mbltml, TARGET_DEVICE_TYPE, None)
            if device_type is not None and mbltml.mbltmlGetTargetDeviceCount(device_type) > dev_no:
                self.target_device_type = device_type
                self.name = BOARD
                log.info("Reading telemetry from %s device %d", BOARD, dev_no)
        except Exception:
            log.warning("mbltml initialization failed; NPU telemetry is disabled", exc_info=True)
            return
        if self.target_device_type is None:
            log.warning("%s device %d not found; NPU telemetry is disabled", BOARD, dev_no)

    @property
    def available(self) -> bool:
        return self.target_device_type is not None

    def _read(self, field: str, reader: Optional[Callable]) -> Optional[float]:
        if reader is None:
            return None
        try:
            return reader(self.target_device_type, self.dev_no)
        except Exception:
            # Log each failing field once so a missing reading does not flood the log every second.
            if field not in self._failed_fields:
                log.warning("Failed to read %s", field, exc_info=True)
                self._failed_fields.add(field)
            return None

    def _read_power(self) -> Optional[float]:
        """Board power when the firmware reports it, else the NPU rail.

        mbltmlGetTotalPower is the board input (as in `mobilint-cli status`). On the aries-rb in the MLX-A1 the
        firmware reports no board total (mobilint-cli shows "Pwr:NPU/Total 1.00W 0.00W")
        and the NPU rail comes back from mbltmlGetExtraPmicPower (1 W idle, 6-7 W under a YOLO loop; measured
        2026-12-29 with ARIES driver 1.15.0 / firmware 1.2.9).
        """
        total = self._read("power_w", getattr(mbltml, "mbltmlGetTotalPower", None))
        if total:
            return total
        npu_rail = self._read("npu_power_w", getattr(mbltml, "mbltmlGetExtraPmicPower", None))
        return npu_rail if npu_rail is not None else total

    def read(self) -> Dict[str, Optional[float]]:
        """Blocking read of the contract's `npu` fields (without `name`)."""
        if not self.available:
            return dict(NULL_READING)
        util = self._read("util_pct", getattr(mbltml, "mbltmlGetTotalUtilization", None))
        if util is not None and 0.0 <= util <= 1.0:
            # mbltml documents the value as "a ratio in [0.0, 1.0] or a percentage"; normalise to percent.
            util *= 100.0
        mem_used = self._read("mem_used_mb", getattr(mbltml, "mbltmlGetMemoryUsage", None))
        mem_total = self._read("mem_total_mb", getattr(mbltml, "mbltmlGetMemoryTotal", None))
        return {
            "util_pct": None if util is None else round(float(util), 1),
            "power_w": _round(self._read_power()),
            "temp_c": _round(self._read("temp_c", getattr(mbltml, "mbltmlGetTemperature", None))),
            "mem_used_mb": None if mem_used is None else int(mem_used) // (1024 * 1024),
            "mem_total_mb": None if mem_total is None else int(mem_total) // (1024 * 1024),
        }


def _round(value: Optional[float]) -> Optional[float]:
    return None if value is None else round(float(value), 1)


class Telemetry:
    """Broadcasts one `telemetry` message per second to the subscribed WebSockets (objects with `send_json`)."""

    def __init__(self, metrics: NPUMetrics, is_busy: Callable[[], bool], interval_s: float = 1.0):
        self.metrics = metrics
        self.is_busy = is_busy
        self.interval_s = interval_s
        self.subscribers: Set[Any] = set()
        # NPU_METRICS_WHILE_BUSY=0 skips the mbltml reads while a run owns the NPU.
        self.read_while_busy = os.environ.get("NPU_METRICS_WHILE_BUSY", "1") != "0"

    def subscribe(self, ws: Any) -> None:
        self.subscribers.add(ws)

    def unsubscribe(self, ws: Any) -> None:
        self.subscribers.discard(ws)

    async def snapshot(self) -> Dict[str, Any]:
        if self.is_busy() and not self.read_while_busy:
            npu: Dict[str, Any] = dict(NULL_READING)
        else:
            try:
                npu = await asyncio.to_thread(self.metrics.read)
            except RuntimeError:
                # No thread could be started (a script used up the container's pids); dashes for this tick.
                npu = dict(NULL_READING)
        npu["name"] = self.metrics.name
        return {"type": "telemetry", "ts": time.time(), "npu": npu}

    async def run(self) -> None:
        while True:
            started = time.monotonic()
            if self.subscribers:
                try:
                    message = await self.snapshot()
                except Exception:  # one bad tick must not end the broadcast for the rest of the show
                    log.warning("telemetry tick failed", exc_info=True)
                    message = None
                for ws in list(self.subscribers) if message else []:
                    try:
                        await ws.send_json(message)
                    except Exception:
                        self.subscribers.discard(ws)
            await asyncio.sleep(max(0.05, self.interval_s - (time.monotonic() - started)))
