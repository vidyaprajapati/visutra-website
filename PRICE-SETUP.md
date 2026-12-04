# Marketplace Price Setup — deploy steps

The return-protected price calculator for Amazon, Flipkart and Meesho. It's linked from **both** the Seller and the Buyer sections.

| Where | Link |
|---|---|
| Seller (Billing app sidebar → Profit) | `billing/price-setup.html?side=seller` |
| Buyer (Buyer sidebar, last item) | `billing/price-setup.html?side=buyer` |
| Free-tools strip on every Seller/Buyer page | 💰 Price Setup |

It uses the same login as the rest of the site, so pending or rejected accounts can't see anything. Rate cards and settings are shared by both sides. Saved SKUs are kept separately for each side.

## 1. Supabase (once)
1. Supabase → **SQL Editor** → New query.
2. Paste all of `supabase/price-setup.sql` and press **Run**. It is safe to run again later: seed rows go in only when the tables have no defaults yet, so admin edits are never overwritten.
3. Done. The file creates 7 tables with Row Level Security and all the seed rates (53 fee rows, 252 shipping rows, 59 return/RTO rows, default settings).

Already ran an older copy of this file? Run the new one again: section 4 swaps the global Meesho rows for the **Meesho 2026 rate card** (forward ₹50/60/75 for 0–500 g + ₹18/20/25 per extra 500 g up to 10 kg; customer return ₹157 **+ 18% GST**; RTO ₹0). Your own Meesho rows are kept.

Section 5 does the same for **Amazon Easy Ship 2026** weight handling (STEP level × local/regional/national, 0.5 kg to 12 kg, from Amazon's Easy Ship calculator) and adds the **Premium** refund-fee rows. Pick your STEP level in Settings → Amazon.

It needs `supabase/schema.sql` to have run already (it uses `vt_account_ok()` and `vt_is_store_admin()`).

## 2. Upload to GitHub (web uploader)
Upload these files to the same paths:

- `billing/price-setup.html` (new)
- `billing/app.html` (adds the Seller sidebar link)
- `billing/assets/user-menu.js` (adds the Buyer sidebar link + the free-tools strip button)
- `supabase/price-setup.sql` (new, for your records)
- `PRICE-SETUP.md` (this file)
- `tests/price-setup.test.js` (new) and `tests/order-merge.test.js` (now expects the 5th button in the tools strip): keeps your GitHub test run green

## 3. Check it
1. Open visutra.in → Billing → sidebar **Marketplace Price Setup**.
2. Enter a SKU, size, dead weight and product price, then press **Calculate**.
3. Open **Rate Cards** and tick **Unverified only**. Confirm each row against Seller Central / Seller Hub / Supplier Panel and tick ✓. The rows marked **ENTER** (Amazon referral above ₹1,000, FBA closing fees, Meesho reverse slabs above 500 g) need your real numbers.
4. As admin (an email in `store_admins`): Rate Cards → tick **edit global defaults** to change the defaults for every user.

## How rates are chosen
- `user_id = null` rows are **global defaults**. Your own rows with the same platform, type, category, channel, tier, mode or zone and band **override** them.
- A blank "to" means no upper limit. A blank category, channel or tier applies to all.
- Return & RTO rules: `fee_lost` (category = fee name, % lost: 100 = retained by the platform, 0 = reimbursed), `refund_fee` (Amazon, by refund group × STEP level × price), `forward_lost`, `reverse_ship` (rate from shipping table, direction = reverse), `rto_ship`. Missing `fee_lost` rule ⇒ treated as lost (the safe choice).
- Commission ranges (e.g. Flipkart Home 8–15%) are seeded at the **upper** end so prices err on the safe side until you enter your exact %.
- Missing rates are counted as ₹0 **and shown as a ⚠ warning on the card**, so nothing is silently wrong.
