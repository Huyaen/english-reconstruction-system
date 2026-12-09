import test from 'node:test';
import assert from 'node:assert/strict';
import type { DailyPlan, Data, GrammarAttempt, InputSession, InputSource, Passage, PlanItem, ReviewRecord, SentenceRecord, Word } from '../src/types.ts';
import { fsrsDefaults } from '../src/types.ts';
import { makeWord } from '../src/core.ts';
import { applyPlanAction, calibrateAfterRecall, createDailyPlan, handoffCompletedToOutput, isTaskUpdateable, planMinutes, refreshPlanFocus, regenerateRemaining, type PlannerInput } from '../src/planner.ts';
import { buildTaskSpec } from '../src/outputTask.ts';
import { outputTaskForSession } from '../src/outputSelection.ts';

const NOW = new Date(2026, 10, 20, 10, 0, 0).getTime();
const DAY = 86400000;
const state = (w: Word, level: Word['state']['level'], total = 4): Word => ({
    ...w,
    state: { ...w.state, total, correct: Math.max(2, total - 2), errors: 2, streak: 1, level, directions: { 'en-zh': { total: 2, correct: 1, meanMs: 2200 }, 'zh-en': { total: 2, correct: 1, meanMs: 2300 } } },
    schedule: { due: NOW - DAY, last: NOW - 3 * DAY, interval: DAY, step: 2, spacedPasses: 2 },
    fsrs: { ...fsrsDefaults, reps: 3, stability: 3, difficulty: 5, due: NOW - DAY, lastReview: NOW - 3 * DAY, scheduledDays: 3 },
});
function record(wordId: string, at: number, correct: boolean, sessionId = 'sess-1'): ReviewRecord {
    return { id: `${wordId}:${at}:${sessionId}`, wordId, sessionId, at, direction: 'en-zh', correct, ms: 2100, selectedId: null, reason: 'answer', before: 'vague', after: correct ? 'normal' : 'unknown', scheduled: true, rating: 2 };
}
function passageOf(text: string): Passage {
    return {
        id: 'p1', title: 'The old bridge', text, sourceType: 'pasted_text', sourceUrl: '', topic: 'maintain old bridge',
        wordCount: text.split(/\s+/).length, difficulty: '', createdAt: NOW,
        paragraphs: [{ index: 0, text, start: 0, end: text.length, wordCount: text.split(/\s+/).length }],
        sentences: [{ index: 0, paragraphIndex: 0, text, start: 0, end: text.length, wordCount: text.split(/\s+/).length }],
        estimatedDifficulty: 3,
    };
}
function sentenceOf(text: string, targetWordIds: string[]): SentenceRecord {
    return {
        id: 'sen-1', text, zh: '他们维护那座旧桥。', sourceType: 'user', sourceId: 'user', attribution: 'test',
        grammarTags: ['structure.svo'], targetWordIds, theme: 'bridge', difficulty: 1, structure: null,
        structureProvenance: 'none', createdBy: 'user', createdAt: NOW, usedCount: 0, lastUsedAt: 0, notes: '',
    };
}
function materialInput(): PlannerInput {
    const due = [makeWord({ en: 'maintain', zh: '维持' }, 'b', 0), makeWord({ en: 'bridge', zh: '桥' }, 'b', 1)].map(w => ({ ...state(w, 'normal'), recognitionScore: 0.9 }));
    const weak = [makeWord({ en: 'flood', zh: '洪水' }, 'b', 2)].map(w => state(w, 'unknown'));
    const known = ['old', 'they'].map((en, i) => {
        const w = makeWord({ en, zh: `已知${i}` }, 'b', 10 + i);
        return { ...w, state: { ...w.state, total: 4, correct: 4, level: 'normal' as const } };
    });
    const fresh = Array.from({ length: 10 }, (_, i) => makeWord({ en: `fresh${i}`, zh: `新词${i}` }, 'b', 20 + i));
    const words = [...due, ...weak, ...known, ...fresh];
    const text = 'They maintain the old bridge.';
    const records = [record(due[0].id, NOW - DAY, false), record(due[1].id, NOW - DAY, true), record(weak[0].id, NOW - DAY, false)];
    const grammarAttempts: GrammarAttempt[] = [
        { id: 'g1', conceptId: 'structure.svo', at: NOW - DAY, correct: false, sourceType: 'lab', sourceId: 's1', errorType: 'structure-error', durationMs: 2000, independent: true, supportLevel: 0 },
        { id: 'g2', conceptId: 'structure.svo', at: NOW - 2 * DAY, correct: false, sourceType: 'lab', sourceId: 's1', errorType: 'structure-error', durationMs: 2000, independent: true, supportLevel: 0 },
    ];
    const outputTask = buildTaskSpec({ taskType: 'one_sentence', topic: 'bridge', sourceType: 'vocabulary', sourceId: 'v', targetWords: ['maintain'], targetGrammar: ['structure.svo'], expectedMinutes: 4, now: NOW, id: 'otask_test' });
    const inputSource: InputSource = {
        id: 'in1', title: 'Maintain a bridge', kind: 'video', url: 'https://example.com/bridge', topic: 'maintain bridge',
        durationMinutes: 12, difficultyEstimate: null, createdAt: NOW, provider: 'other', verificationStatus: 'unverified', transcriptRef: 'tr1',
    };
    return {
        now: NOW, availableMinutes: 30, energy: 'normal', words, records,
        sentenceInput: { sentences: [sentenceOf(text, [due[0].id, weak[0].id])], words, concepts: [], grammarAttempts, sentenceAttempts: [], miniUnit: null },
        readingInput: { passages: [passageOf(text)], sessions: [] },
        inputInput: { sources: [inputSource], sessions: [], transcripts: [{ id: 'tr1', sourceId: 'in1', language: 'en', provenance: 'user_supplied', timed: false, cues: [{ startMs: 0, endMs: 0, text, language: 'en', provenance: 'user_supplied' }], hash: 'h', createdAt: NOW, updatedAt: NOW }] },
        outputTask,
    };
}
function modules(plan: DailyPlan): string[] {
    return [...new Set(plan.initialPlan.map(t => String(t.module)))].sort();
}

