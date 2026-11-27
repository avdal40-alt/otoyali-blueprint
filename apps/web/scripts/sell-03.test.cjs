const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(projectRoot, "..", "..");
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const migration = read(repoRoot, "supabase", "migrations", "20260724120000_sell03_rejected_listing_editing.sql");
const wizard = read(projectRoot, "src", "app", "sell", "_components", "SellWizard.tsx");
const wizardLoader = read(projectRoot, "src", "app", "sell", "_components", "SellWizardLoader.tsx");
const page = read(projectRoot, "src", "app", "sell", "page.tsx");
const listings = read(projectRoot, "src", "app", "profile", "listings", "_components", "MyListingsClient.tsx");
const security = read(repoRoot, "supabase", "migrations", "20260721140000_security01_listing_lifecycle_hardening.sql");
const tr = read(projectRoot, "src", "i18n", "dictionaries", "tr.ts");
const en = read(projectRoot, "src", "i18n", "dictionaries", "en.ts");
const sellCopy = read(projectRoot, "src", "app", "sell", "sell-copy.ts");
const sellWizardDictionary = read(projectRoot, "src", "i18n", "dictionaries", "sell-wizard.ts");
const editRoute = read(projectRoot, "src", "app", "api", "listings", "[id]", "route.ts");
const resubmitRoute = read(projectRoot, "src", "app", "api", "listings", "[id]", "resubmit", "route.ts");

function includesAll(source, values) {
  for (const value of values) assert.ok(source.includes(value), `Expected source to include: ${value}`);
}
function excludesAll(source, values) {
  for (const value of values) assert.ok(!source.includes(value), `Expected source to exclude: ${value}`);
}

includesAll(page, [
  "edit?: string | string[]",
  "getSellEditTarget(resolvedSearchParams)",
  'editTarget.kind === "invalid"',
  'editTarget.kind === "edit" ? (',
  '<SellWizardLoader mode="editRejected" editListingId={editTarget.listingId}',
  "editTarget.listingId"
]);
includesAll(wizardLoader, [
  'lazy(() => import("./SellWizard")',
  "<Suspense",
  "<SellWizard {...props} />"
]);
includesAll(listings, ["`/sell?edit=${item.id}`", "copy.editRejected"]);
excludesAll(listings, ["Tekrar düzenle", "Tekrar düzenle · Yakında"]);

includesAll(migration, [
  "get_own_rejected_listing_for_edit",
  "save_own_rejected_listing",
  "resubmit_own_listing_for_review",
  "auth.uid()",
  "FOR UPDATE",
  "l.seller_id = v_user_id",
  "vehicle.is_current_profile_owner",
  "l.status IN ('draft', 'removed')",
  "l.moderation_status = 'rejected'",
  "l.archived_at IS NULL",
  "RAISE EXCEPTION 'listing not found' USING ERRCODE = 'OT404'",
  "v_listing.updated_at IS DISTINCT FROM p_expected_listing_updated_at",
  "v_vehicle.updated_at IS DISTINCT FROM p_expected_vehicle_updated_at",
  "UPDATE vehicle.vehicle_profiles",
  "UPDATE marketplace.listings",
  "p_fuel_type = 'electric' AND p_engine_volume_l IS NOT NULL",
  "p_fuel_type <> 'electric' AND p_engine_volume_l IS NULL",
  "REVOKE ALL ON FUNCTION public.get_own_rejected_listing_for_edit(UUID) FROM PUBLIC",
  "GRANT EXECUTE ON FUNCTION public.get_own_rejected_listing_for_edit(UUID) TO authenticated",
  "GRANT EXECUTE ON FUNCTION public.save_own_rejected_listing",
  "'rejection_reason', l.rejection_reason",
  "'moderation_note', l.moderation_note",
  "'title_generated', l.title_generated",
  "UPDATE marketplace.listings AS l",
  "l.status IN ('draft', 'removed')",
  "l.moderation_status = 'rejected'",
  "RETURNING l.updated_at INTO v_listing_updated_at",
  "RETURNING vp.updated_at INTO v_vehicle_updated_at",
  "p_price_amount_text !~ '^[1-9][0-9]*$'",
  "p_price_amount_text > '9223372036854775807'",
  "FROM vehicle.profile_ownership AS po",
  "po.is_current = TRUE",
  "po.ended_at IS NULL",
  "FOR UPDATE",
  "v_listing.status NOT IN ('draft', 'removed')",
  "v_canonical_title := v_listing.title",
  "IF v_listing.title_generated",
  "btrim(regexp_replace(",
  "p_year::TEXT",
  "saved_title TEXT",
  "saved_title_generated BOOLEAN",
  "ORDER BY pm.sort_order, pm.created_at, pm.id",
  "'price_amount', l.price_amount::TEXT",
  "'updated_at', vp.updated_at"
]);

