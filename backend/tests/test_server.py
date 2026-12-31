"""Origin check and option clean-up in front of the runner (no NPU, no run is started)."""
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import server
from tracks import load_tracks

TRACKS = load_tracks(Path(__file__).resolve().parents[1] / "tracks")
MODEL = "mobilint/Llama-3.2-1B-Instruct-aries-rb"


def test_declared_options_only():
    options, refused = server.clean_options(TRACKS["b"], {"model": MODEL, "prompt": 7, "LD_PRELOAD": "x", "image": {}})
    assert refused is None
    assert options == {"model": MODEL, "prompt": "7"}
    assert server.clean_options(TRACKS["c"], None) == ({}, None)
    assert server.clean_options(TRACKS["b"], {"prompt": "a\x00b"})[1]


@pytest.mark.parametrize("model", ["/run/qblab/old/out", "../x", "--port=1", "mobilint/../../etc", "meta/Llama", ""])
def test_server_model_must_be_a_hub_repository(model):
    options, refused = server.clean_options(TRACKS["a"], {"model": model})
    if model:
        assert refused and options == {}
    else:  # not sent: the track default
        assert (options, refused) == ({"model": MODEL}, None)
    # Track B has no server command line; a wrong id there fails in from_pretrained() and is shown as it is.
    assert server.clean_options(TRACKS["b"], {"model": "meta/Llama"}) == ({"model": "meta/Llama"}, None)


def test_origin_rules(monkeypatch):
    monkeypatch.setattr(server, "ALLOWED_ORIGINS", ["http://localhost:3000"])
    assert server.origin_allowed("http://localhost:3000", required=True)
    assert not server.origin_allowed("http://evil.example", required=True)
    assert not server.origin_allowed(None, required=True)
    assert server.origin_allowed(None, required=False)
    monkeypatch.setattr(server, "ALLOWED_ORIGINS", ["*"])
    assert server.origin_allowed("http://evil.example", required=True)


def test_foreign_origin_is_refused(monkeypatch):
    monkeypatch.setattr(server, "ALLOWED_ORIGINS", ["http://localhost:3000"])
    client = TestClient(server.app)  # no lifespan: the routes below never reach the runner
    assert client.post("/api/reset", headers={"Origin": "http://evil.example"}).status_code == 403
    assert client.post("/api/reset").status_code == 403  # no Origin: not the kiosk page
    assert client.post("/api/reset", headers={"Origin": "http://localhost:3000"}).status_code == 200
    assert client.get("/api/tracks", headers={"Origin": "http://localhost:3000"}).status_code == 200
    assert client.get("/api/tracks").status_code == 200
    for headers in ({"Origin": "http://evil.example"}, {}):
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws", headers=headers):
                pass
