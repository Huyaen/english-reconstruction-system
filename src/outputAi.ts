// —— Phase 9：AI 诊断编排（复用 Phase 6 传输层与质量门）——
// 不新建 SDK、不无限重试；校验失败只做有限次修正重试；失败时原文仍在。
import { AIError, addUsage, chat, classifyThrown, privacySummary, type AIErrorInfo, type AIProviderConfig, type AIUsage } from './aiProvider.ts';
import { parseModelJson } from './aiJson.ts';
import { fence, fnv1a } from './prompts/registry.ts';
import { OUTPUT_DIAGNOSE_PROMPT, OUTPUT_PROMPT_VERSION, type OutputPromptInput } from './prompts/output.ts';
import { qualityGate, validateOutputFeedback, type FeedbackContext } from './outputFeedback.ts';
import { localChecks } from './outputDiagnosis.ts';
import type { GenMeta } from './aiGenerate.ts';
import type { OutputFeedback, OutputFeedbackFailure } from './types.ts';
export type OutputGenResult = {
    ok: true;
    feedback: OutputFeedback;
    meta: GenMeta;
    warnings: string[];
    firstFailure?: OutputFeedbackFailure;
} | {
    ok: false;
    error: AIErrorInfo;
    attempts: number;
    issues: string[];
    localSpans: ReturnType<typeof localChecks>['spans'];
    firstFailure?: OutputFeedbackFailure;
};
const MAX_ATTEMPTS = 3;
function hostOf(endpoint: string): string {
    try {
        return new URL(endpoint).host;
    }
    catch {
        return 'unknown';
    }
}
function repairSuffix(issues: string[]): string {
    return `上一份输出没有通过契约校验，问题如下：\n${issues.slice(0, 8).map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\n只输出修正后的 JSON 对象；不要解释；所有 original 必须逐字来自学习者的 TEXT，start/end 必须精确对应。`;
}
type ResponseSchema = { properties?: Record<string, ResponseSchema>; items?: ResponseSchema };
/** 只保留契约字段名、JSON 类型、数组项和未知键数量。响应里的值及自定义键一律丢弃。 */
function safeResponseShape(value: unknown, schema: ResponseSchema): unknown {
    if (Array.isArray(value)) {
        return { type: 'array', length: value.length, items: schema.items
            ? value.slice(0, 8).map(item => safeResponseShape(item, schema.items!)) : [] };
    }
    if (value && typeof value === 'object') {
        const response = value as Record<string, unknown>;
        const entries = Object.entries(schema.properties ?? {}).filter(([key]) => Object.hasOwn(response, key));
        return { type: 'object', unknownFields: Object.keys(response).length - entries.length,
            fields: Object.fromEntries(entries.map(([key, field]) => [key, safeResponseShape(response[key], field)])) };
    }
    return value === null ? 'null' : typeof value;
}
function liveContractIssues(value: unknown): string[] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ['反馈不是 JSON 对象'];
    const response = value as Record<string, unknown>;
    const issues = ['priorityIssues', 'corrections', 'strengths', 'grammarConceptIds', 'targetWordIds', 'confirmedTargetWords']
        .filter(field => !Array.isArray(response[field])).map(field => `${field} 必须是数组`);
    if (response.promptVersion !== OUTPUT_PROMPT_VERSION) issues.push('promptVersion 与本次请求不一致');
    if (typeof response.noCorrectionNeeded !== 'boolean') issues.push('noCorrectionNeeded 必须是布尔值');
    if (!Object.hasOwn(response, 'upgrade')) issues.push('upgrade 缺失；无需升级时填写 null');
    return issues;
}
function groundUniqueQuotes(value: unknown, text: string): unknown {
    if (!value || typeof value !== 'object') return value;
    const result = { ...value } as Record<string, unknown>;
    for (const field of ['priorityIssues', 'corrections']) {
        if (!Array.isArray(result[field])) continue;
        result[field] = result[field].map((span: unknown) => {
            if (!span || typeof span !== 'object') return span;
            const row = span as Record<string, unknown>;
            const quote = typeof row.original === 'string' ? row.original.trim() : '';
            if (!quote) return row;
            const start = text.indexOf(quote);
            if (start < 0 || text.indexOf(quote, start + 1) >= 0) return row;
            return { ...row, start, end: start + quote.length };
        });
    }
    return result;
}
export interface DiagnoseInput extends OutputPromptInput {
    spec: FeedbackContext['spec'];
    /** 允许引用的语法概念 id（来自 Phase 4 图谱） */
    grammarConceptIds: string[];
    /** 目标词白名单 */
    targetWordIds: string[];
}
export async function diagnoseOutput(input: DiagnoseInput, cfg: AIProviderConfig, deps: {
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    knownMode?: 'json_schema' | 'json_object' | 'text';
} = {}, signal?: AbortSignal): Promise<OutputGenResult> {
    const now = deps.now ?? (() => Date.now());
    const local = localChecks(input.text, input.spec);
    const ctx: FeedbackContext = {
        text: input.text,
        spec: input.spec,
        scope: input.scope,
        sourceProvenance: input.materialExcerpt ? 'user_text+material_excerpt' : 'user_text',
        promptVersion: OUTPUT_PROMPT_VERSION,
        grammarConceptIds: input.grammarConceptIds,
        targetWords: input.targetWords,
        targetWordIds: input.targetWordIds,
    };
    const built = OUTPUT_DIAGNOSE_PROMPT.build({
        ...input, targetGrammar: input.targetGrammar.filter(id => input.grammarConceptIds.includes(id)),
    });
    const promptHash = OUTPUT_DIAGNOSE_PROMPT.fingerprint();
    const privacy = privacySummary({ targetWords: input.targetWords, grammarTargets: input.targetGrammar, excerptChars: input.materialExcerpt.length, hasNotes: false });
    let usage: AIUsage = { promptTokens: 0, completionTokens: 0, estimated: false };
    let attempts = 0;
    let lastIssues: string[] = [];
    let lastError: AIErrorInfo | null = null;
    let firstFailure: OutputFeedbackFailure | undefined;
    const saveFailure = (stage: OutputFeedbackFailure['stage'], issues: string[], content?: string, value?: unknown) => {
        firstFailure ??= {
            stage, issues: issues.slice(0, 8), responseChars: content?.length ?? null,
            responseShape: value === undefined ? null : safeResponseShape(value, OUTPUT_DIAGNOSE_PROMPT.outputSchema),
        };
    };
    for (let attempt = 1; attempt <= Math.min(MAX_ATTEMPTS, cfg.maxRetries + 1); attempt += 1) {
        attempts = attempt;
        let received: string | undefined;
        let truncated = false;
        try {
            const res = await chat(cfg, {
                system: built.system,
                user: attempt === 1 ? built.user : `${built.user}\n\n${repairSuffix(lastIssues)}`,
                jsonSchema: OUTPUT_DIAGNOSE_PROMPT.outputSchema,
                schemaName: OUTPUT_DIAGNOSE_PROMPT.schemaName,
                observeContent: (content, reason) => { received = content; truncated = reason === 'length'; },
            }, { ...deps, knownMode: deps.knownMode }, signal);
            usage = addUsage(usage, res.usage);
            const parsed = parseModelJson(res.text);
            if (!parsed.ok) {
                lastIssues = [parsed.error ?? '输出不是 JSON'];
                saveFailure('json', lastIssues, res.text);
                continue;
            }
            const shapeIssues = liveContractIssues(parsed.value);
            const checked = validateOutputFeedback(groundUniqueQuotes(parsed.value, input.text), ctx);
            if (!checked.ok || shapeIssues.length) {
                lastIssues = [...shapeIssues, ...(!checked.ok ? checked.issues : [])];
                saveFailure('contract', lastIssues, res.text, parsed.value);
                continue;
            }
            const gate = qualityGate(checked.value, ctx);
            if (!gate.ok) {
                lastIssues = gate.issues;
                saveFailure('quality', lastIssues, res.text, parsed.value);
                continue;
            }
            const meta: GenMeta = {
                promptId: OUTPUT_DIAGNOSE_PROMPT.promptId,
                promptVersion: OUTPUT_DIAGNOSE_PROMPT.version,
                promptHash,
                providerHost: hostOf(cfg.endpoint),
                model: cfg.model,
                structuredMode: deps.knownMode ?? 'auto',
                attempts,
                usage,
                generatedAt: now(),
                contentHash: fnv1a(`${input.text.trim().toLowerCase()}|${OUTPUT_PROMPT_VERSION}`),
                privacy,
                metered: !!cfg.meterAttempt,
            };
            return { ok: true, feedback: checked.value, meta, warnings: [...checked.warnings, ...gate.warnings, ...local.notes], firstFailure };
        }
        catch (err) {
            const info = err instanceof AIError ? err.info : classifyThrown(err);
            lastError = info;
            saveFailure('transport', [truncated ? 'finish_reason: length' : info.code],
                received, received ? parseModelJson(received).value : undefined);
            // 只有"输出不可用/格式不支持"才值得重试；鉴权/限流直接结束，避免重复扣费
            if (!info.retryable || info.code !== 'invalid-response') {
                return { ok: false, error: info, attempts, issues: lastIssues.length ? lastIssues : [info.code], localSpans: local.spans, firstFailure };
            }
        }
    }
    return {
        ok: false,
        error: lastError ?? { code: 'invalid-response' as const, message: '反馈格式反复不符合契约', hint: '换一个模型或稍后重试；原文已保存。', retryable: false, status: null },
        attempts,
        issues: lastIssues.length ? lastIssues : ['反馈未通过校验'],
        localSpans: local.spans,
        firstFailure,
    };
}
/** 材料摘要只允许来自真实 transcript / passage；没有就返回空串（不编造内容） */
export function materialExcerptOf(input: {
    transcriptText?: string;
    passageText?: string;
    reflectionSummary?: string;
    limit?: number;
}): string {
    const raw = input.transcriptText || input.passageText || '';
    if (!raw)
        return '';
    return fence('material', raw.slice(0, input.limit ?? 1200));
}
