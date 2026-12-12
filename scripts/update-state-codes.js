#!/usr/bin/env node
/* Checks the GST state code list against the official e-way bill page and updates the site's copy.
     node scripts/update-state-codes.js            fetch the page, update data/gst-state-codes.json + the generated lists
     node scripts/update-state-codes.js --check    only report (exit 1 if anything differs)
   Run every week by .github/workflows/state-codes.yml, which opens a pull request when something changed —
   tax codes never change on the live site without you approving it.

   Rules: a NEW code on the page is added; a code that DISAPPEARS is reported but kept (old invoices use it);
   a changed official spelling updates "official" only — the name the site shows (e.g. "Odisha", not "ORISSA") stays
   unless the change is a real rename, which is reported for you to decide. Entries marked localOnly (96) are kept.
   The page is only trusted when it looks like the list (≥ 30 rows, 09 = Uttar Pradesh); otherwise nothing changes. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const URL = 'https://docs.ewaybillgst.gov.in/apidocs/state-code.html';
const FILES = { data: 'data/gst-state-codes.json', states: 'billing/assets/indian-states.js', autofill: 'js/visutra-autofill.js' };

const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
// spellings that mean the same place (official page ↔ site)
const SAME = [['orissa', 'odisha'], ['andamanandnicobar', 'andamanandnicobarislands'], ['dadraandnagarhavelianddamananddiu', 'dadraandnagarhavelianddamananddiu'],
  ['pondicherry', 'puducherry'], ['uttaranchal', 'uttarakhand'], ['chattisgarh', 'chhattisgarh'], ['telengana', 'telangana']];
const samePlace = (a, b) => { a = norm(a); b = norm(b); return a === b || SAME.some(([x, y]) => (a === x && b === y) || (a === y && b === x)) || a.startsWith(b) || b.startsWith(a); };
const titleCase = s => String(s).toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(And|Of|The)\b/g, w => w.toLowerCase()).replace(/&/g, 'and');

// <tr><td>9</td><td>UTTAR PRADESH</td></tr> → [{ code:'09', official:'UTTAR PRADESH' }]
function parseOfficial(html) {
  const out = [], re = /<tr[^>]*>\s*<td[^>]*>\s*(?:<[^>]+>\s*)*(\d{1,2})\s*(?:<[^>]+>\s*)*<\/td>\s*<td[^>]*>\s*(?:<[^>]+>\s*)*([^<]+?)\s*(?:<[^>]+>\s*)*<\/td>/gi;
  let m;
  while ((m = re.exec(String(html)))) out.push({ code: m[1].padStart(2, '0'), official: m[2].replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().toUpperCase() });
  const uniq = new Map(); out.forEach(r => { if (!uniq.has(r.code)) uniq.set(r.code, r); });
  return [...uniq.values()];
}
function looksRight(rows) {
  const up = rows.find(r => r.code === '09');
  return rows.length >= 30 && up && samePlace(up.official, 'Uttar Pradesh');
}
// → { codes (new list), changes: [{ type:'added'|'removed'|'spelling'|'rename', code, … }] }
function merge(list, official) {
  const codes = list.map(x => Object.assign({}, x)), byCode = new Map(codes.map(x => [x.code, x])), changes = [];
  official.forEach(o => {
    const have = byCode.get(o.code);
    if (!have) {
      const add = { code: o.code, name: titleCase(o.official), official: o.official, kind: +o.code < 90 ? 'state' : 'other' };   // 9x = Other Territory / Other Country
      codes.push(add); byCode.set(o.code, add); changes.push({ type: 'added', code: o.code, name: add.name });
    } else if (have.official !== o.official) {
      if (samePlace(have.name, o.official) || samePlace(have.official, o.official)) changes.push({ type: 'spelling', code: o.code, from: have.official, to: o.official });
      else changes.push({ type: 'rename', code: o.code, name: have.name, from: have.official, to: o.official });
      have.official = o.official;
    }
  });
  const seen = new Set(official.map(o => o.code));
  codes.forEach(x => { if (!x.localOnly && !seen.has(x.code) && !x.removedFromOfficial) { x.removedFromOfficial = true; changes.push({ type: 'removed', code: x.code, name: x.name }); } });
  codes.forEach(x => { if (seen.has(x.code) && x.removedFromOfficial) delete x.removedFromOfficial; });
  codes.sort((a, b) => a.code.localeCompare(b.code));
  return { codes, changes };
}

/* the generated parts of the two JavaScript files */
function replaceBlock(text, tag, body) {
  const re = new RegExp('(/\\* ' + tag + ':BEGIN[^*]*\\*/)[\\s\\S]*?\\n([ \\t]*)(/\\* ' + tag + ':END \\*/)');
  if (!re.test(text)) throw new Error('marker ' + tag + ' not found');
  return text.replace(re, (all, a, ind, b) => a + '\n' + body + '\n' + ind + b);
}
const q = s => JSON.stringify(s);
function statesBlock(codes) {   // billing: states and UTs only (01–38), as INDIAN_STATES
  const rows = codes.filter(c => c.kind === 'state' && !c.removedFromOfficial);
  const pairs = []; for (let i = 0; i < rows.length; i += 2) pairs.push('  ' + rows.slice(i, i + 2).map(r => `{code:${q(r.code)}, name:${q(r.name)}}`).join(', '));
  return 'const INDIAN_STATES = [\n' + pairs.join(',\n') + '\n];';
}
function autofillBlock(codes) {   // autofill + Finder: every code, including Other Territory / Other Country
  const rows = codes.filter(c => !c.removedFromOfficial), lines = [];
  for (let i = 0; i < rows.length; i += 6) lines.push('    ' + rows.slice(i, i + 6).map(r => `[${q(r.code)}, ${q(r.name)}]`).join(', '));
  return '  const STATES = [\n' + lines.join(',\n') + '\n  ];';
}
function render(codes, files) {
  return { states: replaceBlock(files.states, 'GST-STATES', statesBlock(codes)), autofill: replaceBlock(files.autofill, 'GST-STATES', autofillBlock(codes)) };
}
function summary(changes) {
  if (!changes.length) return 'No change: the official list matches the site.';
  const say = c => c.type === 'added' ? `- **New code ${c.code}** — ${c.name} (added)`
    : c.type === 'removed' ? `- **Code ${c.code} (${c.name}) is no longer on the official page** — kept, check before removing it by hand`
    : c.type === 'rename' ? `- **Code ${c.code} renamed?** official page now says "${c.to}" (was "${c.from}"); the site still shows "${c.name}" — change "name" in ${FILES.data} if it is a real rename`
    : `- Code ${c.code}: official spelling "${c.from}" → "${c.to}" (the name shown on the site is unchanged)`;
  return changes.map(say).join('\n');
}

