/* Sample data for one financial year (FY 2025-26) for the GSTR-9 tests — with DELIBERATE mismatches, so every
   reconciliation check (R1–R7) has something to catch. Seller: Visu Trader, Uttar Pradesh (state 09).

   What is planted (and which check must catch it):
     R1  Invoice VT/25-26/0004 (Aug 2025, B2B) is in Billing but NOT in the filed GSTR-1 for August.
     R2  May 2025 GSTR-3B 3.1 declares ₹2,000 less taxable value (₹100 less tax) than the GSTR-1.
     R3  April 2025 GSTR-3B claims ₹900 ITC, but there are no purchase entries for April.
     R4  Purchase SS-55 (Shree Synthetics, Delhi) is in the books but missing in GSTR-2B;
         GSTR-2B shows an invoice XY-9 (Xylo Packaging) that is not in the books.
     R5  Meesho (Sep 2025): the operator's TCS (₹250 → ₹50,000 at 0.5%) is more than the ₹35,000 net sales imported.
     R6  The filed June GSTR-1 has no HSN summary, so Table 17 is short of Tables 4 + 5.
     R7  IGST payable for April is ₹1,000 but only ₹600 was paid.
   Plus the marketplace rules: Amazon/Flipkart/Meesho B2C sales go to 4A (Meesho returns netted, not in 4I),
   and the operator's TCS is never added to the tax payable. */
const SELLER = { gstin: '09BVHPP4321G1ZJ', stateCode: '09', legalName: 'Visu Trader', businessName: 'VISUTRA' };
const RAJ = { name: 'Raj Traders', legalName: 'Raj Traders', gstin: '09AAACR5055K1Z5', stateCode: '09', state: 'Uttar Pradesh' };
const DLH = { name: 'Delhi Home Mart', legalName: 'Delhi Home Mart', gstin: '07AAACD1234E1Z2', stateCode: '07', state: 'Delhi' };
const WALKIN = { name: 'Cash sale', legalName: '', gstin: '', stateCode: '09', state: 'Uttar Pradesh' };

function inv(no, date, cust, items) {
  const same = cust.stateCode === SELLER.stateCode;
  const lines = items.map(i => Object.assign({ productId: i.productId || 'prod-cover', unit: 'PCS', discount: 0 }, i, { taxable: i.qty * i.rate }));
  const sub = lines.reduce((a, l) => a + l.taxable, 0), tax = lines.reduce((a, l) => a + Math.round(l.taxable * l.gstRate) / 100, 0);
  return { invoiceNo: no, date, customerId: cust.gstin || 'walkin', customer: Object.assign({}, cust), items: lines, sameState: same, reverseCharge: false,
    subtotal: sub, cgst: same ? tax / 2 : 0, sgst: same ? tax / 2 : 0, igst: same ? 0 : tax, grandTotal: sub + tax };
}
const invoices = [
  inv('VT/25-26/0001', '2025-05-10', RAJ, [{ name: 'Washing Machine Cover', hsn: '63079090', qty: 10, rate: 1000, gstRate: 5 }]),
  inv('VT/25-26/0002', '2025-06-14', DLH, [{ name: 'Fridge Top Cover', hsn: '63079090', qty: 20, rate: 1000, gstRate: 12 }]),
  inv('VT/25-26/0003', '2025-07-02', WALKIN, [{ name: 'Table Cover', hsn: '', qty: 5, rate: 1000, gstRate: 5 }]),           // no HSN → R6 warning
  inv('VT/25-26/0004', '2025-08-20', RAJ, [{ name: 'TV Cover', hsn: '63079090', qty: 8, rate: 1000, gstRate: 5 }])               // R1: not in filed GSTR-1
];

/* marketplace imports (the shape GST Online Seller saves in users/<uid>/gstImports) */
const L = (pos, rt, txval, qty, extra) => {
  const inter = pos !== '09', tax = Math.round(txval * rt) / 100;
  return Object.assign({ pos, rt, txval, qty, hsn: '63079090', registered: false, iamt: inter ? tax : 0, camt: inter ? 0 : tax / 2, samt: inter ? 0 : tax / 2 }, extra || {});
};
const imports = [
  { gstin: SELLER.gstin, card: 'AMAZON', month: '2025-04', slot: 'mtr', entry: { lines: [L('09', 5, 30000, 100), L('27', 5, 20000, 60)], docSeries: {}, b2b: [], cdnr: [] } },
  { gstin: SELLER.gstin, card: 'MEESHO', month: '2025-09', slot: 'sales', entry: { lines: [L('09', 5, 25000, 90), L('08', 5, 15000, 50)], docSeries: {}, b2b: [], cdnr: [] } },
  { gstin: SELLER.gstin, card: 'MEESHO', month: '2025-09', slot: 'returns', entry: { lines: [L('09', 5, -5000, -18)], docSeries: {}, b2b: [], cdnr: [] } },
  { gstin: SELLER.gstin, card: 'FLIPKART', month: '2025-10', slot: 'sales', entry: { lines: [L('06', 5, 15000, 45)], docSeries: {}, b2b: [], cdnr: [] } }
];

