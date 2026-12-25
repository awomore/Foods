/**
 * SpinTabIcon: the centre button of the customer tab bar, drawn as a lazy
 * Susan. A real dish from today's menus sits on a plate that turns slowly and
 * fades to the next dish every few seconds; around it the dotted ring from the
 * FOODS logo turns the other way. With no dishes loaded it shows the logo's
 * serif F instead. Respects Reduce Motion (everything holds still).
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Animated, Easing, AccessibilityInfo } from 'react-native';
import { Image } from 'expo-image';
import { cooksApi } from '../../api/cooks';
import { dishPhoto } from '../../utils/cloudinary';
import { useColors } from '../../context/ThemeContext';
import { Fonts } from '../../constants/theme';

const SIZE = 56;          // outer disc
const PLATE = 38;         // dish window
const RING_R = 23.5;      // radius the ring dots sit on
const DOTS = 18;
const SWAP_MS = 3600;     // time on each dish

// One fetch for the app's lifetime: the same dishes the Spin screen picks from.
let photoCache: string[] | null = null;
let photoRequest: Promise<string[]> | null = null;
function loadDishPhotos(): Promise<string[]> {
  if (photoCache) return Promise.resolve(photoCache);
  photoRequest ??= cooksApi.list({ limit: 20 })
    .then(({ cooks }) => {
      const urls = cooks.flatMap(c => (c.today_items ?? [])
        .filter(d => d.is_active && d.slots_claimed < d.total_slots)
        .map(d => d.photos?.[0])
        .filter((u): u is string => !!u));
      photoCache = Array.from(new Set(urls)).slice(0, 8).map(u => dishPhoto(u, 120) ?? u);
      return photoCache;
    })
    .catch(() => { photoRequest = null; return []; });
  return photoRequest;
}

export default function SpinTabIcon({ focused }: { focused: boolean }) {
  const C = useColors();
  const [photos, setPhotos] = useState<string[]>(photoCache ?? []);
  const [idx, setIdx] = useState(0);
  const [still, setStill] = useState(false);

  const plateTurn = useRef(new Animated.Value(0)).current;
  const ringTurn = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const lift = useRef(new Animated.Value(focused ? 1 : 0)).current;

  useEffect(() => { loadDishPhotos().then(setPhotos); }, []);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setStill).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    return () => sub.remove();
  }, []);

  // The plate and the ring turn in opposite directions, never quite in step.
  useEffect(() => {
    if (still) return;
    const loop = (v: Animated.Value, ms: number) => Animated.loop(
      Animated.timing(v, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: true }),
    );
    const a = loop(plateTurn, 24000);
    const b = loop(ringTurn, 36000);
    a.start(); b.start();
    return () => { a.stop(); b.stop(); };
  }, [still, plateTurn, ringTurn]);

  // Next dish: fade out, swap, fade in.
  useEffect(() => {
    if (photos.length < 2 || still) return;
    const id = setInterval(() => {
      Animated.timing(fade, { toValue: 0, duration: 260, useNativeDriver: true }).start(() => {
        setIdx(i => (i + 1) % photos.length);
        Animated.timing(fade, { toValue: 1, duration: 320, useNativeDriver: true }).start();
      });
    }, SWAP_MS);
    return () => clearInterval(id);
  }, [photos.length, still, fade]);

  useEffect(() => {
    Animated.spring(lift, { toValue: focused ? 1 : 0, useNativeDriver: true, friction: 6 }).start();
  }, [focused, lift]);

  const plateRotate = plateTurn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const ringRotate = ringTurn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-360deg'] });
  const scale = lift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] });
  const photo = photos[idx];

  return (
    <Animated.View style={[styles.disc, { backgroundColor: C.ink, shadowColor: C.ink, transform: [{ scale }] }]}>
      {/* The logo's dotted ring, with its one larger accent dot. */}
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate: ringRotate }] }]} pointerEvents="none">
        {Array.from({ length: DOTS }, (_, i) => {
          const a = (i / DOTS) * Math.PI * 2;
          const accent = i === 0;
          const d = accent ? 4.5 : 2;
          return (
            <View
              key={i}
              style={{
                position: 'absolute',
                width: d, height: d, borderRadius: d / 2,
                backgroundColor: C.ember,
                opacity: accent ? 1 : 0.75,
                left: SIZE / 2 + RING_R * Math.cos(a) - d / 2,
                top: SIZE / 2 + RING_R * Math.sin(a) - d / 2,
              }}
            />
          );
        })}
      </Animated.View>

      {photo ? (
        <Animated.View style={[styles.plate, { borderColor: C.canvas, opacity: fade, transform: [{ rotate: plateRotate }] }]}>
          <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} />
        </Animated.View>
      ) : (
        <Text style={[styles.mark, { color: C.canvas }]}>F</Text>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  disc: {
    width: SIZE, height: SIZE, borderRadius: SIZE / 2,
    alignItems: 'center', justifyContent: 'center',
    marginTop: -14,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 8,
  },
  plate: {
    width: PLATE, height: PLATE, borderRadius: PLATE / 2,
    overflow: 'hidden',
    borderWidth: 1.5,
  },
  mark: { fontFamily: Fonts.serif, fontSize: 26, lineHeight: 30, marginTop: 2 },
});
