import 'react-native-gesture-handler';
import React, {useEffect, useState} from 'react';
import {AppRegistry, Text} from 'react-native';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient} from '../../src/core/agent';

function VoiceAcceptance() {
  const [status, setStatus] = useState('准备回环模型…');
  useEffect(() => { agentClient.saveModelSettings('OPENAI_COMPAT', 'http://127.0.0.1:29310/v1', 'voice-fixture', 'fixture')
    .then(() => setStatus('')).catch(error => setStatus(String(error))); }, []);
  return status ? <Text>{status}</Text> : <RureaApp />;
}
AppRegistry.registerComponent('DshPocket', () => VoiceAcceptance);
