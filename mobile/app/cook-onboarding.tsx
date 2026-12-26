import i18n from 'i18next';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput,
  ActivityIndicator, KeyboardAvoidingView, Modal, FlatList,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomSpace } from '../src/hooks/useBottomSpace';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Linking } from 'react-native';
import { cooksApi } from '../src/api/cooks';
import { socialVerifyApi, INSTAGRAM_CONNECT_AVAILABLE } from '../src/api/socialVerify';
import GooglePlacesInput, { type PlaceLocation } from '../src/components/ui/GooglePlacesInput';
import { useAuth } from '../src/context/AuthContext';
import { useCookCurrency } from '../src/context/CurrencyContext';
import { ALL_CURRENCIES } from '../src/utils/currency';
import { Fonts, Spacing, Radius } from '../src/constants/theme';
import { useColors, type AppColors } from '../src/context/ThemeContext';
import { useFeedback } from '../src/components/feedback';
import { useTranslation } from 'react-i18next';
import {
  type CreatorType, CREATOR_TYPE_LABELS, CREATOR_TYPE_ICONS,
} from '../src/types';

const BANK_KEYS = [
  { key: 'access', code: '044' },
  { key: 'citi', code: '023' },
  { key: 'eco', code: '050' },
  { key: 'fidelity', code: '070' },
  { key: 'first', code: '011' },
  { key: 'fcmb', code: '214' },
  { key: 'gtbank', code: '058' },
  { key: 'heritage', code: '030' },
  { key: 'keystone', code: '082' },
  { key: 'kuda', code: '90267' },
  { key: 'moniepoint', code: '50515' },
  { key: 'opay', code: '999992' },
  { key: 'palmpay', code: '999991' },
  { key: 'polaris', code: '076' },
  { key: 'stanbic', code: '221' },
  { key: 'standard', code: '068' },
  { key: 'sterling', code: '232' },
  { key: 'uba', code: '033' },
  { key: 'union', code: '032' },
  { key: 'unity', code: '215' },
  { key: 'wema', code: '035' },
  { key: 'zenith', code: '057' },
];

// Get banks with translated names
const getBanks = (t: any) => BANK_KEYS.map(b => ({ ...b, name: t(`cook_onboarding.bank_${b.key}`) }));

const CREATOR_TYPES: CreatorType[] = [
  'home_cook','chef','pastry_chef','baker',
  'mixologist','caterer','culinary_instructor','food_brand',
];

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
      {hint && <Text style={styles.fieldHint}>{hint}</Text>}
    </View>
  );
}

