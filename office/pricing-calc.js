'use strict';
// Modular pricing math (Node stdlib only; the same formula is mirrored in static/pricing.js for the live calculator).
//   subtotal = base + sum(extra units x rate) + sum(add-ons)
//   price    = subtotal x (1 + urgency% + risk%) x (1 - discount%)
// Estimate services return a range: min_estimate/max_estimate = price x (1 -/+ range_pct%). The owner sets the final price.
// pricing = company/pricing.json (public). internal = company/pricing-internal.json (finance/owner only, optional).
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v, d = 0) => (isNum(v) ? v : d);
const r2 = (v) => Math.round(v);
const pct = (list, id, label) => {
  const x = (list || []).find((i) => i && i.id === id);
  if (!x) throw new Error(`unknown ${label}: ${id}`);
  return x;
};

function estimate(pricing, internal, input) {
  if (!pricing || typeof pricing !== 'object') throw new Error('pricing missing');
  const inp = input || {};
  const svc = (pricing.services || []).find((s) => s && s.id === inp.service_id && s.active !== false);
  if (!svc) throw new Error(`unknown or inactive service: ${inp.service_id}`);
  const lines = [];
  const base = num(svc.listed_price);
  lines.push({ kind: 'base', id: svc.id, label: svc.name_ar, qty: 1, amount: base });

  const given = inp.units && typeof inp.units === 'object' ? inp.units : {};
  const included = svc.included_units && typeof svc.included_units === 'object' ? svc.included_units : {};
  let unitsTotal = 0;
  for (const u of pricing.complexity_units || []) {
    if (!u || u.active === false) continue;
    if (Array.isArray(u.applies_to) && !u.applies_to.includes('*') && !u.applies_to.includes(svc.id)) continue;
    const qty = Number(given[u.id]);
    if (!isNum(qty) || qty < 0) { if (given[u.id] !== undefined) throw new Error(`bad quantity for ${u.id}`); continue; }
    const extra = Math.max(0, qty - num(included[u.id]));
    if (!extra) continue;
    const amount = extra * num(u.price_per_unit);
    unitsTotal += amount;
    lines.push({ kind: 'unit', id: u.id, label: u.name_ar, qty: extra, amount });
  }
  let addonsTotal = 0;
  const projectBase = base + unitsTotal;
  for (const a of Array.isArray(inp.addons) ? inp.addons : []) {
    const def = (pricing.addons || []).find((x) => x && x.id === (a && a.id) && x.active !== false);
    if (!def) throw new Error(`unknown or inactive add-on: ${a && a.id}`);
    let amount;
    if (def.pricing_type === 'percent') amount = projectBase * num(def.percent) / 100;
    else { const q = num(a.qty, 1); if (q < 0) throw new Error('bad add-on qty'); amount = num(def.listed_price) * q; }
    addonsTotal += amount;
    lines.push({ kind: 'addon', id: def.id, label: def.name_ar, qty: num(a.qty, 1), amount });
  }
  const subtotal = base + unitsTotal + addonsTotal;
  const urg = pct(pricing.urgency, inp.urgency || 'normal', 'urgency'), risk = pct(pricing.risk, inp.risk || 'low', 'risk');
  const upliftPct = num(urg.percent) + num(risk.percent);
  const uplift = subtotal * upliftPct / 100;
  const before = subtotal + uplift;
  if (inp.discount_pct != null && !isNum(inp.discount_pct)) throw new Error('discount_pct must be a number');
  const dpct = num(inp.discount_pct);
  if (dpct < 0 || dpct > 100) throw new Error('discount_pct must be 0..100');
  const discount = before * dpct / 100;
  const price = before - discount;
  if (![subtotal, before, discount, price].every(isNum)) throw new Error('amount too large'); // huge quantities must not turn into Infinity/null

  const rules = pricing.discount_rules || {};
  const warnings = [];
  if (dpct > num(rules.max_discount_pct_without_approval, 0)) warnings.push('discount_needs_owner_approval');
  if (dpct > num(rules.max_total_discount_pct, 100)) warnings.push('discount_over_total_cap');

  const out = {
    service_id: svc.id, pricing_type: svc.pricing_type, currency: pricing.currency || 'EGP', lines,
    base: r2(base), units_total: r2(unitsTotal), addons_total: r2(addonsTotal), subtotal: r2(subtotal),
    urgency_pct: num(urg.percent), risk_pct: num(risk.percent), uplift: r2(uplift),
    discount_pct: dpct, discount: r2(discount), price: r2(price), warnings, needs_approval: true,
  };
  if (svc.pricing_type === 'estimate') {
    const rp = num(svc.range_pct, 20);
    out.min_estimate = r2(price * (1 - rp / 100)); out.max_estimate = r2(price * (1 + rp / 100)); out.range_pct = rp;
  }
  if (internal && typeof internal === 'object') out.owner_view = ownerView(svc, internal, out, inp);
  return out;
}

// Floor and margin: only for the owner/finance (needs pricing-internal.json). Never put this in client-facing text.
function ownerView(svc, internal, out, inp) {
  const floorMap = svc.pricing_type === 'estimate' ? internal.min_estimate : internal.min_price;
  const floor = floorMap && isNum(floorMap[svc.id]) ? floorMap[svc.id] : null;
  const low = out.min_estimate != null ? out.min_estimate : out.price;
  const v = { floor, above_floor: floor == null ? null : low >= floor, cost: null, margin_pct: null, target_margin_pct: isNum(internal.target_margin_pct) ? internal.target_margin_pct : null };
  const days = isNum(inp.days) ? inp.days : svc.duration_days;
  if (isNum(internal.internal_cost_per_day) && isNum(days)) {
    v.cost = r2(days * internal.internal_cost_per_day);
    const rev = out.price;
    v.margin_pct = rev > 0 ? Math.round(((rev - v.cost) / rev) * 1000) / 10 : null;
  }
  return v;
}

