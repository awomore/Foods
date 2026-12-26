import React, { forwardRef, useRef, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View, type ScrollViewProps } from 'react-native';

/**
 * A ScrollView for forms: the keyboard no longer covers the lower fields and
 * the Submit button.
 *
 * A plain ScrollView kept its full height when the keyboard opened, so on both
 * platforms the fields under it (and Android draws edge to edge, so its window
 * no longer resizes either) could not be scrolled into view. This shrinks the
 * scroll to the space above the keyboard; focusing a field then scrolls it
 * into view.
 *
 * KeyboardAvoidingView measures itself against its parent, which under a
 * header is short by the header's height, so the wrapper's position in the
 * window is passed in as the offset.
 */
const FormScrollView = forwardRef<ScrollView, ScrollViewProps>(function FormScrollView(props, ref) {
  const wrap = useRef<View>(null);
  const [offset, setOffset] = useState(0);
  return (
    <View
      ref={wrap}
      style={{ flex: 1 }}
      onLayout={() => wrap.current?.measureInWindow((_x, y) => { if (Number.isFinite(y)) setOffset(y); })}
    >
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={offset} style={{ flex: 1 }}>
        <ScrollView ref={ref} keyboardShouldPersistTaps="handled" {...props} />
      </KeyboardAvoidingView>
    </View>
  );
});

export default FormScrollView;
