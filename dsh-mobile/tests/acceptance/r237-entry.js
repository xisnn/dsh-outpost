// Isolated acceptance package. All controls below use the production bridge.
import 'react-native-gesture-handler';
import { DialogProvider } from '../../src/components/RureaDialog';
import React, {useEffect, useState} from 'react';
import {AppRegistry, Button, NativeModules, ScrollView, Text, View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient} from '../../src/core/agent';

import {ThemeProvider} from '../../src/design/theme';
import {MotionProvider, useMotionPreference} from '../../src/design/motion';
import {AgentScheduledTasksPanel} from '../../src/components/AgentScheduledTasksPanel';
import {SlideSegmented} from '../../src/components/SlideSegmented';
import {TeachRureaSheet} from '../../src/components/TeachRureaSheet';

function Panels() {
  const [value, setValue] = useState('标准');
  const [teach, setTeach] = useState(false);
  const reduced = useMotionPreference();
  const timers = React.useRef([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return <View style={{flex:1, padding:8}}>
    <Text>{reduced ? 'Reduce Motion 开' : 'Reduce Motion 关'}</Text>
    <SlideSegmented options={['轻柔','标准','清晰'].map(v => ({value:v,label:v}))} value={value} onChange={setValue} />
    <Button title="示范面板" onPress={() => setTeach(true)} />
    <Button title="示范面板 · 打开后折返" onPress={() => {
      timers.current.forEach(clearTimeout);
      setTeach(true);
      timers.current = [setTimeout(() => setTeach(false), 130), setTimeout(() => setTeach(true), 210)];
    }} />
    <ScrollView><AgentScheduledTasksPanel visible /></ScrollView>
    <TeachRureaSheet visible={teach} running={false} onClose={() => setTeach(false)} onSaved={() => setTeach(false)} />
  </View>;
}

async function prepare() {
  if (await AsyncStorage.getItem('r237Ready')) return;
  await agentClient.saveModelSettings('OPENAI_COMPAT', 'http://127.0.0.1:29236/v1', 'fixture', 'fixture');
  await agentClient.setApprovalMode('strict');
  await NativeModules.OutpostAgent.setFloatingCapsule(true);
  await agentClient.writeWorkspaceFile('周报.md', '# 周报\n截止日：周四\n负责人：小林\n');
  for (const title of ['验收甲', '验收乙', '验收丙']) {
    await agentClient.updateScheduledTask('create', {kind:'reminder', title, goal:title,
      schedule:{type:'once', at:Date.now() + 86400000}});
  }
  await AsyncStorage.setItem('r237Ready', '1');
}
function App() {
  const [panels, setPanels] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { prepare().then(() => setReady(true)).catch(e => setError(String(e))); }, []);
  return <View style={{flex:1, paddingTop:24}}>
    {ready && <View style={{flexDirection:"row"}}><Button title={panels ? "聊天" : "面板"} onPress={() => setPanels(!panels)} /><Button title="测试 · 请求周报修改" onPress={() => agentClient.startCloud('R236-Diff').catch(e => setError(String(e)))} /></View>}
    {!!error && <Text>{error}</Text>}
    {ready && (panels ? <ThemeProvider initial="warm"><MotionProvider><DialogProvider><Panels /></DialogProvider></MotionProvider></ThemeProvider> : <RureaApp />)}
  </View>;
}
AppRegistry.registerComponent('DshPocket', () => App);
