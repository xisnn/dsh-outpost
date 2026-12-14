// Isolated acceptance build. The production composer still owns the data notice.
import 'react-native-gesture-handler';
import React, {useEffect, useState} from 'react';
import {AppRegistry, NativeModules, Text} from 'react-native';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient} from '../../src/core/agent';

function AcceptanceApp() {
  const [status, setStatus] = useState('准备回环模型…');
  useEffect(() => {
    async function configure() {
      await agentClient.saveModelSettings('OPENAI_COMPAT', 'http://127.0.0.1:29239/v1', 'r239-fixture', 'fixture');
      await NativeModules.OutpostAgent.setFloatingCapsule(true);
      setStatus('');
    }
    configure().catch(error => setStatus(String(error)));
  }, []);
  return status ? <Text>{status}</Text> : <RureaApp />;
}
AppRegistry.registerComponent('DshPocket', () => AcceptanceApp);
