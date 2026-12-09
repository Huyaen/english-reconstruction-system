import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOutputFeedback, buildUnavailableFeedback, qualityGate, ERROR_LABELS, type FeedbackContext } from '../src/outputFeedback.ts';
import { buildTaskSpec } from '../src/outputTask.ts';
import type { OutputFeedback } from '../src/types.ts';
import { diagnoseOutput } from '../src/outputAi.ts';
import { normalizeAIConfig } from '../src/aiProvider.ts';
import { OUTPUT_PROMPT_VERSION } from '../src/prompts/output.ts';
const NOW = 1700000000000;
const TEXT = 'He go to school yesterday. I like it.';
const spec = buildTaskSpec({ taskType: 'one_sentence', topic: 'school', sourceType: 'free', now: NOW });
const ctx: FeedbackContext = { text: TEXT, spec, scope: 'language_only', sourceProvenance: 'user_text', promptVersion: 'output.diagnose@1.0.0', grammarConceptIds: ['g.tense'], targetWords: [] };
function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        communicationGoal: 'say what happened yesterday',
        meaningAssessment: 'delivered',
        meaningBasis: 'ai_estimated',
        meaningConfidence: 0.5,
        strengths: ['The main meaning is clear: something happened yesterday.'],
        priorityIssues: [{ type: 'tense', original: 'go', proposed: 'went', start: 3, end: 5, explanation: 'yesterday 指过去，动词需要过去式', severity: 'major', confidence: 0.9, grammarConceptId: 'g.tense', targetWordId: null }],
        corrections: [{ type: 'tense', original: 'go', proposed: 'went', start: 3, end: 5, explanation: 'yesterday 指过去，动词需要过去式', severity: 'major', confidence: 0.9, grammarConceptId: 'g.tense', targetWordId: null }],
        grammarConceptIds: ['g.tense'],
        targetWordIds: [],
        confirmedTargetWords: [],
        upgrade: null,
        nextPractice: 'Write one more sentence about yesterday.',
        feedbackScope: 'language_only',
        sourceProvenance: 'user_text',
        uncertainty: 'I only checked the language, not the facts.',
        promptVersion: 'output.diagnose@1.0.0',
        noCorrectionNeeded: false,
        ...over,
    };
}
test('合法反馈通过校验，并保留 span 与解释', () => {
    const r = validateOutputFeedback(payload(), ctx);
    assert.equal(r.ok, true);
    if (!r.ok)
        return;
    assert.equal(r.value.priorityIssues.length, 1);
    assert.equal(r.value.priorityIssues[0]!.original, 'go');
    assert.equal(r.value.feedbackScope, 'language_only');
    assert.equal(r.value.noCorrectionNeeded, false);
});
test('引用不存在的原文位置必须整条拒绝', () => {
    const bad = payload({ priorityIssues: [{ type: 'tense', original: 'goes', proposed: 'went', start: 3, end: 7, explanation: '错误引用', severity: 'major', confidence: 0.9 }] });
    const r = validateOutputFeedback(bad, ctx);
    assert.equal(r.ok, false);
    if (r.ok)
        return;
    assert.match(r.issues.join(' '), /位置不成立/);
});
test('目标词确认必须属于本次目标且正文实际出现', () => {
    const checked = validateOutputFeedback(payload({ confirmedTargetWords: ['SCHOOL', 'park', 'like'] }), {
        ...ctx, targetWords: ['school', 'park'],
    });
    assert.equal(checked.ok, true);
    if (checked.ok)
        assert.deepEqual(checked.value.confirmedTargetWords, ['school']);
});
test('越界字段被拒绝：无 strengths、优先级超过 3 条、scope 不匹配', () => {
    assert.equal(validateOutputFeedback(payload({ strengths: [] }), ctx).ok, false);
    const many = [0, 1, 2, 3].map(i => ({ type: 'other', original: TEXT[i], proposed: 'X', start: i, end: i + 1, explanation: '这是一处修改建议', severity: 'minor', confidence: 0.6 }));
    assert.equal(validateOutputFeedback(payload({ priorityIssues: many }), ctx).ok, false);
    const scope = validateOutputFeedback(payload({ feedbackScope: 'content_checked' }), ctx);
    assert.equal(scope.ok, false);
});
test('语言范围内不得宣称内容事实正确', () => {
    const claim = payload({ strengths: ['这篇总结事实完全正确，准确复述了视频内容。'] });
    const r = validateOutputFeedback(claim, ctx);
    assert.equal(r.ok, false);
    if (!r.ok)
        assert.match(r.issues.join(' '), /事实正确/);
});
test('升级建议：不能一次跳级，必须单维度、可理解', () => {
    const tooLong = payload({ upgrade: { original: 'He go to school yesterday.', suggested: 'Despite the inclement weather conditions that prevailed throughout the preceding day, he nevertheless proceeded to attend his educational institution.', why: 'more advanced', changes: ['a'], newGrammar: ['g.tense', 'g.clause'], newWords: ['inclement', 'prevailed', 'nevertheless'], singleDimension: true } });
    assert.equal(validateOutputFeedback(tooLong, ctx).ok, false);
    const twoDims = payload({ upgrade: { original: 'He go to school yesterday.', suggested: 'He went to school yesterday.', why: '时态正确', changes: ['go→went'], newGrammar: [], newWords: [], singleDimension: false } });
    assert.equal(validateOutputFeedback(twoDims, ctx).ok, false);
    const good = payload({ upgrade: { original: 'He go to school yesterday.', suggested: 'He went to school yesterday.', why: '把时间与动词时态对上', changes: ['go→went'], newGrammar: [], newWords: [], singleDimension: true } });
    assert.equal(validateOutputFeedback(good, ctx).ok, true);
});
test('没有问题时允许 noCorrectionNeeded，不能自相矛盾', () => {
    const clean = payload({ priorityIssues: [], corrections: [], noCorrectionNeeded: true });
    assert.equal(validateOutputFeedback(clean, ctx).ok, true);
    const contradict = payload({ noCorrectionNeeded: true });
    assert.equal(validateOutputFeedback(contradict, ctx).ok, false);
});
test('未核对材料不能自称有来源支持，目标词确认必须是词数组', () => {
    const scope = { ...ctx, scope: 'content_unverified' as const };
    const unsupported = validateOutputFeedback(payload({ feedbackScope: 'content_unverified', meaningBasis: 'supported_by_source' }), scope);
    assert.equal(unsupported.ok && qualityGate(unsupported.value, scope).ok, false);
    const invalid = validateOutputFeedback(payload({ confirmedTargetWords: 'school' }), ctx);
    assert.equal(invalid.ok, false);
});
test('AI 不可用时给出明确不可用反馈，不冒充语法诊断', () => {
    const fb = buildUnavailableFeedback(ctx, [], '没有配置 AI Provider');
    assert.equal(fb.meaningAssessment, 'unavailable');
    assert.equal(fb.meaningBasis, 'unknown');
    assert.equal(fb.feedbackScope, 'language_only');
    assert.equal(fb.promptVersion, 'local@0');
    assert.equal(fb.upgrade, null);
    const gate = qualityGate(fb, ctx);
    assert.equal(gate.ok, true);
});
test('质量门：拦截无依据的原文片段与过高置信度', () => {
    const fb: OutputFeedback = {
        communicationGoal: 'x', meaningAssessment: 'delivered', meaningBasis: 'ai_estimated', meaningConfidence: 0.95,
        strengths: ['ok'], priorityIssues: [], corrections: [], grammarConceptIds: [], targetWordIds: [],
        upgrade: null, nextPractice: 'x', feedbackScope: 'language_only', sourceProvenance: 'user_text',
        uncertainty: '', promptVersion: 'output.diagnose@1.0.0', noCorrectionNeeded: true,
    };
    const gate = qualityGate(fb, ctx);
    assert.equal(gate.ok, false);
    assert.match(gate.issues.join(' '), /过高置信度/);
    const ungrounded = qualityGate({ ...fb, meaningConfidence: 0.4, corrections: [{ type: 'tense', original: 'nope', proposed: 'x', start: 0, end: 4, explanation: '不存在', severity: 'minor', confidence: 0.5 }] }, ctx);
    assert.equal(ungrounded.ok, false);
    assert.ok(ERROR_LABELS.tense);
});
test('写作拒绝后保留首个脱敏响应和具体字段；关闭重试只发一次', async () => {
    const privateValue = '私人原稿和凭据都不能进入诊断记录';
    const invalid = payload({
        promptVersion: OUTPUT_PROMPT_VERSION,
        strengths: [privateValue],
        priorityIssues: [{ ...(payload().priorityIssues as object[])[0], original: privateValue }],
        [privateValue]: privateValue,
    });
    let requests = 0;
    const result = await diagnoseOutput({
        ...ctx, taskType: 'one_sentence', topic: '', communicationGoal: spec.communicationGoal, targetWords: [],
        targetWordIds: [], targetGrammar: [], grammarConceptIds: ['g.tense'], materialExcerpt: '', learnerLevel: 'beginner',
    }, normalizeAIConfig({ endpoint: 'https://example.test/v1', model: 'fixture', key: 'fixture', maxRetries: 0, structuredMode: 'json_object' }), {
        fetchImpl: async () => {
            requests += 1;
            return Response.json({ choices: [{ message: { content: JSON.stringify(invalid) }, finish_reason: 'stop' }] });
        },
    });
    assert.equal(requests, 1);
    assert.equal(result.ok, false);
    assert.equal(result.firstFailure?.stage, 'contract');
    assert.match(result.firstFailure?.issues.join(' ') ?? '', /priorityIssues\[0\]\.original/);
    const diagnostic = JSON.stringify(result.firstFailure);
    assert.ok(diagnostic.includes('strengths'));
    assert.ok(!diagnostic.includes(privateValue));
});
test('一次回复被供应商截断时，诊断保留阶段且不复制文本', async () => {
    const text = '私人学习初稿';
    const partial = '{"strengths": ["' + text;
    const result = await diagnoseOutput({
        ...ctx, taskType: 'one_sentence', topic: '', communicationGoal: spec.communicationGoal, targetWords: [],
        targetWordIds: [], targetGrammar: [], grammarConceptIds: [], materialExcerpt: '', learnerLevel: 'beginner',
    }, normalizeAIConfig({ endpoint: 'https://example.test/v1', model: 'fixture', key: 'fixture', maxRetries: 0, structuredMode: 'json_object' }), {
        fetchImpl: async () => Response.json({ choices: [{ message: { content: partial }, finish_reason: 'length' }] }),
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.firstFailure, { stage: 'transport', issues: ['finish_reason: length'], responseChars: partial.length, responseShape: null });
});
test('当前契约派生纠错标记并保留重大问题；历史反馈的冲突仍拒绝', async () => {
    const contradictory = payload({ promptVersion: OUTPUT_PROMPT_VERSION, noCorrectionNeeded: true, corrections: [] });
    assert.equal(validateOutputFeedback(contradictory, ctx).ok, false);
    const result = await diagnoseOutput({
        ...ctx, taskType: 'one_sentence', topic: '', communicationGoal: spec.communicationGoal, targetWords: [],
        targetWordIds: [], targetGrammar: [], grammarConceptIds: ['g.tense'], materialExcerpt: '', learnerLevel: 'beginner',
    }, normalizeAIConfig({ endpoint: 'https://example.test/v1', model: 'fixture', key: 'fixture', maxRetries: 0, structuredMode: 'json_object' }), {
        fetchImpl: async () => Response.json({ choices: [{ message: { content: JSON.stringify(contradictory) } }] }),
    });
    assert.ok(result.ok);
    assert.equal(result.feedback.noCorrectionNeeded, false);
    assert.equal(result.feedback.priorityIssues[0]?.severity, 'major');
    assert.equal(result.feedback.priorityIssues[0]?.original, 'go');
});
