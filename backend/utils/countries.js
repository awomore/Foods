'use strict';

// Country by calling code, for the countries the app signs people up in
// (mobile/src/constants/countries.ts and mobile/src/i18n/countries.ts; keep
// them in step). Used to place a creator in a country, and to scope the feed
// to the viewer's country when they share no precise location, the way X
// falls back to your account's or connection's country.
const DIAL_BY_COUNTRY = {
  AE: '971', AO: '244', AR: '54',  AT: '43',  AU: '61',  BD: '880', BE: '32',
  BF: '226', BJ: '229', BR: '55',  BW: '267', CA: '1',   CD: '243', CH: '41',
  CI: '225', CL: '56',  CM: '237', CN: '86',  CO: '57',  CU: '53',  CV: '238',
  CZ: '420', DE: '49',  DK: '45',  DZ: '213', EC: '593', EG: '20',  ES: '34',
  ET: '251', FI: '358', FR: '33',  GA: '241', GB: '44',  GH: '233', GM: '220',
  GN: '224', GR: '30',  GT: '502', HK: '852', HU: '36',  ID: '62',  IE: '353',
  IL: '972', IN: '91',  IT: '39',  JM: '1876', JP: '81', KE: '254', KR: '82',
  KW: '965', LR: '231', LY: '218', MA: '212', MG: '261', ML: '223', MW: '265',
  MX: '52',  MY: '60',  MZ: '258', NA: '264', NE: '227', NG: '234', NL: '31',
  NO: '47',  NZ: '64',  PE: '51',  PH: '63',  PK: '92',  PL: '48',  PT: '351',
  QA: '974', RO: '40',  RU: '7',   RW: '250', SA: '966', SD: '249', SE: '46',
  SG: '65',  SK: '421', SL: '232', SN: '221', SO: '252', TG: '228', TH: '66',
  TN: '216', TR: '90',  TT: '1868', TZ: '255', UA: '380', UG: '256', US: '1',
  VE: '58',  VN: '84',  ZA: '27',  ZM: '260', ZW: '263',
};

// Longest prefix first, so +1876 (Jamaica) wins over +1. The US and Canada
// share +1 and a number alone cannot tell them apart: +1 is filed as US, and
// countriesInMarket() treats the two as one market so neither loses the other.
const PREFIXES = Object.entries(DIAL_BY_COUNTRY)
  .filter(([iso]) => iso !== 'CA')
  .map(([iso, dial]) => ['+' + dial, iso])
  .sort((a, b) => b[0].length - a[0].length);

/** An ISO-3166 alpha-2 code we know, upper-cased, or null. */
function normalizeCountry(code) {
  const c = String(code ?? '').trim().toUpperCase();
  return DIAL_BY_COUNTRY[c] ? c : null;
}

/**
 * The country of a phone number, or null when it carries no calling code we
 * know. A local-format number ("0802…") has none: like the currency default,
 * it is placed in Nigeria, where every such account signed up.
 */
function countryForPhone(phone) {
  const digits = String(phone ?? '').replace(/[^\d+]/g, '');
  if (!digits) return null;
  if (digits.startsWith('0')) return 'NG';
  const e164 = digits.startsWith('+') ? digits : '+' + digits;
  for (const [prefix, iso] of PREFIXES) {
    if (e164.startsWith(prefix)) return iso;
  }
  return null;
}

/** Every country that shares a calling code with `iso` (CA → CA, US). */
function countriesInMarket(iso) {
  const dial = DIAL_BY_COUNTRY[iso];
  if (!dial) return [];
  return Object.keys(DIAL_BY_COUNTRY).filter(c => DIAL_BY_COUNTRY[c] === dial);
}

module.exports = { DIAL_BY_COUNTRY, normalizeCountry, countryForPhone, countriesInMarket };
