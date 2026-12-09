// —— 真实材料句源：把“你最近真的读/听过的原文句子”变成可练习的候选 ——
// 纪律：
//   1) 句子逐字取自 Passage 正文或 provenance 可信的字幕正文，不改写、不拼接；
//   2) 结构用启发式切分并标注 heuristic（没有人工审校，不冒充 gold）；
//   3) targetWordIds 留空：与今日目标词的关联必须由选择器按正文重新观察，
//      不允许把“主题相关”写成“句子里有这个词”；
//   4) 只产出候选，不写库、不改计划。
import type { InputSource, Passage, SentenceRecord, Transcript } from './types.ts';
import { heuristicStructure } from './sentenceStructure.ts';
import { parsePassageText } from './readingText.ts';

export const MATERIAL_SENTENCE = {
    minWords: 6,
    maxWords: 40,
    maxTotal: 24,
    recentDays: 45,
} as const;

const TRUSTED_PROVENANCE = new Set(['official_subtitle', 'user_supplied', 'manually_transcribed']);

export interface MaterialSentenceInput {
    passages?: Passage[];
    transcripts?: Transcript[];
    inputSources?: InputSource[];
    now: number;
    recentDays?: number;
    max?: number;
    minWords?: number;
    maxWords?: number;
}

function wordCountOf(text: string): number {
    return text.trim().split(/\s+/).filter(Boolean).length;
}

function recordOf(input: {
    id: string;
    text: string;
    sourceType: SentenceRecord['sourceType'];
    sourceId: string;
    attribution: string;
    theme: string;
    now: number;
    notes: string;
}): SentenceRecord {
    return {
        id: input.id,
        text: input.text,
        zh: '',
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        attribution: input.attribution,
        grammarTags: [],
        // 正文关联在选择阶段观察，这里不预填任何目标词。
        targetWordIds: [],
        theme: input.theme,
        difficulty: 3,
        structure: heuristicStructure(input.id, input.text),
        structureProvenance: 'heuristic',
        createdBy: 'system',
        createdAt: input.now,
        usedCount: 0,
        lastUsedAt: 0,
        notes: input.notes,
    };
}

/** 字幕正文：连续 cue 拼到句末标点或足够长度，保留起始时间作为 span。 */
function transcriptSentences(transcript: Transcript): Array<{ text: string; startMs: number }> {
    const out: Array<{ text: string; startMs: number }> = [];
    let buffer: string[] = [];
    let startMs = 0;
    const flush = () => {
        const text = buffer.join(' ').replace(/\s+/g, ' ').trim();
        if (text)
            out.push({ text, startMs });
        buffer = [];
    };
    for (const cue of transcript.cues) {
        const text = (cue.text ?? '').replace(/\s+/g, ' ').trim();
        if (!text)
            continue;
        if (!buffer.length)
            startMs = cue.startMs;
        buffer.push(text);
        if (/[.!?]["'”’)]?$/.test(text) || wordCountOf(buffer.join(' ')) >= MATERIAL_SENTENCE.maxWords)
            flush();
    }
    flush();
    return out;
}

export function materialSentenceRecords(input: MaterialSentenceInput): SentenceRecord[] {
    const now = input.now;
    const recentDays = input.recentDays ?? MATERIAL_SENTENCE.recentDays;
    const max = input.max ?? MATERIAL_SENTENCE.maxTotal;
    const minWords = input.minWords ?? MATERIAL_SENTENCE.minWords;
    const maxWords = input.maxWords ?? MATERIAL_SENTENCE.maxWords;
    const within = (at: number) => !recentDays || now - at <= recentDays * 86400000;
    const out: Array<{ record: SentenceRecord; at: number }> = [];
    for (const passage of input.passages ?? []) {
        const at = passage.importedAt ?? passage.createdAt;
        if (!within(at))
            continue;
        const sentences = passage.sentences?.length ? passage.sentences : parsePassageText(passage.text).sentences;
        for (const sentence of sentences) {
            const text = sentence.text.replace(/\s+/g, ' ').trim();
            const count = wordCountOf(text);
            if (count < minWords || count > maxWords)
                continue;
            out.push({
                at,
                record: recordOf({
                    id: `mat.reading.${passage.id}.${sentence.start}`,
                    text,
                    sourceType: 'reading',
                    sourceId: passage.id,
                    attribution: `来自你的阅读材料《${passage.title}》的原文句子（结构未人工审校）`,
                    theme: passage.topic || passage.title,
                    now,
                    notes: 'material-sentence',
                }),
            });
        }
    }
    const sourceMap = new Map((input.inputSources ?? []).map(s => [s.id, s]));
    for (const transcript of input.transcripts ?? []) {
        if (transcript.language !== 'en' || !TRUSTED_PROVENANCE.has(transcript.provenance))
            continue;
        const source = sourceMap.get(transcript.sourceId);
        const at = transcript.updatedAt || transcript.createdAt;
        if (!within(at))
            continue;
        for (const sentence of transcriptSentences(transcript)) {
            const count = wordCountOf(sentence.text);
            if (count < minWords || count > maxWords)
                continue;
            out.push({
                at,
                record: recordOf({
                    id: `mat.input.${transcript.sourceId}.${sentence.startMs}`,
                    text: sentence.text,
                    sourceType: 'real-material',
                    sourceId: transcript.sourceId,
                    attribution: `来自字幕（${source?.title ?? transcript.sourceId}，来源 ${transcript.provenance}）的原文句子`,
                    theme: source?.topic || source?.title || '',
                    now,
                    notes: 'material-sentence',
                }),
            });
        }
    }
    out.sort((a, b) => b.at - a.at || (a.record.id < b.record.id ? -1 : 1));
    const seen = new Set<string>();
    const picked: SentenceRecord[] = [];
    for (const item of out) {
        const key = item.record.text.toLowerCase().replace(/\s+/g, ' ');
        if (seen.has(key))
            continue;
        seen.add(key);
        picked.push(item.record);
        if (picked.length >= max)
            break;
    }
    return picked;
}
