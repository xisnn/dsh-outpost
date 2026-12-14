import React, {useMemo} from 'react';
import {ScrollView, StyleSheet, Text, useWindowDimensions, View} from 'react-native';
import {useTheme} from '../design/theme';
import type {DocxBlock} from '../core/docx';
import {WORKSPACE_PREVIEW_ROWS, WORKSPACE_PREVIEW_COLUMNS, type PreviewSheet} from '../core/documentPreview';
import {MotionPressable as Pressable} from './MotionPressable';

export function DocxBlocksView({ blocks }: { blocks: DocxBlock[] }) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  if (blocks.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={styles.hint}>这个文档里没有可显示的文本</Text>
      </View>
    );
  }

  return (
    <View style={{ paddingHorizontal: tv.layout.screenPadding }}>
      {blocks.map((b, i) => {
        if (b.kind === 'heading') {
          const size =
            b.level === 1 ? tv.type.xl : b.level === 2 ? tv.type.lg : tv.type.base;
          return (
            <Text key={i} style={[styles.heading, { fontSize: size }]}>
              {b.text}
            </Text>
          );
        }
        if (b.kind === 'list') {
          return (
            <View key={i} style={{ marginVertical: 6 }}>
              {b.items.map((it, j) => (
                <View key={j} style={styles.listRow}>
                  <Text style={styles.bullet}>•</Text>
                  <Text style={styles.para}>{it}</Text>
                </View>
              ))}
            </View>
          );
        }
        if (b.kind === 'table') {
          return (
            <View key={i} style={styles.table}>
              {b.rows.map((r, ri) => (
                <View key={ri} style={[styles.tr, ri === 0 ? styles.thead : null]}>
                  {r.map((c, ci) => (
                    <Text
                      key={ci}
                      style={[styles.td, ri === 0 ? styles.th : null]}
                      numberOfLines={4}
                    >
                      {c}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          );
        }
        return (
          <Text key={i} style={styles.para}>
            {b.text}
          </Text>
        );
      })}
    </View>
  );
}

export function SheetView({
  sheets,
  index,
  onIndex,
  bottomInset,
}: {
  sheets: PreviewSheet[];
  index: number;
  onIndex: (i: number) => void;
  bottomInset: number;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const sheet = sheets[index];
  const {width} = useWindowDimensions();

  // 列宽：按列数均分，最少 90 保证能看清
  const colW = Math.max(90, Math.floor(width / Math.max(sheet?.rows[0]?.length ?? 0, 1)));

  return (
    <View style={{ flex: 1 }}>
      {/* sheet 切换 */}
      {sheets.length > 1 ? (
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          style={styles.sheetTabs}
          contentContainerStyle={{ paddingHorizontal: tv.layout.screenPadding, gap: 8 }}
        >
          {sheets.map((s, i) => (
            <Pressable
              key={s.name}
              onPress={() => onIndex(i)}
              accessibilityRole="tab"
              accessibilityState={{ selected: i === index }}
              style={[styles.sheetTab, i === index ? styles.sheetTabOn : null]}
            >
              <Text
                style={[
                  styles.sheetTabText,
                  i === index ? styles.sheetTabTextOn : null,
                ]}
                numberOfLines={1}
              >
                {s.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {sheet?.truncated ? (
        <Text style={styles.hint}>
          最多预览 {WORKSPACE_PREVIEW_ROWS} 行、{WORKSPACE_PREVIEW_COLUMNS} 列。可用其他应用查看完整工作表。
        </Text>
      ) : null}
      {!sheet || sheet.rows.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.hint}>这个表格是空的</Text>
        </View>
      ) : (
        <ScrollView
          horizontal
          nestedScrollEnabled
          style={styles.sheetScroll}
          showsHorizontalScrollIndicator
        >
          <ScrollView
            nestedScrollEnabled
            style={styles.sheetScroll}
            showsVerticalScrollIndicator
            contentContainerStyle={{ paddingBottom: bottomInset + 24 }}
          >
            <View>
              {sheet.rows.map((r, ri) => (
                <View key={ri} style={[styles.tr, ri === 0 ? styles.thead : null]}>
                  {(r.length ? r : ['']).map((c, ci) => (
                    <Text
                      key={ci}
                      style={[styles.td, ri === 0 ? styles.th : null, { width: colW }]}
                      numberOfLines={6}
                    >
                      {c === '' ? ' ' : String(c)}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>
        </ScrollView>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    hint: { color: C.textTertiary, fontSize: tv.type.sm, marginTop: 10, textAlign: 'center' },
    heading: {
      color: C.text,
      fontWeight: tv.weight.semibold,
      marginTop: tv.space.md,
      marginBottom: tv.space.xs,
    },
    para: {
      color: C.text,
      fontSize: tv.type.base,
      lineHeight: tv.type.base * 1.55,
      marginVertical: 3,
    },
    listRow: { flexDirection: 'row', marginVertical: 2 },
    bullet: {
      color: C.textSecondary,
      fontSize: tv.type.base,
      lineHeight: tv.type.base * 1.55,
      width: 18,
    },
    table: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      borderRadius: tv.radius.sm,
      overflow: 'hidden',
      marginVertical: tv.space.sm,
    },
    tr: { flexDirection: 'row' },
    thead: { backgroundColor: C.bgCard },
    th: { fontWeight: tv.weight.semibold },
    td: {
      color: C.text,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.45,
      paddingHorizontal: 6,
      paddingVertical: 5,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    sheetTabs: { flexGrow: 0, paddingVertical: 8 },
    sheetScroll: { flex: 1 },
    sheetTab: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: tv.radius.sm,
      backgroundColor: C.bgCard,
      maxWidth: 160,
    },
    sheetTabOn: { backgroundColor: C.accent },
    sheetTabText: { color: C.textSecondary, fontSize: tv.type.xs },
    sheetTabTextOn: { color: C.bg },
  });
}
