"use client";

import { FormEvent, type ReactNode, useCallback, useMemo, useRef, useState, useEffect } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type { City, HomeListing, Make, Model, Profile } from "@/lib/supabase/types";
import { getSupabaseBrowserClient, hasSupabaseEnv } from "@/lib/supabase/client";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { SafeImage } from "@/components/ui/SafeImage";
import { bodyTypeLabel, cityLabel, colorLabel, conditionLabel, damageStateLabel, driveTypeLabel, formatMileage, formatPrice, fuelLabel, sellerTypeLabel, transmissionLabel } from "@/lib/format";
import { prepareImageVariants, type PreparedImageSet, type PreparedImageVariantName } from "@/lib/media/client-image-processing";
import { signImageStorageUrlMap } from "@/lib/media/storage-urls";
import { normalizeStoredAuthPhoneToE164 } from "@/lib/auth/phone";
import { localizePath } from "@/i18n/config";
import type { Locale } from "@/i18n/types";
import { CURRENT_MARKET } from "@/lib/market";
import { getPreferredCityNames } from "@/lib/location";
import { generateVehicleListingTitle } from "@/lib/marketplace/listing-title";
import { normalizeEditEngineVolume } from "@/lib/listings/edit-payload";
import { isCurrentEditTarget, LatestRequestGuard } from "../sell-route-state";
import type { SellCopy } from "../sell-copy";
import type { AssistedListingDraft } from "./SellAssistant";
import { createListingDraftChangeSnapshot, hasMeaningfulListingChanges, type ListingDraftChangeState } from "../unsaved-listing-changes";
import { busTypes, formatListingPurposePrice, listingPurposes, type ListingPurpose, type VehicleCategory, vehicleCategories, vehicleCategoryLabel, listingPurposeLabel, vehicleMarketplaceV2Copy } from "@/lib/marketplace/v2-contract";

const ListingDescriptionAssistant = dynamic(
  () => import("./ListingDescriptionAssistant").then((module) => module.ListingDescriptionAssistant),
  { ssr: false }
);
const SellAssistant = dynamic(
  () => import("./SellAssistant").then((module) => module.SellAssistant),
  { ssr: false }
);

type PhotoItem = {
  id: string;
  file: File;
  previewUrl: string;
  isCover: boolean;
  processingStatus: "processing" | "ready" | "failed";
  uploadStatus: "idle" | "uploading" | "ready" | "failed";
  sanitizationStatus: "idle" | "processing" | "ready" | "failed";
  blurredRegionCount: number | null;
  statusText: string;
  error?: string | null;
  prepared?: PreparedImageSet | null;
};

type ExistingMedia = {
  id: string;
  url: string;
  thumb_url?: string | null;
  card_url?: string | null;
  large_url?: string | null;
  original_url?: string | null;
  is_cover: boolean;
  sort_order: number;
};

type ActiveCreateDraft = { listingId: string; vehicleProfileId: string };

type VehicleMarketplaceV2Fields = {
  rentalPricePerDay: string;
  rentalPricePerMonth: string;
  minimumRentalDays: string;
  securityDepositAmount: string;
  withDriverOrOperator: boolean;
  truckBodyType: string;
  busType: string;
  trailerType: string;
  machineryType: string;
  payloadCapacityKg: string;
  grossWeightKg: string;
  axleCount: string;
  seatCount: string;
  operatingHours: string;
};

const initialV2Fields: VehicleMarketplaceV2Fields = {
  rentalPricePerDay: "", rentalPricePerMonth: "", minimumRentalDays: "", securityDepositAmount: "", withDriverOrOperator: false,
  truckBodyType: "", busType: "", trailerType: "", machineryType: "", payloadCapacityKg: "", grossWeightKg: "", axleCount: "", seatCount: "", operatingHours: ""
};

export type SerializableSellCopy = Omit<SellCopy, "photosUploading" | "photoProtected" | "photoCount"> & {
  photosUploadingTemplate: string;
  photoProtectedOne: string;
  photoProtectedMany: string;
  photoCountTemplate: string;
};

function hydrateSellCopy(copy: SerializableSellCopy): SellCopy {
  const { photosUploadingTemplate, photoProtectedOne, photoProtectedMany, photoCountTemplate, ...staticCopy } = copy;
  return {
    ...staticCopy,
    photosUploading: (current, total) => photosUploadingTemplate.replace("{current}", String(current)).replace("{total}", String(total)),
    photoProtected: (count) => count > 1 ? photoProtectedMany : photoProtectedOne,
    photoCount: (count, max) => photoCountTemplate.replace("{count}", String(count)).replace("{max}", String(max))
  };
}

function isSellCatalogOther(item: Make | Model): boolean {
  return ("make_slug" in item && item.make_slug === "diger") || ("model_slug" in item && item.model_slug === "diger");
}

function getSellCatalogDisplayName(kind: "make" | "model", item: Make | Model, copy: SellCopy): string {
  if (isSellCatalogOther(item)) return copy.catalogOther;
  return kind === "make" ? (item as Make).make_name ?? "" : (item as Model).model_name ?? "";
}

function getVariantUploadStatus(copy: SellCopy, name: PreparedImageVariantName): string {
  return `${copy.variantLabels[name]} ${copy.uploading}`;
}

export type SellWizardMode = "create" | "editRejected";

type WizardState = {
  makeId: string;
  modelId: string;
  year: string;
  city: string;
  condition: string;
  sellerType: string;
  mileageKm: string;
  fuelType: string;
  transmission: string;
  bodyType: string;
  driveType: string;
  color: string;
  engineVolumeL: string;
  damageState: string;
  ownerCount: string;
  priceAmount: string;
  currency: string;
  priceNegotiable: boolean;
  description: string;
  photos: PhotoItem[];
};

type SellerProfileState = {
  fullName: string;
  displayName: string;
  phone: string;
  city: string;
  sellerType: string;
  language: string;
  country: string;
  timezone: string;
};
type SellerContact = { contact_id: string; masked_phone: string; is_active: boolean; is_current_account_phone: boolean };

type PersistedWizardState = Omit<WizardState, "photos">;
type EditableField = Exclude<keyof WizardState, "photos" | "sellerType">;
type OriginalEditSnapshot = Record<EditableField, string | boolean | null>;

type QualityItem = {
  label: string;
  complete: boolean;
};

const maxPhotos = 15;
const maxFileSize = 10 * 1024 * 1024;
const allowedMimeTypes = ["image/jpeg", "image/png", "image/webp"];
const fallbackCityOptions = [...getPreferredCityNames()];
const defaultCity = fallbackCityOptions[0] ?? "";

const initialState: WizardState = {
  makeId: "",
  modelId: "",
  year: "",
  city: defaultCity,
  condition: "used",
  sellerType: "private",
  mileageKm: "",
  fuelType: "gasoline",
  transmission: "automatic",
  bodyType: "",
  driveType: "",
  color: "",
  engineVolumeL: "",
  damageState: "unknown",
  ownerCount: "",
  priceAmount: "",
  currency: CURRENT_MARKET.currencyCode,
  priceNegotiable: true,
  description: "",
  photos: []
};

const fuelOptions = ["gasoline", "diesel", "hybrid", "electric", "lpg", "other"];
const transmissionOptions = ["automatic", "manual", "semi_automatic"];
const bodyTypeOptions = ["sedan", "hatchback", "suv", "coupe", "wagon", "pickup", "minivan", "commercial", "other"];
const driveTypeOptions = ["front", "rear", "4x4", "awd"];
const damageOptions = ["unknown", "none", "painted", "replaced", "heavy_damage"];
const colorOptions = ["", "white", "black", "gray", "blue", "red", "silver"];

export type SellWizardProps = {
  mode: SellWizardMode;
  editListingId: string | null;
  locale: Locale;
  copy: SerializableSellCopy;
  makes: Make[];
  models: Model[];
  cities?: City[];
  listings: HomeListing[];
};

