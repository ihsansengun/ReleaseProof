export const dynamic = "force-dynamic";

/** The site's ownership token for ReleaseProof, when the deployment has one. */
export function GET() {
  const token = process.env.RELEASEPROOF_SITE_TOKEN?.trim();
  if (!token) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(`${token}\n`, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
