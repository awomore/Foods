import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, ActivityIndicator, FlatList, Image, BackHandler,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useTranslation } from 'react-i18next';
import {
  searchApi, type SearchResult, type SearchResults,
  type SearchSuggestion, type SearchEntityType, type SearchTrending, type SearchHistoryItem,
} from '../../src/api/search';
import { useAuth } from '../../src/context/AuthContext';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { Fonts, Spacing, Radius, Shadow, FontSize } from '../../src/constants/theme';
import { relativeTime } from '../../src/utils/format';
import Avatar from '../../src/components/ui/Avatar';
import DishPhoto from '../../src/components/ui/DishPhoto';
import { type CreatorType, CREATOR_TYPE_LABELS } from '../../src/types';
import { discoverApi } from '../../src/api/discover';
import type { CookCard, MenuItem } from '../../src/api/cooks';
import { fmtMoney } from '../../src/utils/fx';
import { sellableSearchResults } from '../../src/utils/digitalSales';

const FILTER_TABS: { key: SearchEntityType | 'all'; i18nKey: string; icon: string }[] = [
  { key: 'all',            i18nKey: 'search.all',      icon: 'apps-outline' },
  { key: 'cook',           i18nKey: 'search.creators', icon: 'person-outline' },
  { key: 'dish',           i18nKey: 'search.dishes',   icon: 'restaurant-outline' },
  { key: 'course',         i18nKey: 'search.courses',  icon: 'school-outline' },
  { key: 'digital_product',i18nKey: 'search.store',    icon: 'bag-outline' },
  { key: 'service',        i18nKey: 'search.services', icon: 'calendar-number-outline' },
  { key: 'weekly_menu',    i18nKey: 'search.menus',    icon: 'calendar-outline' },
];

const CUISINE_KEYS = [
  { key: 'nigerian' },
  { key: 'rice' },
  { key: 'grills' },
  { key: 'pastries' },
  { key: 'healthy' },
  { key: 'soups' },
  { key: 'seafood' },
  { key: 'desserts' },
];

// `en` is what gets searched: dish titles are written in English, so searching
// the translated label ("Gebäck") would find nothing.
const getCuisineChips = (t: any) => CUISINE_KEYS.map(c => ({
  ...c,
  label: t(`search.cuisine_${c.key}`),
  en: t(`search.cuisine_${c.key}`, { lng: 'en' }) as string,
}));

const CREATOR_TYPE_KEYS = [
  'all', 'home_cook', 'chef', 'pastry_chef', 'baker', 'mixologist', 'caterer', 'culinary_instructor', 'food_brand',
] as const;

const getCreatorTypeFilters = (t: any) => CREATOR_TYPE_KEYS.map(k => ({
  key: k as CreatorType | 'all',
  label: t(`search.type_${k}`),
}));

// Browse filters — carried over from the old Discover tab when the two search
// screens were merged. These hit /discover, not /search: they are a filtered
// browse with no query, so they keep their own endpoint and their own results.
const BROWSE_FILTERS: { key: string; i18nKey: string; icon: string; params: Record<string, unknown> }[] = [
  { key: 'open',   i18nKey: 'discover.open_now',       icon: 'radio-outline',      params: { available_now: true } },
  { key: 'new',    i18nKey: 'discover.new_creators',   icon: 'sparkles-outline',   params: { new_creators: true } },
  { key: 'health', i18nKey: 'discover.health_kitchen', icon: 'leaf-outline',       params: { health: true } },
  { key: 'budget', i18nKey: 'discover.budget',         icon: 'pricetag-outline',   params: { max_price: 4000 } },
  { key: 'rated',  i18nKey: 'discover.high_rated',     icon: 'star-outline',       params: { sort: 'rating' } },
];

type BrowseDish = MenuItem & { cook_name: string; cook_id: string };

/** Map /discover rows onto the SearchResult shape the result cards already render. */
function cookToResult(c: CookCard): any {
  return {
    id: c.id,
    entity_type: 'cook',
    name: c.display_name,
    image: c.avatar_url,
    description: c.bio,
    rating: c.average_rating,
    creator_types: c.creator_types,
    food_safety_verified: c.food_safety_verified,
    platform_follower_count: c.platform_follower_count,
  };
}

