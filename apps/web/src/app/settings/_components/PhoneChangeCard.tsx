"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ErrorState } from "@/components/ui/States";
import { DEFAULT_PHONE_COUNTRY, maskE164Phone, parseAuthPhoneNumber } from "@/lib/auth/phone";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Locale } from "@/i18n/types";
import type { PhoneChangeCopy } from "./settings-copy";

const RESEND_SECONDS = 60;
type Step = "idle" | "edit" | "verify" | "complete";
type PhoneChangeError = "invalid_otp" | "expired_otp" | "resend_too_soon" | "rate_limited" | "no_active_phone_change" | "phone_in_use" | "provider_error" | "verification_failed";

function isStagingHost() {
  if (typeof window === "undefined") return false;
  return /(^|\.)jolcar-staging(?:-|\.)/i.test(window.location.hostname);
}

function classifyPhoneChangeError(reason: unknown, phase: "request" | "verify" | "resend"): PhoneChangeError {
  const text = reason && typeof reason === "object"
    ? ["message", "code", "status"].map((key) => String((reason as Record<string, unknown>)[key] ?? "")).join(" ").toLowerCase()
    : String(reason ?? "").toLowerCase();
  if (text.includes("already registered") || text.includes("already in use") || text.includes("phone exists")) return "phone_in_use";
  if (text.includes("phone change") && (text.includes("not found") || text.includes("missing") || text.includes("no active"))) return "no_active_phone_change";
  if (text.includes("expired")) return "expired_otp";
  if (text.includes("too soon") || text.includes("retry after") || text.includes("wait")) return "resend_too_soon";
  if (text.includes("rate") || text.includes("too many") || text.includes("limit") || text.includes("429")) return "rate_limited";
  if (phase === "verify" && (text.includes("invalid") || text.includes("token") || text.includes("otp") || text.includes("verification"))) return "invalid_otp";
  if (text.includes("provider") || text.includes("sms") || text.includes("twilio")) return "provider_error";
  return "verification_failed";
}

function stagingDiagnostic(event: string, phone: string, otpLength?: number, reason?: unknown, currentPhone?: string | null, confirmed?: boolean | null) {
  if (!isStagingHost()) return;
  const category = reason ? classifyPhoneChangeError(reason, event === "resend_error" ? "resend" : "verify") : null;
  const details = reason as { code?: unknown; status?: unknown } | undefined;
  // Never log an OTP, a session, provider details, or raw Supabase error text.
  console.info("[jolmod-phone-change]", {
    event,
    verificationType: "phone_change",
    targetPhone: maskE164Phone(phone),
    currentAuthPhone: currentPhone ? maskE164Phone(currentPhone) : null,
    otpLength: otpLength ?? null,
    PHONE_CHANGE_CONFIRMED: confirmed ?? null,
    errorCode: category,
    status: typeof details?.status === "number" ? details.status : null,
    message: category,
  });
}

