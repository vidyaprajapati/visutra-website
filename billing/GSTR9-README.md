# Annual Return (GSTR-9) — data preparation

`billing/gstr9.html` · Seller menu → GST Filing → **Annual Return (GSTR-9)** (also linked from GST Online Seller).

The page builds every GSTR-9 table for a financial year from the seller's own data and the portal files they upload, reconciles the sources, and exports a table-wise summary to type into the GST portal. **It does not file anything** — the page says so: *"This tool prepares data only. File GSTR-9 on gst.gov.in."*

## Files

| File | What it is |
|---|---|
| `billing/gstr9.html` | The page (7-step wizard), Seller left menu, works in the Android app |
| `billing/assets/gstr9-page.js` | Loads data, draws the steps, saves, exports Excel/PDF, Mark as Final |
| `billing/assets/gstr9-engine.js` | Pure calculations: every table, turnover, applicability, checks R1–R7 (tested without a browser) |
| `billing/assets/gstr9-config.json` | **Limits, dates, TCS rate, tolerance and the GSTR-9 table layout per year** — no limits in the code |
| `billing/assets/gstr1-import.js` | Reads old filed GSTR-1 in any form — portal ZIP/JSON, offline-tool Excel, the summary PDF, typed totals — into the portal's GSTR-1 JSON |
| `billing/assets/gstr9-portal.js` | GST portal files in the formats of GSTN's own tools: the GSTR-9 JSON to upload, reading the portal's auto-filled GSTR-9 (check R8), reading GSTR-3B JSON / the GSTR-3B Excel Utility |
| `billing/assets/gst-master.json` | HSN codes, UQC units and tax rates from the Master sheet of GSTN's GSTR-9 Offline Tool v2.2 — replace it when GSTN updates the tool |
| `supabase/gstr9.sql` | Database rule that makes "Mark as Final" permanent (run once) |
| `tests/gstr9-engine.test.js`, `tests/gstr9-page.test.js`, `tests/fixtures/gstr9-sample.js` | Tests + a sample year with planted mistakes |
| `tests/gstr9-portal.test.js`, `tests/gstr9-portal-page.test.js` | Portal files, checked against the keys in GSTN's GSTR-9 Offline Tool v2.2 macros |
| `tests/gstr1-old.test.js`, `tests/gstr1-old-page.test.js`, `tests/fixtures/gstr1-old-samples.js` | Old years + every way of adding filed GSTR-1 |

Reused, not changed: the shared GST engine `billing/assets/gst-returns.js` (GSTR-1 JSON, GSTR-2B parsing), the GST Online Seller imports and TCS figures, Billing invoices and products, Purchase Entry (seller and buyer side), suppliers.

## Deploy

1. Upload the files to the same folders in the repo (GitHub Pages serves them).
2. Supabase → **SQL Editor** → paste and run `supabase/gstr9.sql` once. It replaces `vt_guard()` with the same function plus three GSTR-9 rules. **No new tables** — data is stored in the existing `docs` table under the user's own account, with the security rules that already exist:
   - `users/<uid>/gstr9/<gstin>_<fy>` — the return (GSTR-3B grid, manual entries, TCS, settings, status)
   - `users/<uid>/gstr9Uploads/<gstin>_<fy>_<type>_<period>` — each uploaded GSTR-1 / GSTR-2B (parsed)
   - `users/<uid>/gstr9Snapshots/<gstin>_<fy>_<time>` — the locked copy made by **Mark as Final**
3. Open `/billing/gstr9.html` while signed in.

## Adding next year (FY 2026-27)

Edit only `billing/assets/gstr9-config.json`:

1. Copy the `"2025-26"` entry under `"years"`, name it `"2026-27"`, and change `label`, `start`, `end`, `dueDate`, `itcCutoff`, `gstr1AmendCutoff` (and `optionalUpTo` / `gstr9cAbove` / `tcsRatePct` if the government changes them).
2. Set `"defaultYear": "2026-27"`.
3. If GSTN changes the **form**, copy the `"v2024"` layout under `"formats"`, edit the rows, and point the new year's `"format"` at it. Each row has a `code`, `label`, plain-English `help`, and a `src`:
   - `auto` — worked out by the engine (the code must exist in `auto` in `gstr9-engine.js`)
   - `manual` — the user types it
   - `sum` — total of the rows in `of`
   - `calc` — a `formula` like `"4H+4M"` or `"6O-7I"` (row codes joined by + and -)
   New manual and formula rows need no code change. A test checks every formula uses real rows.

## What goes where

