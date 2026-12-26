import React, { useState, useMemo, useCallback } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  TextInput, ActivityIndicator, Modal, FlatList,
} from 'react-native';
import FormScrollView from '../../src/components/ui/FormScrollView';
import SheetOverlay from '../../src/components/ui/SheetOverlay';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Contacts from 'expo-contacts';
import { useTranslation } from 'react-i18next';
import { quotationsApi, type LineItem } from '../../src/api/invoices';
import { api } from '../../src/api/client';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { Fonts, Spacing, Radius, Shadow } from '../../src/constants/theme';
import { useFeedback } from '../../src/components/feedback';
import { fmtCurrency } from '../../src/utils/format';
import { useCookCurrency } from '../../src/context/CurrencyContext';

interface CustomerResult { id: string; name: string; phone: string }

export default function QuoteCreateScreen() {
  const cookCurrency = useCookCurrency();
  const router = useRouter();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const { t } = useTranslation();

  const [phone, setPhone]       = useState('');
  const [customer, setCustomer] = useState<CustomerResult | null>(null);
  const [looking, setLooking]   = useState(false);

  const [title, setTitle]           = useState('');
  const [items, setItems]           = useState<LineItem[]>([
    { description: '', quantity: 1, unit_price: 0, amount: 0 },
  ]);
  const [discount, setDiscount]     = useState('0');
  const [validUntil, setValidUntil] = useState('');
  const [notes, setNotes]           = useState('');
  const [saving, setSaving]         = useState(false);

  const [showContactPicker, setShowContactPicker]   = useState(false);
  const [contactQuery, setContactQuery]             = useState('');
  const [contactResults, setContactResults]         = useState<Contacts.Contact[]>([]);
  const [searchingContacts, setSearchingContacts]   = useState(false);

  const subtotal = items.reduce((s, i) => s + i.amount, 0);
  const total    = Math.max(0, subtotal - parseFloat(discount || '0'));

  async function lookupCustomerWithPhone(phoneNumber: string) {
    const cleaned = phoneNumber.trim();
    if (!cleaned) return;
    setLooking(true);
    try {
      const data = await api.get<{ user: CustomerResult }>(`/cooks/customer-lookup?phone=${encodeURIComponent(cleaned)}`);
      setCustomer(data.user);
    } catch {
      feedback.error(t('quote.create.not_found_title'), t('quote.create.not_found_message'));
      setCustomer(null);
    } finally {
      setLooking(false);
    }
  }

  async function lookupCustomer() {
    const cleaned = phone.trim();
    if (!cleaned) return feedback.warn(t('quote.create.phone_required_title'), t('quote.create.phone_required_message'));
    await lookupCustomerWithPhone(cleaned);
  }

  async function openContactPicker() {
    const { status } = await Contacts.requestPermissionsAsync();
    if (status !== 'granted') {
      feedback.warn(t('quote.create.permission_denied_title'), t('quote.create.permission_denied_message'));
      return;
    }
    setContactQuery('');
    setContactResults([]);
    setShowContactPicker(true);
  }

  const searchContacts = useCallback(async (q: string) => {
    setContactQuery(q);
    if (!q.trim()) { setContactResults([]); return; }
    setSearchingContacts(true);
    try {
      const { data } = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers],
        name: q,
      });
      setContactResults(data.filter(c => c.phoneNumbers?.length));
    } catch {
      setContactResults([]);
    } finally {
      setSearchingContacts(false);
    }
  }, []);

  function selectContact(phoneNumber: string) {
    const cleaned = phoneNumber.replace(/[\s\-()]/g, '');
    setShowContactPicker(false);
    setPhone(cleaned);
    lookupCustomerWithPhone(cleaned);
  }

  function updateItem(idx: number, field: keyof LineItem, value: string) {
    setItems(prev => prev.map((item, i) => {
      if (i !== idx) return item;
      const updated = { ...item, [field]: field === 'description' ? value : parseFloat(value) || 0 };
      updated.amount = updated.quantity * updated.unit_price;
      return updated;
    }));
  }

  function addItem()         { setItems(prev => [...prev, { description: '', quantity: 1, unit_price: 0, amount: 0 }]); }
  function removeItem(idx: number) { if (items.length > 1) setItems(prev => prev.filter((_, i) => i !== idx)); }

  function parseInputDate(input: string): string | undefined {
    if (!input.trim()) return undefined;
    const ddmmyyyy = input.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (ddmmyyyy) return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
    return input;
  }

  async function handleSave(asDraft = true) {
    if (!customer) return feedback.warn(t('quote.create.customer_required_title'), t('quote.create.customer_required_message'));
    const hasItems = items.some(i => i.description.trim() && i.amount > 0);
    if (!hasItems) return feedback.warn(t('quote.create.add_items_title'), t('quote.create.add_items_message'));

    setSaving(true);
    try {
      const { quote } = await quotationsApi.create({
        customer_id:     customer.id,
        title:           title || undefined,
        line_items:      items.filter(i => i.description.trim()),
        subtotal,
        discount_amount: parseFloat(discount) || 0,
        total,
        valid_until:     parseInputDate(validUntil),
        notes:           notes || undefined,
      });

      if (!asDraft) {
        await quotationsApi.send(quote.id).catch(() => {});
      }

      feedback.success(
        asDraft ? t('quote.create.draft_saved_title') : t('quote.create.quote_sent_title'),
        t('quote.create.quote_created_message', { number: quote.quote_number })
      );
      router.replace({ pathname: '/quote/[id]', params: { id: quote.id } } as any);
    } catch (e: any) {
      feedback.error(t('quote.create.error_title'), e.error ?? t('quote.create.create_error'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <Text style={styles.title}>{t('quote.create.new_quote')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <FormScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">

        <Text style={styles.sectionLabel}>{t('quote.create.customer')}</Text>
        <View style={styles.lookupRow}>
          <TextInput
            style={[styles.input, { flex: 1, marginBottom: 0 }]}
            value={phone}
            onChangeText={setPhone}
            placeholder={t('quote.create.customer_phone_placeholder')}
            placeholderTextColor={C.bodySoft}
            keyboardType="phone-pad"
            onSubmitEditing={lookupCustomer}
            returnKeyType="search"
          />
          <TouchableOpacity style={styles.lookupBtn} onPress={openContactPicker} disabled={looking}>
            {looking
              ? <ActivityIndicator size="small" color={C.canvas} />
              : <Ionicons name="people-outline" size={20} color={C.canvas} />
            }
          </TouchableOpacity>
        </View>
        {customer && (
          <View style={styles.customerCard}>
            <Ionicons name="person-circle-outline" size={20} color={C.spice} />
            <View style={{ flex: 1 }}>
              <Text style={styles.customerName}>{customer.name}</Text>
              <Text style={styles.customerPhone}>{customer.phone}</Text>
            </View>
            <TouchableOpacity onPress={() => { setCustomer(null); setPhone(''); }}>
              <Ionicons name="close-circle" size={18} color={C.bodySoft} />
            </TouchableOpacity>
          </View>
        )}

        <Text style={styles.sectionLabel}>{t('quote.create.quote_title_label')}</Text>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          placeholder={t('quote.create.quote_title_placeholder')}
          placeholderTextColor={C.bodySoft}
        />

        <Text style={styles.sectionLabel}>{t('quote.create.line_items')}</Text>
        {items.map((item, idx) => (
          <View key={idx} style={styles.itemCard}>
            <View style={styles.itemCardTop}>
              <Text style={styles.itemNum}>{t('quote.create.item_number', { number: idx + 1 })}</Text>
              {items.length > 1 && (
                <TouchableOpacity onPress={() => removeItem(idx)}>
                  <Ionicons name="trash-outline" size={15} color={C.errorFg} />
                </TouchableOpacity>
              )}
            </View>
            <TextInput
              style={styles.input}
              value={item.description}
              onChangeText={v => updateItem(idx, 'description', v)}
              placeholder={t('quote.create.description_placeholder')}
              placeholderTextColor={C.bodySoft}
            />
            <View style={styles.itemNumRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.miniLabel}>{t('quote.create.qty')}</Text>
                <TextInput
                  style={styles.input}
                  value={String(item.quantity)}
                  onChangeText={v => updateItem(idx, 'quantity', v)}
                  keyboardType="numeric"
                  placeholderTextColor={C.bodySoft}
                />
              </View>
              <View style={{ flex: 2 }}>
                <Text style={styles.miniLabel}>{t('quote.create.unit_price', { currency: cookCurrency })}</Text>
                <TextInput
                  style={styles.input}
                  value={item.unit_price > 0 ? String(item.unit_price) : ''}
                  onChangeText={v => updateItem(idx, 'unit_price', v)}
                  keyboardType="numeric"
                  placeholder="0"
                  placeholderTextColor={C.bodySoft}
                />
              </View>
              <View style={{ alignItems: 'flex-end', paddingTop: 20 }}>
                <Text style={styles.itemAmount}>{fmtCurrency(item.amount, cookCurrency)}</Text>
              </View>
            </View>
          </View>
        ))}
        <TouchableOpacity style={styles.addItemBtn} onPress={addItem}>
          <Ionicons name="add-circle-outline" size={16} color={C.spice} />
          <Text style={styles.addItemText}>{t('quote.create.add_item')}</Text>
        </TouchableOpacity>

        <View style={styles.totalsCard}>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{t('quote.create.subtotal')}</Text>
            <Text style={styles.totalValue}>{fmtCurrency(subtotal, cookCurrency)}</Text>
          </View>
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{t('quote.create.discount', { currency: cookCurrency })}</Text>
            <TextInput
              style={styles.totalInput}
              value={discount}
              onChangeText={setDiscount}
              keyboardType="numeric"
              placeholderTextColor={C.bodySoft}
            />
          </View>
          <View style={[styles.totalRow, { borderTopWidth: 0.5, borderTopColor: C.borderWarm, marginTop: 4, paddingTop: 8 }]}>
            <Text style={[styles.totalLabel, { fontFamily: Fonts.sansMedium, color: C.textInk }]}>{t('quote.create.total')}</Text>
            <Text style={[styles.totalValue, { color: C.spiceText, fontFamily: Fonts.serif, fontSize: 18 }]}>{fmtCurrency(total, cookCurrency)}</Text>
          </View>
        </View>

        <Text style={styles.sectionLabel}>{t('quote.create.valid_until_label')}</Text>
        <TextInput
          style={styles.input}
          value={validUntil}
          onChangeText={setValidUntil}
          placeholder={t('quote.create.valid_until_placeholder')}
          placeholderTextColor={C.bodySoft}
          keyboardType="numbers-and-punctuation"
        />

        <Text style={styles.sectionLabel}>{t('quote.create.notes_label')}</Text>
        <TextInput
          style={[styles.input, { minHeight: 80, textAlignVertical: 'top' }]}
          value={notes}
          onChangeText={setNotes}
          placeholder={t('quote.create.notes_placeholder')}
          placeholderTextColor={C.bodySoft}
          multiline
        />

        <View style={styles.actionRow}>
          <TouchableOpacity style={[styles.draftBtn, saving && { opacity: 0.6 }]} onPress={() => handleSave(true)} disabled={saving}>
            <Text style={styles.draftBtnText}>{t('quote.create.save_draft')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.sendBtn, saving && { opacity: 0.6 }]} onPress={() => handleSave(false)} disabled={saving}>
            {saving ? <ActivityIndicator size="small" color={C.canvas} /> : <Text style={styles.sendBtnText}>{t('quote.create.send_quote')}</Text>}
          </TouchableOpacity>
        </View>
      </FormScrollView>

      {/* Contact Picker Modal */}
      <Modal
        visible={showContactPicker}
        animationType="slide"
        transparent
        onRequestClose={() => setShowContactPicker(false)}
      >
        <SheetOverlay style={styles.contactOverlay} sheetColor={C.bg} sheetPadding={20}>
          <View style={styles.contactSheet}>
            <View style={styles.contactHandle} />
            <View style={styles.contactHeader}>
              <Text style={styles.contactTitle}>{t('quote.create.choose_contact')}</Text>
              <TouchableOpacity onPress={() => setShowContactPicker(false)}>
                <Ionicons name="close" size={22} color={C.textInk} />
              </TouchableOpacity>
            </View>
            <View style={styles.contactSearchRow}>
              <Ionicons name="search-outline" size={16} color={C.bodySoft} style={{ marginLeft: 10 }} />
              <TextInput
                style={styles.contactSearchInput}
                placeholder={t('quote.create.search_by_name_placeholder')}
                placeholderTextColor={C.bodySoft}
                value={contactQuery}
                onChangeText={searchContacts}
                autoFocus
              />
              {searchingContacts && <ActivityIndicator size="small" color={C.spice} style={{ marginRight: 10 }} />}
            </View>
            {contactResults.length === 0 && contactQuery.trim().length > 0 && !searchingContacts ? (
              <Text style={styles.contactEmpty}>{t('quote.create.no_contacts_found')}</Text>
            ) : (
              <FlatList
                data={contactResults}
                keyExtractor={c => c.id ?? c.name ?? Math.random().toString()}
                contentContainerStyle={{ paddingHorizontal: Spacing.md, paddingBottom: 30 }}
                renderItem={({ item }) => (
                  <View style={styles.contactItem}>
                    <Text style={styles.contactName}>{item.name}</Text>
                    {item.phoneNumbers?.map((pn, i) => (
                      <TouchableOpacity
                        key={i}
                        style={styles.contactPhone}
                        onPress={() => selectContact(pn.number ?? '')}
                      >
                        <Ionicons name="call-outline" size={14} color={C.spice} />
                        <Text style={styles.contactPhoneText}>{pn.number}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              />
            )}
          </View>
        </SheetOverlay>
      </Modal>
    </SafeAreaView>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    root:          { flex: 1, backgroundColor: C.bg },
    header:        { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingTop: 16, paddingBottom: 12, gap: 8 },
    backBtn:       { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    title:         { flex: 1, fontFamily: Fonts.serif, fontSize: 22, color: C.textInk, textAlign: 'center' },
    content:       { padding: Spacing.lg, gap: 4, paddingBottom: 50 },
    sectionLabel:  { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk, marginTop: 16, marginBottom: 6 },
    input:         { backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderWarm, paddingHorizontal: 14, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 15, color: C.textInk, marginBottom: 4 },
    lookupRow:     { flexDirection: 'row', gap: 8, alignItems: 'center' },
    lookupBtn:     { backgroundColor: C.spice, paddingHorizontal: 18, paddingVertical: 13, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
    customerCard:  { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.bgCard, borderRadius: Radius.md, padding: 12, borderWidth: 1, borderColor: C.spice, marginTop: 6 },
    customerName:  { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    customerPhone: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft },
    itemCard:      { backgroundColor: C.bgCard, borderRadius: Radius.md, padding: 12, borderWidth: 0.5, borderColor: C.borderWarm, gap: 4, ...Shadow.card, marginBottom: 8 },
    itemCardTop:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
    itemNum:       { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.bodySoft },
    itemNumRow:    { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
    miniLabel:     { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, marginBottom: 4 },
    itemAmount:    { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText, marginTop: 8 },
    addItemBtn:    { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 10, justifyContent: 'center' },
    addItemText:   { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },
    totalsCard:    { backgroundColor: C.bgCard, borderRadius: Radius.md, padding: 14, borderWidth: 0.5, borderColor: C.borderWarm, gap: 8, marginTop: 8 },
    totalRow:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    totalLabel:    { fontFamily: Fonts.sans, fontSize: 14, color: C.body },
    totalValue:    { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    totalInput:    { fontFamily: Fonts.sans, fontSize: 14, color: C.textInk, textAlign: 'right', minWidth: 80, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm, paddingVertical: 2 },
    actionRow:     { flexDirection: 'row', gap: 10, marginTop: 24 },
    draftBtn:      { flex: 1, borderWidth: 1.5, borderColor: C.spice, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    draftBtnText:  { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.spiceText },
    sendBtn:       { flex: 1, backgroundColor: C.spice, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    sendBtnText:   { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },

    contactOverlay:     { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
    contactSheet:       { backgroundColor: C.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '80%', paddingBottom: 20 },
    contactHandle:      { width: 36, height: 4, borderRadius: 2, backgroundColor: C.stone, alignSelf: 'center', marginTop: 10, marginBottom: 4 },
    contactHeader:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.md, paddingVertical: 12, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    contactTitle:       { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.textInk },
    contactSearchRow:   { flexDirection: 'row', alignItems: 'center', backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderWarm, margin: Spacing.md, marginBottom: 8 },
    contactSearchInput: { flex: 1, fontFamily: Fonts.sans, fontSize: 15, color: C.textInk, paddingHorizontal: 8, paddingVertical: 10 },
    contactEmpty:       { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textAlign: 'center', padding: 24 },
    contactItem:        { paddingVertical: 10, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    contactName:        { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk, marginBottom: 4 },
    contactPhone:       { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 8, backgroundColor: C.bgCard, borderRadius: Radius.sm, marginBottom: 4, alignSelf: 'flex-start' },
    contactPhoneText:   { fontFamily: Fonts.sans, fontSize: 13, color: C.spiceText },
  });
}
