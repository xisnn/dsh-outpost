import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {summarizeApprovalAction} from '../src/core/agentUi.ts';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
test('calendar approval shows title, both local times and location in the visible card', () => {
  const args = {endMs: 1700003600000, location: 'Taipei', title: 'Meeting', startMs: 1700000000000};
  const summary = summarizeApprovalAction({toolName: 'phone_calendar_create', arguments: args, risk: 'write'});
  assert.equal(summary.toolTitle, '创建日程');
  assert.equal(summary.riskLabel, '写入系统日历');
  assert.deepEqual(summary.previewArgs.map(row => row.value), [args.title, new Date(args.startMs).toLocaleString(),
    new Date(args.endMs).toLocaleString(), args.location]);
  assert.match(read('src/components/AgentApprovalCard.tsx'), /summary\.previewArgs\.map/);
});
test('phone data grants originate only in the settings button and reflect limited photo access', () => {
  const settings = read('src/screens/AgentSettingsScreen.tsx');
  const panel = read('src/components/PhoneDataPermissions.tsx');
  // R27.14：手机数据权限独立成页（门控 phoneData），不再是「手机与副屏」页里的一段。
  assert.match(settings, /currentPage === 'phoneData'[\s\S]*?<PhoneDataPermissions status=\{phone\?\.phoneData\}/);
  assert.match(panel, /onPress=\{row.ready \? settings : \(\) => void request\(row.perms\)/);
  assert.doesNotMatch(panel, /useEffect|Alert\.alert/);
  for (const text of ['READ_CALENDAR', 'WRITE_CALENDAR', 'READ_CONTACTS', 'READ_MEDIA_IMAGES', 'READ_EXTERNAL_STORAGE',
    'READ_MEDIA_VISUAL_USER_SELECTED', '部分照片', 'Linking.openSettings', 'useDialog', 'MotionPressable']) assert.ok(panel.includes(text));
});
