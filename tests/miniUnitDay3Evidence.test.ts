// Day 3（迁移日）证据口径回归：
//  - 真实新材料 + 独立完成的阅读会话才算迁移；旧材料、跑题材料、没读完、用过帮助的都不冒充独立迁移；
//  - 只有“真正写完且带目标词独立产出证据”的单元表达记录才算当天活动，空壳完成不算；
//  - 老状态（Day 1/2 记录、revision、目标）不被改写。
import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { emptyData } from '../src/db.ts';
import { createUnit, loadUnit, saveUnit } from '../src/miniUnitStore.ts';
import { completeToday } from '../src/miniUnitActions.ts';
import { dayEvidenceIds, dayTransferCandidates, dayTransferEvidence, meaningfulUnitOutputs } from '../src/miniUnitEvidence.ts';
import { applyUnitEvent, guardDecision, evaluateUnit } from '../src/miniUnit.ts';
import { collectUnitEvidence } from '../src/miniUnitEvidence.ts';
import type { Data, MiniUnit, OutputAttempt, Passage, ReadingSession } from '../src/types.ts';

const T0 = new Date(2026, 11, 8, 10, 0, 0).getTime(); // 2026-12-08
const DAY = 86400000;
const D1 = T0 + 1000;        // Day 1 完成
const D2 = T0 + DAY + 1000;  // Day 2 完成
const D3 = T0 + 2 * DAY + 5000; // Day 3 窗口内的阅读时刻
const ANCHOR = 'p-anchor';

