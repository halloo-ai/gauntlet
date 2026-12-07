import type { SVGProps } from "react"

export function GauntletLogo({ className = "h-7 w-7", ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* Outer forged frame */}
      <rect x="1.5" y="1.5" width="33" height="33" rx="6" fill="#111113" />
      {/* Armored finger plates (top-right faceted gauntlet silhouette) */}
      <path
        d="M11 8.5H15V16.5H11V8.5Z"
        fill="#FAF9F6"
      />
      <path
        d="M16.5 7H20.5V16.5H16.5V7Z"
        fill="#FAF9F6"
      />
      <path
        d="M22 8.5H26V16.5H22V8.5Z"
        fill="#FAF9F6"
      />
      {/* Vermilion lock bar / knuckle guard */}
      <path
        d="M9.5 18.25H26.5V21.75H9.5V18.25Z"
        fill="#D9381E"
      />
      {/* Tapered cuff / gauntlet wrist plate */}
      <path
        d="M11 23.5H25L22.5 29H13.5L11 23.5Z"
        fill="#FAF9F6"
      />
    </svg>
  )
}
