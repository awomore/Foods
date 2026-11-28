import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, FlatList, TouchableOpacity, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { getLocales } from 'expo-localization';
import { COUNTRIES } from '../src/constants/countries';
import { useColors } from '../src/context/ThemeContext';
import { Fonts, Radius } from '../src/constants/theme';
import { countryName, getChosenContentCountry, setContentCountry } from '../src/utils/contentCountry';

/**
 * Account → Content location. Which country's kitchens the feed and discover
 * show when the phone shares no precise location (like X's Explore location).
 * "Automatic" follows the phone's region.
 */
export default function ContentLocationScreen() {
  const { t, i18n } = useTranslation();
  const C = useColors();
  const router = useRouter();
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [query, setQuery] = useState('');

  useEffect(() => { getChosenContentCountry().then(setChosen); }, []);

  let region: string | null = null;
  try { region = getLocales()[0]?.regionCode?.toUpperCase() ?? null; } catch {}

  const rows = useMemo(() => {
    const named = COUNTRIES.map(c => ({ iso: c.iso, name: countryName(c.iso, i18n.language) }))
      .sort((a, b) => a.name.localeCompare(b.name, i18n.language));
    const q = query.trim().toLowerCase();
    return q ? named.filter(c => c.name.toLowerCase().includes(q) || c.iso.toLowerCase() === q) : named;
  }, [query, i18n.language]);

  async function pick(iso: string | null) {
    setChosen(iso);
    await setContentCountry(iso);
    router.back();
  }

  const Row = ({ title, sub, selected, onPress }: { title: string; sub?: string; selected: boolean; onPress: () => void }) => (
    <TouchableOpacity
      style={[s.row, selected && { backgroundColor: C.bgCook }]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
    >
      <View style={{ flex: 1 }}>
        <Text style={[s.rowTitle, { color: selected ? C.spiceText : C.textInk }]}>{title}</Text>
        {sub ? <Text style={[s.rowSub, { color: C.bodySoft }]}>{sub}</Text> : null}
      </View>
      {selected && <Ionicons name="checkmark-circle" size={20} color={C.spice} />}
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: C.bg }]} edges={['top', 'bottom']}>
      <View style={s.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel={t('common.back', 'Back')}>
          <Ionicons name="chevron-back" size={24} color={C.textInk} />
        </TouchableOpacity>
        <Text style={[s.title, { color: C.textInk }]}>{t('content_location.title')}</Text>
      </View>
      <Text style={[s.intro, { color: C.body }]}>{t('content_location.intro')}</Text>

      <View style={[s.search, { borderColor: C.borderWarm, backgroundColor: C.bgCook }]}>
        <Ionicons name="search" size={16} color={C.bodySoft} style={{ marginRight: 8 }} />
        <TextInput
          style={[s.searchInput, { color: C.textInk }]}
          placeholder={t('content_location.search')}
          placeholderTextColor={C.caps}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
        />
      </View>

      <FlatList
        data={rows}
        keyExtractor={item => item.iso}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}
        ListHeaderComponent={query ? null : (
          <Row
            title={t('content_location.automatic')}
            sub={region ? t('content_location.automatic_sub', { country: countryName(region, i18n.language) }) : undefined}
            selected={chosen === null}
            onPress={() => pick(null)}
          />
        )}
        renderItem={({ item }) => (
          <Row title={item.name} selected={chosen === item.iso} onPress={() => pick(item.iso)} />
        )}
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
  title: { fontFamily: Fonts.sansMedium, fontSize: 20 },
  intro: { fontFamily: Fonts.sans, fontSize: 14, lineHeight: 20, paddingHorizontal: 20, marginTop: 4, marginBottom: 12 },
  search: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginBottom: 8, borderRadius: Radius.md, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  searchInput: { flex: 1, fontFamily: Fonts.sans, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 12, borderRadius: Radius.md },
  rowTitle: { fontFamily: Fonts.sansMedium, fontSize: 15 },
  rowSub: { fontFamily: Fonts.sans, fontSize: 12, marginTop: 2 },
});
