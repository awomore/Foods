import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, TextInput, FlatList, Image,
  Modal, Linking, RefreshControl, useWindowDimensions,
} from 'react-native';
import FormScrollView from '../../src/components/ui/FormScrollView';
import * as Haptics from 'expo-haptics';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomSpace } from '../../src/hooks/useBottomSpace';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { cooksApi, type CookDetail, type MenuItem, certificationsApi } from '../../src/api/cooks';
import { displayableBadgeTier } from '../../src/api/socialVerify';
import { followsApi } from '../../src/api/follows';
import { trackEvent } from '../../src/utils/analytics';
import { storiesApi, type Story } from '../../src/api/stories';
import StoryViewer from '../../src/components/stories/StoryViewer';
import { reviewsApi, type Review } from '../../src/api/reviews';
import { chopTalkApi, type ChopTalkPost, type ChopTalkReply } from '../../src/api/chopTalk';
import { useAuth } from '../../src/context/AuthContext';
import { Fonts, Spacing, Radius, Shadow, FontSize } from '../../src/constants/theme';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { useFeedback } from '../../src/components/feedback';
import { relativeTime, fmtCurrency } from '../../src/utils/format';
import Avatar from '../../src/components/ui/Avatar';
import { blocksApi } from '../../src/api/blocks';
import { useReport } from '../../src/hooks/useReport';
import StatusDot from '../../src/components/ui/StatusDot';
import DishPhoto from '../../src/components/ui/DishPhoto';
import { SkeletonProfile } from '../../src/components/ui/Skeleton';
import { coursesApi, type Course } from '../../src/api/courses';
import { digitalProductsApi, type DigitalProduct } from '../../src/api/digitalProducts';
import MembershipSection from '../../src/components/subscriptions/MembershipSection';
import { weeklyMenusApi, type WeeklyMenu } from '../../src/api/weeklyMenus';
import { customerPostsApi, type CustomerPost } from '../../src/api/customerPosts';
import CreatorShareSheet from '../../src/components/share/CreatorShareSheet';
import type { CreatorType } from '../../src/types';
import { CREATOR_TYPE_LABELS, CREATOR_TYPE_TABS } from '../../src/types';
import { fmtMoney } from '../../src/utils/fx';
import { galleryApi, type GalleryAlbum, type GalleryPhoto } from '../../src/api/gallery';
import { sellableDigital } from '../../src/utils/digitalSales';

const SOCIAL_ICONS: Record<string, any> = {
  instagram: 'logo-instagram',
  tiktok:    'logo-tiktok',
  twitter:   'logo-twitter',
  youtube:   'logo-youtube',
};

// All possible tabs
type Tab = 'today'|'gallery'|'archive'|'weekly'|'store'|'courses'|'content'|'community'|'reviews';

function getAllTabs(t: (key: string) => string): { key: Tab; label: string }[] {
  return [
    { key: 'today',     label: t('cook_public.tab_today') },
    { key: 'gallery',   label: t('cook_public.tab_gallery') },
    { key: 'archive',   label: t('cook_public.tab_archive') },
    { key: 'weekly',    label: t('cook_public.tab_weekly') },
    { key: 'store',     label: t('cook_public.tab_store') },
    { key: 'courses',   label: t('cook_public.tab_courses') },
    { key: 'content',   label: t('cook_public.tab_content') },
    { key: 'community', label: t('cook_public.tab_community') },
    { key: 'reviews',   label: t('cook_public.tab_reviews') },
  ];
}

const BASE_URL = 'https://foodsbyme.com';

const TAB_ORDER: Tab[] = ['today','gallery','archive','weekly','store','courses','content','community','reviews'];

function getTabsForCreatorTypes(types: CreatorType[]): Tab[] {
  if (!types?.length) return ['today','gallery','weekly','store','courses','community','reviews'];
  const tabSet = new Set<Tab>();
  // Always add community and reviews
  tabSet.add('community');
  tabSet.add('reviews');
  types.forEach(t => {
    const tabs = CREATOR_TYPE_TABS[t] ?? [];
    tabs.forEach(tab => tabSet.add(tab as Tab));
  });
  // Sort to match TAB_ORDER
  return TAB_ORDER.filter(key => tabSet.has(key));
}

