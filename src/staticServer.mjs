import { readFile } from "node:fs/promises";
import path from "node:path";
import { publicDir } from "./config.mjs";
import { MIME } from "./utils.mjs";

export async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const target = url.pathname === "/" ? "/landing.html" : url.pathname;
  const filePath = path.join(publicDir, target);
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const data = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      // Stop Edge from forcing Internet Explorer mode on localhost pages.
      "X-UA-Compatible": "IE=edge",
      "Cache-Control": "no-cache"
    };
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}
