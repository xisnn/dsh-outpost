import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applySkillToDraft,
  canUseSkillInBuddy,
  commitLatestSkillLoad,
  createSkillLoadCoordinator,
  visibleSkillsForBuddy,
} from '../src/core/agentSkills.ts';

const skill = (id, scope, buddyId, enabled = true, format = 'standard') => ({
  id,
  slug: id,
  title: id,
  description: '',
  prompt: `Legacy instructions for ${id}`,
  category: 'custom',
  toolHints: [],
  builtin: false,
  enabled,
  format,
  scope,
  buddyId,
  createdAt: 0,
  updatedAt: 0,
});

test('buddy changes immediately hide stale partner skills while preserving global skills', () => {
  const skills = [
    skill('shared', 'global', null),
    skill('a_only', 'buddy', 'buddy-a'),
    skill('b_only', 'buddy', 'buddy-b'),
  ];

  assert.deepEqual(visibleSkillsForBuddy(skills, null).map(({id}) => id), ['shared']);
  assert.deepEqual(visibleSkillsForBuddy(skills, 'buddy-b').map(({id}) => id), ['shared', 'b_only']);
  assert.equal(canUseSkillInBuddy(skills[1], 'buddy-a'), true);
  assert.equal(canUseSkillInBuddy(skills[1], 'buddy-b'), false);
  assert.equal(canUseSkillInBuddy(skill('disabled', 'global', null, false), null), false);
});

test('a late skill response for a previous buddy cannot replace the current tray list', async () => {
  const requests = createSkillLoadCoordinator();
  let releaseBuddyA;
  let tray = [];
  const buddyARequest = commitLatestSkillLoad(
    requests,
    () => new Promise((resolve) => { releaseBuddyA = resolve; }),
    (rows) => { tray = rows; },
  );
  const buddyBRows = [skill('shared', 'global', null), skill('b_only', 'buddy', 'buddy-b')];
  await commitLatestSkillLoad(requests, async () => buddyBRows, (rows) => { tray = rows; });

  releaseBuddyA([skill('shared', 'global', null), skill('a_only', 'buddy', 'buddy-a')]);
  assert.equal(await buddyARequest, false);
  assert.deepEqual(tray.map(({id}) => id), ['shared', 'b_only']);
});

test('standard skills use the explicit slash name and legacy skills keep argument substitution', () => {
  const standard = skill('meeting-notes', 'global', null);
  assert.equal(applySkillToDraft(standard, '/meet'), '/meeting-notes');
  assert.equal(applySkillToDraft(standard, 'this week'), '/meeting-notes this week');

  const legacy = {...skill('brief', 'global', null, true, 'legacy'), prompt: 'Summarize {{value}}'};
  assert.equal(applySkillToDraft(legacy, 'three points'), 'Summarize three points');
  assert.equal(applySkillToDraft(legacy, '/br'), legacy.prompt);
});
