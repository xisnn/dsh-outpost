import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {agentClient, type PackMode, type ToolPack} from '../core/agent';
import {useTheme} from '../design/theme';
import {SlideSegmented} from './SlideSegmented';

const options: Array<{value: PackMode; label: string}> = [
  {value: 'always', label: '常驻'}, {value: 'catalog', label: '清单'}, {value: 'off', label: '关闭'},
];

export function ToolPackPanel() {
  const tv = useTheme();
  const [packs, setPacks] = useState<ToolPack[]>([]);
  const [error, setError] = useState('');
  const version = useRef(0);
  useEffect(() => {
    const id = ++version.current;
    agentClient.toolPacks().then(rows => { if (id === version.current) setPacks(rows); }).catch(e => setError(String(e.message)));
    return () => { version.current++; };
  }, []);
  const change = async (id: string, mode: PackMode) => {
    const request = ++version.current;
    try {
      const rows = await agentClient.setToolPack(id, mode);
      if (request === version.current) { setPacks(rows); setError(''); }
    } catch (e) { setError(String((e as Error).message)); }
  };
  return <View style={{padding: tv.layout.screenPadding, gap: tv.space.md}}>
    <Text style={{color: tv.colors.textSecondary, lineHeight: 22}}>常驻包随每轮对话加载。清单包由助手按当前对话需要装卸。关闭后立即禁止调用。</Text>
    {error ? <Text accessibilityRole="alert" style={{color: tv.colors.danger}}>{error}</Text> : null}
    {packs.map(pack => <View key={pack.id} style={{padding: tv.space.md, gap: tv.space.sm, backgroundColor: tv.colors.surfaceElevated, borderRadius: tv.radius.md}}>
      <Text style={{color: tv.colors.text, fontWeight: '600'}}>{pack.label}</Text>
      <SlideSegmented options={options} value={pack.mode} accessibilityLabel={pack.label} onChange={mode => void change(pack.id, mode)} />
    </View>)}
  </View>;
}
