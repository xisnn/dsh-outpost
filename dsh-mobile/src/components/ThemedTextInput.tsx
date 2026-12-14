import React, { forwardRef } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { useTheme } from '../design/theme';

export type ThemedTextInput = TextInput;
export const ThemedTextInput = forwardRef<TextInput, TextInputProps>(function ThemedTextInput(props, ref) {
  const { colors } = useTheme();
  return <TextInput ref={ref} selectionColor={colors.brand + '55'} cursorColor={colors.brand}
    selectionHandleColor={colors.brand} {...props} />;
});
