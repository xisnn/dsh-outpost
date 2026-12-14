export interface AttachmentDraft {
  kind: 'image' | 'file';
  /** 相册/文件选择器给的临时 URI，可能重启后失效 */
  uri: string;
  name: string;
  size?: number;
  mime?: string;
}

export interface SharedMessage {
  id: string;
  receivedAt: number;
  text: string;
  files: AttachmentDraft[];
  textFile?: AttachmentDraft;
  skipped: string[];
}
