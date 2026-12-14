import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

test('a sheet yields to a nested list until its scroll offset returns to the top', () => {
  const f = fixture();
  f.native.PanResponder = { create: handlers => ({ panHandlers: handlers }) };
  const mod = f.load('components/MotionModal.tsx', 'exports.dragContext = SheetDragContext;');
  mod.dragContext.value = {};
  const panel = f.render(mod.SheetPanel, {});
  const offset = panel.children[0].props.value;
  const event = { nativeEvent: { pageY: 290, locationY: 150 } };
  const movement = { dx: 1, dy: 26 };
  offset.current = 80;
  assert.equal(panel.props.onStartShouldSetPanResponder(), false);
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, movement), false);
  assert.equal(panel.props.onMoveShouldSetPanResponder(event, movement), false);
  offset.current = 0;
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, movement), true);
});

test('registered sheet content owns fast and slow upward scrolls without accidental close', () => {
  const f = fixture();
  f.native.PanResponder = { create: handlers => ({ panHandlers: handlers }) };
  const mod = f.load(
    'components/MotionModal.tsx',
    'exports.dragContext = SheetDragContext; exports.nestedScrollOffset = NestedScrollOffset;',
  );
  let closeCount = 0;
  mod.dragContext.value = {
    dragY: new f.native.Animated.Value(0),
    scrimFactor: new f.native.Animated.Value(1),
    requestClose() { closeCount += 1; },
  };
  const panel = f.render(mod.SheetPanel, {});
  const offset = panel.children[0].props.value;
  assert.equal(offset.current, null, 'unregistered content still has the legacy stealing behavior');
  assert.equal(panel.props.onStartShouldSetPanResponder(), true);

  // Wire the same provider ref that SheetPanel gives to its real descendants.
  mod.nestedScrollOffset.value = offset;
  const scroll = f.render(mod.SheetContentScrollView, {});
  assert.equal(offset.current, 0, 'registered content must initialize the parent handoff');
  assert.equal(panel.props.onStartShouldSetPanResponder(), false, 'parent must not steal touch start');

  const event = { nativeEvent: { pageY: 290, locationY: 150 } };
  for (const movement of [{ dx: 2, dy: -24, vy: -0.2 }, { dx: 4, dy: -180, vy: -2.4 }]) {
    assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, movement), false);
    assert.equal(panel.props.onMoveShouldSetPanResponder(event, movement), false);
  }
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 3 }), false);

  // A short downward pull may move the card but must spring back, never dismiss it.
  panel.props.onPanResponderGrant();
  panel.props.onPanResponderMove(event, { dx: 1, dy: 24 });
  panel.props.onPanResponderRelease(event, { vy: 0 });
  assert.equal(closeCount, 0);

  // Once the inner list has scrolled, even a downward drag stays with the list.
  scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 80 } } });
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 26 }), false);
  assert.equal(panel.props.onMoveShouldSetPanResponder(event, { dx: 1, dy: 26 }), false);
});

test('all scrolling SheetPanel callers register their offset with the shared handoff', () => {
  for (const file of [
    'src/components/BuddyPanel.tsx', 'src/components/FileActionSheet.tsx',
    'src/components/TeachRureaSheet.tsx', 'src/components/AgentModelEffortSheet.tsx',
    'src/components/AgentScheduledTasksPanel.tsx', 'src/screens/AgentWorkspaceSkillsTab.tsx',
  ]) {
    const source = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    // Workspace also scrolls outside sheets. Only the sheet bodies share the drag responder.
    const panels = source.match(/<SheetPanel\b[\s\S]*?<\/SheetPanel>/g) ?? [];
    assert.ok(panels.some(panel => /<SheetContentScrollView\b/.test(panel)), file);
    for (const panel of panels) assert.doesNotMatch(panel, /<ScrollView\b/, file);
  }
});