- **Part II (Tables 4–5)** follows the **filed** GSTR-1 for every period a file was uploaded (that is what the portal auto-fills), and your books (Billing + marketplace imports) for the rest. Step 2 shows which source each month uses.
- **Marketplace sales** (Amazon / Flipkart / Meesho to unregistered buyers) go to **4A**, built exactly like the GSTR-1 in GST Online Seller. Returns/RTO are **netted** in 4A there, so they are *not* repeated in 4I (no double count). The operator split is kept for check R5.
- **TCS is not a tax liability** — it is never added to Table 4 or 9; it appears only in check R5.
- **Table 6A** = total of GSTR-3B Table 4A from the grid. **6B** = eligible purchase ITC from your entries (move amounts to Capital goods / Input services in step 4; Inputs adjusts). **8A** = GSTR-2B uploads, invoices dated in the year. **Table 9** comes from the GSTR-3B 6.1 grid; any cell can be edited.
- **Tables 10–16, 19** and reversals (Table 7) are typed in step 4. Every row has a **?** with a plain explanation.
- Any automatic figure can be typed over in the preview (kept as "you"); **use automatic** undoes it.

## Checks (step 5)

Status per row: **✔ matched** (difference ≤ tolerance, default ₹10, changeable), **⚠ minor diff** (≤ 1 % of the value), **✖ mismatch**, **— no data**. Quarterly (QRMP) filers are compared per quarter.

| Check | Compares | Example action shown |
|---|---|---|
| R1 | Books sales vs filed GSTR-1 (totals + invoice-wise B2B) | Invoice in books but not in GSTR-1 → before 30 Nov 2026: add in a GSTR-1 and show in Table 10; after: report in Table 4B and pay via DRC-03 |
| R2 | GSTR-1 vs GSTR-3B 3.1 (taxable + tax) | Less tax in 3B → pay via DRC-03, show in Table 9/14 |
| R3 | ITC in purchase entries vs GSTR-3B Table 4 | More claimed than books → add entries or reverse in 7H |
| R4 | GSTR-3B ITC vs GSTR-2B (month totals + invoice-wise) | Missing in 2B → not eligible, reverse in 7H; missing in books → lapsed after 30 Nov 2026, Table 8E |
| R5 | Marketplace sales per operator vs operator's TCS figure | Implied value = TCS ÷ **0.5 %** (rate in config) |
| R6 | Table 17 HSN totals vs Tables 4 + 5; blank HSN | Fix HSN totals / add HSN codes |
| R7 | Tax payable vs paid (cash + ITC) per head | Shortfall → pay via DRC-03 before filing |

The page also warns that FY 2025-26 ITC could only be claimed up to **30 Nov 2026** (section 16(4)), so GSTR-9 cannot bring missed ITC back.

## Exports

- **Excel**: Summary, Part II, Part III, Part IV, Part V, Part VI (incl. HSN Tables 17/18), Reconciliation, Mismatch List.
- **PDF**: VISUTRA header, GSTIN, year, generated date, every table, check summary, mismatch list.
- **Mark as Final**: saves a snapshot of all tables and locks the return. The database refuses any later change to the return, its uploads or the snapshot (`VT_LOCKED`). The snapshot's Excel can still be downloaded.

## GST portal files (from GSTN's offline tools)

Built from the files on gst.gov.in: GSTR-9 Offline Tool v2.2 (its Export_JSON / Import_JSON macros and Master sheet), GSTR-1 Excel Workbook Template V2.2, GSTR-3B Excel Utility V5.8, and the two user manuals.

- **Step 7 → GSTR-9 JSON for the portal**: the same JSON the offline tool's "Generate JSON File to upload" writes (`gstin`, `fp` = `03` + year end, `table4` … `table18`). Upload: portal → Annual Return → GSTR-9 → PREPARE OFFLINE → Upload, then check PREPARE ONLINE. Not in it, as in the tool: 6A, 8A and the paid columns of Table 9 (the portal fills them). Before making it, the tool's checks run: HSN in GSTN's list (blocking from FY 2025-26, as in the tool), UQC, rate, tax = rate × value, digits for your turnover. Rows by year: 6A1/7A1/7A2/8H1 only from FY 2024-25; 4G1/5C1 from FY 2023-24; Table 17/18 "concessional rate" flag (`isconcesstional`, GSTN's spelling) only before FY 2024-25.
- **Step 3 E → the portal's auto-filled GSTR-9** (PREPARE OFFLINE → Download): check **R8** compares it with this page row by row; 6A and 8A there are the figures that will be filed.
- **Step 3 C → GSTR-3B file**: a GSTR-3B JSON (portal schema — `sup_details`, `itc_elg`, `intr_ltfee`) or the GSTR-3B Excel Utility workbook fills 3.1, 4, 5.1 and tax payable. How tax was paid (6.1) is still typed — those files don't carry it.
- From FY 2024-25 Table 8B is "sum total of 6(B)" (before: 6(B) + 6(H)), as in the tool.

## Old years and old filed GSTR-1

Every year from FY 2017-18 is in the config. FY 2017-18 to 2022-23 use layout `v2017` (no 4G1, 5C1, 6A1, 6A2, 7A1, 7A2, 8H1); FY 2023-24 uses `v2023` (adds 4G1 and 5C1). Each year has its own due date, ITC cut-off, GSTR-9C rule, and `timeBarredAfter` (due date + 3 years — the portal refuses the return after that, section 44 as amended by the Finance Act 2023). TCS is read per month from `tcsRates`: none before 1 Oct 2018, 1 %, 0.5 % from 10 Jul 2024 (July 2024 accepts either).

