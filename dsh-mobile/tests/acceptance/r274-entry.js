import 'react-native-gesture-handler';
import React, {useEffect} from 'react';
import {AppRegistry, NativeModules} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient as client} from '../../src/core/agent';

const origin = 'http://127.0.0.1:29374';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const record = (event, data) => fetch(origin + '/receipt', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({event, data})});
const check = (condition, message) => { if (!condition) throw Error(message); };

async function turn(scenario, goal) {
  const current = await client.sessions();
  const result = await client.startInThread(current.activeSessionId, 'CASE-' + scenario + ' ' + goal, []);
  let snapshot = result;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (snapshot.phase === 'completed') {
      await record('turn', {scenario, phase: snapshot.phase, runId: snapshot.runId});
      return;
    }
    if (['failed', 'interrupted'].includes(snapshot.phase)) throw Error(scenario + ': ' + (snapshot.error || snapshot.reason || snapshot.phase));
    const approval = snapshot.pendingApproval;
    if (approval) {
      check(approval.toolName.startsWith('doc_'), 'Unexpected approval ' + approval.toolName);
      await client.decide(approval.callId, approval.digest, true, snapshot);
    }
    await pause(180);
    snapshot = await client.snapshot();
  }
  throw Error(scenario + ' timed out: ' + snapshot.phase);
}

async function verify() {
  if (await AsyncStorage.getItem('r274-complete')) return;
  await client.saveModelSettings('OPENAI_COMPAT', origin + '/v1', 'layout-test', 'local-fixture');
  const project = '春游手册';
  const legacy = (await client.sessions()).sessions.find(s => s.title === '旅行归档');
  check(legacy, 'Missing existing conversation fixture');
  const extra = (await client.sessions()).sessions.find(s => s.title === '临时便签');
  check(extra, 'Missing deletion fixture');
  await client.switchSession(extra.id);
  check((await client.searchChat('向日葵')).length === 1, 'Search before deletion');
  let rows = await client.thread();
  await client.deleteThreadMessage(0, rows[0].role, rows[0].at, extra.id);
  check((await client.searchChat('moss' + 'leaf')).length === 0, 'Removed credential prompt');
  rows = await client.thread();
  const ordinary = rows.findIndex(row => row.text.includes('向日葵'));
  await client.deleteThreadMessage(ordinary, rows[ordinary].role, rows[ordinary].at, extra.id);
  check((await client.searchChat('向日葵')).length === 0, 'Removed message');
  check((await client.searchChat('银杏')).length === 1, 'Search before clear');
  await client.clearThread();
  check((await client.searchChat('银杏')).length === 0, 'Cleared thread');
  await client.deleteSession(extra.id);
  await record('deletions', {messageRemoved:true, threadCleared:true, credentialReplyWithheld:true});
  await client.switchSession(legacy.id);
  const query = '岚桥';
  const matches = await client.searchChat(query);
  check(matches.length === 1 && matches[0].sessionId === legacy.id, 'Existing message backfill');
  const anchor = matches[0].anchor;
  check((await client.searchChat('walkb')).some(hit => hit.anchor === anchor), 'English infix');
  for (let i = 0; i < 2; i++) {
    await client.compactSession();
    if (i === 0) for (let j = 0; j < 4; j++) await turn('note', '补充行程第 ' + j + ' 项。');
  }
  const window = await client.chatAnchor(legacy.id, anchor);
  check(window.some(row => row.anchor === anchor && row.text.includes('必须保留岚桥沿岸的步行路线。')), 'Archived anchor');
  const protectedHits = (await client.searchChat('coppermoon')).length;
  check(protectedHits === 0, 'Credential text entered search');
  await record('history', {anchor, query, archivedRows: window.length, english: true, protectedHits});
  const current = (await client.createSession('春游工作台')).activeSessionId;
  await client.bindMemoryProject(current, project);
  const preview = await client.reviewMemory(current, 'review');
  const applied = await client.reviewMemory(current, 'tidy');
  const restored = await client.reviewMemory(current, 'undo');
  check(preview.pending.length >= 2 && applied.canUndo && !restored.canUndo, 'Memory changes and restore');
  await record('memory', {preview, applied, restored, pendingAfterRestore: (await client.reviewMemory(current, 'review')).pending});
  const packs = await client.toolPacks();
  check(packs.length === 8 && packs.every(p => p.mode === 'catalog'), 'Default packs');
  await turn('catalog', '你好，今天过得怎么样？');
  for (const pack of packs) await client.setToolPack(pack.id, 'always');
  await turn('always', '你好，今天过得怎么样？');
  for (const pack of packs) await client.setToolPack(pack.id, 'catalog');
  await turn('word', '请把春游安排整理成 Word 文档。');
  await turn('slides', '请做一份两页的春游幻灯片。');
  await turn('sheet', '请做一张路线清单和一张预算表。');
  await turn('edit', '把三个文件里的周六改成周日，各存一份。');
  await turn('negative', '检查空白页与损坏包，并保留有效文件。');
  await turn('drop', '用完了，请卸载 Office 工具包。');
  await client.setToolPack('office', 'off');
  await turn('off', '尝试挂载已关闭的 Office，再直接调用文档工具。');
  await client.setToolPack('office', 'catalog');
  const outputs = JSON.parse(await NativeModules.OutpostAgent.listOutputs());
  await record('library', outputs);
  for (const ext of ['docx', 'pptx', 'xlsx']) {
    for (const prefix of ['春游', '调整']) {
      const path = prefix + '.' + ext;
      const first = await client.officePreview(path, 1);
      check(first.pages === 2 && first.ink > 0, 'Preview ' + path);
      for (let page = 1; page <= first.pages; page++) {
        const view = page === 1 ? first : await client.officePreview(path, page);
        check(view.ink > 0 && view.image.startsWith('data:image/jpeg;base64,'), 'Page ' + page);
        await record('page', {path, page, pages: view.pages, ink: view.ink, image: view.image});
      }
    }
  }
  check((await client.searchChat('春游.xlsx')).length > 0, 'Output card search');
  await AsyncStorage.setItem('r274-complete', 'yes');
  await record('complete', {session: current});
}

function Acceptance() {
  const [ready, setReady] = React.useState(false);
  useEffect(() => { verify().catch(async error => { await record('failure', String(error)); }).finally(() => setReady(true)); }, []);
  return ready ? <RureaApp /> : null;
}
AppRegistry.registerComponent('DshPocket', () => Acceptance);
