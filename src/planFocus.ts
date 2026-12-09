// —— Daily focus：从今天真实选中的任务与证据生成教学重点 ——
// 纪律：
//   1) 词只来自实际任务 refs（new preview / recall / due / weak / closing / re-entry）；
//   2) 记录 ID / session ID 只来自真实 ReviewRecord，不凭规则推断“练过”；
//   3) 句/阅读/输入与目标词的关联必须能在真实文本或主题中观察到，否则如实标 none；
//   4) 纯函数、无 DOM、无 AI 调用；缺失材料时返回空而不是编造。
import type {
    DailyPlanFocus, InputSession, InputSource, MiniUnit, Passage, PlanFocusGrammar, PlanFocusMaterial,
    PlanFocusWord, PlanFocusWordSource, PlanItem, ReviewRecord, SentenceRecord, Transcript, Word,
} from './types.ts';
import { GRAMMAR_TAXONOMY, conceptById } from './grammar.ts';
import { recentWeakGrammar, selectSentenceBatch } from './sentenceSelection.ts';
import { aiTargetPlan } from './aiTargets.ts';
import { normalizeTopicKey, observeGrammar, observedWordForms } from './textMatch.ts';
import { inputMediaKind } from './inputPlanner.ts';

export interface FocusBuildInput {
    now: number;
    tasks: PlanItem[];
    words: Word[];
    records: ReviewRecord[];
    miniUnit?: MiniUnit | null;
    grammarAttempts?: import('./types.ts').GrammarAttempt[];
    sentences?: SentenceRecord[];
    /** 真实材料句（阅读原文 / 可信字幕正文）；只参与关联，不写库 */
    materialSentences?: SentenceRecord[];
    passages?: Passage[];
    inputSources?: InputSource[];
    inputSessions?: InputSession[];
    transcripts?: Transcript[];
    outputTaskId?: string | null;
    /** 刷新时重新选择待开始句任务所需的上下文（缺省时只刷新关联，不换句） */
    concepts?: import('./types.ts').GrammarConcept[];
    sentenceAttempts?: import('./types.ts').SentenceAttempt[];
    energy?: 'low' | 'normal' | 'good';
}
export interface FocusBuildResult {
    focus: DailyPlanFocus;
    taskTargets: Record<string, { wordIds: string[]; grammarIds: string[] }>;
}
const WORD_TASK_SOURCES: Record<string, PlanFocusWordSource> = {
    'new-preview': 'new-preview',
    'new-recall': 'new-recall',
    'due-review': 'due-review',
    'weak-review': 'weak-review',
    'closing-recall': 'closing-recall',
    're-entry-check': 're-entry-check',
};
/** 可引用的字幕来源：机器生成/来源不明的不作为词汇证据 */
const TRUSTED_TRANSCRIPT = new Set(['official_subtitle', 'user_supplied', 'manually_transcribed']);
function taskIsActive(task: PlanItem): boolean {
    return task.status !== 'skipped' && task.status !== 'replaced';
}
function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function textContains(text: string, en: string): boolean {
    if (!text || !en)
        return false;
    return new RegExp(`(^|[^a-z])${escapeRegex(en.toLowerCase())}([^a-z]|$)`, 'i').test(text.toLowerCase());
}
function topicContains(topic: string, en: string): boolean {
    return textContains(topic, en);
}
function latestRecord(records: ReviewRecord[]): ReviewRecord | null {
    return records.length ? records.slice().sort((a, b) => b.at - a.at)[0] : null;
}
function buildWordFocus(input: FocusBuildInput, tasks: PlanItem[]): { words: PlanFocusWord[]; taskTargets: Record<string, { wordIds: string[]; grammarIds: string[] }> } {
    const byId = new Map(input.words.map(w => [w.id, w]));
    const recordsByWord = new Map<string, ReviewRecord[]>();
    for (const r of input.records) {
        const list = recordsByWord.get(r.wordId) ?? [];
        list.push(r);
        recordsByWord.set(r.wordId, list);
    }
    const map = new Map<string, PlanFocusWord>();
    const taskTargets: Record<string, { wordIds: string[]; grammarIds: string[] }> = {};
    const unitWords = new Set((input.miniUnit?.targetWords ?? []).map(w => w.toLowerCase()));
    for (const task of tasks) {
        if (!taskIsActive(task))
            continue;
        const source = WORD_TASK_SOURCES[String(task.kind ?? '')];
        const refs = (task.refs ?? []).filter(id => byId.has(id));
        taskTargets[task.id] = { wordIds: refs, grammarIds: task.targetGrammar ?? [] };
        if (!source || !refs.length)
            continue;
        for (const id of refs) {
            const word = byId.get(id)!;
            const records = recordsByWord.get(id) ?? [];
            const recordIds = records.slice(-5).map(r => r.id);
            const sessionIds = [...new Set(records.map(r => r.sessionId))].slice(-5);
            const observed = records.length > 0 || word.previewedAt > 0 || word.exposureCount > 0;
            const sources = new Set<PlanFocusWordSource>();
            const prior = map.get(id);
            if (prior)
                prior.sources.forEach(s => sources.add(s));
            sources.add(source);
            if (unitWords.has(word.en.toLowerCase()))
                sources.add('mini-unit');
            const last = latestRecord(records);
            map.set(id, {
                wordId: id,
                en: word.en,
                sources: [...sources],
                taskIds: [...new Set([...(prior?.taskIds ?? []), task.id])],
                recordIds: [...new Set([...(prior?.recordIds ?? []), ...recordIds])].slice(-5),
                sessionIds: [...new Set([...(prior?.sessionIds ?? []), ...sessionIds])].slice(-5),
                reps: records.length,
                lastCorrect: last ? last.correct : null,
                evidence: observed || prior?.evidence === 'observed' ? 'observed' : 'inferred',
            });
        }
    }
    return { words: [...map.values()], taskTargets };
}
export interface FocusSeedInput {
    now: number;
    words: Word[];
    records: ReviewRecord[];
    miniUnit?: MiniUnit | null;
    newIds?: string[];
    dueIds?: string[];
    weakIds?: string[];
    /** 近期真实错误（默认 14 天）也要进入今天的句/阅读/输入关联 */
    recentErrorDays?: number;
}
/**
 * 选句/选材料之前先算“今天的词”：
 * 复用 buildWordFocus（同一套来源与证据规则），把新词/到期/弱词/近期错误/Mini Unit 词
 * 统一成一份目标词列表。这里只做候选排序依据，不产生任何学习证据。
 */
