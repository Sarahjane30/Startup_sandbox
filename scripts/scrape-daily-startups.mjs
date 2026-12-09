#!/usr/bin/env node
import { runDailyStartupScrape, readDailyScrapeStats } from "../src/startupScrapeLog.mjs";

const result = await runDailyStartupScrape({ force: true });
const stats = await readDailyScrapeStats();
console.log(JSON.stringify({ result, stats }, null, 2));
if (result?.error) process.exit(1);
