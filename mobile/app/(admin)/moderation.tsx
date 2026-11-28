import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator, RefreshControl, Image } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../../src/api/client';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { Fonts, Spacing, Radius, Shadow, FontSize } from '../../src/constants/theme';
import { relativeTime } from '../../src/utils/format';
import { useFeedback } from '../../src/components/feedback';
import { Bone } from '../../src/components/ui/Skeleton';

interface FlaggedReview {
  id: string;
  comment: string;
  rating: number;
  report_reason: string;
  created_at: string;
  reporter_name: string;
  cook_name: string;
  entity_type: 'review';
}

interface GalleryReport {
  id: string;
  entity_type: 'gallery_album' | 'gallery_photo';
  album_name: string | null;
  photo_url: string | null;
  cook_name: string;
  report_count: number;
  reasons: string[];
  created_at: string;
}

const REASON_LABELS: Record<string, string> = {
  not_their_work: 'Not their work',
  inappropriate: 'Inappropriate',
  misleading_price: 'Misleading price',
  other: 'Other',
};

export default function ModerationScreen() {
  const router = useRouter();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const [flaggedReviews, setFlaggedReviews] = useState<FlaggedReview[]>([]);
  const [galleryReports, setGalleryReports] = useState<GalleryReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actioning, setActioning] = useState<string | null>(null);

  const load = useCallback((isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    api.get<{ flagged_reviews: FlaggedReview[]; gallery_reports?: GalleryReport[] }>('/admin/moderation')
      .then(res => { setFlaggedReviews(res.flagged_reviews ?? []); setGalleryReports(res.gallery_reports ?? []); })
      .catch(() => {})
      .finally(() => { setLoading(false); setRefreshing(false); });
  }, []);

  const moderateGallery = async (g: GalleryReport, action: 'hide' | 'dismiss') => {
    setActioning(g.id);
    try {
      await api.patch(`/admin/moderation/gallery/${g.entity_type === 'gallery_album' ? 'album' : 'photo'}/${g.id}/${action}`, {});
      setGalleryReports(prev => prev.filter(x => x.id !== g.id));
      feedback.success(action === 'hide' ? 'Hidden from the profile' : 'Reports dismissed');
    } catch { feedback.error('Failed'); }
    finally { setActioning(null); }
  };

  useEffect(() => { load(); }, [load]);

  const dismiss = async (id: string) => {
    setActioning(id);
    try {
      await api.patch(`/admin/moderation/reviews/${id}/dismiss`, {});
      setFlaggedReviews(prev => prev.filter(r => r.id !== id));
      feedback.success('Report dismissed');
    } catch { feedback.error('Failed'); }
    finally { setActioning(null); }
  };

  const removeReview = async (id: string) => {
    setActioning(id);
    try {
      await api.delete(`/admin/moderation/reviews/${id}`);
      setFlaggedReviews(prev => prev.filter(r => r.id !== id));
      feedback.success('Review removed');
    } catch { feedback.error('Failed'); }
    finally { setActioning(null); }
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <Text style={styles.title}>Moderation Queue</Text>
        <View style={{ width: 40 }} />
      </View>

      {loading ? (
        <View style={{ flex: 1, padding: Spacing.lg, gap: 12 }}>
          <Bone width="100%" height={80} radius={12} />
          <Bone width="100%" height={80} radius={12} />
          <Bone width="100%" height={80} radius={12} />
        </View>
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} />}>
          {galleryReports.map(g => (
            <View key={g.id} style={styles.reviewCard}>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                {g.photo_url
                  ? <Image source={{ uri: g.photo_url }} style={styles.galleryThumb} />
                  : <View style={[styles.galleryThumb, { backgroundColor: C.bgCook }]} />}
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={styles.reviewMeta}>
                    <Text style={styles.cookLabel}>
                      {g.entity_type === 'gallery_album' ? 'Gallery album' : 'Gallery photo'} · {g.cook_name}
                    </Text>
                    <Text style={styles.reviewTime}>{relativeTime(g.created_at)}</Text>
                  </View>
                  {!!g.album_name && <Text style={styles.reviewText} numberOfLines={1}>{g.album_name}</Text>}
                </View>
              </View>
              <View style={styles.flagReason}>
                <Ionicons name="flag" size={14} color={C.errorFg} />
                <Text style={styles.flagReasonText}>
                  {g.report_count} report{g.report_count !== 1 ? 's' : ''}: {g.reasons.map(r => REASON_LABELS[r] ?? r).join(', ')}
                </Text>
              </View>
              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.dismissBtn} onPress={() => moderateGallery(g, 'dismiss')} disabled={actioning === g.id}>
                  <Text style={styles.dismissBtnText}>Dismiss</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.removeBtn} onPress={() => moderateGallery(g, 'hide')} disabled={actioning === g.id}>
                  {actioning === g.id
                    ? <ActivityIndicator size="small" color={C.canvas} />
                    : <Text style={styles.removeBtnText}>Hide</Text>}
                </TouchableOpacity>
              </View>
            </View>
          ))}

          {!flaggedReviews.length && !galleryReports.length ? (
            <View style={styles.empty}>
              <Ionicons name="checkmark-circle" size={48} color={C.leaf} />
              <Text style={styles.emptyTitle}>Queue is clear</Text>
              <Text style={styles.emptyBody}>No flagged content to review.</Text>
            </View>
          ) : (
            flaggedReviews.map(r => (
              <View key={r.id} style={styles.reviewCard}>
                <View style={styles.reviewMeta}>
                  <View style={{ flexDirection: 'row', gap: 2 }}>
                    {Array(r.rating).fill(0).map((_, i) => (
                      <Ionicons key={i} name="star" size={12} color="#F5A623" />
                    ))}
                  </View>
                  <Text style={styles.reviewTime}>{relativeTime(r.created_at)}</Text>
                </View>
                <Text style={styles.cookLabel}>on {r.cook_name}</Text>
                <Text style={styles.reviewText}>{r.comment}</Text>
                <View style={styles.flagReason}>
                  <Ionicons name="flag" size={14} color={C.errorFg} />
                  <Text style={styles.flagReasonText}>Reported: {r.report_reason}</Text>
                </View>
                <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={styles.dismissBtn}
                    onPress={() => dismiss(r.id)}
                    disabled={actioning === r.id}
                  >
                    <Text style={styles.dismissBtnText}>Dismiss</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.removeBtn}
                    onPress={() => removeReview(r.id)}
                    disabled={actioning === r.id}
                  >
                    {actioning === r.id ? (
                      <ActivityIndicator size="small" color={C.canvas} />
                    ) : (
                      <Text style={styles.removeBtnText}>Remove Review</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: C.bg },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, borderBottomWidth: 1, borderBottomColor: C.borderWarm },
    backBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    title: { fontFamily: Fonts.sansMedium, fontSize: FontSize.lg, color: C.ink },
    loadingState: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    content: { padding: Spacing.lg, gap: Spacing.md },
    empty: { alignItems: 'center', paddingVertical: 80, gap: Spacing.md },
    emptyTitle: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xl, color: C.ink },
    emptyBody: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.bodySoft },
    reviewCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card, gap: 8 },
    reviewMeta: { flexDirection: 'row', justifyContent: 'space-between' },
    starRating: { color: C.ember, fontSize: FontSize.body },
    reviewTime: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    cookLabel: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.spiceText },
    reviewText: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, lineHeight: 22 },
    flagReason: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.errorBg, borderRadius: Radius.sm, padding: 8 },
    flagReasonText: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.errorFg },
    actionRow: { flexDirection: 'row', gap: Spacing.sm },
    dismissBtn: { flex: 1, borderWidth: 1, borderColor: C.borderWarm, borderRadius: Radius.full, paddingVertical: 10, alignItems: 'center' },
    dismissBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.body },
    removeBtn: { flex: 1, backgroundColor: C.errorFg, borderRadius: Radius.full, paddingVertical: 10, alignItems: 'center' },
    removeBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.canvas },
    galleryThumb: { width: 64, height: 64, borderRadius: Radius.md },
  });
}
