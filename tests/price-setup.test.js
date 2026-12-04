// Marketplace Price Setup: SQL (tables, RLS, seed) + the price engine inside billing/price-setup.html
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { Pool } = require('pg');
const pool = new Pool({ database: process.env.PGDATABASE_TEST || 'visutra_test', max: 5 });

const A = { uid: '0000000a-0000-0000-0000-00000000000a', email: 'ps-a@example.com' };
const B = { uid: '0000000b-0000-0000-0000-00000000000b', email: 'ps-b@example.com' };
const ADMIN = { uid: '0000000c-0000-0000-0000-00000000000c', email: 'ps-admin@example.com' };

async function as(who, sql, params) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: who.uid, email: who.email, role: 'authenticated' })]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r.rows;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
function loadEngine() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'billing', 'price-setup.html'), 'utf8');
  const start = html.indexOf('const PSEngine = (function');
  const end = html.indexOf('})();', start) + 5;
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(html.slice(start, end) + ';this.PSEngine = PSEngine;', ctx);
  return ctx.PSEngine;
}

test.before(async () => {
  await pool.query(fs.readFileSync(path.join(__dirname, '..', 'supabase', 'price-setup.sql'), 'utf8'));
  await pool.query(fs.readFileSync(path.join(__dirname, '..', 'supabase', 'price-setup.sql'), 'utf8')); // re-runnable
  for (const u of [A, B, ADMIN]) await pool.query('insert into auth.users(id,email) values($1,$2) on conflict do nothing', [u.uid, u.email]);
  await pool.query("update public.account_approvals set status='APPROVED' where uid = any($1::uuid[])", [[A.uid, B.uid, ADMIN.uid]]);
  await pool.query('insert into public.store_admins(email) values($1) on conflict do nothing', [ADMIN.email]);
});
// Clean up: these tables point at auth.users, which later test files empty with TRUNCATE.
test.after(async () => {
  await pool.query(`drop table if exists public.sku_cost_history, public.sku_platform, public.sku_master, public.platform_settings,
    public.return_rules, public.ship_rates, public.fee_rules cascade;
    drop function if exists public.ps_check_sku_owner() cascade; drop function if exists public.ps_touch() cascade;
    delete from public.store_admins where email = '${ADMIN.email}';
    delete from public.account_approvals where uid = any('{${A.uid},${B.uid},${ADMIN.uid}}'::uuid[]);
    delete from auth.users where id = any('{${A.uid},${B.uid},${ADMIN.uid}}'::uuid[]);`);
  await pool.end();
});

test('seed data loads once, every row has a source, and re-running does not duplicate', async () => {
  const r = await pool.query(`select (select count(*) from fee_rules where user_id is null) f, (select count(*) from ship_rates where user_id is null) s,
    (select count(*) from return_rules where user_id is null) r, (select count(*) from platform_settings where user_id is null) p,
    (select count(*) from fee_rules where source is null) + (select count(*) from ship_rates where source is null) + (select count(*) from return_rules where source is null) nosrc`);
  assert.deepEqual(r.rows[0], { f: '53', s: '252', r: '59', p: '4', nosrc: '0' });
});

test('RLS: everyone reads defaults; only admins change them; SKUs are private', async () => {
  assert.equal((await as(A, 'select count(*)::int n from fee_rules'))[0].n >= 53, true);
  await assert.rejects(as(A, "insert into fee_rules(user_id,platform,fee_type,pct) values (null,'amazon','referral',9)"), /row-level security/);
  assert.equal((await as(A, "update fee_rules set pct = 1 where user_id is null returning id")).length, 0);
  await as(A, "insert into fee_rules(user_id,platform,fee_type,pct) values ($1,'amazon','referral',9)", [A.uid]);
  assert.equal((await as(B, 'select count(*)::int n from fee_rules where user_id is not null'))[0].n, 0, 'B cannot see A overrides');
  const [sku] = await as(A, "insert into sku_master(side,sku,product_cost) values ('seller','PS-TEST-1',120) returning id");
  assert.equal((await as(B, 'select count(*)::int n from sku_master'))[0].n, 0);
  await assert.rejects(as(B, "insert into sku_platform(user_id,sku_id,platform) values ($1,$2,'amazon')", [B.uid, sku.id]), /does not belong/);
  const upd = await as(ADMIN, "update fee_rules set note = note where user_id is null and fee_type = 'closing' returning id");
  assert.ok(upd.length > 0, 'admin edits global defaults');
  await as(ADMIN, "insert into platform_settings(user_id,platform,rounding) values ($1,'common','x99') on conflict (user_id, platform) do update set rounding = excluded.rounding", [ADMIN.uid]);
});

