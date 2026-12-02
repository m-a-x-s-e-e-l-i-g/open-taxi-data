import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createApi, readRegistry } from "./src/taxis.js";

const api = createApi(await readRegistry());
const index = await readFile(new URL("./public/index.html", import.meta.url));
const port = Number(process.env.PORT ?? 8787);

createServer(async (req, res) => {
  try {
    const request = new Request(new URL(req.url, "http://localhost"), { method: req.method });
    const response = request.method === "GET" && new URL(request.url).pathname === "/"
      ? new Response(index, { headers: { "Content-Type": "text/html; charset=utf-8" } }) : await api(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500).end("Request failed");
  }
}).listen(port, () => process.stdout.write(`Open Taxi Data on http://localhost:${port}\n`));
