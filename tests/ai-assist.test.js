const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
global.window = {}; global.document = {};
new Function('window', 'document', fs.readFileSync(path.join(__dirname, '..', 'ai-assist.js'), 'utf8'))(global.window, global.document);
const ai = global.window.vtAI;
test('match: finds the closest product by words, ignores unrelated', () => {
  const list = [{ id: 1, name: 'Non Woven Febric' }, { id: 2, name: 'Bedsheet Printed' }, { id: 3, name: 'PVC Clear' }];
  assert.strictEqual(ai.match('Non woven febric', list).id, 1);
  assert.strictEqual(ai.match('PVC clear', list).id, 3);
  assert.strictEqual(ai.match('bedsheet printed 72x95', list).id, 2);
  assert.strictEqual(ai.match('Steel rod', list), null);
});
