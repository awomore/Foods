import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { invoicesApi, type Invoice } from '../../src/api/invoices';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { Fonts, Spacing, Radius, Shadow } from '../../src/constants/theme';
import { useFeedback } from '../../src/components/feedback';
import { useAuth } from '../../src/context/AuthContext';
import { Bone } from '../../src/components/ui/Skeleton';
import { relativeTime } from '../../src/utils/format';
import { useTranslation } from 'react-i18next';
import { fmtMoney } from '../../src/utils/fx';

const STATUS_COLORS: Record<string, { bg: string; fg: string }> = {
  draft:     { bg: '#F5F5F5', fg: '#9CA3AF' },
  sent:      { bg: '#EBF0FA', fg: '#2A5FBF' },
  paid:      { bg: '#EBF5EC', fg: '#2E8B3F' },
  overdue:   { bg: '#FEF2F2', fg: '#DC2626' },
  cancelled: { bg: '#F5F5F5', fg: '#9CA3AF' },
  partial:   { bg: '#FFF1EB', fg: '#FF6B35' },
};

export default function InvoiceDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const { t } = useTranslation();

  const { user } = useAuth();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing]   = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const { invoice: inv } = await invoicesApi.get(id);
      setInvoice(inv);
    } catch {
      feedback.error(t('common.error'), t('invoice.detail.load_error'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function handleSend() {
    if (!invoice) return;
    setActing(true);
    try {
      const { invoice: updated } = await invoicesApi.send(invoice.id);
      setInvoice(updated);
      feedback.success(t('invoice.detail.sent_title'), t('invoice.detail.sent_message'));
    } catch (e: any) {
      feedback.error(t('common.error'), e.message ?? t('invoice.detail.send_error'));
    } finally {
      setActing(false);
    }
  }

  async function handleMarkPaid() {
    if (!invoice) return;
    feedback.confirm({
      title: t('invoice.detail.mark_paid_title'),
      message: t('invoice.detail.mark_paid_message', { amount: fmtMoney(invoice.total, invoice.currency) }),
      confirmLabel: t('invoice.detail.mark_paid_confirm'),
      onConfirm: async () => {
        setActing(true);
        try {
          const { invoice: updated } = await invoicesApi.markPaid(invoice.id, { paid_amount: invoice.total });
          setInvoice(updated);
          feedback.success(t('invoice.detail.paid_title'), t('invoice.detail.paid_message'));
        } catch (e: any) {
          feedback.error(t('common.error'), e.message ?? t('invoice.detail.update_error'));
        } finally {
          setActing(false);
        }
      },
    });
  }

  async function handleDelete() {
    if (!invoice) return;
    feedback.confirm({
      title: t('invoice.detail.delete_title'),
      message: t('invoice.detail.delete_message'),
      confirmLabel: t('common.delete'),
      onConfirm: async () => {
        setActing(true);
        try {
          await invoicesApi.delete(invoice.id);
          feedback.success(t('invoice.detail.deleted_title'), t('invoice.detail.deleted_message'));
          router.back();
        } catch (e: any) {
          feedback.error(t('common.error'), e.message ?? t('invoice.detail.delete_error'));
          setActing(false);
        }
      },
    });
  }

  if (loading) {
    return (
      <View style={styles.root}>
        <SafeAreaView style={{ flex: 1, padding: Spacing.lg, gap: 14 }}>
          <Bone width="50%" height={22} radius={6} />
          <Bone width="100%" height={80} radius={14} />
          <Bone width="100%" height={120} radius={14} />
          <Bone width="100%" height={48} radius={12} />
        </SafeAreaView>
      </View>
    );
  }

  if (!invoice) {
    return (
      <SafeAreaView style={styles.root}>
        <TouchableOpacity onPress={() => router.back()} style={{ padding: Spacing.lg }}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <View style={{ alignItems: 'center', marginTop: 60 }}>
          <Text style={{ fontFamily: Fonts.sans, color: C.bodySoft }}>{t('invoice.detail.not_found')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  const sc = STATUS_COLORS[invoice.status] ?? STATUS_COLORS.draft;

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <Text style={styles.title}>{invoice.invoice_number}</Text>
        <View style={[styles.statusPill, { backgroundColor: sc.bg }]}>
          <Text style={[styles.statusText, { color: sc.fg }]}>{invoice.status}</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Customer & date */}
        <View style={styles.card}>
          <Row label={t('invoice.detail.customer')} value={invoice.customer_name ?? '—'} C={C} />
          <Row label={t('invoice.detail.created')}  value={relativeTime(invoice.created_at)} C={C} />
          {invoice.due_date && <Row label={t('invoice.detail.due')} value={invoice.due_date} C={C} />}
          {invoice.paid_at  && <Row label={t('invoice.detail.paid')} value={relativeTime(invoice.paid_at)} C={C} />}
        </View>

        {/* Line items */}
        <Text style={styles.sectionLabel}>{t('invoice.detail.items')}</Text>
        <View style={styles.card}>
          {(invoice.line_items ?? []).map((item, i) => (
            <View key={i} style={[styles.lineRow, i > 0 && { borderTopWidth: 0.5, borderTopColor: C.borderWarm, marginTop: 8, paddingTop: 8 }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.lineDesc}>{item.description}</Text>
                <Text style={styles.lineSub}>{item.quantity} × {fmtMoney(item.unit_price, invoice.currency)}</Text>
              </View>
              <Text style={styles.lineAmount}>{fmtMoney(item.amount, invoice.currency)}</Text>
            </View>
          ))}
        </View>

        {/* Totals */}
        <View style={styles.card}>
          <Row label={t('invoice.detail.subtotal')} value={fmtMoney(invoice.subtotal, invoice.currency)} C={C} />
          {invoice.discount_amount > 0 && <Row label={t('invoice.detail.discount')} value={`− ${fmtMoney(invoice.discount_amount, invoice.currency)}`} C={C} />}
          {invoice.tax_amount > 0 && <Row label={t('invoice.detail.tax')} value={fmtMoney(invoice.tax_amount, invoice.currency)} C={C} />}
          <View style={[styles.row, { borderTopWidth: 0.5, borderTopColor: C.borderWarm, marginTop: 4, paddingTop: 8 }]}>
            <Text style={[styles.rowLabel, { fontFamily: Fonts.sansMedium, color: C.textInk }]}>{t('invoice.detail.total')}</Text>
            <Text style={[styles.rowValue, { fontFamily: Fonts.serif, fontSize: 18, color: C.spiceText }]}>{fmtMoney(invoice.total, invoice.currency)}</Text>
          </View>
        </View>

        {invoice.notes ? (
          <>
            <Text style={styles.sectionLabel}>{t('invoice.detail.notes')}</Text>
            <View style={styles.card}>
              <Text style={{ fontFamily: Fonts.sans, fontSize: 14, color: C.body, lineHeight: 20 }}>{invoice.notes}</Text>
            </View>
          </>
        ) : null}

        {/* Actions */}
        <View style={styles.actions}>
          {invoice.status === 'draft' && (
            <>
              <TouchableOpacity style={[styles.actionBtn, styles.primaryBtn, acting && { opacity: 0.6 }]} onPress={handleSend} disabled={acting}>
                {acting ? <ActivityIndicator size="small" color={C.canvas} /> : <Text style={styles.primaryBtnText}>{t('invoice.detail.send_to_customer')}</Text>}
              </TouchableOpacity>
              <TouchableOpacity style={[styles.actionBtn, styles.dangerBtn, acting && { opacity: 0.6 }]} onPress={handleDelete} disabled={acting}>
                <Text style={styles.dangerBtnText}>{t('invoice.detail.delete_draft')}</Text>
              </TouchableOpacity>
            </>
          )}
          {invoice.status === 'sent' && user?.id !== invoice.customer_id && (
            <TouchableOpacity style={[styles.actionBtn, styles.primaryBtn, acting && { opacity: 0.6 }]} onPress={handleMarkPaid} disabled={acting}>
              {acting ? <ActivityIndicator size="small" color={C.canvas} /> : <Text style={styles.primaryBtnText}>{t('invoice.detail.mark_paid_btn')}</Text>}
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function Row({ label, value, C }: { label: string; value: string; C: AppColors }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 }}>
      <Text style={{ fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft }}>{label}</Text>
      <Text style={{ fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk, flexShrink: 1, textAlign: 'right', marginLeft: 8 }}>{value}</Text>
    </View>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    root:          { flex: 1, backgroundColor: C.bg },
    header:        { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingTop: 16, paddingBottom: 12, gap: 8 },
    backBtn:       { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    title:         { flex: 1, fontFamily: Fonts.serif, fontSize: 20, color: C.textInk },
    statusPill:    { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 40 },
    statusText:    { fontFamily: Fonts.sansMedium, fontSize: 12 },
    content:       { padding: Spacing.lg, gap: 8, paddingBottom: 50 },
    sectionLabel:  { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk, marginTop: 8 },
    card:          { backgroundColor: C.bgCard, borderRadius: Radius.md, padding: 14, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.card },
    row:           { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 3 },
    rowLabel:      { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft },
    rowValue:      { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk },
    lineRow:       { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    lineDesc:      { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    lineSub:       { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 2 },
    lineAmount:    { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },
    actions:       { gap: 10, marginTop: 16 },
    actionBtn:     { borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    primaryBtn:    { backgroundColor: C.spice },
    primaryBtnText:{ fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
    dangerBtn:     { borderWidth: 1.5, borderColor: C.errorFg },
    dangerBtnText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.errorFg },
  });
}
