import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Image, Platform, Pressable as NativePressable, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';

import { agentClient, type AgentDeliverable } from '../core/agent';
import { localConfiguration } from '../core/localConfiguration';
import { noteTapPoint } from '../core/tapPoint';
import { useDialog } from './RureaDialog';
import { formatFileSize } from '../core/agentSkills';
import { useTheme } from '../design/theme';
import { AgentPptPreviewModal } from './AgentPptPreviewModal';
import { openDocument, workspaceDocument } from '../core/useDocumentViewer';
import { MotionPressable as Pressable } from './MotionPressable';
import { CollapsibleDrawer } from './CollapsibleDrawer';
import { useNavigationInput } from '../nav/NavigationPane';
import { useOptionalNav } from '../nav/NavHost';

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

export function isHtmlOutput({kind, name}: AgentDeliverable): boolean {
  return Platform.OS === 'android' && kind === 'file' && /\.html?$/i.test(name);
}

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

type DeliverableCardProps = {
  library?: boolean;
  deliverable: AgentDeliverable;
  onPreview?: PreviewHandler;
  onDelete?: () => void;
};

function HtmlDeliverableCard(props: DeliverableCardProps) {
  const nav = useOptionalNav();
  const open = nav ? (output: AgentDeliverable) => nav.push('Browser', {artifactPath: output.relativePath}) : undefined;
  return <AgentFileDeliverableCard {...props} onPreview={open} />;
}

export const LibraryOutputCard = React.memo(function LibraryOutputCard({deliverable}: DeliverableCardProps) {
  if (deliverable.kind !== 'file') return <AgentDeliverableCard deliverable={deliverable} library />;
  return isHtmlOutput(deliverable)
    ? <HtmlDeliverableCard deliverable={deliverable} library />
    : <AgentFileDeliverableCard deliverable={deliverable} library />;
});

