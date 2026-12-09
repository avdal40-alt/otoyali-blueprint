const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const settings = fs.readFileSync(path.join(root, "src/app/settings/_components/PhoneChangeCard.tsx"), "utf8");
const profile = fs.readFileSync(path.join(root, "src/app/profile/_components/ProfileClient.tsx"), "utf8");

assert.match(settings, /parseAuthPhoneNumber\(phone, DEFAULT_PHONE_COUNTRY\)/);
assert.match(settings, /parsed\.country !== "KZ"/);
assert.match(settings, /auth\.updateUser\(\{ phone: nextPhone \}\)/);
assert.match(settings, /auth\.verifyOtp\(\{ phone: pendingPhone, token: code\.trim\(\), type: "phone_change" \}\)/);
assert.match(settings, /RESEND_SECONDS = 60/);
assert.match(settings, /auth\.getUser\(\)/);
assert.doesNotMatch(settings, /from\("profiles"\).*update\(\{[^}]*phone/s);
assert.match(profile, /setAuthPhone\(normalizeStoredAuthPhoneToE164\(user\.phone\)\)/);
assert.match(profile, /value=\{authPhone \?\? ""\}/);
console.log("settings-phone-change: PASS");
