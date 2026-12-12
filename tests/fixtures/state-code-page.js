// The official page's table as it was on 12 Dec 2026 (https://docs.ewaybillgst.gov.in/apidocs/state-code.html), in its HTML shape.
const ROWS = [[1, 'JAMMU AND KASHMIR'], [2, 'HIMACHAL PRADESH'], [3, 'PUNJAB'], [4, 'CHANDIGARH'], [5, 'UTTARAKHAND'], [6, 'HARYANA'], [7, 'DELHI'], [8, 'RAJASTHAN'],
  [9, 'UTTAR PRADESH'], [10, 'BIHAR'], [11, 'SIKKIM'], [12, 'ARUNACHAL PRADESH'], [13, 'NAGALAND'], [14, 'MANIPUR'], [15, 'MIZORAM'], [16, 'TRIPURA'], [17, 'MEGHALAYA'],
  [18, 'ASSAM'], [19, 'WEST BENGAL'], [20, 'JHARKHAND'], [21, 'ORISSA'], [22, 'CHHATTISGARH'], [23, 'MADHYA PRADESH'], [24, 'GUJARAT'],
  [26, 'DADRA AND NAGAR HAVELI &amp; DAMAN AND DIU'], [27, 'MAHARASHTRA'], [29, 'KARNATAKA'], [30, 'GOA'], [31, 'LAKSHADWEEP'], [32, 'KERALA'], [33, 'TAMIL NADU'],
  [34, 'PUDUCHERRY'], [35, 'ANDAMAN AND NICOBAR'], [36, 'TELANGANA'], [37, 'ANDHRA PRADESH'], [38, 'LADAKH'], [97, 'OTHER TERRITORY'], [99, 'OTHER COUNTRY']];
const page = rows => `<html><head><title>State Codes</title></head><body><div id="content"><h3>State Code List</h3>
<table class="table"><thead><tr><td><strong>Code</strong></td><td><strong>State Name</strong></td></tr></thead><tbody>
${rows.map(([c, n]) => `<tr>\n  <td>${c}</td>\n  <td>${n}</td>\n</tr>`).join('\n')}
</tbody></table></div></body></html>`;
module.exports = { ROWS, page };
