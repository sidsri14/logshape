# logshape

Infer a schema from NDJSON records and detect drift between two samples. Built for
pipelines where an upstream producer silently changes a type or drops a field and
the consumer finds out in production.

This reports **what it saw in the sample**. An absent field is "unknown", not
"impossible": a field missing from your 10-record sample may still appear in
traffic. The README states that because a schema tool that implies more is
misleading.

## Run

Node 20+, no dependencies:

```sh
node bin/logshape.js infer <file.ndjson>
node bin/logshape.js infer <file.ndjson> --json
node bin/logshape.js diff <before.ndjson> <after.ndjson>
node bin/logshape.js diff <before.ndjson> <after.ndjson> --fail-on-drift
node bin/logshape.js diff <before.ndjson> <after.ndjson> --fail-on-breaking
```

Exit codes: `0` ok, `1` drift or breaking change when the matching flag is set,
`2` usage or unreadable input.

## What is inferred

Per dotted path: the union of observed types (`integer`, `number`, `string`,
`boolean`, `array`, `null`), whether it is required (present in every record and
never null), its presence ratio, numeric `min`/`max`, string `maxLength`, up to
five sample values, and a `pii` flag for names like `email`, `phone`, `ssn`,
`name`, `address`, `dob`, `ip`, `card_number`, `passport`, `national_id`.

`integer` and `number` merge to `number` when both appear.

## Drift classes

| class | meaning | breaking |
|---|---|---|
| added | field only in the newer sample | no |
| removed | field only in the older sample | **yes** |
| type changed | e.g. `integer` -> `integer|string` | **yes** |
| requiredness changed | became optional (or vice versa) | no |

## Example

```sh
$ node bin/logshape.js infer examples/before.ndjson
logshape logshape/schema/v1 records=2 fields=5
latency_ms: integer [required, range=12..30]
ok: boolean [required]
request_id: string [required, maxLen=2]
user.email: string [required, PII, maxLen=5]
user.id: integer [required, range=1..2]

$ node bin/logshape.js diff examples/before.ndjson examples/after.ndjson
logshape logshape/drift/v1 drift=2 breaking=true
+ region: string
~ latency_ms: integer -> integer|string
```

## Tests

```sh
npm test
```

13 tests cover type classification, flattening, PII matching, requiredness and
presence, integer/number merging, null handling, each drift class, the breaking
flag, and formatting.

## Limits

- Arrays are leaves; element schemas are not inferred.
- PII detection is name-based and will miss renamed fields.
- Sample-size dependent: `required` means "required in these records".
- No JSON Schema or Avro output yet.
- No network access, no telemetry.

## License

MIT
