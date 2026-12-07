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
            <svg viewBox="0 0 36 36" width="46" height="46" fill="none">
              <rect x="1.5" y="1.5" width="33" height="33" rx="6" fill="#111113" />
              <path d="M11 8.5H15V16.5H11V8.5Z" fill="#FAF9F6" />
              <path d="M16.5 7H20.5V16.5H16.5V7Z" fill="#FAF9F6" />
              <path d="M22 8.5H26V16.5H22V8.5Z" fill="#FAF9F6" />
              <path d="M9.5 18.25H26.5V21.75H9.5V18.25Z" fill="#D9381E" />
              <path d="M11 23.5H25L22.5 29H13.5L11 23.5Z" fill="#FAF9F6" />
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
