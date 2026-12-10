import test from "node:test";
import assert from "node:assert/strict";
import { inferSchema, diffSchema, flatten, typeOf, isPiiField, formatSchema, formatDrift } from "../src/index.js";

test("typeOf distinguishes integer, number, array, null and object", () => {
  assert.equal(typeOf(1), "integer");
  assert.equal(typeOf(1.5), "number");
  assert.equal(typeOf("x"), "string");
  assert.equal(typeOf(true), "boolean");
  assert.equal(typeOf([]), "array");
  assert.equal(typeOf(null), "null");
  assert.equal(typeOf({}), "object");
});

test("flatten expands nested objects into dotted paths", () => {
  const flat = flatten({ a: 1, b: { c: "x", d: { e: true } } });
  assert.equal(flat.get("a"), 1);
  assert.equal(flat.get("b.c"), "x");
  assert.equal(flat.get("b.d.e"), true);
});

test("PII detection matches common field names only", () => {
  assert.equal(isPiiField("user.email"), true);
  assert.equal(isPiiField("phone_number"), true);
  assert.equal(isPiiField("dob"), true);
  assert.equal(isPiiField("request_id"), false);
  assert.equal(isPiiField("status"), false);
});

test("inferSchema reports types, required, presence and ranges", () => {
  const schema = inferSchema([
    { id: 1, name: "a", score: 1.5, meta: { ok: true } },
    { id: 2, name: "bb", score: 2 },
  ]);
  assert.equal(schema.records, 2);
  assert.deepEqual(schema.fields.id.types, ["integer"]);
  assert.equal(schema.fields.id.required, true);
  assert.equal(schema.fields.meta_safe, undefined); // paths are flat, not nested
  assert.equal(schema.fields["meta.ok"].required, false);
  assert.equal(schema.fields["meta.ok"].presence, 0.5);
  assert.equal(schema.fields.id.min, 1);
  assert.equal(schema.fields.id.max, 2);
  assert.equal(schema.fields.name.maxLength, 2);
});

test("integer and number merge to number when both appear", () => {
  const schema = inferSchema([{ v: 1 }, { v: 1.25 }]);
  assert.deepEqual(schema.fields.v.types, ["number"]);
});

test("nulls are tracked and make a field optional", () => {
  const schema = inferSchema([{ v: null }, { v: "x" }]);
  assert.deepEqual(schema.fields.v.types, ["string", "null"]);
  assert.equal(schema.fields.v.required, false);
});

test("PII fields are flagged in the inferred schema", () => {
  const schema = inferSchema([{ email: "a@b.c", request_id: "r1" }]);
  assert.equal(schema.fields.email.pii, true);
  assert.equal(schema.fields.request_id.pii, false);
});

test("diffSchema reports added, removed and type-changed fields", () => {
  const before = inferSchema([{ id: 1, old: "x", v: 1 }]);
  const after = inferSchema([{ id: 1, v: "now-a-string", fresh: true }]);
  const drift = diffSchema(before, after);
  assert.deepEqual(drift.added.map((x) => x.path), ["fresh"]);
  assert.deepEqual(drift.removed.map((x) => x.path), ["old"]);
  assert.deepEqual(drift.changed.map((x) => x.path), ["v"]);
  assert.equal(drift.changed[0].typeChanged, true);
  assert.equal(drift.drift, 3);
  assert.equal(drift.breaking, true);
});

test("identical schemas report zero drift and are not breaking", () => {
  const a = inferSchema([{ id: 1 }]);
  const b = inferSchema([{ id: 5 }]);
  const drift = diffSchema(a, b);
  assert.equal(drift.drift, 0);
  assert.equal(drift.breaking, false);
  assert.match(formatDrift(drift), /no drift/);
});

test("requiredness change alone is drift but not breaking", () => {
  const before = inferSchema([{ id: 1, note: "x" }, { id: 2, note: "y" }]);
  const after = inferSchema([{ id: 1, note: "x" }, { id: 2 }]);
  const drift = diffSchema(before, after);
  assert.equal(drift.changed.length, 1);
  assert.equal(drift.changed[0].requiredChanged, true);
  assert.equal(drift.changed[0].typeChanged, false);
  assert.equal(drift.breaking, false);
});

test("removing a field is breaking", () => {
  const drift = diffSchema(inferSchema([{ a: 1, b: 2 }]), inferSchema([{ a: 1 }]));
  assert.equal(drift.breaking, true);
});

test("formatSchema lists fields with flags", () => {
  const text = formatSchema(inferSchema([{ email: "a@b.c", n: 1 }]));
  assert.match(text, /records=1/);
  assert.match(text, /email: string \[required, PII, maxLen=5\]/);
  assert.match(text, /n: integer \[required, range=1\.\.1\]/);
});

test("inferSchema rejects non-object records", () => {
  assert.throws(() => inferSchema([1, 2]), TypeError);
  assert.throws(() => inferSchema("nope"), TypeError);
});
