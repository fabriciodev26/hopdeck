'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const scenarios = [...'abcdefghi'];
const only = args.indexOf('--only');
const selected = only === -1 ? scenarios : [...new Set(args[only + 1]?.split(','))];
assert(selected.length && selected.every((id) => scenarios.includes(id)), '--only takes scenario letters a through i');
if (only !== -1) args.splice(only, 2);
const output = args.lastIndexOf('--out');
const out = output === -1 ? 'bench-results.json' : args[output + 1];
const bench = path.join(__dirname, 'bench.js');

function run(ids) {
  const result = spawnSync(process.execPath, [bench, ...args, '--only', ids.join(',')], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status === 0) return JSON.parse(fs.readFileSync(out, 'utf8'));
  console.error(`Benchmark ${ids.join(',')} failed (${result.signal ?? result.status}).`);
  return null;
}

let report = run(selected);
const failed = [];
if (!report) {
  fs.rmSync(out, { force: true });
  const results = {};
  for (const id of selected) {
    const single = selected.length > 1 ? run([id]) : null;
    if (single) {
      report ??= single;
      Object.assign(results, single.results);
    } else {
      failed.push(id);
    }
  }
  if (!report) throw new Error('No benchmark scenario produced results');
  const weighted = Object.values(results).filter((row) => row.weight);
  const totalWeight = weighted.reduce((sum, row) => sum + row.weight, 0);
  const score = totalWeight ? weighted.reduce((sum, row) => sum + row.score * row.weight, 0) / totalWeight : null;
  report = { ...report, results, totalWeight, score };
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
}

const fmt = (value) => value?.toFixed(2) ?? '—';
const lines = [
  '| Scenario | Metric | Result | Score / 10 | Details |',
  '| --- | --- | ---: | ---: | --- |',
];
const values = {};
for (const [id, row] of Object.entries(report.results)) {
  const result = row.value === undefined ? '—' : `${fmt(row.value)} ${row.unit}`;
  lines.push(`| ${id} | ${row.metric} | ${result} | ${fmt(row.score)} | ${row.detail} |`);
  values[id] = row.value ?? Object.fromEntries(Object.entries(row.latencies).map(([name, { p50, p95 }]) => [name, { p50, p95 }]));
}
if (report.totalWeight) lines.push(`| | **Weighted score** | | **${fmt(report.score)}** | ${report.totalWeight} total weight |`);
if (failed.length) lines.push('', `Scenarios without results: ${failed.join(', ')}.`);
const summary = lines.join('\n') + '\n';
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);

const escapeData = (value) => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const os = escapeData(process.env.BENCH_OS || process.platform).replaceAll(':', '%3A').replaceAll(',', '%2C');
const notice = JSON.stringify({ ...values, score: report.score, totalWeight: report.totalWeight });
console.log(`::notice title=bench-${os}::${escapeData(notice)}`);
