// —— Phase 5：把阅读接入 Daily Planner（不重写计划器，只提供任务描述）——
// 纪律：
// 1. 没有可读文章时不生成阅读任务（绝不造假文章任务）；只给出“去导入”的引导原因。
// 2. 任务时长服从 Time Budget First：由计划器按剩余预算裁剪。
// 3. 只把真实存在的东西作为任务目标：未完成会话 / 已导入文章 / 需要重读的旧文章。
import type { Passage, ReadingSession } from './types.ts';
import { isResumable } from './readingSession.ts';
import { countObserved, normalizeTopicKey, observedGrammarIds, observedWordForms } from './textMatch.ts';
export const READING_PLAN = {
    // 6 分钟是“短材料/可续读片段”的真实下限；执行器支持未完成会话继续，
    // 因此不是把 15 分钟的标签改短，而是只安排读得完的一段。
    minMinutes: 6,
    preferMinutes: 15,
    maxMinutes: 30,
    maxTasks: 1,
    rereadBelow: 70, // 上次自评低于该值 → 排一次重读
} as const;
export type ReadingTaskKind = 'reading-continue' | 'reading-new' | 'reading-reread';
export interface ReadingTaskDescriptor {
    kind: ReadingTaskKind;
    minutes: number;
    passageIds: string[];
    sessionId: string | null;
    reasons: string[];
    priority: number;
    critical: boolean;
    flexible: boolean;
    label: string;
    /** 只在文章正文里真的观察到结构时才有；不做句法断言 */
    targetGrammar?: string[];
}
export interface ReadingPlanInput {
    passages: Passage[];
    sessions: ReadingSession[];
    now: number;
    availableMinutes: number;
    energy: 'low' | 'normal' | 'good';
    /** 今日真实目标词（小写英文）；只用于排序与如实说明，不伪造命中 */
    targetWords?: string[];
    /** 当前 Mini Unit 主题：主题完全一致时优先（不要求标题里出现目标词） */
    miniUnitTheme?: string;
}
const WORDS_PER_MINUTE = 60;
export function readingMinutesNeeded(passage: Passage): number {
    return Math.max(READING_PLAN.minMinutes, Math.ceil((passage.wordCount || passage.text.split(/\s+/).length) / WORDS_PER_MINUTE));
}
export function hasShortEnoughPassage(passages: Passage[], availableMinutes: number): boolean {
    return passages.some(p => readingMinutesNeeded(p) <= availableMinutes);
}
function shortBlockReason(minutes: number): string[] {
    return minutes <= 6 ? [`short-block-${minutes}min-resumable`] : [];
}
function minutesFor(available: number, energy: 'low' | 'normal' | 'good', difficulty?: number | null): number {
    const base = energy === 'low' ? READING_PLAN.minMinutes : READING_PLAN.preferMinutes;
    const soft = difficulty && difficulty >= 4 ? 0.85 : 1;
    const want = Math.round(Math.max(base, Math.min(available, READING_PLAN.preferMinutes)) * soft);
    return Math.max(READING_PLAN.minMinutes, Math.min(READING_PLAN.maxMinutes, Math.min(available, want)));
}
// 选一篇“现在最合适”的文章：先未读，再按估计难度靠近成长区
export function pickPassage(passages: Passage[], sessions: ReadingSession[], now = Date.now(), opts: { availableMinutes?: number; targetWords?: string[]; miniUnitTheme?: string } = {}): Passage | null {
    if (!passages.length)
        return null;
    const readIds = new Set(sessions.map(s => s.passageId));
    const unread = passages.filter(p => !readIds.has(p.id));
    const base = unread.length ? unread : passages;
    const pool = opts.availableMinutes === undefined ? base : base.filter(p => readingMinutesNeeded(p) <= opts.availableMinutes!);
    if (!pool.length)
        return null;
    const words = (opts.targetWords ?? []).map((en, i) => ({ id: `w${i}`, en }));
    const themeKey = normalizeTopicKey(opts.miniUnitTheme);
    const scored = pool.map(p => {
        const d = p.estimatedDifficulty ?? 3;
        const fit = Math.abs(d - 2.6); // 2.6 作为“成长区”的中位难度
        const ageDays = Math.max(0, (now - (p.importedAt ?? p.createdAt)) / 86400000);
        const staleness = Math.min(3, ageDays / 7); // 放久了没读的文章略微优先
        const textHits = observedWordForms(p.text, words).length;
        const topicHits = countObserved(p.topic ?? '', opts.targetWords ?? []);
        const titleHits = countObserved(p.title ?? '', opts.targetWords ?? []);
        const exactTheme = !!themeKey && normalizeTopicKey(p.topic) === themeKey;
        const targetBonus = textHits * 1.2 + topicHits * 0.5 + titleHits * 0.3 + (exactTheme ? 2.4 : 0);
        return { p, score: fit - staleness * 0.1 - targetBonus };
    });
    scored.sort((a, b) => a.score - b.score || a.p.createdAt - b.p.createdAt || (a.p.id < b.p.id ? -1 : 1));
    return scored[0]?.p ?? null;
}
/** 只解释真的观察到的东西：正文命中 / 主题命中 / 主题完全一致 / 可观察结构。 */
function targetReasons(passage: Passage, words: string[], miniUnitTheme?: string): string[] {
    const entries = words.map((en, i) => ({ id: `w${i}`, en }));
    const textHits = observedWordForms(passage.text, entries);
    const topicHits = observedWordForms(passage.topic ?? '', entries);
    const titleHits = observedWordForms(passage.title ?? '', entries);
    const themeKey = normalizeTopicKey(miniUnitTheme);
    const grammar = observedGrammarIds(passage.text).slice(0, 3);
    return [
        ...(textHits.length ? [`target-text-match-${textHits.length}:${textHits.slice(0, 3).map(h => h.form).join('/')}`] : []),
        ...(!textHits.length && topicHits.length ? [`target-topic-match-${topicHits.length}`] : []),
        ...(!textHits.length && !topicHits.length && titleHits.length ? [`target-title-match-${titleHits.length}`] : []),
        ...(themeKey && normalizeTopicKey(passage.topic) === themeKey ? ['topic-exact-mini-unit'] : []),
        ...(grammar.length ? [`grammar-observed-${grammar.join('+')}`] : []),
    ];
}
export function planReadingTasks(input: ReadingPlanInput): ReadingTaskDescriptor[] {
    const { passages, sessions, availableMinutes, energy, now } = input;
    const targetWords = input.targetWords ?? [];
    if (!passages.length || availableMinutes < READING_PLAN.minMinutes)
        return [];
    const open = sessions
        .filter(s => isResumable(s))
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    const out: ReadingTaskDescriptor[] = [];
    const theme = input.miniUnitTheme;
    const grammarOf = (passage: Passage) => observedGrammarIds(passage.text).slice(0, 3);
    const active = open[0];
    if (active) {
        const passage = passages.find(p => p.id === active.passageId);
        if (passage) {
            const done = active.detail?.chunks.length ? Math.round(((active.detail.chunkIndex + 1) / active.detail.chunks.length) * 100) : 0;
            out.push({
                kind: 'reading-continue',
                minutes: minutesFor(availableMinutes, energy, passage.estimatedDifficulty),
                passageIds: [passage.id],
                sessionId: active.id,
                reasons: ['unfinished-reading', `progress-${done}%`, `passage-${passage.wordCount}w`, ...shortBlockReason(minutesFor(availableMinutes, energy, passage.estimatedDifficulty)), ...targetReasons(passage, targetWords, theme)],
                priority: 85,
                critical: false,
                flexible: true,
                label: `继续阅读《${passage.title}》`,
                targetGrammar: grammarOf(passage),
            });
            return out.slice(0, READING_PLAN.maxTasks);
        }
    }
    const completed = sessions
        .filter(s => s.detail?.state === 'completed')
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    const last = completed[0];
    if (last && typeof last.secondPassComprehension === 'number' && last.secondPassComprehension < READING_PLAN.rereadBelow) {
        const passage = passages.find(p => p.id === last.passageId);
        const need = passage ? readingMinutesNeeded(passage) : 0;
        if (passage && need <= availableMinutes) {
            const minutes = Math.min(availableMinutes, Math.max(need, minutesFor(availableMinutes, energy, passage.estimatedDifficulty)));
            out.push({
                kind: 'reading-reread',
                minutes,
                passageIds: [passage.id],
                sessionId: null,
                reasons: ['low-comprehension-last-time', `self-reported-${last.secondPassComprehension}%`, 'reread-with-fewer-hints', ...targetReasons(passage, targetWords, theme), ...shortBlockReason(minutes)],
                priority: 60,
                critical: false,
                flexible: true,
                label: `重读《${passage.title}》（这次少用中文）`,
                targetGrammar: grammarOf(passage),
            });
            return out.slice(0, READING_PLAN.maxTasks);
        }
    }
    const passage = pickPassage(passages, sessions, now, { availableMinutes, targetWords, miniUnitTheme: theme });
    if (passage) {
        const need = readingMinutesNeeded(passage);
        const minutes = Math.min(availableMinutes, Math.max(need, minutesFor(availableMinutes, energy, passage.estimatedDifficulty)));
        out.push({
            kind: 'reading-new',
            minutes,
            passageIds: [passage.id],
            sessionId: null,
            reasons: [`new-material-${passage.wordCount}w`, passage.estimatedDifficulty ? `est-difficulty-${passage.estimatedDifficulty}` : 'difficulty-unknown', ...targetReasons(passage, targetWords, theme), ...shortBlockReason(minutes)],
            priority: 75,
            critical: false,
            flexible: true,
            label: passage.sourceType === 'ai_reinforcement' ? `定向阅读《${passage.title}》（AI · ${passage.sourceMetadata?.targetWords || '练习理解'}）` : `阅读《${passage.title}》`,
            targetGrammar: grammarOf(passage),
        });
    }
    return out.slice(0, READING_PLAN.maxTasks);
}
// 没有材料时的引导（不是任务，只是解释为什么今天没有阅读任务）
export function readingUnavailableReason(passages: Passage[]): string {
    return passages.length ? '' : '还没有阅读材料：先导入一篇文章（粘贴正文 / 上传 TXT / 截图取字），才会有真实阅读任务';
}
