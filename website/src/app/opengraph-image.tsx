import { ImageResponse } from "next/og"

export const alt = "Gauntlet — Adversarial Verification for AI Coding Agents"
export const size = {
  width: 1200,
  height: 630,
}
export const contentType = "image/png"

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#faf9f6",
          padding: "64px 72px",
          color: "#111113",
          fontFamily: "sans-serif",
        }}
      >
        {/* Top bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            <svg viewBox="0 0 100 100" width="54" height="54" fill="none">
              <path
                d="M43.45 5.36 L51.44 5.36 L56.28 10.20 L56.28 31.15 L59.82 31.15 L59.82 11.25 L68.85 11.25 L72.65 15.96 L72.65 24.21 L50.13 43.45 L42.54 37.17 L46.33 33.64 L46.47 23.69 L43.45 23.55 Z"
                fill="#111113"
              />
              <path
                d="M30.89 9.81 L40.05 9.81 L39.92 23.69 L27.22 23.55 L27.22 14.39 Z"
                fill="#111113"
              />
              <path
                d="M23.69 27.22 L42.80 27.22 L42.80 32.06 L29.97 44.11 L48.30 62.96 L48.30 70.16 L32.06 70.16 L17.14 52.75 L17.01 33.90 Z"
                fill="#111113"
              />
              <path
                d="M73.96 36.78 L74.09 52.62 L68.20 70.03 L51.96 70.16 L51.83 63.22 Z"
                fill="#111113"
              />
              <path
                d="M32.06 73.70 L68.07 73.70 L73.43 86.92 L63.22 94.64 L36.91 94.64 L26.70 86.79 Z"
                fill="#111113"
              />
              <path
                d="M82.99 20.02 L50.13 59.69 L34.94 44.11 L40.18 39.66 L50.13 48.04 Z"
                fill="#D9381E"
              />
            </svg>
            <span
              style={{
                fontSize: "28px",
                fontWeight: 700,
                letterSpacing: "-0.02em",
                fontFamily: "monospace",
              }}
            >
              gauntlet
            </span>
          </div>
          <span
            style={{
              fontSize: "18px",
              color: "#6b6b73",
              fontFamily: "monospace",
              letterSpacing: "0.08em",
            }}
          >
            GAUNTLET-VERIFY · MIT
          </span>
        </div>

        {/* Center copy */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "960px" }}>
          <div
            style={{
              fontSize: "64px",
              fontWeight: 700,
              lineHeight: 1.06,
              letterSpacing: "-0.035em",
            }}
          >
            Adversarial verification for AI coding agents.
          </div>
          <div style={{ fontSize: "26px", color: "#4b4b52", lineHeight: 1.4 }}>
            Locked contracts, old-vs-new worktree oracle, mutation gate, and token-budgeted JSON
            verdicts agents cannot game.
          </div>
        </div>

        {/* Bottom bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "2px solid #111113",
            paddingTop: "24px",
            fontSize: "20px",
            fontFamily: "monospace",
          }}
        >
          <span>
            <span style={{ color: "#d9381e" }}>$ </span>
            npm install -D gauntlet-verify
          </span>
          <span style={{ color: "#55555c" }}>github.com/halloo-ai/gauntlet</span>
        </div>
      </div>
    ),
    { ...size },
  )
}