export function PhoneChangeCard({ currentPhone, locale, copy, onPhoneChanged }: { currentPhone: string | null; locale: Locale; copy: PhoneChangeCopy; onPhoneChanged: (phone: string) => void }) {
  const [step, setStep] = useState<Step>("idle");
  const [phone, setPhone] = useState("");
  const [pendingPhone, setPendingPhone] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [refreshPending, setRefreshPending] = useState(false);
  const [resendConfirmed, setResendConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const parsed = useMemo(() => parseAuthPhoneNumber(phone, DEFAULT_PHONE_COUNTRY), [phone]);
  const secondsRemaining = retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;

  useEffect(() => { if (!retryAt || secondsRemaining === 0) return; const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, [retryAt, secondsRemaining]);
  function phoneChangeError(reason: unknown, phase: "request" | "verify" | "resend") {
    const category = classifyPhoneChangeError(reason, phase);
    const message = copy.phoneChangeErrors[category];
    return isStagingHost() ? `${message} (${category})` : message;
  }

  const finishPhoneChange = useCallback((changedPhone: string, waitingForRefresh = false) => {
    onPhoneChanged(changedPhone);
    setPendingPhone(null); setCode(""); setRetryAt(null); setResendConfirmed(false);
    setRefreshPending(waitingForRefresh); setError(null); setSuccess(true); setStep("complete");
  }, [onPhoneChanged]);

  useEffect(() => {
    const { data: listener } = getSupabaseBrowserClient().auth.onAuthStateChange((event, session) => {
      const eventPhone = session?.user.phone ?? null;
      stagingDiagnostic(`auth_event:${event}`, pendingPhone ?? eventPhone ?? "", undefined, undefined, eventPhone, pendingPhone ? eventPhone === pendingPhone : null);
      if (event === "USER_UPDATED" && pendingPhone && eventPhone === pendingPhone) finishPhoneChange(eventPhone);
    });
    return () => listener.subscription.unsubscribe();
  }, [finishPhoneChange, pendingPhone]);

  async function requestChange(nextPhone: string) {
    setError(null); setSuccess(false); setRefreshPending(false); setResendConfirmed(false); setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { data, error: userError } = await supabase.auth.getUser();
      if (userError || !data.user) { setError(copy.phoneChangeRequiresSession); return; }
      const { error: updateError } = await supabase.auth.updateUser({ phone: nextPhone });
      if (updateError) { setError(phoneChangeError(updateError, "request")); return; }
      setPendingPhone(nextPhone); setCode(""); setRetryAt(Date.now() + RESEND_SECONDS * 1000); setNow(Date.now()); setStep("verify");
    } catch { setError(phoneChangeError(undefined, "request")); } finally { setLoading(false); }
  }
  async function sendCode() {
    if (!parsed.ok || parsed.country !== "KZ") { setError(copy.kazakhstanPhoneOnly); return; }
    if (parsed.e164 === currentPhone) { setError(copy.phoneChangeFailed); return; }
    await requestChange(parsed.e164);
  }
  async function verifyCode() {
    if (!pendingPhone || !code) return;
    setError(null); setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      stagingDiagnostic("verify", pendingPhone, code.length);
      const { data: verifyData, error: verifyError } = await supabase.auth.verifyOtp({ phone: pendingPhone, token: code, type: "phone_change" });
      if (verifyError) { stagingDiagnostic("verify_error", pendingPhone, code.length, verifyError); setError(phoneChangeError(verifyError, "verify")); return; }
      const { data, error: userError } = await supabase.auth.getUser();
      const updatedPhone = data.user?.phone ?? verifyData.user?.phone ?? null;
      const confirmed = updatedPhone === pendingPhone;
      stagingDiagnostic("verify_result", pendingPhone, code.length, undefined, updatedPhone, confirmed);
      // verifyOtp success is authoritative; a stale refresh must not become an invalid-OTP error.
      finishPhoneChange(confirmed ? updatedPhone : pendingPhone, Boolean(userError || !confirmed));
    } catch { setError(phoneChangeError(undefined, "verify")); } finally { setLoading(false); }
  }
  async function resendCode() {
    if (!pendingPhone) return;
    setError(null); setSuccess(false); setResendConfirmed(false); setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { data: userData } = await supabase.auth.getUser();
      const currentAuthPhone = userData.user?.phone ?? null;
      if (currentAuthPhone === pendingPhone) {
        stagingDiagnostic("resend_skipped_already_changed", pendingPhone, undefined, undefined, currentAuthPhone, true);
        finishPhoneChange(currentAuthPhone);
        return;
      }
      const { error: resendError } = await supabase.auth.resend({ type: "phone_change", phone: pendingPhone });
      if (resendError) { stagingDiagnostic("resend_error", pendingPhone, undefined, resendError); setError(phoneChangeError(resendError, "resend")); return; }
      setRetryAt(Date.now() + RESEND_SECONDS * 1000); setNow(Date.now()); setResendConfirmed(true);
    } catch { setError(phoneChangeError(undefined, "resend")); } finally { setLoading(false); }
  }
  function editNumber() { setError(null); setRefreshPending(false); setStep("edit"); setPhone(pendingPhone ?? phone); setPendingPhone(null); setCode(""); setRetryAt(null); }

  return <section className="mt-6 border-t border-oto-border pt-6" aria-labelledby="settings-phone-title">
    <h3 id="settings-phone-title" className="text-base font-black text-oto-text">{copy.phoneNumber}</h3>
    <p className="mt-1 text-sm text-oto-muted">{currentPhone ? maskE164Phone(currentPhone) : "—"}</p><p className="mt-1 text-sm text-oto-muted">{copy.phoneVerified}</p>
    {(step === "idle" || step === "complete") ? <Button type="button" className="mt-4" variant="secondary" onClick={() => { setError(null); setSuccess(false); setRefreshPending(false); setStep("edit"); }}>{copy.changePhone}</Button> : null}
    {step === "edit" ? <div className="mt-4 grid max-w-md gap-3"><Input label={copy.newPhone} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+7 777 123 45 67" inputMode="tel" autoComplete="tel" dir="ltr" helperText={copy.kazakhstanPhoneOnly} error={error} /><Button type="button" onClick={() => void sendCode()} disabled={loading || !parsed.ok}>{copy.sendPhoneCode}</Button></div> : null}
    {step === "verify" && pendingPhone ? <div className="mt-4 grid max-w-md gap-3"><p className="text-sm text-oto-muted">{copy.phoneChangeSent} {maskE164Phone(pendingPhone)}</p>{resendConfirmed ? <p className="text-sm font-bold text-oto-success" role="status">{copy.phoneChangeResent}</p> : null}<Input label={copy.phoneCode} value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" dir="ltr" error={error} /><Button type="button" onClick={() => void verifyCode()} disabled={loading || !code}>{copy.verifyPhoneCode}</Button>{secondsRemaining > 0 ? <p className="text-sm text-oto-muted">{copy.resendPhoneCodeIn.replace("{seconds}", String(secondsRemaining))}</p> : <Button type="button" variant="secondary" onClick={() => void resendCode()} disabled={loading}>{copy.resendPhoneCode}</Button>}<Button type="button" variant="secondary" onClick={editNumber}>{copy.editPhoneNumber}</Button></div> : null}
    {error && step !== "edit" && step !== "verify" ? <div className="mt-3"><ErrorState message={error} /></div> : null}{success ? <p className="mt-3 text-sm font-bold text-oto-success" role="status">{refreshPending ? copy.phoneChangedRefreshing : copy.phoneChanged}</p> : null}
  </section>;
}