function fixture() {
  const slots = [], pending = [], animations = [];
  let cursor = 0, unmounted = false;
  const env = { reduced: false, listener: null, removed: false, initial: null, acceptsNavigationInput: true };
  const equal = (a,b) => a && b && a.length===b.length && a.every((v,i)=>Object.is(v,b[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    forwardRef: fn => props => fn(props, props.forwardedRef),
    createContext: value => ({ value, Provider: 'Provider' }),
    useContext: ctx => ctx.value,
    useRef: value => slots[cursor++] ??= {current:value},
    useState(initial) {
      const i=cursor++;
      const slot=slots[i] ??= {value:typeof initial==='function'?initial():initial};
      return [slot.value, value => { assert.equal(unmounted,false,'state update after unmount'); slot.value=typeof value==='function'?value(slot.value):value; }];
    },
    useMemo(fn,deps) { const i=cursor++; if(!slots[i] || !equal(slots[i].deps,deps))slots[i]={value:fn(),deps}; return slots[i].value; },
    useEffect(fn,deps) { const i=cursor++; if(!slots[i]||!equal(slots[i].deps,deps))pending.push(()=>{slots[i]?.cleanup?.();slots[i]={deps,cleanup:fn()};}); },
    useLayoutEffect(fn,deps) { const i=cursor++; if(!slots[i]||!equal(slots[i].deps,deps))pending.push(()=>{slots[i]?.cleanup?.();slots[i]={deps,cleanup:fn()};}); },
  };
  class Value { constructor(value){this.value=value;} setValue(value){this.value=value;} interpolate(config){return {value:this,...config};} }
  const native={
    Pressable:'Pressable',Modal:'Modal',View:'View',ScrollView:'ScrollView',
    StyleSheet:{create:x=>x,absoluteFillObject:{position:'absolute',left:0,top:0,right:0,bottom:0},flatten(value){if(!Array.isArray(value))return value;return Object.assign({},...value.filter(Boolean).map(v=>this.flatten(v)));}},
    Easing:{quad:'quad',cubic:'cubic',out:x=>x,in:x=>x},
    Animated:{Value,View:'AnimatedView',createAnimatedComponent:x=>x,multiply:(a,b)=>({a,b}),parallel(animations){return {start(){animations.forEach(animation=>animation.start());},stop(){animations.forEach(animation=>animation.stop());}};},spring(value,config){
      const animation = this.timing(value, config);
      animation.kind = 'spring';
      return animation;
    },timing(value,config){
      const animation={value,config,start(callback){this.callback=callback;animations.push(this);},stop(){this.stopped=true;this.callback?.({finished:false});},finish(){value.value=config.toValue;this.callback?.({finished:true});}};
      return animation;
    }},
    AccessibilityInfo:{
      isReduceMotionEnabled:()=>new Promise(resolve=>{env.initial=resolve;}),
      addEventListener(_event,listener){env.listener=listener;return {remove(){env.removed=true;}};},
    },
  };
  function load(file,extra='') {
    const source=fs.readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
    const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2021}}).outputText;
    const exports={};
    vm.runInNewContext(code+extra,{exports,require(name){
      if(name==='react')return {...react,default:react};
      if(name==='react-native')return native;
      if(name==='../design/haptics')return {haptic() {}};
      if(name==='../nav/NavigationPane')return {useNavigationInput:()=>()=>env.acceptsNavigationInput};
      if(name==='../design/higLayout')return {};
      if(name==='./MotionPressable')return {MotionPressable:'Pressable'};
      if(name==='../design/theme')return {useTheme:()=>({colors:{}}),useThemeOptional:()=>({colors:{brand:'#756497'}})};
      if(name==='../core/gesturePhysics')return load('core/gesturePhysics.ts');
      if(name==='../design/motion')return {MOTION:{press:100,enter:160,exit:120,sheetEnter:300,sheetExit:220,reducedFade:120},useMotionPreference:()=>env.reduced};
      throw new Error('Unexpected import '+name);
    }});
    return exports;
  }
  return {env,native,animations,load,render(Component,props){cursor=0;const tree=Component(props);while(pending.length)pending.shift()();return tree;},unmount(){unmounted=true;for(const slot of slots)slot?.cleanup?.();}};
}

