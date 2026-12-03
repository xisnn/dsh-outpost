import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {loadSource, componentHarness} from './support/component-harness.mjs';
import {callTime, callActive, callLabels, showsCallButton} from '../src/core/voiceCall.ts';

test('call action yields its place to pending text or attachments and stays scoped to supported composers', () => {
  for (const input of ['', '  ']) assert.equal(showsCallButton(true, input, 0, false), true);
  for (const args of [[true,'草稿',0,false],[true,'',1,false],[true,'',0,true],[false,'',0,false]]) {
    assert.equal(showsCallButton(...args), false);
  }
});

test('call duration uses elapsed seconds across minute boundaries', () => {
  assert.deepEqual([-1, 999, 59999, 60000, 300000, 6000000].map(callTime), ['00:00','00:00','00:59','01:00','05:00','100:00']);
});
test('only live states keep the collapsed call available', () => {
  assert.deepEqual(Object.keys(callLabels).filter(callActive), ['Connecting','Listening','Thinking','Speaking']);
});

test('the collapsed call paints the active theme behind its translucent button', () => {
  const {darkPalette, warmPalette} = loadSource('design/tokens.ts');
  for (const colors of [darkPalette, warmPalette]) {
    const {render} = componentHarness('rurea/VoiceCallScreen.tsx', 'CallBanner', {}, {
      '../design/theme': {useTheme: () => ({colors})},
      '../components/MotionPressable': {MotionPressable: 'Button'},
      '../components/RureaDialog': {}, '../core/agent': {}, './CallPortrait': {},
      'react-native-safe-area-context': {useSafeAreaInsets: () => ({top: 24})},
      '../nav/NavHost': {useNav: () => ({stack: [{name: 'AgentButler'}]})},
      './voiceCallStore': {useCall: () => ({state: 'Listening', elapsed: 1000})},
    });
    const surface = render();
    assert.equal(surface.type, 'View');
    assert.equal(surface.props.style.backgroundColor, colors.bg);
    const button = surface.children[0];
    assert.equal(button.props.style.at(-1).backgroundColor, colors.brandWash);
    assert.equal(button.children[0].props.style.color, colors.brand);
  }
});

test('the call footer exposes exactly three equally allocated actions, in order, with native commands', () => {
  const commands = [];
  let reduced = true;
  const react = {memo: fn => fn, useState: value => [value, () => {}], useRef: value => ({current: value}),
    useEffect() {}, createElement: (type, props, ...children) => ({type, props, children})};
  const {VoiceCallScreen} = loadSource('rurea/VoiceCallScreen.tsx', {
    react: {...react, default: react}, 'react-native': {AppState: {currentState: 'active'}, Animated: {Value: class {}},
      StyleSheet: {create: x => x}, View: 'View', Text: 'Text', useWindowDimensions: () => ({width: 360, height: 800})},
    'react-native-safe-area-context': {useSafeAreaInsets: () => ({top: 24, bottom: 0})}, '../core/agent': {},
    '../components/MotionPressable': {MotionPressable: 'Button'}, '../components/RureaDialog': {useDialog: () => () => {}},
    '../design/theme': {useTheme: () => ({colors: {}})}, '../design/motion': {useMotionPreference: () => reduced},
    '../nav/NavHost': {useNav: () => ({})}, './CallPortrait': {CallPortrait: 'Portrait'},
    './voiceCallStore': {useCall: () => ({id: 1, state: 'Speaking', elapsed: 1500, muted: false, speaker: true, captions: []}),
      callCommand: action => commands.push(action)},
  });
  const screen = VoiceCallScreen({focused: true});
  assert.equal(screen.children[0].props.animate, false);
  reduced = false;
  assert.equal(VoiceCallScreen({focused: true}).children[0].props.animate, true);
  assert.equal(VoiceCallScreen({focused: false}).children[0].props.animate, false);
  const controls = screen.children.at(-1).children.at(-1).children;
  assert.deepEqual(controls.map(x => x.props.accessibilityLabel), ['静音','挂断','扬声器']);
  assert.deepEqual(controls.map(x => x.props.style.flex), [1,1,1]);
  controls.forEach(x => x.props.onPress()); screen.children[2].props.onPress();
  assert.deepEqual(commands, ['mute','end','speaker','interrupt']);
});

test('reduced motion holds the open frame with fixed moonlight and no falling petals', () => {
  const portrait = componentHarness('rurea/CallPortrait.tsx', 'CallPortrait', {width: 390, height: 800, animate: false, dark: false});
  for (const effect of portrait.effects) effect();
  const images = portrait.nodes().filter(n => n.type === 'Image');
  assert.equal(images.length, 2);
  assert.notEqual(images[0].props.source, images[1].props.source);
  for (const name of ['rurea-voice-call-bg.jpg','rurea-voice-call-bg-blink.jpg']) {
    const bytes = fs.readFileSync(new URL('../src/rurea/assets/' + name, import.meta.url));
    assert.equal(bytes.readUInt16BE(), 0xffd8);
  }
  assert.equal(images[1].props.style[1].opacity, 0);
  assert.equal(portrait.find(n => n.type === 'Animated.Image').props.style[1].transform[0].scale, 1);
  assert.equal(portrait.nodes().filter(n => n.type === 'Animated.View').length, 0);
});