test('engine: hand-checked Flipkart price, return load and rounding', async () => {
  const E = loadEngine();
  const raw = { fee: (await pool.query('select * from fee_rules where user_id is null')).rows, ship: (await pool.query('select * from ship_rates where user_id is null')).rows,
    ret: (await pool.query('select * from return_rules where user_id is null')).rows, set: (await pool.query('select * from platform_settings where user_id is null')).rows };
  const num = rows => rows.map(r => { const o = {}; for (const k in r) o[k] = (typeof r[k] === 'string' && /^-?\d+(\.\d+)?$/.test(r[k])) ? +r[k] : r[k]; return o; });
  const rates = { fee: E.mergeRows('fee_rules', num(raw.fee)), ship: E.mergeRows('ship_rates', num(raw.ship)), ret: E.mergeRows('return_rules', num(raw.ret)) };
  const settings = E.mergeSettings(num(raw.set));
  const input = { l_cm: 30, b_cm: 25, h_cm: 4, dead_wt_g: 450, product_cost: 120, packing_cost: 10, label_cost: 2, ads_cost: 10, other_cost: 0, gst_rate: 5,
    target_type: 'amt', target_value: 60, return_pct: 10, rto_pct: 5, damage_pct: 2, unsellable_pct: 2, repack_cost: 5, cat_map: { flipkart: 'home_kitchen_furniture', amazon_refund: 'general' } };
  const r = E.runPlatform('flipkart', input, rates, settings);
  assert.equal(r.wt.charge, 600, 'volumetric 30×25×4/5000 = 600 g beats 450 g dead');
  assert.equal(r.price, 379, 'exact 375.29 rounded up to ₹x9');
  // fixed ₹10 + collection 50/50 (2% / 2.5%) = 18.53; ship 85; +18% GST
  assert.equal(E.r2(r.ev.feeBase), 18.53);
  assert.equal(E.r2(r.ev.returnLoad), 33.35, '(10%×222.40 + 5%×122.10) ÷ 85%');
  assert.ok(r.ev.profit >= 60);
  const a = E.runPlatform('amazon', input, rates, settings);
  assert.equal(a.ev.shipBase, 97, '600 g national Standard: 72 + 25');
  assert.ok(a.price > 300 && a.price <= 500);
  assert.ok(a.ev.ret.lines.some(l => /refund fee/.test(l.label) && E.r2(l.cost) === 82.6), 'Amazon standard refund fee ₹70 (₹301–500) + 18% GST');
  // a rate that isn't in the tables is flagged, not hidden (Amazon Easy Ship stops at 12 kg)
  assert.ok(E.runPlatform('amazon', Object.assign({}, input, { dead_wt_g: 13000 }), rates, settings).warnings.some(w => /forward shipping rate for 13000 g/.test(w)));
  // commission slab at ₹1,000 pushes the price up and raises a slab alert
  const big = E.runPlatform('flipkart', Object.assign({}, input, { l_cm: 20, b_cm: 15, h_cm: 3, dead_wt_g: 400, product_cost: 700, ads_cost: 0, return_pct: 8, rto_pct: 4, damage_pct: 0, unsellable_pct: 0, repack_cost: 0, target_type: 'pct', target_value: 15 }), rates, settings);
  // 15% of ₹700 product cost = ₹105 target → lowest ₹x9 price that reaches it
  assert.ok(big.ev.profit >= 105 - 0.001);
  assert.ok(E.evaluate(big.ctx, big.price - 10).profit < 105, 'not a rupee-ending higher than needed');
  assert.ok(big.price > 1000, 'the 15% commission slab above ₹1,000 forces the price up');
  assert.ok(big.alerts.some(x => /crosses the ₹1,000 fee slab — ₹999/.test(x.text)));
  // extra cost lines: all add to cost; only "lost on return" ones are lost again on a return / RTO
  const withX = Object.assign({}, input, { extra_costs: [{ name: 'Transport', amt: 5, lost: false }, { name: 'Poly bag', amt: 3, lost: true }, { name: '', amt: 0 }] });
  const rx = E.runPlatform('flipkart', withX, rates, settings);
  const drop = E.evaluate(r.ctx, 379).profit - E.evaluate(rx.ctx, 379).profit;
  assert.equal(E.r2(drop), E.r2(8 + (0.10 * 3 + 0.05 * 3) / 0.85), '₹8 per order + poly bag lost on 10% returns & 5% RTO');
  assert.ok(rx.ev.ret.lines.some(l => l.label === 'Poly bag lost') && !rx.ev.ret.lines.some(l => /Transport/.test(l.label)));
  assert.equal(rx.price, 389);
  // Meesho 2026 rate card (PDF): 0–500 g national ₹75 + 18% = ₹88.50; one return ₹157 + 18% = ₹185.26; RTO ₹0 courier fee
  const small = Object.assign({}, input, { l_cm: 20, b_cm: 15, h_cm: 3, dead_wt_g: 400, damage_pct: 0, unsellable_pct: 0, repack_cost: 0, packing_cost: 0, label_cost: 0 });
  const m = E.runPlatform('meesho', small, rates, settings);
  assert.equal(m.wt.charge, 400);
  assert.equal(E.r2(m.ev.shipBase + m.ev.shipGst), 88.5);
  assert.equal(E.r2(m.ev.ret.lines.find(l => l.label === 'Reverse shipping').cost), 185.26);
  assert.equal(m.ev.rto.total, 0, 'RTO: no courier fee, nothing else lost when packing is ₹0');
  assert.equal(m.warnings.length, 0);
  const m2 = E.runPlatform('meesho', Object.assign({}, small, { dead_wt_g: 2600 }), rates, settings);   // 2,600 g → 2.5–3 kg slab: ₹150 + 2 × ₹25
  assert.equal(E.r2(m2.ev.shipBase), 200);
  // Amazon Easy Ship weight handling (STEP × zone) — Amazon's own calculator: 450 g national Standard = ₹72 (₹84.96 with GST)
  const amzIn = Object.assign({}, small, { dead_wt_g: 450, l_cm: 10, b_cm: 10, h_cm: 10 });
  const ws = (step, zone, g) => { const st = JSON.parse(JSON.stringify(settings)); st.amazon.step_level = step; st.common.zone_mode = 'national';
    if (zone !== 'national') { st.common.zone_mode = 'mix'; st.common.zone_mix = { local: zone === 'local' ? 100 : 0, regional: zone === 'regional' ? 100 : 0, national: 0 }; }
    return E.runPlatform('amazon', Object.assign({}, amzIn, { dead_wt_g: g }), rates, st).ev; };
  assert.equal(E.r2(ws('standard', 'national', 450).shipBase + ws('standard', 'national', 450).shipGst), 84.96);
  assert.equal(ws('basic', 'national', 1200).shipBase, 128, '76 + 25 + 27');
  assert.equal(ws('premium', 'local', 6500).shipBase, 123, '34 + 13 + 4×15 + 2×8');
  assert.equal(ws('standard', 'regional', 800).shipBase, 68, '51 + 17');
  // refund fee: Premium = Advanced
  const refund = ev => ev.ret.lines.find(l => /refund fee/.test(l.label));
  const prem = ws('premium', 'national', 450), adv = ws('advanced', 'national', 450);
  assert.match(refund(prem).label, /general, premium/);
  assert.equal(prem.sp, adv.sp); assert.equal(refund(prem).amt, refund(adv).amt);
  // Buyer pays shipping: customer pays the platform's shipping + GST on top; returns stay the seller's cost
  for (const p of ['amazon', 'flipkart', 'meesho']) {
    const off = E.runPlatform(p, small, rates, settings), on = E.runPlatform(p, Object.assign({}, small, { buyer_ship: true }), rates, settings);
    const shipCash = off.ev.shipBase + off.ev.shipGst;
    assert.equal(on.ctx.buyerShip, Math.ceil(shipCash - 1e-9), p + ': buyer shipping = platform shipping incl. GST');
    assert.ok(on.price < off.price, p + ': item price is lower');
    assert.equal(E.r2(on.ev.ret.total), E.r2(E.evaluate(off.ctx, on.ev.sp).ret.total), p + ': return / RTO cost unchanged — paid by the seller');
    assert.ok(on.ev.profit >= small.target_value - 0.01);
    assert.equal(off.alt.price, on.price, p + ': the card shows the other option');
  }
  // Profit % = profit ÷ product cost: ₹100 product + 50% target = ₹50 target (same price); % shown = profit ÷ cost
  for (const p of ['amazon', 'flipkart', 'meesho']) for (const bs of [false, true]) {
    const c100 = Object.assign({}, small, { product_cost: 100, buyer_ship: bs });
    const pc = E.runPlatform(p, Object.assign({}, c100, { target_type: 'pct', target_value: 50 }), rates, settings);
    const rs = E.runPlatform(p, Object.assign({}, c100, { target_type: 'amt', target_value: 50 }), rates, settings);
    assert.equal(pc.price, rs.price, p + ': 50% of a ₹100 product = ₹50 profit');
    assert.ok(pc.ev.profit >= 50 - 0.001);
    assert.equal(E.r2(pc.ev.margin), E.r2(pc.ev.profit / 100 * 100), p + ': Profit % = profit ÷ product cost');
    assert.equal(E.r2(pc.ev.marginPrice), E.r2(pc.ev.profit / (pc.price + pc.ctx.buyerShip) * 100));
  }
  assert.equal(E.runPlatform('meesho', Object.assign({}, small, { buyer_ship: true }), rates, settings).ctx.buyerShip, 89, 'Meesho 0–500 g national ₹75 + 18% = ₹88.50 → ₹89');
  assert.equal(E.runPlatform('meesho', Object.assign({}, input, { return_pct: 70, rto_pct: 30 }), rates, settings).error, 'Return % + RTO % (+ buffer) must be below 100%.');
});