test('30 分钟 + 真实材料：五个模块都覆盖，且总时长不超预算', () => {
    const { plan, budget } = createDailyPlan(materialInput());
    assert.ok(planMinutes(plan) <= 30, `计划溢出：${planMinutes(plan)}`);
    assert.deepEqual(modules(plan), ['input', 'output', 'reading', 'sentence', 'vocabulary']);
    assert.ok(budget.reserved?.sentence && budget.reserved.reading && budget.reserved.input && budget.reserved.output);
    assert.ok(plan.initialPlan.some(t => t.kind === 'closing-recall'));
    assert.equal(plan.initialPlan.some(t => t.kind === 'yesterday-recall'), true, '有昨日真实记录才排 Recall');
    assert.equal(budget.reasons.some(r => r.startsWith('constrained-drop')), false);
});

test('45/60 分钟：模块获得扩展时间，仍不超预算', () => {
    for (const minutes of [45, 60]) {
        const { plan } = createDailyPlan({ ...materialInput(), availableMinutes: minutes });
        assert.deepEqual(modules(plan), ['input', 'output', 'reading', 'sentence', 'vocabulary']);
        assert.ok(planMinutes(plan) <= minutes);
        const reading = plan.initialPlan.find(t => t.module === 'reading')!;
        assert.ok(reading.minutes >= 6);
    }
});

test('没有材料：不生成假任务，并给出缺口原因', () => {
    const input = materialInput();
    const { plan, reasons } = createDailyPlan({ ...input, sentenceInput: null, readingInput: null, inputInput: null, outputTask: null });
    assert.deepEqual(modules(plan), ['vocabulary']);
    assert.equal(plan.initialPlan.some(t => t.module === 'sentence' || t.module === 'reading' || t.module === 'input' || t.module === 'output'), false);
    assert.equal(reasons.some(r => r === 'reading-no-material' || r === 'sentence-no-eligible-source' || r === 'input-no-material'), false, '没有材料时不会伪造任务，也不假装选了材料');
    assert.equal(plan.focus!.materials.length, 0);
});

test('教学重点来自真实选中的词/到期/弱词与真实记录 ID，材料命中可核对', () => {
    const { plan } = createDailyPlan(materialInput());
    const focus = plan.focus!;
    assert.ok(focus, '应生成可选附加的教学重点');
    const taskWordIds = new Set(plan.initialPlan.flatMap(t => t.refs ?? []).filter(id => plan.initialPlan.some(t => t.module === 'vocabulary' || t.module === 'closing')));
    for (const w of focus.words) {
        assert.ok(taskWordIds.has(w.wordId), `focus 词 ${w.en} 不在真实任务 refs 中`);
        if (w.reps > 0) {
            assert.ok(w.recordIds.length > 0, '有真实作答就必须带记录 ID');
            assert.ok(w.sessionIds.length > 0, '有真实作答就必须带 session ID');
            assert.equal(w.evidence, 'observed');
        }
    }
    assert.ok(focus.words.some(w => w.en === 'maintain' && w.reps > 0 && w.evidence === 'observed'));
    assert.ok(focus.grammar.some(g => g.conceptId === 'structure.svo' && g.basis === 'observed'));
    const sentenceMaterial = focus.materials.find(m => m.kind === 'sentence')!;
    assert.equal(sentenceMaterial.matchedBy, 'text-observed');
    assert.ok(sentenceMaterial.targetWordIds.includes(focus.words.find(w => w.en === 'maintain')!.wordId));
    for (const t of plan.initialPlan) {
        if ((t.module === 'sentence' || t.module === 'reading' || t.module === 'input') && t.targetWordIds) {
            assert.ok(t.targetWordIds.every(id => focus.words.some(w => w.wordId === id)));
        }
    }
});

