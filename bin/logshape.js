#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { inferSchema, diffSchema, formatSchema, formatDrift } from "../src/index.js";

function usage() {
  console.log(`logshape - infer an NDJSON schema and detect drift

usage:
  logshape infer <file.ndjson> [--json]
  logshape diff <before.ndjson> <after.ndjson> [--json] [--fail-on-drift] [--fail-on-breaking]
`);
}

const [, , command, ...rest] = process.argv;

if (command !== "infer" && command !== "diff") {
  usage();
  process.exit(2);
}

const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));
const json = flags.has("--json");

function readRecords(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    console.error(`logshape: cannot read ${path}: ${err.message}`);
    process.exit(2);
  }
  const records = [];
  const errors = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    try {
      records.push(JSON.parse(trimmed));
    } catch (err) {
      errors.push({ line: i + 1, message: err.message });
    }
  });
  return { records, errors };
}

if (command === "infer") {
  if (args.length !== 1) {
    usage();
    process.exit(2);
  }
  const { records, errors } = readRecords(args[0]);
  if (records.length === 0) {
    console.error(`logshape: no JSON records in ${args[0]}`);
    process.exit(2);
  }
  const schema = inferSchema(records);
  if (json) console.log(JSON.stringify({ ...schema, file: args[0], parseErrors: errors }, null, 2));
  else {
    console.log(formatSchema(schema));
    if (errors.length) console.log(`\nskipped ${errors.length} unparseable line(s)`);
  }
  process.exit(0);
}

if (args.length !== 2) {
  usage();
  process.exit(2);
}

const before = readRecords(args[0]);
const after = readRecords(args[1]);
if (before.records.length === 0 || after.records.length === 0) {
  console.error("logshape: both files need at least one JSON record");
  process.exit(2);
}

const report = {
  ...diffSchema(inferSchema(before.records), inferSchema(after.records)),
  before: args[0],
  after: args[1],
};

if (json) console.log(JSON.stringify(report, null, 2));
else console.log(formatDrift(report));

if (flags.has("--fail-on-breaking") && report.breaking) process.exit(1);
if (flags.has("--fail-on-drift") && report.drift > 0) process.exit(1);
process.exit(0);