test('handle zone claims the sheet at any content offset while content still yields', () => {
  const f = fixture();
  f.native.PanResponder = { create: handlers => ({ panHandlers: handlers }) };
  const mod = f.load('components/MotionModal.tsx', 'exports.dragContext = SheetDragContext;');
  mod.dragContext.value = { dragY: new f.native.Animated.Value(0), scrimFactor: new f.native.Animated.Value(1), requestClose() {} };
  const panel = f.render(mod.SheetPanel, {});
  panel.props.onLayout({ nativeEvent: { layout: { height: 600, y: 64, width: 400 } } });
  const offset = panel.children[0].props.value;
  offset.current = 80;
  const event = { nativeEvent: { pageY: 290, locationY: 150 } };
  const handleEvent = { nativeEvent: { pageY: 100, locationY: 36 } };
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(handleEvent, { dx: 1, dy: 26 }), true, 'handle is sheet chrome: pull works at any offset');
  assert.equal(panel.props.onStartShouldSetPanResponder({ nativeEvent: { locationY: 10, pageX: 200 } }), true, 'handle must claim START before a long ScrollView can swallow MOVE');
  assert.equal(panel.props.onStartShouldSetPanResponder({ nativeEvent: { locationY: 40, pageX: 375 } }), false, 'START cannot steal the header close button');
  assert.equal(panel.props.onStartShouldSetPanResponder({ nativeEvent: { locationY: 150, pageX: 200 } }), false, 'content remains owned by its scroll view');
  panel.props.onPanResponderGrant();
  panel.props.onPanResponderRelease(handleEvent, { dx: 0, dy: 0, vy: 0 });
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(handleEvent, { dx: 1, dy: 3 }), false, 'sub-threshold tap jitter in handle zone does not steal header buttons');
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(handleEvent, { dx: 24, dy: 10 }), false, 'horizontal swipe in handle zone does not claim vertical sheet drag');
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 26 }), false, 'content at offset still belongs to the list');
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(handleEvent, { dx: 2, dy: -24 }), true, 'handle overdrag stays with the sheet');
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 2, dy: -24 }), false, 'upward content intent is never claimed');
  offset.current = 0;
  assert.equal(panel.props.onMoveShouldSetPanResponderCapture(event, { dx: 1, dy: 26 }), true, 'back at top the handoff returns');
});

test('a queued press or long press cannot activate an outgoing pane', () => {
  const harness = fixture();
  const { MotionPressable } = harness.load('components/MotionPressable.tsx');
  const calls = [];
  const view = harness.render(MotionPressable, {
    onPressIn: () => calls.push('in'),
    onPress: () => calls.push('press'),
    onLongPress: () => calls.push('long'),
  });
  harness.env.acceptsNavigationInput = false;
  view.props.onPressIn({});
  view.props.onPress({});
  view.props.onLongPress({});
  assert.deepEqual(calls, []);
  harness.env.acceptsNavigationInput = true;
  view.props.onPressIn({});
  view.props.onPress({});
  view.props.onLongPress({});
  assert.deepEqual(calls, ['in', 'press', 'long']);
});

