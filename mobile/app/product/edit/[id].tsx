import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  TextInput, Switch, ActivityIndicator, RefreshControl,
} from 'react-native';
import FormScrollView from '../../../src/components/ui/FormScrollView';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
// The legacy API: in expo-file-system 19 these calls throw from the main import.
import * as FileSystem from 'expo-file-system/legacy';
import { useTranslation } from 'react-i18next';
import { digitalProductsApi, type DigitalProductOwner } from '../../../src/api/digitalProducts';
import { useColors, type AppColors } from '../../../src/context/ThemeContext';
import { Fonts, Spacing, Radius, Shadow } from '../../../src/constants/theme';
import { useFeedback } from '../../../src/components/feedback';
import { fmtCurrency, relativeTime } from '../../../src/utils/format';
import Avatar from '../../../src/components/ui/Avatar';
import { useCookCurrency } from '../../../src/context/CurrencyContext';

export default function ProductEditScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const { t } = useTranslation();
  const cookCurrency = useCookCurrency();

  const [product, setProduct] = useState<DigitalProductOwner | null>(null);
  const [buyers, setBuyers] = useState<any[]>([]);
  const [totalRevenue, setTotalRevenue] = useState(0);
  const [copiesSold, setCopiesSold] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);

  // Editable fields
  const [title, setTitle] = useState('');
  const [description, setDesc] = useState('');
  const [price, setPrice] = useState('');
  const [fileUrl, setFileUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [isPublished, setIsPublished] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [prodRes, salesRes] = await Promise.allSettled([
        digitalProductsApi.getOwner(id!),
        digitalProductsApi.sales(id!),
      ]);
      if (prodRes.status === 'fulfilled') {
        const p = prodRes.value.product;
        setProduct(p);
        setTitle(p.title);
        setDesc(p.description ?? '');
        setPrice(Number(p.price) > 0 ? String(Number(p.price)) : '');
        setFileUrl(p.file_url ?? '');
        setFileName(p.file_url ? t('product.edit.existing_file_uploaded') : '');
        setPreviewUrl(p.preview_url ?? '');
        setIsPublished(p.is_published);
      }
      if (salesRes.status === 'fulfilled') {
        setBuyers(salesRes.value.buyers ?? []);
        setTotalRevenue(salesRes.value.total_revenue ?? 0);
        setCopiesSold(salesRes.value.copies_sold ?? 0);
      }
    } catch (e) {
      feedback.error(t('product.edit.load_error'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function handleSave() {
    if (!title.trim()) { feedback.warn(t('product.edit.title_required')); return; }
    setSaving(true);
    try {
      const { product: updated } = await digitalProductsApi.update(id!, {
        title: title.trim(),
        description: description.trim() || undefined,
        price: parseFloat(price) || 0,
        file_url: fileUrl.trim() || undefined,
        preview_url: previewUrl.trim() || undefined,
        is_published: isPublished,
      } as any);
      setProduct(updated);
      feedback.success(t('product.edit.saved'), t('product.edit.saved_message'));
    } catch (e: any) {
      feedback.error(t('product.edit.save_failed'), e.error ?? t('product.edit.try_again'));
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePublish(val: boolean) {
    setIsPublished(val);
    try {
      await digitalProductsApi.update(id!, { is_published: val } as any);
      feedback.success(val ? t('product.edit.product_published') : t('product.edit.product_unpublished'));
    } catch {
      setIsPublished(!val);
      feedback.error(t('product.edit.update_failed'));
    }
  }

  async function handlePickFile() {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'application/epub+zip', 'application/zip', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setUploadingFile(true);
    try {
      const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      const mimeType = asset.mimeType ?? 'application/pdf';
      const dataUri = `data:${mimeType};base64,${base64}`;
      const { url } = await digitalProductsApi.uploadFile(dataUri);
      setFileUrl(url);
      setFileName(asset.name);
      feedback.success(t('product.edit.file_uploaded'), asset.name);
    } catch (e: any) {
      feedback.error(t('product.edit.upload_failed'), e.error ?? t('product.edit.upload_failed_message'));
    } finally {
      setUploadingFile(false);
    }
  }

  if (loading) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back" size={22} color={C.textInk} /></TouchableOpacity>
          <Text style={styles.headerTitle}>{t('product.edit.header_title')}</Text>
          <View style={{ width: 36 }} />
        </View>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={C.spice} />
        </View>
      </SafeAreaView>
    );
  }

  if (!product) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()}><Ionicons name="arrow-back" size={22} color={C.textInk} /></TouchableOpacity>
        </View>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <Text style={{ fontFamily: Fonts.sansMedium, fontSize: 15, color: C.bodySoft }}>{t('product.edit.not_found')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()}>
          <Ionicons name="arrow-back" size={22} color={C.textInk} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>{product.title}</Text>
        <TouchableOpacity
          onPress={handleSave}
          disabled={saving}
          style={[styles.saveBtn, saving && { opacity: 0.6 }]}
        >
          {saving
            ? <ActivityIndicator size="small" color="#FFF" />
            : <Text style={styles.saveBtnText}>{t('product.edit.save')}</Text>}
        </TouchableOpacity>
      </View>

      <FormScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} />}
        contentContainerStyle={{ padding: Spacing.lg, gap: 20, paddingBottom: 50 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Sales stats */}
        <View style={styles.statsRow}>
          {[
            { label: t('product.edit.revenue'), value: fmtCurrency(totalRevenue, product.currency) },
            { label: t('product.edit.copies_sold'), value: String(copiesSold) },
            { label: t('product.edit.downloads'), value: String(product.download_count) },
          ].map(s => (
            <View key={s.label} style={styles.statCard}>
              <Text style={styles.statValue} numberOfLines={1}>{s.value}</Text>
              <Text style={styles.statLabel}>{s.label}</Text>
            </View>
          ))}
        </View>

        {/* Published toggle */}
        <View style={styles.publishRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.publishLabel}>{t('product.edit.published')}</Text>
            <Text style={styles.publishSub}>
              {isPublished ? t('product.edit.visible_to_customers') : t('product.edit.only_you_can_see')}
            </Text>
          </View>
          <Switch
            value={isPublished}
            onValueChange={handleTogglePublish}
            trackColor={{ true: C.spice, false: C.borderWarm }}
            thumbColor="#FFF"
          />
        </View>

        {/* Edit fields */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('product.edit.product_details')}</Text>

          <Text style={styles.fieldLabel}>{t('product.edit.title_label')}</Text>
          <TextInput
            style={styles.input}
            value={title}
            onChangeText={setTitle}
            placeholderTextColor={C.bodySoft}
            maxLength={100}
          />

          <Text style={styles.fieldLabel}>{t('product.edit.description_label')}</Text>
          <TextInput
            style={[styles.input, { minHeight: 80, textAlignVertical: 'top' }]}
            value={description}
            onChangeText={setDesc}
            placeholder={t('product.edit.description_placeholder')}
            placeholderTextColor={C.bodySoft}
            multiline
            maxLength={500}
          />

          <Text style={styles.fieldLabel}>{t('product.edit.price_label', { currency: product?.currency ?? cookCurrency })}</Text>
          <TextInput
            style={styles.input}
            value={price}
            onChangeText={setPrice}
            placeholder="0"
            placeholderTextColor={C.bodySoft}
            keyboardType="numeric"
          />

          <Text style={styles.fieldLabel}>{t('product.edit.product_file')}</Text>
          <TouchableOpacity
            style={[styles.filePickBtn, uploadingFile && { opacity: 0.6 }]}
            onPress={handlePickFile}
            disabled={uploadingFile}
            activeOpacity={0.8}
          >
            {uploadingFile ? (
              <ActivityIndicator size="small" color={C.spice} />
            ) : (
              <Ionicons name={fileUrl ? 'checkmark-circle' : 'cloud-upload-outline'} size={20} color={fileUrl ? C.successFg : C.spice} />
            )}
            <View style={{ flex: 1 }}>
              <Text style={[styles.filePickBtnText, fileUrl && { color: C.successFg }]} numberOfLines={1}>
                {uploadingFile ? t('product.edit.uploading') : fileName || (fileUrl ? t('product.edit.file_ready') : t('product.edit.upload_file_types'))}
              </Text>
              {fileUrl && !uploadingFile && (
                <Text style={styles.fieldHint} numberOfLines={1}>{t('product.edit.tap_to_replace')}</Text>
              )}
            </View>
            {!uploadingFile && (
              <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
            )}
          </TouchableOpacity>
          <Text style={styles.fieldHint}>{t('product.edit.buyers_download_hint')}</Text>

          <Text style={styles.fieldLabel}>{t('product.edit.preview_url_label')} <Text style={{ color: C.bodySoft, fontFamily: Fonts.sans }}>{t('product.edit.optional')}</Text></Text>
          <TextInput
            style={styles.input}
            value={previewUrl}
            onChangeText={setPreviewUrl}
            placeholder={t('product.edit.preview_url_placeholder')}
            placeholderTextColor={C.bodySoft}
            autoCapitalize="none"
            keyboardType="url"
          />
        </View>

        {/* Buyer list */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {copiesSold === 0 ? t('product.edit.no_buyers_yet') : t('product.edit.buyers_count', { count: copiesSold })}
          </Text>

          {copiesSold === 0 ? (
            <View style={styles.emptyBuyers}>
              <Ionicons name="people-outline" size={32} color={C.stone} />
              <Text style={styles.emptyText}>{t('product.edit.share_to_sell_hint')}</Text>
            </View>
          ) : (
            buyers.map((b, i) => (
              <View key={b.id ?? i} style={styles.buyerRow}>
                <Avatar name={b.buyer_name ?? '?'} avatarUrl={b.buyer_avatar} size={36} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.buyerName}>{b.buyer_name ?? t('product.edit.anonymous')}</Text>
                  <Text style={styles.buyerDate}>{relativeTime(b.purchased_at)}</Text>
                </View>
                <Text style={styles.buyerAmount}>
                  {b.amount_paid > 0 ? fmtCurrency(b.amount_paid, product.currency) : t('product.edit.free')}
                </Text>
              </View>
            ))
          )}
        </View>
      </FormScrollView>
    </SafeAreaView>
  );
}