function AgentFileDeliverableCard({deliverable, onPreview, onDelete, library = false}: DeliverableCardProps) {
  const tv = useTheme();
  const styles = cardStyles(tv);
  const ownsInput = useNavigationInput();
  const Target = library && Platform.OS === 'android' ? NativePressable : Pressable;
  const dialog = useDialog();
  const {name, relativePath, sizeBytes} = deliverable;
  const [content, setContent] = useState<{image?: string; text?: string} | null>(null);
  const html = isHtmlOutput(deliverable) && onPreview != null;
  const [loading, setLoading] = useState(false);
  const previewFile = () => {
    if (!ownsInput()) return;
    if (html) {
      onPreview(deliverable);
    } else if (content) setContent(null);
    else if (!loading) {
      setLoading(true);
      void localConfiguration.preview(relativePath).then(setContent).catch(e => dialog('预览文件', String(e))).finally(() => setLoading(false));
    }
  };
  const header = (
      <>
        <View style={[styles.badge, styles.pptBadge]}>
          <Text numberOfLines={1} style={[styles.badgeText, styles.pptBadgeText]}>{name.includes('.') ? name.split('.').pop()?.toUpperCase() : '文件'}</Text>
        </View>
        <View style={styles.identity}>
          <Text style={styles.name} numberOfLines={2}>{name}</Text>
          <Text style={styles.detail}>{formatFileSize(sizeBytes)}{html ? ' · 在内置浏览器打开' : loading ? ' · 正在打开…' : content ? ' · 点此收起' : ' · 点此预览'}</Text>
        </View>
      </>
  );
  return <View style={[styles.card, { padding: 0, overflow: 'hidden' }]}>
    {html ? (
      <Target accessibilityRole="button" accessibilityLabel={'预览 ' + name} {...(Target === Pressable ? {feedback: 'row' as const} : {})}
        android_ripple={library ? {color: tv.colors.brandWash} : undefined} style={[styles.header, styles.fileHeader]} onPress={previewFile}>
        {header}<Text accessible={false} style={styles.chevron}>›</Text>
      </Target>
    ) : (
      <CollapsibleDrawer open={!!content} onToggle={previewFile} disabled={loading}
        accessibilityLabel={'预览 ' + name} headerStyle={styles.fileHeader}
        header={header}>
        <View style={{ paddingHorizontal: tv.space.lg, paddingBottom: tv.space.lg }}>
          {content?.image && <Image accessibilityLabel={name} resizeMode="contain" source={{uri: content.image}} style={styles.filePreviewImage} />}
          {content?.text != null && <View style={styles.filePreviewBox}><Text selectable style={styles.filePreviewText}>{content.text || '空文件'}</Text></View>}
        </View>
      </CollapsibleDrawer>
    )}
    {onDelete && <View style={[styles.actions, { paddingHorizontal: tv.space.lg, paddingBottom: tv.space.lg }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={'删除 ' + name} feedback="button" style={[styles.button, styles.deleteButton]} onPress={onDelete}>
        <Text style={[styles.buttonLabel, styles.error]}>删除文件</Text>
      </Pressable>
    </View>}
  </View>;
}

export function AgentDeliverableCard({deliverable, onPreview, onDelete, library}: DeliverableCardProps) {
  const tv = useTheme();
  const styles = cardStyles(tv);
  const [previewOpen, setPreviewOpen] = useState(false);
  const { kind, name, relativePath, sizeBytes, summary, pageCount, pageSize } = deliverable;
  const { pending, feedback, runAction } = useDocumentActions(relativePath);
  if (kind === 'file') {
    const FileCard = !onPreview && isHtmlOutput(deliverable) ? HtmlDeliverableCard : AgentFileDeliverableCard;
    return <FileCard key={relativePath} {...{deliverable, onPreview, onDelete, library}} />;
  }
  const detail = kind === 'pdf'
    ? [summary || (pageCount ? `PDF 文档 · ${pageCount} 页` : ''), pageSize].filter(Boolean).join(' · ')
    : summary;

  const preview = (event?: GestureResponderEvent) => {
    // 记下真实点击位置：悬浮查看器从被点的这张卡拓开到屏幕正中。
    noteTapPoint(event);
    if (onPreview) onPreview(deliverable);
    else if ((kind === 'pptx' && !pageCount) || kind === 'pdf') setPreviewOpen(true);
    else openDocument(workspaceDocument(name, relativePath));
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

/**
 * 产出卡的独立预览（PPT / PDF 走各自专用查看器）。
 *
 * R26.3 起，docx / xlsx 等内置可看的文档不再在这里自带一个查看器 ——
 * 聊天页点「预览」时统一走 App 根部的悬浮光晕查看器 + 小书架宿主，
 * 避免同时挂两个 Modal。这里只保留 PPT / PDF 的专用路径。
 */
export function AgentDeliverablePreview({
  deliverable,
  onClose,
}: {
  deliverable: AgentDeliverable;
  /** ✕：从查看器与书架彻底移除该引用，源文件保留。 */
  onClose: () => void;
}) {
  const { kind, relativePath } = deliverable;
  if (kind === 'pptx' || kind === 'pdf') {
    return <DocumentPreviewWithActions key={relativePath} deliverable={deliverable} onClose={onClose} />;
  }
  return null;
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

const cachedStyles = new WeakMap<ReturnType<typeof useTheme>['colors'], ReturnType<typeof makeStyles>>();
function cardStyles(theme: ReturnType<typeof useTheme>) {
  const cached = cachedStyles.get(theme.colors);
  if (cached) return cached;
  const styles = makeStyles(theme);
  cachedStyles.set(theme.colors, styles);
  return styles;
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    card: {
      backgroundColor: C.bgRaised,
      borderColor: C.border,
      borderRadius: tv.radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      gap: tv.space.md,
      padding: tv.space.lg,
    },
    header: { flexDirection: 'row', alignItems: 'center', gap: tv.space.md },
    badge: {
      backgroundColor: C.brandWash,
      borderRadius: tv.radius.sm,
      paddingHorizontal: tv.space.sm,
      paddingVertical: 5,
      maxWidth: '32%',
      minWidth: 46,
      alignItems: 'center',
    },
    badgeText: { color: C.brand, fontSize: tv.type.xs, fontWeight: tv.weight.semibold },
    excelBadge: { backgroundColor: C.successWash },
    excelBadgeText: { color: C.success },
    pptBadge: { backgroundColor: C.brandWash },
    pptBadgeText: { color: C.brand },
    pdfBadge: { backgroundColor: C.dangerWash },
    pdfBadgeText: { color: C.danger },
    identity: { flex: 1, minWidth: 0, gap: 2 },
    fileHeader: { minHeight: 44, padding: tv.space.lg },
    previewIdentity: { minHeight: 44, justifyContent: 'center' },
    chevron: { color: C.textTertiary, fontSize: 15, lineHeight: 18, textAlign: 'center' },
    name: { color: C.text, fontSize: tv.type.base, lineHeight: 22, fontWeight: tv.weight.semibold },
    detail: { color: C.textSecondary, fontSize: tv.type.xs + 1, lineHeight: 18 },
    filePreviewImage: { height: 220, width: '100%', borderRadius: tv.radius.sm + 2, backgroundColor: C.bgCard },
    filePreviewBox: {
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.sm + 2,
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    filePreviewText: { color: C.textSecondary, fontFamily: 'monospace', fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.55 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: tv.space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border, paddingTop: tv.space.sm },
    button: {
      minHeight: tv.layout.controlHeight,
      minWidth: 48,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.xs,
      borderRadius: tv.radius.sm + 2,
      backgroundColor: C.fillControl,
    },
    previewButton: { backgroundColor: C.brand },
    deleteButton: { backgroundColor: C.dangerWash },
    buttonLabel: { color: C.text, fontSize: tv.type.xs + 0.5, fontWeight: tv.weight.medium },
    previewLabel: { color: C.onBrand, fontWeight: tv.weight.semibold },
    disabled: { opacity: 0.48 },
    error: { color: C.danger, fontWeight: tv.weight.semibold },
  });
}