test('press feedback preserves the root target, styles, children and callbacks',()=>{
  const h=fixture(), calls=[];
  const {MotionPressable}=h.load('components/MotionPressable.tsx');
  const ref={current:null}, child=()=>null;
  const props={forwardedRef:ref,children:child,hitSlop:12,onPress(){},onPressIn:e=>calls.push(e),onPressOut:e=>calls.push(e),style:({pressed})=>({flex:1,transform:[{translateX:4}],opacity:pressed?0.7:1})};
  let tree=h.render(MotionPressable,props);
  assert.equal(tree.type,'Pressable');assert.equal(tree.props.ref,ref);assert.equal(tree.props.children,child);assert.equal(tree.props.hitSlop,12);
  assert.equal(tree.props.style[0].flex,1);assert.equal(tree.props.style[1].transform[0].translateX,4);
  tree.props.onPressIn('down');tree=h.render(MotionPressable,props);
  assert.equal(tree.props.style[0].opacity,0.7);
  assert.equal(h.animations.at(-1).config.duration,65);
  assert.equal(h.animations.at(-1).config.useNativeDriver,true);
  assert.equal(h.animations.at(-1).config.toValue,1);
  assert.deepEqual([...tree.props.style[1].transform[1].scale.outputRange],[1,0.985]);
  tree.props.onPressOut('up');assert.deepEqual(calls,['down','up']);
  assert.equal(h.animations.at(-1).kind,'spring');
  assert.equal(h.animations.at(-1).config.toValue,0);
});

test('disabled, reduced-motion and backdrop targets do not animate',()=>{
  for(const extras of [{disabled:true},{accessible:false},{feedback:'none'},{style:{position:'absolute'}}]){
    const h=fixture();const {MotionPressable}=h.load('components/MotionPressable.tsx');
    const tree=h.render(MotionPressable,{onPress(){},...extras});tree.props.onPressIn({});assert.equal(h.animations.length,0);
  }
  const h=fixture();h.env.reduced=true;const {MotionPressable}=h.load('components/MotionPressable.tsx');h.render(MotionPressable,{onPress(){}}).props.onPressIn({});assert.equal(h.animations.length,0);
});

function modalFixture(){const h=fixture();const {Fading}=h.load('components/MotionModal.tsx','\nexports.Fading=FadingModal;');return {...h,Fading};}

test('overlay waits for native presentation and preserves content while exiting',()=>{
  const h=modalFixture();let close=0;
  let tree=h.render(h.Fading,{visible:true,children:'first',onRequestClose(){close++;}});
  assert.equal(h.animations.length,0);tree.props.onShow({});
  assert.equal(h.animations.at(-1).config.toValue,1);h.animations.at(-1).finish();
  tree=h.render(h.Fading,{visible:false,children:null,onRequestClose(){close++;}});
  assert.equal(tree.children[0].children[0],'first');assert.equal(tree.children[0].props.pointerEvents,'none');
  tree.props.onRequestClose({});assert.equal(close,0);
  h.animations.at(-1).finish();assert.equal(h.render(h.Fading,{visible:false,children:null}),null);
});

test('rapid overlay reopening ignores stale exit completion',()=>{
  const h=modalFixture();let tree=h.render(h.Fading,{visible:true,children:'old'});tree.props.onShow({});h.animations.at(-1).finish();
  h.render(h.Fading,{visible:false,children:null});const exit=h.animations.at(-1);
  tree=h.render(h.Fading,{visible:true,children:'new'});exit.finish();
  tree=h.render(h.Fading,{visible:true,children:'new'});assert.notEqual(tree,null);assert.equal(tree.children[0].children[0],'new');
});

test('closing before native onShow cannot leave an invisible modal mounted',()=>{
  const h=modalFixture();const opening=h.render(h.Fading,{visible:true,children:'old'});
  h.render(h.Fading,{visible:false,children:null});opening.props.onShow({});
  assert.equal(h.render(h.Fading,{visible:false,children:null}),null);
  h.render(h.Fading,{visible:true,children:'new'});assert.notEqual(h.render(h.Fading,{visible:true,children:'new'}),null);
});

test('reduced-motion overlays settle immediately; stale callbacks after unmount are inert',()=>{
  const h=modalFixture();let tree=h.render(h.Fading,{visible:true,children:'old'});tree.props.onShow({});h.animations.at(-1).finish();
  h.render(h.Fading,{visible:false,children:null});const exit=h.animations.at(-1);h.unmount();exit.finish();
  const reduced=modalFixture();reduced.env.reduced=true;
  tree=reduced.render(reduced.Fading,{visible:true,children:'still'});tree.props.onShow({});
  reduced.render(reduced.Fading,{visible:false,children:null});assert.equal(reduced.render(reduced.Fading,{visible:false,children:null}),null);assert.equal(reduced.animations.length,0);
});

