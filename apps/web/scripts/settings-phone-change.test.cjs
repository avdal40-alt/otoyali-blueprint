const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const settings = fs.readFileSync(path.join(root, "src/app/settings/_components/PhoneChangeCard.tsx"), "utf8");
const profile = fs.readFileSync(path.join(root, "src/app/profile/_components/ProfileClient.tsx"), "utf8");

assert.match(settings, /parseAuthPhoneNumber\(phone, DEFAULT_PHONE_COUNTRY\)/);
assert.match(settings, /parsed\.country !== "KZ"/);
assert.match(settings, /auth\.updateUser\(\{ phone: nextPhone \}\)/);
assert.match(settings, /setPendingPhone\(nextPhone\)/, "the normalized request phone must become the pending verification phone");
assert.match(settings, /auth\.verifyOtp\(\{ phone: pendingPhone, token: code, type: "phone_change" \}\)/);
assert.doesNotMatch(settings, /token:\s*code\.trim\(\)/, "the OTP must remain the exact entered string");
assert.match(settings, /setCode\(event\.target\.value\)/, "OTP input must retain leading zeroes as a string");
assert.match(settings, /auth\.resend\(\{ type: "phone_change", phone: pendingPhone \}\)/);
const resendBody = settings.match(/async function resendCode\(\) \{([\s\S]*?)\n  \}/)?.[1] ?? "";
assert.doesNotMatch(resendBody, /updateUser/, "resend must not start a second phone-change lifecycle");
assert.doesNotMatch(settings, /signInWithOtp/, "phone-change verification must not use sign-in OTP");
assert.match(settings, /RESEND_SECONDS = 60/);
assert.match(settings, /auth\.getUser\(\)/);
assert.doesNotMatch(settings, /from\("profiles"\).*update\(\{[^}]*phone/s);
assert.match(profile, /setAuthPhone\(normalizeStoredAuthPhoneToE164\(user\.phone\)\)/);
assert.match(profile, /value=\{authPhone \?\? ""\}/);
console.log("settings-phone-change: PASS");