export function SellWizard({
  mode,
  editListingId,
  locale,
  copy: serializedCopy,
  makes,
  models,
  cities,
  listings
}: SellWizardProps) {
  const copy = hydrateSellCopy(serializedCopy);
  const steps = copy.steps;
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [step, setStep] = useState(1);
  const [state, setState] = useState(initialState);
  const [vehicleCategory, setVehicleCategory] = useState<VehicleCategory>("passenger_car");
  const [listingPurpose, setListingPurpose] = useState<ListingPurpose>("sale");
  const [v2Fields, setV2Fields] = useState<VehicleMarketplaceV2Fields>(initialV2Fields);
  const [isV2Edit, setIsV2Edit] = useState(false);
  const [persistedCityId, setPersistedCityId] = useState<string | null>(null);
  const [profile, setProfile] = useState<SellerProfileState | null>(null);
  const [sellerContacts, setSellerContacts] = useState<SellerContact[]>([]);
  const [sellerContactId, setSellerContactId] = useState("");
  const [persistedSellerContactPhoneId, setPersistedSellerContactPhoneId] = useState<string | null>(null);
  const [selectedSellerContactPhoneId, setSelectedSellerContactPhoneId] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [publishStatus, setPublishStatus] = useState<string | null>(null);
  const [publishedListingId, setPublishedListingId] = useState<string | null>(null);
  const [modelsForMake, setModelsForMake] = useState<Model[]>(models);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [existingMedia, setExistingMedia] = useState<ExistingMedia[]>([]);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | null>(null);
  const [expectedVehicleUpdatedAt, setExpectedVehicleUpdatedAt] = useState<string | null>(null);
  const [originalEditSnapshot, setOriginalEditSnapshot] = useState<OriginalEditSnapshot | null>(null);
  const [dirtyEditFields, setDirtyEditFields] = useState<Set<EditableField>>(() => new Set());
  const [editSaved, setEditSaved] = useState<"rejected" | "pending_review" | null>(null);
  const [existingTitle, setExistingTitle] = useState("");
  const [existingTitleGenerated, setExistingTitleGenerated] = useState(true);
  const [existingQualityScore, setExistingQualityScore] = useState<number | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [loadedRouteKey, setLoadedRouteKey] = useState<string | null>(null);
  const [loadedEditListingId, setLoadedEditListingId] = useState<string | null>(null);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);
  const [createDraftBaseline, setCreateDraftBaseline] = useState<string | null>(null);
  const routeRequestGuard = useRef(new LatestRequestGuard());
  const submissionRequestGuard = useRef(new LatestRequestGuard());
  const profileRequestGuard = useRef(new LatestRequestGuard());
  const modelRequestGuard = useRef(new LatestRequestGuard());
  const photoRequestGuards = useRef(new Map<string, LatestRequestGuard>());
  const activeCreateDraft = useRef<ActiveCreateDraft | null>(null);
  const mounted = useRef(false);
  const renderedRouteKey = useRef<string | null>(null);
  const renderedModelRequestContextKey = useRef<string | null>(null);
  const routeKey = mode === "editRejected" ? `edit:${editListingId ?? "invalid"}` : "create";
  if (renderedRouteKey.current !== routeKey) {
    renderedRouteKey.current = routeKey;
    routeRequestGuard.current.setTarget(routeKey);
    submissionRequestGuard.current.setTarget(routeKey);
    profileRequestGuard.current.setTarget(routeKey);
  }
  const modelRequestContextKey = `route:${routeKey}:locale:${locale}`;
  if (renderedModelRequestContextKey.current !== modelRequestContextKey) {
    renderedModelRequestContextKey.current = modelRequestContextKey;
    modelRequestGuard.current.setTarget(modelRequestContextKey);
  }
  const sell03 = copy;
  const usesV2Contract = isV2Edit || vehicleCategory !== "passenger_car" || listingPurpose !== "sale";
  const isTrailer = vehicleCategory === "trailer";
  const requiresCatalog = vehicleCategory === "passenger_car";
  const updateV2 = <K extends keyof VehicleMarketplaceV2Fields>(key: K, value: VehicleMarketplaceV2Fields[K]) => setV2Fields((current) => ({ ...current, [key]: value }));

  const loadModelsForMake = useCallback(async (makeId: string) => {
    if (!hasSupabaseEnv()) return;

    const routeToken = routeRequestGuard.current.currentToken();
    const requestToken = modelRequestGuard.current.begin(`make:${makeId}`);
    const isCurrentRequest = () => mounted.current
      && routeRequestGuard.current.isCurrent(routeToken)
      && modelRequestGuard.current.isCurrent(requestToken);
    setModelsLoading(true);
    setModelsError(null);
    const supabase = getSupabaseBrowserClient();
    const { data, error: loadError } = await supabase
      .from("ff_models")
      .select("model_id,make_id,make_name,model_name,model_slug")
      .eq("make_id", makeId)
      .order("model_name", { ascending: true });

    if (!isCurrentRequest()) return;

    if (loadError) {
      logClientError("sell.loadModels", loadError);
      setModelsError(copy.modelsLoadFailure);
      setModelsForMake([]);
    } else {
      setModelsForMake((data ?? []) as Model[]);
    }

    if (isCurrentRequest()) setModelsLoading(false);
  }, [copy.modelsLoadFailure]);

  useEffect(() => {
    const routeGuard = routeRequestGuard.current;
    const submissionGuard = submissionRequestGuard.current;
    const profileGuard = profileRequestGuard.current;
    const modelGuard = modelRequestGuard.current;
    const photoGuards = photoRequestGuards.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      routeGuard.invalidate();
      submissionGuard.invalidate();
      profileGuard.invalidate();
      modelGuard.invalidate();
      photoGuards.forEach((guard) => guard.invalidate());
      photoGuards.clear();
    };
  }, []);

  useEffect(() => {
    const routeRequestToken = routeRequestGuard.current.currentToken();
    let active = true;
    const isCurrentRequest = () => mounted.current
      && active
      && routeRequestGuard.current.isCurrent(routeRequestToken);

    setCheckingAuth(true);
    setLoadedRouteKey(null);
    setLoadedEditListingId(null);
    setStep(1);
    setState(initialState);
    setProfileSaving(false);
    setError(null);
    setSubmitting(false);
    setRulesAccepted(false);
    setPublishStatus(null);
    setPublishedListingId(null);
    setModelsForMake(models);
    setModelsLoading(false);
    setModelsError(null);
    setExistingMedia([]);
    setExpectedUpdatedAt(null);
    setExpectedVehicleUpdatedAt(null);
    setOriginalEditSnapshot(null);
    setDirtyEditFields(new Set());
    setEditSaved(null);
    setExistingTitle("");
    setExistingTitleGenerated(true);
    setExistingQualityScore(null);
    setRejectionReason("");
    setCreateDraftBaseline(null);
    setIsV2Edit(false);
    setPersistedCityId(null);
    setV2Fields(initialV2Fields);

    async function checkAuth() {
      if (!hasSupabaseEnv()) {
        if (!isCurrentRequest()) return;
        setError(copy.missingSupabaseEnv);
        setLoadedRouteKey(routeKey);
        setCheckingAuth(false);
        return;
      }

      const supabase = getSupabaseBrowserClient();
      const { data } = await supabase.auth.getUser();
      if (!isCurrentRequest()) return;
      if (!data.user) {
        const sellReturnPath = mode === "editRejected" && editListingId
          ? `${localizePath("/sell", locale)}?edit=${editListingId}`
          : localizePath("/sell", locale);
        router.replace(`${localizePath("/login", locale)}?next=${encodeURIComponent(sellReturnPath)}`);
        return;
      }

      const { data: isStaff, error: staffError } = await supabase.rpc("is_admin", { uid: data.user.id });
      if (!isCurrentRequest()) return;
      if (staffError || isStaff === true) {
        router.replace(localizePath("/admin", locale));
        return;
      }

      setUserId(data.user.id);
      await supabase.rpc("sync_own_verified_account_phone");
      const { data: contacts } = await supabase.rpc("list_own_kazakhstan_seller_contact_phones");
      if (!isCurrentRequest()) return;
      const activeContacts = (Array.isArray(contacts) ? contacts : []).filter((contact): contact is SellerContact => Boolean(contact && typeof contact === "object" && "contact_id" in contact && (contact as SellerContact).is_active));
      setSellerContacts(activeContacts);
      const initialSellerContactId = activeContacts[0]?.contact_id ?? "";
      setSellerContactId(initialSellerContactId);
      const { data: profileRow } = await supabase.from("profiles").select("*").eq("id", data.user.id).maybeSingle();
      if (!isCurrentRequest()) return;
      const sellerProfile = toSellerProfile(
        (profileRow as Profile | null) ?? null,
        data.user.phone ?? "",
        locale,
        activeContacts[0]?.masked_phone ?? ""
      );
      setProfile(sellerProfile);
      if (mode === "editRejected") {
        if (!editListingId) {
          setError(sell03.listingUnavailable);
          setLoadedRouteKey(routeKey);
          setCheckingAuth(false);
          return;
        }
        const { data: editData, error: editError } = await supabase.rpc("get_own_listing_for_edit", {
          p_listing_id: editListingId
        });
        if (!isCurrentRequest()) return;
        if (editError || !editData) {
          setError(sell03.listingUnavailable);
          setLoadedRouteKey(routeKey);
          setCheckingAuth(false);
          return;
        }
        const edit = editData as {
          listing: Record<string, unknown>;
          vehicle: Record<string, unknown>;
          details?: Record<string, unknown>;
          media: ExistingMedia[];
        };
        const listing = edit.listing;
        const vehicle = edit.vehicle;
        const details = (edit.details && typeof edit.details === "object" ? edit.details : {}) as Record<string, unknown>;
        const loadedCategory = vehicleCategories.includes(listing.vehicle_category as VehicleCategory)
          ? listing.vehicle_category as VehicleCategory : "passenger_car";
        const loadedPurpose = listingPurposes.includes(listing.listing_purpose as ListingPurpose)
          ? listing.listing_purpose as ListingPurpose : "sale";
        const isV2 = listing.v2_edit === true;
        setIsV2Edit(isV2);
        setVehicleCategory(loadedCategory);
        setListingPurpose(loadedPurpose);
        setPersistedCityId(typeof listing.city_id === "string" ? listing.city_id : null);
        setV2Fields({
          rentalPricePerDay: String(listing.rental_price_per_day ?? ""),
          rentalPricePerMonth: String(listing.rental_price_per_month ?? ""),
          minimumRentalDays: String(listing.minimum_rental_days ?? ""),
          securityDepositAmount: String(listing.security_deposit_amount ?? ""),
          withDriverOrOperator: Boolean(listing.with_driver_or_operator),
          truckBodyType: String(details.truck_body_type ?? ""),
          busType: String(details.bus_type ?? ""),
          trailerType: String(details.trailer_type ?? ""),
          machineryType: String(details.machinery_type ?? ""),
          payloadCapacityKg: String(details.payload_capacity_kg ?? ""),
          grossWeightKg: String(details.gross_weight_kg ?? ""),
          axleCount: String(details.axle_count ?? ""),
          seatCount: String(details.seat_count ?? ""),
          operatingHours: String(details.operating_hours ?? "")
        });
        const selectedContact = typeof listing.seller_contact_phone_id === "string" ? listing.seller_contact_phone_id : null;
        setPersistedSellerContactPhoneId(selectedContact);
        setSelectedSellerContactPhoneId(selectedContact ?? "");
        setExistingTitle(String(listing.title ?? ""));
        setExistingTitleGenerated(Boolean(listing.title_generated));
        setExistingQualityScore(typeof listing.quality_score === "number" ? listing.quality_score : null);
        setRejectionReason(String(listing.rejection_reason ?? listing.moderation_note ?? ""));
        const loadedState: WizardState = {
          makeId: String(vehicle.make_id ?? ""),
          modelId: String(vehicle.model_id ?? ""),
          year: String(vehicle.year ?? ""),
          city: String(listing.city ?? ""),
          condition: String(vehicle.condition ?? "used"),
          sellerType: String(listing.seller_type ?? sellerProfile.sellerType),
          mileageKm: String(vehicle.mileage_km ?? ""),
          fuelType: String(vehicle.fuel_type ?? "gasoline"),
          transmission: String(vehicle.transmission ?? "automatic"),
          bodyType: String(vehicle.body_type ?? ""),
          driveType: String(vehicle.drive_type ?? ""),
          color: String(vehicle.color ?? ""),
          engineVolumeL: vehicle.fuel_type === "electric" || vehicle.engine_volume_l == null ? "" : String(vehicle.engine_volume_l),
          damageState: String(vehicle.damage_state ?? "unknown"),
          ownerCount: vehicle.owner_count == null ? "" : String(vehicle.owner_count),
          priceAmount: String(listing.price_amount ?? ""),
          currency: String(listing.currency ?? CURRENT_MARKET.currencyCode).trim(),
          priceNegotiable: Boolean(listing.price_negotiable),
          description: String(listing.description ?? ""),
          photos: []
        };
        setState(loadedState);
        setOriginalEditSnapshot({
          makeId: String(vehicle.make_id ?? ""),
          modelId: String(vehicle.model_id ?? ""),
          year: String(vehicle.year ?? ""),
          city: listing.city == null ? null : String(listing.city),
          condition: vehicle.condition == null ? null : String(vehicle.condition),
          mileageKm: String(vehicle.mileage_km ?? ""),
          fuelType: vehicle.fuel_type == null ? null : String(vehicle.fuel_type),
          transmission: vehicle.transmission == null ? null : String(vehicle.transmission),
          bodyType: vehicle.body_type == null ? null : String(vehicle.body_type),
          driveType: vehicle.drive_type == null ? null : String(vehicle.drive_type),
          color: vehicle.color == null ? null : String(vehicle.color),
          engineVolumeL: vehicle.engine_volume_l == null ? null : String(vehicle.engine_volume_l),
          damageState: vehicle.damage_state == null ? null : String(vehicle.damage_state),
          ownerCount: vehicle.owner_count == null ? null : String(vehicle.owner_count),
          priceAmount: String(listing.price_amount ?? ""),
          currency: listing.currency == null ? null : String(listing.currency),
          priceNegotiable: Boolean(listing.price_negotiable),
          description: listing.description == null ? null : String(listing.description)
        });
        setDirtyEditFields(new Set());
        setExpectedUpdatedAt(String(listing.updated_at));
        setExpectedVehicleUpdatedAt(String(vehicle.updated_at));
        const existingRows = [...(edit.media ?? [])].sort((a, b) => a.sort_order - b.sort_order);
        const mediaFields = ["url", "original_url", "large_url", "card_url", "thumb_url"] as const;
        const signedMedia = await signImageStorageUrlMap(
          supabase,
          existingRows.flatMap((row) => mediaFields.map((field) => row[field]))
        );
        if (!isCurrentRequest()) return;
        setExistingMedia(existingRows.map((row) => ({
          ...row,
          ...Object.fromEntries(mediaFields.map((field) => [field, signedMedia.get(row[field] ?? "") ?? null]))
        })));
        void loadModelsForMake(String(vehicle.make_id ?? ""));
        setLoadedEditListingId(editListingId);
        setLoadedRouteKey(routeKey);
        setCheckingAuth(false);
        return;
      }
      const savedDraft = readStoredDraft(data.user.id);
      const hydratedState: WizardState = {
        ...initialState,
        ...(savedDraft ?? {}),
        photos: [],
        city: savedDraft?.city || sellerProfile.city || initialState.city,
        sellerType: sellerProfile.sellerType || savedDraft?.sellerType || initialState.sellerType
      };
      setState(hydratedState);
      setCreateDraftBaseline(createListingDraftChangeSnapshot(toListingDraftChangeState(hydratedState, initialSellerContactId)));
      if (savedDraft?.makeId) {
        void loadModelsForMake(savedDraft.makeId);
      }
      setLoadedRouteKey(routeKey);
      setCheckingAuth(false);
    }

    void checkAuth();
    return () => {
      active = false;
    };
  }, [copy.missingSupabaseEnv, editListingId, loadModelsForMake, locale, mode, models, routeKey, router, sell03.listingUnavailable]);

  useEffect(() => {
    if (mode !== "create" || checkingAuth || loadedRouteKey !== routeKey || !userId || publishedListingId) return;
    saveStoredDraft(userId, state);
  }, [checkingAuth, loadedRouteKey, mode, publishedListingId, routeKey, state, userId]);

  const hasUnsavedChanges = mode === "create" && hasMeaningfulListingChanges(
    createDraftBaseline,
    toListingDraftChangeState(state, sellerContactId)
  );

  useEffect(() => {
    if (!userId || publishedListingId || submitting || !hasUnsavedChanges) return;

    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasUnsavedChanges, publishedListingId, submitting, userId]);

  useEffect(() => {
    if (mode !== "create" || !userId || submitting || publishedListingId || !hasUnsavedChanges) return;

    function interceptSameOriginNavigation(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const link = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.href === window.location.href) return;
      event.preventDefault();
      event.stopPropagation();
      setPendingNavigation(url.pathname + url.search + url.hash);
    }

    document.addEventListener("click", interceptSameOriginNavigation, true);
    return () => document.removeEventListener("click", interceptSameOriginNavigation, true);
  }, [hasUnsavedChanges, mode, publishedListingId, submitting, userId]);

  const selectedMake = makes.find((make) => make.make_id === state.makeId);
  const selectedModel = modelsForMake.find((item) => item.model_id === state.modelId);
  const filteredModels = state.makeId ? modelsForMake : [];
  const cityOptions = useMemo(() => {
    const catalogCities = (cities ?? [])
      .map((city) => city.city_name?.trim())
      .filter(Boolean) as string[];

    return catalogCities.length > 0 ? catalogCities : fallbackCityOptions;
  }, [cities]);
  // The database derives Jolmod market identity from the canonical city row.
  // Keep the human-readable selector for the UI, but submit its catalog UUID
  // through the protected draft boundary so the KZ city/KZT trigger can verify it.
  const selectedCityId = (cities ?? []).find((city) => city.city_name?.trim() === state.city)?.city_id ?? persistedCityId;
  const generatedTitle = generateVehicleListingTitle({
    makeName: selectedMake?.make_name,
    modelName: selectedModel?.make_id === state.makeId ? selectedModel.model_name : null,
    year: state.year
  });
  const qualityScore = calculateQualityScore(state);
  const displayTitle = mode === "editRejected"
    ? (existingTitleGenerated ? generatedTitle : existingTitle)
    : generatedTitle;
  const displayQualityScore = mode === "editRejected" ? existingQualityScore : qualityScore;
  const profileValidation = profile ? validateSellerProfile(profile, copy, sellerContacts.length > 0) : copy.profileIncomplete;
  const profileComplete = !profileValidation;
  const qualityItems = getQualityItems(state, profileComplete, copy);
  const usesFallbackCatalogOption = Boolean(
    (selectedMake && isSellCatalogOther(selectedMake))
    || (selectedModel && isSellCatalogOther(selectedModel))
  );
  function update<K extends keyof WizardState>(key: K, value: WizardState[K]) {
    if (mode === "editRejected" && key !== "photos" && key !== "sellerType") {
      setDirtyEditFields((current) => new Set(current).add(key));
      if (key === "fuelType" && value === "electric") {
        setDirtyEditFields((current) => new Set(current).add("engineVolumeL"));
      }
    }
    setState((current) => ({
      ...current,
      [key]: value,
      ...(key === "fuelType" && value === "electric" ? { engineVolumeL: "" } : {})
    }));
  }

  function applyAssistantDraft(draft: AssistedListingDraft) {
    const stringFields = ["year", "mileageKm", "condition", "fuelType", "transmission", "bodyType", "driveType", "color", "engineVolumeL", "damageState", "ownerCount", "priceAmount", "currency", "city", "description"] as const;
    for (const field of stringFields) {
      const value = draft[field];
      if (typeof value === "string" || typeof value === "number") update(field, String(value));
    }
    if (typeof draft.priceNegotiable === "boolean") update("priceNegotiable", draft.priceNegotiable);
  }

  function updateMake(makeId: string) {
    if (mode === "editRejected") {
      setDirtyEditFields((current) => new Set(current).add("makeId").add("modelId"));
    }
    setState((current) => ({ ...current, makeId, modelId: "" }));
    setModelsForMake([]);
    setModelsError(null);
    if (!makeId) {
      modelRequestGuard.current.invalidate();
      setModelsLoading(false);
    }
    if (makeId) {
      void loadModelsForMake(makeId);
    }
  }

  function updateProfile<K extends keyof SellerProfileState>(key: K, value: SellerProfileState[K]) {
    setProfile((current) => current ? { ...current, [key]: value } : current);
    if (key === "city" || key === "sellerType") {
      if (mode === "editRejected" && key === "city") {
        setDirtyEditFields((current) => new Set(current).add("city"));
      }
      setState((current) => ({ ...current, [key === "city" ? "city" : "sellerType"]: value }));
    }
  }

  async function persistProfile(parentIsCurrent: () => boolean = () => true) {
    if (!profile || !userId) return false;
    const validation = validateSellerProfile(profile, copy);
    if (validation) {
      setError(validation);
      return false;
    }
    const routeToken = routeRequestGuard.current.currentToken();
    const requestToken = profileRequestGuard.current.begin(routeKey);
    const isCurrentRequest = () => mounted.current
      && parentIsCurrent()
      && routeRequestGuard.current.isCurrent(routeToken)
      && profileRequestGuard.current.isCurrent(requestToken);

    setProfileSaving(true);
    setError(null);
    const supabase = getSupabaseBrowserClient();
    const [firstName, ...lastNameParts] = profile.fullName.split(" ").filter(Boolean);
    const { error: profileError } = await supabase.from("profiles").update(
      {
        first_name: firstName || null,
        last_name: lastNameParts.join(" ") || null,
        full_name: profile.fullName.trim(),
        display_name: profile.displayName.trim(),
        city: profile.city,
        language: profile.language,
        country: profile.country,
        timezone: profile.timezone,
        onboarding_completed_at: new Date().toISOString()
      }
    ).eq("id", userId);

    if (!isCurrentRequest()) return false;

    if (profileError) {
      logClientError("sell.saveProfile", profileError);
      setError(copy.profileSaveFailure);
      setProfileSaving(false);
      return false;
    } else {
      setState((current) => ({ ...current, city: current.city || profile.city, sellerType: profile.sellerType }));
    }
    setProfileSaving(false);
    return true;
  }

  async function saveProfile() {
    await persistProfile();
  }

  function handlePhotoSelect(files: FileList | null) {
    setError(null);
    if (!files) return;

    const nextFiles = Array.from(files);
    const availableSlots = maxPhotos - state.photos.length;
    if (nextFiles.length > availableSlots) {
      setError(copy.tooManyPhotos);
      return;
    }

    const invalid = nextFiles.find((file) => !allowedMimeTypes.includes(file.type) || file.size > maxFileSize);
    if (invalid) {
      setError(copy.invalidPhoto);
      return;
    }

    const photoItems = nextFiles.map((file) => ({
      id: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      isCover: false,
      processingStatus: "processing" as const,
      uploadStatus: "idle" as const,
      sanitizationStatus: "idle" as const,
      blurredRegionCount: null,
      statusText: copy.optimizingImages,
      error: null,
      prepared: null
    }));
    setState((current) => ({ ...current, photos: [...current.photos, ...photoItems] }));
    photoItems.forEach((photo) => {
      void processPhoto(photo.id, photo.file);
    });
  }

  async function processPhoto(photoId: string, file: File) {
    const routeToken = routeRequestGuard.current.currentToken();
    const photoGuard = photoRequestGuards.current.get(photoId) ?? new LatestRequestGuard();
    photoRequestGuards.current.set(photoId, photoGuard);
    const requestToken = photoGuard.begin(photoId);
    const isCurrentRequest = () => mounted.current
      && routeRequestGuard.current.isCurrent(routeToken)
      && photoGuard.isCurrent(requestToken);
    updatePhoto(photoId, {
      processingStatus: "processing",
      statusText: copy.optimizingImages,
      error: null
    });

    try {
      const prepared = await prepareImageVariants(file);
      if (!isCurrentRequest()) return;
      setState((current) => ({
        ...current,
        photos: current.photos.map((photo) => photo.id === photoId ? {
          ...photo,
          processingStatus: "ready",
          statusText: copy.photoReady,
          prepared,
          isCover: !current.photos.some((candidate) => candidate.isCover)
        } : photo)
      }));
    } catch (processingError) {
      if (!isCurrentRequest()) return;
      logClientError("sell.processPhoto", processingError);
      updatePhoto(photoId, {
        processingStatus: "failed",
        statusText: copy.photoProcessingFailed,
        error: copy.photoProcessingFallback,
        prepared: null
      });
    }
  }

  function retryPhotoProcessing(photo: PhotoItem) {
    void processPhoto(photo.id, photo.file);
  }

  function updatePhoto(photoId: string, patch: Partial<PhotoItem>) {
    setState((current) => ({
      ...current,
      photos: current.photos.map((photo) => (photo.id === photoId ? { ...photo, ...patch } : photo))
    }));
  }

  function removePhoto(photoId: string) {
    photoRequestGuards.current.get(photoId)?.invalidate();
    photoRequestGuards.current.delete(photoId);
    setState((current) => {
      const removed = current.photos.find((photo) => photo.id === photoId);
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      const remaining = current.photos.filter((photo) => photo.id !== photoId);
      if (remaining.length > 0 && !remaining.some((photo) => photo.isCover)) {
        remaining[0] = { ...remaining[0], isCover: true };
      }
      return { ...current, photos: remaining };
    });
  }

  function setCover(photoId: string) {
    setState((current) => ({
      ...current,
      photos: current.photos.map((photo) => ({ ...photo, isCover: photo.id === photoId }))
    }));
  }

  function movePhoto(photoId: string, direction: -1 | 1) {
    setState((current) => {
      const index = current.photos.findIndex((photo) => photo.id === photoId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.photos.length) return current;
      const photos = [...current.photos];
      [photos[index], photos[target]] = [photos[target], photos[index]];
      return { ...current, photos };
    });
  }

  function goNext() {
    if (step === 1) {
      if (!profileComplete) {
        setError(profileValidation);
        return;
      }
      setError(null);
      setStep((current) => Math.min(steps.length, current + 1));
      return;
    }

    const validation = usesV2Contract
      ? validateVehicleMarketplaceV2Step(step, state, vehicleCategory, listingPurpose, v2Fields, sell03)
      : validateStep(step, state, sell03);
    if (validation) {
      setError(validation);
      return;
    }
    setError(null);
    setStep((current) => Math.min(steps.length, current + 1));
  }

  async function saveRejected(sendForReview: boolean) {
    setError(null);
    setEditSaved(null);
    if (
      !mounted.current
      || mode !== "editRejected"
      || !isCurrentEditTarget(editListingId, loadedEditListingId, routeKey, loadedRouteKey)
      || !expectedUpdatedAt
      || !expectedVehicleUpdatedAt
      || !profile
      || !originalEditSnapshot
    ) {
      setError(sell03.listingUnavailable);
      return;
    }
    // An owned draft remains editable while the seller completes the profile.
    // Profile completion is a publication requirement, so enforce it only when
    // this action sends the listing back for review.
    if (sendForReview && !profileComplete) {
      setError(copy.completeProfileBeforePublish);
      return;
    }
    const validation = usesV2Contract
      ? validateVehicleMarketplaceV2ForPublish(state, vehicleCategory, listingPurpose, v2Fields, sell03)
      : validateForPublish(state, sell03);
    if (validation) {
      setError(validation);
      return;
    }
    if (!sellerContactId) { setError(copy.sellerContactRequired); return; }
    const contactChanged = selectedSellerContactPhoneId !== persistedSellerContactPhoneId && selectedSellerContactPhoneId !== "";

    const routeToken = routeRequestGuard.current.currentToken();
    const submissionToken = submissionRequestGuard.current.begin(routeKey);
    const isCurrentSubmission = () => mounted.current
      && routeRequestGuard.current.isCurrent(routeToken)
      && submissionRequestGuard.current.isCurrent(submissionToken)
      && mode === "editRejected"
      && loadedRouteKey === routeKey
      && isCurrentEditTarget(editListingId, loadedEditListingId, routeKey, loadedRouteKey);
    setSubmitting(true);
    setPublishStatus(sell03.saveProgress);
    const supabase = getSupabaseBrowserClient();
    const raw = <K extends EditableField>(key: K, changedValue: OriginalEditSnapshot[K]) =>
      dirtyEditFields.has(key) ? changedValue : originalEditSnapshot[key];
    const submittedSnapshot: OriginalEditSnapshot = {
      makeId: raw("makeId", state.makeId),
      modelId: raw("modelId", state.modelId),
      year: raw("year", state.year),
      mileageKm: raw("mileageKm", state.mileageKm),
      condition: raw("condition", state.condition),
      fuelType: raw("fuelType", state.fuelType),
      transmission: raw("transmission", state.transmission),
      bodyType: raw("bodyType", state.bodyType || null),
      driveType: raw("driveType", state.driveType || null),
      color: raw("color", state.color || null),
      engineVolumeL: state.fuelType === "electric" ? null : raw("engineVolumeL", state.engineVolumeL),
      damageState: raw("damageState", state.damageState || null),
      ownerCount: raw("ownerCount", state.ownerCount || null),
      description: raw("description", state.description),
      priceAmount: raw("priceAmount", state.priceAmount),
      currency: raw("currency", state.currency),
      priceNegotiable: raw("priceNegotiable", state.priceNegotiable),
      city: raw("city", state.city)
    };
    const v2EditPayload = {
      vehicleCategory, listingPurpose,
      expectedListingUpdatedAt: expectedUpdatedAt, expectedVehicleUpdatedAt: expectedVehicleUpdatedAt,
      makeId: state.makeId || null, modelId: state.modelId || null, variantId: null,
      year: Number(state.year), mileageKm: isTrailer ? null : state.mileageKm ? Number(state.mileageKm) : null,
      condition: state.condition, fuelType: isTrailer ? null : state.fuelType || null,
      transmission: isTrailer ? null : state.transmission || null,
      bodyType: state.bodyType || null, driveType: state.driveType || null, color: state.color || null,
      engineVolumeL: isTrailer || !state.engineVolumeL || state.fuelType === "electric" ? null : Number(state.engineVolumeL),
      description: state.description || null, priceAmount: listingPurpose === "sale" ? state.priceAmount : null,
      currency: "KZT", priceNegotiable: state.priceNegotiable, city: state.city, cityId: selectedCityId, districtId: null,
      sellerContactPhoneId: sellerContactId,
      rentalPricePerDay: listingPurpose === "rent" ? v2Fields.rentalPricePerDay : null,
      rentalPricePerMonth: listingPurpose === "rent" ? v2Fields.rentalPricePerMonth || null : null,
      minimumRentalDays: listingPurpose === "rent" && v2Fields.minimumRentalDays ? Number(v2Fields.minimumRentalDays) : null,
      securityDepositAmount: listingPurpose === "rent" ? v2Fields.securityDepositAmount || null : null,
      withDriverOrOperator: listingPurpose === "rent" ? v2Fields.withDriverOrOperator : null,
      truckBodyType: vehicleCategory === "truck" ? v2Fields.truckBodyType || null : null,
      busType: vehicleCategory === "bus" ? v2Fields.busType || null : null,
      trailerType: vehicleCategory === "trailer" ? v2Fields.trailerType || null : null,
      machineryType: vehicleCategory === "special_machinery" ? v2Fields.machineryType || null : null,
      payloadCapacityKg: ["truck", "trailer"].includes(vehicleCategory) && v2Fields.payloadCapacityKg ? Number(v2Fields.payloadCapacityKg) : null,
      grossWeightKg: ["truck", "trailer"].includes(vehicleCategory) && v2Fields.grossWeightKg ? Number(v2Fields.grossWeightKg) : null,
      axleCount: ["truck", "trailer"].includes(vehicleCategory) && v2Fields.axleCount ? Number(v2Fields.axleCount) : null,
      seatCount: vehicleCategory === "bus" && v2Fields.seatCount ? Number(v2Fields.seatCount) : null,
      operatingHours: vehicleCategory === "special_machinery" && v2Fields.operatingHours ? Number(v2Fields.operatingHours) : null
    };
    const legacyEditPayload = {
      expectedListingUpdatedAt: expectedUpdatedAt,
      expectedVehicleUpdatedAt: expectedVehicleUpdatedAt,
      makeId: raw("makeId", state.makeId), modelId: raw("modelId", state.modelId),
      year: Number(raw("year", state.year)), mileageKm: Number(raw("mileageKm", state.mileageKm)),
      condition: raw("condition", state.condition), fuelType: raw("fuelType", state.fuelType),
      transmission: raw("transmission", state.transmission), bodyType: raw("bodyType", state.bodyType || null),
      driveType: raw("driveType", state.driveType || null), color: raw("color", state.color || null),
      engineVolumeL: normalizeEditEngineVolume(state.fuelType, submittedSnapshot.engineVolumeL), damageState: raw("damageState", state.damageState || null),
      ownerCount: (() => { const value = raw("ownerCount", state.ownerCount || null); return value == null ? null : Number(value); })(),
      description: raw("description", state.description), priceAmount: raw("priceAmount", state.priceAmount),
      currency: raw("currency", state.currency), priceNegotiable: raw("priceNegotiable", state.priceNegotiable), city: raw("city", state.city)
    };
    const saveResult = await listingWriteRequest<Record<string, unknown>>(supabase, usesV2Contract ? `/api/listings/v2?listingId=${editListingId}` : `/api/listings/${editListingId}`, "PATCH", usesV2Contract ? v2EditPayload : legacyEditPayload);
    if (!isCurrentSubmission()) return;
    if (saveResult.error || !saveResult.data) {
      logClientError("sell.saveRejected", saveResult.error);
      setError(editErrorMessage(saveResult.error, sell03));
      setSubmitting(false);
      setPublishStatus(null);
      return;
    }

    if (contactChanged) {
      const contactResult = await listingWriteRequest(supabase, `/api/listings/${editListingId}/seller-contact`, "PATCH", {
        sellerContactPhoneId: selectedSellerContactPhoneId
      });
      if (!isCurrentSubmission()) return;
      if (contactResult.error) {
        setError(copy.contactUpdateFailure);
        setSubmitting(false);
        setPublishStatus(null);
        return;
      }
      setPersistedSellerContactPhoneId(selectedSellerContactPhoneId);
    }

    const saved = saveResult.data;
    if (saved && typeof saved === "object") {
      if ("listingUpdatedAt" in saved) setExpectedUpdatedAt(String(saved.listingUpdatedAt));
      if ("vehicleUpdatedAt" in saved) setExpectedVehicleUpdatedAt(String(saved.vehicleUpdatedAt));
      if ("title" in saved) setExistingTitle(String(saved.title));
      if ("titleGenerated" in saved) setExistingTitleGenerated(Boolean(saved.titleGenerated));
    }
    setOriginalEditSnapshot(submittedSnapshot);
    setDirtyEditFields(new Set());
    if (saved && typeof saved === "object" && "moderationStatus" in saved && saved.moderationStatus === "pending_review") {
      setRejectionReason("");
      setEditSaved("pending_review");
    } else if (sendForReview) {
      if (!isCurrentSubmission()) return;
      setPublishStatus(sell03.resubmitProgress);
      let resubmitError: unknown;
      try {
        const resubmitResult = await listingWriteRequest(supabase, `/api/listings/${editListingId}/resubmit`, "POST", {});
        resubmitError = resubmitResult.error;
      } catch (resubmitRequestError) {
        if (!isCurrentSubmission()) return;
        logClientError("sell.resubmitRejected", resubmitRequestError);
        setError(editErrorMessage(null, sell03, true));
        setSubmitting(false);
        setPublishStatus(null);
        return;
      }
      if (!isCurrentSubmission()) return;
      if (resubmitError) {
        logClientError("sell.resubmitRejected", resubmitError);
        setError(editErrorMessage(resubmitError, sell03, true));
        setSubmitting(false);
        setPublishStatus(null);
        return;
      }
      setRejectionReason("");
      setEditSaved("pending_review");
    } else {
      setEditSaved("rejected");
    }
    setSubmitting(false);
    setPublishStatus(null);
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!mounted.current || mode !== "create" || routeKey !== "create" || loadedRouteKey !== routeKey) return;
    setError(null);

    if (!userId) {
      router.replace(`${localizePath("/login", locale)}?next=${encodeURIComponent(localizePath("/sell", locale))}`);
      return;
    }

    if (!profileComplete || !profile) {
      setError(copy.completeProfileBeforePublish);
      return;
    }

    if (!rulesAccepted) {
      setError(copy.acceptRules);
      return;
    }

    const validation = usesV2Contract
      ? validateVehicleMarketplaceV2ForPublish(state, vehicleCategory, listingPurpose, v2Fields, sell03)
      : validateForPublish(state, sell03);
    if (validation) {
      setError(validation);
      return;
    }

    const routeToken = routeRequestGuard.current.currentToken();
    const submissionToken = submissionRequestGuard.current.begin(routeKey);
    const isCurrentPublication = () => mounted.current
      && mode === "create"
      && routeKey === "create"
      && loadedRouteKey === routeKey
      && routeRequestGuard.current.isCurrent(routeToken)
      && submissionRequestGuard.current.isCurrent(submissionToken);
    setSubmitting(true);
    setPublishStatus(copy.checkingSeller);
    const profileSaved = await persistProfile(isCurrentPublication);
    if (!isCurrentPublication()) return;
    if (!profileSaved) {
      setSubmitting(false);
      setPublishStatus(null);
      return;
    }

    let draft = activeCreateDraft.current;
    if (!draft) {
      setPublishStatus(copy.creatingVehicleProfile);
      const createPayload = usesV2Contract ? {
        vehicleCategory, listingPurpose,
        makeId: state.makeId || null, modelId: state.modelId || null, variantId: null,
        year: Number(state.year), mileageKm: isTrailer ? null : state.mileageKm ? Number(state.mileageKm) : null,
        condition: state.condition, fuelType: isTrailer || !state.engineVolumeL ? null : state.fuelType,
        transmission: isTrailer || !state.engineVolumeL ? null : state.transmission,
        bodyType: state.bodyType || null, driveType: state.driveType || null, color: state.color || null,
        engineVolumeL: isTrailer || !state.engineVolumeL || state.fuelType === "electric" ? null : Number(state.engineVolumeL),
        description: state.description || null, priceAmount: listingPurpose === "sale" ? state.priceAmount : null,
        currency: "KZT", priceNegotiable: state.priceNegotiable, city: state.city, cityId: selectedCityId, districtId: null, sellerContactPhoneId: sellerContactId,
        rentalPricePerDay: listingPurpose === "rent" ? v2Fields.rentalPricePerDay : null,
        rentalPricePerMonth: listingPurpose === "rent" ? v2Fields.rentalPricePerMonth || null : null,
        minimumRentalDays: listingPurpose === "rent" && v2Fields.minimumRentalDays ? Number(v2Fields.minimumRentalDays) : null,
        securityDepositAmount: listingPurpose === "rent" ? v2Fields.securityDepositAmount || null : null,
        withDriverOrOperator: listingPurpose === "rent" ? v2Fields.withDriverOrOperator : null,
        truckBodyType: vehicleCategory === "truck" ? v2Fields.truckBodyType || null : null,
        busType: vehicleCategory === "bus" ? v2Fields.busType || null : null,
        trailerType: vehicleCategory === "trailer" ? v2Fields.trailerType || null : null,
        machineryType: vehicleCategory === "special_machinery" ? v2Fields.machineryType || null : null,
        payloadCapacityKg: ["truck", "trailer"].includes(vehicleCategory) && v2Fields.payloadCapacityKg ? Number(v2Fields.payloadCapacityKg) : null,
        grossWeightKg: ["truck", "trailer"].includes(vehicleCategory) && v2Fields.grossWeightKg ? Number(v2Fields.grossWeightKg) : null,
        axleCount: ["truck", "trailer"].includes(vehicleCategory) && v2Fields.axleCount ? Number(v2Fields.axleCount) : null,
        seatCount: vehicleCategory === "bus" && v2Fields.seatCount ? Number(v2Fields.seatCount) : null,
        operatingHours: vehicleCategory === "special_machinery" && v2Fields.operatingHours ? Number(v2Fields.operatingHours) : null
      } : {
        makeId: state.makeId, modelId: state.modelId, variantId: null, year: Number(state.year), mileageKm: Number(state.mileageKm),
        condition: state.condition, fuelType: state.fuelType, transmission: state.transmission, bodyType: state.bodyType || null,
        driveType: state.driveType || null, color: state.color || null,
        engineVolumeL: state.fuelType === "electric" ? null : Number(state.engineVolumeL), damageState: state.damageState || null,
        ownerCount: state.ownerCount ? Number(state.ownerCount) : null, description: state.description, priceAmount: state.priceAmount,
        currency: state.currency, priceNegotiable: state.priceNegotiable, city: state.city, cityId: selectedCityId, districtId: null, sellerContactPhoneId: sellerContactId
      };
      const createResult = await listingWriteRequest<ActiveCreateDraft>(getSupabaseBrowserClient(), usesV2Contract ? "/api/listings/v2" : "/api/listings", "POST", createPayload);
      if (!isCurrentPublication()) return;
      if (createResult.error || !createResult.data) {
        logClientError("sell.createDraft", createResult.error);
        setSubmitting(false);
        setPublishStatus(null);
        setError(copy.draftCreateFailure);
        return;
      }
      draft = createResult.data;
      activeCreateDraft.current = draft;
    }

    const listingId = draft.listingId;
    const supabase = getSupabaseBrowserClient();

    // JLC-1001: upload and sanitize seller photos before moderation submission.
    for (const [sortOrder, photo] of state.photos.entries()) {
      if (!isCurrentPublication()) return;
      updatePhoto(photo.id, {
        uploadStatus: "uploading",
        sanitizationStatus: "processing",
        blurredRegionCount: null,
        statusText: copy.photoProtecting,
        error: null
      });

      let tempPath: string | null = null;
      try {
        const uploaded = await uploadPhotoMedia({
          supabase,
          userId,
          vehicleProfileId: draft.vehicleProfileId,
          photo,
          sortOrder,
          isCurrent: isCurrentPublication,
          copy,
          onStatus: (statusText) => updatePhoto(photo.id, { statusText })
        });
        if (!isCurrentPublication()) return;
        if (!uploaded) return;

        tempPath = uploaded.temp_path;
        updatePhoto(photo.id, {
          sanitizationStatus: "processing",
          statusText: copy.photoProtecting,
          error: null
        });

        const mediaResult = await listingWriteRequest<{ mediaId: string; sortOrder: number; isCover: boolean; blurredRegionCount: number }>(
          supabase,
          `/api/listings/${listingId}/media`,
          "POST",
          {
            mediaId: uploaded.id,
            tempPath: uploaded.temp_path,
            sortOrder: uploaded.sort_order,
            isCover: uploaded.is_cover
          }
        );
        if (!isCurrentPublication()) return;
        if (mediaResult.error || !mediaResult.data) {
          throw mediaResult.error ?? new Error("Sanitized media processing failed.");
        }

        updatePhoto(photo.id, {
          uploadStatus: "ready",
          sanitizationStatus: "ready",
          blurredRegionCount: mediaResult.data.blurredRegionCount,
          statusText: copy.photoProtected(mediaResult.data.blurredRegionCount),
          error: null
        });
        tempPath = null;
      } catch (mediaError) {
        if (!isCurrentPublication()) return;
        if (tempPath) {
          try {
            await supabase.storage.from("listing-media").remove([tempPath]);
          } catch (cleanupError) {
            logClientError("sell.cleanupTemporaryPhoto", cleanupError);
          }
        }
        logClientError("sell.uploadSanitizedPhoto", mediaError);
        const failureMessage = listingWriteFailureMessage(mediaError, copy.photoProcessingFallback);
        updatePhoto(photo.id, {
          uploadStatus: "failed",
          sanitizationStatus: "failed",
          statusText: copy.photoProcessingFailed,
          error: failureMessage
        });
        setSubmitting(false);
        setPublishStatus(null);
        setError(failureMessage);
        return;
      }
    }

    setPublishStatus(copy.submittingForModeration);
    let submitError: unknown;
    try {
      const submitResult = await listingWriteRequest(getSupabaseBrowserClient(), `/api/listings/${listingId}/submit`, "POST", {});
      submitError = submitResult.error;
    } catch (submitRequestError) {
      if (!isCurrentPublication()) return;
      logClientError("sell.submitListing", submitRequestError);
      setSubmitting(false);
      setPublishStatus(null);
      setError(copy.submitFailure);
      return;
    }

    if (!isCurrentPublication()) return;
    if (submitError) {
      logClientError("sell.submitListing", submitError);
      setSubmitting(false);
      setPublishStatus(null);
      setError(listingWriteFailureMessage(submitError, copy.submitFailure));
      return;
    }

    clearStoredDraft(userId);
    activeCreateDraft.current = null;
    state.photos.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
    setSubmitting(false);
    setPublishStatus(null);
    setPublishedListingId(listingId);
    return;
  }

  if (checkingAuth || loadedRouteKey !== routeKey) return <LoadingState label={copy.checkingSession} />;

  if (mode === "editRejected" && !isCurrentEditTarget(editListingId, loadedEditListingId, routeKey, loadedRouteKey)) {
    return <ErrorState message={error || sell03.listingUnavailable} />;
  }

  if (publishedListingId) {
    return (
      <SuccessState
        copy={copy}
        locale={locale}
        onCreateNew={() => {
          setState({
            ...initialState,
            city: profile?.city || initialState.city,
            sellerType: profile?.sellerType || initialState.sellerType
          });
          setRulesAccepted(false);
          setPublishedListingId(null);
          setStep(1);
        }}
      />
    );
  }

  if (mode === "create" && profile && !profileComplete) {
    return (
      <div className="grid gap-5">
        <Panel title={copy.completeProfileTitle}>
          <p className="text-sm leading-6 text-oto-muted">{copy.completeProfileBody}</p>
          <ProfileFields profile={profile} cities={cityOptions} onChange={updateProfile} locale={locale} copy={copy} />
          {error ? <ErrorState message={error} /> : null}
          <Button type="button" onClick={saveProfile} disabled={profileSaving}>
            {profileSaving ? copy.savingButton : copy.continue}
          </Button>
        </Panel>
      </div>
    );
  }

  function continueNavigation(save: boolean) {
    if (!pendingNavigation || !userId) return;
    if (save) saveStoredDraft(userId, state);
    else clearStoredDraft(userId);
    const destination = pendingNavigation;
    setPendingNavigation(null);
    router.push(destination);
  }

  return (
    <>
    <form onSubmit={publish} className="grid gap-5">
      {mode === "editRejected" && rejectionReason ? (
        <section className="rounded-oto border border-red-200 bg-red-50 p-5" aria-live="polite">
          <h2 className="text-base font-black text-red-900">{sell03.rejectionReasonHeading}</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-red-800">{rejectionReason}</p>
        </section>
      ) : null}
      {mode === "create" ? <section className="rounded-oto border border-oto-border bg-white p-4"><h2 className="text-base font-black text-oto-text">{copy.sellerContactTitle}</h2>{sellerContacts.length === 0 ? <><p className="mt-2 text-sm text-oto-muted">{copy.sellerContactMissing}</p><ButtonLink className="mt-3" variant="secondary" href={localizePath("/profile/seller-contacts", locale)}>{copy.sellerContactManage}</ButtonLink></> : <label className="mt-3 grid gap-1 text-sm font-bold text-oto-text">{copy.sellerContactLabel}<Select value={sellerContactId} onChange={(event) => setSellerContactId(event.target.value)}>{sellerContacts.map((contact) => <option key={contact.contact_id} value={contact.contact_id}>{contact.masked_phone}{contact.is_current_account_phone ? ` — ${copy.sellerContactAccount}` : ""}</option>)}</Select></label>}</section> : null}
      {mode === "editRejected" ? <section className="rounded-oto border border-oto-border bg-white p-4"><h2 className="text-base font-black text-oto-text">{copy.listingContactTitle}</h2><p className="mt-2 text-sm text-oto-muted">{copy.listingContactHelp}</p>{sellerContacts.length === 0 ? <><p className="mt-3 text-sm text-oto-muted">{copy.listingContactUnavailable}</p><ButtonLink className="mt-3" variant="secondary" href={localizePath("/profile/seller-contacts", locale)}>{copy.sellerContactManage}</ButtonLink></> : <label className="mt-3 grid gap-1 text-sm font-bold text-oto-text">{copy.listingContactLabel}<Select value={selectedSellerContactPhoneId} onChange={(event) => setSelectedSellerContactPhoneId(event.target.value)}><option value="">{persistedSellerContactPhoneId ? copy.keepCurrentContact : copy.existingContact}</option>{sellerContacts.map((contact) => <option key={contact.contact_id} value={contact.contact_id}>{contact.masked_phone}{contact.is_current_account_phone ? ` — ${copy.sellerContactAccount}` : ""}</option>)}</Select></label>}{!persistedSellerContactPhoneId ? <p className="mt-3 text-sm text-oto-muted">{copy.existingContactHelp}</p> : null}</section> : null}
      <SellAssistant locale={locale} draft={{ year: state.year ? Number(state.year) : undefined, mileageKm: state.mileageKm ? Number(state.mileageKm) : undefined, condition: state.condition || undefined, fuelType: state.fuelType || undefined, transmission: state.transmission || undefined, bodyType: state.bodyType || undefined, driveType: state.driveType || undefined, color: state.color || undefined, engineVolumeL: state.engineVolumeL ? Number(state.engineVolumeL) : undefined, damageState: state.damageState || undefined, ownerCount: state.ownerCount ? Number(state.ownerCount) : undefined, priceAmount: state.priceAmount || undefined, currency: state.currency || undefined, priceNegotiable: state.priceNegotiable, city: state.city || undefined, description: state.description || undefined }} onApply={applyAssistantDraft} />
      <div className="flex gap-2 overflow-x-auto pb-1">
        {steps.map((label, index) => {
          const item = index + 1;
          return (
            <button
              key={item}
              type="button"
              onClick={() => setStep(item)}
              disabled={item > step}
              className={step === item ? "shrink-0 rounded-full bg-oto-blue px-4 py-2 text-sm font-bold text-white" : item < step ? "shrink-0 rounded-full bg-oto-surface px-4 py-2 text-sm font-bold text-oto-text" : "shrink-0 rounded-full bg-oto-surface px-4 py-2 text-sm font-bold text-oto-muted opacity-60"}
            >
              {item}. {label}
            </button>
          );
        })}
      </div>

      {step === 1 && profile ? (
        <Panel title={copy.sellerInformation}>
          <div className="grid gap-3">
            <p className="text-sm leading-6 text-oto-muted">
              {copy.sellerInformationHelp}
            </p>
            <ProfileFields profile={profile} cities={cityOptions} onChange={updateProfile} locale={locale} copy={copy} />
            {profile.sellerType === "dealer" ? (
              <p className="rounded-md bg-oto-surface px-3 py-2 text-xs font-bold leading-5 text-oto-muted">
                {copy.dealerVerificationHelp}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={saveProfile} disabled={profileSaving}>
                {profileSaving ? copy.savingButton : copy.saveInformation}
              </Button>
              <span className="self-center text-xs font-bold text-oto-muted">{copy.finalReviewHelp}</span>
            </div>
          </div>
        </Panel>
      ) : null}

      {step === 2 ? (
        <Panel title={copy.vehicleInformation}>
          <div className="grid gap-3 md:grid-cols-2">
            {mode === "create" ? <>
              <Field label={vehicleMarketplaceV2Copy("vehicleCategory", locale)}>
                <Select value={vehicleCategory} onChange={(event) => setVehicleCategory(event.target.value as VehicleCategory)}>
                  {vehicleCategories.map((category) => <option key={category} value={category}>{vehicleCategoryLabel(category, locale)}</option>)}
                </Select>
              </Field>
              <Field label={vehicleMarketplaceV2Copy("listingPurpose", locale)}>
                <Select value={listingPurpose} onChange={(event) => setListingPurpose(event.target.value as ListingPurpose)}>
                  {listingPurposes.map((purpose) => <option key={purpose} value={purpose}>{listingPurposeLabel(purpose, locale)}</option>)}
                </Select>
              </Field>
            </> : isV2Edit ? <>
              <Field label={vehicleMarketplaceV2Copy("vehicleCategory", locale)}>
                <p className="rounded-md bg-oto-surface px-3 py-2 text-sm font-bold text-oto-text">{vehicleCategoryLabel(vehicleCategory, locale)}</p>
              </Field>
              <Field label={vehicleMarketplaceV2Copy("listingPurpose", locale)}>
                <p className="rounded-md bg-oto-surface px-3 py-2 text-sm font-bold text-oto-text">{listingPurposeLabel(listingPurpose, locale)}</p>
              </Field>
            </> : null}
            <Field label={copy.make}>
              <Select value={state.makeId} onChange={(event) => updateMake(event.target.value)}>
                <option value="">{requiresCatalog ? copy.selectMake : "—"}</option>
                {makes.map((make) => <option key={make.make_id} value={make.make_id}>{getSellCatalogDisplayName("make", make, copy)}</option>)}
              </Select>
            </Field>
            <Field label={copy.model}>
              <Select value={state.modelId} onChange={(event) => update("modelId", event.target.value)} disabled={!state.makeId}>
                <option value="">{modelsLoading ? copy.modelsLoading : requiresCatalog ? copy.selectModel : "—"}</option>
                {filteredModels.map((model) => <option key={model.model_id} value={model.model_id}>{getSellCatalogDisplayName("model", model, copy)}</option>)}
              </Select>
              {modelsError ? <span className="text-xs font-bold text-oto-danger">{modelsError}</span> : null}
            </Field>
            <Field label={copy.year}>
              <Input value={state.year} onChange={(event) => update("year", event.target.value)} placeholder="2021" inputMode="numeric" />
            </Field>
            <Field label={copy.condition}>
              <Select
                value={state.condition}
                onChange={(event) => {
                  const condition = event.target.value;
                  setState((current) => ({
                    ...current,
                    condition,
                    mileageKm: condition === "new" ? "0" : current.condition === "new" && current.mileageKm === "0" ? "" : current.mileageKm
                  }));
                }}
              >
                <option value="used">{conditionLabel("used", locale)}</option>
                <option value="new">{conditionLabel("new", locale)}</option>
              </Select>
            </Field>
          </div>
          {usesFallbackCatalogOption ? (
            <p className="rounded-md bg-oto-surface px-3 py-2 text-sm font-semibold text-oto-muted">
              {copy.missingCatalogHelp}
            </p>
          ) : null}
        </Panel>
      ) : null}

      {step === 3 ? (
        <Panel title={copy.equipmentAndDescription}>
          <div className="grid gap-3 md:grid-cols-2">
            {!isTrailer ? <Field label={copy.mileage}>
              <Input value={state.mileageKm} onChange={(event) => update("mileageKm", event.target.value)} placeholder="45000" inputMode="numeric" disabled={state.condition === "new"} />
            </Field> : null}
            {!isTrailer ? <Field label={copy.fuelType}>
              <Select value={state.fuelType} onChange={(event) => update("fuelType", event.target.value)}>
                {fuelOptions.map((option) => <option key={option} value={option}>{fuelLabel(option, locale)}</option>)}
              </Select>
            </Field> : null}
            {!isTrailer ? <Field label={copy.transmission}>
              <Select value={state.transmission} onChange={(event) => update("transmission", event.target.value)}>
                {transmissionOptions.map((option) => <option key={option} value={option}>{transmissionLabel(option, locale)}</option>)}
              </Select>
            </Field> : null}
            <Field label={copy.bodyType}>
              <Select value={state.bodyType} onChange={(event) => update("bodyType", event.target.value)}>
                <option value="">{copy.selectBodyType}</option>
                {bodyTypeOptions.map((option) => <option key={option} value={option}>{bodyTypeLabel(option, locale)}</option>)}
              </Select>
            </Field>
            <Field label={copy.driveType}>
              <Select value={state.driveType} onChange={(event) => update("driveType", event.target.value)}>
                <option value="">{copy.selectDriveType}</option>
                {driveTypeOptions.map((option) => <option key={option} value={option}>{driveTypeLabel(option, locale)}</option>)}
              </Select>
            </Field>
            <Field label={copy.color}>
              <Select value={state.color} onChange={(event) => update("color", event.target.value)}>
                {colorOptions.map((option) => <option key={option || "empty"} value={option}>{option ? colorLabel(option, locale) : copy.colors.empty}</option>)}
              </Select>
            </Field>
            {!isTrailer && state.fuelType !== "electric" ? (
              <Field label={copy.engineDisplacement}>
                <Input value={state.engineVolumeL} onChange={(event) => update("engineVolumeL", event.target.value)} placeholder="1.6" inputMode="decimal" />
                {error === copy.combustionDisplacement ? <span className="text-xs font-bold text-oto-danger">{error}</span> : null}
              </Field>
            ) : null}
            <Field label={copy.damageState}>
              <Select value={state.damageState} onChange={(event) => update("damageState", event.target.value)}>
                {damageOptions.map((option) => <option key={option} value={option}>{damageStateLabel(option, locale)}</option>)}
              </Select>
            </Field>
            <Field label={copy.ownerCount}>
              <Input value={state.ownerCount} onChange={(event) => update("ownerCount", event.target.value)} placeholder="1" inputMode="numeric" />
            </Field>
            {vehicleCategory === "truck" ? <>
              <Field label={locale === "en" ? "Truck body type" : locale === "kk" ? "Жүк көлігінің шанағы" : locale === "zh-CN" ? "卡车车身类型" : "Тип кузова грузовика"}><Input value={v2Fields.truckBodyType} onChange={(event) => updateV2("truckBodyType", event.target.value)} /></Field>
              <CommercialCapacityFields fields={v2Fields} onChange={updateV2} locale={locale} />
            </> : null}
            {vehicleCategory === "bus" ? <>
              <Field label={locale === "en" ? "Bus type" : locale === "kk" ? "Автобус түрі" : locale === "zh-CN" ? "公交车类型" : "Тип автобуса"}><Select value={v2Fields.busType} onChange={(event) => updateV2("busType", event.target.value)}><option value="">—</option>{busTypes.map((type) => <option value={type} key={type}>{busTypeLabel(type, locale)}</option>)}</Select></Field>
              <Field label={locale === "en" ? "Seat count" : locale === "kk" ? "Орын саны" : locale === "zh-CN" ? "座位数" : "Количество мест"}><Input value={v2Fields.seatCount} onChange={(event) => updateV2("seatCount", event.target.value)} inputMode="numeric" /></Field>
            </> : null}
            {vehicleCategory === "trailer" ? <>
              <Field label={locale === "en" ? "Trailer type" : locale === "kk" ? "Тіркеме түрі" : locale === "zh-CN" ? "拖车类型" : "Тип прицепа"}><Input value={v2Fields.trailerType} onChange={(event) => updateV2("trailerType", event.target.value)} /></Field>
              <CommercialCapacityFields fields={v2Fields} onChange={updateV2} locale={locale} />
            </> : null}
            {vehicleCategory === "special_machinery" ? <>
              <Field label={locale === "en" ? "Machinery type" : locale === "kk" ? "Арнайы техника түрі" : locale === "zh-CN" ? "特种机械类型" : "Тип спецтехники"}><Input value={v2Fields.machineryType} onChange={(event) => updateV2("machineryType", event.target.value)} /></Field>
              <Field label={locale === "en" ? "Operating hours" : locale === "kk" ? "Жұмыс сағаты" : locale === "zh-CN" ? "工作小时" : "Моточасы"}><Input value={v2Fields.operatingHours} onChange={(event) => updateV2("operatingHours", event.target.value)} inputMode="numeric" /></Field>
            </> : null}
          </div>
          <p className="text-xs font-semibold leading-5 text-oto-muted">{copy.damageDisclaimer}</p>
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-oto-muted">{copy.description}</label>
            </div>
            <Textarea
              value={state.description}
              onChange={(event) => update("description", event.target.value)}
              placeholder={copy.descriptionPlaceholder}
            />
            <ListingDescriptionAssistant locale={locale} draft={{ makeId: state.makeId || undefined, modelId: state.modelId || undefined, year: state.year ? Number(state.year) : undefined, mileageKm: state.mileageKm ? Number(state.mileageKm) : undefined, condition: state.condition, fuelType: state.fuelType, transmission: state.transmission, bodyType: state.bodyType || undefined, driveType: state.driveType || undefined, color: state.color || undefined, engineVolumeL: state.engineVolumeL ? Number(state.engineVolumeL) : undefined, damageState: state.damageState || undefined, ownerCount: state.ownerCount ? Number(state.ownerCount) : undefined, priceAmount: state.priceAmount || undefined, currency: state.currency, priceNegotiable: state.priceNegotiable, city: state.city || undefined }} onApply={(description) => update("description", description)} />
            <div className="grid gap-1 text-xs font-semibold text-oto-muted sm:grid-cols-2">
              {copy.descriptionPrompts.map((prompt) => <span key={prompt}>{prompt}</span>)}
            </div>
          </div>
        </Panel>
      ) : null}

      {step === 4 ? (
        <Panel title={copy.photos}>
          {existingMedia.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {existingMedia.map((media) => (
                <div key={media.id} className="overflow-hidden rounded-oto border border-oto-border bg-white">
                  <div className="aspect-[4/3]"><SafeImage src={media.thumb_url || media.card_url || media.url} alt={sell03.existingPhotoAlt} /></div>
                  <p className="p-3 text-xs font-bold text-oto-muted">{media.is_cover ? sell03.existingCoverPhoto : sell03.existingPhoto}</p>
                </div>
              ))}
            </div>
          ) : null}
          {mode === "create" ? <div className="rounded-oto border border-oto-border bg-oto-surface p-4">
            <h3 className="text-sm font-black text-oto-text">{copy.photoGuide}</h3>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {copy.photoChecklist.map((item) => (
                <div key={item} className="rounded-md bg-white px-3 py-2 text-xs font-bold text-oto-muted">{item}</div>
              ))}
            </div>
          </div> : null}
          {mode === "create" ? <label className="grid cursor-pointer gap-2 rounded-oto border border-dashed border-oto-border bg-white p-5 text-center">
            <span className="text-base font-black text-oto-text">{copy.addPhoto}</span>
            <span className="text-sm font-semibold leading-6 text-oto-muted">
              {copy.photoRequirements}
            </span>
            <Input className="mx-auto max-w-md" type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(event) => handlePhotoSelect(event.target.files)} />
          </label> : null}
          {mode === "editRejected" ? (
            <p className="rounded-md bg-oto-surface p-3 text-sm font-semibold text-oto-muted">{sell03.mediaPreserved}</p>
          ) : (
            <p className="text-sm text-oto-muted">{copy.photoCount(state.photos.length, maxPhotos)}</p>
          )}
          {mode === "create" && state.photos.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {state.photos.map((photo) => (
                <div key={photo.id} className="overflow-hidden rounded-oto border border-oto-border bg-white">
                  <div className="aspect-[4/3]">
                    <SafeImage src={photo.previewUrl} alt={copy.listingPhotoAlt} />
                  </div>
                  <div className="grid gap-2 p-3">
                    <span className="text-xs font-bold text-oto-muted">{photo.isCover ? copy.coverPhoto : photo.file.name}</span>
                    <span role="status" aria-live="polite" className={photo.processingStatus === "failed" || photo.uploadStatus === "failed" ? "rounded-full bg-red-50 px-3 py-1 text-xs font-black text-oto-danger" : "rounded-full bg-oto-surface px-3 py-1 text-xs font-black text-oto-muted"}>
                      {photo.statusText}
                    </span>
                    {photo.sanitizationStatus === "ready" && (photo.blurredRegionCount ?? 0) > 0 ? <p role="status" className="text-xs font-semibold leading-5 text-oto-muted">{copy.photoProtected(photo.blurredRegionCount!)}</p> : null}
                    {photo.error ? <span className="text-xs font-semibold leading-5 text-oto-danger">{photo.error}</span> : null}
                    <div className="grid grid-cols-2 gap-2">
                      <Button type="button" variant="secondary" onClick={() => setCover(photo.id)} disabled={photo.isCover || photo.processingStatus !== "ready" || photo.uploadStatus === "uploading" || photo.uploadStatus === "failed"}>{copy.makeCover}</Button>
                      <Button type="button" variant="secondary" onClick={() => movePhoto(photo.id, -1)} disabled={state.photos[0]?.id === photo.id}>{copy.movePhotoEarlier}</Button>
                      <Button type="button" variant="secondary" onClick={() => movePhoto(photo.id, 1)} disabled={state.photos[state.photos.length - 1]?.id === photo.id}>{copy.movePhotoLater}</Button>
                      <Button type="button" variant="ghost" onClick={() => removePhoto(photo.id)}>{copy.remove}</Button>
                      {photo.processingStatus === "failed" ? (
                        <Button type="button" variant="secondary" onClick={() => retryPhotoProcessing(photo)}>{copy.tryAgain}</Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </Panel>
      ) : null}

      {step === 5 ? (
        <Panel title={copy.priceAndLocation}>
          <div className="rounded-oto border border-oto-border bg-oto-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-oto-text">{copy.fillFromPlate}</h3>
                <p className="mt-1 text-sm font-semibold text-oto-muted">{copy.automaticFillSoon}</p>
              </div>
              <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-oto-muted">{copy.comingSoon}</span>
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {listingPurpose === "sale" ? <Field label={copy.price}>
              <Input value={state.priceAmount} onChange={(event) => update("priceAmount", event.target.value)} placeholder="1250000" inputMode="numeric" />
            </Field> : <>
              <Field label={vehicleMarketplaceV2Copy("dailyPriceFrom", locale)}><Input value={v2Fields.rentalPricePerDay} onChange={(event) => updateV2("rentalPricePerDay", event.target.value)} inputMode="numeric" /></Field>
              <Field label={locale === "en" ? "Monthly price (optional)" : locale === "kk" ? "Айлық баға (міндетті емес)" : locale === "zh-CN" ? "每月价格（可选）" : "Цена в месяц (необязательно)"}><Input value={v2Fields.rentalPricePerMonth} onChange={(event) => updateV2("rentalPricePerMonth", event.target.value)} inputMode="numeric" /></Field>
              <Field label={vehicleMarketplaceV2Copy("minimumRentalDays", locale)}><Input value={v2Fields.minimumRentalDays} onChange={(event) => updateV2("minimumRentalDays", event.target.value)} inputMode="numeric" /></Field>
              <Field label={locale === "en" ? "Deposit (seller information)" : locale === "kk" ? "Депозит (сатушы ақпараты)" : locale === "zh-CN" ? "押金（卖家信息）" : "Залог (информация продавца)"}><Input value={v2Fields.securityDepositAmount} onChange={(event) => updateV2("securityDepositAmount", event.target.value)} inputMode="numeric" /></Field>
            </>}
            <Field label={copy.currency}>
              <Select value={state.currency} onChange={(event) => update("currency", event.target.value)}>
                <option value={CURRENT_MARKET.currencyCode}>{CURRENT_MARKET.currencyCode}</option>
              </Select>
            </Field>
            <Field label={copy.city}>
              <Select value={state.city} onChange={(event) => update("city", event.target.value)}>
                <option value="">{copy.selectCity}</option>
                {cityOptions.map((city) => <option key={city} value={city}>{cityLabel(city, locale)}</option>)}
              </Select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm font-semibold text-oto-muted">
            <input type="checkbox" checked={state.priceNegotiable} onChange={(event) => update("priceNegotiable", event.target.checked)} />
            {copy.negotiable}
          </label>
          {listingPurpose === "rent" ? <label className="flex items-center gap-2 text-sm font-semibold text-oto-muted"><input type="checkbox" checked={v2Fields.withDriverOrOperator} onChange={(event) => updateV2("withDriverOrOperator", event.target.checked)} />{vehicleMarketplaceV2Copy("withDriver", locale)}</label> : null}
        </Panel>
      ) : null}

      {step === 6 ? (
        <Panel title={copy.previewAndPublish}>
          <div className="overflow-hidden rounded-oto border border-oto-border bg-white">
            <div className="aspect-[4/3] bg-oto-surface">
              <SafeImage src={(mode === "create" ? state.photos.find((photo) => photo.isCover)?.previewUrl : null) || existingMedia.find((media) => media.is_cover)?.url || existingMedia[0]?.url} alt={displayTitle || copy.listingPreviewAlt} />
            </div>
            <div className="grid gap-3 p-4">
              <h2 className="text-xl font-black text-oto-text" data-title-generated={mode === "editRejected" ? existingTitleGenerated : true}>{displayTitle || copy.listingTitleFallback}</h2>
              <p className="text-2xl font-black text-oto-text">{usesV2Contract ? formatListingPurposePrice({ listing_purpose: listingPurpose, price_amount: state.priceAmount ? Number(state.priceAmount) : null, rental_price_per_day: v2Fields.rentalPricePerDay ? Number(v2Fields.rentalPricePerDay) : null, currency: "KZT" }, locale) : formatPrice(Number(state.priceAmount || 0), state.currency, locale)}</p>
              <p className="text-sm font-semibold text-oto-muted">
                {cityLabel(state.city, locale)} · {formatMileage(Number(state.mileageKm || 0), locale)} · {fuelLabel(state.fuelType, locale)} · {transmissionLabel(state.transmission, locale)} · {sellerTypeLabel(profile?.sellerType ?? state.sellerType, locale)}
              </p>
              <QualityScore score={displayQualityScore ?? 0} items={qualityItems} copy={copy} />
              <p className="text-sm leading-6 text-oto-muted">{state.description || copy.noSellerDescription}</p>
            </div>
          </div>
          {mode === "create" ? <label className="flex items-start gap-3 rounded-oto border border-oto-border bg-oto-surface p-4 text-sm font-semibold leading-6 text-oto-muted">
            <input className="mt-1" type="checkbox" checked={rulesAccepted} onChange={(event) => setRulesAccepted(event.target.checked)} />
            <span>
              {copy.agreementPrefix}{" "}
              <Link href={localizePath("/terms", locale)} className="font-black text-oto-blue">{copy.terms}</Link>
              {" "}{copy.agreementMiddle}{" "}
              <Link href={localizePath("/listing-rules", locale)} className="font-black text-oto-blue">{copy.listingRules}</Link>
              {" "}{copy.agreementSuffix}
            </span>
          </label> : null}
          {editSaved === "rejected" ? <p className="rounded-md bg-emerald-50 p-3 text-sm font-bold text-emerald-700">{sell03.saveSuccess}</p> : null}
          {editSaved === "pending_review" ? <p className="rounded-md bg-emerald-50 p-3 text-sm font-bold text-emerald-700">{sell03.resubmitSuccess}</p> : null}
          {error ? <ErrorState message={error} /> : null}
          {publishStatus ? <p role="status" aria-live="polite" className="rounded-md bg-oto-surface p-3 text-sm font-bold text-oto-muted">{publishStatus}</p> : null}
          {mode === "create" ? (
            <Button type="submit" variant="orange" disabled={submitting}>
              {submitting ? copy.publishing : copy.publish}
            </Button>
          ) : (
            <div className="flex flex-wrap gap-3">
              <Button type="button" variant="secondary" disabled={submitting || editSaved === "pending_review" || !isCurrentEditTarget(editListingId, loadedEditListingId, routeKey, loadedRouteKey)} onClick={() => void saveRejected(false)}>
                {submitting ? sell03.savingButton : sell03.saveButton}
              </Button>
              <Button type="button" variant="orange" disabled={submitting || editSaved === "pending_review" || !isCurrentEditTarget(editListingId, loadedEditListingId, routeKey, loadedRouteKey)} onClick={() => void saveRejected(true)}>
                {submitting ? sell03.resubmittingButton : sell03.resubmitButton}
              </Button>
            </div>
          )}
        </Panel>
      ) : null}

      {error && step !== 6 ? <ErrorState message={error} /> : null}

      <div className="flex justify-between gap-3">
        <Button type="button" variant="secondary" onClick={() => setStep((current) => Math.max(1, current - 1))} disabled={step === 1 || submitting}>{copy.back}</Button>
        {step < steps.length ? (
          <Button type="button" onClick={goNext}>{copy.next}</Button>
        ) : null}
      </div>
    </form>
    <Modal open={Boolean(pendingNavigation)} title={copy.unsavedChangesTitle} onClose={() => setPendingNavigation(null)}>
      <p className="text-sm leading-6 text-oto-muted">{copy.unsavedChangesBody}</p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={() => setPendingNavigation(null)}>{copy.continueEditing}</Button>
        <Button type="button" variant="secondary" onClick={() => continueNavigation(true)}>{copy.saveDraftAndLeave}</Button>
        <Button type="button" variant="orange" onClick={() => continueNavigation(false)}>{copy.discardAndLeave}</Button>
      </div>
    </Modal>
    </>
  );
}

function ProfileFields({
  profile,
  cities,
  onChange,
  locale,
  copy
}: {
  profile: SellerProfileState;
  cities: string[];
  onChange: <K extends keyof SellerProfileState>(key: K, value: SellerProfileState[K]) => void;
  locale: Locale;
  copy: SellCopy;
}) {
  const isDealer = profile.sellerType === "dealer";

  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Field label={copy.sellerType}>
        <Input
          value={sellerTypeLabel(profile.sellerType, locale)}
          readOnly
          aria-readonly="true"
          helperText={copy.sellerTypeVerification}
        />
      </Field>
      <Field label={copy.phone}>
        <Input
          value={profile.phone}
          readOnly
          aria-readonly="true"
          helperText={copy.verifiedPhone}
        />
      </Field>
      <Field label={isDealer ? copy.authorizedPersonName : copy.yourName}>
        <Input value={profile.fullName} onChange={(event) => onChange("fullName", event.target.value)} placeholder={isDealer ? copy.authorizedPersonName : copy.yourName} />
      </Field>
      <Field label={isDealer ? copy.dealerName : copy.displayName}>
        <Input value={profile.displayName} onChange={(event) => onChange("displayName", event.target.value)} placeholder={isDealer ? copy.dealerName : copy.displayName} />
      </Field>
      <Field label={copy.city}>
        <Select value={profile.city} onChange={(event) => onChange("city", event.target.value)}>
          <option value="">{copy.selectCity}</option>
          {cities.map((city) => <option key={city} value={city}>{cityLabel(city, locale)}</option>)}
        </Select>
      </Field>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1">
      <span className="text-xs font-bold text-oto-muted">{label}</span>
      {children}
    </label>
  );
}

function CommercialCapacityFields({ fields, onChange, locale }: { fields: VehicleMarketplaceV2Fields; onChange: <K extends keyof VehicleMarketplaceV2Fields>(key: K, value: VehicleMarketplaceV2Fields[K]) => void; locale: Locale }) {
  const labels = locale === "en"
    ? { payload: "Payload capacity, kg", gross: "Gross weight, kg", axles: "Axle count" }
    : locale === "kk"
      ? { payload: "Жүк көтергіштігі, кг", gross: "Толық салмағы, кг", axles: "Ось саны" }
      : locale === "zh-CN"
        ? { payload: "载重能力，公斤", gross: "总重量，公斤", axles: "车轴数量" }
        : { payload: "Грузоподъёмность, кг", gross: "Полная масса, кг", axles: "Количество осей" };
  return <>
    <Field label={labels.payload}><Input value={fields.payloadCapacityKg} onChange={(event) => onChange("payloadCapacityKg", event.target.value)} inputMode="numeric" /></Field>
    <Field label={labels.gross}><Input value={fields.grossWeightKg} onChange={(event) => onChange("grossWeightKg", event.target.value)} inputMode="numeric" /></Field>
    <Field label={labels.axles}><Input value={fields.axleCount} onChange={(event) => onChange("axleCount", event.target.value)} inputMode="numeric" /></Field>
  </>;
}

function busTypeLabel(type: string, locale: Locale) {
  const labels = {
    minibus: { ru: "Микроавтобус", kk: "Шағын автобус", en: "Minibus", "zh-CN": "小型巴士" },
    city: { ru: "Городской", kk: "Қалалық", en: "City", "zh-CN": "城市公交" },
    intercity: { ru: "Междугородний", kk: "Қалааралық", en: "Intercity", "zh-CN": "城际" },
    tourist: { ru: "Туристический", kk: "Туристік", en: "Tourist", "zh-CN": "旅游巴士" },
    other: { ru: "Другое", kk: "Басқа", en: "Other", "zh-CN": "其他" }
  } as const;
  const language = locale === "kk" || locale === "en" || locale === "zh-CN" ? locale : "ru";
  return (labels[type as keyof typeof labels] ?? labels.other)[language];
}


function QualityScore({ score, items, copy }: { score: number; items: QualityItem[]; copy: SellCopy }) {
  return (
    <div className="rounded-oto bg-oto-surface p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-black text-oto-text">{copy.quality}: {score}%</p>
        <span className="text-xs font-bold text-oto-muted">{score >= 80 ? copy.qualityVeryGood : score >= 55 ? copy.qualityGood : copy.qualityIncomplete}</span>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-white">
        <div className="h-full rounded-full bg-oto-blue" style={{ width: `${score}%` }} />
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {items.map((item) => (
          <span key={item.label} className={item.complete ? "rounded-md bg-white px-3 py-2 text-xs font-bold text-oto-success" : "rounded-md bg-white px-3 py-2 text-xs font-bold text-oto-muted"}>
            {item.complete ? copy.complete : copy.incomplete} · {item.label}
          </span>
        ))}
      </div>
      <p className="mt-3 text-sm leading-6 text-oto-muted">
        {copy.qualityDisclaimer}
      </p>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 rounded-oto border border-oto-border bg-white p-5 shadow-soft">
      <h2 className="text-xl font-black text-oto-text">{title}</h2>
      {children}
    </section>
  );
}

function SuccessState({ onCreateNew, copy, locale }: { onCreateNew: () => void; copy: SellCopy; locale: Locale }) {
  return (
    <Panel title={copy.successTitle}>
      <p className="text-sm leading-6 text-oto-muted">
        {copy.successBody}
      </p>
      <div className="grid gap-3 rounded-oto border border-oto-border bg-oto-surface p-4 sm:grid-cols-2">
        <ButtonLink href={localizePath("/my-listings", locale)}>{copy.viewListing}</ButtonLink>
        <ButtonLink href={localizePath("/my-listings", locale)} variant="secondary">{copy.myListings}</ButtonLink>
        <ButtonLink href={localizePath("/", locale)} variant="secondary">{copy.backHome}</ButtonLink>
        <Button type="button" variant="orange" onClick={onCreateNew}>{copy.createNew}</Button>
      </div>
    </Panel>
  );
}

function toSellerProfile(profile: Profile | null, authPhone: string, locale: string, verifiedContactPhone = ""): SellerProfileState {
  const fullName = profile?.full_name?.trim() || [profile?.first_name, profile?.last_name].filter(Boolean).join(" ").trim();
  const phone = profile?.phone?.trim() || normalizeStoredAuthPhoneToE164(authPhone) || "";

  return {
    fullName,
    displayName: profile?.display_name?.trim() || fullName || phone,
    phone: phone || verifiedContactPhone,
    city: profile?.city ?? "",
    sellerType: profile?.seller_type ?? "private",
    language: profile?.language ?? locale,
    country: profile?.country ?? CURRENT_MARKET.countryCode,
    timezone: profile?.timezone ?? CURRENT_MARKET.defaultTimeZone
  };
}

function calculateQualityScore(state: WizardState) {
  // Photos are optional: reserve their former weight so an otherwise complete
  // listing with zero media is not scored as incomplete.
  let score = 30;
  if (state.description.trim().length >= 100) score += 20;
  if (Number(state.priceAmount) > 0) score += 15;
  if (state.city) score += 10;
  if (state.makeId && state.modelId && state.year) score += 15;
  if ([state.mileageKm, state.fuelType, state.transmission, state.bodyType, state.driveType, state.color, state.damageState].filter(Boolean).length >= 5) score += 10;
  return Math.min(score, 100);
}

function getQualityItems(state: WizardState, profileComplete: boolean, copy: SellCopy): QualityItem[] {
  return [
    { label: copy.qualityItems[0], complete: profileComplete },
    { label: copy.qualityItems[1], complete: Boolean(state.makeId && state.modelId && state.year && validYear(state.year)) },
    { label: copy.qualityItems[2], complete: Number(state.priceAmount) > 0 },
    { label: copy.qualityItems[3], complete: Boolean(state.city) },
    { label: copy.qualityItems[4], complete: state.description.trim().length >= 60 },
    { label: copy.qualityItems[5], complete: true },
    { label: copy.qualityItems[6], complete: true },
    { label: copy.qualityItems[7], complete: Boolean(state.damageState && state.damageState !== "unknown") }
  ];
}

function validateSellerProfile(profile: SellerProfileState, copy: SellCopy, hasVerifiedSellerContact = false) {
  if (!profile.sellerType) return copy.selectSellerType;
  if (!profile.phone.trim() && !hasVerifiedSellerContact) return copy.missingPhone;
  if (!profile.city) return copy.requiredCity;
  if (!profile.fullName.trim()) return profile.sellerType === "dealer" ? copy.enterAuthorizedPerson : copy.enterYourName;
  if (!profile.displayName.trim()) return profile.sellerType === "dealer" ? copy.enterDealerName : copy.enterDisplayName;
  return null;
}

function validateStep(step: number, state: WizardState, copy: SellCopy) {
  if (step === 2) {
    if (!state.makeId || !state.modelId || !state.year) return copy.requiredVehicleIdentity;
    if (!validYear(state.year)) return copy.invalidYear;
  }
  if (step === 3) {
    if (state.condition === "used" && (!state.mileageKm || Number(state.mileageKm) <= 0)) return copy.usedMileageRequired;
    if (state.condition === "new" && state.mileageKm !== "0") return copy.invalidMileage;
    if (state.mileageKm && Number(state.mileageKm) < 0) return copy.invalidMileage;
    if (state.fuelType !== "electric" && (!state.engineVolumeL || !Number.isFinite(Number(state.engineVolumeL)) || Number(state.engineVolumeL) <= 0)) {
      return copy.combustionDisplacement;
    }
    if (state.fuelType === "electric" && state.engineVolumeL) {
      return copy.electricDisplacement;
    }
  }
  if (step === 5) {
    if (Number(state.priceAmount) <= 0) return copy.invalidPrice;
    if (!state.city) return copy.requiredCity;
  }
  return null;
}

function validateForPublish(state: WizardState, copy: SellCopy) {
  const unsignedInteger = /^(0|[1-9][0-9]*)$/;
  const priceValid = /^[1-9][0-9]*$/.test(state.priceAmount)
    && BigInt(state.priceAmount) <= 9223372036854775807n;
  const mileageValid = unsignedInteger.test(state.mileageKm)
    && BigInt(state.mileageKm) <= 2147483647n;
  const ownerCountValid = state.ownerCount === ""
    || (/^[1-9][0-9]*$/.test(state.ownerCount) && BigInt(state.ownerCount) <= 32767n);
  const engineValid = state.fuelType === "electric"
    ? state.engineVolumeL === ""
    : /^(?:[0-9]{1,3})(?:\.[0-9])?$/.test(state.engineVolumeL)
      && Number(state.engineVolumeL) > 0
      && Number(state.engineVolumeL) <= 999.9;
  if (!validYear(state.year) || !mileageValid || !priceValid || !ownerCountValid || !engineValid) {
    return copy.invalidVehicleFields;
  }
  return validateStep(2, state, copy) || validateStep(3, state, copy) || validateStep(5, state, copy);
}

function validateVehicleMarketplaceV2Step(step: number, state: WizardState, category: VehicleCategory, purpose: ListingPurpose, fields: VehicleMarketplaceV2Fields, copy: SellCopy) {
  if (step === 2) {
    if (!state.year || !validYear(state.year)) return copy.invalidYear;
    if (category === "passenger_car" && (!state.makeId || !state.modelId)) return copy.requiredVehicleIdentity;
  }
  if (step === 3) {
    if (category !== "trailer" && state.mileageKm && (!/^\d+$/.test(state.mileageKm) || Number(state.mileageKm) < 0)) return copy.invalidMileage;
    if (category === "passenger_car" && state.condition === "used" && Number(state.mileageKm) <= 0) return copy.usedMileageRequired;
    if (category === "passenger_car" && state.condition === "new" && state.mileageKm !== "0") return copy.invalidMileage;
    if (state.engineVolumeL && (!/^(?:[0-9]{1,3})(?:\.[0-9])?$/.test(state.engineVolumeL) || Number(state.engineVolumeL) <= 0 || Number(state.engineVolumeL) > 999.9)) return copy.invalidVehicleFields;
  }
  if (step === 5) {
    if (purpose === "sale" ? Number(state.priceAmount) <= 0 : Number(fields.rentalPricePerDay) <= 0) return copy.invalidPrice;
    if (fields.minimumRentalDays && (!/^\d+$/.test(fields.minimumRentalDays) || Number(fields.minimumRentalDays) <= 0)) return copy.invalidVehicleFields;
    if (!state.city) return copy.requiredCity;
  }
  return null;
}

function validateVehicleMarketplaceV2ForPublish(state: WizardState, category: VehicleCategory, purpose: ListingPurpose, fields: VehicleMarketplaceV2Fields, copy: SellCopy) {
  const positiveOrEmpty = (value: string) => value === "" || (/^[1-9][0-9]*$/.test(value) && BigInt(value) <= 9223372036854775807n);
  const smallPositiveOrEmpty = (value: string, maximum: number) => value === "" || (/^[1-9][0-9]*$/.test(value) && Number(value) <= maximum);
  if (!positiveOrEmpty(purpose === "sale" ? state.priceAmount : fields.rentalPricePerDay)
    || !positiveOrEmpty(fields.rentalPricePerMonth)
    || !(fields.securityDepositAmount === "" || (/^(0|[1-9][0-9]*)$/.test(fields.securityDepositAmount) && BigInt(fields.securityDepositAmount) <= 9223372036854775807n))
    || !smallPositiveOrEmpty(fields.payloadCapacityKg, 2147483647)
    || !smallPositiveOrEmpty(fields.grossWeightKg, 2147483647)
    || !smallPositiveOrEmpty(fields.axleCount, 16)
    || !smallPositiveOrEmpty(fields.seatCount, 200)
    || !(fields.operatingHours === "" || (/^\d+$/.test(fields.operatingHours) && Number(fields.operatingHours) <= 2147483647))) return copy.invalidVehicleFields;
  return validateVehicleMarketplaceV2Step(2, state, category, purpose, fields, copy)
    || validateVehicleMarketplaceV2Step(3, state, category, purpose, fields, copy)
    || validateVehicleMarketplaceV2Step(5, state, category, purpose, fields, copy);
}

function editErrorMessage(error: unknown, sell03: SellCopy, resubmit = false) {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "OT409") return sell03.staleConflict;
  if (code === "OT422") return sell03.invalidVehicleFields;
  if (code === "OT401") return sell03.authenticationRequired;
  return resubmit ? sell03.resubmitFailure : sell03.listingUnavailable;
}

function validYear(value: string) {
  if (!/^[0-9]{4}$/.test(value)) return false;
  const year = Number(value);
  const maxYear = new Date().getFullYear() + 1;
  return Number.isInteger(year) && year >= 1900 && year <= maxYear;
}

async function uploadPhotoMedia({
  supabase,
  userId,
  vehicleProfileId: _vehicleProfileId,
  photo,
  sortOrder,
  isCurrent,
  copy,
  onStatus
}: {
  supabase: ReturnType<typeof getSupabaseBrowserClient>;
  userId: string;
  vehicleProfileId: string;
  photo: PhotoItem;
  sortOrder: number;
  isCurrent: () => boolean;
  copy: SellCopy;
  onStatus: (statusText: string) => void;
}) {
  const mediaId = crypto.randomUUID();
  if (!isCurrent()) return null;
  const mimeType = photo.file.type;
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType) || photo.file.size <= 0 || photo.file.size > 10 * 1024 * 1024) throw new Error("Invalid temporary photo");
  onStatus(copy.photosUploadingShort);
  const fileName = `${photo.file.name.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80) || "image"}`;
  const tempPath = `temp/${userId}/${mediaId}/${fileName}`;
  const { error } = await supabase.storage.from("listing-media").upload(tempPath, photo.file, { cacheControl: "0", upsert: false, contentType: mimeType });
  if (!isCurrent()) return null;
  if (error) throw error;

  return {
    id: mediaId,
    temp_path: tempPath,
    sort_order: sortOrder,
    is_cover: photo.isCover,
  };
}

type ListingWriteRequestError = { code?: string; message: string; status?: number };

function listingWriteFailureMessage(error: unknown, fallback: string) {
  if (!error || typeof error !== "object" || !("message" in error) || typeof error.message !== "string") return fallback;
  const message = error.message.trim();
  return message && message !== "Listing write failed." && message !== "Listing write returned no data." && message !== "Sanitized media processing failed."
    ? message
    : fallback;
}

async function listingWriteRequest<T>(
  supabase: ReturnType<typeof getSupabaseBrowserClient>,
  path: string,
  method: "POST" | "PATCH",
  body: Record<string, unknown>
): Promise<{ data: T | null; error: ListingWriteRequestError | null }> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (sessionError || !accessToken) return { data: null, error: { code: "OT401", message: "Authentication required.", status: 401 } };

  try {
    const response = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
        ? payload.error : "Listing write failed.";
      const code = response.status === 401 ? "OT401" : response.status === 409 ? "OT409" : response.status === 422 ? "OT422" : undefined;
      return { data: null, error: { code, message, status: response.status } };
    }
    const data = payload && typeof payload === "object" && "data" in payload ? (payload.data as T) : null;
    return data === null ? { data: null, error: { message: "Listing write returned no data.", status: 500 } } : { data, error: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : "Listing write failed." } };
  }
}

