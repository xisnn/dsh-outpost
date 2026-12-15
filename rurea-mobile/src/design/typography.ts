import type { TextStyle } from 'react-native';

const readingFace = { fontFamily: 'Rurea Reading', fontWeight: '400' } as const;

export const typography = {
  display: { ...readingFace, fontSize: 34, lineHeight: 44 },
  title: { ...readingFace, fontSize: 26, lineHeight: 36 },
  heading: { ...readingFace, fontSize: 20, lineHeight: 29 },
  reply: { ...readingFace, fontSize: 15, lineHeight: 24, letterSpacing: 0.15, textAlign: 'left' },
  replyHeading: { ...readingFace, fontSize: 16, lineHeight: 24, fontWeight: '600', textAlign: 'left' },
  replySubheading: { ...readingFace, fontSize: 15.5, lineHeight: 24, fontWeight: '600', textAlign: 'left' },
  reading: { ...readingFace, fontSize: 16, lineHeight: 26 },
  body: { fontSize: 15, lineHeight: 22 },
  meta: { fontSize: 13, lineHeight: 19 },
} satisfies Record<string, TextStyle>;
