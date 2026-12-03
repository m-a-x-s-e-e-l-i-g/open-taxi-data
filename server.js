import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { createApi, readRegistry } from "./src/taxis.js";

const api = createApi(await readRegistry());
const publicRoot = new URL("./public/", import.meta.url);
const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
  [".txt", "text/plain; charset=utf-8"],
  [".xml", "application/xml; charset=utf-8"],
]);
const port = Number(process.env.PORT ?? 8787);

async function publicResponse(request) {
  const { pathname } = new URL(request.url);
  if (request.method !== "GET") return;
  const page = ["/", "/docs/", "/providers/"].find(route => pathname === route || pathname === route.slice(0, -1));
  const path = page ? `${page}index.html` : pathname;
  if (!["/index.html", "/docs/index.html", "/providers/index.html", "/styles.css",
    "/robots.txt", "/sitemap.xml", "/llms.txt"].includes(path)
    && !/^\/assets\/[a-z0-9][a-z0-9.-]*$/i.test(path)) return;
  const type = contentTypes.get(extname(path));
  if (!type) return;
  try {
    const body = await readFile(new URL(`.${path}`, publicRoot));
    return new Response(body, { headers: { "Content-Type": type } });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

createServer(async (req, res) => {
  try {
    const request = new Request(new URL(req.url, "http://localhost"), { method: req.method });
    const response = await publicResponse(request) ?? await api(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500).end("Request failed");
  }
}).listen(port, () => process.stdout.write(`Open Taxi Data on http://localhost:${port}\n`));
