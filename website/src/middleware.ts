import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"

export function middleware(request: NextRequest) {
  const accept = request.headers.get("accept") || ""

  // Honor Accept: text/markdown on the homepage for AI agents & LLM crawlers
  if (
    request.nextUrl.pathname === "/" &&
    accept.includes("text/markdown") &&
    !accept.includes("text/html")
  ) {
    const url = request.nextUrl.clone()
    url.pathname = "/llms.txt"
    const res = NextResponse.rewrite(url)
    res.headers.set("Content-Type", "text/markdown; charset=utf-8")
    res.headers.set("Vary", "Accept")
    return res
  }

  const response = NextResponse.next()
  if (request.nextUrl.pathname === "/") {
    response.headers.set(
      "Link",
      '</llms.txt>; rel="alternate"; type="text/markdown", </llms-full.txt>; rel="alternate"; type="text/markdown"',
    )
    response.headers.set("Vary", "Accept")
  }
  return response
}

export const config = {
  matcher: ["/"],
}
