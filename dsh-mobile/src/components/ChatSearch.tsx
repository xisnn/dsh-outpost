import React, {useEffect, useMemo, useState} from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {agentClient, type ChatHit} from '../core/agent';
import {useTheme} from '../design/theme';
import {MotionPressable as Pressable} from './MotionPressable';
import {ThemedTextInput} from './ThemedTextInput';

export function ChatSearch({onHit}: {onHit: (hit: ChatHit) => void}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ChatHit[]>([]);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let current = true;
    setHits([]);
    setStatus('');
    if (!open || !query.trim()) return;
    const timer = setTimeout(() => {
      agentClient
        .searchChat(query.trim())
        .then(rows => {
          if (current) {
            setHits(rows);
            setStatus(rows.length ? '' : '没有找到相关消息');
          }
        })
        .catch(() => {
          if (current) setStatus('搜索暂不可用');
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, query]);

  return (
    <View style={styles.wrap}>
      {!open ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="搜索聊天"
          accessibilityState={{expanded: false}}
          feedback="button"
          onPress={() => setOpen(true)}
          style={styles.trigger}
        >
          <Text style={styles.triggerGlyph} accessible={false}>
            ⌕
          </Text>
          <Text style={styles.triggerText}>搜索聊天</Text>
        </Pressable>
      ) : (
        <View style={styles.openBox}>
          <View style={styles.inputRow}>
            <Text style={styles.triggerGlyph} accessible={false}>
              ⌕
            </Text>
            <ThemedTextInput
              autoFocus
              value={query}
              onChangeText={setQuery}
              maxLength={160}
              placeholder="搜索原话、文件名或卡片"
              placeholderTextColor={tv.colors.textFaint}
              accessibilityLabel="聊天搜索词"
              style={styles.input}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭聊天搜索"
              feedback="icon"
              onPress={() => {
                setQuery('');
                setHits([]);
                setStatus('');
                setOpen(false);
              }}
              style={styles.closeBtn}
            >
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>
          {status ? <Text style={styles.status}>{status}</Text> : null}
          {hits.length > 0 ? (
            <ScrollView keyboardShouldPersistTaps="handled" style={styles.results}>
              {hits.map((hit, idx) => (
                <Pressable
                  key={hit.sessionId + hit.anchor}
                  accessibilityRole="button"
                  feedback="row"
                  onPress={() => onHit(hit)}
                  style={[styles.hitRow, idx > 0 ? styles.hitSep : null]}
                >
                  <Text numberOfLines={1} style={styles.hitTitle}>
                    {hit.title}
                  </Text>
                  <Text numberOfLines={2} style={styles.hitSnippet}>
                    {hit.snippet}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
        </View>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: {marginHorizontal: tv.space.md + 2, marginBottom: tv.space.sm},
    trigger: {
      minHeight: 42,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 13,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    triggerGlyph: {color: C.textTertiary, fontSize: 15, fontWeight: '600'},
    triggerText: {color: C.textSecondary, fontSize: tv.type.xs + 0.5, fontWeight: '500'},
    openBox: {
      overflow: 'hidden',
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      paddingHorizontal: 10,
      paddingVertical: 6,
      gap: 6,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    input: {
      flex: 1,
      minHeight: 38,
      color: C.text,
      fontSize: tv.type.sm,
      paddingVertical: 6,
    },
    closeBtn: {
      minWidth: 36,
      minHeight: 36,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 18,
    },
    closeText: {color: C.textTertiary, fontSize: 13, fontWeight: '700'},
    status: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      paddingHorizontal: 4,
      paddingBottom: 4,
    },
    results: {maxHeight: 200, marginHorizontal: -10, marginBottom: -6},
    hitRow: {
      minHeight: 46,
      paddingVertical: 8,
      paddingHorizontal: 14,
      gap: 3,
    },
    hitSep: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    hitTitle: {color: C.brand, fontSize: tv.type.xs + 0.5, fontWeight: '700'},
    hitSnippet: {color: C.text, fontSize: tv.type.xs, lineHeight: 17},
  });
}
