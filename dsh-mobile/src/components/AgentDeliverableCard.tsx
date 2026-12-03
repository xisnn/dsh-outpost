import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { agentClient, type AgentDeliverable } from '../core/agent';
import { localConfiguration } from '../core/localConfiguration';
import { useDialog } from './RureaDialog';
import { formatFileSize } from '../core/agentSkills';
import { useTheme } from '../design/theme';
import { AgentPptPreviewModal } from './AgentPptPreviewModal';
import { DocumentViewer } from './DocumentViewer';
import { MotionPressable as Pressable } from './MotionPressable';

const FORMAT_LABEL: Record<AgentDeliverable['kind'], string> = {
  file: '文件',
  docx: 'Word',
  xlsx: 'Excel',
  pptx: 'PowerPoint',
  pdf: 'PDF',
};

const DOCUMENT_ACTIONS = [
  { id: 'save', label: '保存到手机', pending: '正在保存…', failure: '保存失败' },
  { id: 'share', label: '分享', pending: '正在准备分享…', failure: '分享失败' },
  { id: 'open', label: '其他应用打开', pending: '正在打开…', failure: '打开失败' },
] as const;

type DocumentAction = (typeof DOCUMENT_ACTIONS)[number];
type PreviewHandler = (deliverable: AgentDeliverable) => void;

export const AgentDeliverableList = React.memo(function AgentDeliverableList({
  deliverables,
  onPreview,
}: {
  deliverables?: readonly AgentDeliverable[];
  onPreview?: PreviewHandler;
}) {
  const tv = useTheme();
  if (!deliverables?.length) return null;
  return (
    <View style={{ marginTop: tv.space.sm, gap: tv.space.sm }}>
      {deliverables.map((deliverable) => (
        <AgentDeliverableCard
          key={deliverable.relativePath}
          deliverable={deliverable}
          onPreview={onPreview}
        />
      ))}
    </View>
  );
});

export function AgentDeliverableCard({
  deliverable,
  onPreview,
  onDelete,
}: {
  deliverable: AgentDeliverable;
  onPreview?: PreviewHandler;
  onDelete?: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const { kind, name, relativePath, sizeBytes, summary, pageCount, pageSize } = deliverable;
  const { pending, feedback, runAction } = useDocumentActions(relativePath);
  const dialog = useDialog();
  const [content, setContent] = useState<{image?: string; text?: string} | null>(null);
  if (kind === 'file') return <View style={styles.card}>
    <Pressable accessibilityRole="button" accessibilityLabel={'预览 ' + name} style={styles.previewIdentity}
      onPress={() => content ? setContent(null) : void localConfiguration.preview(relativePath).then(setContent).catch(e => dialog('预览文件', String(e)))}>
      <View style={styles.header}><Text style={[styles.badge, styles.badgeText]}>{name.includes('.') ? name.split('.').pop()?.toUpperCase() : '文件'}</Text>
        <Text style={[styles.name, styles.identity]} numberOfLines={2}>{name}</Text><Text style={styles.detail}>{formatFileSize(sizeBytes)}</Text></View></Pressable>
    {content?.image && <Image accessibilityLabel={name} resizeMode="contain" source={{uri: content.image}} style={{height: 220, width: '100%'}} />}
    {content?.text != null && <Text selectable style={styles.detail}>{content.text || '空文件'}</Text>}
    {onDelete && <Pressable accessibilityRole="button" style={styles.button} onPress={onDelete}><Text style={styles.buttonLabel}>删除文件</Text></Pressable>}
  </View>;
  const detail = kind === 'pdf'
    ? [summary || (pageCount ? `PDF 文档 · ${pageCount} 页` : ''), pageSize].filter(Boolean).join(' · ')
    : summary;

  const preview = () => {
    if (onPreview) onPreview(deliverable);
    else setPreviewOpen(true);
  };
  const identity = (
    <>
      <Text style={styles.name} numberOfLines={2} accessibilityLabel={name}>
        {name}
      </Text>
      <Text style={styles.detail}>{formatFileSize(sizeBytes)}</Text>
    </>
  );

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={[
          styles.badge,
          kind === 'xlsx' && styles.excelBadge,
          kind === 'pptx' && styles.pptBadge,
          kind === 'pdf' && styles.pdfBadge,
        ]}>
          <Text style={[
            styles.badgeText,
            kind === 'xlsx' && styles.excelBadgeText,
            kind === 'pptx' && styles.pptBadgeText,
            kind === 'pdf' && styles.pdfBadgeText,
          ]}>
            {FORMAT_LABEL[kind]}
          </Text>
        </View>
        {kind === 'pptx' || kind === 'pdf' ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`查看文件 ${name}`}
            onPress={preview}
            style={[styles.identity, styles.previewIdentity]}
          >
            {identity}
          </Pressable>
        ) : <View style={styles.identity}>{identity}</View>}
      </View>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      <DocumentActions
        name={name}
        styles={styles}
        pending={pending}
        feedback={feedback}
        runAction={runAction}
        onDelete={onDelete}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`预览 ${name}`}
          onPress={preview}
          style={[styles.button, styles.previewButton]}
        >
          <Text style={[styles.buttonLabel, styles.previewLabel]}>预览</Text>
        </Pressable>
      </DocumentActions>
      {previewOpen ? (
        <AgentDeliverablePreview deliverable={deliverable} onClose={() => setPreviewOpen(false)} />
      ) : null}
    </View>
  );
}

