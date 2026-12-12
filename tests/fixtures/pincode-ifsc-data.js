// Answers in the shape of api.postalpincode.in and ifsc.razorpay.com, for tests (no real network calls).
//   201206  Muradnagar, Ghaziabad (UP) — 3 post offices
//   110001  New Delhi (Delhi)           — "Central Delhi" district
//   400001  Mumbai (Maharashtra)
//   490001  Durg — State spelled "Chattisgarh" as in India Post data
//   999999  does not exist → [{ Status:'Error', PostOffice:null }]
//   HDFC0000001 HDFC Bank, Sandoz House, Mumbai — NEFT/RTGS/IMPS yes, UPI no
//   SBIN0001234 State Bank of India — every mode yes
//   SBIN0000000 → 404 Not Found
const PO = (Name, BranchType, District, State, Block) => ({ Name, BranchType, DeliveryStatus: 'Delivery', Circle: State, District, Division: District, Region: State, Block, State, Country: 'India', Pincode: '' });
const PINS = {
  '201206': [PO('Muradnagar', 'Sub Post Office', 'Ghaziabad', 'Uttar Pradesh', 'Muradnagar'), PO('Ukhlarsi', 'Branch Post Office', 'Ghaziabad', 'Uttar Pradesh', 'Muradnagar'), PO('Duhai', 'Branch Post Office', 'Ghaziabad', 'Uttar Pradesh', 'Muradnagar')],
  '110001': [PO('Connaught Place', 'Sub Post Office', 'Central Delhi', 'Delhi', 'New Delhi'), PO('Parliament House', 'Sub Post Office', 'Central Delhi', 'Delhi', 'New Delhi')],
  '400001': [PO('Mumbai G.P.O.', 'Head Post Office', 'Mumbai', 'Maharashtra', 'Mumbai')],
  '490001': [PO('Durg H.O', 'Head Post Office', 'Durg', 'Chattisgarh', 'Durg')]
};
const IFSC = {
  HDFC0000001: { BANK: 'HDFC Bank', IFSC: 'HDFC0000001', BRANCH: 'SANDOZ HOUSE', ADDRESS: 'SANDOZ HOUSE, DR ANNIE BESANT ROAD, WORLI, MUMBAI 400018', CITY: 'MUMBAI', DISTRICT: 'MUMBAI', STATE: 'MAHARASHTRA',
    CENTRE: 'MUMBAI', CONTACT: '+912261606161', MICR: '400240002', BANKCODE: 'HDFC', SWIFT: 'HDFCINBB', UPI: false, NEFT: true, RTGS: true, IMPS: true },
  SBIN0001234: { BANK: 'State Bank of India', IFSC: 'SBIN0001234', BRANCH: 'GHAZIABAD', ADDRESS: 'MAIN BRANCH, GHAZIABAD', CITY: 'GHAZIABAD', DISTRICT: 'GHAZIABAD', STATE: 'UTTAR PRADESH',
    CENTRE: 'GHAZIABAD', CONTACT: '', MICR: '110002001', BANKCODE: 'SBIN', SWIFT: '', UPI: true, NEFT: true, RTGS: true, IMPS: true }
};
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
function fakeFetch(url) {
  let m = String(url).match(/api\.postalpincode\.in\/pincode\/(\d+)/);
  if (m) {
    const list = PINS[m[1]];
    return resp(200, list ? [{ Message: 'Number of pincode(s) found:' + list.length, Status: 'Success', PostOffice: list.map(p => Object.assign({}, p, { Pincode: m[1] })) }]
      : [{ Message: 'No records found', Status: 'Error', PostOffice: null }]);
  }
  m = String(url).match(/ifsc\.razorpay\.com\/([A-Z0-9]+)/);
  if (m) return IFSC[m[1]] ? resp(200, IFSC[m[1]]) : resp(404, 'Not Found');
  return Promise.reject(new TypeError('Failed to fetch'));
}
module.exports = { PINS, IFSC, fakeFetch };