export default function StorefrontScreen() {
  // The scroll ends above the Android nav bar / iPhone home indicator.
  const tailSpace = useBottomSpace(24, 40);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { isAuthenticated, user } = useAuth();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t } = useTranslation();

  const [tab, setTab] = useState<Tab>('today');
  const [cook, setCook] = useState<CookDetail | null>(null);
  const [todayItems, setTodayItems] = useState<MenuItem[]>([]);
  const [archiveItems, setArchiveItems] = useState<MenuItem[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [products, setProducts] = useState<DigitalProduct[]>([]);
  const [weeklyMenus, setWeeklyMenus] = useState<WeeklyMenu[]>([]);
  const [cookStories, setCookStories] = useState<Story[]>([]);
  const [certifications, setCertifications] = useState<any[]>([]);
  const [talkPosts, setTalkPosts] = useState<ChopTalkPost[]>([]);
  const [contentPosts, setContentPosts] = useState<any[]>([]);
  const [customerPosts, setCustomerPosts] = useState<CustomerPost[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [isFollowing, setIsFollowing] = useState(false);
  // The viewer blocked this kitchen (GET /cooks/:id viewer_blocked): hide its content, offer unblock.
  const [blocked, setBlocked] = useState(false);
  const [followLoading, setFollowLoading] = useState(false);
  const [viewingStories, setViewingStories] = useState(false);
  const [galleryPhoto, setGalleryPhoto] = useState<string | null>(null);
  const [newPostBody, setNewPostBody] = useState('');
  const [posting, setPosting] = useState(false);
  const [expandedPost, setExpandedPost] = useState<string | null>(null);
  const [replies, setReplies] = useState<Record<string, ChopTalkReply[]>>({});
  const [replyBody, setReplyBody] = useState('');
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [viewAsCustomer, setViewAsCustomer] = useState(false);
  const [showAllTabs, setShowAllTabs] = useState(false);
  const [gallery, setGallery] = useState<{ albums: GalleryAlbum[]; photos: GalleryPhoto[] } | null>(null);
  const [galleryAlbumId, setGalleryAlbumId] = useState<string | null>(null);
  const [viewing, setViewing] = useState<GalleryPhoto | null>(null);

  const feedback = useFeedback();
  const report = useReport();

  // Determine if this is the cook's own storefront
  const isOwnProfile = isAuthenticated && user?.cook_id === cook?.id;

  const activeTabs = useMemo(() => {
    if (!cook) return getTabsForCreatorTypes(['home_cook']);
    return getTabsForCreatorTypes(cook.creator_types ?? ['home_cook']);
  }, [cook]);

  const visibleTabs = useMemo(
    () => getAllTabs(t).filter(tabDef => activeTabs.includes(tabDef.key)),
    [activeTabs, t]
  );

  // Creators without a Today tab (caterers, instructors, brands) used to open on
  // a blank, unhighlighted tab. Land on their first tab instead.
  useEffect(() => {
    if (cook && activeTabs.length && !activeTabs.includes(tab)) setTab(activeTabs[0]);
  }, [cook, activeTabs]);

  const displayedTabs = useMemo(() => {
    const activeIdx = visibleTabs.findIndex(tabDef => tabDef.key === tab);
    if (showAllTabs || activeIdx >= 5) return visibleTabs;
    return visibleTabs.slice(0, 5);
  }, [visibleTabs, showAllTabs, tab]);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const { cook: c, today_items, realtime_items } = await cooksApi.get(id!);
      setCook(c);
      setGallery(null); // refetched by the tab effect when the Gallery tab is open
      setTodayItems([...today_items, ...realtime_items]);
      trackEvent('cook_profile_viewed', {}, { cook_id: c.id });

      storiesApi.forCook(c.id).then(res => setCookStories(res.stories ?? [])).catch(() => {});
      certificationsApi.forCook(c.id).then(res => setCertifications(res.submissions ?? [])).catch(() => {});
      reviewsApi.byCook(c.id).then(res => setReviews(res.reviews ?? [])).catch(() => {});
      coursesApi.list({ cook_id: c.id }).then(res => setCourses(sellableDigital(res.courses ?? []))).catch(() => {});
      digitalProductsApi.list({ cook_id: c.id }).then(res => setProducts(sellableDigital(res.products ?? []))).catch(() => {});
      weeklyMenusApi.forCook(c.id).then(res => setWeeklyMenus(res.menus ?? [])).catch(() => {});
      cooksApi.getMenu(c.id).then(res => setArchiveItems(res.items ?? [])).catch(() => {});
    } catch {
      feedback.error(t('cook_public.load_failed'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  useEffect(() => {
    if (tab === 'gallery' && cook && !gallery) {
      galleryApi.forCook(cook.id).then(setGallery).catch(() => setGallery({ albums: [], photos: [] }));
    }
    if (tab === 'community' && cook) {
      chopTalkApi.getPosts(cook.id).then(res => setTalkPosts(res.posts ?? [])).catch(() => {});
    }
    if (tab === 'content' && cook) {
      // Creator diary posts
      import('../../src/api/posts').then(({ postsApi }) => {
        postsApi.list({ cook_id: cook.id }).then(res => setContentPosts(res.posts ?? [])).catch(() => {});
      }).catch(() => {});
      // Customer posts tagging this creator
      customerPostsApi.list({ cook_id: cook.id }).then(res => setCustomerPosts(res.posts ?? [])).catch(() => {});
    }
  }, [tab, cook]);

  const profileUrl = useMemo(() => {
    if (!cook) return '';
    if (cook.profile_slug) return `${BASE_URL}/creator/${cook.profile_slug}`;
    return `${BASE_URL}/cook/${cook.id}`;
  }, [cook]);

  // Report a gallery photo or album. The viewer is a Modal and iOS won't stack
  // the action sheet's Modal on top of it, so close it first.
  const reportGallery = (target: { photo_id: string } | { album_id: string }) => {
    setViewing(null);
    if (!isAuthenticated) { router.push('/(auth)/phone' as any); return; }
    setTimeout(() => {
      feedback.actionSheet({
        title: t('gallery.report_title'),
        actions: (['not_their_work', 'inappropriate', 'misleading_price', 'other'] as const).map((reason) => ({
          label: t(`gallery.report_reason_${reason}`),
          onPress: async () => {
            try {
              await galleryApi.report(target, reason);
              feedback.success(t('gallery.report_sent'));
            } catch {
              feedback.error(t('gallery.report_failed'));
            }
          },
        })),
      });
    }, 350);
  };

  useEffect(() => { setBlocked(!!(cook as any)?.viewer_blocked); }, [cook]);

  const unblock = async () => {
    if (!cook) return;
    try {
      await blocksApi.unblock(cook.user_id);
      setBlocked(false);
      feedback.success(t('blocks.unblocked_toast'));
    } catch {
      feedback.error(t('blocks.failed'));
    }
  };

  // Header "more" menu: block or unblock this kitchen.
  const openMore = () => {
    if (!isAuthenticated) { router.push('/(auth)/phone' as any); return; }
    if (!cook) return;
    const name = cook.display_name;
    feedback.actionSheet({
      title: name,
      actions: [{
        label: t('report.report_kitchen'),
        icon: 'flag-outline',
        onPress: () => report('cook', cook.id, { afterSheet: true }),
      }, blocked
        ? { label: t('blocks.unblock'), onPress: () => { void unblock(); } }
        : {
            label: t('blocks.block', { name }),
            destructive: true,
            onPress: () => { setTimeout(() => feedback.confirm({
              title: t('blocks.confirm_title', { name }),
              message: t('blocks.confirm_body'),
              confirmLabel: t('blocks.block_short'),
              danger: true,
              onConfirm: async () => {
                try {
                  await blocksApi.blockCook(cook.id);
                  setBlocked(true);
                  setIsFollowing(false);
                  feedback.success(t('blocks.blocked_toast'));
                } catch {
                  feedback.error(t('blocks.failed'));
                }
              },
            }), 350); },
          }],
    });
  };

  const handleFollow = async () => {
    if (!isAuthenticated) { router.push('/(auth)/phone' as any); return; }
    if (!cook) return;
    setFollowLoading(true);
    try {
      if (isFollowing) {
        await followsApi.unfollow(cook.id);
        setIsFollowing(false);
        setCook(prev => prev ? { ...prev, platform_follower_count: (prev.platform_follower_count ?? 1) - 1 } : prev);
      } else {
        await followsApi.follow(cook.id);
        setIsFollowing(true);
        setCook(prev => prev ? { ...prev, platform_follower_count: (prev.platform_follower_count ?? 0) + 1 } : prev);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    } catch {
      feedback.error(t('cook_public.follow_update_failed'));
    } finally {
      setFollowLoading(false);
    }
  };

  const postTalk = async () => {
    if (!isAuthenticated) { router.push('/(auth)/phone' as any); return; }
    if (!cook || !newPostBody.trim()) return;
    setPosting(true);
    try {
      const res = await chopTalkApi.post(cook.id, { body: newPostBody.trim() });
      setTalkPosts(prev => [res.post, ...prev]);
      setNewPostBody('');
    } catch (e: any) {
      feedback.error(t('cook_public.post_failed'), e.error ?? t('cook_public.post_failed_body'));
    } finally { setPosting(false); }
  };

  const loadReplies = async (postId: string) => {
    try {
      const res = await chopTalkApi.getReplies(postId);
      setReplies(prev => ({ ...prev, [postId]: res.replies ?? [] }));
    } catch {}
  };

  const postReply = async (postId: string) => {
    if (!isAuthenticated || !replyBody.trim()) return;
    try {
      const res = await chopTalkApi.reply(postId, replyBody.trim());
      setReplies(prev => ({ ...prev, [postId]: [...(prev[postId] ?? []), res.reply] }));
      setReplyBody('');
      setReplyingTo(null);
    } catch {}
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <SkeletonProfile />
      </SafeAreaView>
    );
  }

  if (!cook) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.errorState}>
          <Text style={styles.errorText}>{t('cook_public.creator_not_found')}</Text>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Text style={styles.backBtnText}>{t('cook_public.go_back')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const creatorTypeLabels = (cook.creator_types ?? ['home_cook'])
    .map(ct => CREATOR_TYPE_LABELS[ct as CreatorType] ?? ct)
    .join(' · ');

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.headerBtn}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {isOwnProfile && (
            <TouchableOpacity
              style={[styles.headerBtn, viewAsCustomer && { backgroundColor: C.honey }]}
              onPress={() => setViewAsCustomer(v => !v)}
            >
              <Ionicons name={viewAsCustomer ? 'eye' : 'eye-outline'} size={20} color={viewAsCustomer ? C.spice : C.ink} />
            </TouchableOpacity>
          )}
          {isOwnProfile && (
            <TouchableOpacity
              style={styles.headerBtn}
              onPress={() => router.push('/creator-branding' as any)}
            >
              <Ionicons name="color-palette-outline" size={20} color={C.ink} />
            </TouchableOpacity>
          )}
          {!isOwnProfile && (
            <TouchableOpacity style={styles.headerBtn} onPress={openMore} accessibilityRole="button" accessibilityLabel={t('blocks.more')}>
              <Ionicons name="ellipsis-horizontal" size={22} color={C.ink} />
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.headerBtn} onPress={() => setShowShareModal(true)}>
            <Ionicons name="share-outline" size={22} color={C.ink} />
          </TouchableOpacity>
        </View>
      </View>

      {/* View As Customer banner */}
      {isOwnProfile && viewAsCustomer && (
        <View style={styles.viewAsBanner}>
          <Ionicons name="eye-outline" size={14} color={C.canvas} />
          <Text style={styles.viewAsBannerText}>{t('cook_public.previewing_as_customer')}</Text>
          <TouchableOpacity onPress={() => setViewAsCustomer(false)}>
            <Text style={styles.viewAsBannerExit}>{t('cook_public.exit')}</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Cover image */}
      {cook.cover_image && (
        <View style={styles.coverWrap}>
          <Image source={{ uri: cook.cover_image }} style={styles.coverImage} resizeMode="cover" />
          <View style={styles.coverOverlay} />
        </View>
      )}

      <FormScrollView
        // Child 0 is everything above the tabs, child 1 is the tab bar, which
        // sticks. (The index used to count the bio as child 1, so the bio
        // stuck to the top and slid over the Follow button and the tabs.)
        stickyHeaderIndices={[1]}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: tailSpace }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.spice} />}
      >
        <View>
        {/* Hero section */}
        <View style={styles.heroSection}>
          {/* Avatar: overlaps bottom of cover image */}
          <View style={styles.heroAvatarRow}>
            <TouchableOpacity
              onPress={() => cookStories.length > 0 && setViewingStories(true)}
              activeOpacity={cookStories.length > 0 ? 0.7 : 1}
            >
              <Avatar
                avatarUrl={cook.avatar_url}
                name={cook.display_name}
                size={84}
                hasStory={cookStories.length > 0}
                isLive={cook.is_live}
                onStoryPress={cookStories.length > 0 ? () => setViewingStories(true) : undefined}
              />
            </TouchableOpacity>
          </View>

          {/* Name and info — clearly below the cover */}
          <View style={styles.heroInfo}>
            <View style={styles.nameRow}>
              <Text style={styles.cookName}>{cook.display_name}</Text>
              {cook.food_safety_verified && (
                <Ionicons name="shield-checkmark" size={16} color={C.leaf} />
              )}
            </View>
            <Text style={styles.creatorTypes}>{creatorTypeLabels}</Text>
            {cook.location && (
              <View style={styles.locationRow}>
                <Ionicons name="location-outline" size={13} color={C.bodySoft} />
                <Text style={styles.locationText}>{cook.location}</Text>
              </View>
            )}
            <View style={styles.statsRow}>
              <View style={styles.stat}>
                <Text style={styles.statValue}>{cook.platform_follower_count ?? 0}</Text>
                <Text style={styles.statLabel}>{t('cook_public.followers')}</Text>
              </View>
              <View style={styles.stat}>
                <Text style={styles.statValue}>{cook.total_orders ?? 0}</Text>
                <Text style={styles.statLabel}>{t('cook_public.orders')}</Text>
              </View>
              {cook.average_rating > 0 && (
                <View style={styles.stat}>
                  <Text style={styles.statValue}>{Number(cook.average_rating ?? 0).toFixed(1)} ★</Text>
                  <Text style={styles.statLabel}>{t('cook_public.rating')}</Text>
                </View>
              )}
            </View>
          </View>
        </View>

        {/* Bio */}
        {cook.bio ? <Text style={styles.bio}>{cook.bio}</Text> : null}

        {/* CTA buttons */}
        <View style={styles.ctaRow}>
          <TouchableOpacity
            style={[styles.followBtn, isFollowing && styles.followingBtn]}
            onPress={handleFollow}
            disabled={followLoading}
          >
            {followLoading ? (
              <ActivityIndicator size="small" color={isFollowing ? C.spice : C.canvas} />
            ) : (
              <Text style={[styles.followBtnText, isFollowing && styles.followingBtnText]}>
                {isFollowing ? t('cook_public.following') : t('cook_public.follow')}
              </Text>
            )}
          </TouchableOpacity>

          {cook.accepts_private_chef && (
            <TouchableOpacity
              style={styles.hireBtn}
              onPress={() => router.push({ pathname: '/hire/[cookId]', params: { cookId: cook.id } } as any)}
            >
              <Ionicons name="calendar-outline" size={15} color={C.canvas} />
              <Text style={styles.hireBtnText}>{t('cook_public.book_chef')}</Text>
            </TouchableOpacity>
          )}

          {cook.accepts_catering && (
            <TouchableOpacity
              style={styles.cateringBtn}
              onPress={() => router.push({ pathname: '/catering/request', params: { cookId: cook.id } } as any)}
            >
              <Ionicons name="restaurant-outline" size={15} color={C.spice} />
              <Text style={styles.cateringBtnText}>{t('cook_public.catering')}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Service detail that used to live in the Services tab — the tab held
            nothing but the two buttons above, so the facts moved here. */}
        {(() => {
          if (!cook.accepts_private_chef && !cook.accepts_catering) return null;
          const meta = [
            (cook as any).service_regions?.length > 0
              ? t('cook_public.service_areas', { areas: (cook as any).service_regions.join(', ') })
              : null,
            cook.accepts_catering && (cook as any).max_guest_count
              ? t('cook_public.service_capacity', { count: (cook as any).max_guest_count })
              : null,
          ].filter(Boolean).join(' · ');
          if (!meta) return null;
          return <Text style={styles.serviceMetaLine}>{meta}</Text>;
        })()}

        {/* Verified social accounts. This is the public end of the social
            integrations: the handle a creator proved they own via OAuth, linked
            out, plus the audience tier it earns. The API sends OAuth-verified
            handles only, so nothing here can point at someone else's account. */}
        {cook.verified_socials?.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.badgeRow}
            contentContainerStyle={{ paddingHorizontal: Spacing.lg }}
          >
            {cook.verified_socials.map(s => (
              <TouchableOpacity
                key={s.platform}
                style={styles.socialChip}
                onPress={() => { if (s.profile_url) Linking.openURL(s.profile_url); }}
                disabled={!s.profile_url}
                activeOpacity={0.75}
              >
                <Ionicons name={SOCIAL_ICONS[s.platform]} size={13} color={C.spice} />
                <Text style={styles.socialHandle}>@{s.handle}</Text>
                <Ionicons name="checkmark-circle" size={12} color={C.successFg} />
                {/* null means the platform withheld the number — show nothing
                    rather than implying an audience of zero. */}
                {s.follower_count !== null && (
                  <Text style={styles.socialCount}>
                    {t('cook_public.social_followers', { count: s.follower_count.toLocaleString() })}
                  </Text>
                )}
              </TouchableOpacity>
            ))}
            {displayableBadgeTier(cook.social_badge_tier) && (
              <View style={styles.tierPill}>
                <Text style={styles.tierPillText}>
                  {t(`cook_public.tier_${displayableBadgeTier(cook.social_badge_tier)}`)}
                </Text>
              </View>
            )}
          </ScrollView>
        )}

        {/* Trust badges */}
        {certifications.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.badgeRow} contentContainerStyle={{ paddingHorizontal: Spacing.lg }}>
            {cook.food_safety_verified && (
              <View style={styles.badge}>
                <Ionicons name="shield-checkmark" size={14} color={C.leaf} />
                <Text style={styles.badgeText}>{t('cook_public.badge_food_safe')}</Text>
              </View>
            )}
            {cook.health_certified && (
              <View style={styles.badge}>
                <Ionicons name="medkit-outline" size={14} color={C.healthFg} />
                <Text style={styles.badgeText}>{t('cook_public.badge_health_cert')}</Text>
              </View>
            )}
            {cook.licensed_kitchen && (
              <View style={styles.badge}>
                <Ionicons name="business-outline" size={14} color={C.spice} />
                <Text style={styles.badgeText}>{t('cook_public.badge_licensed_kitchen')}</Text>
              </View>
            )}
            {cook.professional_chef && (
              <View style={styles.badge}>
                <Ionicons name="ribbon-outline" size={14} color={C.ember} />
                <Text style={styles.badgeText}>{t('cook_public.badge_pro_chef')}</Text>
              </View>
            )}
          </ScrollView>
        )}

        {/* Membership tiers: renders only when the creator offers some */}
        <MembershipSection cookId={cook.id} cookName={cook.display_name} ownerUserId={cook.user_id} />
        </View>

        {/* Tab bar (sticky) */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabBar} contentContainerStyle={styles.tabBarContent}>
          {displayedTabs.map(tabDef => (
            <TouchableOpacity
              key={tabDef.key}
              style={[styles.tabItem, tab === tabDef.key && styles.tabItemActive]}
              onPress={() => setTab(tabDef.key)}
            >
              <Text style={[styles.tabLabel, tab === tabDef.key && styles.tabLabelActive]}>{tabDef.label}</Text>
            </TouchableOpacity>
          ))}
          {displayedTabs.length < visibleTabs.length && (
            <TouchableOpacity
              style={styles.tabItem}
              onPress={() => setShowAllTabs(true)}
              accessibilityLabel={t('cook_public.more_tabs')}
            >
              <Text style={styles.tabLabel}>{t('cook_public.more_tabs_label')}</Text>
            </TouchableOpacity>
          )}
          {showAllTabs && displayedTabs.length === visibleTabs.length && visibleTabs.length > 5 && (
            <TouchableOpacity
              style={styles.tabItem}
              onPress={() => setShowAllTabs(false)}
              accessibilityLabel={t('cook_public.show_fewer_tabs')}
            >
              <Text style={styles.tabLabel}>{t('cook_public.show_fewer_tabs_label')}</Text>
            </TouchableOpacity>
          )}
        </ScrollView>

        {/* Tab content */}
        {blocked ? (
          <View style={[styles.tabContent, { alignItems: 'center', paddingVertical: 32, gap: 12 }]}>
            <Ionicons name="ban-outline" size={32} color={C.bodySoft} />
            <Text style={{ color: C.body, fontSize: 15, textAlign: 'center' }}>{t('blocks.banner')}</Text>
            <TouchableOpacity onPress={unblock} accessibilityRole="button" style={{ borderWidth: 1, borderColor: C.borderWarm, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 10 }}>
              <Text style={{ color: C.ink, fontSize: 15, fontWeight: '600' }}>{t('blocks.unblock')}</Text>
            </TouchableOpacity>
          </View>
        ) : (
        <View style={styles.tabContent}>
          {tab === 'today' && <TodayTab items={todayItems} currency={cook.currency_code} cookId={cook.id} router={router} C={C} styles={styles} t={t} />}
          {tab === 'gallery' && (
            <GalleryTab
              gallery={gallery}
              albumId={galleryAlbumId}
              setAlbumId={setGalleryAlbumId}
              onOpen={setViewing}
              onReportAlbum={isOwnProfile ? undefined : (id: string) => reportGallery({ album_id: id })}
              C={C} styles={styles} t={t}
            />
          )}
          {tab === 'archive' && <ArchiveTab items={archiveItems} currency={cook.currency_code} router={router} C={C} styles={styles} t={t} />}
          {tab === 'weekly' && <WeeklyMenuTab menus={weeklyMenus} currency={cook.currency_code} C={C} styles={styles} t={t} />}
          {tab === 'store' && <StoreTab products={products} currency={cook.currency_code} router={router} C={C} styles={styles} t={t} />}
          {tab === 'courses' && <CoursesTab courses={courses} currency={cook.currency_code} router={router} C={C} styles={styles} t={t} />}
          {tab === 'content' && (
            <ContentTab
              creatorPosts={contentPosts}
              customerPosts={customerPosts}
              onReport={isOwnProfile ? undefined : report}
              myUserId={user?.id}
              cookId={cook.id}
              router={router}
              C={C} styles={styles} t={t}
            />
          )}
          {tab === 'community' && (
            <CommunityTab
              posts={talkPosts}
              onReport={report}
              myUserId={user?.id}
              cookId={cook.id}
              newPostBody={newPostBody}
              setNewPostBody={setNewPostBody}
              onPost={postTalk}
              posting={posting}
              expandedPost={expandedPost}
              setExpandedPost={(pid: string | null) => {
                setExpandedPost(pid);
                if (pid && !replies[pid]) loadReplies(pid);
              }}
              replies={replies}
              replyBody={replyBody}
              setReplyBody={setReplyBody}
              replyingTo={replyingTo}
              setReplyingTo={setReplyingTo}
              onReply={postReply}
              isAuthenticated={isAuthenticated}
              C={C} styles={styles} t={t}
            />
          )}
          {tab === 'reviews' && <ReviewsTab reviews={reviews} cook={cook} onReport={report} myUserId={user?.id} C={C} styles={styles} t={t} />}
        </View>
        )}
      </FormScrollView>

      {/* Story viewer */}
      {viewingStories && cookStories.length > 0 && (
        <StoryViewer
          entry={{ cook: { id: cook.id, display_name: cook.display_name, username: cook.username, avatar_url: cook.avatar_url, is_live: cook.is_live }, stories: cookStories, has_unseen: false }}
          startIndex={0}
          onClose={() => setViewingStories(false)}
          onViewed={() => {}}
        />
      )}

      {/* Gallery modal */}
      <Modal visible={!!galleryPhoto} transparent animationType="fade" onRequestClose={() => setGalleryPhoto(null)}>
        <TouchableOpacity style={styles.galleryOverlay} onPress={() => setGalleryPhoto(null)}>
          {galleryPhoto && (
            <Image source={{ uri: galleryPhoto }} style={styles.galleryImage} resizeMode="contain" />
          )}
        </TouchableOpacity>
      </Modal>

      {/* Gallery photo viewer: price (with the viewer's-currency estimate), order, report */}
      <Modal visible={!!viewing} transparent animationType="fade" onRequestClose={() => setViewing(null)}>
        <View style={styles.galleryOverlay}>
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => setViewing(null)} />
          {viewing && (
            <>
              <Image source={{ uri: viewing.url }} style={styles.viewerImage} resizeMode="contain" />
              <View style={styles.viewerInfo}>
                {!!viewing.title && <Text style={styles.viewerTitle} numberOfLines={2}>{viewing.title}</Text>}
                {viewing.price != null && (
                  <Text style={styles.viewerPrice}>
                    {viewing.price_is_guide
                      ? t('gallery.from_price', { price: fmtMoney(viewing.price, viewing.currency_code) })
                      : fmtMoney(viewing.price, viewing.currency_code)}
                  </Text>
                )}
                <View style={styles.viewerActions}>
                  {viewing.menu_item_id && (
                    <TouchableOpacity
                      style={styles.viewerOrderBtn}
                      onPress={() => {
                        const itemId = viewing.menu_item_id;
                        setViewing(null);
                        router.push({ pathname: '/item/[id]', params: { id: itemId } } as any);
                      }}
                    >
                      <Text style={styles.viewerOrderText}>{t('gallery.order_this')}</Text>
                    </TouchableOpacity>
                  )}
                  {viewing.source === 'gallery' && !isOwnProfile && (
                    <TouchableOpacity style={styles.viewerReportBtn} onPress={() => reportGallery({ photo_id: viewing.id })}>
                      <Ionicons name="flag-outline" size={16} color="#FFFFFF" />
                      <Text style={styles.viewerReportText}>{t('gallery.report')}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            </>
          )}
        </View>
      </Modal>

      {/* Share — one sheet, shared with creator branding and the cook profile */}
      <CreatorShareSheet
        visible={showShareModal}
        onClose={() => setShowShareModal(false)}
        profileUrl={profileUrl}
        displayName={cook.display_name}
        handle={cook.username ?? null}
        avatarUrl={cook.avatar_url}
        shareMessage={t('cook_public.share_check_out_link', { name: cook.display_name, url: profileUrl })}
      />
    </SafeAreaView>
  );
}

