import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {componentHarness} from './support/component-harness.mjs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const android = 'android/app/src/main/java/com/dshpocket/agent/';
const view = read(android + 'MiniAppView.kt');
test('sandbox rejects requests and navigation and exposes only the six data methods', () => {
  for (const setting of ['allowFileAccess','allowContentAccess','allowFileAccessFromFileURLs','allowUniversalAccessFromFileURLs','javaScriptCanOpenWindowsAutomatically','domStorageEnabled']) assert.ok(view.includes(setting + ' = false'));
  for (const guard of ['blockNetworkLoads = true', 'shouldInterceptRequest', 'shouldOverrideUrlLoading', "connect-src 'none'", "form-action 'none'", "frame-src 'none'", 'withPage(id, lease)']) assert.ok(view.includes(guard));
  assert.ok(view.includes('request?.isForMainFrame == true && request.method == "GET" && request.url.toString() == pageUrl && firstLoad.compareAndSet(true, false)'));
  assert.ok(view.includes('ByteArrayInputStream(document)')); assert.ok(view.includes('view.loadUrl(pageUrl)'));
  const raw = view.match(/<script>([\s\S]+?)<\/script>/)[1];
  const calls = []; const window = {}; const host = {call: json => {calls.push(JSON.parse(json)); return '{"value":true}';}};
  vm.runInNewContext(raw, {window, MiniAppHost: host, addEventListener() {}});
  const api = window.RureaMiniApp;
  assert.deepEqual(Object.keys(api), ['getData','setData','listRecords','appendRecord','deleteRecord','getTheme']);
  assert.equal(api.setData('volume',250), true); assert.deepEqual(calls, [['setData','volume',250]]);
  assert.throws(() => api.appendRecord('x'.repeat(32768))); assert.equal(calls.length, 1);
});
test('assistant cards and the tool drawer open the production runner and manager', () => {
  const screen = read('src/screens/MiniAppsScreen.tsx');
  for (const action of ['打开小工具','导入定义包','导出定义包','查看数据','清空数据','删除小工具']) assert.ok(screen.includes(action));
  for (const part of ['useDialog()',"style: 'destructive'", 'useMotionPreference()', 'minHeight: 44', "nav.push('MiniAppRunner'"]) assert.ok(screen.includes(part));
  assert.ok(read('src/components/AgentThreadMessageRow.tsx').includes('message.miniApps?.map'));
  assert.ok(read('src/screens/AgentButlerScreen.tsx').includes("nav.push('MiniApps')"));
  assert.ok(read(android + 'AgentRuntime.kt').includes('miniAppCards.values.toList()'));
});
test('assistant card opens exactly the app attached to the message', () => {
  const app = {id:'water', name:'喝水记录', icon:'杯', description:'本地记录'};
  const opened = [];
  const h = componentHarness('components/AgentThreadMessageRow.tsx', 'AgentAssistantBubble', {
    message: {role:'assistant', text:'', at:1, miniApps:[app]}, styles:{}, onOpenMiniApp: value => opened.push(value.id),
  }, {'./MarkdownView': {}, './AgentDeliverableCard': {}, './AgentMessageAttachments': {}, './clipboard': {}});
  assert.ok(h.text().includes('喝水记录')); h.button('打开小工具').props.onPress(); assert.deepEqual(opened,['water']);
});
test('migration validates the optional mini app snapshot before journaling and SAF bounds content', () => {
  const backup = read(android + 'LocalConfiguration.kt');
  assert.ok(backup.includes('if (data.has("miniApps"))')); assert.ok(backup.indexOf('MiniAppStore.validateSnapshot') < backup.indexOf('atomicWriteBytes(journal'));
  assert.ok(backup.includes('apps?.let(miniApps::restore)'));
  const picker = read(android + 'MiniAppDocuments.kt');
  for (const part of ['ACTION_OPEN_DOCUMENT','ACTION_CREATE_DOCUMENT','MiniAppStore.PACKAGE_BYTES','importNew(raw)','decodeToString(throwOnInvalidSequence = true)']) assert.ok(picker.includes(part));
});