test('隔夜校准只刷新未开始任务，不重置已开始/已完成/跳过任务或 revision', () => {
    const input = materialInput();
    const { plan } = createDailyPlan(input);
    const preview = plan.initialPlan.find(t => t.kind === 'new-preview')!;
    const recall = plan.initialPlan.find(t => t.kind === 'new-recall')!;
    const skipped = plan.initialPlan.find(t => t.kind === 'due-review') ?? plan.initialPlan.find(t => t.kind === 'weak-review')!;
    const started: DailyPlan = {
        ...plan, revision: 3,
        initialPlan: plan.initialPlan.map(t => t.id === preview.id ? { ...t, status: 'started' as const, startedAt: NOW - 60000 }
            : t.id === skipped.id ? { ...t, status: 'skipped' as const } : t),
    };
    const previewRefs = preview.refs!.slice();
    const skippedRefs = skipped.refs!.slice();
    const beforeFocus = started.focus!.words.map(w => w.wordId);
    const result = calibrateAfterRecall(started, { retention: 0.3, confidence: 'ok', total: 4, validSamples: 4, byCategory: {}, samples: [], reasons: [] }, { now: NOW, words: input.words });
    const afterPreview = result.plan.initialPlan.find(t => t.id === preview.id)!;
    assert.equal(afterPreview.status, 'started');
    assert.deepEqual(afterPreview.refs, previewRefs, '进行中的预览不能被校准改写');
    assert.equal(result.plan.initialPlan.find(t => t.id === skipped.id)!.status, 'skipped');
    assert.deepEqual(result.plan.initialPlan.find(t => t.id === skipped.id)!.refs, skippedRefs);
    assert.ok(result.plan.initialPlan.find(t => t.id === recall.id), 'Recall 任务仍在');
    assert.equal(result.plan.revision, 3, '校准不应自行改 revision（由持久化层递增）');
    const activeWordIds = new Set(result.plan.initialPlan.filter(t => t.status !== 'skipped' && t.status !== 'replaced')
        .filter(t => t.kind === 'new-preview' || t.kind === 'new-recall' || t.kind === 'due-review' || t.kind === 'weak-review' || t.kind === 'closing-recall' || t.kind === 're-entry-check')
        .flatMap(t => t.refs ?? []));
    for (const id of result.plan.focus!.words.map(w => w.wordId))
        assert.ok(activeWordIds.has(id), '焦点词必须仍挂在真实任务上');
    assert.ok(result.plan.focus!.words.some(w => beforeFocus.includes(w.wordId) && w.wordId === previewRefs[0]), '已开始的预览词不会被校准删除');
    assert.ok(result.plan.focus!.sourceTaskIds.every(id => result.plan.initialPlan.some(t => t.id === id && t.status !== 'skipped' && t.status !== 'replaced')));
});

test('真实新词回忆完成后重建 focus：错误记录 ID 挂到真实词上，完成/跳过任务内容不变', () => {
    const input = materialInput();
    const { plan } = createDailyPlan(input);
    const preview = plan.initialPlan.find(t => t.kind === 'new-preview')!;
    const targetId = preview.refs![0];
    const wrong = { ...record(targetId, NOW + 5000, false, 'recall-live'), id: 'rec-real-wrong' };
    const done: DailyPlan = {
        ...plan,
        initialPlan: plan.initialPlan.map(t => t.id === preview.id ? { ...t, status: 'done' as const, completedAt: NOW + 5000 } : t),
    };
    const refreshed = refreshPlanFocus(done, {
        now: NOW + 6000,
        words: input.words,
        records: [...input.records, wrong],
        miniUnit: null,
        grammarAttempts: input.sentenceInput!.grammarAttempts,
        sentences: input.sentenceInput!.sentences,
        passages: input.readingInput!.passages,
        inputSources: input.inputInput!.sources,
        inputSessions: [],
        transcripts: input.inputInput!.transcripts,
        outputTaskId: 'otask_test',
    });
    const word = refreshed.focus!.words.find(w => w.wordId === targetId)!;
    assert.ok(word.recordIds.includes('rec-real-wrong'), '错误记录 ID 必须挂在真实 wordId 上');
    assert.equal(word.lastCorrect, false);
    assert.equal(word.evidence, 'observed');
    const kept = refreshed.initialPlan.find(t => t.id === preview.id)!;
    assert.equal(kept.status, 'done');
    assert.equal(kept.completedAt, NOW + 5000);
    assert.deepEqual(kept.refs, preview.refs);
});

test('阅读完成后把真实来源与 session ID 交给未开始的表达任务', () => {
    const input = materialInput();
    const { plan } = createDailyPlan(input);
    const output = plan.initialPlan.find(t => t.module === 'output')!;
    assert.equal(output.status, 'pending');
    const task = buildTaskSpec({
        taskType: 'short_summary', topic: 'bridge', communicationGoal: '概括文章', sourceType: 'reading', sourceId: 'rs-1',
        sourceLabel: 'The old bridge', targetWords: ['maintain'], targetGrammar: ['structure.svo'], expectedMinutes: 4, now: NOW, id: 'otask_reading_rs-1',
    });
    const handed = handoffCompletedToOutput(plan, 'reading', 'rs-1', task, NOW + 1000);
    assert.equal(handed.ok, true);
    const after = handed.plan.initialPlan.find(t => t.module === 'output')!;
    assert.deepEqual(after.refs, ['otask_reading_rs-1']);
    assert.equal(after.targetSessionId, 'rs-1');
    assert.ok(after.reason!.some(r => r === 'handoff-reading-rs-1'));
    assert.equal(handed.plan.focus!.evidence.outputTaskId, 'otask_reading_rs-1');
    assert.ok(after.targetWordIds!.includes(plan.focus!.words.find(w => w.en === 'maintain')!.wordId));

    const done: DailyPlan = { ...plan, initialPlan: plan.initialPlan.map(t => t.id === output.id ? { ...t, status: 'done' as const } : t) };
    const refused = handoffCompletedToOutput(done, 'input', 'is-1', task, NOW + 2000);
    assert.equal(refused.ok, false);
    assert.equal(refused.plan.initialPlan.find(t => t.id === output.id)!.status, 'done');
});

