import React, {memo, useEffect, useRef, useState} from 'react';
import {Animated, AppState, Easing, Image, Linking, PanResponder, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {MotionPressable as Pressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {isVoiceCallPullGesture, shouldCollapseVoiceCall, voiceCallPullTransform} from '../core/gesturePhysics';
import {callActive, callLabels, callTime, type CallState} from '../core/voiceCall';
import {haptic} from '../design/haptics';
import {useTheme} from '../design/theme';
import {typography} from '../design/typography';
import {continuity, MOTION, useMotionPreference} from '../design/motion';
import {useNav} from '../nav/NavHost';
import {useCall, callCommand, observeCallLevel, startCall} from './voiceCallStore';
import {CallPortrait} from './CallPortrait';
import {useBrandIdentity, useDisplayName} from '../core/useBrand';
import {brandNames, radius} from '../design/tokens';
import {brandArt} from '../core/brandArt';
import {
  getRureaSceneMode,
  importCallBackground,
  loadCallBackground,
  resetCallBackground,
  RUREA_SCENE_OPTIONS,
  saveCallBackground,
  type CallBackgroundSelection,
  type ResolvedRureaScene,
} from './callBackgroundStore';
import {mapVoiceCallStateToLive2D, resolveVoiceCallDarkChrome} from './callLive2DBridge';

const icons = {mute: require('./assets/call-mic.png'), end: require('./assets/call-hangup.png'), speaker: require('./assets/call-speaker.png')};

/** Pure vector pen icon (zero text characters) for the top-bar background switcher. */
function PencilIcon({color}: {color: string}) {
  return <View accessible={false} style={styles.pencilIcon}>
    <View style={[styles.pencilEraser, {backgroundColor: color}]} />
    <View style={styles.pencilGap} />
    <View style={[styles.pencilBody, {backgroundColor: color}]} />
    <View style={[styles.pencilTip, {borderLeftColor: color}]} />
  </View>;
}

function BackgroundSheet({visible, selection, onClose, onSelect, onImport, onReset, importing, error}: {
  visible: boolean;
  selection: CallBackgroundSelection;
  onClose: () => void;
  onSelect: (selection: CallBackgroundSelection) => void;
  onImport: () => void;
  onReset: () => void;
  importing: boolean;
  error: string | null;
}) {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  if (!visible) return null;
  // Lazy loading keeps the call screen's lightweight tree usable in JS-only hosts.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {MotionModal: Modal, SheetPanel, SheetScrim} = require('../components/MotionModal') as typeof import('../components/MotionModal');
  const activeScene = getRureaSceneMode(selection);
  const active = selection.kind === 'custom' ? 'custom' : selection.brand === 'hotaru' ? 'hotaru' : selection.renderMode ?? 'live2d';
  const choices = [
    {id: 'live2d', title: brandNames.rurea, detail: '实时 2.5D', label: 'Rurea · 2.5D 实时立绘', image: require('./assets/call-rurea-v2.jpg')},
    {id: 'static', title: brandNames.rurea, detail: '经典静图', label: 'Rurea · 经典静图', image: brandArt.rurea.callBackground},
    {id: 'hotaru', title: brandNames.hotaru, detail: '樱粉立绘', label: brandNames.hotaru, image: brandArt.hotaru.callBackground},
  ] as const;
  return <Modal transparent visible={visible} animationType="fade" sheet onRequestClose={onClose}>
    <View style={styles.sheetRoot}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭通话背景选择" feedback="none" onPress={onClose} style={StyleSheet.absoluteFill}>
        <SheetScrim color={colors.scrim} />
      </Pressable>
      <SheetPanel style={[styles.sheetPanel, {backgroundColor: colors.bgCard, borderColor: colors.border, paddingBottom: Math.max(insets.bottom + 14, 24)}]}>
        <View style={styles.sheetHandle} />
        <View style={styles.sheetTitleRow}>
          <Text style={[styles.sheetTitle, {color: colors.text}]}>通话背景</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭通话背景选择" feedback="icon" onPress={onClose} style={styles.sheetClose}>
            <Text style={[styles.sheetCloseText, {color: colors.textSecondary}]}>×</Text>
          </Pressable>
        </View>
        <Text style={[styles.sheetHint, {color: colors.textSecondary}]}>选择立绘或导入图片，切换不打断通话</Text>
        <View style={styles.backgroundChoices}>
          {choices.map(({id, title, detail, label, image}) => (
            <Pressable key={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected: active === id}}
              feedback="button" onPress={() => onSelect(id === 'hotaru' ? {kind: 'builtin', brand: 'hotaru'} : {kind: 'builtin', brand: 'rurea', renderMode: id, scene: activeScene})}
              style={[styles.backgroundChoice, {borderColor: active === id ? colors.brand : colors.border, backgroundColor: active === id ? colors.brandWash : colors.bgRaised}]}>
              <Image source={image} resizeMode="cover" style={styles.backgroundPreview} />
              <View style={styles.backgroundChoiceLabel}>
                <Text style={[styles.backgroundName, {color: colors.text}]}>{title}</Text>
                <Text style={{fontSize: 12, color: active === id ? colors.brand : colors.textSecondary}}>{detail}</Text>
              </View>
            </Pressable>
          ))}
        </View>
        {active === 'live2d' && <View style={styles.sceneSection}>
          <Text style={[styles.sceneSectionTitle, {color: colors.textSecondary}]}>Rurea 自然场景</Text>
          <View style={styles.sceneChoices}>
            {RUREA_SCENE_OPTIONS.map(option => {
              const isSelected = activeScene === option.mode;
              return <Pressable
                key={option.mode}
                accessibilityRole="radio"
                accessibilityLabel={option.label}
                accessibilityState={{selected: isSelected, checked: isSelected}}
                feedback="button"
                onPress={() => onSelect({kind: 'builtin', brand: 'rurea', scene: option.mode})}
                style={[styles.sceneChoice, {borderColor: isSelected ? colors.brand : colors.border, backgroundColor: isSelected ? colors.brandWash : colors.bgRaised}]}>
                <Text numberOfLines={1} style={[styles.sceneChoiceTitle, {color: isSelected ? colors.brand : colors.text}]}>{option.label}</Text>
                <Text numberOfLines={1} style={[styles.sceneChoiceHint, {color: colors.textSecondary}]}>{option.hint}</Text>
              </Pressable>;
            })}
          </View>
        </View>}
        <Pressable accessibilityRole="button" accessibilityLabel="导入自定义通话背景" feedback="button" disabled={importing} onPress={onImport} style={[styles.importBackground, {borderColor: colors.borderStrong, backgroundColor: colors.fillControl, opacity: importing ? 0.55 : 1}]}>
          <Text style={[styles.importBackgroundText, {color: colors.text}]}>{importing ? '正在导入…' : '导入自定义图片'}</Text>
          <Text style={[styles.importBackgroundHint, {color: colors.textSecondary}]}>支持 JPG、PNG、WebP 及 GIF 动图，20 MB 以内</Text>
        </Pressable>
        {selection.kind === 'custom' && <View style={[styles.customRow, {backgroundColor: colors.brandWash, borderColor: colors.border}]}>
          <Image source={{uri: selection.uri}} resizeMode="cover" style={styles.customThumb} />
          <View style={styles.customMeta}>
            <Text numberOfLines={1} style={[styles.customBadgeTitle, {color: colors.text}]}>当前自定义背景</Text>
            <Text numberOfLines={1} style={[styles.customBadgeText, {color: colors.brand}]}>{selection.name}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="恢复默认通话背景" feedback="button" onPress={onReset} style={[styles.resetDefaultBtn, {backgroundColor: colors.surfaceElevated, borderColor: colors.border}]}>
            <Text style={[styles.resetDefaultText, {color: colors.text}]}>恢复默认</Text>
          </Pressable>
        </View>}
        {!!error && <Text style={[styles.sheetError, {color: colors.danger}]}>{error}</Text>}
      </SheetPanel>
    </View>
  </Modal>;
}

const Wave = memo(function Wave({state, muted, animate, energy, ink}: {
  state: CallState; muted: boolean; animate: boolean; energy: Animated.Value; ink: string;
}) {
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    phase.setValue(0);
    if (!animate || muted) return;
    const sweep = Animated.loop(Animated.timing(phase, {toValue: 1, duration: state === 'Speaking' ? 1250 : state === 'Thinking' ? 2200 : 3400,
      easing: Easing.linear, useNativeDriver: true, isInteraction: false}));
    sweep.start(); return () => sweep.stop();
  }, [animate, muted, state, phase]);
  // A repeated strip draws all 23 columns in one pass. The measured level sets their amplitude.
  const scaleY = muted || !callActive(state) ? 0.1 : animate ? Animated.add(state === 'Speaking' ? 0.62 : 0.32, Animated.multiply(energy, 0.62)) : 0.49;
  return <View style={styles.wave} importantForAccessibility="no-hide-descendants"><Animated.Image accessible={false} fadeDuration={0}
    source={require('./assets/call-wave.png')} resizeMode="stretch" style={{width: 184, height: 22, tintColor: ink, transform: [
      {translateX: animate && !muted ? phase.interpolate({inputRange: [0, 1], outputRange: [0, -92]}) : 0}, {scaleY}]}} /></View>;
});

