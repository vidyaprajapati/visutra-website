// Old filed GSTR-1 data in each form the GSTR-9 page accepts, for GSTIN 09BVHPP4321G1ZJ (Uttar Pradesh), FY 2024-25.
//   Apr 2024  ZIP from the portal: two JSON parts (B2B in one, B2CS + HSN in the other), inside a folder
//   May 2024  GST offline-tool Excel: b2b (one SEZ without payment), b2cl, b2cs, exp (WOPAY), cdnr, cdnur, exemp, hsn
//   Jun 2024  the filed-return summary PDF
//   Jul 2024  typed by hand
const GSTIN = '09BVHPP4321G1ZJ';

const aprB2b = { gstin: GSTIN, fp: '042024', b2b: [
  { ctin: '07AAACS9999F1Z4', inv: [{ inum: 'OLD/001', idt: '05-04-2024', val: 11800, pos: '07', rchrg: 'N', inv_typ: 'R', itms: [{ num: 1, itm_det: { rt: 18, txval: 10000, iamt: 1800, camt: 0, samt: 0, csamt: 0 } }] }] },
  { ctin: '09AABCK1234L1Z9', inv: [{ inum: 'OLD/002', idt: '09-04-2024', val: 5250, pos: '09', rchrg: 'N', inv_typ: 'R', itms: [{ num: 1, itm_det: { rt: 5, txval: 5000, iamt: 0, camt: 125, samt: 125, csamt: 0 } }] }] }] };
const aprRest = { gstin: GSTIN, fp: '042024', b2cs: [{ sply_ty: 'INTRA', pos: '09', typ: 'OE', rt: 5, txval: 40000, iamt: 0, camt: 1000, samt: 1000, csamt: 0 }],
  hsn: { data: [{ num: 1, hsn_sc: '6307', desc: 'Covers', uqc: 'NOS', qty: 200, rt: 5, txval: 45000, iamt: 0, camt: 1125, samt: 1125, csamt: 0 },
    { num: 2, hsn_sc: '6307', desc: 'Covers', uqc: 'NOS', qty: 20, rt: 18, txval: 10000, iamt: 1800, camt: 0, samt: 0, csamt: 0 }] } };

async function zipApr(JSZip) {
  const z = new JSZip();
  z.folder('returns_R1').file('R1_09BVHPP4321G1ZJ_042024_part1.json', JSON.stringify(aprB2b));
  z.folder('returns_R1').file('R1_09BVHPP4321G1ZJ_042024_part2.json', JSON.stringify(aprRest));
  z.file('readme.txt', 'not json');
  return z.generateAsync({ type: 'uint8array' });
}

