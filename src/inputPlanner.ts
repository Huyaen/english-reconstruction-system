// —— Phase 8：Input 任务的确定性排布（供 Phase 3 Planner 调用）——
// Time Budget First：只安排能装进剩余时间的片段，不强迫看完整个视频。
// 没有真实材料 → 不生成任务（也不生成假任务）。
// 纪律（本轮）：
//   1) 优先“真的能播的”媒体类型；文章可以当真实输入，但必须如实标成文章，不算听力。
//   2) 主题与当前 Mini Unit / 今天选中的阅读完全一致时优先——不要求标题里出现目标词。
//   3) 词汇/语法只在 provenance 可信的字幕正文里观察到才算命中；标题/主题命中单独标注。
//   4) 不编造时长、字幕、播放进度；没有字幕就说没有字幕。
import type { InputSession, InputSource, Transcript } from './types.ts';
import { normalizeTopicKey, observedGrammarIds, observedWordForms } from './textMatch.ts';

export type InputMediaKind = 'playable' | 'audio' | 'article' | 'other';
export interface InputTaskDescriptor {
    kind: 'input-session' | 'input-continue';
    sourceId: string;
    sessionId?: string;
    minutes: number;
    label: string;
    reasons: string[];
    /** 材料形态：playable = 视频；audio = 直接音频文件；article = 文章（真实输入但不是听力） */
    mediaKind: InputMediaKind;
    /** 选中的材料无法提供听力输入时如实置 true */
    listeningGap: boolean;
    /** 只在 provenance 可信的字幕正文里真实出现的词形 */
    transcriptWords?: string[];
    /** 只在字幕正文里观察到的语法结构 */
    transcriptGrammar?: string[];
}
const PLAYABLE_CONTENT = new Set(['youtube', 'bilibili', 'online_video', 'documentary', 'esports', 'game_content', 'series_clip']);
const AUDIO_URL = /\.(mp3|ogg|oga|wav|m4a|aac|flac|opus|weba)(?:$|[?#])/i;
const TRUSTED_PROVENANCE = new Set(['official_subtitle', 'user_supplied', 'manually_transcribed']);

export function inputMediaKind(source: InputSource | undefined | null): InputMediaKind {
    if (!source)
        return 'other';
    if (source.kind === 'article' || source.contentType === 'article')
        return 'article';
    // 直接指向音频文件的 URL：即使类型标成 other，也能可靠识别成音频。
    if (source.contentType === 'audio' || AUDIO_URL.test(source.url ?? ''))
        return 'audio';
    if (source.kind === 'video' || source.kind === 'game' || (!!source.contentType && PLAYABLE_CONTENT.has(source.contentType)))
        return 'playable';
    return 'other';
}
/** 能提供听力输入的材料形态。注意：URL 形态不等于“已验证可播放”。 */
export function isListeningMedia(kind: InputMediaKind): boolean {
    return kind === 'playable' || kind === 'audio';
}

/** 字幕是否“可引用”：来源可信 + 英文 + 有正文。机器生成/来源不明的不算。 */
function trustedTranscript(transcripts: Transcript[] | undefined, sourceId: string): Transcript | null {
    const found = (transcripts ?? []).filter(t => t.sourceId === sourceId && t.language === 'en' && TRUSTED_PROVENANCE.has(t.provenance) && t.cues.length > 0);
    return found[0] ?? null;
}
function cuesText(t: Transcript): string {
    return t.cues.map(c => c.text).join(' ');
}
function mediaReason(kind: InputMediaKind): string {
    return kind === 'playable' ? 'media-playable-video' : kind === 'audio' ? 'media-audio' : kind === 'article' ? 'media-article' : 'media-other';
}

export function planInputTask(input: {
    sources: InputSource[];
    sessions: InputSession[];
    now: number;
    availableMinutes: number;
    energy: 'low' | 'normal' | 'good';
    targetWords?: string[];
    transcripts?: Transcript[];
    /** 当前 Mini Unit 主题（原始文本，内部归一化后精确比较） */
    miniUnitTheme?: string;
    /** 今天真实选中的阅读主题（原始文本） */
    readingTopic?: string;
}): InputTaskDescriptor | null {
    const available = Math.floor(input.availableMinutes);
    if (available < 5)
        return null;
    const sourceMap = new Map((input.sources ?? []).map(s => [s.id, s]));
    const usable = (input.sources ?? []).filter(s => s.url.startsWith('http'));
    if (!usable.length)
        return null;
    const listeningExists = usable.some(s => isListeningMedia(inputMediaKind(s)));
    const unfinished = (input.sessions ?? [])
        .filter(s => s.status !== 'completed' && s.status !== 'abandoned' && s.status !== undefined)
        .filter(s => !!sourceMap.get(s.sourceId))
        .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
    if (unfinished) {
        const planned = unfinished.plannedMinutes ?? Math.min(20, available);
        const source = sourceMap.get(unfinished.sourceId)!;
        const mediaKind = inputMediaKind(source);
        const minutes = Math.max(5, Math.min(available, planned));
        return {
            kind: 'input-continue', sourceId: unfinished.sourceId, sessionId: unfinished.id,
            minutes,
            label: mediaKind === 'article' ? `继续真实输入（文章）：${source.title}` : '继续上次输入练习',
            reasons: ['input-unfinished-session', 'resume-existing-session', `planned-${planned}min`, `budget-${minutes}min`,
                mediaReason(mediaKind),
                ...(isListeningMedia(mediaKind) ? [] : ['listening-gap-no-playable-media']),
                'existing-material-import-affordance'],
            mediaKind,
            listeningGap: !isListeningMedia(mediaKind),
        };
    }
    const words = (input.targetWords ?? []).map((en, i) => ({ id: `w${i}`, en }));
    const miniUnitKey = normalizeTopicKey(input.miniUnitTheme);
    const readingKey = normalizeTopicKey(input.readingTopic);
    const scored = usable.map(source => {
        const mediaKind = inputMediaKind(source);
        const transcript = trustedTranscript(input.transcripts, source.id);
        const body = transcript ? cuesText(transcript) : '';
        const transcriptHits = body ? observedWordForms(body, words) : [];
        const topicHits = observedWordForms(source.topic ?? '', words);
        const titleHits = observedWordForms(source.title ?? '', words);
        const topicKey = normalizeTopicKey(source.topic);
        const exactMiniUnit = !!miniUnitKey && topicKey === miniUnitKey;
        const exactReading = !!readingKey && topicKey === readingKey;
        // 主题完全一致 → 与目标词无关也优先；字幕正文命中 > 主题命中 > 标题命中。
        const score = (exactMiniUnit || exactReading ? 3 : 0)
            + transcriptHits.length * 1.5
            + topicHits.length * 0.6
            + titleHits.length * 0.2
            + (mediaKind === 'playable' ? 1 : mediaKind === 'audio' ? 1.1 : 0)
            + (transcript ? 0.8 : 0);
        return { source, mediaKind, transcript, transcriptHits, topicHits, titleHits, exactMiniUnit, exactReading, score };
    });
    scored.sort((a, b) => {
        if (b.score !== a.score)
            return b.score - a.score;
        const da = a.source.durationMinutes || 999, db = b.source.durationMinutes || 999;
        if (da !== db)
            return da - db;
        return a.source.title.localeCompare(b.source.title);
    });
    const pick = scored[0];
    const duration = pick.source.durationMinutes || 20;
    const want = input.energy === 'low' ? 10 : 15;
    const minutes = Math.max(5, Math.min(available, Math.min(duration, want)));
    const grammar = pick.transcript ? observedGrammarIds(cuesText(pick.transcript)).slice(0, 3) : [];
    const listeningGap = !isListeningMedia(pick.mediaKind) || !listeningExists;
    return {
        kind: 'input-session', sourceId: pick.source.id, minutes,
        label: pick.mediaKind === 'article' ? `真实输入（文章）：${pick.source.title}` : `输入练习：${pick.source.title}`,
        reasons: ['input-real-source', `source-${pick.source.id}`,
            mediaReason(pick.mediaKind),
            ...(pick.exactMiniUnit ? ['input-topic-exact-mini-unit'] : []),
            ...(!pick.exactMiniUnit && pick.exactReading ? ['input-topic-exact-reading'] : []),
            ...(pick.transcriptHits.length ? [`input-transcript-match-${pick.transcriptHits.length}:${pick.transcriptHits.slice(0, 3).map(h => h.form).join('/')}`] : []),
            ...(!pick.transcriptHits.length && pick.topicHits.length ? [`input-topic-match-${pick.topicHits.length}`] : []),
            ...(!pick.transcriptHits.length && !pick.topicHits.length && pick.titleHits.length ? [`input-title-match-${pick.titleHits.length}`] : []),
            ...(pick.transcript ? [] : ['no-trusted-transcript:topic-only']),
            ...(grammar.length ? [`grammar-observed-${grammar.join('+')}`] : []),
            ...(isListeningMedia(pick.mediaKind) && listeningExists ? [] : ['listening-gap-no-playable-media']),
            ...(pick.mediaKind === 'article' ? ['input-article-real-material'] : []),
            // URL 形态只说明“像音频/视频”，不等于已验证可播放：不把它写成播放证据。
            ...(pick.mediaKind === 'audio' ? ['media-audio-url-shape:playback-unverified'] : []),
            'existing-material-import-affordance',
            duration > minutes ? `partial-watch-${minutes}/${duration}min` : `full-length-${minutes}min`],
        mediaKind: pick.mediaKind,
        listeningGap,
        ...(pick.transcriptHits.length ? { transcriptWords: pick.transcriptHits.map(h => h.form) } : {}),
        ...(grammar.length ? { transcriptGrammar: grammar } : {}),
    };
}
export function inputUnavailableReason(sources: InputSource[] | undefined): string | null {
    if (!sources || !sources.length)
        return '还没有真实材料：添加一个你真正想看的英文链接（任何主题）后才会有输入任务。';
    return null;
}
