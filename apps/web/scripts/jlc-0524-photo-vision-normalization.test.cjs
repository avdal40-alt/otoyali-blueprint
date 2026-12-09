const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");
const contractPath = path.join(root, "src", "features", "ai", "photo", "plate-region-contract.ts");
const visionPath = path.join(root, "src", "features", "ai", "photo", "plate-region-vision.ts");

function compile(filePath, overrides) {
  const compiled = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText;
  const loaded = { exports: {} };
  const nodeRequire = Module.createRequire(filePath);
  new Function("require", "module", "exports", compiled)((specifier) => overrides[specifier] ?? (specifier === "server-only" ? {} : nodeRequire(specifier)), loaded, loaded.exports);
  return loaded.exports;
}

const contract = compile(contractPath, {});
const validPlate = { x: 0.2, y: 0.4, width: 0.22, height: 0.06, confidence: 0.91 };

assert.deepEqual(contract.normalizePlateDetectionOutput({ plates: [] }), { output: { plates: [] }, category: "valid_no_plates", normalizationApplied: false });
assert.deepEqual(contract.normalizePlateDetectionOutput({ plates: [validPlate] }).output, { plates: [validPlate] });
assert.deepEqual(contract.normalizePlateDetectionOutput({ has_plate: false }), { output: { plates: [] }, category: "valid_no_plates", normalizationApplied: true });
assert.deepEqual(contract.normalizePlateDetectionOutput({ plates: null, has_plate: false }), { output: { plates: [] }, category: "valid_no_plates", normalizationApplied: true });
assert.deepEqual(contract.normalizePlateDetectionOutput({ detections: [] }), { output: { plates: [] }, category: "valid_no_plates", normalizationApplied: true });
assert.throws(() => contract.normalizePlateDetectionOutput({}), { name: "PlateDetectionNormalizationError" });
assert.throws(() => contract.normalizePlateDetectionOutput("not-json"), (error) => error.category === "malformed_json");
assert.throws(() => contract.normalizePlateDetectionOutput({ has_plate: false, unknown: true }), (error) => error.category === "schema_mismatch");

let outputs = [];
let calls = 0;
const diagnostics = [];
const vision = compile(visionPath, {
  "../feature-registry": { isAiFeatureEnabled: () => true },
  "../providers/provider-registry": { getConfiguredAiProvider: () => ({ isAvailable: async () => true, detectPlateRegions: async () => { calls += 1; const value = outputs.shift(); if (value instanceof Error) throw value; return value; } }) },
  "./plate-region-contract": contract,
  "./plate-region-observability": { getNormalizedImageMetadata: () => ({}), logPlateRegionZodFailure: () => true },
  "@/lib/observability/safe-logger": { safeLog: (_level, event, fields) => diagnostics.push({ event, fields }) }
});

const request = { image: { mimeType: "image/png", bytes: new Uint8Array([137, 80, 78, 71]), width: 512, height: 512 }, requestId: "fixture-512" };

async function main() {
  outputs = ["{not-json", { has_plate: false }]; calls = 0;
  assert.deepEqual(await vision.detectLicensePlateRegions(request), { plates: [] });
  assert.equal(calls, 2, "malformed JSON retries once and can recover");

  outputs = ["{not-json", "{still-bad"]; calls = 0;
  await assert.rejects(() => vision.detectLicensePlateRegions(request), (error) => error.category === "malformed_json");
  assert.equal(calls, 2, "malformed JSON stops after exactly one retry");

  outputs = [new Error("timeout")]; calls = 0;
  await assert.rejects(() => vision.detectLicensePlateRegions(request), /timeout/);
  assert.equal(calls, 1, "provider failures remain fail-closed and are not normalized");

  outputs = [{ plates: [validPlate] }]; calls = 0;
  assert.deepEqual(await vision.detectLicensePlateRegions(request), { plates: [validPlate] });
  assert.equal(calls, 1);

  assert.ok(fs.statSync(path.join(root, "public", "brand", "android-chrome-512x512.png")).size > 0, "the live-equivalent 512px PNG fixture is available");
  assert.match(read("src", "features", "ai", "photo", "plate-region-vision.ts"), /retryCount <= 1/);
  assert.match(read("src", "features", "ai", "photo", "plate-region-contract.ts"), /has_plate === false/);
  assert.match(read("src", "features", "ai", "photo", "plate-region-contract.ts"), /detections\.length === 0/);
  assert.match(read("src", "app", "sell", "_components", "SellWizard.tsx"), /function movePhoto/);
  console.log("JLC-0524 photo vision normalization, retry, and reorder contract passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
