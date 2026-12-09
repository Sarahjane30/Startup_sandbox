import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { ideaDataDir } from "./config.mjs";
import { safeText } from "./utils.mjs";

export const DAILY_SCRAPE_CSV = "daily_scraped_startups.csv";
export const DAILY_SCRAPE_PATH = path.join(ideaDataDir, DAILY_SCRAPE_CSV);

const CSV_HEADERS = [
  "scraped_at",
  "name",
  "one_liner",
  "description",
  "website",
  "industry",
  "source",
  "source_url",
  "upvotes",
  "categories",
  "published_at",
];

const DAY_MS = 24 * 60 * 60 * 1000;
let scrapeTimer = null;
let scrapeInFlight = null;
const datasetReloadHooks = new Set();

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function rowToCsv(row) {
  return CSV_HEADERS.map((key) => csvEscape(row[key])).join(",");
}

function parseCsvLines(raw) {
  const lines = String(raw || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (!lines.length) return { headers: CSV_HEADERS.slice(), rows: [] };
  const headers = lines[0].split(",").map((h) => h.trim());
  const rows = [];
  for (const line of lines.slice(1)) {
    // Simple CSV split that respects quotes enough for our writer.
    const cells = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }
      if (ch === "," && !inQuotes) {
        cells.push(current);
        current = "";
        continue;
      }
      current += ch;
    }
    cells.push(current);
    const row = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? "";
    });
    rows.push(row);
  }
  return { headers, rows };
}

async function ensureCsv() {
  await mkdir(path.dirname(DAILY_SCRAPE_PATH), { recursive: true });
  try {
    await readFile(DAILY_SCRAPE_PATH, "utf8");
  } catch {
    await writeFile(DAILY_SCRAPE_PATH, `${CSV_HEADERS.join(",")}\n`, "utf8");
  }
}

function launchToRow(item, scrapedAt) {
  const categories = Array.isArray(item.categories) ? item.categories.filter(Boolean).join(" | ") : safeText(item.categories);
  return {
    scraped_at: scrapedAt,
    name: safeText(item.name),
    one_liner: safeText(item.tagline),
    description: safeText(item.tagline),
    website: safeText(item.url),
    industry: categories || safeText(item.sourceLabel) || "startup",
    source: safeText(item.sourceLabel) || "web_scrape",
    source_url: safeText(item.url),
    upvotes: item.upvotes == null ? "" : String(item.upvotes),
    categories,
    published_at: safeText(item.publishedAt),
  };
}

export function onDatasetReload(hook) {
  if (typeof hook === "function") datasetReloadHooks.add(hook);
  return () => datasetReloadHooks.delete(hook);
}

async function notifyDatasetReload() {
  for (const hook of datasetReloadHooks) {
    try {
      await hook();
    } catch (err) {
      console.warn(`dataset reload hook failed: ${err.message}`);
    }
  }
}

export async function appendLaunchesToCsv(launches, meta = {}) {
  const scrapedAt = meta.fetchedAt || new Date().toISOString();
  const incoming = (launches || [])
    .map((item) => launchToRow(item, scrapedAt))
    .filter((row) => row.name);

  if (!incoming.length) {
    return { added: 0, total: 0, path: DAILY_SCRAPE_PATH, skipped: true };
  }

  await ensureCsv();
  const existingRaw = await readFile(DAILY_SCRAPE_PATH, "utf8");
  const parsed = parseCsvLines(existingRaw);
  const seen = new Set(
    parsed.rows
      .map((row) => safeText(row.name).toLowerCase())
      .filter(Boolean)
  );

  const fresh = [];
  for (const row of incoming) {
    const key = row.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(row);
  }

  if (fresh.length) {
    const chunk = `${fresh.map(rowToCsv).join("\n")}\n`;
    await appendFile(DAILY_SCRAPE_PATH, chunk, "utf8");
    await notifyDatasetReload();
  }

  const total = parsed.rows.length + fresh.length;
  return {
    added: fresh.length,
    total,
    path: DAILY_SCRAPE_PATH,
    scrapedAt,
    source: meta.source || null,
  };
}

export async function runDailyStartupScrape({ force = false } = {}) {
  if (scrapeInFlight) return scrapeInFlight;
  scrapeInFlight = (async () => {
    const stampPath = path.join(ideaDataDir, ".daily_scrape_last_run");
    if (!force) {
      try {
        const last = await readFile(stampPath, "utf8");
        const lastMs = Date.parse(last.trim());
        if (Number.isFinite(lastMs) && Date.now() - lastMs < DAY_MS - 60_000) {
          return {
            skipped: true,
            reason: "already_ran_today",
            lastRunAt: new Date(lastMs).toISOString(),
            path: DAILY_SCRAPE_PATH,
          };
        }
      } catch {
        // first run
      }
    }

    const { getProductHuntLaunches } = await import("./productHunt.mjs");
    const payload = await getProductHuntLaunches();
    const result = await appendLaunchesToCsv(payload.launches || [], {
      fetchedAt: payload.fetchedAt,
      source: payload.source,
    });
    const tmp = `${stampPath}.tmp`;
    await writeFile(tmp, new Date().toISOString(), "utf8");
    await rename(tmp, stampPath);
    return {
      skipped: false,
      ...result,
      source: payload.source,
      launchesFetched: (payload.launches || []).length,
    };
  })()
    .catch((err) => {
      console.warn(`daily startup scrape failed: ${err.message}`);
      return { skipped: true, error: err.message, path: DAILY_SCRAPE_PATH };
    })
    .finally(() => {
      scrapeInFlight = null;
    });

  return scrapeInFlight;
}

export function startDailyStartupScrapeScheduler() {
  if (scrapeTimer) return;
  // Kick once shortly after boot, then every 24h.
  setTimeout(() => {
    runDailyStartupScrape().then((result) => {
      if (result?.error) return;
      if (result?.skipped && result.reason === "already_ran_today") {
        console.log(`daily scrape skipped (already ran ${result.lastRunAt})`);
        return;
      }
      console.log(`daily scrape logged ${result.added || 0} new startups → ${DAILY_SCRAPE_CSV} (total ${result.total || 0})`);
    });
  }, 8_000);

  scrapeTimer = setInterval(() => {
    runDailyStartupScrape().then((result) => {
      if (result?.error) return;
      if (result?.skipped && result.reason === "already_ran_today") return;
      console.log(`daily scrape logged ${result.added || 0} new startups → ${DAILY_SCRAPE_CSV}`);
    });
  }, DAY_MS);
  if (typeof scrapeTimer.unref === "function") scrapeTimer.unref();
}

export async function readDailyScrapeStats() {
  await ensureCsv();
  const raw = await readFile(DAILY_SCRAPE_PATH, "utf8");
  const parsed = parseCsvLines(raw);
  const latest = parsed.rows[parsed.rows.length - 1]?.scraped_at || null;
  return {
    path: DAILY_SCRAPE_PATH,
    file: DAILY_SCRAPE_CSV,
    rows: parsed.rows.length,
    latestScrapedAt: latest,
  };
}
