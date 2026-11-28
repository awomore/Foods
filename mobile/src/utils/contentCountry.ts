import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocales } from 'expo-localization';
import { countryByIso } from '../constants/countries';

/**
 * "Content location": the country the feed and discover show when the phone
 * shares no precise location, like X's Explore location. The customer can pick
 * one in Account → Content location; until they do it follows the phone's
 * region. The server falls back to the account's phone country, then to
 * worldwide, and tells the app which it used (`scope` on the response).
 */
const KEY = 'content_country';
let chosen: string | null | undefined; // undefined: not read from storage yet
const listeners = new Set<() => void>();

function deviceRegion(): string | null {
  try { return getLocales()[0]?.regionCode?.toUpperCase() ?? null; } catch { return null; }
}

/** The country the customer picked, or null for automatic. */
export async function getChosenContentCountry(): Promise<string | null> {
  if (chosen === undefined) {
    try { chosen = (await AsyncStorage.getItem(KEY)) || null; } catch { chosen = null; }
  }
  return chosen;
}

/** What to send as ?country=: the chosen country, else the phone's region. */
export async function contentCountryParam(): Promise<string | null> {
  return (await getChosenContentCountry()) ?? deviceRegion();
}

/** Pick a country, or null to follow the phone again. Screens listening reload. */
export async function setContentCountry(iso: string | null): Promise<void> {
  chosen = iso;
  try {
    if (iso) await AsyncStorage.setItem(KEY, iso);
    else await AsyncStorage.removeItem(KEY);
  } catch {}
  listeners.forEach(fn => fn());
}

export function onContentCountryChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** A country's name in the app's language, falling back to English. */
export function countryName(iso: string | null | undefined, lang?: string): string {
  if (!iso) return '';
  try {
    const DN = (Intl as any).DisplayNames;
    if (DN && lang) {
      const name = new DN([lang], { type: 'region' }).of(iso);
      if (name && name !== iso) return name;
    }
  } catch {}
  return countryByIso(iso)?.name ?? iso;
}

/** Shape of `scope` on /feed/home and /discover responses. */
export interface ContentScope {
  type: 'nearby' | 'country' | 'worldwide';
  country: string | null;
}
