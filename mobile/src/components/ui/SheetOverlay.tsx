import React from 'react';
import { KeyboardAvoidingView, View, type StyleProp, type ViewStyle } from 'react-native';
import { useBottomSpace } from '../../hooks/useBottomSpace';

/**
 * The dimmed backdrop a hand-built bottom sheet sits in (flex: 1,
 * justifyContent: 'flex-end'). It fixes the two ways those sheets overlapped:
 *
 * - Keyboard: a plain View let the keyboard cover a sheet's text field and its
 *   Save button. This lifts the sheet above it ('padding' on both platforms:
 *   Android draws edge to edge, so the window no longer resizes for it).
 * - System bar: every Modal on Android is edge to edge, so a sheet's last
 *   button sat behind the 48dp navigation bar, and close to the iPhone home
 *   indicator. Below the sheet goes a skirt in the sheet's colour, as tall as
 *   the inset needs beyond the sheet's own bottom padding.
 *
 * Pass the sheet's background colour and its own paddingBottom.
 */
export default function SheetOverlay({
  style,
  sheetColor,
  sheetPadding = 24,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  sheetColor: string;
  sheetPadding?: number;
  children: React.ReactNode;
}) {
  const needed = useBottomSpace(12, 0);
  const skirt = Math.max(0, needed - sheetPadding);
  return (
    <KeyboardAvoidingView behavior="padding" style={style}>
      {children}
      {skirt > 0 && <View style={{ height: skirt, backgroundColor: sheetColor }} />}
    </KeyboardAvoidingView>
  );
}
