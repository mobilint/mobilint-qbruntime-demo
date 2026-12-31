import time
from openai import OpenAI

client = OpenAI(base_url="http://gpu-server:8000/v1", api_key="EMPTY")
model_id = "meta-llama/Llama-3.2-1B-Instruct"
messages = [{"role": "user", "content": "Explain edge AI in one paragraph."}]

start = time.time()
stream = client.chat.completions.create(model=model_id, messages=messages, stream=True, max_tokens=256)

tokens = 0
for chunk in stream:
    delta = chunk.choices[0].delta.content if chunk.choices else None
    if delta:
        print(delta, end="", flush=True)
        tokens += 1

elapsed = time.time() - start
print(f"\n\n{tokens} tokens in {elapsed:.1f} s  ({tokens / elapsed:.1f} tok/s)")
