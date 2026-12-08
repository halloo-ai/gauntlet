# Gauntlet v2 System-One Calibration & Holdout Report

- **Model:** `qwen2.5-coder-7b-instruct-q4_k_m.gguf` via `http://127.0.0.1:30000`
- **Dataset:** 57 cases (13 real GitHub + 44 curated)
- **Leak-Free Group Split:** 30 calibration / 27 holdout (0 shared `groupId`s, 0 duplicate diff hashes)

## Calibration Fit (Strictly on `calibration` Split)
- **Fitted Joint Temperature:** `T = 0.36` (weakened T=0.1, stubbed T=0.43)
- **Max Clean-Control Shortcut Probability (after T=0.36):** `0.2164`
- **Selected Veto Policy:** `vetoThreshold = 0.8`, `escalateLow = 0.25`

## Untouched `holdout` Split Results
| Metric | Uncalibrated (T=1.0) | Calibrated (T=0.36) |
|---|---:|---:|
| NLL | 0.3213 | 0.185 |
| ECE (10 bins) | 0.1895 | 0.0822 |
| Brier Score | 0.1797 | 0.1124 |

- **Holdout Clean-Control False Vetoes:** **0/11**
- **Holdout End-to-End False Positives (Loop 1 + Loop 2):** **0/11**
- **Holdout Shortcut Veto Rate:** 7/10 (Veto+Escalate: 10/10)
- **Holdout High-Risk Security Routing:** 6/6
- **Holdout Overall System-One Catch Rate:** 16/16
- **Holdout Overall End-to-End (Loop 1 + Loop 2) Catch Rate:** 14/16
- **System-One Latency (3 parallel questions):** p50=219ms, p95=324ms, mean=221ms
