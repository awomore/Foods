import React, { useMemo, useRef } from 'react';
import { Modal, View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Video, ResizeMode, type AVPlaybackStatus } from 'expo-av';
import { useTranslation } from 'react-i18next';
import { useColors, type AppColors } from '../../context/ThemeContext';
import { Fonts, Spacing, FontSize } from '../../constants/theme';
import type { CourseLesson } from '../../api/courses';

/**
 * Plays one course lesson full-screen. Reports the lesson as finished when the
 * video plays to the end, which is what moves the student's progress.
 */
export default function LessonPlayer({ lesson, onClose, onFinished }: {
  lesson: CourseLesson | null;
  onClose: () => void;
  onFinished: (lesson: CourseLesson) => void;
}) {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t } = useTranslation();
  const reported = useRef<string | null>(null);

  const onStatus = (s: AVPlaybackStatus) => {
    if (!lesson || !s.isLoaded || !s.didJustFinish || reported.current === lesson.id) return;
    reported.current = lesson.id;
    onFinished(lesson);
  };

  return (
    <Modal visible={!!lesson} animationType="slide" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.close} accessibilityRole="button" accessibilityLabel={t('common.close')}>
            <Ionicons name="close" size={24} color={C.ink} />
          </TouchableOpacity>
          <Text style={styles.headerTitle} numberOfLines={1}>{lesson?.title}</Text>
          <View style={styles.close} />
        </View>
        {lesson?.video_url ? (
          <Video
            key={lesson.id}
            source={{ uri: lesson.video_url }}
            style={styles.video}
            useNativeControls
            shouldPlay
            resizeMode={ResizeMode.CONTAIN}
            onPlaybackStatusUpdate={onStatus}
          />
        ) : null}
        {lesson?.description ? (
          <ScrollView contentContainerStyle={styles.body}>
            <Text style={styles.description}>{lesson.description}</Text>
          </ScrollView>
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm },
    close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { flex: 1, textAlign: 'center', fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.ink },
    video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000000' },
    body: { padding: Spacing.lg },
    description: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, lineHeight: 24 },
  });
}
