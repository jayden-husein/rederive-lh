import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createZip } from "../scripts/zip.ts";
import { removeLeftoverStages } from "../src/backend.ts";
import { removeDir, tempDir } from "./helpers.ts";
import { readZip } from "./unzip.ts";

const dirs: string[] = [];
after(() => dirs.forEach(removeDir));

const ID = "rederive-lh";

function manifest(version: string, minAppVersion = "0.6.1") {
  return { apiVersion: 1, id: ID, name: "Rederive", version, minAppVersion, main: "main.js", backend: "backend.cjs", styles: "styles.css" };
}

function packageZip(version: string, extra: { name: string; data: Buffer }[] = [], minAppVersion = "0.6.1"): Buffer {
  return createZip([
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest(version, minAppVersion))) },
    { name: "backend.cjs", data: Buffer.from(`// backend ${version}`) },
    { name: "main.js", data: Buffer.from(`// main ${version}`) },
    { name: "styles.css", data: Buffer.from("") },
    ...extra,
  ]);
}

test("the zip reader reads what the release packager writes, and checks CRCs", () => {
  const zip = packageZip("0.3.0");
  const entries = readZip(zip, { maxTotalBytes: 1_000_000 });
  assert.deepEqual(entries.map((e) => e.name), ["manifest.json", "backend.cjs", "main.js", "styles.css"]);
  assert.equal(entries[1]!.data.toString(), "// backend 0.3.0");

  const damaged = Buffer.from(zip);
  damaged[60] = damaged[60]! ^ 0xff; // inside the first entry's compressed data
  assert.throws(() => readZip(damaged, { maxTotalBytes: 1_000_000 }));
  assert.throws(() => readZip(zip, { maxTotalBytes: 10 }), /unpacks to more than expected/);
  assert.throws(() => readZip(Buffer.from("not a zip at all, honestly"), { maxTotalBytes: 100 }), /Not a zip file/);
});

test("leftover staging folders beside dist are removed at startup, nothing else", async () => {
  const base = tempDir("stages");
  dirs.push(base);
  const plugin = join(base, ID);
  const dist = join(plugin, "dist");
  mkdirSync(dist, { recursive: true });
  mkdirSync(join(plugin, "data", "repos"), { recursive: true });
  mkdirSync(join(plugin, ".update-abc123", "previous"), { recursive: true });
  writeFileSync(join(plugin, ".update-keep.txt"), "a file, not a staging folder");
  await removeLeftoverStages(dist);
  assert.deepEqual(readdirSync(plugin).sort(), [".update-keep.txt", "data", "dist"]);
});