function useDocumentActions(relativePath: string) {
  const [pending, setPending] = useState<DocumentAction | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const actionInFlight = useRef(false);

  const runAction = async (action: DocumentAction) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setPending(action);
    setFeedback(null);
    try {
      let text: string;
      switch (action.id) {
        case 'save': {
          const saved = await agentClient.saveWorkspaceDocument(relativePath);
          text = `已保存 ${saved.name} · ${saved.location}`;
          break;
        }
        case 'share':
          await agentClient.shareWorkspaceDocument(relativePath);
          text = '已打开系统分享面板';
          break;
        case 'open':
          await agentClient.openWorkspaceDocument(relativePath);
          text = '已交给系统打开';
          break;
      }
      setFeedback({ text, error: false });
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : String(failure ?? '');
      setFeedback({ text: reason ? `${action.failure}：${reason}` : action.failure, error: true });
    } finally {
      actionInFlight.current = false;
      setPending(null);
    }
  };

  return { pending, feedback, runAction };
}

function DocumentActions({
  name,
  styles,
  pending,
  feedback,
  runAction,
  onDelete,
  children,
}: ReturnType<typeof useDocumentActions> & {
  name: string;
  styles: ReturnType<typeof makeStyles>;
  onDelete?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <>
      <View style={styles.actions}>
        {children}
        {DOCUMENT_ACTIONS.map((action) => (
          <Pressable
            key={action.id}
            accessibilityRole="button"
            accessibilityLabel={`${action.label} ${name}`}
            accessibilityState={{ disabled: pending !== null, busy: pending?.id === action.id }}
            disabled={pending !== null}
            onPress={() => void runAction(action)}
            style={[styles.button, pending !== null && styles.disabled]}
          >
            <Text style={styles.buttonLabel}>{action.label}</Text>
          </Pressable>
        ))}
        {onDelete ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`删除 ${name}`}
            accessibilityState={{ disabled: pending !== null }}
            disabled={pending !== null}
            onPress={onDelete}
            style={[styles.button, styles.deleteButton, pending !== null && styles.disabled]}
          >
            <Text style={[styles.buttonLabel, styles.error]}>删除</Text>
          </Pressable>
        ) : null}
      </View>
      {pending || feedback ? (
        <Text
          role={feedback?.error ? 'alert' : undefined}
          accessibilityLiveRegion={feedback?.error ? 'assertive' : 'polite'}
          style={[styles.detail, feedback?.error && styles.error]}
        >
          {pending?.pending ?? feedback?.text}
        </Text>
      ) : null}
    </>
  );
}

export function AgentDeliverablePreview({
  deliverable,
  onClose,
}: {
  deliverable: AgentDeliverable;
  onClose: () => void;
}) {
  const { kind, name, relativePath } = deliverable;
  const readBytes = useCallback(() => agentClient.readWorkspaceDocument(relativePath), [relativePath]);
  if (kind === 'pptx' || kind === 'pdf') {
    return <DocumentPreviewWithActions key={relativePath} deliverable={deliverable} onClose={onClose} />;
  }
  return (
    <DocumentViewer
      visible
      file={{ uri: relativePath, name }}
      readBytes={readBytes}
      onClose={onClose}
    />
  );
}

function DocumentPreviewWithActions({ deliverable, onClose }: {
  deliverable: AgentDeliverable;
  onClose: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const { name, relativePath } = deliverable;
  const actions = useDocumentActions(relativePath);
  const actionBar = <DocumentActions name={name} styles={styles} {...actions} />;

  if (deliverable.kind === 'pdf') {
    const { AgentPdfViewerModal } = require('./AgentPdfViewerModal') as typeof import('./AgentPdfViewerModal');
    return <AgentPdfViewerModal visible file={deliverable} onClose={onClose} actions={actionBar} />;
  }
  return (
    <AgentPptPreviewModal name={name} relativePath={relativePath} onClose={onClose} actions={actionBar} />
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    card: {
      backgroundColor: C.bgRaised,
      borderColor: C.border,
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      gap: tv.space.sm,
      padding: tv.space.md,
    },
    header: { flexDirection: 'row', alignItems: 'center', gap: tv.space.sm },
    badge: {
      backgroundColor: C.accentWash,
      borderRadius: tv.radius.sm,
      paddingHorizontal: tv.space.sm,
      paddingVertical: tv.space.xs,
      maxWidth: '44%',
    },
    badgeText: { color: C.accentBright, fontSize: tv.type.xs, fontWeight: tv.weight.semibold },
    excelBadge: { backgroundColor: C.successWash },
    excelBadgeText: { color: C.textSecondary },
    pptBadge: { backgroundColor: C.brandWash },
    pptBadgeText: { color: C.text },
    pdfBadge: { backgroundColor: C.dangerWash },
    pdfBadgeText: { color: C.danger },
    identity: { flex: 1, minWidth: 0, gap: 2 },
    previewIdentity: { minHeight: 48, justifyContent: 'center' },
    name: { color: C.text, fontSize: tv.type.sm, fontWeight: tv.weight.semibold },
    detail: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: tv.space.xs },
    button: {
      minHeight: 48,
      minWidth: 48,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: tv.space.sm,
      paddingVertical: tv.space.xs,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
    },
    previewButton: { backgroundColor: C.accentWash },
    deleteButton: { backgroundColor: C.dangerWash },
    buttonLabel: { color: C.text, fontSize: tv.type.xs, fontWeight: tv.weight.medium },
    previewLabel: { color: C.accentBright, fontWeight: tv.weight.semibold },
    disabled: { opacity: 0.5 },
    error: { color: C.danger },
  });
}