function passage(over: Partial<Passage> = {}): Passage {
    const text = over.text ?? 'Solar activity is not responsible for the warming trend we have measured since 1950.';
    return {
        id: 'p-x', title: 'Solar influence on climate', text, sourceType: 'import', sourceUrl: '',
        topic: 'climate change', wordCount: text.split(/\s+/).length, difficulty: 'medium',
        createdAt: T0 - DAY, contentHash: `hash-${over.id ?? 'p-x'}`, ...over,
    };
}
function reading(over: Partial<ReadingSession> & { id: string; passageId: string; at: number }): ReadingSession {
    const base: ReadingSession = {
        id: over.id, passageId: over.passageId, wordCount: 25, durationMs: 600000, unknownWords: [], vagueWords: [],
        unknownRate: 0, firstPassComprehension: 50, secondPassComprehension: 60, readingSpeed: 100,
        structureErrors: 0, translationDependence: 1, summary: '', stage: 8, at: over.at,
        detail: {
            stage: 'completed', state: 'completed', passageTitle: 'x',
            chunks: [], chunkIndex: 0, paragraphIndex: 0, coldTestDone: true,
            firstPassStartedAt: over.at - 1000, firstPassEndedAt: over.at - 500,
            rereadStartedAt: over.at - 500, rereadEndedAt: over.at,
            helps: [], marks: [], difficultSentences: [], comprehension: [], evidence: [], output: [], notes: '',
        },
    };
    return { ...base, ...over, detail: over.detail ?? base.detail };
}
function helpedSession(over: { id: string; passageId: string; at: number }): ReadingSession {
    const s = reading(over);
    return { ...s, detail: { ...s.detail!, helps: [{ id: 'h1', type: 'sentence-structure', level: 2, concept: null, stage: 'reading', at: over.at - 100 }] } };
}
function unit(over: Partial<MiniUnit> = {}): MiniUnit {
    return {
        id: 'unit-d3', theme: 'Climate Change', topic: 'climate change', whyRecommended: 'x',
        dayIndex: 2, anchorMaterialId: ANCHOR, targetWords: ['influence'], targetGrammar: ['phrase.preposition'],
        difficultyTarget: null, status: 'active', startedAt: T0, completedAt: null, dayLog: [],
        stage: 'active', plannedDays: 3,
        dayHistory: [
            { day: 1, kind: 'build', calendarDate: '2026-12-08', at: D1, summary: 'Day 1', supportLevel: 'high', evidenceIds: ['e1'], targetWordsCovered: ['influence'] },
            { day: 2, kind: 'strengthen', calendarDate: '2026-12-09', at: D2, summary: 'Day 2', supportLevel: 'medium', evidenceIds: ['e2'], targetWordsCovered: ['influence'] },
        ],
        grammarTargets: [{ conceptId: 'phrase.preposition', name: '介词短语', status: 'verified', evidence: 'e' }],
        linkedPassageIds: [ANCHOR], linkedSentenceIds: [], linkedGenerationIds: [], linkedDailyPlanIds: [],
        createdAt: T0 - DAY, updatedAt: D2, revision: 4, ...over,
    };
}
function baseData(over: Partial<Data> = {}): Data {
    const d = emptyData();
    return {
        ...d,
        passages: [
            passage({ id: ANCHOR }),
            passage({ id: 'p-transfer', sourceType: 'url', title: 'Effects of climate change', contentHash: 'h-transfer' }),
            passage({ id: 'p-prior', title: 'Older same-topic note', contentHash: 'h-prior' }),
            passage({ id: 'p-open', title: 'Unfinished same-topic', contentHash: 'h-open' }),
            passage({ id: 'p-help', title: 'Same topic with help', contentHash: 'h-help' }),
            passage({ id: 'p-foreign', topic: 'cooking', title: 'A recipe', contentHash: 'h-foreign' }),
        ],
        miniUnits: [unit()],
        ...over,
    } as Data;
}
function outputAttempt(over: Partial<OutputAttempt> = {}): OutputAttempt {
    return {
        id: 'out-unit', prompt: 'x', sourceType: 'mini_unit', sourceId: 'unit-d3', originalText: 'Solar activity does not influence the trend.',
        meaningEvidence: null, grammarEvidence: null, vocabularyEvidence: null, coherenceEvidence: null, repairAbility: null,
        corrections: [], upgradeSuggestion: '', wordCount: 6, aiEval: null, createdAt: D3 - 1000, miniUnitId: 'unit-d3',
        status: 'completed', completedAt: D3 - 500, supportLevel: 0, hintsUsed: [], targetWords: ['influence'],
        productiveEvidence: [{
            id: 'out-unit:w1', wordId: 'w1', outputAttemptId: 'out-unit', textSpan: 'influence', context: 'x',
            independent: true, assisted: false, copied: false, correctness: 'correct', confidence: 0.45,
            evidenceSource: 'output_independent', at: D3 - 500,
        }],
        ...over,
    } as OutputAttempt;
}
async function persisted(u: MiniUnit): Promise<MiniUnit> {
    // 直接落盘（每个用例独立覆盖同一条记录），revision 从 0 起算，后续 saveUnit 才能对上
    return saveUnit({ ...u, revision: 0 }, undefined);
}

