import React, { useState, useMemo, useEffect } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  TextInput, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { Fonts, Spacing, Radius } from '../../src/constants/theme';
import { useFeedback } from '../../src/components/feedback';
import { coursesApi, type CourseLesson } from '../../src/api/courses';
import { uploadApi } from '../../src/api/upload';
import { launchLibrary } from '../../src/utils/imageUpload';
import { useTranslation } from 'react-i18next';
import { useCookCurrency } from '../../src/context/CurrencyContext';

type Level = 'beginner' | 'intermediate' | 'advanced';

function useLevels(): { key: Level; label: string }[] {
  const { t } = useTranslation();
  return useMemo(() => [
    { key: 'beginner' as const,     label: t('course.create.level_beginner') },
    { key: 'intermediate' as const, label: t('course.create.level_intermediate') },
    { key: 'advanced' as const,     label: t('course.create.level_advanced') },
  ], [t]);
}

const newLessonId = () => `l_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/**
 * Create a course, or edit one (`?id=`). A course is only worth paying for once
 * it has lessons, so the lessons are written here: a title, an optional video,
 * notes, length and whether it is a free preview. Publishing needs at least one.
 */
export default function CourseCreateScreen() {
  const router = useRouter();
  const { id: editId } = useLocalSearchParams<{ id?: string }>();
  const isEdit = !!editId;
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const { t } = useTranslation();
  const LEVELS = useLevels();
  const cookCurrency = useCookCurrency();

  const [title, setTitle]         = useState('');
  const [description, setDesc]    = useState('');
  const [level, setLevel]         = useState<Level>('beginner');
  const [price, setPrice]         = useState('');
  const [isFree, setIsFree]       = useState(false);
  const [isPublished, setIsPublished] = useState(false);
  const [lessons, setLessons]     = useState<CourseLesson[]>([]);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [loading, setLoading]     = useState(isEdit);
  const [saving, setSaving]       = useState(false);

  useEffect(() => {
    if (!editId) return;
    coursesApi.get(editId).then(({ course }) => {
      setTitle(course.title ?? '');
      setDesc(course.description ?? '');
      setLevel((course.difficulty_level ?? 'beginner') as Level);
      const p = Number(course.price ?? 0);
      setIsFree(!!course.is_free || p === 0);
      setPrice(p > 0 ? String(p) : '');
      setIsPublished(!!course.is_published);
      setLessons((course.lessons ?? []).map(l => ({ ...l, id: l.id ?? newLessonId() })));
    }).catch(() => feedback.error(t('course.detail.load_error')))
      .finally(() => setLoading(false));
  }, [editId]);

  const updateLesson = (id: string, patch: Partial<CourseLesson>) =>
    setLessons(ls => ls.map(l => (l.id === id ? { ...l, ...patch } : l)));
  const moveLesson = (index: number, by: -1 | 1) =>
    setLessons(ls => {
      const next = [...ls];
      const j = index + by;
      if (j < 0 || j >= next.length) return ls;
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
  const addLesson = () => setLessons(ls => [...ls, { id: newLessonId(), title: '', is_free_preview: ls.length === 0 }]);
  const removeLesson = (id: string) => setLessons(ls => ls.filter(l => l.id !== id));

  async function pickVideo(lessonId: string) {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') return;
    const result = await launchLibrary({ mediaTypes: ['videos'], allowsEditing: false, quality: 0.8 });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setUploadingId(lessonId);
    try {
      const form = new FormData();
      form.append('video', { uri: asset.uri, type: asset.mimeType ?? 'video/mp4', name: 'lesson.mp4' } as any);
      form.append('folder', 'course_lessons');
      const { url } = await uploadApi.uploadVideo(form);
      const minutes = asset.duration ? Math.max(1, Math.round(asset.duration / 60000)) : undefined;
      setLessons(ls => ls.map(l => (l.id === lessonId
        ? { ...l, video_url: url, duration_minutes: l.duration_minutes ?? minutes }
        : l)));
    } catch (e: any) {
      feedback.error(t('course.create.upload_failed'), e?.message);
    } finally {
      setUploadingId(null);
    }
  }

  async function handleSave(publish: boolean) {
    if (!title.trim()) return feedback.warn(t('course.create.title_required'));
    if (!description.trim()) return feedback.warn(t('course.create.description_required_title'), t('course.create.description_required_body'));
    if (lessons.some(l => !l.title?.trim())) return feedback.warn(t('course.create.lesson_needs_title'));
    if (publish && lessons.length === 0) return feedback.warn(t('course.create.publish_needs_lessons'));
    if (uploadingId) return;
    const priceNum = isFree ? 0 : (parseFloat(price) || 0);
    const cleanLessons = lessons.map(l => ({
      id: l.id,
      title: l.title.trim(),
      description: l.description?.trim() || undefined,
      video_url: l.video_url || undefined,
      duration_minutes: l.duration_minutes ? Number(l.duration_minutes) : undefined,
      is_free_preview: !!l.is_free_preview,
    }));

    setSaving(true);
    try {
      let courseId = editId;
      const fields = {
        title: title.trim(),
        description: description.trim(),
        difficulty_level: level,
        price: priceNum,
        is_free: isFree,
        lessons: cleanLessons,
      } as any;
      if (courseId) {
        await coursesApi.update(courseId, { ...fields, ...(publish ? { is_published: true } : {}) });
      } else {
        const { course } = await coursesApi.create(fields);
        courseId = course.id;
        if (publish) await coursesApi.update(course.id, { is_published: true } as any);
      }
      feedback.success(
        publish ? t('course.create.published_title') : isEdit ? t('course.create.saved_title') : t('course.create.draft_saved_title'),
      );
      if (isEdit) router.back();
      else router.replace({ pathname: '/course/[id]', params: { id: courseId } } as any);
    } catch (e: any) {
      feedback.error(t('common.error'), e?.message ?? t('course.create.save_error'));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <SafeAreaView style={[styles.root, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator color={C.spice} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel={t('common.back')}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <Text style={styles.title}>{isEdit ? t('course.create.edit_title') : t('course.create.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">

        <Text style={styles.label}>{t('course.create.title_label')}</Text>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          placeholder={t('course.create.title_placeholder')}
          placeholderTextColor={C.bodySoft}
          maxLength={100}
        />

        <Text style={styles.label}>{t('course.create.description_label')}</Text>
        <TextInput
          style={[styles.input, { minHeight: 100, textAlignVertical: 'top' }]}
          value={description}
          onChangeText={setDesc}
          placeholder={t('course.create.description_placeholder')}
          placeholderTextColor={C.bodySoft}
          multiline
          maxLength={800}
        />

        <Text style={styles.label}>{t('course.create.level_label')}</Text>
        <View style={styles.levelRow}>
          {LEVELS.map(l => (
            <TouchableOpacity
              key={l.key}
              style={[styles.levelPill, level === l.key && styles.levelPillActive]}
              onPress={() => setLevel(l.key)}
              accessibilityRole="radio"
              accessibilityState={{ checked: level === l.key }}
            >
              <Text style={[styles.levelText, level === l.key && styles.levelTextActive]}>{l.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <TouchableOpacity style={styles.freeToggle} onPress={() => setIsFree(v => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: isFree }}>
          <Ionicons name={isFree ? 'checkbox' : 'square-outline'} size={20} color={isFree ? C.spice : C.bodySoft} />
          <Text style={[styles.freeLabel, isFree && { color: C.spiceText }]}>{t('course.create.free_course')}</Text>
        </TouchableOpacity>

        {!isFree && (
          <>
            <Text style={styles.label}>{t('course.create.price_label', { currency: cookCurrency })}</Text>
            <TextInput
              style={styles.input}
              value={price}
              onChangeText={setPrice}
              placeholder={t('course.create.price_placeholder')}
              placeholderTextColor={C.bodySoft}
              keyboardType="decimal-pad"
            />
          </>
        )}

        {/* Lessons */}
        <Text style={[styles.label, { marginTop: 24 }]}>{t('course.create.lessons_label')}</Text>
        <Text style={styles.hint}>{t('course.create.lessons_hint')}</Text>
        {lessons.map((lesson, i) => (
          <View key={lesson.id} style={styles.lessonCard}>
            <View style={styles.lessonHeader}>
              <Text style={styles.lessonNum}>{i + 1}</Text>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={lesson.title}
                onChangeText={v => updateLesson(lesson.id, { title: v })}
                placeholder={t('course.create.lesson_title_placeholder')}
                placeholderTextColor={C.bodySoft}
                maxLength={120}
              />
            </View>

            <TextInput
              style={[styles.input, { minHeight: 64, textAlignVertical: 'top' }]}
              value={lesson.description ?? ''}
              onChangeText={v => updateLesson(lesson.id, { description: v })}
              placeholder={t('course.create.lesson_desc_placeholder')}
              placeholderTextColor={C.bodySoft}
              multiline
              maxLength={2000}
            />

            <TouchableOpacity
              style={[styles.videoBtn, lesson.video_url && styles.videoBtnDone]}
              onPress={() => pickVideo(lesson.id)}
              disabled={!!uploadingId}
              accessibilityRole="button"
            >
              {uploadingId === lesson.id ? (
                <>
                  <ActivityIndicator size="small" color={C.spice} />
                  <Text style={styles.videoBtnText}>{t('course.create.uploading_video')}</Text>
                </>
              ) : (
                <>
                  <Ionicons name={lesson.video_url ? 'checkmark-circle' : 'videocam-outline'} size={18} color={lesson.video_url ? C.successFg : C.spice} />
                  <Text style={[styles.videoBtnText, lesson.video_url && { color: C.successFg }]}>
                    {lesson.video_url ? t('course.create.video_added') : t('course.create.add_video')}
                  </Text>
                  {lesson.video_url ? <Text style={styles.videoReplace}>{t('course.create.replace_video')}</Text> : null}
                </>
              )}
            </TouchableOpacity>

            <View style={styles.lessonRow}>
              <TextInput
                style={[styles.input, { width: 110 }]}
                value={lesson.duration_minutes ? String(lesson.duration_minutes) : ''}
                onChangeText={v => updateLesson(lesson.id, { duration_minutes: v ? parseInt(v.replace(/\D/g, ''), 10) || undefined : undefined })}
                placeholder={t('course.create.duration_placeholder')}
                placeholderTextColor={C.bodySoft}
                keyboardType="number-pad"
                accessibilityLabel={t('course.create.duration_placeholder')}
              />
              <TouchableOpacity
                style={styles.previewToggle}
                onPress={() => updateLesson(lesson.id, { is_free_preview: !lesson.is_free_preview })}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: !!lesson.is_free_preview }}
              >
                <Ionicons name={lesson.is_free_preview ? 'checkbox' : 'square-outline'} size={18} color={lesson.is_free_preview ? C.spice : C.bodySoft} />
                <Text style={styles.previewLabel}>{t('course.create.free_preview')}</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.lessonActions}>
              <TouchableOpacity onPress={() => moveLesson(i, -1)} disabled={i === 0} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={t('course.create.move_up')}>
                <Ionicons name="arrow-up" size={18} color={i === 0 ? C.borderWarm : C.body} />
              </TouchableOpacity>
              <TouchableOpacity onPress={() => moveLesson(i, 1)} disabled={i === lessons.length - 1} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={t('course.create.move_down')}>
                <Ionicons name="arrow-down" size={18} color={i === lessons.length - 1 ? C.borderWarm : C.body} />
              </TouchableOpacity>
              <View style={{ flex: 1 }} />
              <TouchableOpacity onPress={() => removeLesson(lesson.id)} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={t('course.create.remove_lesson')}>
                <Ionicons name="trash-outline" size={18} color={C.errorFg} />
              </TouchableOpacity>
            </View>
          </View>
        ))}
        <TouchableOpacity style={styles.addLessonBtn} onPress={addLesson} accessibilityRole="button">
          <Ionicons name="add" size={18} color={C.spice} />
          <Text style={styles.addLessonText}>{t('course.create.add_lesson')}</Text>
        </TouchableOpacity>

        <View style={styles.actionRow}>
          {!isPublished && (
            <TouchableOpacity style={[styles.draftBtn, saving && { opacity: 0.6 }]} onPress={() => handleSave(false)} disabled={saving || !!uploadingId}>
              <Text style={styles.draftBtnText}>{t('course.create.save_draft')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={[styles.publishBtn, (saving || !!uploadingId) && { opacity: 0.6 }]}
            onPress={() => handleSave(!isPublished)}
            disabled={saving || !!uploadingId}
          >
            {saving
              ? <ActivityIndicator size="small" color={C.canvas} />
              : <Text style={styles.publishBtnText}>{isPublished ? t('course.create.save_changes') : t('course.create.publish')}</Text>
            }
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    root:            { flex: 1, backgroundColor: C.bg },
    header:          { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingTop: 16, paddingBottom: 12, gap: 8, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    backBtn:         { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    title:           { flex: 1, fontFamily: Fonts.serif, fontSize: 20, color: C.textInk, textAlign: 'center' },
    content:         { padding: Spacing.lg, gap: 4, paddingBottom: 50 },
    label:           { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk, marginTop: 16, marginBottom: 6 },
    hint:            { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginBottom: 8, lineHeight: 17 },
    input:           { backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderWarm, paddingHorizontal: 14, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 15, color: C.textInk },
    levelRow:        { flexDirection: 'row', gap: 8 },
    levelPill:       { flex: 1, paddingVertical: 10, borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bgCard, alignItems: 'center' },
    levelPillActive: { backgroundColor: C.spice, borderColor: C.spice },
    levelText:       { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.bodySoft },
    levelTextActive: { color: C.canvas },
    freeToggle:      { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16, paddingVertical: 4 },
    freeLabel:       { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.bodySoft },
    lessonCard:      { borderWidth: 1, borderColor: C.borderWarm, borderRadius: Radius.lg, padding: 12, gap: 10, marginBottom: 12, backgroundColor: C.bg },
    lessonHeader:    { flexDirection: 'row', alignItems: 'center', gap: 10 },
    lessonNum:       { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.spiceText, width: 20, textAlign: 'center' },
    videoBtn:        { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: C.spice, borderRadius: Radius.md, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48 },
    videoBtnDone:    { borderStyle: 'solid', borderColor: C.successFg, backgroundColor: C.successBg },
    videoBtnText:    { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText, flex: 1 },
    videoReplace:    { fontFamily: Fonts.sans, fontSize: 13, color: C.body, textDecorationLine: 'underline' },
    lessonRow:       { flexDirection: 'row', alignItems: 'center', gap: 12 },
    previewToggle:   { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minHeight: 44 },
    previewLabel:    { fontFamily: Fonts.sans, fontSize: 14, color: C.body, flexShrink: 1 },
    lessonActions:   { flexDirection: 'row', alignItems: 'center' },
    iconBtn:         { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    addLessonBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderColor: C.spice, borderRadius: Radius.md, paddingVertical: 12, minHeight: 48 },
    addLessonText:   { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },
    actionRow:       { flexDirection: 'row', gap: 10, marginTop: 28 },
    draftBtn:        { flex: 1, borderWidth: 1.5, borderColor: C.spice, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    draftBtnText:    { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.spiceText },
    publishBtn:      { flex: 1, backgroundColor: C.spice, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    publishBtnText:  { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
  });
}
