const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
test('sharePdf with group calls the Android bridge with GROUP and no phone number', async () => {
  const calls = [];
  const win = { AndroidBridge: { shareFile: (...a) => calls.push(a) }, document: { createElement: () => ({}) }, FileReader: class { readAsDataURL(){ this.result = 'data:application/pdf;base64,QUJD'; setTimeout(() => this.onload && this.onload(), 0); } }, File: class { constructor(){} }, navigator: {} };
  const src = fs.readFileSync(path.join(__dirname, '..', 'statement-share.js'), 'utf8');
  new Function('window', 'document', 'navigator', 'File', 'FileReader', src)(win, win.document, win.navigator, win.File, win.FileReader);
  const r = await win.vtStatement.sharePdf({ blob: {}, name: 'o.pdf', phone: '9876543210', text: 'hi', group: true });
  assert.strictEqual(r, 'shared');
  assert.strictEqual(calls[0][3], 'GROUP');
});
