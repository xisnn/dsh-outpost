/**
 * Rurea × CDS 输入区上方 `/` 快捷技能浮层（B1）：
 * - 输入 `/` 或点击底部 Chin 胶囊时浮现，展示匹配的离线手机技能与工具标签；
 * - 零独立边框重叠：遵循 CDS 单线围框 + 品牌陶土 `/slug` 胶囊 + 一键直达管理入口。
 */
import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import type { AgentSkill } from '../core/agent';
import { SKILL_CATEGORY_LABELS, filterSkillsByQuery } from '../core/agentSkills';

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

  if (!visible) return null;

  return (
    <View style={styles.wrap} accessibilityLabel="快捷技能面板">
      <View style={styles.card}>
        <View style={styles.header}>
          <Text style={styles.headerTitle}>
            快捷技能 {query ? `· /${query}` : '· 输入 / 检索'}
          </Text>
          <View style={styles.headerActions}>
            <Pressable
              onPress={onOpenManage}
              accessibilityRole="button"
              accessibilityLabel="管理全部技能"
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnBrand}>管理 / 新建</Text>
            </Pressable>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="收起技能面板"
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnText}>收起</Text>
            </Pressable>
          </View>
        </View>

        {matches.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>没有匹配的启用技能，可在工作台创建自定义技能。</Text>
            <Pressable
              onPress={onOpenManage}
              accessibilityRole="button"
              accessibilityLabel="新建技能"
              style={styles.emptyBtn}
            >
              <Text style={styles.emptyBtnText}>＋ 新建技能</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            style={styles.listScroll}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {matches.slice(0, 6).map((skill) => (
              <Pressable
                key={skill.id}
                onPress={() => onSelectSkill(skill)}
                accessibilityRole="button"
                accessibilityLabel={`选择技能 ${skill.title}`}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.itemRow,
                  pressed ? { backgroundColor: tv.colors.bgCard } : null,
                ]}
              >
                <View style={styles.slugPill}>
                  <Text style={styles.slugText}>/{skill.slug}</Text>
                </View>
                <View style={styles.itemMain}>
                  <View style={styles.itemTitleLine}>
                    <Text style={styles.itemTitle} numberOfLines={1}>
                      {skill.title}
                    </Text>
                    <Text style={styles.catLabel}>
                      {SKILL_CATEGORY_LABELS[skill.category] ?? '自定义'}
                    </Text>
                  </View>
                  {skill.description ? (
                    <Text style={styles.itemDesc} numberOfLines={1}>
                      {skill.description}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: {
      paddingHorizontal: tv.layout.screenPadding,
      marginBottom: tv.space.xs,
    },
    card: {
      borderRadius: tv.radius.md,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.space.md,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
      backgroundColor: C.surfaceElevated,
    },
    headerTitle: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    headerBtn: {
      minHeight: 28,
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    headerBtnBrand: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    headerBtnText: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
    },
    listScroll: {
      maxHeight: 210,
    },
    itemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: tv.space.md,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    slugPill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
    },
    slugText: {
      color: C.brand,
      fontSize: tv.type.micro + 1,
      fontWeight: '700',
    },
    itemMain: {
      flex: 1,
      minWidth: 0,
    },
    itemTitleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    itemTitle: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
    },
    catLabel: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
    },
    itemDesc: {
      color: C.textSecondary,
      fontSize: tv.type.micro + 0.5,
      marginTop: 2,
    },
    emptyBox: {
      padding: tv.space.md,
      alignItems: 'flex-start',
      gap: 8,
    },
    emptyText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
    },
    emptyBtn: {
      minHeight: 32,
      paddingHorizontal: 12,
      borderRadius: tv.radius.sm,
      backgroundColor: C.brandWash,
      justifyContent: 'center',
    },
    emptyBtnText: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
  });
}