test('native onShow reads the latest motion preference',()=>{
  const h=modalFixture();const old=h.render(h.Fading,{visible:true,children:'content'});
  h.env.reduced=true;h.render(h.Fading,{visible:true,children:'content'});old.props.onShow({});
  assert.equal(h.animations.length,0);
});

test('full-screen modals preserve native presentation and callbacks',()=>{
  const h=fixture();const {MotionModal}=h.load('components/MotionModal.tsx');const close=()=>{};
  const props={visible:true,presentationStyle:'fullScreen',animationType:'slide',onRequestClose:close};
  let tree=h.render(MotionModal,props);assert.equal(tree.type,'Modal');assert.equal(tree.props.animationType,'slide');assert.equal(tree.props.onRequestClose,close);assert.equal(tree.props.presentationStyle,'fullScreen');
  h.env.reduced=true;tree=h.render(MotionModal,props);assert.equal(tree.props.animationType,'none');
});

test('one accessibility subscription ignores a stale initial read and cleans up',async()=>{
  const h=fixture();const {MotionPreferenceProvider}=h.load('design/useReduceMotion.ts');
  h.render(MotionPreferenceProvider,{children:'app'});h.env.listener(true);h.env.initial(false);await Promise.resolve();
  const tree=h.render(MotionPreferenceProvider,{children:'app'});assert.equal(tree.props.value,true);
  h.env.listener(false);assert.equal(h.render(MotionPreferenceProvider,{children:'app'}).props.value,false);
  h.unmount();assert.equal(h.env.removed,true);h.env.listener(true);
});

test('sheet retains its native presentation across a mid-exit reversal', () => {
  const h = modalFixture();
  const props = {sheet:true, visible:true, children:'panel'};
  const tree = h.render(h.Fading, props);
  tree.props.onShow({});
  const entry = h.animations.at(-1);
  assert.equal(entry.config.duration, 300);
  entry.value.setValue(.55);
  h.render(h.Fading, {...props, visible:false});
  const exit = h.animations.at(-1);
  assert.equal(exit.config.duration, 220);
  assert.equal(exit.value.value, .55);
  h.render(h.Fading, props);
  assert.equal(exit.stopped, true);
  exit.callback({finished:true});
  assert.ok(h.render(h.Fading, props));
});

test('sheet under reduced motion uses opacity only and finishes within 150ms', () => {
  const h = modalFixture();
  h.env.reduced = true;
  const props = {sheet:true, visible:true, children:'panel'};
  const tree = h.render(h.Fading, props);
  tree.props.onShow({});
  const fade = h.animations.at(-1);
  assert.ok(fade.config.duration > 0 && fade.config.duration <= 150);
  h.render(h.Fading, {...props, visible:false});
  h.animations.at(-1).finish();
  assert.equal(h.render(h.Fading, {...props, visible:false}), null);
});

test('Android animator scale alone suppresses motion and a late read cannot undo a settings event', async () => {
  const h = fixture();
  let readScale, notify, removed = false;
  h.native.Platform = {OS:'android'};
  h.native.NativeModules = {RureaMotion:{isDisabled:() => new Promise(resolve => {readScale = resolve;})}};
  h.native.DeviceEventEmitter = {addListener(name, fn) {
    assert.equal(name, 'RureaAnimatorDisabled'); notify = fn; return {remove() { removed = true; }};
  }};
  const {MotionPreferenceProvider} = h.load('design/useReduceMotion.ts');
  const state = () => h.render(MotionPreferenceProvider, {}).props.value;
  assert.equal(state(), true);
  h.env.initial(false); notify(true); readScale(false); await Promise.resolve();
  assert.equal(state(), true);
  notify(false); assert.equal(state(), false);
  h.env.listener(true); assert.equal(state(), true);
  h.unmount(); assert.equal(removed, true);
});