// —— 回归：可更新判定、目标快照与精确输出交接 ——
function inputSessionFixture(id: string, at: number, withReflection = true): InputSession {
    return {
        id, sourceId: 'src1', status: 'completed', mode: 'watch', startedAt: at - 600000,
        completedAt: at, reflection: withReflection ? { summary: `${id} summary`, mainIdea: '', notes: '' } : null,
        transcriptRef: '', dailyPlanTaskId: null, miniUnitId: '',
    } as unknown as InputSession;
}
function dataFixture(sessions: InputSession[]): Data {
    return {
        settings: { interests: null },
        inputSessions: sessions,
        inputSources: [{ id: 'src1', title: 'NASA climate talk', topic: 'climate change', kind: 'video' }],
        readingSessions: [], passages: [],
    } as unknown as Data;
}
function pendingOutputPlan(over: Partial<PlanItem> = {}): DailyPlan {
    return {
        id: 'p1', date: '2026-11-20', availableMinutes: 30, energyState: 'normal',
        yesterdayRecallResult: null, miniUnitId: '', adjustments: [], actualExecution: null,
        completedModules: [], closingLoop: null, createdAt: NOW, completedAt: null,
        initialPlan: [{
            id: 'p1:output-task', module: 'output', kind: 'output-task', minutes: 8,
            status: 'pending', note: '', flexible: true, critical: false,
            refs: ['otask_input_inA'], targetSessionId: 'inA', targetWordIds: ['w-target'], targetGrammarIds: [],
            ...over,
        }],
    } as unknown as DailyPlan;
}
function inputSpecFor(sessionId: string, targetWords: string[] = []): ReturnType<typeof buildTaskSpec> {
    return buildTaskSpec({
        taskType: 'short_summary', topic: 'climate', communicationGoal: '概括材料', sourceType: 'input',
        sourceId: sessionId, sourceLabel: 'NASA climate talk', targetWords, targetGrammar: [],
        expectedMinutes: 8, now: NOW, id: `otask_input_${sessionId}`,
    });
}

test('updateable 判定：pending/delayed 且真正未开始且柔性；startedAt 跨 delay 保留', () => {
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'pending', note: '', flexible: true }), true);
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'delayed', note: '', flexible: true }), true);
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'delayed', note: '', flexible: true, startedAt: NOW }), false);
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'pending', note: '', flexible: false }), false);
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'started', note: '' }), false);
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'done', note: '' }), false);
    assert.equal(isTaskUpdateable({ id: 't', module: 'reading', minutes: 5, status: 'skipped', note: '' }), false);
});

test('delayed 且已开始的任务：refresh 不再把真实目标改写成空数组，并写入目标快照', () => {
    const input = materialInput();
    const { plan } = createDailyPlan(input);
    const reading = plan.initialPlan.find(t => t.module === 'reading')!;
    const delayedStarted: DailyPlan = {
        ...plan,
        initialPlan: plan.initialPlan.map(t => t.id === reading.id
            ? { ...t, status: 'delayed' as const, startedAt: NOW - 1000, targetWordIds: ['w-real'], refs: ['passage-old'] }
            : t),
    };
    const refreshed = refreshPlanFocus(delayedStarted, {
        now: NOW + 6000, words: input.words, records: input.records, miniUnit: null,
        grammarAttempts: input.sentenceInput!.grammarAttempts, sentences: input.sentenceInput!.sentences,
        passages: input.readingInput!.passages, inputSources: input.inputInput!.sources,
        inputSessions: [], transcripts: input.inputInput!.transcripts,
    });
    const kept = refreshed.initialPlan.find(t => t.id === reading.id)!;
    assert.deepEqual(kept.targetWordIds, ['w-real'], '已开始任务的目标不得被 refresh 覆盖');
    assert.deepEqual(kept.refs, ['passage-old']);
    assert.equal(kept.startedAt, NOW - 1000);
    assert.equal(kept.targetLock?.version, 1);
    assert.deepEqual(kept.targetLock?.targetWordIds, ['w-real']);
});

