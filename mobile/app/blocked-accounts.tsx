import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useColors } from '../src/context/ThemeContext';
import { Fonts, Radius } from '../src/constants/theme';
import { useFeedback } from '../src/components/feedback';
import Avatar from '../src/components/ui/Avatar';
import { blocksApi, type BlockedAccount } from '../src/api/blocks';

/** Account → Blocked accounts: everyone this person blocked, with Unblock. */
export default function BlockedAccountsScreen() {
  const { t } = useTranslation();
  const C = useColors();
  const router = useRouter();
  const feedback = useFeedback();
  const [blocks, setBlocks] = useState<BlockedAccount[] | null>(null);

  const load = useCallback(() => {
    blocksApi.list().then(r => setBlocks(r.blocks)).catch(() => { setBlocks([]); feedback.error(t('blocks.failed')); });
  }, [feedback, t]);
  useEffect(() => { load(); }, [load]);

  async function unblock(b: BlockedAccount) {
    try {
      await blocksApi.unblock(b.user_id);
      setBlocks(prev => (prev ?? []).filter(x => x.user_id !== b.user_id));
      feedback.success(t('blocks.unblocked_toast'));
    } catch {
      feedback.error(t('blocks.failed'));
    }
  }

  return (
    <SafeAreaView style={[s.safe, { backgroundColor: C.bg }]} edges={['top', 'bottom']}>
      <View style={s.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel={t('common.back', 'Back')}>
          <Ionicons name="chevron-back" size={24} color={C.textInk} />
        </TouchableOpacity>
        <Text style={[s.title, { color: C.textInk }]}>{t('blocks.title')}</Text>
      </View>
      {blocks === null ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={C.spice} />
      ) : (
        <FlatList
          data={blocks}
          keyExtractor={b => b.user_id}
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24, flexGrow: 1 }}
          ListEmptyComponent={<Text style={[s.empty, { color: C.bodySoft }]}>{t('blocks.empty')}</Text>}
          renderItem={({ item }) => {
            const name = item.cook_name || item.full_name || '—';
            return (
              <View style={[s.row, { borderBottomColor: C.borderWarm }]}>
                <Avatar avatarUrl={item.cook_avatar || item.avatar_url} name={name} size={40} />
                <Text style={[s.name, { color: C.textInk }]} numberOfLines={1}>{name}</Text>
                <TouchableOpacity
                  style={[s.btn, { borderColor: C.borderWarm }]}
                  onPress={() => unblock(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('blocks.unblock')} ${name}`}
                >
                  <Text style={[s.btnText, { color: C.textInk }]}>{t('blocks.unblock')}</Text>
                </TouchableOpacity>
              </View>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12 },
  title: { fontFamily: Fonts.sansMedium, fontSize: 20 },
  empty: { fontFamily: Fonts.sans, fontSize: 14, textAlign: 'center', marginTop: 40 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { flex: 1, fontFamily: Fonts.sansMedium, fontSize: 15 },
  btn: { borderWidth: 1, borderRadius: Radius.md, paddingHorizontal: 14, paddingVertical: 8 },
  btnText: { fontFamily: Fonts.sansMedium, fontSize: 14 },
});