Step 3 → A takes the filed GSTR-1 as:

| Form | How | What you get |
|---|---|---|
| ZIP / JSON | Portal → Returns Dashboard → GSTR-1 → Download → Generate JSON | Every invoice — R1 compares invoice by invoice. Several JSON parts in one ZIP are joined. |
| Excel | GST Offline Tool workbook (b2b or "b2b,sez,de", b2cl, b2cs, cdnr, cdnur, exp, exemp, hsn) — pick the month first | Every invoice; tax worked out from rate and place of supply |
| PDF | GSTR-1 → View → Download PDF | Table totals only, shown in a form to check before saving; cross-checked with the PDF's "Total Liability" line |
| Typed totals | "Type totals" | Totals (and optional HSN rows); "Edit" later |

Checked against GSTR1_Excel_Workbook_Template V2.2 (sheet names, headers, Help Instruction, master lists):
- Sheet "eco" (GSTR-1 Table 14, supplies through operators collecting TCS) is read; check R5 shows that figure next to the operator's TCS and flags a difference.
- Amendment sheets (b2ba, b2cla, b2csa, cdnra, cdnura, expa, ecoa) and advances (at, atadj) are not turned into figures — the template gives only revised values — and the upload says so: enter them in step 4 (4K/4L, 10/11, 4F).
- B2C Large limit (shared engine `gst-returns.js`, also used by Billing and GST Online Seller): inter-state B2C invoice above ₹1 lakh from the Aug 2024 return period, above ₹2.5 lakh before.

Totals-only entries (PDF, typed) are compared with books in total only. A month with no books (before you used VISUTRA) shows "no books" in R1 instead of a mismatch.

## Test checklist (automated — `node --test tests/gstr9-*.test.js tests/gstr1-old*.test.js`)

The sample year (`tests/fixtures/gstr9-sample.js`) has Billing B2B/B2C invoices, Amazon/Flipkart/Meesho imports with Meesho returns, purchases from two suppliers, a GSTR-2B with one missing and one extra invoice, operator TCS figures, and two months of GSTR-3B — each with one planted mistake:

- [x] R1 fires: invoice VT/25-26/0004 left out of the filed August GSTR-1; the action changes after the 30 Nov 2026 cut-off
- [x] R2 fires: May GSTR-3B 3.1 ₹2,000 lower than GSTR-1
- [x] R3 fires: April GSTR-3B claims ₹900 ITC with no purchases
- [x] R4 fires: SS-55 missing in GSTR-2B; XY-9 in GSTR-2B but not in books; one invoice matched
- [x] R5 fires: Meesho TCS ₹250 → ₹50,000 at 0.5 % vs ₹35,000 imported; Amazon matches; Flipkart shows "no data"
- [x] R6 fires: filed June GSTR-1 without HSN; a product without HSN is flagged
- [x] R7 fires: IGST payable ₹1,000, paid ₹600; an edited Table 9 clears it
- [x] Marketplace B2C in 4A with returns netted (4I stays 0); TCS never added to tax
- [x] Applicability: optional ≤ ₹2 crore, mandatory above, GSTR-9C above ₹5 crore — limits read from config, other GSTINs of the PAN counted
- [x] Uploads saved, a file for another GSTIN refused; GSTR-3B grid autosaves and reloads; Excel has every sheet
- [x] Mark as Final: snapshot saved, page locked, database refuses changes; another user cannot read the return

## Known limitations

- **The GSTR-9 JSON follows GSTN's tool v2.2.** When GSTN releases a new tool version, compare its Export_JSON macro and replace `gst-master.json`. Always check the portal preview before filing.
- **GSTR-3B PDF is not read** (JSON and the Excel Utility are); 6.1 "paid" figures are typed.
- **The GSTR-1 PDF reader is best effort.** It was built from the portal's published layout, not a real filed PDF, so every figure is shown for you to check before saving. HSN rows and amendments are not read from the PDF (type HSN rows in the form; amendments go in step 4).
- Purchases, GSTR-2B and GSTR-3B for old years are added the same way as for the current year (step 3 B/C).
- Amendments made during the year (GSTR-1 Tables 9A/9C/10) are not split automatically into 4K/4L and 5J/5K — type them in step 4.
- Edits made by hand on the GST Online Seller GSTR-1 report screen (B2CS/HSN overrides) are not carried into "books"; upload the filed GSTR-1 for those months — Part II then uses the filed figures.
- Billing has no credit/debit notes; 4I/4J/5H/5I come from filed GSTR-1 (B2B notes) or step 4.
- Turnover of other GSTINs under the same PAN must be typed (step 4).
- Table 9 ITC-by-head comes from what is typed in the 6.1 grid.