function getUploadVariants(photo: PhotoItem) {
  if (photo.prepared) {
    return (["original", "large", "card", "thumb"] as PreparedImageVariantName[]).map((name) => ({
      ...photo.prepared!.variants[name],
      required: name === "original" || name === "large"
    }));
  }

  return [
    {
      name: "original" as const,
      file: photo.file,
      mimeType: photo.file.type,
      sizeBytes: photo.file.size,
      extension: extensionFromMimeType(photo.file.type, photo.file.name),
      width: 0,
      height: 0,
      required: true
    }
  ];
}

function extensionFromMimeType(mimeType: string, fileName: string) {
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpg";
  return fileName.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
}

function toListingDraftChangeState(state: WizardState, sellerContactId: string): ListingDraftChangeState {
  return {
    makeId: state.makeId,
    modelId: state.modelId,
    year: state.year,
    city: state.city,
    condition: state.condition,
    sellerType: state.sellerType,
    mileageKm: state.mileageKm,
    fuelType: state.fuelType,
    transmission: state.transmission,
    bodyType: state.bodyType,
    driveType: state.driveType,
    color: state.color,
    engineVolumeL: state.engineVolumeL,
    damageState: state.damageState,
    ownerCount: state.ownerCount,
    priceAmount: state.priceAmount,
    currency: state.currency,
    priceNegotiable: state.priceNegotiable,
    description: state.description,
    photoCount: state.photos.length,
    sellerContactId
  };
}