test('精确目标词混合：只在可信字幕正文里出现的最多 3 个 focus 词进入 targetWords（标题/主题不算）', () => {
    const data = dataFixture([inputSessionFixture('inA', NOW - 1000)]);
    const focusWords = [{ id: 'w1', en: 'climate' }, { id: 'w2', en: 'talk' }, { id: 'w3', en: 'maintain' }, { id: 'w4', en: 'bridge' }, { id: 'w5', en: 'flood' }];
    // 没有字幕：标题里出现 climate/talk 也不能算“正文出现”。
    const bare = outputTaskForSession({ data, module: 'input', sessionId: 'inA', availableMinutes: 8, energy: 'normal', focusWords })!;
    assert.deepEqual(bare.targetWords, []);
    assert.ok(bare.reasons.includes('no-trusted-transcript:no-word-claim'));
    assert.equal(bare.sourceId, 'inA');
    assert.equal(bare.sourceLabel, 'NASA climate talk');
    assert.equal(bare.communicationGoal, '用英语介绍这份材料讲了什么，并说出一个你的看法');
    // 有可信字幕：只取字幕正文里真实出现的词（保留原词形对应到原词）。
    const withTranscript = {
        ...data,
        transcripts: [{ id: 'tr1', sourceId: 'src1', language: 'en', provenance: 'official_subtitle', timed: false, hash: 'h', createdAt: NOW, updatedAt: NOW, cues: [{ startMs: 0, endMs: 0, text: 'The climate talks resumed, and the bridge was flooded.', language: 'en', provenance: 'official_subtitle' }] }],
    } as unknown as Data;
    const spec = outputTaskForSession({ data: withTranscript, module: 'input', sessionId: 'inA', availableMinutes: 8, energy: 'normal', focusWords })!;
    assert.deepEqual(spec.targetWords, ['climate', 'talk', 'bridge'], '安全屈折命中（talks/flooded/bridge）只取正文真实出现的词');
    assert.ok(spec.reasons.includes('focus-words-in-transcript-3'));
    // 机器生成/来源不明的字幕不作为词汇证据。
    const untrusted = { ...withTranscript, transcripts: [{ ...withTranscript.transcripts![0], provenance: 'machine_generated_unverified' }] } as unknown as Data;
    assert.deepEqual(outputTaskForSession({ data: untrusted, module: 'input', sessionId: 'inA', availableMinutes: 8, energy: 'normal', focusWords })!.targetWords, []);
});

test('多会话同模块：精确构造选中指定旧会话，而不是最新一条', () => {
    const old = inputSessionFixture('inA', NOW - 3 * DAY);
    const fresh = inputSessionFixture('inB', NOW - 1000);
    const data = dataFixture([old, fresh]);
    const specA = outputTaskForSession({ data, module: 'input', sessionId: 'inA', availableMinutes: 8, energy: 'normal' });
    const specB = outputTaskForSession({ data, module: 'input', sessionId: 'inB', availableMinutes: 8, energy: 'normal' });
    assert.equal(specA?.sourceId, 'inA');
    assert.equal(specB?.sourceId, 'inB');
    assert.notEqual(specA?.id, specB?.id);
});

test('缺失候选：会话未完成/无总结时返回 null，不退回同模块其他材料', () => {
    const data = dataFixture([inputSessionFixture('inA', NOW - 1000, false)]);
    assert.equal(outputTaskForSession({ data, module: 'input', sessionId: 'inA', availableMinutes: 8, energy: 'normal' }), null);
    // 另一条可用会话存在时，缺失的 inC 仍必须为 null（不得顶替）。
    const withOther = dataFixture([inputSessionFixture('inC', NOW - 500, false), inputSessionFixture('inB', NOW - 1000)]);
    assert.equal(outputTaskForSession({ data, module: 'input', sessionId: 'inC', availableMinutes: 8, energy: 'normal' }), null);
});

test('错误 ID 被拒绝：spec 指向同模块另一会话时交接失败且不改计划', () => {
    const plan = pendingOutputPlan();
    const wrong = inputSpecFor('inB');
    const result = handoffCompletedToOutput(plan, 'input', 'inA', wrong, NOW + 1000);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'output-source-session-mismatch');
    assert.equal(result.plan, plan);
});

test('连续输入：先绑 inA，后绑 inB；每次 spec 与 session 一致，旧计划对象不被就地改写', () => {
    const planA = pendingOutputPlan({ refs: [], targetSessionId: undefined, targetWordIds: [] });
    const first = handoffCompletedToOutput(planA, 'input', 'inA', inputSpecFor('inA'), NOW + 1000);
    assert.equal(first.ok, true);
    const taskA = first.plan.initialPlan[0];
    assert.equal(taskA.targetSessionId, 'inA');
    assert.equal(taskA.outputSpec?.sourceId, 'inA');
    assert.equal(taskA.outputSpecVersion, 1);
    assert.equal(planA.initialPlan[0].targetSessionId, undefined, '交接必须是新对象，不能就地改旧计划');

    const second = handoffCompletedToOutput(first.plan, 'input', 'inB', inputSpecFor('inB'), NOW + 2000);
    assert.equal(second.ok, true);
    const taskB = second.plan.initialPlan[0];
    assert.equal(taskB.targetSessionId, 'inB');
    assert.equal(taskB.outputSpec?.sourceId, 'inB');
    assert.deepEqual(taskB.refs, ['otask_input_inB']);
    // 第一次的结果仍是 inA，不被后续绑定污染。
    assert.equal(first.plan.initialPlan[0].outputSpec?.sourceId, 'inA');
});

