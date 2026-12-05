import 'react-native-gesture-handler';
import React, {useEffect, useState} from 'react';
import {AppRegistry, NativeModules, Text} from 'react-native';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient} from '../../src/core/agent';

function VoiceAcceptance() {
  const [status, setStatus] = useState('正在准备回环通话');
  useEffect(() => { (async () => {
    const api = NativeModules.RureaSpeechSettings;
    const profiles = JSON.parse(await api.snapshot()).profiles;
    if (!profiles.some(p => p.id === 'loopback')) {
      const endpoint = 'ws://127.0.0.1:29373/voice';
      for (const [id, name, credential] of [['loopback', '回环实时通话', 'local-test'], ['missing', '未填写密钥', '']]) {
        await api.save(JSON.stringify({id, name, mode: 'realtime', realtime: endpoint, realtimeModel: 'loopback-pcm', voice: 'alloy'}), credential, '');
      }
      await api.select('loopback', true);
      await agentClient.saveModelSettings('OPENAI_COMPAT', 'http://127.0.0.1:29373/v1', 'voice-fixture', 'fixture');
    }
    setStatus('');
  })().catch(() => setStatus('回环设置未完成')); }, []);
  return status ? <Text>{status}</Text> : <RureaApp />;
}
AppRegistry.registerComponent('DshPocket', () => VoiceAcceptance);
