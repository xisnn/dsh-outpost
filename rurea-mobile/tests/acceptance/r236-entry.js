// Isolated verification entry. Buttons issue ordinary client requests. Approval
// decisions, schedule execution and thread rendering use the production app.
import 'react-native-gesture-handler';
import React, {useEffect, useState} from 'react';
import {AppRegistry, Button, Text, View} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient as agent} from '../../src/core/agent';

async function enterProject(name) {
  const state = await agent.sessions();
  const target = state.sessions.find(s => s.title === '验收项目 ' + name);
  const selected = target ? await agent.switchSession(target.id) : await agent.createSession('验收项目 ' + name);
  if (!(await agent.getMemoryBudget()).project) await agent.bindMemoryProject(selected.activeSessionId, name);
}
async function initialize() {
  if (await AsyncStorage.getItem('r236Setup')) return;
  await agent.saveModelSettings('OPENAI_COMPAT', 'http://127.0.0.1:29236/v1', 'r236', 'fixture');
  await agent.setApprovalMode('strict');
  await enterProject('A');
  await agent.writeWorkspaceFile('周报.md', '# 周报\n截止日：周四\n负责人：小林\n');
  await agent.saveMemoryEntry(null, '通用标记', 'GLOBAL_R236', 'fact', false, true, 'global');
  await agent.saveMemoryEntry(null, '项目标记', 'ONLY_A_R236', 'project', false, true, 'project', 'A');
  await AsyncStorage.setItem('r236Setup', '1');
}
function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { initialize().then(() => setReady(true)).catch(e => setError(String(e))); }, []);
  function run(label, fn) { return <Button key={label} title={label} onPress={() => {setError('');fn().catch(e => setError(String(e)));}} />; }
  return <View style={{flex:1, paddingTop:24}}>
    {ready && <View style={{flexDirection:'row',flexWrap:'wrap'}}>
      {run('改周报', () => agent.startCloud('R236-Diff'))}
      {run('SOUL', () => agent.startCloud('R236-Soul'))}
      {run('例行', () => agent.updateScheduledTask('create', {kind:'task',title:'例行核查',goal:'R236-Scheduled',schedule:{type:'once',at:Date.now()+12000}}))}
      {['A','B'].map(name => run('项目'+name, async () => { await enterProject(name); await agent.startCloud('R236-Memory-'+name); }))}
    </View>}
    {!!error && <Text>{error}</Text>}
    {ready && <RureaApp />}
  </View>;
}
AppRegistry.registerComponent('DshPocket', () => App);
