import React, {useState} from 'react';
import {Linking, PermissionsAndroid, Platform, Text, View, type Permission} from 'react-native';
import type {PhoneCapabilities} from '../core/agent';
import {useTheme} from '../design/theme';
import {MotionPressable} from './MotionPressable';
import {useDialog} from './RureaDialog';
import {SectionLabel} from './ui';

export function PhoneDataPermissions({status, refresh}: {status: PhoneCapabilities['phoneData']; refresh: () => Promise<void>}) {
  const {colors, radius, space} = useTheme();
  const showDialog = useDialog();
  const [busy, setBusy] = useState(false);
  const p = PermissionsAndroid.PERMISSIONS;
  const api = Number(Platform.Version);
  const rows = [
    {label: '读取日历', ready: status?.calendarRead, perms: [p.READ_CALENDAR]},
    {label: '创建日程', ready: status?.calendarRead && status.calendarWrite, perms: [p.READ_CALENDAR, p.WRITE_CALENDAR]},
    {label: '检索联系人', ready: status?.contacts, perms: [p.READ_CONTACTS]},
    {label: '读取照片', ready: status?.images, partial: status?.selectedImages, perms: api >= 34
      ? [p.READ_MEDIA_IMAGES, p.READ_MEDIA_VISUAL_USER_SELECTED] : [api >= 33 ? p.READ_MEDIA_IMAGES : p.READ_EXTERNAL_STORAGE]},
  ];
  const settings = () => { void Linking.openSettings().catch(error => showDialog('系统设置', String(error))); };
  async function request(perms: Permission[]) {
    setBusy(true);
    try {
      const result = await PermissionsAndroid.requestMultiple(perms);
      await refresh();
      if (Object.values(result).includes('never_ask_again') && !Object.values(result).includes('granted')) {
        showDialog('管理手机数据权限', '可在系统应用权限中更改此项授权。', [
          {text: '关闭', style: 'cancel'}, {text: '打开系统设置', onPress: settings},
        ]);
      }
    } catch (error) { showDialog('手机数据权限', String(error)); }
    finally { setBusy(false); }
  }
  return <>
    <SectionLabel text="手机数据权限" />
    <View style={{backgroundColor: colors.bgRaised, borderRadius: radius.lg, padding: space.md, gap: space.sm}}>
      {rows.map(row => <MotionPressable key={row.label} feedback="button" accessibilityRole="button" disabled={busy || !status}
        onPress={row.ready ? settings : () => void request(row.perms)}
        style={{flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: space.sm, borderRadius: radius.sm, backgroundColor: colors.fillControl}}>
        <Text style={{flex: 1, color: colors.text, fontWeight: '600'}}>{row.label}</Text>
        <Text style={{color: colors.brand}}>{!status ? '读取中' : row.ready ? '已授权' : row.partial ? '部分照片 · 管理' : '申请权限'}</Text>
      </MotionPressable>)}
      {([['应用使用时长访问', 'android.settings.USAGE_ACCESS_SETTINGS'], ['勿扰模式访问', 'android.settings.NOTIFICATION_POLICY_ACCESS_SETTINGS'],
        ['系统亮度写入权限', 'android.settings.action.MANAGE_WRITE_SETTINGS']] as const).map(([label, action]) =>
        <MotionPressable key={action} accessibilityRole="button" feedback="button" style={{minHeight: 44, justifyContent: 'center'}}
          onPress={() => void Linking.sendIntent(action).catch(e => showDialog(label, String(e)))}><Text style={{color: colors.brand}}>{label}  ›</Text></MotionPressable>)}
      <MotionPressable accessibilityRole="button" feedback="button" onPress={settings} style={{padding: space.sm, minHeight: 44, justifyContent: 'center'}}>
        <Text style={{color: colors.brand}}>打开系统权限设置</Text>
      </MotionPressable>
    </View>
  </>;
}
