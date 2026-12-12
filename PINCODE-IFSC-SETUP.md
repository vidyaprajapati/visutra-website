# Pincode & IFSC Finder + autofill

## Files

| File | What it is |
|---|---|
| `js/visutra-autofill.js` | **New.** The one shared file: pincode / IFSC lookup, cache, timeout, form autofill, tax type, GST state codes. Used by the tool page and every form below. |
| `tools/pincode-ifsc.html`, `tools/assets/pincode-ifsc.js` | **New.** The tool page (login required, like the other tools). Single + bulk (paste or CSV/Excel), 3 lookups at a time, Excel download, copy buttons, GST state code table, FAQ + FAQ schema for search engines. |
| `supabase/tool-usage.sql` | **New.** `tool_usage` table + RLS + `vt_tool_usage_summary(days)` for admins. Run once. (Also appended to `supabase/schema.sql`.) |
| `billing/app.html`, `billing/assets/billing-app.js` | Business Profile (pincode → city, state), Bank Details (IFSC → bank, branch, badges; confirm account number), Customers (pincode → city, state = place of supply, tax type shown), Suppliers (pincode + bank IFSC, confirm account number, account masked in the list). Invoices print city - pincode under the address, and the branch next to the IFSC. |
| `billing/complete-profile.html` | Sign-up: optional pincode → city, state. |
| `tools/tools-home.html`, `free-services.html`, `sitemap.xml` | Tool card, nav link, sitemap entry. |
| `tests/…` | `autofill.test.js`, `pincode-ifsc-page.test.js`, fixtures; the test loader now resolves `/js/…` paths. |

## How it works

- **APIs:** `api.postalpincode.in/pincode/{PIN}` and `ifsc.razorpay.com/{IFSC}` — free, no key. Called only for a valid pincode (`^[1-9][0-9]{5}$`) or IFSC (`^[A-Z]{4}0[A-Z0-9]{6}$`). 8-second timeout; the earlier request is cancelled when you type again; answers cached in memory + localStorage for 30 days.
- **If an API is down:** fields stay open, a red message says to type the details — nothing is blocked.
- **Autofilled fields** become read-only with an **Edit** link. Typing a new pincode unlocks them.
- **Tax type** = CGST+SGST if the place of supply is your Business Profile state, else IGST.
- **Security:** API text is set with `textContent` only; bulk input takes only the codes out of the pasted text or file; Excel cells that start with = + - @ are written as text; account numbers are masked in lists and must be typed twice; all data stays in your own account (existing row-level rules).
- **No new columns needed:** the site keeps data as JSON documents, so the new fields (`pincode`, `city`, `gstStateCode`, `country`, `bankDetails.branch`, `bankDetails.micr`, supplier `bankDetails`) are saved with the existing records.
- **Bulk** is free for everyone logged in (there is no trial / paid plan on the site yet). Max 500 codes per run.

## Install

1. Upload the files to the same folders in the repo (GitHub → Add file → Upload files; keep the folders: `js/`, `tools/`, `tools/assets/`, `billing/`, `billing/assets/`, `supabase/`, `tests/`).
2. Supabase → SQL Editor → paste `supabase/tool-usage.sql` → Run. (Until then the tool works; usage just isn't logged.)
3. Open `visutra.in/tools/pincode-ifsc.html`, log in, try the test data below.
4. Usage for admins: Supabase → SQL Editor → `select * from vt_tool_usage_summary(30);` (signed in as a store admin through the site, or as the owner in the editor).

## Test data

| Type | Value | Expected |
|---|---|---|
| Pincode, several post offices | 201206 | Muradnagar and others, Ghaziabad, Uttar Pradesh, GST 09, CGST+SGST |
| Pincode, Delhi | 110001 | New Delhi area, Delhi, GST 07, IGST |
| Pincode, Mumbai | 400001 | Mumbai, Maharashtra, GST 27, IGST |
| Pincode, invalid format | 012345 / 20120 | "6-digit pincode that does not start with 0", no API call |
| Pincode, does not exist | 999999 | "not found" |
| IFSC | HDFC0000001 | HDFC Bank, Sandoz House, Mumbai |
| IFSC | SBIN0001234 | State Bank of India branch |
| IFSC, bad format | SBIN1001234 (5th character not 0) | format message, no API call |
| IFSC, does not exist | SBIN0000000 | "not found" (404) |

Real API answers can differ slightly from these (branch names, number of post offices) — the automated tests use fixed copies of the API's answer shape.

## Known limits

- The two APIs are free community services: occasionally slow or down. Retry later; nothing is blocked meanwhile.
- If a browser blocks a call (CORS or network policy), the same "type the details yourself" message appears.
- Shopping checkout: the shop has no checkout (products link to Amazon / Flipkart / Meesho), so there is no checkout address form to add this to.