function workbookMay(XLSX) {
  const wb = XLSX.utils.book_new(), sh = (n, head, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Summary For ' + n], ['No. of'], [rows.length], head].concat(rows)), n);
  sh('b2b,sez,de', ['GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'E-Commerce GSTIN', 'Rate', 'Taxable Value', 'Cess Amount'], [
    ['09AABCK1234L1Z9', 'Kapda Mill', 'OLD/010', '03-May-24', 21000, '09-Uttar Pradesh', 'N', '', 'Regular B2B', '', 5, 20000, 0],
    ['09AABCK1234L1Z9', 'Kapda Mill', 'OLD/010', '03-May-24', 21000, '09-Uttar Pradesh', 'N', '', 'Regular B2B', '', 12, 0, 0],
    ['24AAACZ1111A1Z1', 'Zone Unit', 'OLD/011', '12-May-24', 8000, '24-Gujarat', 'N', '', 'SEZ supplies without payment', '', 18, 8000, 0]]);
  sh('b2cl', ['Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'], [
    ['OLD/012', '15-May-24', 315000, '27-Maharashtra', '', 5, 300000, 0, '']]);
  sh('b2cs', ['Type', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'], [
    ['OE', '09-Uttar Pradesh', '', 5, 50000, 0, ''], ['OE', '07-Delhi', '', 5, 10000, 0, '']]);
  sh('exp', ['Export Type', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Port Code', 'Shipping Bill Number', 'Shipping Bill Date', 'Rate', 'Taxable Value', 'Cess Amount'], [
    ['WOPAY', 'EXP/01', '20-May-24', 6000, 'INDEL4', '123', '21-May-24', 0, 6000, 0]]);
  sh('cdnr', ['GSTIN/UIN of Recipient', 'Receiver Name', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Reverse Charge', 'Note Supply Type', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'], [
    ['09AABCK1234L1Z9', 'Kapda Mill', 'CN/01', '25-May-24', 'C', '09-Uttar Pradesh', 'N', 'Regular B2B', 1050, '', 5, 1000, 0]]);
  sh('cdnur', ['UR Type', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'], [
    ['B2CL', 'CN/02', '28-May-24', 'C', '27-Maharashtra', 10500, '', 5, 10000, 0]]);
  sh('exemp', ['Description', 'Nil Rated Supplies', 'Exempted(other than nil rated/non GST supply)', 'Non-GST Supplies'], [
    ['Intra-State supplies to unregistered persons', 0, 700, 0], ['Inter-State supplies to registered persons', 0, 0, 0]]);
  sh('eco', ['Nature of Supply', 'GSTIN of E-Commerce Operator', 'E-Commerce Operator Name', 'Net value of supplies', 'Integrated tax', 'Central tax', 'State/UT tax', 'Cess'], [
    ['Liable to collect tax u/s 52(TCS)', '09AAICA3918J1ZE', 'Amazon', 50000, 0, 1250, 1250, 0]]);
  sh('b2ba', ['GSTIN/UIN of Recipient', 'Receiver Name', 'Original Invoice Number', 'Original Invoice date', 'Revised Invoice Number', 'Revised Invoice date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'E-Commerce GSTIN', 'Rate', 'Taxable Value', 'Cess Amount'], [
    ['09AABCK1234L1Z9', 'Kapda Mill', 'OLD/002', '09-Apr-24', 'OLD/002', '09-Apr-24', 5460, '09-Uttar Pradesh', 'N', '', 'Regular B2B', '', 5, 5200, 0]]);
  sh('hsn', ['HSN', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Rate', 'Taxable Value', 'Integrated Tax Amount', 'Central Tax Amount', 'State/UT Tax Amount', 'Cess Amount'], [
    ['6307', 'Covers', 'NOS-NUMBERS', 900, 0, 5, 359000, 15000, 1000, 1000, 0]]);
  return wb;
}

// The summary PDF: the portal's layout (one heading line per GSTR-1 table, then its rows)
const PDF_JUN = [
  'Form GSTR-1', '[See rule 59(1)]', 'Details of outward supplies of goods or services',
  'Financial year 2024-25', 'Tax period June', '1. GSTIN 09BVHPP4321G1ZJ', '2.(a) Legal name of the registered person VISU TRADER',
  'Description  No. of records  Document type  Value  Integrated tax  Central tax  State/UT tax  Cess',
  '4A - Taxable outward supplies made to registered persons (other than reverse charge supplies) - B2B Regular',
  'Total  2  Invoice  30,000.00  1,800.00  600.00  600.00  0.00',
  '4B - Taxable outward supplies made to registered persons attracting tax on reverse charge - B2B Reverse charge',
  'Total  0  Invoice  0.00  0.00  0.00  0.00  0.00',
  '6A - Exports (with/without payment)', 'EXPWP  Total  1  Invoice  5,000.00  250.00  0.00  0.00  0.00', 'EXPWOP  Total  1  Invoice  2,000.00  0.00  0.00  0.00  0.00',
  '7 - Taxable supplies (Net of debit/ credit notes) to unregistered persons - B2CS (Others)',
  'Net Total  3  Net Value  60,000.00  500.00  1,250.00  1,250.00  0.00',
  '8 - Nil rated, exempted and non GST outward supplies', 'Nil rated  1,000.00', 'Exempted  400.00', 'Non-GST  0.00',
  '9B - Credit/Debit Notes (Registered) - CDNR', 'Credit Note  1  Note  2,000.00  0.00  50.00  50.00  0.00', 'Debit Note  1  Note  1,000.00  0.00  25.00  25.00  0.00',
  'Net Total  2  Note  -1,000.00  0.00  -25.00  -25.00  0.00',
  '9A - Amendment to taxable outward supplies made to registered person in returns of earlier tax periods in table 4',
  'Total  1  Invoice  1,000.00  0.00  25.00  25.00  0.00',
  '12 - HSN-wise summary of outward supplies', '6307  COVERS  NOS  100  95,000.00  5  95,000.00  2,050.00  1,850.00  1,850.00  0.00',
  'Total Liability (Outward supplies other than Reverse charge)  97,000.00  2,550.00  1,825.00  1,825.00  0.00'
];
function pdfJun(jsPDF, lines) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' }); let y = 40;
  doc.setFontSize(8);
  (lines || PDF_JUN).forEach(l => {
    if (y > 800) { doc.addPage(); y = 40; }
    // columns as separate text runs, like the real PDF's table cells
    let x = 30; l.split('  ').forEach(part => { doc.text(part, x, y); x += Math.max(60, doc.getTextWidth(part) + 14); });
    y += 14;
  });
  return new Uint8Array(doc.output('arraybuffer'));
}
const julTotals = { b2b: { T: 12000, I: 0, C: 300, S: 300 }, b2c: { T: 70000, C: 1750, S: 1750 }, cnTax: { T: 2000, C: 50, S: 50 },
  hsn: [{ hsn: '6307', uqc: 'NOS', qty: 300, rt: 5, T: 80000, C: 2000, S: 2000 }] };

module.exports = { GSTIN, aprB2b, aprRest, zipApr, workbookMay, PDF_JUN, pdfJun, julTotals };