/* purchases (Billing → Purchase Entry), already flattened the way the GSTR-9 page reads them */
const purchases = [
  { id: 'pur1', date: '2025-05-05', gstin: '09AABCK1234L1Z9', name: 'Kapda Mill', no: 'KM/101', items: [{ name: 'Printed cloth', hsn: '5208', unit: 'MTR', qty: 400, rate: 12, taxable: 20000 }] },
  { id: 'pur2', date: '2025-06-09', gstin: '07AAACS9999F1Z4', name: 'Shree Synthetics', no: 'SS-55', items: [{ name: 'PVC sheet', hsn: '3920', unit: 'KGS', qty: 200, rate: 12, taxable: 10000 }] },   // R4 missing in 2B
  { id: 'pur3', date: '2025-07-15', gstin: '', name: 'Local tailor', no: 'T-7', rchrg: false, items: [{ name: 'Stitching', hsn: '9988', unit: 'NOS', qty: 1, rate: 0, taxable: 3000 }] }
].map(p => Object.assign(p, { items: p.items.map(i => Object.assign({ rate: i.rate }, i)) }));
// purchase item 'rate' above is the GST rate for the engine (the Billing screen calls it gstRate)
purchases[0].items[0].rate = 5; purchases[1].items[0].rate = 12; purchases[2].items[0].rate = 0;

/* GSTR-2B (portal JSON shape → parsed rows) */
const twoB = [
  { period: '2025-05', rows: [
    { ctin: '09AABCK1234L1Z9', name: 'Kapda Mill', no: 'KM/101', date: '2025-05-05', value: 21000, taxable: 20000, igst: 0, cgst: 500, sgst: 500, cess: 0, rchrg: false, itcAvailable: true, type: 'Invoice' },
    { ctin: '06AAACX1111B1Z2', name: 'Xylo Packaging', no: 'XY-9', date: '2025-05-21', value: 3540, taxable: 3000, igst: 540, cgst: 0, sgst: 0, cess: 0, rchrg: false, itcAvailable: true, type: 'Invoice' }   // R4 missing in books
  ] }
];

/* operator TCS (net value / TCS deposited) */
const tcs = { AMAZON: { '2025-04': { net: 50000 } }, MEESHO: { '2025-09': { tax: 250 } } };   // Meesho: ₹250 TCS → ₹50,000 at 0.5% vs ₹35,000 imported

/* GSTR-3B grid (only the months that matter; empty months stay "not entered") */
function g3(o) {
  const z = () => ({ T: 0, I: 0, C: 0, S: 0, Ce: 0 });
  const g = { t31a: z(), t31b: z(), t31c: z(), t31d: z(), t31e: z(), t4a: z(), t4b: z(), pay: {} };
  Object.keys(o).forEach(k => { g[k] = Object.assign(k === 'pay' ? {} : z(), o[k]); });
  return g;
}
const gstr3b = {
  // Apr: Amazon 30,000 intra (750+750) + 20,000 inter (1,000) — matches GSTR-1; ITC 900 claimed with no purchases (R3); IGST paid short (R7)
  '2025-04': g3({ t31a: { T: 50000, I: 1000, C: 750, S: 750 }, t4a: { C: 450, S: 450 },
    pay: { igst: { payable: 1000, cash: 600 }, cgst: { payable: 750, cash: 300, itcC: 450 }, sgst: { payable: 750, cash: 300, itcS: 450 } } }),
  // May: GSTR-1 has INV-1 ₹10,000 (250+250); 3B shows ₹8,000 (200+200) — R2
  '2025-05': g3({ t31a: { T: 8000, C: 200, S: 200 }, t4a: { C: 500, S: 500 },
    pay: { cgst: { payable: 200, itcC: 200 }, sgst: { payable: 200, itcS: 200 } } })
};
const manual = { '6B_IS': { C: 0 } };

module.exports = { SELLER, invoices, imports, purchases, twoB, tcs, gstr3b, manual, RAJ, DLH };
