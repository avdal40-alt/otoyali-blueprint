import type { AiCapabilityId, AiRequest, AiResponse } from "../domain/types";
import type { PlateDetectionRequest, PlatePrivacyVerificationOutput } from "../photo/plate-region-contract";
import type { ContextualModerationOutput, ContextualModerationProviderInput } from "../moderation/contextual-moderation";
import type { ImageModerationOutput, ImageModerationProviderInput } from "../moderation/image-moderation";

export type AiProvider = {
  id: AiResponse["provider"];
  isAvailable(): boolean | Promise<boolean>;
  getCapabilities(): AiCapabilityId[];
  generate(request: AiRequest): Promise<AiResponse>;
  /** Raw, untrusted provider response. The vision boundary normalizes it before use. */
  detectPlateRegions(request: PlateDetectionRequest): Promise<unknown>;
  verifyPlatePrivacy(request: PlateDetectionRequest): Promise<PlatePrivacyVerificationOutput>;
  moderateListingContext(input: ContextualModerationProviderInput): Promise<ContextualModerationOutput>;
  moderateListingImage(input: ImageModerationProviderInput): Promise<ImageModerationOutput>;
};
