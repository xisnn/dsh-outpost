import React, {useEffect, useState} from 'react';
import {ScrollView, Text, View} from 'react-native';
import {agentClient, type ChatHit} from '../core/agent';
import {useTheme} from '../design/theme';
import {MotionPressable as Pressable} from './MotionPressable';
import {ThemedTextInput} from './ThemedTextInput';

export function ChatSearch({onHit}: {onHit: (hit: ChatHit) => void}) {
  const tv = useTheme();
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
      agentClient.searchChat(query.trim()).then(rows => {
        if (current) { setHits(rows); setStatus(rows.length ? '' : '没有找到相关消息'); }
      }).catch(() => { if (current) setStatus('搜索暂不可用'); });
    }, 150);
    return () => { current = false; clearTimeout(timer); };
  }, [open, query]);
  return <View style={{marginHorizontal: tv.space.md, marginVertical: 4}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={() => setOpen(!open)} style={{paddingVertical: 8}}>
      <Text style={{color: tv.colors.text, fontWeight: '600'}}>搜索聊天</Text>
    </Pressable>
    {open && <>
      <ThemedTextInput autoFocus value={query} onChangeText={setQuery} maxLength={160} placeholder="搜索原话、文件名或卡片" accessibilityLabel="聊天搜索词" style={{color: tv.colors.text, padding: 10, backgroundColor: tv.colors.fillControl, borderRadius: tv.radius.sm}} />
      {status ? <Text style={{color: tv.colors.textSecondary, marginVertical: 6}}>{status}</Text> : null}
      <ScrollView keyboardShouldPersistTaps="handled" style={{maxHeight: 200}}>{hits.map(hit => <Pressable key={hit.sessionId + hit.anchor} accessibilityRole="button" onPress={() => onHit(hit)} style={{paddingVertical: 8}}>
        <Text numberOfLines={1} style={{color: tv.colors.brand, fontWeight: '600'}}>{hit.title}</Text>
        <Text numberOfLines={2} style={{color: tv.colors.text}}>{hit.snippet}</Text>
      </Pressable>)}</ScrollView>
    </>}
  </View>;
}
