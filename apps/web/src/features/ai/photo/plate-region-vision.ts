import "server-only";

import { isAiFeatureEnabled } from "../feature-registry";
import { getConfiguredAiProvider } from "../providers/provider-registry";
import { getNormalizedImageMetadata, logPlateRegionZodFailure } from "./plate-region-observability";
import {
  PlateDetectionNormalizationError,
  normalizePlateDetectionOutput,
  plateDetectionOutputSchema,
  platePrivacyVerificationOutputSchema,
  privateVisionImageInputSchema,
  type PlateDetectionOutput,
  type PlateDetectionResponseCategory,
  type PlatePrivacyVerificationOutput,
  type PlateDetectionRequest
} from "./plate-region-contract";
import { safeLog } from "@/lib/observability/safe-logger";

/**
 * Detect normalized [0,1] plate rectangles from a private image already retrieved
 * under server authorization. This operation is read-only and rejects unsafe output.
 */
export async function detectLicensePlateRegions(request: PlateDetectionRequest): Promise<PlateDetectionOutput> {
  const metadata = getNormalizedImageMetadata(request.image, request.requestId);
  let image;
  try {
    image = privateVisionImageInputSchema.parse(request.image);
  } catch (error) {
    logPlateRegionZodFailure("normalized_image_input", error, metadata);
    throw error;
  }
  if (!isAiFeatureEnabled("ai_vision")) throw new Error("vision_feature_disabled");

  const provider = getConfiguredAiProvider();
  if (!(await provider.isAvailable())) throw new Error("vision_provider_unavailable");

  for (let retryCount = 0; retryCount <= 1; retryCount += 1) {
    let providerOutput: unknown;
    try {
      providerOutput = await provider.detectPlateRegions({ ...request, image });
    } catch (error) {
      logVisionDiagnostic("provider_failure", false, null, retryCount);
      throw error;
    }
    try {
      const normalized = normalizePlateDetectionOutput(providerOutput);
      logVisionDiagnostic(normalized.category, normalized.normalizationApplied, normalized.output.plates.length, retryCount);
      return normalized.output;
    } catch (error) {
      const category = error instanceof PlateDetectionNormalizationError ? error.category : "schema_mismatch";
      logVisionDiagnostic(category, false, null, retryCount);
      if (error instanceof PlateDetectionNormalizationError && error.cause) logPlateRegionZodFailure("normalized_plate_regions", error.cause, metadata);
      if (retryCount === 1 || !(error instanceof PlateDetectionNormalizationError)) throw error;
    }
  }
  throw new Error("vision_retry_exhausted");
}

function logVisionDiagnostic(category: PlateDetectionResponseCategory | "provider_failure", normalizationApplied: boolean, plateCount: number | null, retryCount: number) {
  if (process.env.VERCEL_ENV !== "preview") return;
  safeLog(category === "valid_no_plates" || category === "valid_with_plates" ? "info" : "warn", "plate_detection_provider_response", {
    provider_response_category: category,
    schema_validation_result: category === "valid_no_plates" || category === "valid_with_plates" ? "pass" : "fail",
    normalization_applied: normalizationApplied,
    plate_count: plateCount,
    retry_count: retryCount
  });
}

/**
 * A semantically distinct pass over a raster: it answers only whether a readable
 * plate remains, without returning plate text or coordinates.
 */
export async function verifyNoReadableLicensePlate(request: PlateDetectionRequest): Promise<PlatePrivacyVerificationOutput> {
  const metadata = getNormalizedImageMetadata(request.image, request.requestId);
  let image;
  try {
    image = privateVisionImageInputSchema.parse(request.image);
  } catch (error) {
    logPlateRegionZodFailure("normalized_image_input", error, metadata);
    throw error;
  }
  if (!isAiFeatureEnabled("ai_vision")) throw new Error("vision_feature_disabled");

  const provider = getConfiguredAiProvider();
  if (!(await provider.isAvailable())) throw new Error("vision_provider_unavailable");

  const providerOutput = await provider.verifyPlatePrivacy({ ...request, image });
  try {
    return platePrivacyVerificationOutputSchema.parse(providerOutput);
  } catch (error) {
    logPlateRegionZodFailure("normalized_plate_verification", error, metadata);
    throw error;
  }
}
