import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {loadSource, componentHarness} from './support/component-harness.mjs';
import {callTime, callActive, callLabels, showsCallButton} from '../src/core/voiceCall.ts';
import {RUREA_AVATAR_TIMING} from '../src/core/rureaAvatarMotion.ts';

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
    const {render, nodes} = componentHarness('rurea/CallBanner.tsx', 'CallBanner', {}, {
      '../design/theme': {useTheme: () => ({colors, isDark: colors === darkPalette})},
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
    const labelNode = nodes().find(n => n.type === 'Text' && String(n.children.join('')).includes('通话中'));
    const flatTextStyle = [labelNode.props.style].flat(Infinity).filter(Boolean).reduce((a, b) => ({...a, ...b}), {});
    assert.equal(flatTextStyle.color, colors === darkPalette ? colors.brand : colors.textSecondary);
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
    '../core/useBrand': {useBrandIdentity: () => ({brand: 'rurea', customName: null, customIcon: null}), useDisplayName: () => 'Rurea'},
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

test('the eyelid fades through a single chat-paced blink and cancels on deactivation', () => {
  const pending = [];
  class Value {
    setValue(value) { this.value = value; }
    interpolate(range) { return range; }
  }
  const Animated = {
    Image: 'Animated.Image', Value, add() {}, multiply() {},
    timing(value, config) {
      return {
        start(finish) { pending.push({value, config, finish}); },
        stop() { pending.at(-1).finish({finished: false}); },
      };
    },
  };
  const portrait = componentHarness('rurea/CallPortrait.tsx', 'CallPortrait', {width: 390, height: 800, animate: true, brand: 'rurea'}, {
    'react-native': {Animated, Easing: {linear: x => x}, Image: 'Image', View: 'View', StyleSheet: {create: x => x}},
  });
  const eyelid = () => portrait.render().children.find(node => node?.props?.onLoad);
  eyelid().props.onLoad();
  const {inputRange, outputRange} = eyelid().props.style[1].opacity;
  const duration = RUREA_AVATAR_TIMING.tapBlinkMs;
  assert.deepEqual(Array.from(inputRange), [0, 55, duration - 65, duration]);
  assert.deepEqual(Array.from(outputRange), [0, 1, 1, 0]);
  const stop = portrait.effects[0]();
  const first = pending[0];
  assert.equal(first.config.useNativeDriver, true);
  assert.equal(first.config.duration, duration);
  assert.equal(first.config.toValue, duration);
  assert.ok(first.config.delay >= 5500 && first.config.delay <= 8500);
  first.finish({finished: true});
  assert.equal(pending.length, 2);
  const interval = duration + pending[1].config.delay;
  assert.ok(interval >= 5500 && interval <= 8500);
  stop();
  pending[1].finish({finished: true});
  assert.equal(pending.length, 2);
  assert.equal(first.value.value, 0);
});

test('reduced motion holds the open frame with fixed moonlight and no falling petals', () => {
  const portrait = componentHarness('rurea/CallPortrait.tsx', 'CallPortrait', {width: 390, height: 800, animate: false, dark: false, brand: 'rurea'});
  for (const effect of portrait.effects) effect();
  const open = portrait.find(n => n.type === 'Image');
  const eyelid = portrait.find(n => n.type === 'Animated.Image' && n.props.onLoad);
  assert.notEqual(open.props.source, eyelid.props.source);
  eyelid.props.onLoad();
  portrait.render();
  for (const name of ['rurea-voice-call-bg.jpg','rurea-voice-call-bg-blink.jpg']) {
    const bytes = fs.readFileSync(new URL('../src/rurea/assets/' + name, import.meta.url));
    assert.equal(bytes.readUInt16BE(), 0xffd8);
  }
  assert.equal(portrait.find(n => n.props.onLoad).props.style[1].opacity, 0);
  assert.equal(portrait.find(n => n.type === 'Animated.Image' && !n.props.onLoad).props.style[1].transform[0].scale, 1);
  assert.equal(portrait.nodes().filter(n => n.type === 'Animated.View').length, 0);
});

test('the Hotaru portrait drops Rurea-only blink and moon layers and paints its own wallpaper', () => {
  // extraModules replaces the default react-native mock wholesale, so supply a complete one.
  const interp = () => ({interpolate: range => range});
  const animated = {add: interp, multiply: interp, modulo: interp,
    Value: class { setValue() {} interpolate(range) { return range; } },
    Image: 'Animated.Image', View: 'Animated.View',
    timing: () => ({start() {}, stop() {}}), loop: () => ({start() {}, stop() {}}), sequence: () => ({start() {}, stop() {}})};
  const rn = {Animated: animated, Easing: {linear: x => x, inOut: fn => fn, sin: x => x}, Image: 'Image', View: 'View',
    StyleSheet: {create: x => x, absoluteFill: {}, hairlineWidth: 1}};
  const hotaru = componentHarness('rurea/CallPortrait.tsx', 'CallPortrait', {width: 390, height: 800, animate: true, dark: false, brand: 'hotaru'},
    {'react-native': rn});
  for (const effect of hotaru.effects) effect();
  // Hotaru 的壁纸自带柔月与樱花，因此不再叠加 Rurea 的眨眼帧与月亮光晕
  assert.equal(hotaru.nodes().filter(n => n.type === 'Animated.Image').length, 0);
  assert.equal(hotaru.nodes().filter(n => n.props?.onLoad).length, 0);
  const open = hotaru.find(n => n.type === 'Image');
  assert.ok(open, 'Hotaru must still paint its wallpaper');
  const rurea = componentHarness('rurea/CallPortrait.tsx', 'CallPortrait', {width: 390, height: 800, animate: true, dark: false, brand: 'rurea'},
    {'react-native': rn});
  for (const effect of rurea.effects) effect();
  assert.ok(rurea.nodes().some(n => n.type === 'Animated.Image'), 'Rurea must keep its blink and moon layers');
  // 两个品牌的壁纸文件都必须存在
  for (const name of ['rurea-voice-call-bg.jpg', 'hotaru-voice-call-bg.jpg']) {
    const bytes = fs.readFileSync(new URL('../src/rurea/assets/' + name, import.meta.url));
    assert.equal(bytes.readUInt16BE(), 0xffd8, name + ' must be a JPEG');
  }
});