function dishToResult(d: BrowseDish): any {
  return {
    id: d.id,
    entity_type: 'dish',
    name: d.title,
    image: d.photos?.[0] ?? null,
    description: d.description,
    price: d.unit_price,
    currency_code: d.currency_code,
    dietary_labels: d.dietary_labels,
    cook_id: d.cook_id,
    cook_name: d.cook_name,
  };
}

export default function SearchScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const C = useColors();
  const { t } = useTranslation();
  const styles = useMemo(() => makeStyles(C), [C]);
  const cuisineChips = useMemo(() => getCuisineChips(t), [t]);
  const creatorTypeFilters = useMemo(() => getCreatorTypeFilters(t), [t]);
  const inputRef = useRef<TextInput>(null);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchEntityType | 'all'>('all');
  const [creatorTypeFilter, setCreatorTypeFilter] = useState<CreatorType | 'all'>('all');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [trending, setTrending] = useState<SearchTrending[]>([]);
  const [recent, setRecent] = useState<SearchHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'searching' | 'results' | 'browse'>('idle');
  const [showCreatorTypeFilter, setShowCreatorTypeFilter] = useState(false);
  const [activeCuisine, setActiveCuisine] = useState<string | null>(null);
  const [browseFilter, setBrowseFilter] = useState<string | null>(null);
  const [browseResults, setBrowseResults] = useState<any[]>([]);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load trending + recent on mount. This is a tab, not a pushed screen, so it
  // must not grab focus and throw the keyboard up every time it is selected.
  useEffect(() => {
    searchApi.trending().then(r => setTrending(r?.trending ?? [])).catch(() => {});
    if (user?.id) {
      searchApi.recent(user.id).then(r => setRecent(r?.recent ?? [])).catch(() => {});
    }
  }, []);

  // Back out of results/browse to the idle screen. This is a tab, so there is
  // no navigation stack to pop: without this the only way back from a chip or
  // a search was to find the small Clear/✕ control or tap a different chip.
  const resetToIdle = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    inputRef.current?.blur();
    setQuery('');
    setResults(null);
    setSuggestions([]);
    setShowSuggestions(false);
    setBrowseFilter(null);
    setBrowseResults([]);
    setActiveCuisine(null);
    setPhase('idle');
  }, []);

  // Android's back button does the same before it leaves the tab.
  useFocusEffect(useCallback(() => {
    if (phase === 'idle') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { resetToIdle(); return true; });
    return () => sub.remove();
  }, [phase, resetToIdle]));

  const handleQueryChange = (text: string) => {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (text.trim().length < 1) {
      setSuggestions([]);
      setShowSuggestions(false);
      if (phase !== 'idle') setPhase('idle');
      setBrowseFilter(null);
      setBrowseResults([]);
      return;
    }

    setShowSuggestions(true);
    setPhase('searching');

    // Autocomplete after 300ms
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await searchApi.autocomplete(text.trim());
        setSuggestions(res?.suggestions ?? []);
      } catch {}
    }, 300);
  };

  const doSearch = useCallback(async (q: string = query) => {
    if (q.trim().length < 2) return;
    // A translated cuisine label searches as its English term (see getCuisineChips).
    const term = cuisineChips.find(c => c.label.toLowerCase() === q.trim().toLowerCase())?.en ?? q.trim();
    setLoading(true);
    setShowSuggestions(false);
    setPhase('results');
    try {
      const params: any = { q: term, limit: 20 };
      if (filter !== 'all') params.type = filter;
      if (filter === 'cook' && creatorTypeFilter !== 'all') params.creator_type = creatorTypeFilter;
      const res = await searchApi.search(params);
      setResults(res?.results ?? null);
      // Save to recent
      if (user?.id) searchApi.saveRecent(user.id, term);
    } catch {
      setResults(null);
    } finally {
      setLoading(false);
    }
  }, [query, filter, creatorTypeFilter, user?.id, cuisineChips]);

  const handleSubmit = () => {
    inputRef.current?.blur();
    doSearch();
  };

  const handleSuggestionPress = (s: SearchSuggestion) => {
    setQuery(s.label);
    setShowSuggestions(false);
    doSearch(s.label);
  };

  const handleTrendingPress = (q: string) => {
    setQuery(q);
    doSearch(q);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const runBrowse = useCallback(async (key: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (browseFilter === key) {
      setBrowseFilter(null);
      setBrowseResults([]);
      setPhase('idle');
      return;
    }
    const def = BROWSE_FILTERS.find(f => f.key === key);
    if (!def) return;
    setBrowseFilter(key);
    setPhase('browse');
    setLoading(true);
    try {
      const res = await discoverApi.search({ ...(def.params as any), limit: 20 });
      const cooks  = (res?.cooks ?? []).map(cookToResult);
      const health = (res?.health_kitchens ?? []).map(cookToResult);
      const dishes = ((res?.dishes ?? []) as BrowseDish[]).map(dishToResult);
      const seen = new Set<string>();
      setBrowseResults([...cooks, ...health, ...dishes].filter(r => {
        const id = `${r.entity_type}:${r.id}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }));
    } catch {
      setBrowseResults([]);
    } finally {
      setLoading(false);
    }
  }, [browseFilter]);

  const handleClearRecent = async () => {
    if (!user?.id) return;
    await searchApi.clearRecent(user.id);
    setRecent([]);
  };

  // Flatten all results for display
  const flatResults = useMemo(() => {
    if (!results) return [];
    const all: SearchResult[] = [];
    if (filter === 'all') {
      (['cooks','dishes','courses','digital_products','posts','stories','services','weekly_menus','customer_posts'] as const).forEach(key => {
        const arr = (results as any)[key];
        if (Array.isArray(arr)) all.push(...arr);
      });
    } else {
      const keyMap: Record<string, string> = {
        cook: 'cooks', dish: 'dishes', course: 'courses',
        digital_product: 'digital_products', post: 'posts',
        story: 'stories', service: 'services', weekly_menu: 'weekly_menus',
      };
      const key = keyMap[filter] ?? filter;
      const arr = (results as any)[key];
      if (Array.isArray(arr)) all.push(...arr);
    }
    return sellableSearchResults(all);
  }, [results, filter]);

  function navigateToResult(item: SearchResult) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    switch (item.entity_type) {
      case 'cook':
        router.push(`/cook/${item.id}` as any);
        break;
      case 'dish':
        router.push({ pathname: '/item/[id]', params: { id: item.id } } as any);
        break;
      case 'course':
        router.push({ pathname: '/course/[id]', params: { id: item.id } } as any);
        break;
      case 'digital_product':
        router.push({ pathname: '/product/[id]', params: { id: item.id } } as any);
        break;
      case 'service':
        if (item.id) router.push(`/cook/${item.id}` as any);
        break;
      default:
        if (item.cook_id) router.push(`/cook/${item.cook_id}` as any);
        break;
    }
  }

  function renderResult(item: SearchResult) {
    switch (item.entity_type) {
      case 'cook':
        return <CookResult key={item.id} item={item} onPress={() => navigateToResult(item)} C={C} styles={styles} />;
      case 'dish':
        return <DishResult key={item.id} item={item} onPress={() => navigateToResult(item)} C={C} styles={styles} />;
      case 'course':
        return <CourseResult key={item.id} item={item} onPress={() => navigateToResult(item)} C={C} styles={styles} />;
      case 'digital_product':
        return <ProductResult key={item.id} item={item} onPress={() => navigateToResult(item)} C={C} styles={styles} />;
      case 'service':
        return <ServiceResult key={item.id} item={item} onPress={() => navigateToResult(item)} C={C} styles={styles} />;
      default:
        return <PostResult key={item.id} item={item} onPress={() => navigateToResult(item)} C={C} styles={styles} />;
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Search bar */}
      <View style={styles.searchBar}>
        {phase !== 'idle' && (
          <TouchableOpacity
            onPress={resetToIdle}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <Ionicons name="chevron-back" size={24} color={C.ink} />
          </TouchableOpacity>
        )}
        <View style={styles.inputWrap}>
          <Ionicons name="search-outline" size={16} color={C.bodySoft} style={{ marginLeft: 12 }} />
          <TextInput
            ref={inputRef}
            style={styles.input}
            value={query}
            onChangeText={handleQueryChange}
            onSubmitEditing={handleSubmit}
            placeholder={t('search.placeholder')}
            placeholderTextColor={C.stone}
            returnKeyType="search"
          />
          {query.length > 0 && (
            <TouchableOpacity onPress={resetToIdle} style={{ padding: 8 }} accessibilityLabel={t('search.clear')}>
              <Ionicons name="close-circle" size={18} color={C.bodySoft} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Cuisine chips — shown on idle or when searching dishes */}
      {(phase === 'idle' || filter === 'dish' || filter === 'all') && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: Spacing.md, paddingTop: 4, paddingBottom: 8, gap: 8 }}
        >
          {cuisineChips.map(chip => {
            const active = activeCuisine === chip.key;
            return (
              <TouchableOpacity
                key={chip.key}
                style={[styles.cuisineChip, active && styles.cuisineChipActive]}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  const next = active ? null : chip.key;
                  setActiveCuisine(next);
                  if (next) {
                    setQuery(chip.label);
                    doSearch(chip.label);
                  } else {
                    setQuery('');
                    setPhase('idle');
                    setResults(null);
                  }
                }}
                activeOpacity={0.8}
              >
                <Text style={[styles.cuisineChipText, active && styles.cuisineChipTextActive]}>{chip.label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      {/* Filter tabs */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterBar} contentContainerStyle={{ paddingHorizontal: Spacing.md, paddingVertical: 8, gap: 6 }}>
        {FILTER_TABS.map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={[styles.filterTab, filter === tab.key && styles.filterTabActive]}
            onPress={() => {
              setFilter(tab.key);
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              if (phase === 'results') doSearch();
            }}
          >
            <Ionicons name={tab.icon as any} size={13} color={filter === tab.key ? C.canvas : C.bodySoft} />
            <Text style={[styles.filterTabText, filter === tab.key && styles.filterTabTextActive]}>{t(tab.i18nKey)}</Text>
          </TouchableOpacity>
        ))}

        {filter === 'cook' && (
          <TouchableOpacity
            style={[styles.filterTab, styles.filterTabCreatorType]}
            onPress={() => setShowCreatorTypeFilter(v => !v)}
          >
            <Ionicons name="funnel-outline" size={13} color={C.spice} />
            <Text style={[styles.filterTabText, { color: C.spiceText }]}>
              {creatorTypeFilter === 'all' ? t('search.type_filter') : CREATOR_TYPE_LABELS[creatorTypeFilter as CreatorType]}
            </Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      {/* Creator type filter dropdown */}
      {showCreatorTypeFilter && filter === 'cook' && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.creatorTypeBar} contentContainerStyle={{ paddingHorizontal: Spacing.md, gap: 6, paddingVertical: 6 }}>
          {creatorTypeFilters.map(ct => (
            <TouchableOpacity
              key={ct.key}
              style={[styles.creatorTypeChip, creatorTypeFilter === ct.key && styles.creatorTypeChipActive]}
              onPress={() => {
                setCreatorTypeFilter(ct.key);
                setShowCreatorTypeFilter(false);
                if (phase === 'results') doSearch();
              }}
            >
              <Text style={[styles.creatorTypeChipText, creatorTypeFilter === ct.key && styles.creatorTypeChipTextActive]}>
                {ct.label}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Autocomplete suggestions */}
        {showSuggestions && suggestions.length > 0 && (
          <View style={styles.suggestionsBox}>
            {suggestions.map((s, i) => (
              <TouchableOpacity key={i} style={styles.suggestionRow} onPress={() => handleSuggestionPress(s)}>
                <Ionicons name="search-outline" size={14} color={C.bodySoft} />
                <Text style={styles.suggestionLabel}>{s.label}</Text>
                <Text style={styles.suggestionType}>{t(`search.suggestion_type_${s.type}`, { defaultValue: s.type })}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* Idle state: browse + recent + trending */}
        {phase === 'idle' && (
          <View style={{ gap: 0 }}>
            {/* Browse filters — no query needed */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>{t('search.browse')}</Text>
              </View>
              <View style={styles.browseGrid}>
                {BROWSE_FILTERS.map(f => (
                  <TouchableOpacity
                    key={f.key}
                    style={styles.browseChip}
                    onPress={() => runBrowse(f.key)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name={f.icon as any} size={14} color={C.spice} />
                    <Text style={styles.browseChipText}>{t(f.i18nKey)}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* Recent searches */}
            {recent.length > 0 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>{t('search.recent')}</Text>
                  <TouchableOpacity onPress={handleClearRecent}>
                    <Text style={styles.clearBtn}>{t('search.clear')}</Text>
                  </TouchableOpacity>
                </View>
                {recent.slice(0, 6).map((r, i) => (
                  <TouchableOpacity key={i} style={styles.recentRow} onPress={() => handleTrendingPress(r.query)}>
                    <Ionicons name="time-outline" size={16} color={C.bodySoft} />
                    <Text style={styles.recentText}>{r.query}</Text>
                    <TouchableOpacity
                      onPress={() => setRecent(prev => prev.filter((_, j) => j !== i))}
                      hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                    >
                      <Ionicons name="close" size={14} color={C.bodySoft} />
                    </TouchableOpacity>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {/* Trending searches — visual ranked cards */}
            {trending.length > 0 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>{t('search.trending')}</Text>
                  <Ionicons name="flame-outline" size={14} color={C.spice} />
                </View>
                <View style={styles.trendingGrid}>
                  {trending.slice(0, 8).map((trend, i) => (
                    <TouchableOpacity
                      key={i}
                      style={styles.trendingCard}
                      onPress={() => handleTrendingPress(trend.query)}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.trendingRank, i < 3 && { color: C.spiceText }]}>
                        #{i + 1}
                      </Text>
                      <Text style={styles.trendingCardText} numberOfLines={2}>
                        {cuisineChips.find(c => c.en.toLowerCase() === trend.query.toLowerCase())?.label ?? trend.query}
                      </Text>
                      <Ionicons name="trending-up-outline" size={12} color={i < 3 ? C.spice : C.stone} />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}

            {/* Search hint */}
            <View style={styles.hintBox}>
              <Ionicons name="compass-outline" size={40} color={C.bodySoft} />
              <Text style={styles.hintTitle}>{t('search.find')}</Text>
              <Text style={styles.hintSub}>{t('search.find_sub')}</Text>
            </View>
          </View>
        )}

        {/* Loading */}
        {(phase === 'results' || phase === 'browse') && loading && (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={C.spice} />
          </View>
        )}

        {/* Browse results */}
        {phase === 'browse' && !loading && (
          <View style={{ padding: Spacing.lg, gap: Spacing.md }}>
            <View style={styles.browseHeaderRow}>
              <Text style={styles.resultCount}>
                {t(BROWSE_FILTERS.find(f => f.key === browseFilter)?.i18nKey ?? 'search.browse')}
                {browseResults.length > 0 ? ` · ${browseResults.length}` : ''}
              </Text>
              <TouchableOpacity onPress={() => browseFilter && runBrowse(browseFilter)}>
                <Text style={styles.clearBtn}>{t('search.clear')}</Text>
              </TouchableOpacity>
            </View>
            {browseResults.length === 0 ? (
              <View style={styles.emptyState}>
                <Ionicons name="compass-outline" size={40} color={C.stone} />
                <Text style={styles.emptyTitle}>{t('discover.no_results')}</Text>
                <Text style={styles.emptySub}>{t('discover.try_different')}</Text>
              </View>
            ) : (
              browseResults.map(item => renderResult(item))
            )}
          </View>
        )}

        {/* Results */}
        {phase === 'results' && !loading && (
          <View style={{ padding: Spacing.lg, gap: Spacing.md }}>
            {flatResults.length === 0 ? (
              <View style={styles.emptyState}>
                <Ionicons name="search-outline" size={40} color={C.stone} />
                <Text style={styles.emptyTitle}>{t('search.no_results')} "{query}"</Text>
                <Text style={styles.emptySub}>{t('search.no_results_body')}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 8 }}>
                  {cuisineChips.slice(1, 6).map(c => c.label).map(s => (
                    <TouchableOpacity
                      key={s}
                      style={[styles.suggestChip, { backgroundColor: C.bgCard, borderColor: C.borderWarm }]}
                      onPress={() => { setQuery(s); doSearch(s); }}
                    >
                      <Text style={[styles.suggestChipText, { color: C.body }]}>{s}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ) : (
              <>
                <Text style={styles.resultCount}>{t('search.result', { count: flatResults.length })}</Text>
                {flatResults.map(item => renderResult(item))}
              </>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// ── Result card components ────────────────────────────────────────────────────

function CookResult({ item, onPress, C, styles }: any) {
  return (
    <TouchableOpacity style={styles.resultCard} onPress={onPress} activeOpacity={0.85}>
      <Avatar avatarUrl={item.image} name={item.name} size={48} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={styles.resultName}>{item.name}</Text>
          {item.food_safety_verified && <Ionicons name="shield-checkmark" size={14} color={C.leaf} />}
        </View>
        {item.creator_types?.length > 0 && (
          <Text style={styles.resultMeta}>
            {item.creator_types.map((t: CreatorType) => CREATOR_TYPE_LABELS[t]).join(' · ')}
          </Text>
        )}
        {item.description && (
          <Text style={styles.resultDesc} numberOfLines={1}>{item.description}</Text>
        )}
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 3 }}>
          {item.rating > 0 && <Text style={styles.resultTag}>★ {Number(item.rating).toFixed(1)}</Text>}
          {item.platform_follower_count > 0 && <Text style={styles.resultTag}>{item.platform_follower_count} followers</Text>}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
    </TouchableOpacity>
  );
}

function DishResult({ item, onPress, C, styles }: any) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity style={styles.resultCard} onPress={onPress} activeOpacity={0.85}>
      <View style={styles.resultThumb}>
        <DishPhoto uri={item.image} style={{ width: '100%', height: '100%' }} />
        {item.video_url && (
          <View style={styles.videoTag}>
            <Ionicons name="play" size={8} color="#fff" />
          </View>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.resultName}>{item.name}</Text>
        {item.cook_name && <Text style={styles.resultMeta}>{t('search.by')} {item.cook_name}</Text>}
        {item.price > 0 && <Text style={styles.resultPrice}>{fmtMoney(item.price, item.currency_code)}</Text>}
        {item.dietary_labels?.length > 0 && (
          <View style={{ flexDirection: 'row', gap: 4, marginTop: 3, flexWrap: 'wrap' }}>
            {item.dietary_labels.slice(0, 3).map((l: string) => (
              <View key={l} style={styles.dietTag}><Text style={styles.dietTagText}>{l}</Text></View>
            ))}
          </View>
        )}
      </View>
      <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
    </TouchableOpacity>
  );
}

function CourseResult({ item, onPress, C, styles }: any) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity style={styles.resultCard} onPress={onPress} activeOpacity={0.85}>
      <View style={styles.resultThumb}>
        {item.image
          ? <Image source={{ uri: item.image }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
          : <View style={{ flex: 1, backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="school-outline" size={20} color={C.bodySoft} />
            </View>
        }
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.resultName}>{item.name}</Text>
        {item.cook_name && <Text style={styles.resultMeta}>{t('search.by')} {item.cook_name}</Text>}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 3 }}>
          {item.is_free
            ? <View style={styles.freePill}><Text style={styles.freePillText}>{t('search.free')}</Text></View>
            : <Text style={styles.resultPrice}>{fmtMoney(item.price, item.currency_code)}</Text>
          }
          {item.enrollment_count > 0 && <Text style={styles.resultTag}>{item.enrollment_count} {t('search.enrolled')}</Text>}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
    </TouchableOpacity>
  );
}

function ProductResult({ item, onPress, C, styles }: any) {
  return (
    <TouchableOpacity style={styles.resultCard} onPress={onPress} activeOpacity={0.85}>
      <View style={styles.resultThumb}>
        {item.image
          ? <Image source={{ uri: item.image }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
          : <View style={{ flex: 1, backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="book-outline" size={20} color={C.bodySoft} />
            </View>
        }
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.resultName}>{item.name}</Text>
        {item.type && <Text style={styles.resultMeta}>{item.type.replace('_', ' ')}</Text>}
        <Text style={styles.resultPrice}>{fmtMoney(item.price, item.currency_code)}</Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
    </TouchableOpacity>
  );
}

function ServiceResult({ item, onPress, C, styles }: any) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity style={styles.resultCard} onPress={onPress} activeOpacity={0.85}>
      <View style={[styles.resultThumb, { backgroundColor: C.honey, alignItems: 'center', justifyContent: 'center' }]}>
        <Ionicons name="calendar-number-outline" size={24} color={C.spice} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.resultName}>{item.name}</Text>
        <View style={{ flexDirection: 'row', gap: 6, marginTop: 3 }}>
          {item.accepts_private_chef && <View style={styles.servicePill}><Text style={styles.servicePillText}>{t('cook_enquiries.private_chef')}</Text></View>}
          {item.accepts_catering && <View style={styles.servicePill}><Text style={styles.servicePillText}>{t('search.catering_pill')}</Text></View>}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
    </TouchableOpacity>
  );
}

function PostResult({ item, onPress, C, styles }: any) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity style={styles.resultCard} onPress={onPress} activeOpacity={0.85}>
      <View style={styles.resultThumb}>
        {item.image || item.video_thumbnail
          ? <Image source={{ uri: item.image ?? item.video_thumbnail }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
          : <View style={{ flex: 1, backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="text-outline" size={20} color={C.bodySoft} />
            </View>
        }
        {item.video_url && (
          <View style={styles.videoTag}><Ionicons name="play" size={8} color="#fff" /></View>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.resultDesc} numberOfLines={2}>{item.description}</Text>
        {item.cook_name && <Text style={styles.resultMeta}>{t('search.by')} {item.cook_name}</Text>}
        {item.author_name && <Text style={styles.resultMeta}>{t('search.by')} {item.author_name}</Text>}
        {item.like_count > 0 && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 }}>
            <Ionicons name="heart-outline" size={12} color={C.bodySoft} />
            <Text style={styles.resultTag}>{item.like_count}</Text>
          </View>
        )}
      </View>
    </TouchableOpacity>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: C.bg },
    searchBar: {
      flexDirection: 'row', alignItems: 'center', gap: 10,
      paddingHorizontal: Spacing.md, paddingVertical: 10,
      borderBottomWidth: 0.5, borderBottomColor: C.borderWarm,
    },
    inputWrap: {
      flex: 1, flexDirection: 'row', alignItems: 'center',
      backgroundColor: C.bgCard, borderRadius: Radius.full,
      borderWidth: 0.5, borderColor: C.borderWarm,
    },
    input: {
      flex: 1, fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.ink,
      paddingHorizontal: 10, paddingVertical: 10,
    },
    filterBar: { borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    filterTab: {
      flexDirection: 'row', alignItems: 'center', gap: 5,
      paddingHorizontal: 12, paddingVertical: 7,
      borderRadius: Radius.full, borderWidth: 1, borderColor: C.borderWarm,
      backgroundColor: C.bgCard,
    },
    filterTabActive: { backgroundColor: C.ink, borderColor: C.ink },
    filterTabText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.bodySoft },
    filterTabTextActive: { color: C.canvas },
    filterTabCreatorType: { borderColor: C.spice },
    creatorTypeBar: { backgroundColor: C.bgCook, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    creatorTypeChip: {
      paddingHorizontal: 12, paddingVertical: 6,
      borderRadius: Radius.full, borderWidth: 1, borderColor: C.borderWarm,
      backgroundColor: C.bgCard,
    },
    creatorTypeChipActive: { backgroundColor: C.spice, borderColor: C.spice },
    creatorTypeChipText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.bodySoft },
    creatorTypeChipTextActive: { color: C.canvas },
    // Suggestions
    suggestionsBox: { backgroundColor: C.bgCard, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    suggestionRow: {
      flexDirection: 'row', alignItems: 'center', gap: 12,
      paddingHorizontal: Spacing.lg, paddingVertical: 13,
      borderBottomWidth: 0.5, borderBottomColor: C.borderWarm,
    },
    suggestionLabel: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.ink, flex: 1 },
    suggestionType: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    // Idle state
    section: { paddingHorizontal: Spacing.lg, paddingTop: 20 },
    sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
    sectionTitle: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.ink },
    clearBtn: { fontFamily: Fonts.sans, fontSize: 13, color: C.spiceText },
    recentRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    recentText: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, flex: 1 },
    // Browse filters
    browseGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    browseChip: {
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: C.bgCard, borderRadius: Radius.full,
      paddingHorizontal: 12, paddingVertical: 8,
      borderWidth: 1, borderColor: C.borderWarm,
    },
    browseChipText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.body },
    browseHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    // Cuisine chips
    cuisineChip: {
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: C.bgCard, borderRadius: Radius.full,
      paddingHorizontal: 12, paddingVertical: 8,
      borderWidth: 1, borderColor: C.borderWarm,
    },
    cuisineChipActive:    { backgroundColor: C.ink, borderColor: C.ink },
    cuisineChipText:      { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.body },
    cuisineChipTextActive:{ color: C.canvas },
    // Trending visual cards
    trendingGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    trendingCard: {
      flexDirection: 'row', alignItems: 'center', gap: 8,
      backgroundColor: C.bgCard, borderRadius: Radius.lg,
      paddingHorizontal: 12, paddingVertical: 10,
      borderWidth: 0.5, borderColor: C.borderWarm,
      width: '47%',
      ...Shadow.card,
    },
    trendingRank:     { fontFamily: Fonts.serif, fontSize: 16, color: C.stone, width: 24 },
    trendingCardText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.ink, flex: 1 },
    // kept for any remaining references
    trendingChip: {
      backgroundColor: C.bgCard, borderRadius: Radius.full,
      paddingHorizontal: 14, paddingVertical: 8,
      borderWidth: 0.5, borderColor: C.borderWarm,
    },
    trendingChipText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.ink },
    hintBox: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: Spacing.xl, gap: 8 },
    hintTitle: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.ink, textAlign: 'center' },
    hintSub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textAlign: 'center', lineHeight: 19 },
    // Results
    loadingWrap: { alignItems: 'center', paddingVertical: 48 },
    emptyState: { alignItems: 'center', paddingVertical: 48, gap: 8 },
    emptyTitle: { fontFamily: Fonts.sansMedium, fontSize: 17, color: C.ink },
    emptySub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textAlign: 'center', lineHeight: 19 },
    suggestChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 40, borderWidth: 1 },
    suggestChipText: { fontFamily: Fonts.sansMedium, fontSize: 13 },
    resultCount: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft },
    resultCard: {
      flexDirection: 'row', alignItems: 'center', gap: 12,
      backgroundColor: C.bgCard, borderRadius: Radius.lg,
      padding: Spacing.md, ...Shadow.card,
    },
    resultThumb: { width: 60, height: 60, borderRadius: Radius.md, overflow: 'hidden', position: 'relative', backgroundColor: C.bgCook },
    videoTag: {
      position: 'absolute', top: 4, right: 4,
      backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 3,
      width: 16, height: 16, alignItems: 'center', justifyContent: 'center',
    },
    resultName: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.ink },
    resultMeta: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.bodySoft, marginTop: 2 },
    resultDesc: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.body, lineHeight: 18 },
    resultPrice: { fontFamily: Fonts.sansMedium, fontSize: FontSize.md, color: C.spiceText, marginTop: 3 },
    resultTag: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    dietTag: { backgroundColor: C.healthBg, borderRadius: Radius.full, paddingHorizontal: 7, paddingVertical: 2 },
    dietTagText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.healthFg },
    freePill: { backgroundColor: C.successBg, borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 2 },
    freePillText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.successFg },
    servicePill: { backgroundColor: C.honey, borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 2 },
    servicePillText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.spiceText },
  });
}
