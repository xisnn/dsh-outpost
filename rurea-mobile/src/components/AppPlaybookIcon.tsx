import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { agentClient } from '../core/agent';
import { useTheme } from '../design/theme';

export function AppPlaybookIcon({ packageName, label }: { packageName: string; label: string }) {
  const { colors } = useTheme();
  const [icon, setIcon] = useState<{ packageName: string; uri: string } | null>(null);
  useEffect(() => {
    let current = true;
    void agentClient.getAppPlaybookIcon(packageName).then((uri) => {
      if (current) setIcon(uri ? { packageName, uri } : null);
    }, () => { if (current) setIcon(null); });
    return () => { current = false; };
  }, [packageName]);

  if (icon?.packageName === packageName) {
    return <Image testID="app-playbook-icon" source={{ uri: icon.uri }} style={styles.icon} onError={() => setIcon(null)} />;
  }
  return (
    <View testID="app-playbook-icon-fallback" style={[styles.icon, styles.fallback, { backgroundColor: colors.fillControl }]}>
      <Text style={[styles.initial, { color: colors.accentBright }]}>{Array.from(label.trim())[0] ?? '·'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  icon: { width: 44, height: 44, borderRadius: 12 },
  fallback: { alignItems: 'center', justifyContent: 'center' },
  initial: { fontSize: 19, fontWeight: '600' },
});