function draftStorageKey(userId: string) {
  return `otoyali:sell-draft:${userId}`;
}

function readStoredDraft(userId: string): PersistedWizardState | null {
  try {
    const raw = window.localStorage.getItem(draftStorageKey(userId));
    const draft = raw ? (JSON.parse(raw) as PersistedWizardState) : null;
    return draft?.fuelType === "electric" ? { ...draft, engineVolumeL: "" } : draft;
  } catch {
    return null;
  }
}

function saveStoredDraft(userId: string, state: WizardState) {
  try {
    const draft: PersistedWizardState = {
      makeId: state.makeId,
      modelId: state.modelId,
      year: state.year,
      city: state.city,
      condition: state.condition,
      sellerType: state.sellerType,
      mileageKm: state.mileageKm,
      fuelType: state.fuelType,
      transmission: state.transmission,
      bodyType: state.bodyType,
      driveType: state.driveType,
      color: state.color,
      engineVolumeL: state.engineVolumeL,
      damageState: state.damageState,
      ownerCount: state.ownerCount,
      priceAmount: state.priceAmount,
      currency: state.currency,
      priceNegotiable: state.priceNegotiable,
      description: state.description
    };
    window.localStorage.setItem(draftStorageKey(userId), JSON.stringify(draft));
  } catch {
    // Draft persistence is best-effort and must not block publishing.
  }
}

function clearStoredDraft(userId: string) {
  try {
    window.localStorage.removeItem(draftStorageKey(userId));
  } catch {
    // Best-effort cleanup only.
  }
}

function logClientError(context: string, detail: unknown) {
  if (process.env.NODE_ENV !== "production") {
    console.error(`[${context}]`, detail);
  }
}
