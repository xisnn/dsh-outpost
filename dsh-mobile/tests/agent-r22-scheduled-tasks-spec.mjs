import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const native = name => read('android/app/src/main/java/com/dshpocket/agent/' + name + '.kt');

test('the reminder facade, tool and Android receiver use the persistent scheduler', () => {
  const schedules = native('AgentScheduledTasks');
  assert.match(native('AgentReminderStore'), /AgentScheduledTasks\.get\(context\)/);
  assert.match(native('ScheduleTaskTool'), /name = "schedule_task"/);
  assert.match(schedules, /store\.claimDue\(now, settings\.paused\(\)\)/);
  assert.match(schedules, /canScheduleExactAlarms\(\)[\s\S]*setAndAllowWhileIdle/);
  assert.match(native('AgentReminderReceiver'), /Intent\.ACTION_BOOT_COMPLETED[\s\S]*startWakeJob\(\)/);
});

test('arming the next due time registers a system job even when the alarm receiver never runs', () => {
  const schedules = native('AgentScheduledTasks');
  const rearm = schedules.slice(schedules.indexOf('fun rearm()'), schedules.indexOf('fun startWakeJob()'));
  assert.match(rearm, /next == null[\s\S]*?scheduler\.cancel\(TIMER_JOB_ID\)[\s\S]*?return/);
  assert.match(rearm, /val delay = whenAt - now[\s\S]*JobInfo\.Builder\(TIMER_JOB_ID,[\s\S]*setMinimumLatency\(delay\)[\s\S]*setOverrideDeadline\(delay\)[\s\S]*schedule\(timer\)/);
  assert.match(schedules, /params\.jobId == AgentScheduledTasks\.TIMER_JOB_ID\) \{[\s\S]*?tasks\.startWakeJob\(\)[\s\S]*?return false/);
});

test('scheduled windows get their own task and return to the originating conversation', () => {
  const runtime = native('AgentRuntime');
  const enqueue = runtime.slice(runtime.indexOf('internal fun enqueueScheduled'), runtime.indexOf('private fun reserveQueuedRunLocked'));
  assert.match(enqueue, /steerInbox\.enqueue\(next\)/);
  assert.doesNotMatch(enqueue, /steerInbox\.offer|cancelInFlight/);
  assert.match(runtime, /schedules\.startIfEnabled\(scheduled\.id, id\)/);
  assert.match(native('AgentScheduledTasks'), /if \(settings\.paused\(\)\) null else store\.start\(taskId, window,/);
  assert.match(runtime, /targetSessionId = origin/);
  assert.match(runtime, /thread\.priorMessagesIn\(it, attachmentStore\)/);
  assert.match(runtime, /quiet == null && writtenScheduleSummary != null/);
});

test('assistant runs use unattended approval and handoff safeguards', () => {
  const runtime = native('AgentRuntime');
  assert.match(runtime, /unattended = activeUnattended/);
  assert.match(runtime, /if \(unattended\) ApprovalDecision\.REJECT else awaitApproval/);
  assert.match(runtime, /includeRemoteMcp = task\.scheduled == null/);
  assert.match(native('PhoneTools'), /handoff\.unattended[\s\S]*UNATTENDED_APPROVAL_UNAVAILABLE/);
});

test('chat and settings lead to the shared workbench management panel', () => {
  // 聊天页仍直接 push；设置页改成数据驱动（首页行注册表），断言「注册表里有这一行 + 屏幕按注册表 push」。
  assert.match(read('src/screens/AgentButlerScreen.tsx'), /nav\.push\('AgentWorkspace', \{ initialTab: 'reminders'(?:, manageAllSkills: (?:true|false))? \}\)/);
  const home = read('src/core/settingsHome.ts');
  assert.match(home, /screen: 'AgentWorkspace',\s*params: \{ initialTab: 'reminders' \}/);
  assert.match(read('src/screens/AgentSettingsScreen.tsx'), /nav\.push\(row\.target\.screen, row\.target\.params\)/);
  assert.match(read('src/screens/AgentWorkspaceScreen.tsx'), /<AgentScheduledTasksPanel visible=\{remindersVisible\}/);
  const panel = read('src/components/AgentScheduledTasksPanel.tsx');
  for (const operation of ['pause', 'resume', 'runNow', 'edit', 'delete']) assert.ok(panel.includes("'" + operation + "'"));
  assert.match(panel, /task\.nextRunAt/);
  assert.match(panel, /task\.lastSummary/);
});

test('a delivered reminder records its actual notification receipt once', () => {
  const schedules = native('AgentScheduledTasks');
  assert.match(schedules, /fireReminder\(task:[\s\S]*val sent = AgentReminderReceiver.postNotification[\s\S]*notify = false, delivered = sent/);
  assert.match(schedules, /store\.finish\([^\n]+notified \|\| delivered\)/);
});
