import { ThemedTextInput as TextInput } from './ThemedTextInput';
import React from 'react';
import { Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { type AgentMemoryKind } from '../core/agent';
import { MEMORY_KIND_LABELS, MEMORY_KINDS } from '../core/agentPersistence';
import { type AgentButlerStyles } from './AgentButlerStyles';

export type AgentMemoryDraft = {
  key: string;
  value: string;
  kind: AgentMemoryKind;
  pinned: boolean;
};

export function AgentMemoryDraftCard({
  draft,
  styles,
  textFaint,
  saving,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: AgentMemoryDraft;
  styles: AgentButlerStyles;
  textFaint: string;
  saving: boolean;
  onChange: (next: Partial<AgentMemoryDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={[styles.systemCard, styles.setupCard]}>
      <Text style={styles.systemTitle}>显式存为本机记忆</Text>
      <Text style={styles.systemHint}>只在你确认保存后写入本机记忆；不会自动提取对话。</Text>
      <View style={styles.draftKindRow}>
        {MEMORY_KINDS.map((option) => {
          const selected = draft.kind === option;
          return (
            <Pressable
              key={option}
              onPress={() => onChange({ kind: option })}
              style={[styles.draftChip, selected ? styles.draftChipActive : null]}
            >
              <Text style={[styles.draftChipText, selected ? styles.draftChipTextActive : null]}>
                {MEMORY_KIND_LABELS[option]}
              </Text>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => onChange({ pinned: !draft.pinned })}
          style={[styles.draftChip, draft.pinned ? styles.draftChipActive : null]}
        >
          <Text style={[styles.draftChipText, draft.pinned ? styles.draftChipTextActive : null]}>
            {draft.pinned ? '★ 置顶' : '☆ 置顶'}
          </Text>
        </Pressable>
      </View>
      <TextInput
        style={styles.draftInput}
        value={draft.key}
        onChangeText={(key) => onChange({ key })}
        placeholder="记忆名称"
        placeholderTextColor={textFaint}
        maxLength={80}
        accessibilityLabel="快捷存记忆名称"
      />
      <TextInput
        style={[styles.draftInput, styles.draftValueInput]}
        value={draft.value}
        onChangeText={(value) => onChange({ value })}
        placeholder="记忆内容"
        placeholderTextColor={textFaint}
        maxLength={2000}
        multiline
        accessibilityLabel="快捷存记忆内容"
      />
      <View style={[styles.actions, { justifyContent: 'flex-end' }]}>
        <Pressable
          onPress={onCancel}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel="取消存为记忆"
          style={styles.secondaryBtn}
        >
          <Text style={styles.secondaryText}>取消</Text>
        </Pressable>
        <Pressable
          onPress={onSubmit}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel="确认保存到记忆"
          style={[styles.brandBtn, saving ? styles.muted : null]}
        >
          <Text style={styles.brandBtnText}>{saving ? '保存中…' : '保存到记忆'}</Text>
        </Pressable>
      </View>
    </View>
  );
}
