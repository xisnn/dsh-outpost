import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { BuddyFileLibrary } from '../components/BuddyFileLibrary';
import { AgentDeliverableCard } from '../components/AgentDeliverableCard';
import { MarkdownView } from '../components/MarkdownView';
import { MotionModal as Modal } from '../components/MotionModal';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { copyTextToClipboard } from '../components/clipboard';
import { useTheme } from '../design/theme';
import { agentClient, type AgentWorkspaceFile } from '../core/agent';
import { formatShortTime } from '../core/agentPersistence';
import { formatFileSize } from '../core/agentSkills';
import type { WorkspaceStyles } from './AgentWorkspaceStyles';

export interface WorkspaceFilesActions {
  openNewFile: () => void;
}

export function AgentWorkspaceFilesTab({
  active,
  visible,
  styles,
  actionsRef,
  onOwnerReadyChange,
  onError,
  onToast,
}: {
  active: boolean;
  visible: boolean;
  styles: WorkspaceStyles;
  actionsRef: React.MutableRefObject<WorkspaceFilesActions | null>;
  onOwnerReadyChange: (ready: boolean) => void;
  onError: (message: string | null) => void;
  onToast: (message: string) => void;
}) {
  const showDialog = useDialog();
  const tv = useTheme();
  const [cwd, setCwd] = useState<string>('');
  const [files, setFiles] = useState<AgentWorkspaceFile[]>([]);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileOwner, setFileOwner] = useState<string>();
  const fileRevision = useRef(0);
  const currentOwner = useRef<string | undefined>(undefined);
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [filePathInput, setFilePathInput] = useState('');
  const [fileContentInput, setFileContentInput] = useState('');
  const [fileIsNew, setFileIsNew] = useState(false);
  const [filePreviewMode, setFilePreviewMode] = useState(true);

  const scopePath = useCallback(
    (path: string) => (fileOwner ? '@library/' + fileOwner + '/' + path : path),
    [fileOwner],
  );

  const selectOwner = useCallback(
    (owner: string) => {
      if (currentOwner.current === owner) return;
      ++fileRevision.current;
      currentOwner.current = owner;
      setFileOwner(owner);
      onOwnerReadyChange(Boolean(owner));
      setCwd('');
      setFiles([]);
      setFileModalOpen(false);
      onError(null);
    },
    [onError, onOwnerReadyChange],
  );

  const loadFiles = useCallback(
    async (dir: string) => {
      if (currentOwner.current !== fileOwner || !fileOwner) return;
      const revision = ++fileRevision.current;
      setFileBusy(true);
      try {
        const list = await agentClient.listWorkspaceFiles(scopePath(dir) || null);
        if (revision !== fileRevision.current || currentOwner.current !== fileOwner) return;
        setFiles(list);
        setCwd(dir);
        onError(null);
      } catch (failure) {
        if (revision === fileRevision.current) onError(String((failure as Error)?.message ?? failure));
      } finally {
        if (revision === fileRevision.current) setFileBusy(false);
      }
    },
    [fileOwner, onError, scopePath],
  );

  useEffect(() => {
    if (!active || !visible) return;
    void loadFiles(cwd);
    return () => {
      ++fileRevision.current;
    };
  }, [active, visible, loadFiles]);

  const openFile = useCallback(
    async (item: AgentWorkspaceFile) => {
      if (item.isDirectory) {
        void loadFiles(item.path);
        return;
      }
      const revision = ++fileRevision.current;
      setFileBusy(true);
      try {
        const doc = await agentClient.readWorkspaceFile(scopePath(item.path));
        if (revision !== fileRevision.current || currentOwner.current !== fileOwner) return;
        setFilePathInput(doc.path);
        setFileContentInput(doc.content);
        setFileIsNew(false);
        setFilePreviewMode(true);
        setFileModalOpen(true);
        onError(null);
      } catch (failure) {
        if (revision === fileRevision.current) onError(String((failure as Error)?.message ?? failure));
      } finally {
        if (revision === fileRevision.current) setFileBusy(false);
      }
    },
    [fileOwner, loadFiles, onError, scopePath],
  );

  const openNewFile = useCallback(() => {
    const prefix = cwd ? `${cwd}/` : '';
    setFilePathInput(`${prefix}note-${Date.now().toString().slice(-4)}.md`);
    setFileContentInput('# 新笔记\n\n- ');
    setFileIsNew(true);
    setFilePreviewMode(false);
    setFileModalOpen(true);
  }, [cwd]);

  actionsRef.current = { openNewFile };

  const saveFile = useCallback(async () => {
    const cleanPath = filePathInput.trim();
    if (!cleanPath) {
      onError('请输入相对文件路径');
      return;
    }
    if (currentOwner.current !== fileOwner) return;
    const revision = ++fileRevision.current;
    setFileBusy(true);
    try {
      await agentClient.writeWorkspaceFile(scopePath(cleanPath), fileContentInput);
      if (revision !== fileRevision.current) return;
      setFileModalOpen(false);
      onToast(`已保存 ${cleanPath}`);
      await loadFiles(cwd);
    } catch (failure) {
      if (revision === fileRevision.current) onError(String((failure as Error)?.message ?? failure));
    } finally {
      if (revision === fileRevision.current) setFileBusy(false);
    }
  }, [cwd, fileContentInput, fileOwner, filePathInput, loadFiles, onError, onToast, scopePath]);

  const confirmDeleteFile = useCallback(
    (target: string) => {
      if (!target) return;
      showDialog('删除工作区文件', `确认删除「${target}」？此操作不可恢复。`, [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              if (currentOwner.current !== fileOwner) return;
              const revision = ++fileRevision.current;
              setFileBusy(true);
              try {
                await agentClient.deleteWorkspaceFile(scopePath(target));
                if (revision !== fileRevision.current) return;
                setFileModalOpen(false);
                onToast(`已删除 ${target}`);
                await loadFiles(cwd);
              } catch (failure) {
                if (revision === fileRevision.current) onError(String((failure as Error)?.message ?? failure));
              } finally {
                if (revision === fileRevision.current) setFileBusy(false);
              }
            })();
          },
        },
      ]);
    },
    [cwd, fileOwner, loadFiles, onError, onToast, scopePath, showDialog],
  );

  const parentDir = cwd.includes('/') ? cwd.slice(0, cwd.lastIndexOf('/')) : '';

  return (
    <>
      {visible ? (
        <BuddyFileLibrary
          active={active}
          onOwner={selectOwner}
          files={files}
          contentStyle={styles.scrollContent}
          directory={
            <View style={styles.section}>
              <View style={styles.pathBar}>
                <Text style={styles.pathText} numberOfLines={1}>
                  目录：{cwd ? `/${cwd}` : '/（工作区根目录）'}
                </Text>
                {cwd ? (
                  <Pressable
                    onPress={() => void loadFiles(parentDir)}
                    accessibilityRole="button"
                    accessibilityLabel="返回上级目录"
                    hitSlop={{ top: 4, bottom: 4 }}
                    style={styles.smallPill}
                  >
                    <Text style={styles.smallPillText}>返回上级</Text>
                  </Pressable>
                ) : null}
              </View>

              {files.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyTitle}>
                    {fileBusy ? '正在读取工作区…' : '当前目录为空'}
                  </Text>
                  <Text style={styles.emptyHint}>
                    可点击右上角「＋ 新建」创建离线 Markdown 笔记或供 Agent 读取的文档。
                  </Text>
                </View>
              ) : null}
            </View>
          }
          renderFile={(item) => {
            const extension = /\.([^.]+)$/.exec(item.name.toLowerCase())?.[1];
            if (!item.isDirectory && (extension === 'docx' || extension === 'xlsx' || extension === 'pptx' || extension === 'pdf')) {
              return (
                <AgentDeliverableCard
                  key={item.path}
                  deliverable={{
                    relativePath: scopePath(item.path),
                    name: item.name,
                    kind: extension,
                    sizeBytes: item.size,
                    summary: extension === 'pdf'
                      ? 'PDF 文档'
                      : item.updatedAt ? `更新 ${formatShortTime(item.updatedAt)}` : '',
                  }}
                  onDelete={() => confirmDeleteFile(item.path)}
                />
              );
            }
            return (
              <Pressable
                key={item.path}
                onPress={() => void openFile(item)}
                accessibilityRole="button"
                accessibilityLabel={`${item.isDirectory ? '打开目录' : '查看文件'} ${item.name}`}
                style={styles.itemCard}
              >
                <View style={styles.itemIconBox}>
                  <Text style={styles.itemIcon}>{item.isDirectory ? '📁' : '📄'}</Text>
                </View>
                <View style={styles.itemMain}>
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.itemMeta}>
                    {item.isDirectory ? '目录' : formatFileSize(item.size)}
                    {item.updatedAt ? ` · ${formatShortTime(item.updatedAt)}` : ''}
                  </Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Pressable>
            );
          }}
        />
      ) : null}

      {/* 文件查看 / 编辑 Modal */}
      <Modal
        visible={fileModalOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setFileModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {fileIsNew ? '新建工作区文件' : filePathInput}
              </Text>
              <Pressable
                onPress={() => setFileModalOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="关闭文件弹窗"
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>

            {fileIsNew ? (
              <TextInput
                value={filePathInput}
                onChangeText={setFilePathInput}
                placeholder="相对路径（如 notes/todo.md）"
                placeholderTextColor={tv.colors.textTertiary}
                style={styles.input}
                autoCapitalize="none"
              />
            ) : (
              <View style={styles.modeRow}>
                <Pressable
                  onPress={() => setFilePreviewMode(true)}
                  style={[styles.presetChip, filePreviewMode ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetText, filePreviewMode ? styles.presetTextActive : null]}>
                    Markdown 预览
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setFilePreviewMode(false)}
                  style={[styles.presetChip, !filePreviewMode ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetText, !filePreviewMode ? styles.presetTextActive : null]}>
                    编辑源码
                  </Text>
                </Pressable>
              </View>
            )}

            <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
              {filePreviewMode && !fileIsNew ? (
                <MarkdownView text={fileContentInput} inset={false} />
              ) : (
                <TextInput
                  value={fileContentInput}
                  onChangeText={setFileContentInput}
                  multiline
                  textAlignVertical="top"
                  placeholder="输入文本或 Markdown 内容…"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.editorInput}
                />
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => {
                  copyTextToClipboard(fileContentInput);
                  onToast('已复制文件内容');
                }}
                hitSlop={{ top: 4, bottom: 4 }}
                style={styles.secondaryMiniBtn}
              >
                <Text style={styles.secondaryMiniText}>复制</Text>
              </Pressable>
              {!fileIsNew ? (
                <Pressable accessibilityRole="button" onPress={() => confirmDeleteFile(filePathInput.trim())} hitSlop={{ top: 4, bottom: 4 }} style={styles.dangerMiniBtn}>
                  <Text style={styles.dangerMiniText}>删除</Text>
                </Pressable>
              ) : null}
              {(!filePreviewMode || fileIsNew) ? (
                <Pressable
                  onPress={() => void saveFile()}
                  disabled={fileBusy}
                  hitSlop={{ top: 4, bottom: 4 }}
                  style={styles.primaryMiniBtn}
                >
                  <Text style={styles.primaryMiniText}>
                    {fileBusy ? '保存中…' : '保存文件'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
