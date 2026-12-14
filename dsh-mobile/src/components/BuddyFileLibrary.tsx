import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {FlatList, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {agentClient, type AgentDeliverable, type AgentSessionSummary, type AgentWorkspaceFile} from '../core/agent';
import {useTheme} from '../design/theme';
import {OpticalCapsule} from './OpticalCapsule';
import {LibraryOutputCard} from './AgentDeliverableCard';
import {useNavigationInput} from '../nav/NavigationPane';

type FileRow = {output: AgentDeliverable} | {directory: true} | {file: AgentWorkspaceFile};
const firstPaint = 4;
const rowKey = (row: FileRow) => 'output' in row ? 'output:' + row.output.relativePath : 'file' in row ? 'file:' + row.file.path : 'directory';

export function BuddyFileLibrary({active, onOwner, directory, files, renderFile, contentStyle}: {
  active: boolean;
  onOwner: (owner: string) => void;
  directory: React.ReactElement;
  files: AgentWorkspaceFile[];
  renderFile: (file: AgentWorkspaceFile) => React.ReactElement;
  contentStyle: StyleProp<ViewStyle>;
}) {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  const ownsInput = useNavigationInput();
  const {height} = useWindowDimensions();
  const viewportRows = Math.max(firstPaint, Math.ceil((height - 200) / 84) + 1);
  const [expanded, setExpanded] = useState(false);
  const [owners, setOwners] = useState<AgentSessionSummary[]>([]);
  const [owner, setOwner] = useState<string>();
  const [outputs, setOutputs] = useState<AgentDeliverable[]>();
  const selection = useRef(0);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active || owners.length) return;
    let current = true;
    agentClient.sessions().then(state => {
      if (!current) return;
      setOwners(state.sessions.filter(row => row.buddyId === row.id));
      if (selection.current) return;
      const initial = state.sessions.find(row => row.id === state.activeSessionId)?.buddyId ?? 'public';
      setOwner(initial);
      onOwner(initial);
    }).catch(failure => { if (current) setError(String(failure.message)); });
    return () => { current = false; };
  }, [active, onOwner, owners.length]);
  useEffect(() => {
    if (!active || !owner) return;
    const token = selection.current;
    let current = true;
    agentClient.scopedOutputs(owner).then(rows => {
      if (!current || selection.current !== token) return;
      setOutputs(rows);
      setError('');
    }).catch(failure => { if (current && selection.current === token) setError(String(failure.message)); });
    return () => { current = false; };
  }, [active, owner]);
  const choose = useCallback((next: string) => {
    ++selection.current;
    setExpanded(false);
    setOutputs(undefined);
    setError('');
    setOwner(next);
    onOwner(next);
  }, [onOwner]);
  const allData = useMemo((): FileRow[] => outputs || (owner && error) ? [
    ...(outputs ?? []).map(output => ({output})),
    {directory: true},
    ...files.map(file => ({file})),
  ] : [], [outputs, owner, error, files]);
  useEffect(() => {
    if (!active || expanded || viewportRows >= allData.length) return;
    const token = selection.current;
    let frame: number;
    const expand = () => {
      if (token !== selection.current) return;
      if (ownsInput()) setExpanded(true);
      else frame = requestAnimationFrame(expand);
    };
    frame = requestAnimationFrame(expand);
    return () => cancelAnimationFrame(frame);
  }, [active, allData.length, owner, ownsInput, expanded, viewportRows]);
  const visibleData = useMemo(() => expanded || viewportRows >= allData.length ? allData : allData.slice(0, viewportRows), [allData, expanded, viewportRows]);
  const renderRow = useCallback(({item}: {item: FileRow}) => 'output' in item
    ? <LibraryOutputCard deliverable={item.output} /> : 'file' in item ? renderFile(item.file) : directory,
  [directory, renderFile]);
  const header = useMemo(() => <View style={{gap: 8}}>
    <Text accessibilityRole="header" style={{color: colors.text, fontWeight: '700'}}>产出文件库</Text>
    <View style={{flexDirection:'row', flexWrap:'wrap',gap:8}}>{[{id:'public',title:'公共文件库'},...owners].map(o => {
      const selected = owner === o.id;
      return <OpticalCapsule
        key={o.id}
        height={40}
        kind={selected ? 'leading-icon' : 'text-only'}
        leadingGlyph={selected ? '✓' : undefined}
        label={o.title}
        fontSize={12.5}
        accessibilityRole="button"
        accessibilityState={{selected}}
        onPress={() => {if (owner !== o.id) {choose(o.id);}}}
        style={{
          backgroundColor: selected ? colors.brandWash : colors.fillControl,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: selected ? colors.brand : colors.border,
        }}
        textStyle={{color: selected ? colors.brand : colors.text, fontWeight: '600'}}
        glyphStyle={{color: colors.brand}}
      />;
    })}</View>
    {(!outputs?.length || error) && <Text accessibilityLiveRegion="polite" style={{color: colors.textSecondary}}>
      {error || (outputs ? '这个文件库还没有产出。' : '正在读取文件…')}
    </Text>}
  </View>, [choose, colors, error, outputs, owner, owners]);
  return <FlatList
    key={owner ?? 'public'}
    style={{flex: 1}}
    contentContainerStyle={[contentStyle, {paddingBottom: 32 + insets.bottom}]}
    keyboardShouldPersistTaps="handled"
    ListHeaderComponent={header}
    data={visibleData}
    initialNumToRender={firstPaint}
    maxToRenderPerBatch={expanded ? 2 : 1}
    updateCellsBatchingPeriod={16}
    windowSize={2}
    onScrollBeginDrag={() => setExpanded(true)}
    keyExtractor={rowKey}
    renderItem={renderRow}
  />;
}