export function seedFocusWords(input: FocusSeedInput): PlanFocusWord[] {
    const days = input.recentErrorDays ?? 14;
    const recentWrong = [...new Set(input.records
        .filter(r => !r.correct && input.now - r.at <= days * 86400000)
        .map(r => r.wordId))];
    const tasks: PlanItem[] = [];
    const push = (id: string, kind: string, refs: string[]) => {
        if (refs.length)
            tasks.push({ id, module: 'vocabulary', minutes: 1, status: 'pending', note: '', kind, refs });
    };
    push('seed:new', 'new-preview', input.newIds ?? []);
    push('seed:due', 'due-review', input.dueIds ?? []);
    push('seed:weak', 'weak-review', input.weakIds ?? []);
    push('seed:errors', 'weak-review', recentWrong);
    const seeded = buildWordFocus({ now: input.now, words: input.words, records: input.records, miniUnit: input.miniUnit ?? null, tasks }, tasks).words;
    const known = new Set(seeded.map(w => w.wordId));
    const unitWords = new Set((input.miniUnit?.targetWords ?? []).map(w => w.toLowerCase()));
    if (!unitWords.size)
        return seeded;
    const recordsByWord = new Map<string, ReviewRecord[]>();
    for (const r of input.records) {
        const list = recordsByWord.get(r.wordId) ?? [];
        list.push(r);
        recordsByWord.set(r.wordId, list);
    }
    const extra: PlanFocusWord[] = [];
    for (const word of input.words) {
        if (known.has(word.id) || !unitWords.has(word.en.toLowerCase()))
            continue;
        const records = recordsByWord.get(word.id) ?? [];
        const last = records.length ? records.slice().sort((a, b) => b.at - a.at)[0] : null;
        extra.push({
            wordId: word.id,
            en: word.en,
            sources: ['mini-unit'],
            taskIds: [],
            recordIds: records.slice(-5).map(r => r.id),
            sessionIds: [...new Set(records.map(r => r.sessionId))].slice(-5),
            reps: records.length,
            lastCorrect: last ? last.correct : null,
            evidence: records.length > 0 || word.previewedAt > 0 || word.exposureCount > 0 ? 'observed' : 'inferred',
        });
    }
    return [...seeded, ...extra];
}
function buildGrammarFocus(input: FocusBuildInput, tasks: PlanItem[]): PlanFocusGrammar[] {    const out = new Map<string, PlanFocusGrammar>();
    const add = (entry: PlanFocusGrammar) => {
        const prior = out.get(entry.conceptId);
        if (!prior) {
            out.set(entry.conceptId, entry);
            return;
        }
        prior.sources = [...new Set([...prior.sources, ...entry.sources])];
        prior.attempts = Math.max(prior.attempts, entry.attempts);
        prior.errors = Math.max(prior.errors, entry.errors);
        if (entry.basis === 'observed')
            prior.basis = 'observed';
        if (entry.topError && prior.topError === 'structure-error')
            prior.topError = entry.topError;
    };
    const weak = recentWeakGrammar(input.grammarAttempts ?? [], GRAMMAR_TAXONOMY, 14 * 86400000, input.now);
    for (const signal of weak.slice(0, 3)) {
        add({
            conceptId: signal.conceptId, name: signal.name, sources: ['weak-evidence'],
            attempts: signal.attempts, errors: signal.errors, topError: signal.topError, basis: 'observed',
        });
    }
    for (const g of input.miniUnit?.grammarTargets ?? []) {
        const concept = conceptById(g.conceptId);
        const attempts = (input.grammarAttempts ?? []).filter(a => a.conceptId === g.conceptId);
        add({
            conceptId: g.conceptId, name: concept?.name ?? g.name,
            sources: ['mini-unit'], attempts: attempts.length, errors: attempts.filter(a => !a.correct).length,
            topError: attempts.filter(a => !a.correct)[0]?.errorType || 'structure-error',
            basis: g.status === 'verified' || attempts.length > 0 ? 'observed' : 'inferred',
        });
    }
    for (const task of tasks) {
        if (!taskIsActive(task) || !(task.targetGrammar ?? []).length)
            continue;
        for (const id of task.targetGrammar ?? []) {
            const concept = conceptById(id);
            if (!concept)
                continue;
            const attempts = (input.grammarAttempts ?? []).filter(a => a.conceptId === id);
            add({
                conceptId: id, name: concept.name, sources: ['sentence-task'],
                attempts: attempts.length, errors: attempts.filter(a => !a.correct).length,
                topError: attempts.filter(a => !a.correct)[0]?.errorType || 'structure-error',
                basis: attempts.length ? 'observed' : 'inferred',
            });
        }
    }
    return [...out.values()];
}
function buildMaterials(input: FocusBuildInput, tasks: PlanItem[], words: PlanFocusWord[], grammar: PlanFocusGrammar[]): PlanFocusMaterial[] {
    const byId = new Map(input.words.map(w => [w.id, w]));
    const entries = words
        .filter(w => byId.has(w.wordId))
        .map(w => ({ id: w.wordId, en: byId.get(w.wordId)!.en }));
    const grammarIdSet = new Set(grammar.map(g => g.conceptId));
    const out: PlanFocusMaterial[] = [];
    const sentenceMap = new Map([...(input.sentences ?? []), ...(input.materialSentences ?? [])].map(s => [s.id, s]));
    const passageMap = new Map((input.passages ?? []).map(p => [p.id, p]));
    const sourceMap = new Map((input.inputSources ?? []).map(s => [s.id, s]));
    const sessionMap = new Map((input.inputSessions ?? []).map(s => [s.id, s]));
    const transcripts = input.transcripts ?? [];
    const readingTopics = new Set(tasks.filter(t => t.module === 'reading' && taskIsActive(t))
        .map(t => normalizeTopicKey(passageMap.get(t.refs?.[0] ?? '')?.topic)).filter(Boolean));
    const trusted = (t: Transcript | undefined): t is Transcript => !!t && TRUSTED_TRANSCRIPT.has(t.provenance) && t.language === 'en' && t.cues.length > 0;
    const observed = (text: string) => {
        const hits = observedWordForms(text, entries);
        const grammarObserved = observeGrammar(text).map(o => o.conceptId).filter(id => !!conceptById(id));
        return {
            hits,
            words: hits.map(h => h.id),
            forms: hits.map(h => h.form),
            grammar: [...new Set(grammarObserved.filter(id => grammarIdSet.has(id) || grammar.some(g => g.conceptId === id)))],
            allGrammar: [...new Set(grammarObserved)],
        };
    };
    for (const task of tasks) {
        if (!taskIsActive(task))
            continue;
        const module = String(task.module ?? '');
        if (module === 'sentence') {
            const records = (task.refs ?? []).map(id => sentenceMap.get(id)).filter((x): x is SentenceRecord => !!x);
            const text = records.map(r => r.text).join(' ');
            const body = observed(text);
            const material = records.some(r => r.sourceType === 'reading' || r.sourceType === 'real-material');
            const taskGrammar = records.filter(r => r.structureProvenance === 'gold').flatMap(r => r.grammarTags ?? []).filter(id => !!conceptById(id));
            out.push({
                kind: 'sentence', taskId: task.id, refId: task.refs?.[0] ?? '',
                targetWordIds: body.words,
                targetGrammarIds: [...new Set([...taskGrammar, ...body.allGrammar])],
                matchedBy: body.words.length ? 'text-observed' : 'none',
                note: [
                    body.words.length
                        ? `句子里真的出现了 ${body.words.length} 个今日目标词：${body.forms.slice(0, 3).join(' / ')}${material ? '（这句来自你的真实材料原文）' : ''}`
                        : material
                            ? '这句来自你的真实材料原文，但今天的目标词没有出现在这句里'
                            : '句子只承载语法结构；今日目标词没有在这句里出现',
                    body.allGrammar.length ? `句子里可观察到的结构：${body.allGrammar.join(' / ')}` : '',
                ].filter(Boolean).join('；'),
            });
        }
        else if (module === 'reading') {
            const passage = passageMap.get(task.refs?.[0] ?? '');
            const body = observed(passage?.text ?? '');
            const themeKey = normalizeTopicKey(input.miniUnit?.topic || input.miniUnit?.theme);
            const exactTheme = !!themeKey && normalizeTopicKey(passage?.topic) === themeKey;
            out.push({
                kind: 'reading', taskId: task.id, refId: passage?.id ?? '',
                targetWordIds: body.words,
                targetGrammarIds: body.grammar,
                matchedBy: body.words.length ? 'text-observed' : exactTheme ? 'topic-observed' : 'none',
                note: [
                    body.words.length
                        ? `文章正文里真的出现了 ${body.words.length} 个今日目标词：${body.forms.slice(0, 3).join(' / ')}`
                        : exactTheme
                            ? '文章主题与当前 Mini Unit 完全一致；正文没有出现今日目标词，只作为真实阅读材料'
                            : '这篇文章正文没有出现今日目标词；只作为真实阅读材料',
                    body.allGrammar.length ? `正文可观察到的结构：${body.allGrammar.join(' / ')}` : '正文没有可观察到的目标结构',
                ].filter(Boolean).join('；'),
            });
        }
        else if (module === 'input') {
            const sourceId = task.refs?.[0] ?? '';
            const source = sourceMap.get(sourceId);
            const session = sessionMap.get(task.targetSessionId ?? '');
            const transcriptId = session?.transcriptRef ?? source?.transcriptRef;
            const transcript = transcriptId ? transcripts.find(t => t.sourceId === sourceId && t.id === transcriptId)
                : transcripts.find(t => t.sourceId === sourceId && trusted(t));
            const mediaKind = inputMediaKind(source);
            const usable = trusted(transcript);
            const body = usable ? observed(transcript.cues.map(c => c.text).join(' ')) : { hits: [], words: [], forms: [], grammar: [], allGrammar: [] };
            const topicHits = observedWordForms(source?.topic ?? '', entries);
            const titleHits = observedWordForms(source?.title ?? '', entries);
            const themeKey = normalizeTopicKey(input.miniUnit?.topic || input.miniUnit?.theme);
            const sourceTopic = normalizeTopicKey(source?.topic);
            const exactTheme = !!sourceTopic && sourceTopic === themeKey;
            const sameReadingTopic = readingTopics.has(sourceTopic);
            const listeningGap = mediaKind !== 'playable' && mediaKind !== 'audio';
            out.push({
                kind: 'input', taskId: task.id, refId: sourceId,
                targetWordIds: body.words,
                targetGrammarIds: body.grammar,
                // 标题/主题只说明“相关”，不能当作“正文出现”：所以只有正文命中才是 text-observed。
                matchedBy: body.words.length ? 'text-observed' : exactTheme || sameReadingTopic ? 'topic-observed' : 'none',
                note: [
                    body.words.length
                        ? `字幕正文里真的出现了 ${body.words.length} 个今日目标词：${body.forms.slice(0, 3).join(' / ')}`
                        : exactTheme || sameReadingTopic
                            ? `与${exactTheme ? '当前 Mini Unit' : '今日阅读'}同主题：${source?.topic ?? ''}`
                            : titleHits.length || topicHits.length
                                ? '标题或主题标签有相关词，正文命中待核对'
                                : '没有字幕或主题命中；只作为真实输入，不假装覆盖目标词',
                    body.words.length && (exactTheme || sameReadingTopic) ? `与${exactTheme ? '当前 Mini Unit' : '今日阅读'}同主题：${source?.topic ?? ''}` : '',
                    usable ? '' : transcript ? '字幕来源未验证，不作为词汇证据' : '没有可信字幕：不假装听过内容',
                    listeningGap ? '这份材料不是可播放音视频：算真实输入，不算听力' : '',
                ].filter(Boolean).join('；'),
            });
        }
    }
    return out;
}
export function buildPlanFocus(input: FocusBuildInput): FocusBuildResult {
    const active = input.tasks.filter(taskIsActive);
    const wordResult = buildWordFocus(input, active);
    const taskWords = new Set(wordResult.words.map(w => w.wordId));
    const recent = seedFocusWords({ now: input.now, words: input.words, records: input.records, miniUnit: input.miniUnit });
    wordResult.words.push(...recent.filter(w => !taskWords.has(w.wordId)));
    const grammar = buildGrammarFocus(input, active);
    const materials = buildMaterials(input, active, wordResult.words, grammar);
    for (const material of materials)
        wordResult.taskTargets[material.taskId] = { wordIds: material.targetWordIds, grammarIds: material.targetGrammarIds };
    const byWord = new Map(wordResult.words.map(w => [w.en.toLowerCase(), w.wordId]));
    for (const task of active.filter(t => t.module === 'output' && t.outputSpec)) {
        const spec = task.outputSpec!;
        wordResult.taskTargets[task.id] = { wordIds: spec.targetWords.flatMap(word => byWord.get(word.toLowerCase()) ?? []), grammarIds: spec.targetGrammar };
    }
    const ai = aiTargetPlan({
        words: wordResult.words.map(w => ({ id: w.wordId, en: w.en })),
        grammar: grammar.map(g => ({ id: g.conceptId, name: g.name, description: conceptById(g.conceptId)?.description ?? '' })),
        maxWords: 3,
        maxGrammar: 2,
    });
    const recordIds = [...new Set(wordResult.words.flatMap(w => w.recordIds))];
    const sessionIds = [...new Set(wordResult.words.flatMap(w => w.sessionIds))];
    const notes = [
        `focus-words-observed-${wordResult.words.filter(w => w.evidence === 'observed').length}`,
        `focus-words-inferred-${wordResult.words.filter(w => w.evidence === 'inferred').length}`,
        `focus-grammar-observed-${grammar.filter(g => g.basis === 'observed').length}`,
    ];
    if (materials.length)
        notes.push(`focus-materials-observed-${materials.filter(m => m.matchedBy !== 'none').length}/${materials.length}`);
    if (ai.wordsIsDefault)
        notes.push('focus-ai-default-words');
    if (ai.grammarIsDefault)
        notes.push('focus-ai-default-grammar');
    return {
        taskTargets: wordResult.taskTargets,
        focus: {
            version: 1,
            builtAt: input.now,
            miniUnitId: input.miniUnit?.id ?? '',
            miniUnitTheme: input.miniUnit?.theme ?? '',
            words: wordResult.words,
            grammar,
            materials,
            aiTarget: {
                words: ai.words, grammar: ai.grammar.map(g => g.name),
                wordsIsDefault: ai.wordsIsDefault, grammarIsDefault: ai.grammarIsDefault,
            },
            evidence: {
                recordIds, sessionIds,
                sentenceIds: active.filter(t => t.module === 'sentence').flatMap(t => t.refs ?? []),
                passageIds: active.filter(t => t.module === 'reading').flatMap(t => t.refs ?? []),
                inputSessionIds: active.filter(t => t.module === 'input').map(t => t.targetSessionId).filter((x): x is string => !!x),
                outputTaskId: input.outputTaskId ?? null,
            },
            sourceTaskIds: active.map(t => t.id),
            notes,
        },
    };
}
/** 校准/重排后：只保留仍然挂在未跳过任务上的词，并刷新新增/移除的 refs。 */
export function syncFocusWords(focus: DailyPlanFocus | undefined, words: Word[], tasks: PlanItem[]): DailyPlanFocus | undefined {
    if (!focus)
        return undefined;
    const byId = new Map(words.map(w => [w.id, w]));
    const active = tasks.filter(taskIsActive);
    const result = buildWordFocus({ now: focus.builtAt, tasks: active, words, records: [] }, active).words;
    // buildWordFocus 在没有 records 时会把 evidence 降为 inferred；保留已有真实证据。
    const prior = new Map(focus.words.map(w => [w.wordId, w]));
    const merged = result.map(w => {
        const old = prior.get(w.wordId);
        return old ? {
            ...w,
            recordIds: old.recordIds, sessionIds: old.sessionIds, reps: old.reps,
            lastCorrect: old.lastCorrect, evidence: old.evidence,
        } : w;
    }).filter(w => byId.has(w.wordId) || focus.words.some(x => x.wordId === w.wordId));
    return {
        ...focus,
        words: merged,
        sourceTaskIds: active.map(t => t.id),
        evidence: {
            ...focus.evidence,
            sentenceIds: active.filter(t => t.module === 'sentence').flatMap(t => t.refs ?? []),
            passageIds: active.filter(t => t.module === 'reading').flatMap(t => t.refs ?? []),
            inputSessionIds: active.filter(t => t.module === 'input').map(t => t.targetSessionId).filter((x): x is string => !!x),
        },
    };
}