// ── Sub-tab components ────────────────────────────────────────────────────────

function TodayTab({ items, currency, cookId, router, C, styles, t }: any) {
  if (!items.length) {
    return (
      <View style={styles.emptyState}>
        <Ionicons name="restaurant-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyTitle}>{t('cook_public.today_empty_title')}</Text>
        <Text style={styles.emptyBody}>{t('cook_public.today_empty_body')}</Text>
      </View>
    );
  }
  return (
    <View style={styles.grid}>
      {items.map((item: MenuItem) => (
        <TouchableOpacity
          key={item.id}
          style={styles.dishCard}
          onPress={() => router.push({ pathname: '/item/[id]', params: { id: item.id } } as any)}
        >
          <DishPhoto uri={(item as any).photos?.[0]} style={styles.dishPhoto} />
          {(item as any).video_url && (
            <View style={styles.videoBadge}>
              <Ionicons name="play" size={10} color="#fff" />
            </View>
          )}
          <View style={styles.dishInfo}>
            <Text style={styles.dishName} numberOfLines={2}>{item.title}</Text>
            <Text style={styles.dishPrice}>{fmtMoney((item as any).base_price ?? item.unit_price, currency)}</Text>
            {(item as any).dietary_labels?.length > 0 && (
              <View style={styles.labelRow}>
                {(item as any).dietary_labels.slice(0, 2).map((l: string) => (
                  <View key={l} style={styles.dietLabel}>
                    <Text style={styles.dietLabelText}>{l}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        </TouchableOpacity>
      ))}
    </View>
  );
}

// Album covers on top; below, a grid of every photo (album photos included).
// Tapping a cover narrows the grid to that album.
function GalleryTab({ gallery, albumId, setAlbumId, onOpen, onReportAlbum, C, styles, t }: {
  gallery: { albums: GalleryAlbum[]; photos: GalleryPhoto[] } | null;
  albumId: string | null;
  setAlbumId: (id: string | null) => void;
  onOpen: (p: GalleryPhoto) => void;
  onReportAlbum?: (id: string) => void;
  C: AppColors; styles: any; t: (k: string, o?: any) => string;
}) {
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - Spacing.lg * 2 - 4 * 2) / 3);

  if (!gallery) return <ActivityIndicator color={C.spice} style={{ marginVertical: Spacing.xl }} />;
  if (!gallery.photos.length) {
    return (
      <View style={styles.emptyState}>
        <Ionicons name="images-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyTitle}>{t('gallery.public_empty')}</Text>
      </View>
    );
  }

  const album = albumId ? gallery.albums.find((a) => a.id === albumId) : null;
  const photos = album ? gallery.photos.filter((p) => p.album_id === album.id) : gallery.photos;

  return (
    <View>
      {gallery.albums.length > 0 && !album && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.albumRow}>
          {gallery.albums.map((a) => (
            <TouchableOpacity key={a.id} style={styles.albumCard} onPress={() => setAlbumId(a.id)}>
              <Image source={{ uri: a.cover_url ?? undefined }} style={styles.albumCover} />
              <Text style={styles.albumName} numberOfLines={1}>{a.name}</Text>
              <Text style={styles.albumCount}>{t('gallery.photo_count', { count: a.photo_count })}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {album && (
        <View style={styles.albumHeader}>
          <TouchableOpacity onPress={() => setAlbumId(null)} hitSlop={10}>
            <Ionicons name="chevron-back" size={20} color={C.ink} />
          </TouchableOpacity>
          <Text style={styles.albumHeaderTitle} numberOfLines={1}>{album.name}</Text>
          {onReportAlbum && (
            <TouchableOpacity onPress={() => onReportAlbum(album.id)} hitSlop={10}>
              <Text style={styles.albumHeaderLink}>{t('gallery.report')}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <View style={styles.photoGrid}>
        {photos.map((p) => (
          <TouchableOpacity key={p.id} onPress={() => onOpen(p)} activeOpacity={0.85}>
            <Image source={{ uri: p.url }} style={[styles.photoTile, { width: tile, height: tile }]} />
            {p.price != null && (
              <View style={styles.photoPrice}>
                <Text style={styles.photoPriceText} numberOfLines={1}>
                  {p.price_is_guide
                    ? t('gallery.from_price', { price: fmtCurrency(p.price, p.currency_code) })
                    : fmtCurrency(p.price, p.currency_code)}
                </Text>
              </View>
            )}
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

function ArchiveTab({ items, currency, router, C, styles, t }: any) {
  if (!items.length) {
    return (
      <View style={styles.emptyState}>
        <Ionicons name="cube-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyTitle}>{t('cook_public.archive_empty_title')}</Text>
      </View>
    );
  }
  return (
    <View style={styles.grid}>
      {items.map((item: any) => (
        <TouchableOpacity
          key={item.id}
          style={[styles.dishCard, !item.is_available && styles.dishCardUnavailable]}
          onPress={() => router.push({ pathname: '/item/[id]', params: { id: item.id } } as any)}
        >
          <DishPhoto uri={item.photos?.[0]} style={styles.dishPhoto} />
          {item.video_url && (
            <View style={styles.videoBadge}>
              <Ionicons name="play" size={10} color="#fff" />
            </View>
          )}
          <View style={styles.dishInfo}>
            <Text style={styles.dishName} numberOfLines={2}>{item.name ?? item.title}</Text>
            <Text style={styles.dishPrice}>{fmtMoney(item.base_price ?? item.unit_price, currency)}</Text>
            {!item.is_available && <Text style={styles.unavailableTag}>{t('cook_public.unavailable')}</Text>}
          </View>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function WeeklyMenuTab({ menus, currency, C, styles, t }: any) {
  if (!menus.length) {
    return (
      <View style={styles.emptyState}>
        <Ionicons name="calendar-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyTitle}>{t('cook_public.weekly_empty_title')}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: Spacing.md }}>
      {menus.map((menu: WeeklyMenu) => (
        <View key={menu.id} style={styles.weeklyCard}>
          <Text style={styles.weeklyTitle}>{menu.title ?? t('cook_public.week_of', { date: menu.week_start })}</Text>
          {menu.description && <Text style={styles.weeklyDesc}>{menu.description}</Text>}
          {menu.items.map((item, i) => (
            <View key={i} style={styles.weeklyItem}>
              <View style={styles.weeklyItemLeft}>
                <Text style={styles.weeklyItemDay}>{item.day ?? t('cook_public.day_number', { number: i + 1 })}</Text>
                <Text style={styles.weeklyItemName}>{item.name}</Text>
                {item.description && <Text style={styles.weeklyItemDesc} numberOfLines={1}>{item.description}</Text>}
              </View>
              <Text style={styles.weeklyItemPrice}>{fmtMoney(item.price, currency)}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function StoreTab({ products, currency, router, C, styles, t }: any) {
  if (!products.length) {
    return (
      <View style={styles.emptyState}>
        <Ionicons name="book-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyTitle}>{t('cook_public.store_empty_title')}</Text>
        <Text style={styles.emptyBody}>{t('cook_public.store_empty_body')}</Text>
      </View>
    );
  }
  return (
    <View style={styles.grid}>
      {products.map((p: DigitalProduct) => (
        <TouchableOpacity
          key={p.id}
          style={styles.productCard}
          onPress={() => router.push({ pathname: '/product/[id]', params: { id: p.id } } as any)}
        >
          {p.cover_image ? (
            <Image source={{ uri: p.cover_image }} style={styles.productCover} />
          ) : (
            <View style={[styles.productCover, styles.productCoverPlaceholder]}>
              <Ionicons name="book-outline" size={32} color={C.bodySoft} />
            </View>
          )}
          <View style={styles.productInfo}>
            <View style={styles.productTypeBadge}>
              <Text style={styles.productTypeText}>{p.type.replace('_', ' ')}</Text>
            </View>
            <Text style={styles.productTitle} numberOfLines={2}>{p.title}</Text>
            <Text style={styles.productPrice}>{Number(p.price) === 0 ? t('cook_public.free') : fmtMoney(Number(p.price), currency)}</Text>
          </View>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function CoursesTab({ courses, currency, router, C, styles, t }: any) {
  if (!courses.length) {
    return (
      <View style={styles.emptyState}>
        <Ionicons name="school-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyTitle}>{t('cook_public.courses_empty_title')}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: Spacing.md }}>
      {courses.map((c: Course) => { const free = c.is_free || Number(c.price ?? 0) === 0; return (
        <TouchableOpacity
          key={c.id}
          style={styles.courseCard}
          onPress={() => router.push({ pathname: '/course/[id]', params: { id: c.id } } as any)}
        >
          {c.cover_image && <Image source={{ uri: c.cover_image }} style={styles.courseCover} />}
          <View style={styles.courseInfo}>
            <View style={styles.courseRow}>
              {c.difficulty_level && (
                <View style={styles.diffBadge}><Text style={styles.diffText}>{c.difficulty_level}</Text></View>
              )}
              {free && (
                <View style={styles.freeBadge}><Text style={styles.freeText}>{t('cook_public.free')}</Text></View>
              )}
            </View>
            <Text style={styles.courseTitle}>{c.title}</Text>
            <Text style={styles.courseDesc} numberOfLines={2}>{c.description}</Text>
            <View style={styles.courseMeta}>
              <Text style={styles.courseMetaText}>{t('cook_public.lessons_count', { count: c.lesson_count })}</Text>
              {c.duration_hours && <Text style={styles.courseMetaText}>{t('cook_public.hours_abbrev', { count: c.duration_hours })}</Text>}
            </View>
            <Text style={styles.coursePrice}>{free ? t('cook_public.free') : fmtMoney(Number(c.price), currency)}</Text>
          </View>
        </TouchableOpacity>
      ); })}
    </View>
  );
}

function ContentTab({ creatorPosts, customerPosts, cookId, onReport, myUserId, router, C, styles, t }: any) {
  const [activeView, setActiveView] = useState<'creator' | 'customers'>('creator');

  const allPosts = activeView === 'creator' ? creatorPosts : customerPosts;

  return (
    <View style={{ gap: Spacing.md }}>
      <View style={styles.contentToggle}>
        <TouchableOpacity
          style={[styles.contentToggleBtn, activeView === 'creator' && styles.contentToggleBtnActive]}
          onPress={() => setActiveView('creator')}
        >
          <Text style={[styles.contentToggleText, activeView === 'creator' && styles.contentToggleTextActive]}>
            {t('cook_public.creator_posts')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.contentToggleBtn, activeView === 'customers' && styles.contentToggleBtnActive]}
          onPress={() => setActiveView('customers')}
        >
          <Text style={[styles.contentToggleText, activeView === 'customers' && styles.contentToggleTextActive]}>
            {t('cook_public.customer_posts')}
          </Text>
        </TouchableOpacity>
      </View>

      {!allPosts?.length ? (
        <View style={styles.emptyState}>
          <Ionicons name={activeView === 'creator' ? 'images-outline' : 'heart-outline'} size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
          <Text style={styles.emptyTitle}>
            {activeView === 'creator' ? t('cook_public.no_posts_yet') : t('cook_public.no_customer_posts_yet')}
          </Text>
          <Text style={styles.emptyBody}>
            {activeView === 'customers' ? t('cook_public.customer_posts_empty_body') : ''}
          </Text>
        </View>
      ) : (
        <View style={styles.grid}>
          {allPosts.map((post: any) => (
            <TouchableOpacity key={post.id} style={styles.contentCard}>
              {post.video_url || post.video_thumbnail ? (
                <View style={styles.contentThumb}>
                  {post.video_thumbnail
                    ? <Image source={{ uri: post.video_thumbnail }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                    : <View style={{ flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center' }}>
                        <Ionicons name="play-circle" size={32} color={C.canvas} />
                      </View>
                  }
                  <View style={styles.videoBadge}>
                    <Ionicons name="play" size={10} color="#fff" />
                  </View>
                </View>
              ) : (post.photo_urls?.[0] || post.photos?.[0]) ? (
                <Image
                  source={{ uri: post.photo_urls?.[0] ?? post.photos?.[0] }}
                  style={styles.contentThumb}
                  resizeMode="cover"
                />
              ) : (
                <View style={[styles.contentThumb, { backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center' }]}>
                  <Ionicons name="text-outline" size={24} color={C.bodySoft} />
                </View>
              )}
              {post.body && (
                <Text style={styles.contentCaption} numberOfLines={2}>
                  {post.body}
                </Text>
              )}
              <View style={styles.contentMeta}>
                <Ionicons name="heart-outline" size={12} color={C.bodySoft} />
                <Text style={styles.contentMetaText}>{post.like_count ?? 0}</Text>
                {activeView === 'customers' && post.author_name && (
                  <Text style={styles.contentAuthor} numberOfLines={1}>· {post.author_name}</Text>
                )}
                {onReport && (activeView === 'creator' || post.user_id !== myUserId) && (
                  <TouchableOpacity
                    style={styles.reportLink}
                    hitSlop={10}
                    onPress={() => onReport(activeView === 'creator' ? 'diary_post' : 'customer_post', post.id)}
                    accessibilityRole="button"
                    accessibilityLabel={t('report.report_post')}
                  >
                    <Ionicons name="flag-outline" size={13} color={C.bodySoft} />
                  </TouchableOpacity>
                )}
              </View>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}

function CommunityTab({
  posts, cookId, onReport, myUserId, newPostBody, setNewPostBody, onPost, posting,
  expandedPost, setExpandedPost, replies, replyBody, setReplyBody,
  replyingTo, setReplyingTo, onReply, isAuthenticated, C, styles, t,
}: any) {
  return (
    <View style={{ gap: Spacing.md }}>
      {isAuthenticated && (
        <View style={styles.talkComposer}>
          <TextInput
            style={styles.talkInput}
            value={newPostBody}
            onChangeText={setNewPostBody}
            placeholder={t('cook_public.community_composer_placeholder')}
            placeholderTextColor={C.stone}
            multiline
          />
          <TouchableOpacity
            style={[styles.talkPostBtn, (!newPostBody.trim() || posting) && styles.talkPostBtnDisabled]}
            onPress={onPost}
            disabled={!newPostBody.trim() || posting}
          >
            {posting ? <ActivityIndicator size="small" color={C.canvas} /> : (
              <Text style={styles.talkPostBtnText}>{t('cook_public.post')}</Text>
            )}
          </TouchableOpacity>
        </View>
      )}
      {!posts.length ? (
        <View style={styles.emptyState}>
          <Ionicons name="chatbubble-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
          <Text style={styles.emptyTitle}>{t('cook_public.community_empty_title')}</Text>
          <Text style={styles.emptyBody}>{t('cook_public.community_empty_body')}</Text>
        </View>
      ) : (
        posts.map((post: ChopTalkPost) => (
          <View key={post.id} style={styles.talkPost}>
            <View style={styles.talkPostHeader}>
              <Text style={styles.talkAuthor}>{post.author_name ?? t('cook_public.default_customer_name')}</Text>
              <View style={styles.talkMetaRight}>
                <Text style={styles.talkTime}>{relativeTime(post.created_at)}</Text>
                {post.customer_id !== myUserId && (
                  <TouchableOpacity hitSlop={10} onPress={() => onReport('chop_talk_post', post.id)}
                    accessibilityRole="button" accessibilityLabel={t('report.report_post')}>
                    <Ionicons name="flag-outline" size={14} color={C.bodySoft} />
                  </TouchableOpacity>
                )}
              </View>
            </View>
            <Text style={styles.talkBody}>{post.body}</Text>
            <TouchableOpacity
              style={styles.talkReplyBtn}
              onPress={() => {
                setExpandedPost(expandedPost === post.id ? null : post.id);
                if (replyingTo !== post.id) setReplyingTo(null);
              }}
            >
              <Text style={styles.talkReplyBtnText}>{t('cook_public.replies_count', { count: post.reply_count ?? 0 })}</Text>
            </TouchableOpacity>
            {expandedPost === post.id && (
              <View style={styles.repliesContainer}>
                {(replies[post.id] ?? []).map((r: ChopTalkReply) => (
                  <View key={r.id} style={styles.reply}>
                    <View style={styles.replyHeader}>
                      <Text style={styles.replyAuthor}>{r.author_name ?? t('cook_public.default_user_name')}</Text>
                      {r.author_id !== myUserId && (
                        <TouchableOpacity hitSlop={10} onPress={() => onReport('chop_talk_reply', r.id)}
                          accessibilityRole="button" accessibilityLabel={t('report.report_reply')}>
                          <Text style={styles.reportText}>{t('report.action')}</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    <Text style={styles.replyBody}>{r.body}</Text>
                  </View>
                ))}
                {isAuthenticated && (
                  <View style={styles.replyComposer}>
                    <TextInput
                      style={styles.replyInput}
                      value={replyingTo === post.id ? replyBody : ''}
                      onChangeText={text => { setReplyingTo(post.id); setReplyBody(text); }}
                      placeholder={t('cook_public.write_reply_placeholder')}
                      placeholderTextColor={C.stone}
                    />
                    <TouchableOpacity
                      style={styles.replySendBtn}
                      onPress={() => onReply(post.id)}
                      disabled={!replyBody.trim() || replyingTo !== post.id}
                    >
                      <Ionicons name="send" size={16} color={C.spice} />
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}
          </View>
        ))
      )}
    </View>
  );
}

function ReviewsTab({ reviews, cook, onReport, myUserId, C, styles, t }: any) {
  return (
    <View style={{ gap: Spacing.md }}>
      {cook.average_rating > 0 && (
        <View style={styles.ratingBanner}>
          <Text style={styles.ratingBig}>{Number(cook.average_rating ?? 0).toFixed(1)}</Text>
          <View>
            <Text style={styles.ratingStars}>
              {'★'.repeat(Math.round(cook.average_rating))}{'☆'.repeat(5 - Math.round(cook.average_rating))}
            </Text>
            <Text style={styles.ratingCount}>{t('cook_public.reviews_count', { count: cook.total_reviews ?? reviews.length })}</Text>
          </View>
        </View>
      )}
      {!reviews.length ? (
        <View style={styles.emptyState}>
          <Ionicons name="star-outline" size={36} color={C.bodySoft} style={{ marginBottom: 8 }} />
          <Text style={styles.emptyTitle}>{t('cook_public.reviews_empty_title')}</Text>
        </View>
      ) : (
        reviews.map((r: Review) => (
          <View key={r.id} style={styles.reviewCard}>
            <View style={styles.reviewHeader}>
              <Text style={styles.reviewAuthor}>{r.customer_name ?? t('cook_public.default_customer_name')}</Text>
              <Text style={styles.reviewStars}>{'★'.repeat(r.rating)}</Text>
            </View>
            {r.body && <Text style={styles.reviewComment}>{r.body}</Text>}
            <View style={styles.reviewFooter}>
              <Text style={styles.reviewTime}>{relativeTime(r.created_at)}</Text>
              {r.customer_id !== myUserId && cook.user_id !== myUserId && (
                <TouchableOpacity hitSlop={10} onPress={() => onReport('review', r.id)}
                  accessibilityRole="button" accessibilityLabel={t('report.report_review')}>
                  <Text style={styles.reportText}>{t('report.action')}</Text>
                </TouchableOpacity>
              )}
            </View>
            {r.cook_reply && (
              <View style={styles.cookReply}>
                <Text style={styles.cookReplyLabel}>{t('cook_public.creators_reply')}</Text>
                <Text style={styles.cookReplyText}>{r.cook_reply}</Text>
              </View>
            )}
          </View>
        ))
      )}
    </View>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: C.bg },
    header: {
      flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
      paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm,
    },
    headerBtn: {
      width: 44, height: 44, borderRadius: 22,
      backgroundColor: C.bgCard, ...Shadow.card,
      alignItems: 'center', justifyContent: 'center',
    },
    viewAsBanner: {
      flexDirection: 'row', alignItems: 'center', gap: 8,
      backgroundColor: C.spice, paddingHorizontal: Spacing.lg, paddingVertical: 8,
    },
    viewAsBannerText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.canvas, flex: 1 },
    viewAsBannerExit: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.canvas, textDecorationLine: 'underline' },
    coverWrap: { height: 180, position: 'relative', marginBottom: -42 },
    coverImage: { width: '100%', height: '100%' },
    coverOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.25)' },
    heroSection: { paddingHorizontal: Spacing.lg },
    heroAvatarRow: {
      marginBottom: Spacing.sm,
    },
    storyRing: { borderWidth: 3, borderColor: C.spice, borderRadius: 46 },
    heroInfo: { gap: 5, paddingTop: 4 },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    cookName: { fontFamily: Fonts.serif, fontSize: 26, color: C.ink },
    creatorTypes: { fontFamily: Fonts.sans, fontSize: 13, color: C.spiceText, letterSpacing: 0.3 },
    locationRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    locationText: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft },
    statsRow: { flexDirection: 'row', gap: Spacing.md, marginTop: 6 },
    stat: { alignItems: 'center' },
    statValue: { fontFamily: Fonts.sansMedium, fontSize: 18, color: C.ink },
    statLabel: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft },
    bio: {
      fontFamily: Fonts.sans, fontSize: 16, color: C.body,
      lineHeight: 24, paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm,
    },
    ctaRow: {
      flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md, flexWrap: 'wrap',
    },
    followBtn: {
      flex: 1, backgroundColor: C.ink, borderRadius: Radius.full,
      paddingVertical: 10, alignItems: 'center', justifyContent: 'center',
    },
    followingBtn: { backgroundColor: C.canvas, borderWidth: 1.5, borderColor: C.spice },
    followBtnText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
    followingBtnText: { color: C.spiceText },
    hireBtn: {
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: C.spice, borderRadius: Radius.full,
      paddingHorizontal: Spacing.md, paddingVertical: 10,
    },
    hireBtnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.canvas },
    cateringBtn: {
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: C.honey, borderRadius: Radius.full,
      paddingHorizontal: Spacing.md, paddingVertical: 10,
    },
    cateringBtnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },
    badgeRow: { marginTop: Spacing.md },
    badge: {
      flexDirection: 'row', alignItems: 'center', gap: 5,
      backgroundColor: C.successBg, borderRadius: Radius.full,
      paddingHorizontal: 10, paddingVertical: 5, marginRight: 8,
    },
    badgeText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.successFg },

    socialChip: {
      flexDirection: 'row', alignItems: 'center', gap: 5,
      backgroundColor: C.bg, borderRadius: Radius.full,
      borderWidth: 0.5, borderColor: C.borderWarm,
      paddingHorizontal: 10, paddingVertical: 5, marginRight: 8,
    },
    socialHandle: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.textInk },
    socialCount:  { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    tierPill: {
      justifyContent: 'center',
      backgroundColor: C.spice, borderRadius: Radius.full,
      paddingHorizontal: 10, paddingVertical: 5, marginRight: 8,
    },
    tierPillText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.canvas },
    tabBar: { backgroundColor: C.bg },
    tabBarContent: { paddingHorizontal: Spacing.lg, paddingVertical: 12, gap: 4 },
    tabItem: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: Radius.full, marginRight: 4 },
    tabItemActive: { backgroundColor: C.ink },
    tabLabel: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.bodySoft },
    tabLabelActive: { color: C.canvas },
    tabContent: { padding: Spacing.lg, paddingTop: Spacing.md },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.md },
    dishCard: { width: '47%', backgroundColor: C.bgCard, borderRadius: Radius.lg, overflow: 'hidden', ...Shadow.card, position: 'relative' },
    dishCardUnavailable: { opacity: 0.5 },
    dishPhoto: { width: '100%', height: 120 },
    videoBadge: {
      position: 'absolute', top: 8, left: 8,
      backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 4,
      width: 22, height: 22, alignItems: 'center', justifyContent: 'center',
    },
    dishInfo: { padding: Spacing.sm },
    dishName: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.ink, marginBottom: 3 },
    dishPrice: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.spiceText },
    labelRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 3, marginTop: 4 },
    dietLabel: { backgroundColor: C.healthBg, borderRadius: Radius.full, paddingHorizontal: 6, paddingVertical: 2 },
    dietLabelText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.healthFg },
    unavailableTag: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.errorFg, marginTop: 4 },
    weeklyCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card },
    weeklyTitle: { fontFamily: Fonts.sansMedium, fontSize: 18, color: C.ink, marginBottom: 4 },
    weeklyDesc: { fontFamily: Fonts.sans, fontSize: 14, color: C.body, marginBottom: Spacing.sm },
    weeklyItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 8, borderTopWidth: 1, borderTopColor: C.borderWarm },
    weeklyItemLeft: { flex: 1, marginRight: Spacing.sm },
    weeklyItemDay: { fontFamily: Fonts.sans, fontSize: 11, color: C.caps, textTransform: 'uppercase', letterSpacing: 0.8 },
    weeklyItemName: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.ink },
    weeklyItemDesc: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft },
    weeklyItemPrice: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.spiceText },
    serviceMetaLine: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, paddingHorizontal: Spacing.lg, marginTop: 8 },
    serviceCard: { flexDirection: 'row', gap: Spacing.md, backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card },
    serviceIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: C.honey, alignItems: 'center', justifyContent: 'center' },
    serviceBody: { flex: 1 },
    serviceTitle: { fontFamily: Fonts.sansMedium, fontSize: 18, color: C.ink, marginBottom: 4 },
    serviceDesc: { fontFamily: Fonts.sans, fontSize: 14, color: C.body, lineHeight: 21 },
    serviceRegions: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 4 },
    serviceActionBtn: { backgroundColor: C.spice, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 8, alignSelf: 'flex-start', marginTop: Spacing.sm },
    serviceActionText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.canvas },
    productCard: { width: '47%', backgroundColor: C.bgCard, borderRadius: Radius.lg, overflow: 'hidden', ...Shadow.card },
    productCover: { width: '100%', height: 130 },
    productCoverPlaceholder: { backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center' },
    productInfo: { padding: Spacing.sm },
    productTypeBadge: { backgroundColor: C.honey, borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start', marginBottom: 4 },
    productTypeText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.spiceText },
    productTitle: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.ink },
    productPrice: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.spiceText, marginTop: 4 },
    courseCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, overflow: 'hidden', ...Shadow.card },
    courseCover: { width: '100%', height: 140 },
    courseInfo: { padding: Spacing.md },
    courseRow: { flexDirection: 'row', gap: 6, marginBottom: 6 },
    diffBadge: { backgroundColor: C.infoBg, borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 3 },
    diffText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.infoFg },
    freeBadge: { backgroundColor: C.successBg, borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 3 },
    freeText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.successFg },
    courseTitle: { fontFamily: Fonts.sansMedium, fontSize: 18, color: C.ink, marginBottom: 4 },
    courseDesc: { fontFamily: Fonts.sans, fontSize: 14, color: C.body, lineHeight: 21, marginBottom: 8 },
    courseMeta: { flexDirection: 'row', gap: Spacing.md, marginBottom: 6 },
    courseMetaText: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft },
    coursePrice: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.spiceText },
    // Content tab
    contentToggle: { flexDirection: 'row', backgroundColor: C.bgCook, borderRadius: Radius.full, padding: 3 },
    contentToggleBtn: { flex: 1, paddingVertical: 8, borderRadius: Radius.full, alignItems: 'center' },
    contentToggleBtnActive: { backgroundColor: C.ink },
    contentToggleText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.bodySoft },
    contentToggleTextActive: { color: C.canvas },
    contentCard: { width: '47%', backgroundColor: C.bgCard, borderRadius: Radius.lg, overflow: 'hidden', ...Shadow.card },
    contentThumb: { width: '100%', height: 110, backgroundColor: C.bgCook, position: 'relative' },
    contentCaption: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.body, padding: 8, lineHeight: 16 },
    contentMeta: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingBottom: 8 },
    contentMetaText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    contentAuthor: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft, flex: 1 },
    // Community
    talkComposer: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-end', ...Shadow.card },
    talkInput: { flex: 1, fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.ink, maxHeight: 100, paddingVertical: 0 },
    talkPostBtn: { backgroundColor: C.spice, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 8 },
    talkPostBtnDisabled: { opacity: 0.4 },
    talkPostBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.canvas },
    talkPost: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card },
    talkPostHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
    talkAuthor: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.ink },
    talkTime: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    talkBody: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, lineHeight: 22 },
    talkReplyBtn: { marginTop: 8 },
    talkReplyBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.spiceText },
    repliesContainer: { marginTop: Spacing.sm, gap: Spacing.sm },
    reply: { backgroundColor: C.bgCook, borderRadius: Radius.md, padding: Spacing.sm, borderLeftWidth: 3, borderLeftColor: C.spice },
    replyAuthor: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.bodySoft },
    replyBody: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.body, marginTop: 2 },
    replyComposer: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: C.bgCook, borderRadius: Radius.md, paddingHorizontal: Spacing.sm },
    replyInput: { flex: 1, fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.ink, paddingVertical: 8 },
    replySendBtn: { padding: 8 },
    // Reviews
    ratingBanner: { flexDirection: 'row', alignItems: 'center', gap: Spacing.lg, backgroundColor: C.honey, borderRadius: Radius.lg, padding: Spacing.md },
    ratingBig: { fontFamily: Fonts.serif, fontSize: FontSize.xxl, color: C.spiceText },
    ratingStars: { fontSize: FontSize.lg, color: C.ember },
    ratingCount: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.body },
    reviewCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card },
    reviewHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
    reviewAuthor: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.ink },
    reviewStars: { fontSize: FontSize.sm, color: C.ember },
    reviewComment: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, lineHeight: 22 },
    reviewTime: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft, marginTop: 4 },
    reviewFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    replyHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    talkMetaRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    reportText: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft, textDecorationLine: 'underline' },
    reportLink: { marginLeft: 'auto', paddingLeft: 6 },
    cookReply: { backgroundColor: C.bgCook, borderRadius: Radius.md, padding: Spacing.sm, marginTop: 8 },
    cookReplyLabel: { fontFamily: Fonts.sansMedium, fontSize: FontSize.xs, color: C.spiceText, marginBottom: 2 },
    cookReplyText: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.body },
    // Misc
    emptyState: { alignItems: 'center', paddingVertical: Spacing.xxl },
    emptyIcon: { fontSize: 40, marginBottom: Spacing.sm },
    emptyTitle: { fontFamily: Fonts.sansMedium, fontSize: FontSize.lg, color: C.ink },
    emptyBody: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.bodySoft, textAlign: 'center', marginTop: 4 },
    errorState: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    errorText: { fontFamily: Fonts.sans, fontSize: FontSize.lg, color: C.body },
    backBtn: { marginTop: Spacing.md },
    backBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.spiceText },
    galleryOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' },
    galleryImage: { width: '100%', height: '80%' },
    // Gallery tab
    albumRow: { gap: 10, paddingBottom: Spacing.md },
    albumCard: { width: 120 },
    albumCover: { width: 120, height: 120, borderRadius: Radius.md, backgroundColor: C.bgCook },
    albumCoverOn: { borderWidth: 2, borderColor: C.spice },
    albumName: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.ink, marginTop: 6 },
    albumCount: { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft },
    albumHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: Spacing.sm },
    albumHeaderTitle: { flex: 1, fontFamily: Fonts.sansMedium, fontSize: 15, color: C.ink },
    albumHeaderLink: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft },
    photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
    photoTile: { borderRadius: 6, backgroundColor: C.bgCook },
    photoPrice: {
      position: 'absolute', left: 4, bottom: 4, maxWidth: '92%',
      backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2,
    },
    photoPriceText: { fontFamily: Fonts.sansMedium, fontSize: 10, color: '#FFFFFF' },
    viewerImage: { width: '100%', height: '62%' },
    viewerInfo: { width: '100%', paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, gap: 6 },
    viewerTitle: { fontFamily: Fonts.sansMedium, fontSize: 16, color: '#FFFFFF' },
    viewerPrice: { fontFamily: Fonts.sans, fontSize: 15, color: '#FFFFFF' },
    viewerActions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 },
    viewerOrderBtn: { backgroundColor: C.spice, borderRadius: 40, paddingHorizontal: 20, paddingVertical: 11 },
    viewerOrderText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: '#FFFFFF' },
    viewerReportBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 10 },
    viewerReportText: { fontFamily: Fonts.sans, fontSize: 13, color: '#FFFFFF' },
  });
}