export function VoiceCallScreen({focused}: {focused: boolean}) {
  const call = useCall();
  const nav = useNav();
  const dialog = useDialog();
  const {colors, isDark, brand} = useTheme();
  const identity = useBrandIdentity();
  const displayName = useDisplayName();
  const reduced = useMotionPreference();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [size, setSize] = useState({width: window.width, height: window.height});
  const [windowFocused, setWindowFocused] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [savedBackground, setBackground] = useState<CallBackgroundSelection | null>(null);
  const background = savedBackground ?? {kind: 'builtin', brand: identity.brand};
  const [backgroundSheetOpen, setBackgroundSheetOpen] = useState(false);
  const [backgroundImporting, setBackgroundImporting] = useState(false);
  const [backgroundError, setBackgroundError] = useState<string | null>(null);
  const [activeLive2DScene, setActiveLive2DScene] = useState<ResolvedRureaScene | null>(null);
  const [interruptSeq, setInterruptSeq] = useState(0);
  const prevCallStateRef = useRef<CallState>(call.state);
  const audioListenersRef = useRef<Set<(level: number) => void>>(new Set());
  const subscribeAudioLevelRef = useRef((listener: (level: number) => void) => {
    audioListenersRef.current.add(listener);
    return () => { audioListenersRef.current.delete(listener); };
  });
  const activeSceneChangeRef = useRef((scene: ResolvedRureaScene | null) => {
    setActiveLive2DScene(prev => prev === scene ? prev : scene);
  });
  const webGLErrorRef = useRef(() => {
    setActiveLive2DScene(prev => prev === null ? prev : null);
  });
  const live2dMode = mapVoiceCallStateToLive2D(call.state, prevCallStateRef.current);
  useEffect(() => {
    prevCallStateRef.current = call.state;
  }, [call.state]);
  useEffect(() => {
    let live = true;
    void loadCallBackground(identity.brand)
      .then(next => { if (live) setBackground(prev => prev ?? next); })
      .catch(() => { if (live) setBackground(prev => prev ?? {kind: 'builtin', brand: identity.brand}); });
    return () => { live = false; };
  }, [identity.brand]);
  const chooseBackground = (next: CallBackgroundSelection) => {
    setBackground(next);
    setBackgroundError(null);
    void saveCallBackground(next).catch(() => undefined);
    setBackgroundSheetOpen(false);
  };
  const resetBackgroundToDefault = () => {
    setBackground({kind: 'builtin', brand: identity.brand});
    setBackgroundError(null);
    void resetCallBackground(identity.brand).catch(() => undefined);
    setBackgroundSheetOpen(false);
  };
  const importBackground = async () => {
    if (backgroundImporting) return;
    setBackgroundImporting(true);
    setBackgroundError(null);
    try {
      const next = await importCallBackground();
      if (next) { setBackground(next); setBackgroundSheetOpen(false); }
    } catch (error) {
      setBackgroundError(error instanceof Error ? error.message : '导入背景失败');
    } finally {
      setBackgroundImporting(false);
    }
  };
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setForeground(state === 'active'));
    const blur = AppState.addEventListener('blur', () => setWindowFocused(false));
    const focus = AppState.addEventListener('focus', () => setWindowFocused(true));
    return () => { sub.remove(); blur.remove(); focus.remove(); };
  }, []);
  const active = callActive(call.state);
  const animate = !reduced && active && foreground && focused && windowFocused;
  const live2dPaused = !(foreground && focused && windowFocused && call.state !== 'Ended' && call.state !== 'Error');
  const energy = useRef(new Animated.Value(0)).current;
  const observeAudio = active && foreground && focused && windowFocused && !call.muted;
  useEffect(() => {
    if (!observeAudio) { energy.setValue(0); return; }
    const stop = observeCallLevel(call.id, level => {
      if (animate) {
        Animated.timing(energy, {
          toValue: level, duration: 80, useNativeDriver: true, isInteraction: false,
        }).start();
      }
      audioListenersRef.current.forEach(fn => fn(level));
    });
    return () => { stop(); energy.stopAnimation(); };
  }, [energy, call.id, observeAudio, animate]);

  // 立绘区 1:1 向下轻拉微缩并收起回顶部通话横条（严格区分单点打断与顶/底按钮点击）
  const pullY = useRef(new Animated.Value(0)).current;
  const pullScale = useRef(new Animated.Value(1)).current;
  const pullOpacity = useRef(new Animated.Value(1)).current;
  const pullStateRef = useRef({
    topGuard: insets.top + 68,
    bottomGuard: Math.max(200, size.height - 176),
    height: size.height,
    reduced,
    pop: nav.pop,
    dragging: false,
    lastDy: 0,
    running: null as Animated.CompositeAnimation | null,
  });
  pullStateRef.current.topGuard = insets.top + 68;
  pullStateRef.current.bottomGuard = Math.max(200, size.height - 176);
  pullStateRef.current.height = size.height;
  pullStateRef.current.reduced = reduced;
  pullStateRef.current.pop = nav.pop;

  useEffect(() => () => { pullStateRef.current.running?.stop(); }, []);

  const pullPanRef = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!pullPanRef.current && PanResponder?.create) {
    const resetPull = (immediate = false) => {
      pullStateRef.current.running?.stop();
      if (immediate || pullStateRef.current.reduced || typeof Animated.spring !== 'function') {
        pullY.setValue(0);
        pullScale.setValue(1);
        pullOpacity.setValue(1);
        return;
      }
      const anim = Animated.parallel([
        Animated.spring(pullY, {toValue: 0, stiffness: 360, damping: 32, mass: 0.85, overshootClamping: true, useNativeDriver: true}),
        Animated.spring(pullScale, {toValue: 1, stiffness: 360, damping: 32, mass: 0.85, overshootClamping: true, useNativeDriver: true}),
        Animated.timing(pullOpacity, {toValue: 1, duration: 150, easing: continuity, useNativeDriver: true}),
      ]);
      pullStateRef.current.running = anim;
      anim.start();
    };
    pullPanRef.current = PanResponder.create({
      onStartShouldSetPanResponder: (evt) => {
        const y = evt.nativeEvent.pageY;
        return y >= pullStateRef.current.topGuard && y <= pullStateRef.current.bottomGuard;
      },
      onStartShouldSetPanResponderCapture: () => false,
      onMoveShouldSetPanResponderCapture: (evt, g) => {
        const startY = evt.nativeEvent.pageY - g.dy;
        return isVoiceCallPullGesture(startY, g.dx, g.dy, pullStateRef.current.topGuard, pullStateRef.current.bottomGuard);
      },
      onMoveShouldSetPanResponder: (evt, g) => {
        const startY = evt.nativeEvent.pageY - g.dy;
        return isVoiceCallPullGesture(startY, g.dx, g.dy, pullStateRef.current.topGuard, pullStateRef.current.bottomGuard);
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        pullStateRef.current.running?.stop();
        pullStateRef.current.dragging = true;
        pullStateRef.current.lastDy = 0;
      },
      onPanResponderMove: (_evt, g) => {
        if (!pullStateRef.current.dragging) return;
        pullStateRef.current.lastDy = g.dy;
        const t = voiceCallPullTransform(g.dy, pullStateRef.current.height);
        if (!pullStateRef.current.reduced) {
          pullY.setValue(t.translateY);
          pullScale.setValue(t.scale);
        }
        pullOpacity.setValue(t.opacity);
      },
      onPanResponderRelease: (_evt, g) => {
        if (!pullStateRef.current.dragging) return;
        pullStateRef.current.dragging = false;
        if (Math.abs(pullStateRef.current.lastDy) < 1) {
          resetPull(true);
          return;
        }
        if (shouldCollapseVoiceCall(pullStateRef.current.lastDy, g.vy, pullStateRef.current.height)) {
          haptic('tick');
          if (pullStateRef.current.reduced || typeof Animated.timing !== 'function') {
            resetPull(true);
            pullStateRef.current.pop?.();
            return;
          }
          const anim = Animated.parallel([
            Animated.timing(pullY, {toValue: Math.min(220, pullStateRef.current.height * 0.28), duration: MOTION.exit, easing: continuity, useNativeDriver: true}),
            Animated.timing(pullScale, {toValue: 0.88, duration: MOTION.exit, easing: continuity, useNativeDriver: true}),
            Animated.timing(pullOpacity, {toValue: 0, duration: MOTION.exit, easing: continuity, useNativeDriver: true}),
          ]);
          pullStateRef.current.running = anim;
          anim.start(({finished}) => {
            if (finished) {
              pullStateRef.current.pop?.();
              resetPull(true);
            }
          });
          return;
        }
        resetPull(false);
      },
      onPanResponderTerminate: () => {
        if (!pullStateRef.current.dragging) return;
        pullStateRef.current.dragging = false;
        resetPull(false);
      },
    });
  }

  const hotaru = (background.kind === 'builtin' ? background.brand : brand) === 'hotaru';
  const darkChrome = resolveVoiceCallDarkChrome({
    isDark,
    brand: identity.brand,
    background,
    live2dReady: activeLive2DScene !== null,
    activeScene: activeLive2DScene,
  });
  // Ink, accent ink and glass plate are brand- and scene-tuned so the caption, labels and dock
  // keep >=4.5:1 over each wallpaper / WebGL2 backdrop's light or dark treatment.
  const ink = darkChrome ? (hotaru ? '#FFF2F7' : '#FFF5FF') : (hotaru ? '#4A2B3B' : '#43354F');
  const violet = darkChrome ? (hotaru ? '#F7C9D8' : '#E8D8F6') : (hotaru ? '#8A3F63' : '#5F4975');
  const paper = darkChrome ? (hotaru ? 'rgba(42,24,36,0.88)' : 'rgba(35,27,48,0.88)') : (hotaru ? 'rgba(255,248,250,0.88)' : 'rgba(255,250,248,0.86)');
  const paperBorder = darkChrome ? (hotaru ? 'rgba(247,201,216,0.24)' : 'rgba(232,216,246,0.22)') : (hotaru ? 'rgba(160,84,120,0.20)' : 'rgba(110,91,146,0.18)');
  const line = call.partial || call.spokenLine || (call.state === 'Thinking' ? call.captions.at(-1) : '');
  const label = call.muted && call.state === 'Listening' ? '已静音' : callLabels[call.state];
  function control(title: string, action: keyof typeof icons, selected = false) {
    const end = action === 'end';
    const color = end ? '#FFFFFF' : selected ? colors.onBrand : violet;
    return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{selected: end ? undefined : selected, disabled: !active && !end}}
      disabled={!active && !end} feedback="button" style={styles.control} onPress={() => {
        if (end && (!active || !call.id)) { void callCommand('end'); nav.popToRoot(); }
        else void callCommand(action);
      }}>
      <View style={[styles.circle, end && styles.endCircle, {backgroundColor: end ? (hotaru ? '#C25A7C' : '#C96F7C') : selected ? colors.brand : paper,
        borderColor: end ? 'rgba(255,255,255,0.45)' : selected ? colors.brand : paperBorder}]}>
        <Image accessible={false} source={icons[action]} style={{width: end ? 30 : 24, height: end ? 30 : 24, tintColor: color}} />
        {action === 'mute' && selected && <View style={[styles.slash, {backgroundColor: color}]} />}
      </View>
      <Text style={[styles.buttonLabel, {color: ink}]}>{title}</Text>
    </Pressable>;
  }
  const fog = darkChrome ? (hotaru ? 'linear-gradient(to bottom, transparent, rgba(26,14,24,0.93))' : 'linear-gradient(to bottom, transparent, rgba(22,16,32,0.92))')
    : (hotaru ? 'linear-gradient(to bottom, transparent, rgba(253,244,246,0.97))' : 'linear-gradient(to bottom, transparent, rgba(250,243,242,0.96))');
  const maybeAnimatedView = Animated.View as typeof Animated.View | undefined;
  const AnimatedView = maybeAnimatedView ?? View;
  const pullMotionStyle = maybeAnimatedView
    ? {
        opacity: pullOpacity,
        transform: reduced ? [] : [{translateY: pullY}, {scale: pullScale}],
      }
    : undefined;
  return <AnimatedView
    {...(pullPanRef.current ? pullPanRef.current.panHandlers : undefined)}
    onLayout={({nativeEvent: {layout}}) => setSize(prev => prev.width === layout.width && prev.height === layout.height ? prev : {width: layout.width, height: layout.height})}
    style={[styles.page, {backgroundColor: colors.bg}, pullMotionStyle]}>
    <CallPortrait
      {...size}
      dark={isDark}
      animate={animate}
      energy={energy}
      brand={identity.brand}
      background={background}
      backgroundPending={!savedBackground}
      callState={call.state}
      live2dMode={live2dMode}
      paused={live2dPaused}
      reducedMotion={reduced}
      interruptSeq={interruptSeq}
      audioLevelSource={subscribeAudioLevelRef.current}
      onActiveSceneChange={activeSceneChangeRef.current}
      onWebGLError={webGLErrorRef.current}
    />
    <View style={[styles.header, {paddingTop: insets.top + 4}]}>
      <View style={styles.headerSide}>
        <Pressable accessibilityRole="button" accessibilityLabel="更多通话选项" feedback="icon" style={styles.topButton} onPress={() => dialog('通话字幕',
          [...call.captions.map(entry => entry.replace(/^Rurea · /, () => displayName + ' · ')), call.partial, call.status]
            .filter(Boolean).join('\n\n') || '说话后，可以在这里回看本次通话的字幕。',
          [{text: '关闭', style: 'cancel'}, {text: '语音与通话', onPress: () => nav.push('SpeechSettings')}, {text: '回到聊天', onPress: nav.pop}])}>
          <View style={[styles.topDisc, styles.dots, {backgroundColor: paper, borderColor: paperBorder}]}>{[0, 1, 2].map(i => <View key={i} style={[styles.dot, {backgroundColor: ink}]} />)}</View>
        </Pressable>
        <View style={styles.headerSpacer} />
      </View>
      <View style={styles.titleBlock}>
        <View style={styles.wordmark}><Text style={[styles.title, {color: ink}]} numberOfLines={1}>{displayName}</Text><Text accessible={false} style={[styles.star, {color: violet}]}>✧</Text></View>
        <Wave state={call.state} muted={call.muted} animate={animate} energy={energy} ink={violet} />
        <View style={styles.stateRow}><Text accessibilityLiveRegion="polite" style={[styles.state, {color: ink}]}>{label}</Text>
          <Text style={[styles.time, {color: ink}]}>{callTime(call.elapsed)}</Text></View>
      </View>
      <View style={styles.headerSide}>
        <Pressable accessibilityRole="button" accessibilityLabel="切换通话背景" feedback="icon" onPress={() => { setBackgroundError(null); setBackgroundSheetOpen(true); }} style={styles.topButton}>
          <View style={[styles.topDisc, {backgroundColor: paper, borderColor: paperBorder}]}><PencilIcon color={ink} /></View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="收起通话" feedback="icon" onPress={nav.pop} style={styles.topButton}>
          <View style={[styles.topDisc, {backgroundColor: paper, borderColor: paperBorder}]}><View style={[styles.chevron, {borderColor: ink}]} /></View>
        </Pressable>
      </View>
      <BackgroundSheet visible={backgroundSheetOpen} selection={background} onClose={() => setBackgroundSheetOpen(false)} onSelect={chooseBackground} onImport={() => void importBackground()} onReset={resetBackgroundToDefault} importing={backgroundImporting} error={backgroundError} />
    </View>
    <Pressable accessibilityRole="button" accessible={call.state === 'Speaking' || call.state === 'Thinking'} accessibilityLabel="打断播报" disabled={call.state !== 'Speaking' && call.state !== 'Thinking'}
      onPress={() => { setInterruptSeq(seq => seq + 1); void callCommand('interrupt'); }} feedback="none" style={styles.portraitTarget} />
    <View style={[styles.footer, {paddingBottom: Math.max(20, insets.bottom + 10), experimental_backgroundImage: fog}]} pointerEvents="box-none">
      {call.state === 'Error' ? <View style={[styles.caption, {backgroundColor: paper, borderColor: paperBorder}]}>
        <Text style={[styles.subtitle, {color: ink}]}>{call.status}</Text>
        <View style={styles.recovery}>
          <Pressable accessibilityRole="button" feedback="button" onPress={() => call.status.includes('离线语音包') ? nav.push('SpeechSettings') : void Linking.openSettings()} style={[styles.recoveryBtn, {backgroundColor: colors.brandWash}]}>
            <Text style={{color: violet, fontWeight: '600', fontSize: 13}}>{call.status.includes('离线语音包') ? '安装语音包' : '去设置'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" feedback="button" onPress={() => void startCall()} style={[styles.recoveryBtn, {backgroundColor: colors.brand}]}>
            <Text style={{color: colors.onBrand, fontWeight: '600', fontSize: 13}}>就地重试</Text>
          </Pressable>
        </View>
      </View> : (!!line || !!call.status) && <View style={[styles.caption, {backgroundColor: paper, borderColor: paperBorder}]}>
        {!!call.status && <View style={[styles.statusPill, {backgroundColor: colors.brandWash}]}>
          <Text style={[styles.statusPillText, {color: violet}]}>{call.status}</Text>
        </View>}
        {!!line && <Text numberOfLines={3} ellipsizeMode="tail" style={[styles.subtitle, {color: ink}]}>{line}</Text>}
        {call.status?.includes('离线语音包') && call.state === 'Listening' && <Pressable accessibilityRole="button" feedback="button"
          onPress={() => nav.push('SpeechSettings')} style={styles.packLink}><Text style={{color: violet}}>安装离线语音包  ›</Text></Pressable>}
      </View>}
      <View style={styles.buttons}>{control('静音', 'mute', call.muted)}{control('挂断', 'end')}{control('扬声器', 'speaker', call.speaker)}</View>
    </View>
  </AnimatedView>;
}