test('continuous easing shares Android control points and discrete list edits respect preference', () => {
  const h = fixture(), edits = [];
  h.native.Easing.bezier = (...points) => points;
  h.native.LayoutAnimation = {configureNext: config => edits.push(config)};
  const source = fs.readFileSync(new URL('../src/design/motion.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  vm.runInNewContext(code, {exports, require:name => name === 'react-native' ? h.native : {}});
  assert.deepEqual([...exports.continuity], [.32,.72,0,1]);
  exports.animateListEdit(true); assert.equal(edits.length, 0);
  exports.animateListEdit(false); assert.equal(edits.length, 1);
  assert.equal(edits[0].duration, 220); assert.equal(edits[0].update.type, 'easeInEaseOut');
});

test('dialog panel scales from .95 with an independent scrim; Reduce Motion removes scale', () => {
  const h = fixture();
  const { DialogPanel, SheetScrim, progress } = h.load('components/MotionModal.tsx', '\nexports.progress=SheetProgress;');
  const opacity = new h.native.Animated.Value(0);
  progress.value = opacity;
  const panelStyle = () => h.render(DialogPanel, {}).props.style[1];
  assert.equal(panelStyle().opacity, opacity);
  assert.deepEqual([...panelStyle().transform[0].scale.outputRange], [.95, 1]);
  assert.equal(h.render(SheetScrim, {}).props.style[1].opacity, opacity);
  h.env.reduced = true;
  assert.equal(panelStyle().transform.length, 0);
  assert.equal(panelStyle().opacity, opacity);
});

test('row press fills the original bounds without adding a transform, including reduced motion', () => {
  for (const reduced of [false, true]) {
    const h = fixture(); h.env.reduced = reduced;
    const { MotionPressable } = h.load('components/MotionPressable.tsx');
    const style = { transform: [{ translateX: 3 }] };
    const row = h.render(MotionPressable, { feedback: 'row', style, children: '外观与品牌', onPress() {} });
    const mask = row.props.children.children[0];
    assert.equal(mask.props.pointerEvents, 'none');
    assert.equal(mask.props.style[0], h.native.StyleSheet.absoluteFillObject);
    for (const down of [true, false]) {
      row.props[down ? 'onPressIn' : 'onPressOut']({});
      h.animations.at(-1)?.finish();
      assert.equal(mask.props.style[1].opacity.value, Number(down));
      assert.equal(h.native.StyleSheet.flatten(row.props.style).transform, style.transform);
    }
    if (reduced) assert.equal(h.animations.length, 0);
  }
});

test('drawer rotates and reveals via one 240ms progress, ignoring invalid measurements', () => {
  const h = fixture();
  const { CollapsibleDrawer } = h.load('components/CollapsibleDrawer.tsx');
  const render = open => h.render(CollapsibleDrawer, { open, header: 'count', children: 'checks' });
  render(false);
  const measure = render(true).children[2].children[0].props.onLayout;
  for (const height of [120, 0, 120.25]) measure({nativeEvent: {layout: {height}}});
  const [, header, body] = render(true).children;
  assert.equal(h.animations.length, 1);
  const { value, config } = h.animations[0];
  assert.equal(config.duration, 240);
  assert.equal(config.easing, 'cubic');
  const rotate = header.children[1].props.style.transform[0].rotate;
  assert.deepEqual([...rotate.outputRange], ['0deg', '180deg']);
  assert.equal(rotate.value, value);
  assert.equal(body.props.style[1].height.a, value);
  assert.equal(body.props.style[1].height.b, 120);
  assert.equal(body.props.style[1].opacity, value);
  assert.equal(body.children[0].children[0].props.style.transform[0].translateY.value, value);
  assert.equal(render(false).children[2].props.pointerEvents, 'none');
  h.animations.at(-1).finish();
  assert.equal(render(false).children[2], false);
});
