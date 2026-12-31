import time
from transformers import AutoTokenizer, AutoModelForCausalLM, TextStreamer

model_id = "mobilint/Llama-3.2-1B-Instruct-aries-rb"   # [edit:model]
messages = [{"role": "user", "content": "Explain edge AI in one paragraph."}]   # [edit:prompt]

start = time.time()
tokenizer = AutoTokenizer.from_pretrained(model_id, trust_remote_code=True)   # [edit]
model = AutoModelForCausalLM.from_pretrained(model_id, trust_remote_code=True)   # [edit]
print(f"model loaded in {time.time() - start:.1f} s")

inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True, return_tensors="pt", return_dict=True)   # [edit]
start = time.time()
output = model.generate(**inputs, max_new_tokens=256, streamer=TextStreamer(tokenizer, skip_prompt=True))

generated = output.shape[1] - inputs["input_ids"].shape[1]
elapsed = time.time() - start
print(f"\n{generated} tokens in {elapsed:.1f} s  ({generated / elapsed:.1f} tok/s)")
