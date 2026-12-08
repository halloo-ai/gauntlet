#!/usr/bin/env python3
"""
Gauntlet Apple Silicon MLX System-One Decision Server.
Runs a 4-bit quantized 1.5B–4B model on MacBook M1/M2/M3/M4 (fits comfortably in 8 GB RAM)
and returns single-forward-pass logprobs for constrained option letters with KV-prefix caching.

Usage:
  pip install mlx-lm
  python3 python/gauntlet_mlx_judge.py --model mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit --port 8765
"""

import argparse
import json
import math
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, List

import mlx.core as mx
from mlx_lm import load
from mlx_lm.models.cache import make_prompt_cache


class MlxDecisionEngine:
    def __init__(self, model_name: str):
        print(f"[gauntlet-mlx] Loading {model_name} ...", flush=True)
        self.model_name = model_name
        self.model, self.tokenizer = load(model_name)
        print(f"[gauntlet-mlx] Ready.", flush=True)

    def _token_id_for_letter(self, letter: str) -> int:
        ids = self.tokenizer.encode(letter, add_special_tokens=False)
        if not ids:
            ids = self.tokenizer.encode(" " + letter, add_special_tokens=False)
        return ids[0]

    def decide(self, state: str, questions: Dict[str, dict]) -> Dict[str, List[float]]:
        prefix = (
            "You are a strict, calibrated code-verification decision classifier. "
            "Evaluate the following code diff & context and reply with ONLY the single option letter.\n\n"
            f"--- CONTEXT ---\n{state}\n--- END CONTEXT ---\n\n"
        )
        prefix_tokens = mx.array([self.tokenizer.encode(prefix)])

        # Prefill the shared context ONCE into a reusable KV cache
        base_cache = make_prompt_cache(self.model)
        _ = self.model(prefix_tokens, cache=base_cache)
        mx.eval([c.state for c in base_cache])

        results: Dict[str, List[float]] = {}
        for key, q in questions.items():
            q_prompt = q["prompt"]
            letters = q["letters"]
            q_tokens = mx.array([self.tokenizer.encode(q_prompt, add_special_tokens=False)])

            # Clone lightweight KV cache view so each question evaluates independently on the shared prefix
            q_cache = make_prompt_cache(self.model)
            for dst, src in zip(q_cache, base_cache):
                dst.state = src.state

            logits = self.model(q_tokens, cache=q_cache)
            last_logits = logits[0, -1, :]
            # Compute log-softmax in float32 for numerical stability
            last_f32 = last_logits.astype(mx.float32)
            log_probs = last_f32 - mx.logsumexp(last_f32, axis=-1, keepdims=True)
            mx.eval(log_probs)

            scores: List[float] = []
            for letter in letters:
                tid = self._token_id_for_letter(letter)
                val = float(log_probs[tid].item())
                scores.append(val if math.isfinite(val) else -15.0)
            results[key] = scores

        return results


def main():
    parser = argparse.ArgumentParser(description="Gauntlet MLX System-One Judge Server")
    parser.add_argument(
        "--model",
        default="mlx-community/Qwen2.5-Coder-1.5B-Instruct-4bit",
        help="HuggingFace MLX model ID (1.5B-4bit uses ~1.1GB RAM on 8GB MacBook)",
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    engine = MlxDecisionEngine(args.model)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *a):
            return

        def do_GET(self):
            if self.path == "/health":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"ok": True, "model": engine.model_name}).encode())
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self):
            if self.path != "/v1/decide":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            logprobs = engine.decide(body.get("state", ""), body.get("questions", {}))
            payload = json.dumps({"model": engine.model_name, "logprobs": logprobs}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[gauntlet-mlx] Listening on http://{args.host}:{args.port}/v1/decide", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