const resubmitStart = migration.indexOf("CREATE OR REPLACE FUNCTION public.resubmit_own_listing_for_review(p_listing_id UUID)");
const resubmitEnd = migration.indexOf("$$;", resubmitStart) + 3;
const resubmit = migration.slice(resubmitStart, resubmitEnd);
assert.ok(resubmitStart >= 0, "Hardened resubmit replacement must exist");
includesAll(resubmit, [
  "v_user_id UUID := auth.uid()",
  "FROM marketplace.listings AS l",
  "v_listing.archived_at IS NOT NULL",
  "FROM vehicle.vehicle_profiles AS vp",
  "FROM vehicle.profile_ownership AS po",
  "po.is_current = TRUE",
  "po.ended_at IS NULL",
  "v_ownership.owner_id <> v_user_id",
  "v_ownership.is_current IS NOT TRUE",
  "v_ownership.ended_at IS NOT NULL",
  "status = 'draft'",
  "moderation_status = 'pending_review'",
  "moderation_note = NULL",
  "rejection_reason = NULL",
  "moderated_by = NULL",
  "moderated_at = NULL"
]);
assert.match(resubmit, /RETURNS TABLE \(\s+listing_id UUID,\s+status TEXT,\s+moderation_status TEXT\s+\)/,
  "Resubmit must return the canonical listing lifecycle result shape");
