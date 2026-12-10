// Schema inference and drift detection over NDJSON records.
//
// The output is an inferred shape, not a contract: it describes what was seen
// in the sample and nothing more. A field that is absent is "unknown", not
// "impossible". The README states this limit plainly.

export const PII_HINTS = [
  /^(e?mail)(_?address)?$/i,
  /^phone(_?number)?$/i,
  /^ssn$/i,
  /^(full_?)?name$/i,
  /^address$/i,
  /^(date_?of_?birth|dob)$/i,
  /^ip(_?address)?$/i,
  /^(credit_?card|card_?number)$/i,
  /^passport/i,
  /^national_?id$/i,
];

export function isPiiField(path) {
  const leaf = String(path).split(".").pop() ?? "";
  return PII_HINTS.some((re) => re.test(leaf));
}

export function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (typeof value === "object") return "object";
  return typeof value; // string | boolean | undefined
}

const SCALAR_MERGE = {
  "integer+number": "number",
  "number+integer": "number",
};

/** Flatten a record into dotted paths of scalar leaves (arrays stay leaves). */
export function flatten(value, prefix = "", out = new Map()) {
  const t = typeOf(value);
  if (t === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${k}` : k;
      flatten(v, path, out);
    }
  } else {
    out.set(prefix, value);
  }
  return out;
}

export function inferSchema(records) {
  if (!Array.isArray(records)) throw new TypeError("records must be an array");

  const fields = new Map(); // path -> { types:Set, present, nulls, min, max, maxLength, samples:Set }

  for (const record of records) {
    if (record === null || typeof record !== "object" || Array.isArray(record)) {
      throw new TypeError("each record must be a JSON object");
    }
    const flat = flatten(record);
    for (const [path, value] of flat) {
      if (!fields.has(path)) {
        fields.set(path, {
          types: new Set(),
          present: 0,
          nulls: 0,
          min: null,
          max: null,
          maxLength: 0,
          samples: new Set(),
        });
      }
      const f = fields.get(path);
      const t = typeOf(value);
      f.present += 1;
      if (t === "null") {
        f.nulls += 1;
        f.types.add("null");
        continue;
      }
      f.types.add(t);
      if (t === "number" || t === "integer") {
        if (f.min === null || value < f.min) f.min = value;
        if (f.max === null || value > f.max) f.max = value;
      }
      if (t === "string") f.maxLength = Math.max(f.maxLength, value.length);
      if (f.samples.size < 5) f.samples.add(t === "string" ? value.slice(0, 40) : String(value));
    }
  }

  const total = records.length;
  const out = {};
  for (const [path, f] of [...fields].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const types = normaliseTypes(f.types);
    out[path] = {
      types,
      required: total > 0 && f.present === total && f.nulls === 0,
      presence: total === 0 ? 0 : Number((f.present / total).toFixed(4)),
      ...(types.includes("integer") || types.includes("number") ? { min: f.min, max: f.max } : {}),
      ...(types.includes("string") ? { maxLength: f.maxLength } : {}),
      samples: [...f.samples],
      pii: isPiiField(path),
    };
  }

  return { schema: "logshape/schema/v1", records: total, fields: out };
}

function normaliseTypes(set) {
  const types = new Set(set);
  if (types.has("integer") && types.has("number")) {
    types.delete("integer");
  }
  const order = ["boolean", "number", "string", "array", "object", "null"];
  return [...types].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

export function diffSchema(left, right) {
  const a = left.fields ?? {};
  const b = right.fields ?? {};
  const added = [];
  const removed = [];
  const changed = [];

  for (const path of Object.keys(b)) {
    if (!(path in a)) added.push({ path, types: b[path].types });
  }
  for (const path of Object.keys(a)) {
    if (!(path in b)) removed.push({ path, types: a[path].types });
  }
  for (const path of Object.keys(b)) {
    if (!(path in a)) continue;
    const lt = new Set(a[path].types.filter((t) => t !== "null"));
    const rt = new Set(b[path].types.filter((t) => t !== "null"));
    const typeChanged = lt.size !== rt.size || [...lt].some((t) => !rt.has(t));
    const requiredChanged = a[path].required !== b[path].required;
    if (typeChanged || requiredChanged) {
      changed.push({
        path,
        left: { types: a[path].types, required: a[path].required },
        right: { types: b[path].types, required: b[path].required },
        typeChanged,
        requiredChanged,
      });
    }
  }

  const sortByPath = (x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0);
  const drift = added.length + removed.length + changed.length;
  return {
    schema: "logshape/drift/v1",
    added: added.sort(sortByPath),
    removed: removed.sort(sortByPath),
    changed: changed.sort(sortByPath),
    drift,
    breaking: changed.some((c) => c.typeChanged) || removed.length > 0,
  };
}

export function formatSchema(schema) {
  const lines = [`logshape ${schema.schema} records=${schema.records} fields=${Object.keys(schema.fields).length}`];
  for (const [path, f] of Object.entries(schema.fields)) {
    const flags = [f.required ? "required" : "optional"];
    if (f.pii) flags.push("PII");
    if (f.min !== undefined) flags.push(`range=${f.min}..${f.max}`);
    if (f.maxLength !== undefined) flags.push(`maxLen=${f.maxLength}`);
    lines.push(`${path}: ${f.types.join("|")} [${flags.join(", ")}]`);
  }
  return lines.join("\n");
}

export function formatDrift(report) {
  const lines = [`logshape ${report.schema} drift=${report.drift} breaking=${report.breaking}`];
  for (const x of report.added) lines.push(`+ ${x.path}: ${x.types.join("|")}`);
  for (const x of report.removed) lines.push(`- ${x.path}: ${x.types.join("|")}`);
  for (const x of report.changed) {
    lines.push(`~ ${x.path}: ${x.left.types.join("|")} -> ${x.right.types.join("|")}`);
  }
  if (report.drift === 0) lines.push("no drift");
  return lines.join("\n");
}
