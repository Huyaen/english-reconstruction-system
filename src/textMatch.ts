// —— 共享文本匹配：正文命中 + 可观察语法 ——
// 纪律：
//   1) 只有正文（句子原文 / 字幕正文 / 文章正文）里的真实词形才算命中；
//      标题、主题、attribution、targetWordIds 这类元数据一律不算正文证据。
//   2) 词形匹配只做“安全屈折”：复数/第三人称 -s、-ed、-ing；不做派生词
//      （climate ≠ climatic，sun ≠ sunny），也不猜不规则变化（take ≠ took），
//      因为那会把“看起来相关”冒充成“句子里真的有”。
//   3) 语法只在能观察到实际结构时记录（关系词、从属连词、非谓语、被动、情态…）；
//      句子主干 / SVO 这类需要句法分析的概念，这里绝不断言。
//   4) 纯函数、无 DOM、无网络；同一输入同一输出。
import { grammarMarker } from './aiQuality.ts';

const WORD_RE = /[A-Za-z][A-Za-z'’-]*/g;
const ED_STOP = new Set(['red', 'bed', 'hundred', 'shed', 'sled', 'wed', 'sacred', 'naked', 'wicked', 'indeed']);
const ING_STOP = new Set([
    'thing', 'things', 'something', 'anything', 'nothing', 'everything', 'during', 'evening', 'morning',
    'spring', 'string', 'ring', 'king', 'wing', 'sing', 'bring', 'being', 'ceiling', 'wedding', 'building',
    'sibling', 'offspring', 'darling', 'earring', 'herring', 'pudding',
]);
const RELATIVE = new Set(['which', 'who', 'whom', 'whose']);
const ADVERBIAL = new Set(['because', 'although', 'though', 'whereas', 'unless', 'whenever', 'while', 'since', 'when']);
const BE_FORMS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am']);
const DETERMINERS = new Set(['the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'some', 'any', 'no', 'all', 'more', 'most']);
const PREPOSITIONS = new Set(['in', 'on', 'at', 'by', 'with', 'for', 'from', 'of', 'about', 'without', 'after', 'before', 'under', 'over', 'between']);
const GERUND_GOVERNORS = new Set(['enjoy', 'enjoys', 'enjoyed', 'avoid', 'avoids', 'avoided', 'consider', 'considered', 'finish', 'finished', 'practise', 'practice']);
// 不定式只在「动词 + to + 原形」这种结构里才算观察到：单独的 to 也可能是介词（to school）。
const TO_TAKING_VERBS = new Set([
    'want', 'need', 'try', 'plan', 'hope', 'decide', 'begin', 'start', 'learn', 'help', 'choose', 'refuse',
    'promise', 'agree', 'manage', 'expect', 'seem', 'appear', 'happen', 'tend', 'fail', 'offer', 'prepare',
    'remember', 'forget', 'like', 'love', 'hate', 'prefer', 'ask', 'tell', 'allow', 'enable', 'encourage',
    'force', 'invite', 'order', 'persuade', 'remind', 'teach', 'warn', 'used', 'able', 'going', 'have', 'has',
    'had', 'is', 'are', 'was', 'were',
]);

export function textTokens(text: string): string[] {
    const out: string[] = [];
    WORD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WORD_RE.exec(text)) !== null)
        out.push(m[0].toLowerCase().replace(/[’]/g, "'"));
    return out;
}

/** 主题键：大小写/标点/多余空白不影响“是否同一主题”的判断；中英混写时保留中文。 */
export function normalizeTopicKey(value: string | null | undefined): string {
    return (value ?? '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** 只生成安全屈折形式；2 个字母以内的词不生成（be → bed 这种假命中必须避免）。 */
export function safeWordForms(en: string): string[] {
    const base = (en ?? '').trim().toLowerCase().replace(/[’]/g, "'");
    if (!base)
        return [];
    if (base.includes(' '))
        return [base];
    if (base.length <= 2)
        return [base];
    const out = new Set<string>([base]);
    const add = (form: string) => {
        if (form && form !== base)
            out.add(form);
    };
    if (/(s|x|z|ch|sh|o)$/.test(base))
        add(`${base}es`);
    else if (/[^aeiou]y$/.test(base))
        add(`${base.slice(0, -1)}ies`);
    else
        add(`${base}s`);
    if (base.endsWith('e'))
        add(`${base}d`);
    else if (/[^aeiou]y$/.test(base))
        add(`${base.slice(0, -1)}ied`);
    else
        add(`${base}ed`);
    if (base.endsWith('ie'))
        add(`${base.slice(0, -2)}ying`);
    else if (base.endsWith('e') && !base.endsWith('ee'))
        add(`${base.slice(0, -1)}ing`);
    else
        add(`${base}ing`);
    return [...out];
}

export interface WordEntry {
    id: string;
    en: string;
}
export interface WordObservation {
    id: string;
    en: string;
    /** 正文里真实出现的词形（用于解释“为什么这句和今天的词有关”） */
    form: string;
}

/** 正文里真实出现的词（按 word boundary，安全屈折）；返回实际词形。 */
export function observedWordForms(text: string, entries: WordEntry[]): WordObservation[] {
    if (!text || !entries.length)
        return [];
    const tokens = textTokens(text);
    if (!tokens.length)
        return [];
    const tokenSet = new Set(tokens);
    const lower = text.toLowerCase();
    const out: WordObservation[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
        const en = (entry.en ?? '').trim().toLowerCase();
        if (!en || seen.has(en))
            continue;
        if (en.includes(' ')) {
            if (lower.includes(en)) {
                out.push({ id: entry.id, en, form: en });
                seen.add(en);
            }
            continue;
        }
        const form = safeWordForms(en).find(f => tokenSet.has(f));
        if (form) {
            out.push({ id: entry.id, en, form });
            seen.add(en);
        }
    }
    return out;
}

export function wordObserved(text: string, en: string): string | null {
    return observedWordForms(text, [{ id: 'w', en }])[0]?.form ?? null;
}

/** 供只需要数量的调用方使用（文章/字幕/标题分开统计，避免混为一谈）。 */
export function countObserved(text: string, words: string[]): number {
    if (!text || !words.length)
        return 0;
    return observedWordForms(text, words.map((en, i) => ({ id: `w${i}`, en }))).length;
}

export interface GrammarObservation {
    conceptId: string;
    /** 触发观察的真实文本片段 */
    marker: string;
}

/**
 * 从正文里观察“看得到的结构”。只覆盖有明确形式标记的概念：
 * 定语从句的关系词、状语从句的从属连词、非谓语、被动、情态、否定、逻辑连接、比较、介词+doing、并列。
 * 未列出的概念（句子主干、SVO、先行词定位等）需要句法分析，这里不做断言。
 */
export function observeGrammar(text: string): GrammarObservation[] {
    const tokens = textTokens(text);
    if (tokens.length < 3)
        return [];
    const out = new Map<string, string>();
    const mark = (conceptId: string, marker: string) => {
        if (!out.has(conceptId) && marker)
            out.set(conceptId, marker);
    };
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const next = tokens[i + 1] ?? '';
        if (RELATIVE.has(t) && i > 0 && i < tokens.length - 1)
            mark('clause.relative', t);
        if (ADVERBIAL.has(t) && i > 0 && i < tokens.length - 1)
            mark('clause.adverbial', t);
        if (t.length >= 5 && /ing$/.test(t) && !ING_STOP.has(t) && GERUND_GOVERNORS.has(tokens[i - 1] ?? ''))
            mark('nonfinite.gerund', t);
        if (t === 'to' && next && !DETERMINERS.has(next) && TO_TAKING_VERBS.has(tokens[i - 1] ?? ''))
            mark('nonfinite.infinitive', `to ${next}`);
        if (BE_FORMS.has(t) && next && next.length >= 5 && /ed$/.test(next) && !ED_STOP.has(next))
            mark('verb.passive', `${t} ${next}`);
        if (PREPOSITIONS.has(t) && next.length >= 5 && /ing$/.test(next) && !ING_STOP.has(next))
            mark('phrase.preposition-gerund', `${t} ${next}`);
        if ((t === 'but' || t === 'yet' || t === 'nor') && i > 0)
            mark('phrase.coordination', t);
    }
    // 这些概念的可见标记已由 aiQuality 的 MARKERS 维护：直接复用，避免两套正则漂移。
    for (const id of ['verb.modal', 'logic.negation', 'logic.connection']) {
        const re = grammarMarker(id);
        const m = re ? text.match(re) : null;
        if (m)
            mark(id, m[0]);
    }
    if (/\b(more|less|fewer)\s+[a-z]{3,}/i.test(text) || /\b[a-z]{3,}er\s+than\b/i.test(text) || /\bas\s+[a-z]{3,}\s+as\b/i.test(text)) {
        const re = grammarMarker('logic.comparison');
        const m = re ? text.match(re) : null;
        mark('logic.comparison', m?.[0] ?? 'comparison');
    }
    return [...out.entries()].map(([conceptId, marker]) => ({ conceptId, marker }));
}

export function observedGrammarIds(text: string): string[] {
    return observeGrammar(text).map(o => o.conceptId);
}

/** 标题/主题与正文分开统计：标题命中只能说明“相关”，不能冒充“正文出现”。 */
export interface TextMatchReport {
    bodyHits: WordObservation[];
    titleHits: WordObservation[];
    topicHits: WordObservation[];
    grammar: GrammarObservation[];
}
export function matchText(input: {
    body?: string;
    title?: string;
    topic?: string;
    words?: WordEntry[];
}): TextMatchReport {
    const words = input.words ?? [];
    return {
        bodyHits: observedWordForms(input.body ?? '', words),
        titleHits: observedWordForms(input.title ?? '', words),
        topicHits: observedWordForms(input.topic ?? '', words),
        grammar: observeGrammar(input.body ?? ''),
    };
}