test('已开始/已完成任务不再接受交接；旧的真实绑定与 spec 保持不变（stale 拒绝，缓存不失效）', () => {
    const first = handoffCompletedToOutput(pendingOutputPlan(), 'input', 'inA', inputSpecFor('inA'), NOW + 1000);
    const started: DailyPlan = {
        ...first.plan,
        initialPlan: first.plan.initialPlan.map(t => ({ ...t, status: 'started' as const, startedAt: NOW + 1500 })),
    };
    const stale = handoffCompletedToOutput(started, 'input', 'inB', inputSpecFor('inB'), NOW + 2000);
    assert.equal(stale.ok, false);
    const kept = stale.plan.initialPlan[0];
    assert.equal(kept.targetSessionId, 'inA');
    assert.equal(kept.outputSpec?.sourceId, 'inA');
    assert.deepEqual(kept.refs, ['otask_input_inA']);
    // 恢复：持久化的 spec 仍能精确重建同一会话任务。
    const data = dataFixture([inputSessionFixture('inA', NOW - 3 * DAY), inputSessionFixture('inB', NOW - 1000)]);
    const resumed = outputTaskForSession({ data, module: 'input', sessionId: kept.targetSessionId!, availableMinutes: kept.minutes, energy: 'normal' });
    assert.equal(resumed?.sourceId, 'inA');
    assert.equal(resumed?.id, kept.outputSpec?.id);
});

test('重新生成剩余任务：已开始的输出任务保留原 refs/session/spec', () => {
    const input = materialInput();
    const { plan } = createDailyPlan(input);
    const output = plan.initialPlan.find(t => t.module === 'output')!;
    const spec = inputSpecFor('inA');
    const bound = handoffCompletedToOutput(plan, 'input', 'inA', spec, NOW + 1000).plan;
    const started = applyPlanAction(bound, output.id, 'start', { now: NOW + 2000 });
    assert.equal(started.ok, true);
    const regen = regenerateRemaining(started.plan, { ...input, now: NOW + 3000 });
    assert.equal(regen.ok, true);
    const kept = regen.plan.initialPlan.find(t => t.id === output.id)!;
    assert.equal(kept.status, 'started');
    assert.equal(kept.targetSessionId, 'inA');
    assert.equal(kept.outputSpec?.sourceId, 'inA');
    assert.deepEqual(kept.refs, ['otask_input_inA']);
    const delayed = applyPlanAction(started.plan, output.id, 'delay', { now: NOW + 4000 });
    assert.equal(delayed.ok, true);
    const afterDelay = regenerateRemaining(delayed.plan, { ...input, now: NOW + 5000 }).plan;
    const delayedOutput = afterDelay.initialPlan.find(t => t.id === output.id);
    assert.equal(delayedOutput?.status, 'delayed');
    assert.deepEqual(delayedOutput?.targetLock, kept.targetLock);
    assert.equal(delayedOutput?.outputSpec?.sourceId, 'inA');
    const resumed = applyPlanAction(afterDelay, output.id, 'start', { now: NOW + 6000 }).plan.initialPlan.find(t => t.id === output.id);
    assert.equal(resumed?.startedAt, NOW + 2000);
});

// —— Priority B：正文匹配、真实材料句与输入材料形态 ——
import { materialSentenceRecords } from '../src/sentenceMaterial.ts';
import { normalizeTopicKey, observeGrammar, wordObserved } from '../src/textMatch.ts';
import { selectSentence } from '../src/sentenceSelection.ts';
import { planInputTask } from '../src/inputPlanner.ts';
import { buildPlanFocus } from '../src/planFocus.ts';

