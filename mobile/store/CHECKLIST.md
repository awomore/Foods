# Store release checklist: FOODSbyme 1.0

Every field the App Store and Google Play ask for before a public release, with
the value to use and who fills it in.

- **API**: Claude fills it through the store's API once you approve.
- **You**: there is no API for it, or it needs something only you have (a
  password, a phone number, a legal decision).

The translated text for each field is in `listings/<language>.json`. The
screenshots are in `C:\Users\hp\Documents\FOODSbyme-store-assets\`.

## App Store Connect (iOS)

### App Information (applies to every version)

| Field | Value | Who |
|---|---|---|
| Name, per language | FOODSbyme | API |
| Subtitle, per language (30 characters) | `subtitle` in listings | API |
| Privacy Policy URL, per language | https://foodsbyme.com/privacy | API |
| Primary category | Food & Drink | API |
| Secondary category | Lifestyle | API |
| Content rights | "Contains third-party content": yes, because creators post their own photos and text | API |
| Age rating questionnaire | User-generated content: yes. Messaging and chat: yes. Everything else: none. The Terms say 18+, so set the override to 18+ | API, after you confirm 18+ |
| Price | Free | API |
| Countries | Only where people can pay and be paid today. See "Open decisions" | You decide, API sets it |

### App Privacy (console only, no API)

App Store Connect → App Privacy → Get Started. **Tracking: No** for every
type below. All are "linked to the user" and used for "App functionality".

| Data type | Collected? | Why |
|---|---|---|
| Name, email address, phone number | Yes | Account and sign-in, order contact |
| Physical address | Yes | Delivery address |
| Precise location | Yes | Nearby kitchens, delivery |
| Photos or videos | Yes | Food posts, dish photos, avatars |
| Other user content | Yes | Reviews, posts, messages to creators |
| Contacts | Yes, only when a creator imports a client into an invoice or quote | App functionality |
| Purchase history | Yes | Orders, refunds |
| Other financial info | Yes, creators only: bank account for payouts | App functionality |
| User ID | Yes | Account |
| Device ID (push token) | Yes | Notifications |
| Product interaction | Yes | Analytics. Also tick "Analytics" as a purpose |
| Crash data, performance data | Yes | Sentry crash reports. Purpose: App functionality, Analytics |

Card numbers are entered on the payment provider's page, not in the app, so
"Payment info" is **No**.

### Version 1.0 page, per language

| Field | Value | Who |
|---|---|---|
| Promotional text (170) | `promo` | API |
| Description (4000) | built from `listings` (iOS version: no classes/recipes line) | API |
| Keywords (100) | `keywords` | API |
| Support URL | https://foodsbyme.com/support | API |
| Marketing URL | https://foodsbyme.com | API |
| iPhone 6.9" screenshots (1320 × 2868) | `ios-iphone-6.9/<language>/` | API |
| iPad 13" screenshots (2064 × 2752) | `ios-ipad-13/<language>/`. Needed because the app runs on iPad | API |

### Version 1.0, once for all languages

| Field | Value | Who |
|---|---|---|
| Build | iOS 25, which has paid courses, products and memberships hidden. Build 24 still sells them, so don't submit 24 | API, after the build |
| Copyright | 2026 FOODSbyme Technologies | API |
| Sign-in information for App Review | A demo account that signs in **without an SMS code** (SMS is down). Username + password | **You** |
| Review contact: first name, last name, phone, email | Your details | **You** |
| Review notes | Drafted below | API |
| Release | Manually release after approval (recommended for a first launch) | API |

**Review notes (draft):** FOODSbyme is a marketplace for independent home
cooks, bakers and private chefs. Customers order physical food, meal plans
and catering, and book private chefs. These are physical goods and services,
paid through our payment provider. Paid digital content (courses, digital
products, creator memberships) is not sold or shown in the iOS app. Accounts
can be deleted in the app: You tab → Delete account.

## Google Play Console (Android)

### Main store listing, per language

| Field | Value | Who |
|---|---|---|
| App name (30) | `playTitle` | API |
| Short description (80) | `playShort` | API |
| Full description (4000) | built from `listings` (Android version, with the classes/recipes line) | API |
| App icon (512 × 512) | `android/icon-512.png` | API |
| Feature graphic (1024 × 500) | `android-feature/<language>.png` | API |
| Phone screenshots (2 to 8) | `android-phone/<language>/` (1080 × 1920) | API |
| 7" and 10" tablet screenshots | Optional. The iPad set can be reused | API |

### Store settings

| Field | Value | Who |
|---|---|---|
| App category | Food & Drink | **You** (console only) |
| Tags | Food & drink, Delivery, Recipes | **You** |
| Contact email | support@foodsbyme.com | API |
| Website | https://foodsbyme.com | API |
| Phone | Optional | **You** |

### App content (Policy → App content; console only, no API)

| Section | Answer |
|---|---|
| Privacy policy | https://foodsbyme.com/privacy |
| App access | "All or some functionality is restricted": give the same demo account as Apple, with instructions |
| Ads | No, the app has no ads |
| Content rating | Run the IARC questionnaire: category "Social" or "Shopping" (pick Shopping); users interact: yes; shares location: yes; digital purchases: yes on Android |
| Target audience | 18 and over (matches the Terms) |
| News app | No |
| Data safety | Same data types as Apple's App Privacy table above. Encrypted in transit: yes. Users can request deletion: yes |
| Account deletion | In the app, plus the web link https://foodsbyme.com/data-deletion |
| Government app | No |
| Financial features | "My app doesn't provide any financial features". Payments for food are not a financial feature. If Google asks about the wallet, answer "Stored value / wallet" |
| Health | No |

### Release

| Step | Who |
|---|---|
| Check your developer account type. A personal account created after November 2023 must run a closed test with at least 12 testers for 14 days before production unlocks | **You** |
| Countries and regions for production | You decide, API sets it |
| Production release with the Android build, plus release notes per language (`releaseNotes`) | API |

## Open decisions

1. **Countries.** List only countries where checkout works today.
2. **Age 18+.** The Terms say 18+. Confirm the stores should say the same.
3. **Demo account.** Create one that signs in without SMS, for both reviewers.
4. **Android build.** Android 19 already works as-is. Shipping Android 20 with
   the same code as iOS 25 keeps the two in step.
