import React, { useLayoutEffect, useState } from 'react';
import { Animated, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SETTINGS_PAGES, settingsPageChain, type SettingsPageId } from '../core/settingsPages';
import { useMotionPreference } from '../design/motion';
import { NavigationPane, navigationTiming } from './NavigationPane';

interface PageMotion {
  upper: SettingsPageId;
  lower: SettingsPageId;
  offset: Animated.Value;
  destination: 0 | 1;
}

interface Presentation {
  page: SettingsPageId;
  motion: PageMotion | null;
}

function presentPage(previous: Presentation, page: SettingsPageId, reduced: boolean): Presentation {
  if (reduced) return { page, motion: null };
  const motion = previous.motion;
  if (motion && (page === motion.upper || page === motion.lower)) {
    return { page, motion: { ...motion, destination: page === motion.upper ? 0 : 1 } };
  }
  const returning = settingsPageChain(previous.page).includes(page);
  return {
    page,
    motion: {
      upper: returning ? previous.page : page,
      lower: returning ? page : previous.page,
      offset: new Animated.Value(returning ? 0 : 1),
      destination: returning ? 1 : 0,
    },
  };
}

export function SettingsPageNavigator({ page, active, acceptsInput, children }: {
  page: SettingsPageId;
  active: boolean;
  acceptsInput?: () => boolean;
  children: (page: SettingsPageId) => React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const reduced = useMotionPreference();
  const [presentation, setPresentation] = useState<Presentation>({ page, motion: null });
  if (presentation.page !== page) {
    setPresentation(presentPage(presentation, page, reduced));
  }

  const motion = reduced ? null : presentation.motion;
  useLayoutEffect(() => {
    if (!motion) {
      if (presentation.motion) setPresentation({ page, motion: null });
      return;
    }
    let currentAnimation = true;
    const animation = navigationTiming(motion.offset, motion.destination);
    animation.start(({ finished }) => {
      if (finished && currentAnimation) {
        setPresentation(current => current.motion === motion ? { page: current.page, motion: null } : current);
      }
    });
    return () => {
      currentAnimation = false;
      animation.stop();
    };
  }, [motion, page, presentation.motion]);

  const retained = settingsPageChain(page);
  return (
    <View style={styles.viewport}>
      {SETTINGS_PAGES.map(({ id }) => {
        const upper = motion?.upper === id;
        const lower = motion?.lower === id;
        if (!upper && !lower && !retained.includes(id)) return null;
        const selected = page === id;
        return (
          <NavigationPane
            key={id}
            active={active && selected && !motion}
            acceptsInput={acceptsInput}
            width={width}
            offset={upper ? motion?.offset : undefined}
            coverOffset={lower ? motion?.offset : undefined}
            layoutStyle={upper ? styles.upper : lower || selected ? undefined : styles.hidden}
            testID={'settings-page-' + id}
          >
            {children(id)}
          </NavigationPane>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  upper: { zIndex: 1 },
  hidden: { display: 'none' },
});