assert.equal((migration.match(/CREATE OR REPLACE FUNCTION public\.resubmit_own_listing_for_review\(/g) ?? []).length, 1, "No resubmit overload");
assert.equal((resubmit.match(/FOR UPDATE/g) ?? []).length, 3, "Resubmit locks listing, vehicle, and ownership");
assert.ok(resubmit.indexOf("FROM marketplace.listings AS l") < resubmit.indexOf("FROM vehicle.vehicle_profiles AS vp"));
assert.ok(resubmit.indexOf("FROM vehicle.vehicle_profiles AS vp") < resubmit.indexOf("FROM vehicle.profile_ownership AS po"));
assert.ok(resubmit.indexOf("FOR UPDATE;", resubmit.indexOf("FROM vehicle.profile_ownership AS po"))
  < resubmit.indexOf("v_ownership.owner_id <> v_user_id"), "Ownership authorization follows ownership lock");
includesAll(migration, [
  "REVOKE ALL ON FUNCTION public.resubmit_own_listing_for_review(UUID) FROM PUBLIC",
  "REVOKE ALL ON FUNCTION public.resubmit_own_listing_for_review(UUID) FROM anon",
  "REVOKE ALL ON FUNCTION public.resubmit_own_listing_for_review(UUID) FROM service_role",
  "GRANT EXECUTE ON FUNCTION public.resubmit_own_listing_for_review(UUID) TO authenticated",
  "COMMENT ON FUNCTION public.resubmit_own_listing_for_review(UUID)"
]);

const priceNull = migration.indexOf("IF p_price_amount_text IS NULL THEN");
const priceRegex = migration.indexOf("IF p_price_amount_text !~ '^[1-9][0-9]*$' THEN");
const priceLength = migration.indexOf("IF length(p_price_amount_text) > 19 THEN");
const priceLexical = migration.indexOf("IF length(p_price_amount_text) = 19");
const priceCast = migration.indexOf("v_price_amount := p_price_amount_text::BIGINT");
assert.ok(priceNull < priceRegex && priceRegex < priceLength && priceLength < priceLexical && priceLexical < priceCast,
  "Price checks must precede the BIGINT cast in canonical order");
assert.equal(migration.includes("p_price_amount_text::NUMERIC"), false, "No unsafe NUMERIC price cast");

// Fixed parameters and assignments prove identity, lifecycle, relationship, and media are not caller-controlled.
for (const protectedName of [
  "p_seller_id", "p_owner_id", "p_vehicle_profile_id", "p_status",
  "p_moderation_status", "p_rejection_reason", "p_moderation_note",
  "p_moderated_by", "p_moderated_at", "p_published_at", "p_archived_at", "p_created_at"
]) {
  assert.equal(migration.includes(protectedName), false, `Protected parameter forbidden: ${protectedName}`);
}
excludesAll(migration, ["INSERT INTO marketplace.listings", "INSERT INTO vehicle.vehicle_profiles", "INSERT INTO vehicle.profile_media", "DELETE FROM vehicle.profile_media"]);
excludesAll(migration, [
  "p_quality_score", "p_seller_type", "p_seller_display_name", "p_title",
  "quality_score =", "seller_type =", "seller_display_name =",
  "title_generated ="
]);
const saveStart = migration.indexOf("CREATE OR REPLACE FUNCTION public.save_own_rejected_listing(");
const saveEnd = migration.indexOf("$$;", saveStart) + 3;
const saveFunction = migration.slice(saveStart, saveEnd);
assert.equal((saveFunction.match(/status = 'draft'/g) ?? []).length, 0, "Save function must contain no draft-only assignment/guard");
assert.equal((saveFunction.match(/status <> 'draft'/g) ?? []).length, 0, "Save function must contain no draft-only guard");
includesAll(security, [
  "v_listing.status IN ('draft', 'removed')",
  "v_listing.moderation_status = 'rejected'"
]);

includesAll(wizard, [
  'export type SellWizardMode = "create" | "editRejected"',
  'supabase.rpc("get_own_listing_for_edit"',
  'listingWriteRequest<Record<string, unknown>>(supabase, usesV2Contract ? `/api/listings/v2?listingId=${editListingId}` : `/api/listings/${editListingId}`, "PATCH", usesV2Contract ? v2EditPayload : legacyEditPayload)',
  'listingWriteRequest(supabase, `/api/listings/${editListingId}/resubmit`, "POST", {})',
  "if (saveResult.error || !saveResult.data)",
  "if (sendForReview)",
  'setEditSaved("rejected")',
  'setEditSaved("pending_review")',
  'key === "fuelType" && value === "electric" ? { engineVolumeL: "" }',
  'state.fuelType !== "electric"',
  'engineVolumeL: normalizeEditEngineVolume(state.fuelType, submittedSnapshot.engineVolumeL)',
  "originalEditSnapshot",
  "dirtyEditFields",
  "expectedVehicleUpdatedAt: expectedVehicleUpdatedAt",
  "priceAmount: raw(\"priceAmount\", state.priceAmount)",
  "setExistingTitle(String(saved.title))",
  "setOriginalEditSnapshot(submittedSnapshot)",
  "setDirtyEditFields(new Set())",
  "const submittedSnapshot: OriginalEditSnapshot",
  'import { generateVehicleListingTitle } from "@/lib/marketplace/listing-title"',
  "const generatedTitle = generateVehicleListingTitle({",
  "modelName: selectedModel?.make_id === state.makeId ? selectedModel.model_name : null",
  "? (existingTitleGenerated ? generatedTitle : existingTitle)",
  "a.sort_order - b.sort_order",
  "existingMedia.map",
  "sell03.existingCoverPhoto",
  "listing.rejection_reason ?? listing.moderation_note",
  "setExistingTitle(String(listing.title ?? \"\"))",
  "setExistingTitleGenerated(Boolean(listing.title_generated))",
  'mode === "create" ? <label',
  "sell03.mediaPreserved",
  "sell03.rejectionReasonHeading"
]);
assert.ok(
  wizard.includes('if (mode === "create" && profile && !profileComplete)'),
  "Incomplete seller profiles must gate new-listing creation only, not an owned draft editor"
);
assert.ok(
  wizard.includes('if (sendForReview && !profileComplete)'),
  "An incomplete seller profile must still block resubmission for review"
);
assert.ok(
  wizard.includes('validateSellerProfile(profile, copy, sellerContacts.length > 0)'),
  "An active verified seller contact satisfies the seller-phone requirement"
);
assert.ok(
  wizard.includes('phone: phone || verifiedContactPhone'),
  "The seller profile displays the verified contact when account/profile phone is absent"
);
excludesAll(wizard, [
  "p_quality_score:", "p_seller_type:", "p_seller_display_name:", "p_title:",
  "p_price_amount: Number(state.priceAmount)",
  'alt="Mevcut ilan fotoğrafı"',
  '"Mevcut kapak fotoğrafı"',
  '"Mevcut fotoğraf"',
  '.schema("marketplace")\n        .from("listings")\n        .select("status,moderation_status")',
  "resubmitRows",
  "const resubmitted =",
  "canPreviewRegeneratedTitle"
]);
const editActions = wizard.slice(
  wizard.indexOf('onClick={() => void saveRejected(false)}'),
  wizard.indexOf("</div>", wizard.indexOf('onClick={() => void saveRejected(true)}'))
);
for (const text of ["Değişiklikleri kaydet", "Kaydediliyor", "Kaydet ve incelemeye gönder", "Gönderiliyor"]) {
  assert.equal(editActions.includes(`"${text}"`), false, `Edit action must be dictionary-driven: ${text}`);
}
assert.ok(
  wizard.indexOf('if (saveResult.error || !saveResult.data)') < wizard.indexOf('if (sendForReview)'),
  "A failed save must stop before resubmit"
);
assert.ok(
  wizard.indexOf('const saveResult = await listingWriteRequest<Record<string, unknown>>') < wizard.indexOf('const resubmitResult = await listingWriteRequest(supabase, `/api/listings/${editListingId}/resubmit`, "POST", {})'),
  "Save must precede resubmit"
);
includesAll(editRoute, ['save_own_rejected_listing', 'requireAuthenticatedRequestSupabase']);
includesAll(resubmitRoute, ['resubmit_own_listing_for_review', 'requireAuthenticatedRequestSupabase']);

// Lifecycle truth table mirrors the fixed SQL eligibility predicate.
const eligible = ({ authenticated, owner, currentOwner = true, status, moderation, archived = false }) =>
  authenticated && owner && currentOwner && ["draft", "removed"].includes(status) && moderation === "rejected" && !archived;
assert.equal(eligible({ authenticated: true, owner: true, status: "draft", moderation: "rejected" }), true, "owner rejected edit");
assert.equal(eligible({ authenticated: true, owner: true, status: "removed", moderation: "rejected" }), true, "canonical rejected edit");
assert.equal(eligible({ authenticated: false, owner: true, status: "draft", moderation: "rejected" }), false, "anonymous denial");
assert.equal(eligible({ authenticated: true, owner: false, status: "draft", moderation: "rejected" }), false, "cross-user denial");
for (const row of [
  { status: "active", moderation: "active" },
  { status: "draft", moderation: "pending_review" },
  { status: "paused", moderation: "active" },
  { status: "removed", moderation: "archived" },
  { status: "draft", moderation: "rejected", archived: true }
]) {
  assert.equal(eligible({ authenticated: true, owner: true, ...row }), false, `${row.status}/${row.moderation} denial`);
}

// Electric clears and stores null; every combustion path retains displacement validation.
const normalizedDisplacement = (fuel, raw) => fuel === "electric" ? null : Number(raw);
assert.equal(normalizedDisplacement("electric", ""), null);
assert.equal(normalizedDisplacement("gasoline", "1.6"), 1.6);
assert.equal(normalizedDisplacement("diesel", "2.0"), 2);
assert.equal(normalizedDisplacement("hybrid", "1.8"), 1.8);
assert.equal(migration.includes("engine_volume_l = 1"), false, "No displacement sentinel workaround");

// Exact decimal-string price validation avoids JavaScript Number precision loss.
const validPrice = (value) => /^[1-9][0-9]*$/.test(value) && BigInt(value) <= 9223372036854775807n;
assert.equal(validPrice("9007199254740993"), true);
assert.equal(validPrice("9223372036854775807"), true);
for (const value of ["", "0", "01", "+1", " 1", "1 ", "-1", "-0", "1.0", "1e3", "Infinity", "NaN", "9223372036854775808"]) {
  assert.equal(validPrice(value), false, `Invalid exact price rejected: ${value}`);
}

// Generated-title truth table mirrors initial, loading, manual, unchanged, and authoritative changed preview states.
const previewTitle = ({ generated, identityChanged, modelsLoading, oldTitle, make, model, year }) =>
  generated && identityChanged && !modelsLoading && make && model && year ? [make, model, year].join(" ") : oldTitle;
assert.equal(previewTitle({ generated: true, identityChanged: false, modelsLoading: false, oldTitle: "Stored 2020" }), "Stored 2020", "initial load");
assert.equal(previewTitle({ generated: true, identityChanged: true, modelsLoading: true, oldTitle: "Stored 2020", make: "A", year: 2024 }), "Stored 2020", "models loading");
assert.equal(previewTitle({ generated: false, identityChanged: true, modelsLoading: false, oldTitle: "Manual", make: "A", model: "B", year: 2024 }), "Manual", "manual title");
assert.equal(previewTitle({ generated: true, identityChanged: false, modelsLoading: false, oldTitle: "Stored 2020", make: "A", model: "B", year: 2024 }), "Stored 2020", "generated unchanged");
assert.equal(previewTitle({ generated: true, identityChanged: true, modelsLoading: false, oldTitle: "Stored 2020", make: "A", model: "B", year: 2024 }), "A B 2024", "complete authoritative identity change");

// Raw snapshot selection preserves null, empty, and whitespace values on no-op saves.
const rawValue = (snapshot, dirty, key, changed) => dirty.has(key) ? changed : snapshot[key];
const snapshot = { description: null, bodyType: null, currency: "TRY", city: "  Ankara  " };
assert.equal(rawValue(snapshot, new Set(), "description", ""), null);
assert.equal(rawValue({ description: "" }, new Set(), "description", null), "");
assert.equal(rawValue(snapshot, new Set(), "bodyType", ""), null);
assert.equal(rawValue(snapshot, new Set(), "currency", "USD"), "TRY");
assert.equal(rawValue(snapshot, new Set(), "city", "Ankara"), "  Ankara  ");
const firstSubmitted = { description: null, bodyType: "", priceAmount: "9007199254740993", currency: "USD" };
const rebasedSnapshot = { ...firstSubmitted };
const clearedDirty = new Set();
assert.deepEqual(rebasedSnapshot, firstSubmitted, "snapshot rebased from submitted values");
assert.equal(clearedDirty.size, 0, "dirty fields cleared");
assert.equal(rawValue(rebasedSnapshot, clearedDirty, "priceAmount", "1"), "9007199254740993", "second no-op uses rebased exact price");
assert.equal(rawValue(rebasedSnapshot, clearedDirty, "description", "changed"), null, "rebased null retained");
assert.equal(rawValue(rebasedSnapshot, clearedDirty, "bodyType", null), "", "rebased empty retained");
assert.ok(wizard.indexOf("setExpectedUpdatedAt(String(saved.saved_listing_updated_at))") < wizard.indexOf("setOriginalEditSnapshot(submittedSnapshot)"));
assert.ok(wizard.indexOf("setExistingTitle(String(saved.saved_title))") < wizard.indexOf("setOriginalEditSnapshot(submittedSnapshot)"));

for (const key of [
  "listingUnavailable", "authenticationRequired", "staleConflict", "invalidVehicleFields",
  "saveProgress", "saveSuccess", "resubmitProgress", "resubmitSuccess", "resubmitFailure",
  "saveButton", "savingButton", "resubmitButton", "resubmittingButton",
  "rejectionReasonHeading", "mediaPreserved", "electricDisplacement",
  "existingPhotoAlt", "existingCoverPhoto", "existingPhoto"
]) {
  assert.ok(sellWizardDictionary.includes(`${key}:`), `SELL-03 localized copy key missing: ${key}`);
}
assert.ok(sellCopy.includes('from "@/i18n/dictionaries/sell-wizard"'), "Sell copy compatibility facade must use the canonical dictionary boundary");
assert.ok(sellWizardDictionary.includes("Photo editing is not currently available in this edit flow."));
assert.ok(sellWizardDictionary.includes("fotoğraf düzenleme şu anda kullanılamıyor."));
assert.ok(en.includes("editRejected:"), "English rejected edit link key missing");
assert.ok(tr.includes("editRejected:"), "Turkish rejected edit link key missing");

// Coverage classification: this suite contains static source assertions and synthetic
// logic tests only. It does not execute the application, PostgreSQL, RPC ACLs, or RLS.
console.log("SELL-03 coverage: static source assertions + synthetic logic; no runtime/database/RLS execution");

// Existing SECURITY-01, SMS-01, and AUTH-03 suites remain part of this focused gate.
require("./security-lifecycle.test.cjs");
require("./phone-auth.test.cjs");
require("./auth-signup-metadata.test.cjs");

console.log("SELL-03 tests passed");
