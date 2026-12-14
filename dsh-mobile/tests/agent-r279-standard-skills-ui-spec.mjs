import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('R27.9 standard skill management UI', () => {
  const screen = read('../src/screens/AgentWorkspaceScreen.tsx');
  const settings = read('../src/screens/AgentSettingsScreen.tsx');
  const home = read('../src/core/settingsHome.ts');
  const chat = read('../src/screens/AgentButlerScreen.tsx');
  const host = read('../src/rurea/RureaApp.tsx');
  const agent = read('../src/core/agent.ts');
  const packageJson = JSON.parse(read('../package.json'));

  it('keeps the legacy slash skill editor while exposing the standard skill import paths', () => {
    assert.match(screen, /openSkillEditor\(\)/);
    assert.match(screen, /previewSkillFile\(sourceUri\)/);
    assert.match(screen, /previewSkillUrl\(url\)/);
    assert.match(screen, /installPreparedSkill\(\)/);
    assert.match(screen, /setSkillImportPreview\(await prepare\(\)\)/);
    assert.match(screen, /name !== 'skill\.md'/);
    assert.match(screen, /导入标准技能/);
  });

  it('shows standard instructions and accompanying files in the preview', () => {
    assert.match(screen, /previewSkill\(skill\.id\)/);
    assert.match(screen, /skillPreview\.files\.map/);
    assert.match(screen, /Text selectable style=\{styles\.skillMarkdownText\}/);
    assert.doesNotMatch(screen, /MarkdownView text=\{skillPreview\.markdown\}/);
    assert.match(screen, /accessibilityLabel=\{`查看技能/);
    assert.match(screen, /skillDetailActions/);
    assert.match(screen, /onPress=\{\(\) => void toggleSkillEnabled\(detailSkill\)\}/);
    assert.match(screen, /onPress=\{\(\) => removeSkill\(detailSkill\)\}/);
  });

  it('lets each custom skill be global or bound to a selected buddy', () => {
    assert.match(screen, /sessions\.sessions\s*\.filter\(\(session\) => session\.buddyId === session\.id\)/);
    assert.match(screen, /setSkillScope\(skillScopeTarget\.id, scope/);
    assert.match(screen, /accessibilityLabel=\{`设置技能范围/);
    assert.match(screen, /detailSkill\.scope === 'buddy'/);
    assert.match(screen, /skillScope === 'buddy' && !skillBuddyId/);
  });

  it('uses the HIG inset and capsule treatment for the skill page', () => {
    assert.match(screen, /title=\{tab === 'skills' \? '技能'/);
    assert.match(screen, /HIG_INSET_MARGIN/);
    assert.match(screen, /HIG_GROUP_RADIUS/);
    assert.match(screen, /HIG_ICON_ROW_DIVIDER_INSET/);
    assert.match(screen, /skillRowDivider/);
    assert.doesNotMatch(screen, /skillPromptPreview/);
    assert.doesNotMatch(screen, /导入标准技能包，或继续使用已有的/);
    assert.match(screen, /<OpticalCapsule/);
  });

  it('hides workspace tabs on standalone skill routes and keeps them in the phone workspace', () => {
    assert.match(screen, /showWorkspaceSwitcher = initialTab !== 'skills'/);
    assert.match(screen, /showWorkspaceSwitcher \? \([\s\S]*?SlideSegmented<WorkspaceTab>/);
    // 设置首页入口改成注册表驱动：两个工作台入口都在 settingsHome 里，屏幕按注册表 push。
    assert.match(home, /screen: 'AgentWorkspace',\s*params: \{ initialTab: 'skills', manageAllSkills: true \}/);
    assert.match(home, /screen: 'AgentWorkspace',\s*params: \{ manageAllSkills: true \}/);
    assert.match(settings, /nav\.push\(row\.target\.screen, row\.target\.params\)/);
  });

  it('keeps settings lazy loading and filters slash suggestions to the active buddy', () => {
    assert.match(home, /pageRow\('skills',[\s\S]*?screen: 'AgentWorkspace',\s*params: \{ initialTab: 'skills', manageAllSkills: true \}/);
    assert.match(host, /case 'AgentWorkspace':[\s\S]*?require\('\.\.\/screens\/AgentWorkspaceScreen'\)/);
    assert.match(chat, /listSkillsForBuddy\(buddyId\)/);
    assert.match(chat, /manageAllSkills: false/);
    assert.match(chat, /commitLatestSkillLoad\(/);
    assert.match(chat, /visibleSkillsForBuddy\(skills, activeSession\?\.buddyId \?\? null\)/);
  });

  it('keeps fill and scheduled runs gated by the live conversation scope', () => {
    assert.match(screen, /getCurrentVisibleSkill\(skill\.id\)/);
    assert.match(screen, /getCurrentVisibleSkill\(routineSkill\.id\)/);
    assert.match(screen, /canUseSkillInBuddy\(detailSkill, currentBuddyId\)/);
    assert.match(screen, /format === 'standard' \? `\/\$\{visibleSkill\.slug\}` : visibleSkill\.prompt/);
  });

  it('exposes typed native bridge methods for skills', () => {
    for (const method of ['previewSkill', 'previewSkillFile', 'previewSkillUrl', 'installPreparedSkill', 'setSkillEnabled', 'setSkillScope', 'listSkillsForBuddy']) {
      assert.match(agent, new RegExp(`\\b${method}\\s*:`));
    }
    assert.match(screen, /agentClient\.setSkillEnabled\(skill\.id, !skill\.enabled\)/);
    assert.match(packageJson.scripts['test:agentChain'], /agent-r279-standard-skills-ui-spec\.mjs/);
    assert.match(packageJson.scripts['test:agentChain'], /agent-r279-skill-behavior-spec\.mjs/);
  });
});
