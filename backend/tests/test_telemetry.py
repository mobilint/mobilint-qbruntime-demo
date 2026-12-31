"""NPUMetrics power selection against a fake mbltml (the real wheel is Linux-only)."""
import types

import src.telemetry as telemetry


def _metrics(monkeypatch, total_power, extra_power):
    fake = types.SimpleNamespace(
        MBLTML_TARGET_DEVICE_ARIES_RB="RB",
        mbltmlInit=lambda: None,
        mbltmlGetTargetDeviceCount=lambda device_type: 1,
        mbltmlGetTotalUtilization=lambda d, n: 0.5,
        mbltmlGetTotalPower=lambda d, n: total_power,
        mbltmlGetExtraPmicPower=lambda d, n: extra_power,
        mbltmlGetTemperature=lambda d, n: 55.0,
        mbltmlGetMemoryUsage=lambda d, n: 0,
        mbltmlGetMemoryTotal=lambda d, n: 16 * 1024 * 1024 * 1024,
    )
    monkeypatch.setattr(telemetry, "mbltml", fake)
    return telemetry.NPUMetrics()


def test_board_total_power_wins_when_reported(monkeypatch):
    m = _metrics(monkeypatch, total_power=23.456, extra_power=0.659)
    assert m.name == "aries-rb"
    reading = m.read()
    assert reading["power_w"] == 23.5
    assert reading["util_pct"] == 50.0
    assert reading["mem_total_mb"] == 16384


def test_npu_rail_used_when_board_total_is_zero(monkeypatch):
    # aries-rb in the MLX-A1: mbltmlGetTotalPower reads 0.0, the NPU rail is the "extra PMIC".
    m = _metrics(monkeypatch, total_power=0.0, extra_power=6.5)
    assert m.read()["power_w"] == 6.5


def test_power_none_when_nothing_readable(monkeypatch):
    def boom(d, n):
        raise RuntimeError("no sensor")

    m = _metrics(monkeypatch, total_power=None, extra_power=None)
    monkeypatch.setattr(telemetry.mbltml, "mbltmlGetTotalPower", boom)
    monkeypatch.setattr(telemetry.mbltml, "mbltmlGetExtraPmicPower", boom)
    assert m.read()["power_w"] is None
