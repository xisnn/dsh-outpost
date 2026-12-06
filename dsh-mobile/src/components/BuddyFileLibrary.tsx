import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {agentClient, type AgentDeliverable, type AgentSessionSummary} from '../core/agent';
import {useTheme} from '../design/theme';
import {OpticalCapsule} from './OpticalCapsule';
import {AgentDeliverableCard} from './AgentDeliverableCard';

export function BuddyFileLibrary({onOwner}: {onOwner: (owner: string) => void}) {
  const {colors} = useTheme(); const [owners,setOwners] = useState<AgentSessionSummary[]>([]);
  const [owner,setOwner] = useState<string>(); const [files,setFiles] = useState<AgentDeliverable[]>([]); const [error,setError] = useState('');
  useEffect(() => { let active = true; agentClient.sessions().then(s => {if (active) {setOwners(s.sessions.filter(x => x.buddyId === x.id)); const selected = s.sessions.find(x => x.id === s.activeSessionId)?.buddyId ?? 'public'; setOwner(selected); onOwner(selected);}}).catch(e => {if (active) setError(String(e.message));}); return () => {active = false;}; }, [onOwner]);
  useEffect(() => {let active = true; setFiles([]); if (owner) agentClient.scopedOutputs(owner).then(rows => {if(active) {setFiles(rows); setError('');}}).catch(e => {if (active) setError(String(e.message));}); return () => {active = false;};}, [owner]);
  return <View style={{gap:8}}><Text accessibilityRole="header" style={{color:colors.text,fontWeight:'700'}}>产出文件库</Text>
    <View style={{flexDirection:'row', flexWrap:'wrap',gap:8}}>{[{id:'public',title:'公共文件库'},...owners].map(o => {
      const selected = owner === o.id;
      return <OpticalCapsule
        key={o.id}
        height={36}
        kind={selected ? 'leading-icon' : 'text-only'}
        leadingGlyph={selected ? '✓' : undefined}
        label={o.title}
        fontSize={12.5}
        accessibilityRole="button"
        accessibilityState={{selected}}
        onPress={() => {if (owner !== o.id) {setFiles([]); setOwner(o.id); onOwner(o.id);}}}
        style={{
          backgroundColor: selected ? colors.brandWash : colors.fillControl,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: selected ? colors.brand : colors.border,
        }}
        textStyle={{color: selected ? colors.brand : colors.text, fontWeight: '600'}}
        glyphStyle={{color: colors.brand}}
      />;
    })}</View>
    {files.map(f => <AgentDeliverableCard key={f.relativePath} deliverable={f}/>)}{!files.length && <Text style={{color:colors.textSecondary}}>{error || '这个文件库还没有产出。'}</Text>}
  </View>;
}