function makeStyles(C: AppColors) { return StyleSheet.create({
  root:         { flex: 1, backgroundColor: C.bg },
  header:       { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingTop: 16, paddingBottom: 12, gap: 12, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
  headerTitle:  { flex: 1, fontFamily: Fonts.serif, fontSize: 18, color: C.textInk },
  saveBtn:      { backgroundColor: C.spice, paddingHorizontal: 18, paddingVertical: 8, borderRadius: 20, minWidth: 60, alignItems: 'center' },
  saveBtnText:  { fontFamily: Fonts.sansMedium, fontSize: 14, color: '#FFF' },

  statsRow:   { flexDirection: 'row', gap: 10 },
  statCard:   { flex: 1, backgroundColor: C.bgCard, borderRadius: Radius.md, padding: 14, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.card, alignItems: 'center' },
  statValue:  { fontFamily: Fonts.serif, fontSize: 18, color: C.spiceText },
  statLabel:  { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, marginTop: 3, textAlign: 'center' },

  publishRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.bgCard, borderRadius: Radius.md, padding: 16, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.card },
  publishLabel: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk },
  publishSub:   { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 2 },

  section:      { gap: 8 },
  sectionTitle: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk, marginBottom: 4 },
  fieldLabel:   { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.bodySoft, marginTop: 10 },
  fieldHint:    { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, marginTop: 3 },
  input:        { backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderWarm, paddingHorizontal: 14, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 14, color: C.textInk },
  filePickBtn:  { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 1, borderColor: C.spice + '60', paddingHorizontal: 14, paddingVertical: 14 },
  filePickBtnText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.spiceText },

  buyerRow:     { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
  buyerName:    { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
  buyerDate:    { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 1 },
  buyerAmount:  { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },

  emptyBuyers:  { alignItems: 'center', paddingVertical: 24, gap: 10 },
  emptyText:    { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textAlign: 'center' },
}); }