test('真实同主题新材料 + 独立完成 → Day 3 有证据，并按这一个来源记迁移', async () => {
    const d = baseData({ readingSessions: [reading({ id: 'rs-ok', passageId: 'p-transfer', at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    assert.ok(dayEvidenceIds(d, u, 3).includes('rs-ok'), '完成的真实迁移阅读必须算当天证据');
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, true, r.error);
    const saved = r.unit!;
    assert.equal(saved.transfer?.sessionId, 'rs-ok');
    assert.equal(saved.transfer?.materialKind, 'authentic');
    assert.equal(saved.transfer?.independent, true);
    assert.deepEqual(saved.dayHistory?.map(x => x.day), [1, 2, 3], '老的两天记录不能被改写');
    assert.equal(saved.dayHistory?.[0]?.at, D1);
    assert.ok((saved.revision ?? 0) > (u.revision ?? 0), '完成 + 绑定迁移各自前进一次 revision');
    assert.ok((saved.dayHistory?.[2]?.evidenceIds ?? []).includes('rs-ok'));
});

test('跑题材料、没读完的都不算 Day 3 迁移证据', async () => {
    const cases: Array<[string, ReadingSession]> = [
        ['foreign', reading({ id: 'rs-foreign', passageId: 'p-foreign', at: D3 })],
        ['unfinished', reading({ id: 'rs-open', passageId: 'p-open', at: D3, detail: { ...reading({ id: 'x', passageId: 'p-open', at: D3 }).detail!, stage: 'reading', state: 'active' } })],
    ];
    for (const [name, session] of cases) {
        const d = baseData({ readingSessions: [session] });
        const u = await persisted(d.miniUnits[0]!);
        assert.equal(dayTransferCandidates(d, u, 3).length, 0, `${name} 不能成为迁移候选`);
        assert.equal(dayEvidenceIds(d, u, 3).length, 0, `${name} 不能算 Day 3 证据`);
        const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
        assert.equal(r.ok, false, `${name} 不应允许完成 Day 3`);
        assert.equal(r.unit?.transfer, undefined);
    }
    // 重读 材料 本身是真实活动，但绝不是迁移
    const d = baseData({ readingSessions: [reading({ id: 'rs-anchor', passageId: ANCHOR, at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    assert.equal(dayTransferCandidates(d, u, 3).length, 0, 'anchor 不能成为迁移候选');
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, true);
    assert.equal(r.unit?.transfer, undefined, '重读 anchor 不能写成迁移');
});

test('Day 2 之前完成的同主题阅读不算 Day 3（窗口起点是上一学习日完成时刻）', async () => {
    const d = baseData({ readingSessions: [reading({ id: 'rs-prior', passageId: 'p-prior', at: D2 - 1000 })] });
    const u = await persisted(d.miniUnits[0]!);
    assert.equal(dayTransferCandidates(d, u, 3).length, 0);
    assert.equal(dayEvidenceIds(d, u, 3).includes('rs-prior'), false);
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, false);
});

test('用过帮助的同主题阅读：可以算当天活动，但绝不标成独立迁移', async () => {
    const d = baseData({ readingSessions: [helpedSession({ id: 'rs-help', passageId: 'p-help', at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    const candidate = dayTransferEvidence(d, u, 3);
    assert.ok(candidate, '真实完成的同主题阅读仍然是真实活动');
    assert.equal(candidate!.helped, true);
    assert.equal(candidate!.independent, false);
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.unit?.transfer?.independent, false, '有辅助就不能标独立');
    assert.equal(r.unit?.transfer?.materialKind, 'authentic');
    // 完成判定不能被“有辅助的迁移”升成 verified
    const ev = collectUnitEvidence(d, r.unit!);
    const evaluation = evaluateUnit(r.unit!, ev, D3 + 2000);
    assert.equal(guardDecision(r.unit!, { ...evaluation, decision: 'completed_verified' }).decision, 'completed_limited_evidence');
});

test('同时存在跑题/旧记录/有辅助与真实独立迁移时，只绑真实那一次', async () => {
    const d = baseData({
        readingSessions: [
            reading({ id: 'rs-prior', passageId: 'p-prior', at: D2 - 1000 }),
            reading({ id: 'rs-foreign', passageId: 'p-foreign', at: D3 - 2000 }),
            helpedSession({ id: 'rs-help', passageId: 'p-help', at: D3 - 1500 }),
            reading({ id: 'rs-ok', passageId: 'p-transfer', at: D3 }),
        ],
    });
    const u = await persisted(d.miniUnits[0]!);
    const candidate = dayTransferEvidence(d, u, 3);
    assert.equal(candidate?.session.id, 'rs-ok');
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.unit?.transfer?.sessionId, 'rs-ok');
    assert.equal(r.unit?.transfer?.independent, true);
    assert.equal(r.unit?.transfer?.passageId, 'p-transfer');
});

test('单元表达：空壳完成、照抄、无文本都不算 Day 3 活动', async () => {
    const empty = outputAttempt({ id: 'out-empty', originalText: '', draftText: '', finalText: '', productiveEvidence: [] });
    const copied = outputAttempt({
        id: 'out-copied',
        productiveEvidence: [{
            id: 'out-copied:w1', wordId: 'w1', outputAttemptId: 'out-copied', textSpan: 'influence', context: 'x',
            independent: false, assisted: true, copied: true, correctness: 'questionable', confidence: 0.1,
            evidenceSource: 'output_copied', at: D3 - 500,
        }],
    });
    const d = baseData({ outputAttempts: [empty, copied] });
    const u = await persisted(d.miniUnits[0]!);
    assert.equal(meaningfulUnitOutputs(d, u, D2).length, 0);
    assert.equal(dayEvidenceIds(d, u, 3).length, 0);
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, false, '只写了一句空摘要不能算完成 Day 3');
});

test('真正写完且带独立产出证据的单元表达算 Day 3 活动，但不写 mastery', async () => {
    const good = outputAttempt();
    const d = baseData({ outputAttempts: [good] });
    const u = await persisted(d.miniUnits[0]!);
    assert.deepEqual(meaningfulUnitOutputs(d, u, D2).map(a => a.id), ['out-unit']);
    assert.ok(dayEvidenceIds(d, u, 3).includes('out-unit'));
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.unit?.transfer, undefined, '表达不能伪造阅读迁移记录');
});

test('迁移日的证据不会重复计数：同一次阅读只出现一次', async () => {
    const d = baseData({ readingSessions: [reading({ id: 'rs-ok', passageId: 'p-transfer', at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    const ids = dayEvidenceIds(d, u, 3);
    assert.equal(ids.filter(x => x === 'rs-ok').length, 1);
    assert.deepEqual(dayTransferCandidates(d, u, 3).map(c => c.session.id), ['rs-ok']);
});

test('Day 3 完成的幂等：重复点击不会写出第二条 Day 3，也不会丢掉迁移', async () => {
    const d = baseData({ readingSessions: [reading({ id: 'rs-ok', passageId: 'p-transfer', at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    const first = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(first.ok, true, first.error);
    // 同一个（已过期的）内存快照再点一次：要么幂等 noop，要么明确 stale，都不能写重复记录
    const again = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' }).catch(e => ({ ok: false as const, error: String(e?.message ?? e) }));
    assert.ok(again.ok === false || again.note?.includes('幂等'), '第二次点击只能 noop 或报 stale');
    const stored = await loadUnit('unit-d3');
    assert.equal((stored?.dayHistory ?? []).filter(x => x.day === 3).length, 1);
    assert.equal(stored?.transfer?.sessionId, 'rs-ok');
    assert.deepEqual(stored?.dayHistory?.map(x => x.day), [1, 2, 3]);
});

test('非迁移日不接受迁移候选（口径只对 Day 3 生效）', async () => {
    const d = baseData({ readingSessions: [reading({ id: 'rs-ok', passageId: 'p-transfer', at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    assert.equal(dayTransferCandidates(d, u, 2).length, 0);
    assert.equal(dayTransferCandidates(d, u, 4).length, 0);
});

test('完成 Day 3 后单元仍可正常评估（状态机没被旁路）', async () => {
    const d = baseData({ readingSessions: [reading({ id: 'rs-ok', passageId: 'p-transfer', at: D3 })] });
    const u = await persisted(d.miniUnits[0]!);
    const r = await completeToday({ data: d, unit: u, now: D3 + 1000, summary: '' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.unit?.stage, 'active');
    assert.equal(r.unit?.status, 'active');
    const finish = applyUnitEvent(r.unit!, {
        type: 'finish', now: D3 + 2000,
        evaluation: { at: D3 + 2000, decision: 'user_ended', confidence: 'low', reasons: [], evidenceRefs: [], nextActions: [], metrics: { targetWordsCovered: 1, targetWordTotal: 1, independentRecallEvidence: 0, forgottenWords: [], grammarEvidence: 0, anchorColdResult: null, supportedResult: null, transferResult: null, supportReduction: 0, translationDependence: 0, unresolvedObstacles: [], completedLearningDays: 3 } },
    });
    assert.equal(finish.ok, true);
});