const styles = StyleSheet.create({
  page: {flex: 1, overflow: 'hidden'},
  header: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingHorizontal: 10},
  headerSide: {flexDirection: 'row', alignItems: 'center'},
  headerSpacer: {width: 44, height: 44},
  topButton: {minWidth: 44, minHeight: 44, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center'},
  topDisc: {width: 34, height: 34, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center'},
  pencilIcon: {width: 18, height: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', transform: [{rotate: '-45deg'}]},
  pencilEraser: {width: 2.5, height: 4.5, borderTopLeftRadius: 1.5, borderBottomLeftRadius: 1.5, opacity: 0.72},
  pencilGap: {width: 1, height: 4.5},
  pencilBody: {width: 8.5, height: 4.5},
  pencilTip: {width: 0, height: 0, borderTopWidth: 2.25, borderBottomWidth: 2.25, borderLeftWidth: 4, borderTopColor: 'transparent', borderBottomColor: 'transparent'},
  chevron: {width: 11, height: 11, borderRightWidth: 1.8, borderBottomWidth: 1.8, transform: [{rotate: '45deg'}], marginTop: -3},
  titleBlock: {alignItems: 'center', flexShrink: 1, paddingTop: 9}, wordmark: {alignItems: 'center', justifyContent: 'center'},
  title: {...typography.display, fontSize: 40, lineHeight: 48}, star: {position: 'absolute', right: -19, top: 0, fontSize: 21},
  dots: {flexDirection: 'row', gap: 3}, dot: {width: 3.5, height: 3.5, borderRadius: 2}, wave: {width: 92, height: 23, overflow: 'hidden', justifyContent: 'center'},
  stateRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap'}, state: {fontSize: 14, fontWeight: '600'}, time: {fontSize: 14, fontVariant: ['tabular-nums']},
  portraitTarget: {flex: 1}, footer: {paddingTop: 24, paddingHorizontal: 18, alignItems: 'center'}, buttons: {width: '100%', maxWidth: 360, flexDirection: 'row', alignItems: 'flex-end'},
  control: {flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 8}, circle: {width: 58, height: 58, borderRadius: 29, borderWidth: 1, alignItems: 'center', justifyContent: 'center'},
  endCircle: {width: 66, height: 66, borderRadius: 33}, slash: {position: 'absolute', width: 27, height: 2, transform: [{rotate: '45deg'}]},
  buttonLabel: {fontSize: 13.5, fontWeight: '600'},
  caption: {maxWidth: 440, width: '100%', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, marginBottom: 16, gap: 6},
  statusPill: {alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999},
  statusPillText: {fontSize: 12, fontWeight: '600'},
  subtitle: typography.body,
  recovery: {flexDirection: 'row', gap: 10, marginTop: 6},
  packLink: {minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center'},
  recoveryBtn: {flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12},
  sheetRoot: {flex: 1, justifyContent: 'flex-end'},
  sheetPanel: {borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20, paddingTop: 10, minHeight: 300},
  sheetHandle: {width: 38, height: 4, borderRadius: 2, backgroundColor: 'rgba(128,128,128,0.45)', alignSelf: 'center', marginBottom: 12},
  sheetTitleRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  sheetTitle: {fontSize: 20, fontWeight: '700'}, sheetClose: {minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center'},
  sheetCloseText: {fontSize: 30, lineHeight: 32, fontWeight: '300'}, sheetHint: {fontSize: 13, marginBottom: 14},
  backgroundChoices: {flexDirection: 'row', gap: 8},
  backgroundChoice: {flex: 1, borderRadius: 16, borderWidth: 2, overflow: 'hidden'}, backgroundPreview: {width: '100%', height: 124},
  backgroundChoiceLabel: {minHeight: 52, gap: 2, alignItems: 'center', justifyContent: 'center'},
  backgroundName: {fontSize: 14, fontWeight: '600'},
  sceneSection: {marginTop: 14, gap: 8},
  sceneSectionTitle: {fontSize: 12, fontWeight: '600'},
  sceneChoices: {flexDirection: 'row', gap: 8},
  sceneChoice: {flex: 1, minHeight: 54, borderRadius: 12, borderWidth: 1.5, paddingHorizontal: 8, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', gap: 2},
  sceneChoiceTitle: {fontSize: 13, fontWeight: '700'},
  sceneChoiceHint: {fontSize: 10.5},
  importBackground: {marginTop: 16, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 12, minHeight: 52},
  importBackgroundText: {fontSize: 15, fontWeight: '600'}, importBackgroundHint: {fontSize: 12, marginTop: 3},
  customRow: {marginTop: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 10},
  customThumb: {width: 44, height: 44, borderRadius: 10},
  customMeta: {flex: 1, gap: 2},
  customBadgeTitle: {fontSize: 12, fontWeight: '600'},
  customBadgeText: {fontSize: 12},
  resetDefaultBtn: {minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center'},
  resetDefaultText: {fontSize: 13, fontWeight: '600'},
  sheetError: {fontSize: 12, marginTop: 8},
});
