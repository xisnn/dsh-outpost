import React, {useEffect, useMemo, useRef, useState} from 'react';
import {StyleSheet, Switch, Text, View} from 'react-native';
import {agentClient, type PackMode, type ToolPack} from '../core/agent';
import {HIG_GROUP_RADIUS, HIG_INSET_MARGIN} from '../design/higLayout';
import {switchColors} from '../design/switchColors';
import {useTheme} from '../design/theme';
import {capsuleContainerStyle, capsuleTextStyle} from '../rurea/capsuleOptics';
import {MotionPressable as Pressable} from './MotionPressable';
import {SlideSegmented} from './SlideSegmented';

const options: Array<{value: PackMode; label: string}> = [
  {value: 'always', label: '常驻'},
  {value: 'catalog', label: '清单'},
  {value: 'off', label: '关闭'},
];

const MODE_BADGE: Record<PackMode, string> = {
  always: '随对话常驻',
  catalog: '按需装卸',
  off: '已停用',
};

export function ToolPackPanel() {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [packs, setPacks] = useState<ToolPack[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState('');
  const version = useRef(0);

  useEffect(() => {
    const id = ++version.current;
    agentClient
      .toolPacks()
      .then(rows => {
        if (id === version.current) setPacks(rows);
      })
      .catch(e => setError(String(e.message)));
    return () => {
      version.current++;
    };
  }, []);

  const change = async (id: string, mode: PackMode) => {
    const request = ++version.current;
    try {
      const rows = await agentClient.setToolPack(id, mode);
      if (request === version.current) {
        setPacks(rows);
        setError('');
      }
    } catch (e) {
      setError(String((e as Error).message));
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.noticeBox}>
        <View style={styles.noticeDot} />
        <Text style={styles.noticeText}>
          {advancedOpen
            ? '常驻随对话加载，清单按需装卸，关闭后立即停用。'
            : '开启后按需加载工具能力，关闭后立即停用。'}
        </Text>
      </View>
      <Pressable
        feedback="row"
        accessibilityRole="button"
        accessibilityLabel={advancedOpen ? '收起工具包高级三态' : '展开工具包高级三态'}
        onPress={() => setAdvancedOpen(v => !v)}
        style={styles.advancedToggle}>
        <Text style={styles.advancedToggleText}>
          {advancedOpen ? '高级 ▾  细粒度三态（常驻 / 清单 / 关闭）' : '高级 ▸  细粒度三态（常驻 / 清单 / 关闭）'}
        </Text>
      </Pressable>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {packs.map(pack => {
        const enabled = pack.mode !== 'off';
        const badgeBg =
          pack.mode === 'always'
            ? tv.colors.brandWash
            : pack.mode === 'catalog'
              ? tv.colors.accentWash
              : tv.colors.dangerWash;
        const badgeColor =
          pack.mode === 'always'
            ? tv.colors.brand
            : pack.mode === 'catalog'
              ? tv.colors.accentBright
              : tv.colors.danger;
        return (
          <View key={pack.id} style={styles.card}>
            <View style={styles.cardHead}>
              <Text style={styles.packTitle}>{pack.label}</Text>
              <View style={[styles.badge, {backgroundColor: badgeBg}]}>
                <Text style={[styles.badgeText, {color: badgeColor}]}>
                  {MODE_BADGE[pack.mode]}
                </Text>
              </View>
              {!advancedOpen ? (
                <Switch
                  value={enabled}
                  onValueChange={next => void change(pack.id, next ? 'catalog' : 'off')}
                  accessibilityLabel={`${enabled ? '停用' : '启用'} ${pack.label}`}
                  {...switchColors(tv.colors, enabled)}
                />
              ) : null}
            </View>
            {advancedOpen ? (
              <SlideSegmented
                compact
                options={options}
                value={pack.mode}
                accessibilityLabel={pack.label}
                onChange={mode => void change(pack.id, mode)}
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: {padding: HIG_INSET_MARGIN, gap: tv.space.md},
    noticeBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.brandWash,
    },
    noticeDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.brand,
      marginTop: 7,
    },
    noticeText: {
      flex: 1,
      color: C.textSecondary,
      fontSize: tv.type.xs + 0.5,
      lineHeight: 20,
    },
    advancedToggle: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    advancedToggleText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '500',
    },
    error: {
      color: C.danger,
      fontSize: tv.type.xs + 0.5,
    },
    card: {
      padding: tv.space.md + 2,
      gap: tv.space.sm + 2,
      backgroundColor: C.surfaceElevated,
      borderRadius: HIG_GROUP_RADIUS,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    cardHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    packTitle: {
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '700',
      flex: 1,
    },
    badge: {
      ...capsuleContainerStyle({height: 24, kind: 'text-only', fontSize: tv.type.micro + 0.5}),
    },
    badgeText: {
      ...capsuleTextStyle(tv.type.micro + 0.5),
      fontWeight: '600',
    },
  });
}
