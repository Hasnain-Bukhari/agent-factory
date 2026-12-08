import { normalizeEvidence } from './research-sources.mjs';

export const watchCurrencies = ['THB', 'USD', 'EUR', 'GBP', 'SGD'];
const schema = 'https://schema.org/';
const maxBlock = 32 * 1024;
const offerFields = new Set(['@type', 'url', 'price', 'priceCurrency', 'priceValidUntil', 'availability', 'itemCondition']);
const availabilityValues = new Set(['InStock', 'OutOfStock', 'SoldOut']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function watchAmount(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/u.test(value)) return null;
  const [units, fraction = ''] = value.split('.');
  return Number(units) * 100 + Number(fraction.padEnd(2, '0'));
}

function dateTime(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value);
  if (!match || new Date(match[1] + 'Z').toISOString().slice(0, 19) !== match[1]) return null;
  return new Date(value).toISOString();
}

// This reader accepts a small, explicit HTML head. It never looks inside inert
// markup, JavaScript, widgets or body text for a listing.
function listingBlock({ body, type }) {
  if (type !== 'text/html') return null;
  const prefix = /^\uFEFF?[\t\n\f\r ]*(?:<!doctype[\t\n\f\r ]+html[\t\n\f\r ]*>)?/iu;
  const tag = /[\t\n\f\r ]*(?:<!(?:--)(?!>|->)(?:(?!--)[\s\S])*-->|<(\/?[a-z]+)((?:[\t\n\f\r ]+[a-z_:][\w:.-]*(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'\x60=<>]+))?)*[\t\n\f\r ]*)(\/?)>)/iyu;
  tag.lastIndex = prefix.exec(body)[0].length;
  let head = tag.exec(body);
  if (head?.[1]?.toLowerCase() === 'html' && !head[3]) head = tag.exec(body);
  if (head?.[1]?.toLowerCase() !== 'head' || head[3]) return null;
  let block = null;
  for (let match; (match = tag.exec(body));) {
    const name = match[1]?.toLowerCase();
    if (!name || ['meta', 'link', 'base'].includes(name)) continue;
    if (name === '/head' && !match[2].trim() && !match[3]) {
      return /application\/ld\+json/iu.test(body.slice(tag.lastIndex)) ? null : block;
    }
    if (match[3] || !['script', 'style', 'title'].includes(name)) return null;
    const closing = new RegExp('</' + name + '(?=[\\t\\n\\f\\r />])', 'igu');
    closing.lastIndex = tag.lastIndex;
    const end = closing.exec(body);
    if (!end) return null;
    const cleanEnd = /[\t\n\f\r ]*>/yu;
    cleanEnd.lastIndex = closing.lastIndex;
    if (!cleanEnd.exec(body)) return null;
    const content = body.slice(tag.lastIndex, end.index);
    tag.lastIndex = cleanEnd.lastIndex;
    if (name !== 'script') continue;
    if (/<!--|<\/script\b/iu.test(content) || match[2].includes('&')) return null;
    if (!/application\/ld\+json/iu.test(match[2])) continue;
    if (block !== null || !/^\s+type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')\s*$/iu.test(match[2])) return null;
    block = content;
  }
  return null;
}

function listingObject(block) {
  if (!block || block.length > maxBlock) return null;
  // Reject duplicate JSON keys before interpreting an otherwise valid block.
  const keys = [];
  for (const [token, key] of block.matchAll(/("(?:[^"\\]|\\.)*")\s*(?=:)|"(?:[^"\\]|\\.)*"|[{}]/gsu)) {
    if (token === '{') keys.push(new Set());
    else if (token === '}') keys.pop();
    else if (key) {
      const name = JSON.parse(key);
      if (!keys.length || keys.at(-1).has(name)) return null;
      keys.at(-1).add(name);
    }
    if (keys.length > 24) return null;
  }
  return JSON.parse(block, (key, value, context) =>
    key === 'price' && typeof value === 'number' ? context.source : value);
}

function expectedName(actual, expected) {
  return typeof actual === 'string' && !/[\p{Cc}\p{Cf}]/u.test(actual) && normalizeEvidence(actual) === expected;
}

export function listingEvidence(response, spec, startedAt, checkedAt) {
  let listing;
  try { listing = listingObject(listingBlock(response)); }
  catch { return null; }
  if (!object(listing) || !['https://schema.org', schema].includes(listing['@context']) || listing.url !== spec.url
    || ['@graph', '@included', '@reverse'].some(key => Object.hasOwn(listing, key))) return null;
  if (spec.kind === 'announcement') {
    if (listing['@type'] !== 'NewsArticle' || !expectedName(listing.headline, spec.label)) return null;
    let publishedAt;
    try { publishedAt = dateTime(listing.datePublished); }
    catch { return null; }
    if (!publishedAt || publishedAt > checkedAt) return null;
    return { matched: publishedAt >= startedAt, publishedAt };
  }
  if (listing['@type'] !== 'Product' || !expectedName(listing.name, spec.label)
    || ['hasVariant', 'isVariantOf'].some(key => Object.hasOwn(listing, key))) return null;
  const offer = listing.offers;
  if (!object(offer) || offer['@type'] !== 'Offer' || offer.url !== spec.url
    || Object.keys(offer).some(key => !offerFields.has(key))
    || (Object.hasOwn(offer, 'itemCondition') && offer.itemCondition !== schema + 'NewCondition')) return null;
  const availability = typeof offer.availability === 'string' && offer.availability.startsWith(schema)
    ? offer.availability.slice(schema.length) : null;
  if (!availabilityValues.has(availability)) return null;
  if (Object.hasOwn(offer, 'priceValidUntil')) {
    const date = offer.priceValidUntil;
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/u.test(date)
      || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date
      || date + 'T10:00:00.000Z' <= checkedAt) return null;
  }
  if (spec.kind === 'availability') return { matched: availability === 'InStock' };
  const amount = watchAmount(offer.price);
  if (spec.lower && spec.amount === null) {
    return amount !== null && availability === 'InStock' && watchCurrencies.includes(offer.priceCurrency)
      ? { amount, currency: offer.priceCurrency } : null;
  }
  if (offer.priceCurrency !== spec.currency || amount === null) return null;
  return { matched: availability === 'InStock' && (spec.lower ? amount < spec.amount : amount <= spec.amount), amount };
}
