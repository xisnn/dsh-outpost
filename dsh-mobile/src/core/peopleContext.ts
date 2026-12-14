import { NativeModules, Platform } from 'react-native';

export const RELATIONSHIP_PRESETS = ['家人', '朋友', '同事', '领导', '伴侣', '客户'] as const;

export interface PersonContextRecord {
  id: string;
  displayName: string;
  aliases: string[];
  relationship: string;
  toneNote: string;
  styleSummary?: string;
  recentFacts: string[];
  updatedAt: number;
}

export interface PeopleContextState {
  autoRecordFacts: boolean;
  selfStyleProfile: string;
  presets: string[];
  maxRecentFacts: number;
  people: PersonContextRecord[];
}

export interface PersonContextDraft {
  id?: string | null;
  displayName: string;
  relationship: string;
  toneNote: string;
  aliases?: string[];
}

interface OutpostPeopleBridge {
  getPeopleContext?(): Promise<string>;
  savePersonContext?(
    id: string | null,
    displayName: string,
    relationship: string,
    toneNote: string,
    aliasesJson: string | null,
  ): Promise<string>;
  deletePersonContext?(id: string): Promise<string>;
  deletePersonFact?(id: string, index: number): Promise<string>;
  clearPersonFacts?(id: string): Promise<string>;
  setPeopleAutoRecord?(enabled: boolean): Promise<string>;
  setSelfStyleProfile?(profile: string): Promise<string>;
}

function getBridge(): OutpostPeopleBridge | null {
  if (Platform.OS !== 'android') return null;
  return (NativeModules.OutpostAgent as OutpostPeopleBridge | undefined) ?? null;
}

export function normalizePeopleState(raw: unknown): PeopleContextState {
  const obj = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown>);
  const presets = Array.isArray(obj?.presets)
    ? obj.presets.map((item) => String(item)).filter(Boolean)
    : [...RELATIONSHIP_PRESETS];
  const maxRecentFacts =
    typeof obj?.maxRecentFacts === 'number' && obj.maxRecentFacts > 0 ? obj.maxRecentFacts : 6;
  const people: PersonContextRecord[] = Array.isArray(obj?.people)
    ? obj.people
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          id: String(item.id ?? ''),
          displayName: String(item.displayName ?? ''),
          aliases: Array.isArray(item.aliases) ? item.aliases.map((a) => String(a)).filter(Boolean) : [],
          relationship: String(item.relationship ?? ''),
          toneNote: String(item.toneNote ?? ''),
          styleSummary: String(item.styleSummary ?? ''),
          recentFacts: Array.isArray(item.recentFacts)
            ? item.recentFacts.map((f) => String(f)).filter(Boolean)
            : [],
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
        }))
        .filter((p) => p.id.length > 0 && p.displayName.length > 0)
    : [];
  return {
    autoRecordFacts: obj?.autoRecordFacts !== false,
    selfStyleProfile: typeof obj?.selfStyleProfile === 'string' ? obj.selfStyleProfile : '',
    presets,
    maxRecentFacts,
    people,
  };
}

export function parseAliasesInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、;；\n]/)) {
    const clean = part.trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
      if (out.length >= 6) break;
    }
  }
  return out;
}

export function validatePersonDraft(draft: PersonContextDraft): string | null {
  const name = draft.displayName.trim();
  if (!name) return '请填写对象名称';
  if (name.length > 40) return '对象名称请控制在 40 字以内';
  if (draft.relationship.trim().length > 24) return '关系标签请控制在 24 字以内';
  if (draft.toneNote.trim().length > 240) return '口吻备注请控制在 240 字以内';
  return null;
}

export function filterPeopleContext(
  people: PersonContextRecord[],
  query: string,
): PersonContextRecord[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return people;
  return people.filter((person) => {
    const fields = [
      person.displayName,
      person.relationship,
      person.toneNote,
      ...person.aliases,
      ...person.recentFacts,
    ];
    return fields.some((field) => field.toLowerCase().includes(needle));
  });
}

export function formatPersonMeta(person: PersonContextRecord): string {
  const parts: string[] = [];
  if (person.relationship.trim()) parts.push(person.relationship.trim());
  if (person.recentFacts.length > 0) parts.push(`${person.recentFacts.length} 条前情`);
  return parts.join(' · ') || '未设关系';
}

export const peopleContextClient = {
  async get(): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.getPeopleContext) {
      return {
        autoRecordFacts: true,
        selfStyleProfile: '',
        presets: [...RELATIONSHIP_PRESETS],
        maxRecentFacts: 6,
        people: [],
      };
    }
    return normalizePeopleState(await bridge.getPeopleContext());
  },

  async setSelfStyleProfile(profile: string): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.setSelfStyleProfile) throw new Error('当前版本暂不支持编辑我的回话风格');
    return normalizePeopleState(await bridge.setSelfStyleProfile(profile.trim()));
  },

  async savePerson(draft: PersonContextDraft): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.savePersonContext) throw new Error('当前环境不支持常聊对象存储');
    const aliases = draft.aliases ?? [];
    const raw = await bridge.savePersonContext(
      draft.id ?? null,
      draft.displayName.trim(),
      draft.relationship.trim(),
      draft.toneNote.trim(),
      aliases.length > 0 ? JSON.stringify(aliases) : null,
    );
    return normalizePeopleState(raw);
  },

  async deletePerson(id: string): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.deletePersonContext) throw new Error('当前环境不支持常聊对象存储');
    return normalizePeopleState(await bridge.deletePersonContext(id));
  },

  async deleteFact(id: string, index: number): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.deletePersonFact) throw new Error('当前环境不支持常聊对象存储');
    return normalizePeopleState(await bridge.deletePersonFact(id, index));
  },

  async clearFacts(id: string): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.clearPersonFacts) throw new Error('当前环境不支持常聊对象存储');
    return normalizePeopleState(await bridge.clearPersonFacts(id));
  },

  async setAutoRecord(enabled: boolean): Promise<PeopleContextState> {
    const bridge = getBridge();
    if (!bridge?.setPeopleAutoRecord) throw new Error('当前环境不支持常聊对象存储');
    return normalizePeopleState(await bridge.setPeopleAutoRecord(enabled));
  },
};
