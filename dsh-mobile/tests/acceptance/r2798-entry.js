/**
 * R27.9.8 本机系统助手 MCP 隔离验收入口。
 *
 * 只做一件事：把 App 正常拉起来，让验收走**产品自己的**设置页与运行时，
 * 不预置任何合成结果。系统助手相关的开关、探测状态与调用日志全部由
 * `SystemAssistantBridge` 真实回执驱动。
 */
import 'react-native-gesture-handler';
import React from 'react';
import {AppRegistry} from 'react-native';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';

function SystemAssistantAcceptance() {
  return <RureaApp />;
}

AppRegistry.registerComponent('DshPocket', () => SystemAssistantAcceptance);