export default function CookOnboardingScreen() {
  // Clears the Android nav bar / iPhone home indicator under the bar and the sheets.
  const barBottom = useBottomSpace(0, 16);
  const sheetBottom = useBottomSpace(12, 24);
  const router = useRouter();
  const { refreshUser, isAuthenticated, isLoading: authLoading } = useAuth();

  // Every way in signs the user in first; arriving signed out means the session
  // died, and three steps of form would only end in a 401 on submit.
  useEffect(() => {
    if (!authLoading && !isAuthenticated) router.replace('/(auth)/welcome' as any);
  }, [authLoading, isAuthenticated]);
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const { t } = useTranslation();

  const PRONOUNS_OPTIONS = [
    { label: t('cook_onboarding.pronouns_she'), value: 'she_her' },
    { label: t('cook_onboarding.pronouns_he'), value: 'he_him' },
    { label: t('cook_onboarding.pronouns_they'), value: 'they_them' },
  ];

  const CREATOR_TYPE_DESCS: Record<CreatorType, string> = {
    home_cook:           t('cook_onboarding.desc_home_cook'),
    chef:                t('cook_onboarding.desc_chef'),
    pastry_chef:         t('cook_onboarding.desc_pastry_chef'),
    baker:               t('cook_onboarding.desc_baker'),
    mixologist:          t('cook_onboarding.desc_mixologist'),
    caterer:             t('cook_onboarding.desc_caterer'),
    culinary_instructor: t('cook_onboarding.desc_culinary_instructor'),
    food_brand:          t('cook_onboarding.desc_food_brand'),
    nutritionist:        t('cook_onboarding.desc_nutritionist'),
    dietician:           t('cook_onboarding.desc_dietician'),
  };

  const banks = useMemo(() => getBanks(t), [t]);

  const [step, setStep] = useState(1); // 1=creator type, 2=kitchen/social, 3=bank
  const [submitting, setSubmitting] = useState(false);
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [connectingTiktok, setConnectingTiktok] = useState(false);
  const [connectingTwitter, setConnectingTwitter] = useState(false);
  const [connectingInstagram, setConnectingInstagram] = useState(false);

  useEffect(() => {
    const PLATFORM_LABELS: Record<string, string> = {
      tiktok: 'TikTok', twitter: 'X', instagram: 'Instagram',
    };
    const CONNECTING_SETTERS: Record<string, (v: boolean) => void> = {
      tiktok: setConnectingTiktok, twitter: setConnectingTwitter, instagram: setConnectingInstagram,
    };

    const sub = Linking.addEventListener('url', ({ url }) => {
      if (!url.startsWith('foodsbyme://social-verify/')) return;
      const parsed = new URL(url);
      const platform = parsed.searchParams.get('platform') ?? '';
      const stopConnecting = CONNECTING_SETTERS[platform];
      const label = PLATFORM_LABELS[platform] ?? platform;

      if (parsed.hostname === 'social-verify' && parsed.pathname === '/success') {
        if (!stopConnecting) return;
        stopConnecting(false);
        setShowVerifyModal(false);
        setSocialVerified(true);
        const handle = parsed.searchParams.get('handle') ?? '';
        feedback.success(`${label} connected!`, handle ? `Verified as ${handle}.` : `Your ${label} account is verified.`);
        setTimeout(() => setStep(3), 800);
      } else if (parsed.hostname === 'social-verify' && parsed.pathname === '/error') {
        if (!stopConnecting) return;
        stopConnecting(false);
        const reason = parsed.searchParams.get('reason') ?? 'unknown error';
        if (reason === 'handle_mismatch') {
          feedback.error(
            `${label} connection failed`,
            `The ${label} account you connected doesn't match the handle you entered above. Update the ${label} field to your real handle, then tap Verify again.`
          );
        } else {
          feedback.error(`${label} connection failed`, reason.replace(/_/g, ' '));
        }
      }
    });
    return () => sub.remove();
  }, [feedback]);

  // Step 1: creator types
  // Starts empty: a preselected type survives alongside whatever the cook taps,
  // and the first type is the one shown on their profile.
  const [selectedTypes, setSelectedTypes] = useState<CreatorType[]>([]);

  // Step 2: profile
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [pronouns, setPronouns] = useState('she_her');
  const [bio, setBio] = useState('');
  const [location, setLocation] = useState('');
  const [locationLat, setLocationLat] = useState<number | undefined>(undefined);
  const [locationLng, setLocationLng] = useState<number | undefined>(undefined);
  const [instagram, setInstagram] = useState('');
  const [tiktok, setTiktok] = useState('');
  const [twitter, setTwitter] = useState('');

  // Verify state
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyPlatform, setVerifyPlatform] = useState('');
  const [verifyHandle, setVerifyHandle] = useState('');
  const [verifyUrl, setVerifyUrl] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [socialVerified, setSocialVerified] = useState(false);

  // Step 3: bank
  const [bankName, setBankName] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [bankAccount, setBankAccount] = useState('');
  const [bankAccountName, setBankAccountName] = useState('');
  const [showBankPicker, setShowBankPicker] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  // Account-name lookup: once a bank is picked and 10 digits are in, ask the
  // bank whose account it is. 'found' locks the name to the bank's answer;
  // 'failed' leaves the field open with the reason underneath.
  const [nameLookup, setNameLookup] = useState<'idle' | 'checking' | 'found' | 'failed'>('idle');
  const [nameLookupError, setNameLookupError] = useState('');
  const lookupSeq = useRef(0);
  const nameFromBank = useRef(false);

  useEffect(() => {
    const seq = ++lookupSeq.current;
    // A name the bank gave belonged to the previous number or bank; one the
    // user typed is theirs to keep.
    if (nameFromBank.current) {
      nameFromBank.current = false;
      setBankAccountName('');
    }
    setNameLookup('idle');
    setNameLookupError('');
    if (!bankCode || !/^\d{10}$/.test(bankAccount)) return;

    const timer = setTimeout(async () => {
      setNameLookup('checking');
      try {
        const { account_name } = await cooksApi.resolveBankAccount(bankAccount, bankCode);
        if (seq !== lookupSeq.current) return;
        nameFromBank.current = true;
        setBankAccountName(account_name);
        setNameLookup('found');
      } catch (e: any) {
        if (seq !== lookupSeq.current) return;
        setNameLookup('failed');
        setNameLookupError(e?.error ?? e?.message ?? '');
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [bankAccount, bankCode]);
  // What their prices and payouts are in: their current currency if re-onboarding,
  // else their phone's country. Editable until their first order.
  const cookCurrency = useCookCurrency();
  const [payCurrency, setPayCurrency] = useState(cookCurrency);
  const [showCurrencyPicker, setShowCurrencyPicker] = useState(false);
  const [currencySearch, setCurrencySearch] = useState('');

  function toggleType(t: CreatorType) {
    setSelectedTypes(prev =>
      prev.includes(t) ? (prev.length > 1 ? prev.filter(x => x !== t) : prev) : [...prev, t]
    );
  }

  const matchingHandle = (() => {
    const u = username.toLowerCase();
    if (instagram.toLowerCase() === u) return { platform: 'instagram' as const, handle: instagram };
    if (tiktok.toLowerCase() === u) return { platform: 'tiktok' as const, handle: tiktok };
    if (twitter.toLowerCase() === u) return { platform: 'twitter' as const, handle: twitter };
    return null;
  })();

  function handleStep1Continue() {
    if (!selectedTypes.length) {
      feedback.warn(i18n.t('cook_onboarding.required_title'), i18n.t('cook_onboarding.select_type'));
      return;
    }
    setStep(2);
  }

  function handleStep2Continue() {
    if (!displayName.trim() || !username.trim()) {
      feedback.warn(i18n.t('cook_onboarding.required_title'), i18n.t('cook_onboarding.name_username_required'));
      return;
    }
    if (username.length < 3 || !/^[a-z0-9_]+$/.test(username)) {
      feedback.warn(i18n.t('cook_onboarding.invalid_username_title'), i18n.t('cook_onboarding.invalid_username_body'));
      return;
    }
    const hasSocialHandle = instagram.trim() || tiktok.trim() || twitter.trim();
    if (hasSocialHandle && !matchingHandle) {
      feedback.warn(i18n.t('cook_onboarding.handle_mismatch_title'), i18n.t('cook_onboarding.handle_mismatch_body'));
      return;
    }
    setStep(3);
  }

  async function openVerifyModal(platform: 'instagram' | 'tiktok' | 'twitter', handle: string) {
    setVerifyPlatform(platform);
    setVerifyHandle(handle);
    setVerifyCode('');
    setVerifyUrl('');
    setShowVerifyModal(true);
    try {
      const res = await socialVerifyApi.start(platform, handle);
      setVerifyCode(res.code);
      setVerifyUrl(res.profile_url);
    } catch (e: any) {
      feedback.error(i18n.t('common.error_title'), e.error ?? i18n.t('cook_onboarding.verify_start_failed'));
      setShowVerifyModal(false);
    }
  }

  async function handleVerify() {
    setVerifying(true);
    try {
      await socialVerifyApi.check();
      setSocialVerified(true);
      feedback.success(i18n.t('cook_onboarding.verified_title'), i18n.t('cook_onboarding.verified_body', { handle: verifyHandle }));
      setTimeout(() => setStep(3), 800);
    } catch (e: any) {
      feedback.error(i18n.t('cook_onboarding.code_not_found_title'), e.error ?? i18n.t('cook_onboarding.code_not_found_body'));
    } finally {
      setVerifying(false);
    }
  }

  async function handleSubmit() {
    setSubmitting(true);
    try {
      await cooksApi.onboard({
        display_name: displayName.trim(),
        username: username.trim().toLowerCase(),
        pronouns: pronouns as any,
        bio: bio.trim() || undefined,
        location: location.trim() || undefined,
        latitude: locationLat,
        longitude: locationLng,
        instagram_handle: instagram.trim() || undefined,
        tiktok_handle: tiktok.trim() || undefined,
        twitter_handle: twitter.trim() || undefined,
        bank_name: bankName || undefined,
        bank_code: bankCode || undefined,
        bank_account_number: bankAccount.trim() || undefined,
        bank_account_name: bankAccountName.trim() || undefined,
        currency_code: payCurrency,
        creator_types: selectedTypes,
      } as any);
      // The bank already confirmed this account; now that a cook profile exists,
      // record it as verified for payouts. Best effort, never blocks the launch.
      if (nameLookup === 'found' && bankCode && bankAccount) {
        cooksApi.verifyBankAccount(bankAccount.trim(), bankCode, bankName || undefined).catch(() => {});
      }
      const refreshed = await refreshUser();
      if (!refreshed) console.warn('[FOODS] cook-onboarding: refreshUser failed, navigating anyway');
      router.replace('/(cook)' as any);
    } catch (e: any) {
      // The server's reason (a taken username is a 409 with its own message);
      // the fallback no longer guesses at one.
      feedback.error(i18n.t('common.error_title'), e?.error ?? e?.message ?? i18n.t('cook_onboarding.create_failed'));
    } finally {
      setSubmitting(false);
    }
  }

  const totalSteps = 3;

  return (
    // "padding" on Android too, not just iOS. Under edgeToEdgeEnabled the window
    // is no longer resized for the IME, so the old `: undefined` made this whole
    // avoider a no-op and the keyboard sat on top of Bio and Location.
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <View style={styles.root}>
        <SafeAreaView>
          <View style={styles.topBar}>
            <Text style={styles.step}>{t('cook_onboarding.step_count', { current: step, total: totalSteps })}</Text>
            <View style={styles.progress}>
              <View style={[styles.progressFill, { width: `${(step / totalSteps) * 100}%` }]} />
            </View>
          </View>
        </SafeAreaView>

        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: Spacing.lg, paddingBottom: 120 }}
        >
          {/* ── STEP 1: Creator Identity ──────────────────────────────── */}
          {step === 1 && (
            <View style={{ gap: 20 }}>
              <View>
                <Text style={styles.pageTitle}>{t('cook_onboarding.creator_type_title')}</Text>
                <Text style={styles.pageSub}>{t('cook_onboarding.creator_type_sub')}</Text>
              </View>

              <View style={styles.typeGrid}>
                {CREATOR_TYPES.map(t => {
                  const selected = selectedTypes.includes(t);
                  return (
                    <TouchableOpacity
                      key={t}
                      style={[styles.typeCard, selected && styles.typeCardActive]}
                      onPress={() => toggleType(t)}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.typeIconWrap, selected && styles.typeIconWrapActive]}>
                        <Ionicons name={CREATOR_TYPE_ICONS[t] as any} size={22} color={selected ? C.canvas : C.spice} />
                      </View>
                      <Text style={[styles.typeLabel, selected && styles.typeLabelActive]}>
                        {CREATOR_TYPE_LABELS[t]}
                      </Text>
                      <Text style={[styles.typeDesc, selected && styles.typeDescActive]} numberOfLines={2}>
                        {CREATOR_TYPE_DESCS[t]}
                      </Text>
                      {selected && (
                        <View style={styles.typeCheck}>
                          <Ionicons name="checkmark-circle" size={18} color={C.canvas} />
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>

              {selectedTypes.length > 0 && (
                <View style={styles.selectedPill}>
                  <Ionicons name="checkmark-circle" size={14} color={C.successFg} />
                  <Text style={styles.selectedPillText}>
                    {selectedTypes.map(t => CREATOR_TYPE_LABELS[t]).join(' · ')}
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* ── STEP 2: Profile + Social ──────────────────────────────── */}
          {step === 2 && (
            <View style={{ gap: 20 }}>
              <View>
                <Text style={styles.pageTitle}>{t('cook_onboarding.setup_profile_title')}</Text>
                <Text style={styles.pageSub}>{t('cook_onboarding.setup_profile_sub')}</Text>
              </View>

              <Field label={t('cook_onboarding.display_name_label')}>
                <TextInput
                  style={styles.input}
                  value={displayName}
                  onChangeText={setDisplayName}
                  placeholder={t('cook_onboarding.display_name_placeholder')}
                  placeholderTextColor={C.stone}
                  autoCapitalize="words"
                  maxLength={50}
                />
              </Field>

              <View style={styles.socialBox}>
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 6 }}>
                  <Ionicons name="shield-checkmark-outline" size={16} color={C.spice} style={{ marginTop: 1 }} />
                  <Text style={styles.socialBoxTitle}>{t('cook_onboarding.link_social_title')}</Text>
                </View>
                <Text style={styles.socialBoxBody}>
                  {t('cook_onboarding.link_social_body')}
                </Text>
              </View>

              {([
                { label: 'Instagram', platform: 'instagram' as const, value: instagram, set: setInstagram },
                { label: 'TikTok',    platform: 'tiktok'    as const, value: tiktok,    set: setTiktok },
                { label: 'X / Twitter', platform: 'twitter' as const, value: twitter,   set: setTwitter },
              ]).map(({ label, platform, value, set }) => (
                <Field key={platform} label={label + ' ' + t('cook_onboarding.handle_suffix')}>
                  <View style={styles.handleWrap}>
                    <Text style={styles.atSign}>@</Text>
                    <TextInput
                      style={[styles.input, { flex: 1, borderWidth: 0, paddingLeft: 0 }]}
                      value={value}
                      onChangeText={t => set(t.replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_.]/g, ''))}
                      placeholder={t('cook_onboarding.handle_placeholder')}
                      placeholderTextColor={C.stone}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {value.length > 2 && (
                      socialVerified && verifyPlatform === platform && verifyHandle === value
                        ? <Ionicons name="checkmark-circle" size={18} color={C.successFg} style={{ marginRight: 10 }} />
                        : <TouchableOpacity onPress={() => openVerifyModal(platform, value)} style={{ marginRight: 10, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: C.bgCook, borderRadius: 8, borderWidth: 0.5, borderColor: C.borderWarm }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                              <Text style={{ fontFamily: Fonts.sansMedium, fontSize: 11, color: C.spiceText }}>{t('cook_onboarding.verify')}</Text>
                              <Ionicons name="chevron-forward" size={11} color={C.spice} />
                            </View>
                          </TouchableOpacity>
                    )}
                  </View>
                </Field>
              ))}

              <Field label={t('cook_onboarding.username_label')} hint={t('cook_onboarding.username_hint')}>
                <View style={styles.usernameWrap}>
                  <Text style={styles.atSign}>@</Text>
                  <TextInput
                    style={[styles.input, { flex: 1, borderWidth: 0, paddingLeft: 0 }]}
                    value={username}
                    onChangeText={v => setUsername(v.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder={t('cook_onboarding.handle_placeholder')}
                    placeholderTextColor={C.stone}
                    autoCapitalize="none"
                    maxLength={30}
                  />
                </View>
                {username.length >= 3 && (
                  <View style={styles.urlPreview}>
                    <Ionicons name="link-outline" size={12} color={C.spice} />
                    <Text style={styles.urlPreviewText}>
                      foodsbyme.com/<Text style={{ color: C.spiceText }}>{username}</Text>
                    </Text>
                  </View>
                )}
                {(instagram || tiktok || twitter) && username.length >= 3 && (
                  <View style={[styles.matchPill, matchingHandle ? styles.matchPillOk : styles.matchPillWarn]}>
                    <Ionicons name={matchingHandle ? 'checkmark-circle' : 'alert-circle'} size={14} color={matchingHandle ? C.successFg : C.warnFg} />
                    <Text style={[styles.matchPillText, { color: matchingHandle ? C.successFg : C.warnFg }]}>
                      {matchingHandle ? t('cook_onboarding.matches_handle', { platform: matchingHandle.platform }) : t('cook_onboarding.must_match_handle')}
                    </Text>
                  </View>
                )}
              </Field>

              <Field label={t('cook_onboarding.pronouns_label')}>
                <View style={styles.pronounsRow}>
                  {PRONOUNS_OPTIONS.map(o => (
                    <TouchableOpacity key={o.value} style={[styles.pronounsChip, pronouns === o.value && styles.pronounsChipActive]} onPress={() => setPronouns(o.value)}>
                      <Text style={[styles.pronounsText, pronouns === o.value && styles.pronounsTextActive]}>{o.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </Field>

              <Field label={t('cook_onboarding.bio_label')} hint={t('cook_onboarding.bio_hint')}>
                <TextInput
                  style={[styles.input, styles.textArea]}
                  value={bio}
                  onChangeText={setBio}
                  placeholder={t('cook_onboarding.bio_placeholder')}
                  placeholderTextColor={C.stone}
                  multiline
                  numberOfLines={4}
                  maxLength={300}
                />
              </Field>

              <Field label={t('cook_onboarding.location_label')}>
                <GooglePlacesInput
                  placeholder={t('cook_onboarding.location_placeholder')}
                  initialValue={location}
                  onSelect={(addr, loc) => {
                    setLocation(addr);
                    setLocationLat(loc?.lat);
                    setLocationLng(loc?.lng);
                  }}
                />
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 }}>
                  <Ionicons name="lock-closed-outline" size={11} color={C.bodySoft} />
                  <Text style={{ fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, flex: 1, lineHeight: 16 }}>
                    Only your city is shown publicly. Your full address is never shared.
                  </Text>
                </View>
              </Field>
            </View>
          )}

          {/* ── STEP 3: Bank ─────────────────────────────────────────── */}
          {step === 3 && (
            <View style={{ gap: 20 }}>
              <View>
                <Text style={styles.pageTitle}>{t('cook_onboarding.payment_details_title')}</Text>
                <Text style={styles.pageSub}>{t('cook_onboarding.payment_details_sub')}</Text>
              </View>

              <Field label={t('currency.onboarding_label')} hint={t('currency.onboarding_hint')}>
                <TouchableOpacity
                  style={[styles.input, styles.bankPickerBtn]}
                  onPress={() => { setCurrencySearch(''); setShowCurrencyPicker(true); }}
                  activeOpacity={0.7}
                >
                  <Text style={styles.bankPickerText}>
                    {`${ALL_CURRENCIES.find(c => c.code === payCurrency)?.symbol ?? ''} ${payCurrency}`.trim()}
                  </Text>
                  <Ionicons name="chevron-down" size={16} color={C.bodySoft} />
                </TouchableOpacity>
              </Field>

              <Field label={t('cook_onboarding.bank_label')} hint={t('cook_onboarding.bank_hint')}>
                <TouchableOpacity
                  style={[styles.input, styles.bankPickerBtn]}
                  onPress={() => { setBankSearch(''); setShowBankPicker(true); }}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.bankPickerText, !bankName && { color: C.stone }]}>
                    {bankName || t('cook_onboarding.select_a_bank')}
                  </Text>
                  <Ionicons name="chevron-down" size={16} color={C.bodySoft} />
                </TouchableOpacity>
              </Field>

              <Field label={t('cook_onboarding.account_number_label')}>
                <TextInput
                  style={styles.input}
                  value={bankAccount}
                  onChangeText={setBankAccount}
                  placeholder={t('cook_onboarding.account_number_placeholder')}
                  placeholderTextColor={C.stone}
                  keyboardType="numeric"
                  maxLength={10}
                />
              </Field>

              <Field label={t('cook_onboarding.account_name_label')}>
                <TextInput
                  style={[styles.input, nameLookup === 'found' && { color: C.bodySoft }]}
                  value={bankAccountName}
                  onChangeText={setBankAccountName}
                  editable={nameLookup !== 'found' && nameLookup !== 'checking'}
                  placeholder={nameLookup === 'checking' ? t('cook_onboarding.account_name_checking') : t('cook_onboarding.account_name_placeholder')}
                  placeholderTextColor={C.stone}
                  autoCapitalize="words"
                />
                {nameLookup === 'checking' && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
                    <ActivityIndicator size="small" color={C.bodySoft} />
                    <Text style={{ fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft }}>
                      {t('cook_onboarding.account_name_checking')}
                    </Text>
                  </View>
                )}
                {nameLookup === 'found' && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
                    <Ionicons name="checkmark-circle" size={14} color="#16A34A" />
                    <Text style={{ fontFamily: Fonts.sans, fontSize: 12, color: '#16A34A' }}>
                      {t('cook_onboarding.account_name_confirmed')}
                    </Text>
                  </View>
                )}
                {nameLookup === 'failed' && !!nameLookupError && (
                  <Text style={{ fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 6, lineHeight: 17 }}>
                    {nameLookupError}
                  </Text>
                )}
              </Field>
            </View>
          )}
        </ScrollView>

        {/* Sticky bottom bar */}
        <View style={[styles.stickyBar, { paddingBottom: barBottom }]}>
          {step > 1 && (
            <TouchableOpacity style={styles.backBtn} onPress={() => setStep(s => s - 1)}>
              <Ionicons name="arrow-back" size={18} color={C.textInk} />
              <Text style={styles.backBtnText}>{t('cook_onboarding.back')}</Text>
            </TouchableOpacity>
          )}
          <View style={{ flex: 1, gap: 8 }}>
            {step === 1 && (
              <TouchableOpacity
                style={[styles.nextBtn, !selectedTypes.length && { opacity: 0.5 }]}
                onPress={handleStep1Continue}
                disabled={!selectedTypes.length}
                activeOpacity={0.85}
              >
                <Text style={styles.nextBtnText}>{t('common.continue')}</Text>
                <Ionicons name="arrow-forward" size={16} color={C.canvas} />
              </TouchableOpacity>
            )}
            {step === 2 && (
              <TouchableOpacity
                style={[styles.nextBtn, (!displayName.trim() || !username.trim()) && { opacity: 0.5 }]}
                onPress={handleStep2Continue}
                disabled={!displayName.trim() || !username.trim()}
                activeOpacity={0.85}
              >
                <Text style={styles.nextBtnText}>{t('common.continue')}</Text>
                <Ionicons name="arrow-forward" size={16} color={C.canvas} />
              </TouchableOpacity>
            )}
            {step === 3 && (
              <>
                <TouchableOpacity
                  style={[styles.nextBtn, submitting && { opacity: 0.6 }]}
                  onPress={handleSubmit}
                  disabled={submitting}
                  activeOpacity={0.85}
                >
                  {submitting ? <ActivityIndicator color={C.canvas} /> : (
                    <><Text style={styles.nextBtnText}>{t('cook_onboarding.launch_profile')}</Text><Ionicons name="arrow-forward" size={16} color={C.canvas} /></>
                  )}
                </TouchableOpacity>
                {/* There was a "Skip bank details" button here that called the very
                    same handleSubmit — it submitted whatever was typed, so it was
                    the primary button wearing a different label. Bank details are
                    optional already; this line says so instead. */}
                <Text style={styles.optionalHint}>{t('cook_onboarding.skip_bank_hint')}</Text>
              </>
            )}
          </View>
        </View>
      </View>

      {/* Currency picker modal */}
      <Modal visible={showCurrencyPicker} animationType="slide" transparent onRequestClose={() => setShowCurrencyPicker(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: sheetBottom }]}>
            <View style={styles.modalHandle} />
            <Text style={styles.modalTitle}>{t('currency.onboarding_label')}</Text>
            <View style={styles.bankSearchWrap}>
              <Ionicons name="search-outline" size={16} color={C.bodySoft} />
              <TextInput
                style={styles.bankSearchInput}
                placeholder={t('currency.search')}
                placeholderTextColor={C.stone}
                value={currencySearch}
                onChangeText={setCurrencySearch}
                autoCapitalize="characters"
                autoFocus
              />
            </View>
            <FlatList
              data={ALL_CURRENCIES.filter(c => c.code.includes(currencySearch.trim().toUpperCase()))}
              keyExtractor={c => c.code}
              showsVerticalScrollIndicator={false}
              style={{ maxHeight: 360 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[styles.bankRow, payCurrency === item.code && styles.bankRowActive]}
                  onPress={() => { setPayCurrency(item.code); setShowCurrencyPicker(false); }}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.bankRowText, payCurrency === item.code && styles.bankRowTextActive]}>{item.code} · {item.symbol}</Text>
                  {payCurrency === item.code && <Ionicons name="checkmark" size={16} color={C.spice} />}
                </TouchableOpacity>
              )}
            />
            <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowCurrencyPicker(false)}>
              <Text style={styles.modalCancelText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Bank picker modal */}
      <Modal visible={showBankPicker} animationType="slide" transparent onRequestClose={() => setShowBankPicker(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: sheetBottom }]}>
            <View style={styles.modalHandle} />
            <Text style={styles.modalTitle}>{t('cook_onboarding.select_bank')}</Text>
            <View style={styles.bankSearchWrap}>
              <Ionicons name="search-outline" size={16} color={C.bodySoft} />
              <TextInput
                style={styles.bankSearchInput}
                placeholder={t('cook_onboarding.search_banks')}
                placeholderTextColor={C.stone}
                value={bankSearch}
                onChangeText={setBankSearch}
                autoFocus
              />
            </View>
            <FlatList
              data={banks.filter(b => b.name.toLowerCase().includes(bankSearch.toLowerCase()))}
              keyExtractor={b => b.code}
              showsVerticalScrollIndicator={false}
              style={{ maxHeight: 360 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[styles.bankRow, bankCode === item.code && styles.bankRowActive]}
                  onPress={() => { setBankName(item.name); setBankCode(item.code); setShowBankPicker(false); }}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.bankRowText, bankCode === item.code && styles.bankRowTextActive]}>{item.name}</Text>
                  {bankCode === item.code && <Ionicons name="checkmark" size={16} color={C.spice} />}
                </TouchableOpacity>
              )}
            />
            <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setShowBankPicker(false)}>
              <Text style={styles.modalCancelText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Social verification modal */}
      <Modal visible={showVerifyModal} animationType="slide" transparent onRequestClose={() => setShowVerifyModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: sheetBottom }]}>
            <View style={styles.modalHandle} />
            <Text style={styles.modalTitle}>{t('cook_onboarding.verify_handle', { handle: verifyHandle })}</Text>
            {verifyPlatform === 'tiktok' && (
              <TouchableOpacity
                style={[styles.nextBtn, { marginBottom: 16 }, connectingTiktok && { opacity: 0.6 }]}
                onPress={async () => {
                  setConnectingTiktok(true);
                  try { await socialVerifyApi.connectTikTok(); } catch {
                    setConnectingTiktok(false);
                    feedback.error(i18n.t('common.error_title'), i18n.t('cook_onboarding.open_tiktok_failed'));
                  }
                }}
                disabled={connectingTiktok}
                activeOpacity={0.85}
              >
                {connectingTiktok ? <ActivityIndicator color={C.canvas} /> : (
                  <><Ionicons name="logo-tiktok" size={16} color={C.canvas} /><Text style={styles.nextBtnText}>{t('cook_onboarding.continue_tiktok')}</Text></>
                )}
              </TouchableOpacity>
            )}
            {verifyPlatform === 'twitter' && (
              <TouchableOpacity
                style={[styles.nextBtn, { marginBottom: 16 }, connectingTwitter && { opacity: 0.6 }]}
                onPress={async () => {
                  setConnectingTwitter(true);
                  try { await socialVerifyApi.connectTwitter(); } catch {
                    setConnectingTwitter(false);
                    feedback.error(i18n.t('common.error_title'), i18n.t('cook_onboarding.open_twitter_failed'));
                  }
                }}
                disabled={connectingTwitter}
                activeOpacity={0.85}
              >
                {connectingTwitter ? <ActivityIndicator color={C.canvas} /> : (
                  <><Ionicons name="logo-twitter" size={16} color={C.canvas} /><Text style={styles.nextBtnText}>{t('cook_onboarding.continue_twitter')}</Text></>
                )}
              </TouchableOpacity>
            )}
            {/* Instagram OAuth is gated on Meta verification, but the bio-code
                path below never touches Meta — so Instagram stays verifiable
                today, just not in one tap. */}
            {verifyPlatform === 'instagram' && !INSTAGRAM_CONNECT_AVAILABLE && (
              <Text style={[styles.codeNote, { marginBottom: 16, textAlign: 'center' }]}>
                {t('cook_onboarding.instagram_unavailable')}
              </Text>
            )}
            {verifyPlatform === 'instagram' && INSTAGRAM_CONNECT_AVAILABLE && (
              <>
                <TouchableOpacity
                  style={[styles.nextBtn, { marginBottom: 8 }, connectingInstagram && { opacity: 0.6 }]}
                  onPress={async () => {
                    setConnectingInstagram(true);
                    try { await socialVerifyApi.connectInstagram(); } catch {
                      setConnectingInstagram(false);
                      feedback.error(i18n.t('common.error_title'), i18n.t('cook_onboarding.open_instagram_failed'));
                    }
                  }}
                  disabled={connectingInstagram}
                  activeOpacity={0.85}
                >
                  {connectingInstagram ? <ActivityIndicator color={C.canvas} /> : (
                    <><Ionicons name="logo-instagram" size={16} color={C.canvas} /><Text style={styles.nextBtnText}>{t('cook_onboarding.continue_instagram')}</Text></>
                  )}
                </TouchableOpacity>
                <Text style={[styles.codeNote, { marginBottom: 16, textAlign: 'center' }]}>
                  Requires a Business or Creator account. Switch to Professional in Instagram settings → Account type.
                </Text>
              </>
            )}
            {verifyCode ? (
              <>
                <View style={styles.codeCard}>
                  <Text style={styles.codeLabel}>{t('cook_onboarding.verification_code_label')}</Text>
                  <Text style={styles.codeValue}>{verifyCode}</Text>
                  <Text style={styles.codeNote}>{t('cook_onboarding.add_code_to_bio', { platform: verifyPlatform })}</Text>
                </View>
                {verifyUrl ? (
                  <TouchableOpacity
                    style={[styles.openProfileBtn, { marginTop: 12 }]}
                    onPress={() => Linking.openURL(verifyUrl)}
                    activeOpacity={0.8}
                  >
                    <Ionicons name={`logo-${verifyPlatform}` as any} size={16} color={C.spice} />
                    <Text style={styles.openProfileText}>{t('cook_onboarding.open_profile_on', { handle: verifyHandle, platform: verifyPlatform })}</Text>
                    <Ionicons name="open-outline" size={14} color={C.bodySoft} />
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  style={[styles.nextBtn, { marginTop: 16 }, verifying && { opacity: 0.6 }]}
                  onPress={handleVerify}
                  disabled={verifying}
                  activeOpacity={0.85}
                >
                  {verifying ? <ActivityIndicator color={C.canvas} /> : (
                    <><Text style={styles.nextBtnText}>{t('cook_onboarding.added_verify')}</Text><Ionicons name="checkmark" size={16} color={C.canvas} /></>
                  )}
                </TouchableOpacity>
                <TouchableOpacity style={[styles.skipBtn, { marginTop: 8 }]} onPress={() => setShowVerifyModal(false)}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text style={styles.skipBtnText}>{t('cook_onboarding.skip_for_now')}</Text>
                    <Ionicons name="chevron-forward" size={13} color={C.bodySoft} />
                  </View>
                </TouchableOpacity>
              </>
            ) : (
              <View style={{ alignItems: 'center', paddingVertical: 32 }}>
                <ActivityIndicator color={C.spice} />
                <Text style={[styles.codeNote, { marginTop: 12 }]}>Generating code…</Text>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    topBar: { paddingHorizontal: Spacing.lg, paddingTop: 12, paddingBottom: 8, gap: 8 },
    step: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft },
    progress: { height: 3, backgroundColor: C.bgCook, borderRadius: 2, overflow: 'hidden' },
    progressFill: { height: '100%', backgroundColor: C.spice },
    pageTitle: { fontFamily: Fonts.serif, fontSize: 26, color: C.textInk, marginBottom: 4 },
    pageSub: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft, lineHeight: 21 },
    fieldLabel: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk },
    fieldHint: { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft },
    input: {
      fontFamily: Fonts.sans, fontSize: 15, color: C.textInk,
      backgroundColor: C.bgCard, borderRadius: Radius.md,
      borderWidth: 0.5, borderColor: C.borderWarm,
      paddingHorizontal: 14, paddingVertical: 12,
    },
    textArea: { minHeight: 96, textAlignVertical: 'top', paddingTop: 12 },
    // Creator type grid
    typeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    typeCard: {
      width: '47%', backgroundColor: C.bgCard, borderRadius: Radius.lg,
      borderWidth: 1, borderColor: C.borderWarm,
      padding: 14, gap: 8, position: 'relative',
    },
    typeCardActive: { backgroundColor: C.ink, borderColor: C.ink },
    typeIconWrap: {
      width: 40, height: 40, borderRadius: 20,
      backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center',
    },
    typeIconWrapActive: { backgroundColor: 'rgba(255, 255, 255,0.15)' },
    typeLabel: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk },
    typeLabelActive: { color: C.canvas },
    typeDesc: { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, lineHeight: 16 },
    typeDescActive: { color: 'rgba(255, 255, 255,0.6)' },
    typeCheck: { position: 'absolute', top: 10, right: 10 },
    selectedPill: {
      flexDirection: 'row', alignItems: 'center', gap: 8,
      backgroundColor: C.successBg, borderRadius: Radius.md,
      paddingHorizontal: 12, paddingVertical: 10,
    },
    selectedPillText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.successFg, flex: 1 },
    // Social
    socialBox: { backgroundColor: C.bgCook, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, padding: 14, gap: 6 },
    socialBoxTitle: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk },
    socialBoxBody: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, lineHeight: 18 },
    handleWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, paddingLeft: 14 },
    usernameWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, paddingLeft: 14 },
    atSign: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.spiceText },
    matchPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radius.md },
    matchPillOk: { backgroundColor: C.successBg },
    matchPillWarn: { backgroundColor: C.warnBg },
    matchPillText: { fontFamily: Fonts.sans, fontSize: 12, flex: 1, lineHeight: 17 },
    urlPreview: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6, paddingHorizontal: 2 },
    urlPreviewText: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft },
    pronounsRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    pronounsChip: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 40, backgroundColor: C.bgCard, borderWidth: 0.5, borderColor: C.borderWarm },
    pronounsChipActive: { backgroundColor: C.spice, borderColor: C.spice },
    pronounsText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.body },
    pronounsTextActive: { color: C.canvas },
    // Verify
    codeCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, borderWidth: 1, borderColor: C.spice, padding: 20, alignItems: 'center', gap: 8 },
    codeLabel: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, textTransform: 'uppercase', letterSpacing: 0.8 },
    codeValue: { fontFamily: Fonts.sansMedium, fontSize: 28, color: C.spiceText, letterSpacing: 3 },
    codeNote: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, textAlign: 'center', lineHeight: 18 },
    openProfileBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, paddingHorizontal: 14, paddingVertical: 12 },
    openProfileText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk, flex: 1 },
    // Bottom bar
    stickyBar: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row', gap: 10, padding: 16, paddingBottom: 36, backgroundColor: C.bg, borderTopWidth: 0.5, borderTopColor: C.borderWarm },
    backBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 14, borderRadius: Radius.lg, backgroundColor: C.bgCard, borderWidth: 0.5, borderColor: C.borderWarm },
    backBtnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    nextBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: C.ink, borderRadius: Radius.lg, paddingVertical: 16 },
    nextBtnText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
    optionalHint: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, textAlign: 'center', paddingHorizontal: 20, paddingTop: 10 },
    skipBtn: { alignItems: 'center', paddingVertical: 6 },
    skipBtnText: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textDecorationLine: 'underline' },
    // Bank
    bankPickerBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    bankPickerText: { fontFamily: Fonts.sans, fontSize: 15, color: C.textInk },
    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
    modalSheet: { backgroundColor: C.bgCard, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: Spacing.lg, paddingBottom: 36 },
    modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.borderWarm, alignSelf: 'center', marginBottom: 12 },
    modalTitle: { fontFamily: Fonts.serif, fontSize: 20, color: C.textInk, marginBottom: 14 },
    bankSearchWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.bg, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 10 },
    bankSearchInput: { flex: 1, fontFamily: Fonts.sans, fontSize: 14, color: C.textInk },
    bankRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    bankRowActive: { backgroundColor: 'transparent' },
    bankRowText: { fontFamily: Fonts.sans, fontSize: 14, color: C.textInk },
    bankRowTextActive: { fontFamily: Fonts.sansMedium, color: C.spiceText },
    modalCancelBtn: { alignItems: 'center', paddingVertical: 16 },
    modalCancelText: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft },
  });
}
