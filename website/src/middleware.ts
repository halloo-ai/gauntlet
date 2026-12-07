import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"

const KNOWN_PATHS = new Set([
  "/",
  "/llms.txt",
  "/llms-full.txt",
  "/logo.svg",
  "/icon.svg",
  "/opengraph-image",
  "/robots.txt",
  "/sitemap.xml",
])

export function middleware(request: NextRequest) {
  const accept = request.headers.get("accept") || ""
  const { pathname } = request.nextUrl
  const wantsMarkdown = accept.includes("text/markdown") && !accept.includes("text/html")

  // Honor Accept: text/markdown on the homepage for AI agents & LLM crawlers
  if (pathname === "/" && wantsMarkdown) {
    const url = request.nextUrl.clone()
    url.pathname = "/llms.txt"
    const res = NextResponse.rewrite(url)
    res.headers.set("Content-Type", "text/markdown; charset=utf-8")
    res.headers.set("Vary", "Accept")
    return res
  }

  // Return an agent-friendly Markdown 404 when Accept: text/markdown hits an unknown route
  if (
    wantsMarkdown &&
    !KNOWN_PATHS.has(pathname) &&
    !pathname.startsWith("/_next/")
  ) {
    const body = `# 404 Not Found\n\nThe path \`${pathname}\` does not exist on **Gauntlet** (\`gauntlet-verify.vercel.app\`).\n\n- Summary for AI agents: https://gauntlet-verify.vercel.app/llms.txt\n- Full documentation: https://gauntlet-verify.vercel.app/llms-full.txt\n- Sitemap: https://gauntlet-verify.vercel.app/sitemap.xml\n- GitHub repository: https://github.com/halloo-ai/gauntlet\n`
    return new NextResponse(body, {
      status: 404,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        Vary: "Accept",
      },
    })
  }

  const response = NextResponse.next()
  if (pathname === "/") {
    response.headers.set(
      "Link",
      '</llms.txt>; rel="alternate"; type="text/markdown", </llms-full.txt>; rel="alternate"; type="text/markdown"',
    )
    response.headers.set("Vary", "Accept")
  }
  return response
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
