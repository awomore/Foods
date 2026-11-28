'use strict';

const { normalizeCountry, countryForPhone, countriesInMarket } = require('./countries');

/**
 * Where the feed and discover look for creators, X-style:
 *
 *   1. nearby     — the viewer shared a precise location (lat/lng): radius search.
 *   2. country    — no precise location: the country the viewer chose in the
 *                   app ("Content location"), else their phone's region (both
 *                   arrive as ?country=), else the signed-in account's phone
 *                   country.
 *   3. worldwide  — nothing above is known, or the country has nothing to show
 *                   (the caller falls back and says so; see `widen`).
 *
 * `market` is every country that shares the viewer's calling code (US + CA),
 * since a creator's country comes from their phone number.
 */
function resolveFeedScope(req, { hasGeo }) {
  if (hasGeo) return { type: 'nearby', country: null, market: [] };
  const country = normalizeCountry(req.query.country) ?? countryForPhone(req.user?.phone);
  if (country) return { type: 'country', country, market: countriesInMarket(country) };
  return { type: 'worldwide', country: null, market: [] };
}

/** The scope to retry with when a country turned up nothing. */
function widen(scope) {
  return { type: 'worldwide', country: scope.country, market: [] };
}

/** What the response tells the app, so it can say "Showing kitchens in …". */
function publicScope(scope) {
  return { type: scope.type, country: scope.country };
}

module.exports = { resolveFeedScope, widen, publicScope };