const NASA = "The Sun can influence Earth's climate, but it isn't responsible for the warming trend we've seen in recent decades.";
function knownWord(en: string, i: number): Word {
    const w = makeWord({ en, zh: `释义-${en}` }, 'b', 100 + i);
    return { ...w, recognitionScore: 1, state: { ...w.state, total: 4, correct: 4, level: 'normal' as const } };
}
function coverSentence(text: string): Word[] {
    const stop = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this', 'that', 'with', 'for', 'by', 'as', 'from', 'he', 'she', 'they', 'i', 'you', 'we', 'his', 'her', 'their', 'about']);
    const tokens = text.toLowerCase().split(/\s+/).map(t => t.replace(/[^a-z'-]/g, '')).filter(t => t && t.length > 2 && !stop.has(t));
    return [...new Set(tokens)].map(knownWord);
}

test('共享匹配器：安全屈折命中、派生词不命中、中英主题归一、语法只在有结构时观察', () => {
    assert.equal(wordObserved('The warming trend we have seen', 'warm'), 'warming');
    assert.equal(wordObserved('Influences and influenced', 'influence'), 'influences');
    assert.equal(wordObserved('climatic conditions', 'climate'), null, '派生词不是屈折，不能算命中');
    assert.equal(wordObserved('a sunny day', 'sun'), null);
    assert.equal(normalizeTopicKey('气候 Climate!'), normalizeTopicKey('气候  climate'));
    const grammar = observeGrammar(NASA).map(g => g.conceptId);
    assert.ok(!grammar.includes('nonfinite.gerund'), 'warming trend 里的修饰语不证明有动名词');
    assert.ok(observeGrammar('They enjoy watching the clouds.').some(x => x.conceptId === 'nonfinite.gerund'));
    assert.ok(grammar.includes('phrase.coordination'), 'but 是真实并列标记');
    assert.ok(grammar.includes('verb.modal'), 'can 是情态动词');
    assert.equal(grammar.some(id => id.startsWith('structure.') || id === 'clause.relative'), false, '没有句法分析就不能断言主干/从句');
});

test('孤立自然句：只存在于阅读原文的句子按正文命中被选中，并被解释为今天的词', () => {
    const focus = [knownWord('influence', 0), knownWord('climate', 1), knownWord('trend', 2)];
    const passage = passageOf(NASA);
    const material = materialSentenceRecords({ passages: [passage], now: NOW });
    assert.equal(material.length, 1);
    assert.equal(material[0].targetWordIds.length, 0, '材料句不预填目标词，关联必须在选择时观察');
    const picked = selectSentence({
        now: NOW, sentences: [], materialSentences: material, words: [...coverSentence(NASA), ...focus],
        concepts: [], grammarAttempts: [], sentenceAttempts: [], miniUnit: null,
        availableMinutes: 12, energy: 'normal', preferWordIds: focus.map(w => w.id),
    });
    assert.ok(picked, '结构可执行的真实材料句应被选中');
    assert.equal(picked!.record.id, material[0].id);
    assert.equal(picked!.record.sourceType, 'reading');
    assert.ok(picked!.learningReasons.some(r => r === 'text-focus-words-3:influence/climate/trend'), picked!.learningReasons.join(','));
    assert.ok(picked!.learningReasons.includes('material-sentence:reading'));
    assert.deepEqual(picked!.targetWords, ['influence', 'climate', 'trend']);
    // 负例：同一个句子，用户不认识里面的词 → 不能为了“有语境”硬塞进难度过高的句子。
    assert.equal(selectSentence({
        now: NOW, sentences: [], materialSentences: material, words: focus, concepts: [],
        grammarAttempts: [], sentenceAttempts: [], miniUnit: null, availableMinutes: 12, energy: 'normal',
        preferWordIds: focus.map(w => w.id),
    }), null);
});

test('元数据不算证据：targetWordIds 写了但正文没有的词不产生正文命中', () => {
    const climate = knownWord('climate', 0);
    const record = sentenceOf('They maintain the old bridge.', [climate.id]);
    const picked = selectSentence({
        now: NOW, sentences: [record], words: [climate, ...coverSentence(record.text)], concepts: [],
        grammarAttempts: [], sentenceAttempts: [], miniUnit: null, availableMinutes: 12, energy: 'normal',
        preferWordIds: [climate.id],
    })!;
    assert.ok(picked);
    assert.equal(picked.learningReasons.some(r => r.startsWith('text-focus-words-')), false);
    assert.ok(picked.learningReasons.includes('declared-focus-words-not-in-text'));
});

test('教学重点材料：阅读只按正文记词/语法，标题命中不算；主题与 Mini Unit 一致才标 topic-observed', () => {
    const climate = knownWord('climate', 0);
    const words = [climate];
    const passage = { ...passageOf('They maintain the old bridge.'), title: 'Climate change', topic: '' };
    const task: PlanItem = { id: 't-reading', module: 'reading', kind: 'reading-new', minutes: 10, status: 'pending', note: '', refs: [passage.id] };
    const vocabTask: PlanItem = { id: 't-vocab', module: 'vocabulary', kind: 'new-preview', minutes: 4, status: 'pending', note: '', refs: [climate.id] };
    const tasks = [vocabTask, task];
    const focus = buildPlanFocus({ now: NOW, tasks, words, records: [], miniUnit: null, passages: [passage] }).focus;
    const material = focus.materials[0];
    assert.deepEqual(material.targetWordIds, [], '标题里的 climate 不是正文命中');
    assert.equal(material.matchedBy, 'none');
    const withBody = { ...passage, text: 'These climates shifted, and the old bridge held.', sentences: undefined };
    const bodyFocus = buildPlanFocus({ now: NOW, tasks, words, records: [], miniUnit: null, passages: [withBody] }).focus;
    assert.deepEqual(bodyFocus.materials[0].targetWordIds, [climate.id]);
    assert.equal(bodyFocus.materials[0].matchedBy, 'text-observed');
    assert.ok(bodyFocus.materials[0].note.includes('climates'));
    // 主题完全一致：可以标 topic-observed，但正文没有词仍不记词。
    const sameTheme = { ...passage, topic: 'climate' };
    const themed = buildPlanFocus({ now: NOW, tasks, words, records: [], miniUnit: { id: 'u1', theme: 'Climate', targetWords: [], targetGrammar: [] } as unknown as import('../src/types.ts').MiniUnit, passages: [sameTheme] }).focus;
    assert.deepEqual(themed.materials[0].targetWordIds, []);
    assert.equal(themed.materials[0].matchedBy, 'topic-observed');
});

function source(over: Partial<InputSource>): InputSource {
    return { id: 's', title: 't', kind: 'video', url: 'https://example.test/x', topic: '', durationMinutes: 12, difficultyEstimate: null, createdAt: NOW, ...over };
}
const transcriptOf = (sourceId: string, text: string, provenance: 'official_subtitle' | 'machine_generated_unverified'): import('../src/types.ts').Transcript => ({
    id: `tr-${sourceId}`, sourceId, language: 'en', provenance, timed: false, hash: 'h', createdAt: NOW, updatedAt: NOW,
    cues: [{ startMs: 0, endMs: 0, text, language: 'en', provenance }],
});

test('输入材料：主题与 Mini Unit 完全一致的文章优先于标题含词的视频，并如实标出听力缺口', () => {
    const article = source({ id: 'a1', kind: 'article', contentType: 'article', title: 'Ocean heat', topic: 'climate 气候', url: 'https://example.test/ocean', durationMinutes: 8 });
    const video = source({ id: 'v1', title: 'Climate talk', topic: 'space weather', url: 'https://example.test/v', durationMinutes: 20 });
    const d = planInputTask({ sources: [video, article], sessions: [], now: NOW, availableMinutes: 15, energy: 'normal', targetWords: ['climate'], miniUnitTheme: 'Climate, 气候' })!;
    assert.equal(d.sourceId, 'a1');
    assert.equal(d.mediaKind, 'article');
    assert.equal(d.listeningGap, true);
    assert.ok(d.reasons.includes('input-topic-exact-mini-unit'));
    assert.ok(d.reasons.includes('media-article'));
    assert.ok(d.reasons.includes('input-article-real-material'));
    assert.ok(d.reasons.includes('listening-gap-no-playable-media'));
    assert.equal(d.reasons.some(r => r.startsWith('input-transcript-match-')), false, '没有字幕就不能声称正文命中');
    assert.ok(d.reasons.includes('existing-material-import-affordance'));
});

test('输入材料：直接音频 URL 即使类型是 other 也识别为 audio，且不把 URL 形态当作已验证播放', () => {
    const audio = source({ id: 'jpl', kind: 'other', contentType: 'other', title: 'JPL Earth audio', topic: 'earth climate', url: 'https://example.test/jpl-original.mp3', durationMinutes: 1 });
    const d = planInputTask({ sources: [audio], sessions: [], now: NOW, availableMinutes: 15, energy: 'normal', targetWords: ['climate'] })!;
    assert.equal(d.mediaKind, 'audio');
    assert.equal(d.listeningGap, false);
    assert.ok(d.reasons.includes('media-audio'));
    assert.ok(d.reasons.includes('media-audio-url-shape:playback-unverified'));
    assert.ok(d.reasons.includes('input-topic-match-1'));
});

test('输入材料：只有 provenance 可信的字幕正文才算词汇/语法证据', () => {
    const video = source({ id: 'v2', title: 'NASA climate', topic: 'space weather', url: 'https://example.test/v2' });
    const trusted = planInputTask({
        sources: [video], sessions: [], now: NOW, availableMinutes: 15, energy: 'normal', targetWords: ['influence'],
        transcripts: [transcriptOf('v2', NASA, 'official_subtitle')],
    })!;
    assert.ok(trusted.reasons.some(r => r.startsWith('input-transcript-match-1:')), trusted.reasons.join(','));
    assert.deepEqual(trusted.transcriptWords, ['influence']);
    assert.ok(trusted.transcriptGrammar?.includes('verb.modal'));
    const untrusted = planInputTask({
        sources: [video], sessions: [], now: NOW, availableMinutes: 15, energy: 'normal', targetWords: ['influence'],
        transcripts: [transcriptOf('v2', NASA, 'machine_generated_unverified')],
    })!;
    assert.equal(untrusted.reasons.some(r => r.startsWith('input-transcript-match-')), false);
    assert.ok(untrusted.reasons.includes('no-trusted-transcript:topic-only'));
    assert.equal(untrusted.transcriptWords, undefined);
});

test('输入材料：未完成会话按预算继续，不新建重复材料任务', () => {
    const video = source({ id: 'v3', title: 'Long talk', topic: 'space', url: 'https://example.test/v3', durationMinutes: 40 });
    const session = { id: 'is1', sourceId: 'v3', status: 'active', startedAt: NOW - 60000, plannedMinutes: 30 } as unknown as InputSession;
    const d = planInputTask({ sources: [video], sessions: [session], now: NOW, availableMinutes: 8, energy: 'normal' })!;
    assert.equal(d.kind, 'input-continue');
    assert.equal(d.sessionId, 'is1');
    assert.equal(d.minutes, 8);
    assert.ok(d.reasons.includes('resume-existing-session'));
    assert.ok(d.reasons.includes('budget-8min'));
});

test('本地绝对音频路径（/jpl-original.mp3）识别为 audio，但不把 URL 形态说成已验证播放', () => {
    const audio = source({ id: 'jpl', kind: 'other', contentType: 'other', title: 'JPL Earth audio', topic: 'earth', url: 'http://127.0.0.1:4173/jpl-original.mp3', durationMinutes: 2 });
    const d = planInputTask({ sources: [audio], sessions: [], now: NOW, availableMinutes: 10, energy: 'normal', targetWords: ['climate'] })!;
    assert.equal(d.mediaKind, 'audio');
    assert.ok(d.reasons.includes('media-audio'));
    assert.ok(d.reasons.includes('media-audio-url-shape:playback-unverified'));
    assert.equal(d.reasons.some(r => r.startsWith('played') || r.includes('verified-playback')), false);
});
