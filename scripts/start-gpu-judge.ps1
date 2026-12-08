<#
.SYNOPSIS
  Starts the local Gauntlet System-One & Loop 2 GPU Judge on NVIDIA RTX 3060 Ti (8 GB VRAM)
  using native Windows CUDA llama-server (OpenAI-compatible /v1/chat/completions + logprobs).

.DESCRIPTION
  Default model: Qwen2.5-Coder-7B-Instruct-Q4_K_M (~4.7 GB GGUF, ~5.5 GB total VRAM with 8K ctx & 3 slots).
  Set GAUNTLET_JUDGE_BACKEND=sglang and GAUNTLET_JUDGE_URL=http://127.0.0.1:30000 to route Gauntlet to it.

  Alternative Docker SGLang (WSL2 + Docker Desktop GPU passthrough):
    docker run --rm --gpus all -p 30000:30000 `
      -v "$env:USERPROFILE\.cache\huggingface:/root/.cache/huggingface" `
      lmsysorg/sglang:latest python3 -m sglang.launch_server `
      --model-path Qwen/Qwen2.5-Coder-7B-Instruct-AWQ `
      --host 0.0.0.0 --port 30000 --mem-fraction-static 0.78 --max-model-len 8192
#>
param(
  [string]$LlamaServer = (Join-Path $HOME ".gauntlet-tools\llama-cpp\llama-server.exe"),
  [string]$ModelPath = (Join-Path $HOME ".gauntlet-tools\models\qwen2.5-coder-7b-instruct-q4_k_m.gguf"),
  [string]$ListenHost = "127.0.0.1",
  [int]$Port = 30000,
  [int]$ContextSize = 8192,
  [int]$ParallelSlots = 3
)

if (-not (Test-Path $LlamaServer)) {
  Write-Error "llama-server.exe not found at $LlamaServer"
  exit 1
}
if (-not (Test-Path $ModelPath)) {
  Write-Error "GGUF model not found at $ModelPath"
  exit 1
}

& $LlamaServer `
  --model $ModelPath `
  --alias "qwen2.5-coder-7b-instruct-q4_k_m.gguf" `
  --host $ListenHost `
  --port $Port `
  -ngl 99 `
  -c $ContextSize `
  -np $ParallelSlots `
  --flash-attn on `
  --cache-reuse 256