async function main() {
  const check = process.argv.includes('--check');
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const data = JSON.parse(read(FILES.data));
  const res = await fetch(URL, { headers: { 'User-Agent': 'VISUTRA state-code check (+https://visutra.in)', Accept: 'text/html' } });
  if (!res.ok) throw new Error('official page answered HTTP ' + res.status);
  const official = parseOfficial(await res.text());
  if (!looksRight(official)) throw new Error('the official page did not look like the state list (' + official.length + ' rows) — nothing changed');
  const { codes, changes } = merge(data.codes, official);
  const text = summary(changes);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### GST state codes\n' + text + '\n');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=' + (changes.length ? 'true' : 'false') + '\n');
  if (check) { process.exitCode = changes.length ? 1 : 0; return; }
  if (!changes.length) return;
  data.codes = codes; data.checkedAt = new Date().toISOString().slice(0, 10);
  const out = render(codes, { states: read(FILES.states), autofill: read(FILES.autofill) });
  fs.writeFileSync(path.join(ROOT, FILES.data), JSON.stringify(data, null, 1) + '\n');
  fs.writeFileSync(path.join(ROOT, FILES.states), out.states);
  fs.writeFileSync(path.join(ROOT, FILES.autofill), out.autofill);
  fs.writeFileSync(path.join(ROOT, '.state-codes-changes.md'), text + '\n');
}
module.exports = { parseOfficial, looksRight, merge, render, statesBlock, autofillBlock, replaceBlock, summary, samePlace };
if (require.main === module) main().catch(e => { console.error('State code check failed: ' + e.message); process.exit(2); });