const INTERNAL_KEYS = ['min_price', 'min_estimate', 'internal_cost_per_day', 'target_margin_pct', 'operating_costs', 'retainer_costs', 'retainer_min_price'];
// Public copy: drops every internal-only key anywhere (defense in depth; pricing.json should not contain them at all).
function stripInternal(v) {
  if (Array.isArray(v)) return v.map(stripInternal);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) if (!INTERNAL_KEYS.includes(k)) o[k] = stripInternal(v[k]); return o; }
  return v;
}
const leaksInternal = (v) => JSON.stringify(v == null ? null : v) !== JSON.stringify(stripInternal(v));

// ---- validation of pricing-internal.json ----
function validateInternal(d, pricing) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['body must be a JSON object'];
  const errs = [];
  const nn = (v) => v == null || (isNum(v) && v >= 0);
  if (!nn(d.internal_cost_per_day)) errs.push('internal_cost_per_day must be null or a number >= 0');
  if (!(d.target_margin_pct == null || (isNum(d.target_margin_pct) && d.target_margin_pct >= 0 && d.target_margin_pct < 100))) errs.push('target_margin_pct must be null or a number 0..99');
  for (const k of ['min_price', 'min_estimate', 'retainer_costs', 'retainer_min_price', 'operating_costs']) {
    const m = d[k];
    if (m == null) continue;
    if (typeof m !== 'object' || Array.isArray(m)) { errs.push(`${k} must be an object`); continue; }
    for (const [id, v] of Object.entries(m)) if (!/^[a-z0-9_-]+$/.test(id) || !nn(v)) errs.push(`${k}.${id} must be null or a number >= 0`);
  }
  if (pricing && Array.isArray(pricing.services) && d.min_price) {
    for (const s of pricing.services) if (isNum(d.min_price[s.id]) && isNum(s.listed_price) && s.pricing_type === 'fixed' && d.min_price[s.id] > s.listed_price) errs.push(`min_price.${s.id} must be <= listed_price`);
  }
  return errs;
}

// Fresh clone: company/pricing-internal.json is local and untracked; seed it from the committed example (never overwrites).
function ensureInternal(internalFile, exampleFile) {
  const fs = require('fs');
  try {
    if (fs.existsSync(internalFile) || !fs.existsSync(exampleFile)) return false;
    fs.copyFileSync(exampleFile, internalFile, fs.constants.COPYFILE_EXCL);
    return true;
  } catch { return false; }
}

// Upgrade an older company/pricing.json in place (laptops keep their own prices; the updater never overwrites it):
// internal-only keys move to pricing-internal.json (merged, never lost) and missing modular sections come from pricing.defaults.json.
function migrate(pubFile, internalFile, defaultsFile, writeFile) {
  const fs = require('fs');
  let pub; try { pub = JSON.parse(fs.readFileSync(pubFile, 'utf-8')); } catch { return false; }
  if (!pub || typeof pub !== 'object' || Array.isArray(pub)) return false;
  const hasLegacy = Array.isArray(pub.services) && pub.services.some((s) => s && Object.prototype.hasOwnProperty.call(s, 'min_price'))
    || (Array.isArray(pub.addons) && pub.addons.some((s) => s && Object.prototype.hasOwnProperty.call(s, 'min_price')))
    || Object.prototype.hasOwnProperty.call(pub, 'internal_cost_per_day');
  const missing = ['complexity_units', 'urgency', 'risk', 'retainers'].filter((k) => !Array.isArray(pub[k]));
  if (!hasLegacy && !missing.length && pub.schema_version >= 2) return false;
  let internal = { schema_version: 1 }; try { internal = JSON.parse(fs.readFileSync(internalFile, 'utf-8')); } catch { /* new file */ }
  internal.min_price = internal.min_price || {};
  for (const sec of ['services', 'addons']) for (const s of Array.isArray(pub[sec]) ? pub[sec] : []) {
    if (s && isNum(s.min_price) && !isNum(internal.min_price[s.id])) internal.min_price[s.id] = s.min_price;
    if (s) delete s.min_price;
  }
  if (!isNum(internal.internal_cost_per_day) && isNum(pub.internal_cost_per_day)) internal.internal_cost_per_day = pub.internal_cost_per_day;
  if (internal.internal_cost_per_day === undefined) internal.internal_cost_per_day = null;
  for (const k of INTERNAL_KEYS) delete pub[k];
  delete pub.internal_cost_note_ar;
  let defs = {}; try { defs = JSON.parse(fs.readFileSync(defaultsFile, 'utf-8')); } catch { /* none */ }
  for (const k of missing) if (Array.isArray(defs[k])) pub[k] = defs[k];
  for (const s of pub.services || []) if (s && !s.included_units) s.included_units = {};
  pub.schema_version = 2;
  writeFile(internalFile, JSON.stringify(internal, null, 2) + '\n'); // internal first: never lose a floor
  writeFile(pubFile, JSON.stringify(pub, null, 2) + '\n');
  return true;
}

const API = { ensureInternal, migrate, estimate, ownerView, stripInternal, leaksInternal, validateInternal, INTERNAL_KEYS };
if (typeof module !== 'undefined' && module.exports) module.exports = API; else if (typeof window !== 'undefined') window.PricingCalc = API; // same formula in the office UI calculator
