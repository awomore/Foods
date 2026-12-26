import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Bottom spacing that clears the system's own bottom bar.
 *
 * Android draws the app edge to edge (app.json edgeToEdgeEnabled, and every
 * Modal is forced edge to edge too), so the app paints under the navigation
 * bar: 48dp with three-button navigation, ~24dp with gestures. A fixed
 * paddingBottom (16, 24, 34…) put buttons behind that bar. On iPhone the home
 * indicator takes 34pt. These hooks size from the real inset instead.
 */

/** Tab bar content: 8 top padding + icon + label. */
const TAB_BAR_CONTENT = 60;

/**
 * Tab bar height and bottom padding. On a notched iPhone this is the 84/24 the
 * design always had (the label may sit beside the home indicator); on Android
 * the whole nav bar is cleared.
 */
export function useTabBarMetrics() {
  const { bottom } = useSafeAreaInsets();
  const paddingBottom = Platform.OS === 'ios' ? Math.max(bottom - 10, 12) : bottom + 8;
  return { height: TAB_BAR_CONTENT + paddingBottom, paddingBottom };
}

/**
 * Padding under the last thing in a bar, sheet or scroll that reaches the
 * bottom edge of the screen: `gap` of breathing room above the system bar,
 * never less than `min`.
 */
export function useBottomSpace(gap = 12, min = 20): number {
  const { bottom } = useSafeAreaInsets();
  return Math.max(min, bottom + gap);
}
