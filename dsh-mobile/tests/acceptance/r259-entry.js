// Isolated R25.9 APK: configure the loopback model, then mount the production Rurea UI.
import 'react-native-gesture-handler';
import React, { useEffect, useState } from 'react';
import { AppRegistry, Text } from 'react-native';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import { agentClient } from '../../src/core/agent';

function AcceptanceApp() {
  const [status, setStatus] = useState('准备回环模型…');
  useEffect(() => {
    agentClient
      .getModelSettings()
      .then(async (cfg) => {
        if (!cfg.hasKey) {
          await agentClient.saveModelSettings(
            'OPENAI_COMPAT',
            'http://127.0.0.1:29582/v1',
            'sandbox-fixture',
            'fixture',
          );
        }
        setStatus('');
      })
      .catch((e) => setStatus(String(e)));
  }, []);
  return status ? <Text>{status}</Text> : <RureaApp />;
}
AppRegistry.registerComponent('DshPocket', () => AcceptanceApp);
