"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ErrorState } from "@/components/ui/States";
import { authErrorMessage, mapAuthError } from "@/lib/auth/auth-ui";
import { DEFAULT_PHONE_COUNTRY, maskE164Phone, parseAuthPhoneNumber } from "@/lib/auth/phone";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Locale } from "@/i18n/types";
import type { PhoneChangeCopy } from "./settings-copy";

const RESEND_SECONDS = 60;
type Step = "idle" | "edit" | "verify" | "complete";

export function PhoneChangeCard({ currentPhone, locale, copy, onPhoneChanged }: { currentPhone: string | null; locale: Locale; copy: PhoneChangeCopy; onPhoneChanged: (phone: string) => void }) {
  const [step, setStep] = useState<Step>("idle");
  const [phone, setPhone] = useState("");
  const [pendingPhone, setPendingPhone] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const parsed = useMemo(() => parseAuthPhoneNumber(phone, DEFAULT_PHONE_COUNTRY), [phone]);
  const secondsRemaining = retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;

  useEffect(() => { if (!retryAt || secondsRemaining === 0) return; const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, [retryAt, secondsRemaining]);
  function friendlyError(reason: unknown, fallback: "otp_send_failed" | "invalid_or_expired_otp") { return authErrorMessage(mapAuthError(reason, fallback), locale); }

  async function requestChange(nextPhone: string) {
    setError(null); setSuccess(false); setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { data, error: userError } = await supabase.auth.getUser();
      if (userError || !data.user) { setError(copy.phoneChangeRequiresSession); return; }
      const { error: updateError } = await supabase.auth.updateUser({ phone: nextPhone });
      if (updateError) { setError(friendlyError(updateError, "otp_send_failed")); return; }
      setPendingPhone(nextPhone); setCode(""); setRetryAt(Date.now() + RESEND_SECONDS * 1000); setNow(Date.now()); setStep("verify");
    } catch { setError(friendlyError(undefined, "otp_send_failed")); } finally { setLoading(false); }
  }
  async function sendCode() {
    if (!parsed.ok || parsed.country !== "KZ") { setError(copy.kazakhstanPhoneOnly); return; }
    if (parsed.e164 === currentPhone) { setError(copy.phoneChangeFailed); return; }
    await requestChange(parsed.e164);
  }
  async function verifyCode() {
    if (!pendingPhone || !code.trim()) return;
    setError(null); setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { error: verifyError } = await supabase.auth.verifyOtp({ phone: pendingPhone, token: code.trim(), type: "phone_change" });
      if (verifyError) { setError(friendlyError(verifyError, "invalid_or_expired_otp")); return; }
      const { data, error: userError } = await supabase.auth.getUser();
      const updatedPhone = data.user?.phone ?? null;
      if (userError || updatedPhone !== pendingPhone) { setError(copy.phoneChangeFailed); return; }
      onPhoneChanged(updatedPhone); setSuccess(true); setStep("complete");
    } catch { setError(friendlyError(undefined, "invalid_or_expired_otp")); } finally { setLoading(false); }
  }
  function editNumber() { setError(null); setStep("edit"); setPhone(pendingPhone ?? phone); setPendingPhone(null); setCode(""); setRetryAt(null); }

  return <section className="mt-6 border-t border-oto-border pt-6" aria-labelledby="settings-phone-title">
    <h3 id="settings-phone-title" className="text-base font-black text-oto-text">{copy.phoneNumber}</h3>
    <p className="mt-1 text-sm text-oto-muted">{currentPhone ? maskE164Phone(currentPhone) : "—"}</p><p className="mt-1 text-sm text-oto-muted">{copy.phoneVerified}</p>
    {(step === "idle" || step === "complete") ? <Button type="button" className="mt-4" variant="secondary" onClick={() => { setError(null); setSuccess(false); setStep("edit"); }}>{copy.changePhone}</Button> : null}
    {step === "edit" ? <div className="mt-4 grid max-w-md gap-3"><Input label={copy.newPhone} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+7 777 123 45 67" inputMode="tel" autoComplete="tel" dir="ltr" helperText={copy.kazakhstanPhoneOnly} error={error} /><Button type="button" onClick={() => void sendCode()} disabled={loading || !parsed.ok}>{copy.sendPhoneCode}</Button></div> : null}
    {step === "verify" && pendingPhone ? <div className="mt-4 grid max-w-md gap-3"><p className="text-sm text-oto-muted">{copy.phoneChangeSent} {maskE164Phone(pendingPhone)}</p><Input label={copy.phoneCode} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 10))} inputMode="numeric" autoComplete="one-time-code" dir="ltr" error={error} /><Button type="button" onClick={() => void verifyCode()} disabled={loading || !code.trim()}>{copy.verifyPhoneCode}</Button>{secondsRemaining > 0 ? <p className="text-sm text-oto-muted">{copy.resendPhoneCodeIn.replace("{seconds}", String(secondsRemaining))}</p> : <Button type="button" variant="secondary" onClick={() => void requestChange(pendingPhone)} disabled={loading}>{copy.resendPhoneCode}</Button>}<Button type="button" variant="secondary" onClick={editNumber}>{copy.editPhoneNumber}</Button></div> : null}
    {error && step !== "edit" && step !== "verify" ? <div className="mt-3"><ErrorState message={error} /></div> : null}{success ? <p className="mt-3 text-sm font-bold text-oto-success" role="status">{copy.phoneChanged}</p> : null}
  </section>;
}
