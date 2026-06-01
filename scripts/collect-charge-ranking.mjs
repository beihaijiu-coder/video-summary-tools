#!/usr/bin/env node

import { collectChargeSnapshot } from '../server/lib/chargeRanking.js';

const args = parseArgs(process.argv.slice(2));

try {
  const { outputPath, snapshot } = await collectChargeSnapshot({
    date: args.date || '2026-05-30',
    mids: args.mids,
    offset: args.offset,
    limit: args.limit,
    delayMs: args.delayMs,
    concurrency: args.concurrency,
    retries: args.retries,
    timeoutMs: args.timeoutMs,
    minMonthlyChargers: args.minMonthlyChargers,
    merge: args.merge,
    dryRun: args.dryRun,
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        asOf: snapshot.meta.asOf,
        rows: snapshot.rankings.length,
        coverage: snapshot.meta.coverage,
        collector: snapshot.meta.collector,
        outputPath: args.dryRun ? null : outputPath,
        top: snapshot.rankings.slice(0, 5).map((row) => ({
          rank: row.rank,
          name: row.name,
          mid: row.mid,
          chargePeople: row.chargePeople,
          monthNew: row.periodNew.month,
        })),
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error?.stack || error?.message || error);
  process.exit(1);
}

function parseArgs(argv) {
  const parsed = {};
  for (const arg of argv) {
    const [rawKey, ...rawValue] = arg.split('=');
    const key = rawKey.replace(/^--/, '');
    const value = rawValue.length ? rawValue.join('=') : true;
    parsed[key] = value;
  }
  return {
    date: parsed.date,
    mids: parsed.mids,
    offset: parsed.offset ? Number(parsed.offset) : 0,
    limit: parsed.limit ? Number(parsed.limit) : 0,
    delayMs: parsed.delay ? Number(parsed.delay) : undefined,
    concurrency: parsed.concurrency ? Number(parsed.concurrency) : undefined,
    retries: parsed.retries ? Number(parsed.retries) : undefined,
    timeoutMs: parsed.timeout ? Number(parsed.timeout) : undefined,
    minMonthlyChargers: parsed['min-monthly'] ? Number(parsed['min-monthly']) : undefined,
    merge: Boolean(parsed.merge),
    dryRun: Boolean(parsed['dry-run']),
  };
}
