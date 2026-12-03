import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { loadManifest, validateEvent } from "../dist/contracts.js";

const examples = new URL("../../specs/examples/", import.meta.url);
const example = readFileSync(
  new URL("01-script-docker-check.manifest.yaml", examples),
  "utf8",
);

test("all repository examples satisfy the manifest and nested JSON Schema contracts", () => {
  for (const name of readdirSync(examples).filter((name) =>
    name.endsWith(".manifest.yaml"),
  )) {
    assert.deepEqual(
      loadManifest(readFileSync(new URL(name, examples), "utf8")).errors,
      [],
      name,
    );
  }
});

for (const [name, change, path] of [
  ["missing risk", (manifest) => delete manifest.actions[0].risk, "/risk"],
  [
    "confirm_always on a read action",
    (manifest) => {
      manifest.actions[0].risk = "read";
      manifest.actions[0].confirm_always = true;
    },
    "/risk",
  ],
  [
    "invalid ID",
    (manifest) => {
      manifest.id = "Bad/ID";
    },
    "/id",
  ],
  [
    "unsupported kind",
    (manifest) => {
      manifest.kind = "container";
    },
    "/kind",
  ],
  [
    "missing execution",
    (manifest) => delete manifest.actions[0].execution,
    "/execution",
  ],
  [
    "invalid timeout",
    (manifest) => {
      manifest.actions[0].timeout_seconds = 0;
    },
    "/timeout_seconds",
  ],
  [
    "duplicate action ID",
    (manifest) => manifest.actions.push(manifest.actions[0]),
    "/actions/1/id",
  ],
  [
    "malformed input schema",
    (manifest) => {
      manifest.actions[0].input_schema = { type: "bad" };
    },
    "/input_schema",
  ],
]) {
  test(`rejects ${name}`, () => {
    const manifest = parse(example);
    change(manifest);
    const report = loadManifest(JSON.stringify(manifest));
    assert.equal(report.manifest, undefined);
    assert.ok(
      report.errors.some((error) => error.includes(path)),
      JSON.stringify(report),
    );
  });
}

test("event date-time format is enforced", () => {
  const event = {
    type: "run.succeeded",
    source: "fixture",
    payload: {},
    occurred_at: "not a date",
  };
  assert.equal(validateEvent(event), false);
  assert.ok(
    validateEvent.errors.some((error) => error.instancePath === "/occurred_at"),
  );
});
