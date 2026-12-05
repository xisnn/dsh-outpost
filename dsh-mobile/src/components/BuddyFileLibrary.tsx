import React, {useEffect, useState} from 'react';
import {Text, View} from 'react-native';
import {agentClient, type AgentDeliverable, type AgentSessionSummary} from '../core/agent';
import {useTheme} from '../design/theme';
import {MotionPressable} from './MotionPressable';
import {AgentDeliverableCard} from './AgentDeliverableCard';

export function BuddyFileLibrary({onOwner}: {onOwner: (owner: string) => void}) {
  const {colors} = useTheme(); const [owners,setOwners] = useState<AgentSessionSummary[]>([]);
  const [owner,setOwner] = useState<string>(); const [files,setFiles] = useState<AgentDeliverable[]>([]); const [error,setError] = useState('');
  useEffect(() => { let active = true; agentClient.sessions().then(s => {if (active) {setOwners(s.sessions.filter(x => x.buddyId === x.id)); const selected = s.sessions.find(x => x.id === s.activeSessionId)?.buddyId ?? 'public'; setOwner(selected); onOwner(selected);}}).catch(e => {if (active) setError(String(e.message));}); return () => {active = false;}; }, [onOwner]);
  useEffect(() => {let active = true; setFiles([]); if (owner) agentClient.scopedOutputs(owner).then(rows => {if(active) {setFiles(rows); setError('');}}).catch(e => {if (active) setError(String(e.message));}); return () => {active = false;};}, [owner]);
  return <View style={{gap:8}}><Text accessibilityRole="header" style={{color:colors.text,fontWeight:'700'}}>产出文件库</Text>
    <View style={{flexDirection:'row', flexWrap:'wrap',gap:6}}>{[{id:'public',title:'公共文件库'},...owners].map(o => <MotionPressable accessibilityRole="button" accessibilityState={{selected:owner === o.id}} key={o.id} onPress={() => {if (owner !== o.id) {setFiles([]); setOwner(o.id); onOwner(o.id);}}} style={{padding:10,borderRadius:12,backgroundColor:owner === o.id ? colors.brandWash : colors.fillControl}}><Text style={{color:colors.text}}>{o.title}</Text></MotionPressable>)}</View>
    {files.map(f => <AgentDeliverableCard key={f.relativePath} deliverable={f}/>)}{!files.length && <Text style={{color:colors.textSecondary}}>{error || '这个文件库还没有产出。'}</Text>}
  </View>;
}
