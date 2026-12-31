"""Minimal OpenAI-compatible server for Track A when /opt/vllm/bin/vllm is not installed.

    python server_fallback.py mobilint/Llama-3.2-1B-Instruct-aries-rb --port 8000

Serves GET /v1/models and POST /v1/chat/completions (streaming SSE and plain JSON) with transformers_mblt on the
NPU. One request at a time; it exists so the visitor's client code runs unchanged against the box.
"""
import argparse
import json
import threading
import time
import uuid
from typing import Any, Dict, Iterator, List

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse

parser = argparse.ArgumentParser()
parser.add_argument("model")
parser.add_argument("--port", type=int, default=8000)
parser.add_argument("--host", default="127.0.0.1")
parser.add_argument("--served-model-name", default=None)
args = parser.parse_args()
served_name = args.served_model_name or args.model

print(f"loading {args.model} on the NPU ...", flush=True)
t0 = time.time()
import transformers_mblt  # noqa: E402
from transformers import AutoModelForCausalLM, AutoTokenizer, TextIteratorStreamer  # noqa: E402

transformers_mblt.register()
tokenizer = AutoTokenizer.from_pretrained(args.model)
model = AutoModelForCausalLM.from_pretrained(args.model)
print(f"model loaded in {time.time() - t0:.1f} s", flush=True)

app = FastAPI()
lock = threading.Lock()


@app.get("/v1/models")
def models() -> Dict[str, Any]:
    return {"object": "list", "data": [{"id": served_name, "object": "model", "owned_by": "mobilint"}]}


def _generate(messages: List[Dict[str, str]], max_tokens: int, temperature: float) -> Iterator[str]:
    inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True, return_tensors="pt", return_dict=True)
    streamer = TextIteratorStreamer(tokenizer, skip_prompt=True, skip_special_tokens=True)
    kwargs: Dict[str, Any] = dict(inputs, max_new_tokens=max_tokens, streamer=streamer)
    if temperature and temperature > 0:
        kwargs.update(do_sample=True, temperature=temperature)
    else:
        kwargs.update(do_sample=False)
    worker = threading.Thread(target=model.generate, kwargs=kwargs, daemon=True)
    worker.start()
    yield from streamer
    worker.join()


def _chunk(request_id: str, created: int, delta: Dict[str, Any], finish_reason=None) -> str:
    payload = {"id": request_id, "object": "chat.completion.chunk", "created": created, "model": served_name,
               "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]}
    return f"data: {json.dumps(payload)}\n\n"


@app.post("/v1/chat/completions")
def chat_completions(body: Dict[str, Any]):
    messages = body.get("messages") or []
    if not messages:
        raise HTTPException(400, "messages is required")
    max_tokens = int(body.get("max_tokens") or body.get("max_completion_tokens") or 256)
    temperature = float(body.get("temperature") or 0.0)
    request_id = f"chatcmpl-{uuid.uuid4().hex[:12]}"
    created = int(time.time())

    if body.get("stream"):
        def events() -> Iterator[str]:
            with lock:
                yield _chunk(request_id, created, {"role": "assistant", "content": ""})
                for text in _generate(messages, max_tokens, temperature):
                    if text:
                        yield _chunk(request_id, created, {"content": text})
                yield _chunk(request_id, created, {}, "stop")
                yield "data: [DONE]\n\n"
        return StreamingResponse(events(), media_type="text/event-stream")

    with lock:
        text = "".join(_generate(messages, max_tokens, temperature))
    return {"id": request_id, "object": "chat.completion", "created": created, "model": served_name,
            "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}


if __name__ == "__main__":
    print(f"serving {served_name} at http://{args.host}:{args.port}/v1", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
