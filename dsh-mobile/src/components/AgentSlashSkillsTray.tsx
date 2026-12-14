/**
 * 输入区上方 `/` 快捷技能浮层：
 * - 输入 `/` 或点击底部技能入口时浮现，展示当前伙伴可见的启用技能；
 * - 严格对齐 Apple HIG Inset Grouped 卡片、OpticalCapsule 光学胶囊与 R27.8.4 暗夜表面层级。
 */
import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { OpticalCapsule } from './OpticalCapsule';
import {
  HIG_GROUP_RADIUS,
  HIG_INSET_MARGIN,
  HIG_ROW_COMPACT_MIN_HEIGHT,
  HIG_ROW_PADDING_H,
  HIG_SECTION_HEADER_SIZE,
  higDividerInset,
} from '../design/higLayout';
import { useTheme } from '../design/theme';
import type { AgentSkill } from '../core/agent';
import { filterSkillsByQuery } from '../core/agentSkills';

export function AgentSlashSkillsTray({
  visible,
  query,
  skills,
  onSelectSkill,
  onOpenManage,
  onClose,
}: {
  visible: boolean;
  query: string | null;
  skills: readonly AgentSkill[];
  onSelectSkill: (skill: AgentSkill) => void;
  onOpenManage: () => void;
  onClose: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const matches = useMemo(
    () => filterSkillsByQuery(skills, query, { onlyEnabled: true }),
    [skills, query],
  );
  const visibleMatches = useMemo(() => matches.slice(0, 6), [matches]);

  if (!visible) return null;

  return (
    <View style={styles.wrap} accessibilityLabel="快捷技能面板">
      <View style={styles.card}>
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            技能{query ? ` · /${query}` : ''}
          </Text>
          <View style={styles.headerActions}>
            <Pressable
              onPress={onOpenManage}
              accessibilityRole="button"
              accessibilityLabel="管理全部技能"
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnBrand}>管理</Text>
            </Pressable>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="收起技能面板"
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnText}>收起</Text>
            </Pressable>
          </View>
        </View>

        {visibleMatches.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>没有匹配的技能</Text>
            <OpticalCapsule
              label="新建技能"
              leadingGlyph="＋"
              height={34}
              fontSize={tv.type.xs}
              hitSlop={{ top: 5, bottom: 5 }}
              onPress={onOpenManage}
              accessibilityLabel="新建技能"
              style={styles.emptyBtn}
              textStyle={styles.emptyBtnText}
              glyphStyle={styles.emptyBtnText}
            />
          </View>
        ) : (
          <ScrollView
            style={styles.listScroll}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {visibleMatches.map((skill, index) => (
              <React.Fragment key={skill.id}>
                <Pressable
                  onPress={() => onSelectSkill(skill)}
                  feedback="row"
                  accessibilityRole="button"
                  accessibilityLabel={`选择技能 ${skill.title}`}
                  style={({ pressed }: { pressed: boolean }) => [
                    styles.itemRow,
                    pressed ? { backgroundColor: tv.colors.bgCard } : null,
                  ]}
                >
                  <OpticalCapsule
                    label={`/${skill.slug}`}
                    height={26}
                    fontSize={tv.type.xs}
                    style={styles.slugCapsule}
                    textStyle={styles.slugText}
                  />
                  <View style={styles.itemMain}>
                    <Text style={styles.itemTitle} numberOfLines={1}>
                      {skill.name ?? skill.title}
                    </Text>
                    {skill.description ? (
                      <Text style={styles.itemDesc} numberOfLines={1}>
                        {skill.description}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                {index < visibleMatches.length - 1 ? <View style={styles.rowDivider} /> : null}
              </React.Fragment>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const SLUG_CAPSULE_MIN_WIDTH = 74;

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: {
      paddingHorizontal: HIG_INSET_MARGIN,
      marginBottom: tv.space.xs,
    },
    card: {
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    header: {
      minHeight: 40,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    headerTitle: {
      flex: 1,
      color: C.textTertiary,
      fontSize: HIG_SECTION_HEADER_SIZE,
      fontWeight: '500',
      letterSpacing: 0.2,
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    headerBtn: {
      minHeight: 32,
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    headerBtnBrand: {
      color: C.brand,
      fontSize: tv.type.sm,
      fontWeight: '600',
    },
    headerBtnText: {
      color: C.textTertiary,
      fontSize: tv.type.sm,
    },
    listScroll: {
      maxHeight: 240,
    },
    itemRow: {
      minHeight: HIG_ROW_COMPACT_MIN_HEIGHT + 6,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 10,
    },
    rowDivider: {
      marginLeft: higDividerInset({
        paddingLeft: HIG_ROW_PADDING_H,
        leadingWidth: SLUG_CAPSULE_MIN_WIDTH,
        gap: 10,
      }),
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    slugCapsule: {
      minWidth: SLUG_CAPSULE_MIN_WIDTH,
      backgroundColor: C.brandWash,
    },
    slugText: {
      color: C.brand,
      fontWeight: '600',
    },
    itemMain: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    itemTitle: {
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: '600',
    },
    itemDesc: {
      color: C.textSecondary,
      fontSize: tv.type.xs + 1,
    },
    emptyBox: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 12,
      gap: 12,
    },
    emptyText: {
      flex: 1,
      color: C.textSecondary,
      fontSize: tv.type.sm,
    },
    emptyBtn: {
      backgroundColor: C.brandWash,
    },
    emptyBtnText: {
      color: C.brand,
      fontWeight: '600',
    },
  });
}
