import * as XLSX from 'xlsx';
import type { Word } from './types.ts';
import { norm } from './core.ts';
import type { WordBook } from './types.ts';
export type Row = Pick<Word, 'en' | 'zh' | 'pos' | 'phonetic' | 'example' | 'collocation' | 'difficulty' | 'tags'>;
export type ImportField = keyof Row;
export interface ImportColumnMap {
    headerRow: number | null;
    columns: Partial<Record<ImportField, number>>;
}
export interface ImportDiagnostics {
    sheetName: string;
    headerRow: number | null;
    mapping: Partial<Record<ImportField, { column: number; header: string }>>;
    dataRows: number;
    validRows: number;
    blankRows: number;
    invalidRows: number;
    missingEnglish: number;
    missingChinese: number;
    uniqueEnglish: number;
    /** 整行内容完全相同、被原样跳过 */
    exactDuplicates: number;
    /** 词头重复但没有带来新释义/词性（例如只改了备注列） */
    redundantRows: number;
    mergedGroups: number;
    mergedRows: number;
    duplicateRatio: number;
    suspiciousEnglish: number;
    suspiciousChinese: number;
    distinctMeanings: number;
    notes: string[];
}
export interface Parsed {
    rows: Row[];
    duplicates: number;
    errors: string[];
    diagnostics: ImportDiagnostics;
    mapping: ImportColumnMap;
    /** true = 文件结构无法可靠推断，必须由用户选列后重新解析；此时 rows 为空。 */
    needsMapping: boolean;
    sheetName: string;
}
export interface ImportOptions extends Partial<ImportColumnMap> {
    sheetName?: string;
    /** 用户已确认列映射时仍允许可疑数据（仅测试/显式覆盖使用） */
    allowSuspect?: boolean;
}
export interface ImportSheet {
    name: string;
    rows: unknown[][];
    rowCount: number;
}
export interface WorkbookInspection {
    sheets: ImportSheet[];
}
// 表头别名：default 的原书英文优先于导入词头；两者同时存在时仍可手动改列。
const aliases: Record<ImportField, string[]> = {
    en: ['en', 'english', 'word', '英文', '单词', '英语', '原书英文', '原英文', '英文原文', '英文原词', '原词', '单词原形', 'headword', 'entry', 'term', '导入词头', '词头'],
    zh: ['zh', 'chinese', 'meaning', 'translation', '中文', '释义', '中文释义', '中文意思', '意思', '词义', '汉译'],
    pos: ['pos', 'partofspeech', '词性', '词类'],
    phonetic: ['phonetic', '音标', '发音'],
    example: ['example', 'sentence', '例句', '示例', '例句原文'],
    collocation: ['collocation', '搭配', '高频搭配', '词组'],
    difficulty: ['difficulty', 'level', '等级', '难度'],
    tags: ['tags', '标签', '分类'],
};
// 默认英文列优先级：原书英文 → 导入词头 → 其它英文别名。
const EN_ORIGINAL = ['原书英文', '原英文', '英文原文', '英文原词', '原词', '英文', 'english', 'word', 'en', '单词', '英语', 'headword', 'entry', 'term'];
const EN_HEADWORD = ['导入词头', '词头', '单词原形'];
const MAX_HEADER_SCAN = 10;
const SUSPECT_RATIO = 0.2;
const IMPLAUSIBLE_DUPLICATE_RATIO = 0.5;
const MIN_ROWS_FOR_DUPLICATE_GUARD = 20;
function headerKey(value: unknown): string {
    return norm(String(value ?? '')).replace(/[\s_\-/\\|:：.。()（）【】\[\]]+/g, '');
}
function aliasSet(): Map<string, ImportField> {
    const map = new Map<string, ImportField>();
    for (const [field, list] of Object.entries(aliases) as Array<[ImportField, string[]]>) {
        for (const alias of list) {
            const key = headerKey(alias);
            if (key && !map.has(key))
                map.set(key, field);
        }
    }
    return map;
}
const ALIAS_LOOKUP = aliasSet();
function rowCells(values: unknown[]): string[] {
    return values.map(v => String(v ?? '').trim());
}
function hasChinese(value: string): boolean {
    return /[\u3400-\u9fff]/.test(value);
}
function hasLatin(value: string): boolean {
    return /[a-zA-Z]/.test(value);
}
function mostlyChinese(values: string[]): number {
    return values.filter(v => v && hasChinese(v) && !hasLatin(v)).length;
}
function mostlyLatin(values: string[]): number {
    return values.filter(v => v && hasLatin(v) && !hasChinese(v)).length;
}
function columnsAtHeader(rows: unknown[][], headerRow: number): Partial<Record<ImportField, number>> {
    const cells = rowCells(rows[headerRow] ?? []);
    const columns: Partial<Record<ImportField, number>> = {};
    for (let c = 0; c < cells.length; c++) {
        const field = ALIAS_LOOKUP.get(headerKey(cells[c]));
        if (field && columns[field] === undefined)
            columns[field] = c;
    }
    const normalized = cells.map(headerKey);
    // 原书英文优先于导入词头；两者都在时仍可手动改列。
    const originalKeys = EN_ORIGINAL.map(headerKey);
    const original = originalKeys.findIndex(a => normalized.includes(a));
    if (original >= 0)
        columns.en = normalized.indexOf(originalKeys[original]);
    else {
        const headwordKeys = EN_HEADWORD.map(headerKey);
        const headword = headwordKeys.findIndex(a => normalized.includes(a));
        if (headword >= 0)
            columns.en = normalized.indexOf(headwordKeys[headword]);
    }
    return columns;
}
function detectHeader(rows: unknown[][]): {
    headerRow: number | null;
    columns: Partial<Record<ImportField, number>>;
    score: number;
} {
    let best: { headerRow: number; columns: Partial<Record<ImportField, number>>; score: number } | null = null;
    const scan = Math.min(MAX_HEADER_SCAN, rows.length);
    for (let r = 0; r < scan; r++) {
        const columns = columnsAtHeader(rows, r);
        if (columns.en === undefined || columns.zh === undefined)
            continue;
        const score = Object.keys(columns).length;
        if (!best || score > best.score)
            best = { headerRow: r, columns, score };
    }
    return best ?? { headerRow: null, columns: {}, score: 0 };
}
function headerlessColumns(rows: unknown[][]): { columns: Partial<Record<ImportField, number>>; reason: string } {
    const nonEmpty = rows.filter(r => r.some(v => String(v ?? '').trim() !== ''));
    if (!nonEmpty.length)
        return { columns: {}, reason: '没有可读的数据行' };
    const width = Math.max(...nonEmpty.map(r => r.length));
    const used: number[] = [];
    for (let c = 0; c < width; c++) {
        if (nonEmpty.some(r => String(r[c] ?? '').trim() !== ''))
            used.push(c);
    }
    if (used.length !== 2)
        return { columns: {}, reason: `没有表头，且检测到 ${used.length} 个非空列；只有可靠的两列（英文 + 中文）才能自动推断，请手动选择列` };
    const [a, b] = used;
    const colA = nonEmpty.map(r => String(r[a] ?? '').trim()).filter(Boolean);
    const colB = nonEmpty.map(r => String(r[b] ?? '').trim()).filter(Boolean);
    const aZh = mostlyChinese(colA), aEn = mostlyLatin(colA);
    const bZh = mostlyChinese(colB), bEn = mostlyLatin(colB);
    if (bEn >= bZh && aZh >= aEn)
        return { columns: { en: b, zh: a }, reason: '' };
    if (aEn >= aZh && bZh >= bEn)
        return { columns: { en: a, zh: b }, reason: '' };
    return { columns: {}, reason: '没有表头，且两列无法可靠区分英文与中文；请手动选择列' };
}
export function autoColumns(rows: unknown[][]): {
    headerRow: number | null;
    columns: Partial<Record<ImportField, number>>;
    needsMapping: boolean;
    reason: string;
} {
    const header = detectHeader(rows);
    if (header.headerRow !== null)
        return { headerRow: header.headerRow, columns: header.columns, needsMapping: false, reason: '' };
    const fallback = headerlessColumns(rows);
    return { headerRow: null, columns: fallback.columns, needsMapping: Object.keys(fallback.columns).length === 0, reason: fallback.reason };
}
function cell(values: string[], index: number | undefined): string {
    return index === undefined || index < 0 ? '' : (values[index] ?? '');
}
function senseList(value: string): string[] {
    return value.split(/[;；、,，/]/).map(s => s.trim()).filter(Boolean);
}
function mergeText(existing: string, incoming: string): { value: string; changed: boolean } {
    if (!incoming)
        return { value: existing, changed: false };
    if (!existing)
        return { value: incoming, changed: true };
    const have = new Set(senseList(existing).map(norm));
    const add = senseList(incoming).filter(s => !have.has(norm(s)));
    return add.length ? { value: `${existing}；${add.join('；')}`, changed: true } : { value: existing, changed: false };
}
interface Group {
    row: Row;
    order: number;
    rows: number[];
    zh: string;
    pos: string;
    exact: boolean;
    merged: number;
    raw: string;
    signatures: Set<string>;
}
function finalize(rows: Row[], duplicates: number, errors: string[], diagnostics: ImportDiagnostics, mapping: ImportColumnMap, needsMapping: boolean, sheetName: string): Parsed {
    return { rows, duplicates, errors, diagnostics, mapping, needsMapping, sheetName };
}
export function parseTable(input: unknown[][], options: ImportOptions = {}): Parsed {
    const rows = input ?? [];
    const auto = autoColumns(rows);
    const explicitColumns = options.columns && Object.keys(options.columns).length ? options.columns : undefined;
    const headerRow = options.headerRow !== undefined ? options.headerRow : auto.headerRow;
    const columns = explicitColumns ?? (options.headerRow !== undefined
        ? (headerRow === null ? headerlessColumns(rows).columns : columnsAtHeader(rows, headerRow))
        : auto.columns);
    const needsMapping = !columns.en && columns.en !== 0 || !columns.zh && columns.zh !== 0
        || (columns.en !== undefined && columns.en === columns.zh);
    const mapping: ImportColumnMap = { headerRow, columns };
    const sheetName = options.sheetName ?? '';
    const diagnostics: ImportDiagnostics = {
        sheetName, headerRow, mapping: {}, dataRows: 0, validRows: 0, blankRows: 0, invalidRows: 0,
        missingEnglish: 0, missingChinese: 0, uniqueEnglish: 0, exactDuplicates: 0, redundantRows: 0,
        mergedGroups: 0, mergedRows: 0, duplicateRatio: 0, suspiciousEnglish: 0,
        suspiciousChinese: 0, distinctMeanings: 0, notes: [],
    };
    if (needsMapping) {
        const reason = columns.en !== undefined && columns.en === columns.zh
            ? '英文列和中文释义列不能是同一列'
            : auto.reason || '表头无法可靠识别；请选择英文、中文和词性列';
        diagnostics.notes.push(reason);
        return finalize([], 0, [`需要手动映射列：${reason}`], diagnostics, mapping, true, sheetName);
    }
    for (const [field, index] of Object.entries(columns) as Array<[ImportField, number | undefined]>) {
        if (index === undefined || index < 0)
            continue;
        diagnostics.mapping[field] = { column: index, header: headerRow === null ? `第 ${index + 1} 列` : String(rows[headerRow]?.[index] ?? '') };
    }
    const groups = new Map<string, Group>();
    const order: string[] = [];
    const errors: string[] = [];
    let duplicates = 0;
    let dataRows = 0;
    const start = headerRow === null ? 0 : headerRow + 1;
    // 列内容证据：即使只有 1–2 行，也不允许把数字列/中文列当作英文列自动通过。
    const enSamples = rows.slice(start).map(r => cell(rowCells(r ?? []), columns.en)).filter(Boolean);
    if (enSamples.length) {
        const noLatin = enSamples.filter(v => !hasLatin(v)).length;
        const numeric = enSamples.filter(v => /^[\d\s.,+\-%()（）]+$/.test(v)).length;
        if (noLatin === enSamples.length)
            throw Error('列映射看起来不对：英文列没有任何英文。请重新选择英文列。');
        if (numeric === enSamples.length)
            throw Error('列映射看起来不对：英文列是数字。请重新选择英文列。');
    }
    for (let i = start; i < rows.length; i++) {
        const values = rowCells(rows[i] ?? []);
        if (values.every(v => v === '')) {
            diagnostics.blankRows++;
            continue;
        }
        dataRows++;
        const en = cell(values, columns.en);
        const zh = cell(values, columns.zh);
        const pos = cell(values, columns.pos);
        const phonetic = cell(values, columns.phonetic);
        const example = cell(values, columns.example);
        const collocation = cell(values, columns.collocation);
        const difficulty = cell(values, columns.difficulty);
        const tags = cell(values, columns.tags);
        if (!en)
            diagnostics.missingEnglish++;
        if (!zh)
            diagnostics.missingChinese++;
        if (!en || !zh) {
            diagnostics.invalidRows++;
            errors.push(`第 ${i + 1} 行缺少英文或中文`);
            continue;
        }
        if (en.length > 200 || zh.length > 3000) {
            diagnostics.invalidRows++;
            errors.push(`第 ${i + 1} 行过长`);
            continue;
        }
        const key = norm(en);
        const existing = groups.get(key);
        if (!existing) {
            groups.set(key, {
                row: { en, zh, pos, phonetic, example, collocation, difficulty, tags },
                order: order.push(key) - 1,
                rows: [i + 1], zh, pos, exact: false, merged: 0, raw: values.join('\u0001'), signatures: new Set([values.join('\u0001')]),
            });
            continue;
        }
        existing.rows.push(i + 1);
        const signature = values.join('\u0001');
        const zhMerge = mergeText(existing.zh, zh);
        const posMerge = mergeText(existing.pos, pos);
        if (!zhMerge.changed && !posMerge.changed) {
            duplicates++;
            if (existing.signatures.has(signature))
                diagnostics.exactDuplicates++;
            else
                diagnostics.redundantRows++;
            existing.signatures.add(signature);
            existing.exact = true;
            continue;
        }
        existing.signatures.add(signature);
        existing.zh = zhMerge.value;
        existing.pos = posMerge.value;
        existing.merged++;
        existing.row = {
            en: existing.row.en,
            zh: existing.zh,
            pos: existing.pos,
            phonetic: existing.row.phonetic || phonetic,
            example: existing.row.example || example,
            collocation: existing.row.collocation || collocation,
            difficulty: existing.row.difficulty || difficulty,
            tags: existing.row.tags || tags,
        };
        if (!existing.exact)
            diagnostics.mergedGroups = Math.max(diagnostics.mergedGroups, 1);
    }
    const out: Row[] = [];
    for (const key of order) {
        const g = groups.get(key)!;
        g.row.zh = g.zh;
        g.row.pos = g.pos;
        out.push(g.row);
        diagnostics.distinctMeanings += senseList(g.zh).length;
    }
    // 只统计真正合并了不同释义/词性的行与分组；完全重复只算 exactDuplicates。
    diagnostics.mergedRows = [...groups.values()].reduce((n, g) => n + g.merged, 0);
    diagnostics.mergedGroups = [...groups.values()].filter(g => g.merged > 0).length;
    diagnostics.dataRows = dataRows;
    diagnostics.validRows = Math.max(0, dataRows - diagnostics.invalidRows);
    diagnostics.uniqueEnglish = out.length;
    diagnostics.suspiciousEnglish = out.filter(r => hasChinese(r.en)).length;
    diagnostics.suspiciousChinese = out.filter(r => hasLatin(r.zh) && !hasChinese(r.zh)).length;
    // 重复率只按有效数据行计算；同词多义是有意义的合并，不算重复错误。
    diagnostics.duplicateRatio = diagnostics.validRows ? (diagnostics.exactDuplicates + diagnostics.redundantRows) / diagnostics.validRows : 0;
    if (out.length) {
        if (diagnostics.suspiciousEnglish / out.length > SUSPECT_RATIO)
            diagnostics.notes.push(`英文列中有 ${diagnostics.suspiciousEnglish} 行含中文，可能选错了列`);
        if (diagnostics.suspiciousChinese / out.length > SUSPECT_RATIO)
            diagnostics.notes.push(`中文列中有 ${diagnostics.suspiciousChinese} 行没有中文，可能选错了列`);
    }
    if (!options.allowSuspect) {
        if (out.length && diagnostics.suspiciousEnglish / Math.max(1, out.length) > SUSPECT_RATIO)
            throw Error(`列映射看起来不对：英文列有 ${diagnostics.suspiciousEnglish}/${out.length} 行是中文。请重新选择英文列。`);
        if (out.length && diagnostics.suspiciousChinese / Math.max(1, out.length) > SUSPECT_RATIO)
            throw Error(`列映射看起来不对：中文列有 ${diagnostics.suspiciousChinese}/${out.length} 行没有中文。请重新选择中文释义列。`);
        if (diagnostics.validRows >= MIN_ROWS_FOR_DUPLICATE_GUARD && diagnostics.duplicateRatio > IMPLAUSIBLE_DUPLICATE_RATIO)
            throw Error(`这份表的重复率异常（${Math.round(diagnostics.duplicateRatio * 100)}%），可能选错了英文列。请检查列映射。`);
    }
    return finalize(out, duplicates, errors, diagnostics, mapping, false, sheetName);
}
/** 向后兼容入口：旧代码调用 table(rows) 时自动识别表头/两列无表头。 */
export function table(rows: unknown[][]): Parsed {
    return parseTable(rows);
}
function rowsFromSheet(sheet: XLSX.WorkSheet | undefined): unknown[][] {
    return sheet ? XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' }) : [];
}
export function readWorkbook(bytes: ArrayBuffer): WorkbookInspection {
    const book = XLSX.read(bytes, { type: 'array' });
    const sheets = book.SheetNames.map(name => {
        const rows = rowsFromSheet(book.Sheets[name]);
        return { name, rows, rowCount: rows.length };
    });
    return { sheets };
}
export function parseWorkbook(bytes: ArrayBuffer, sheetName?: string, options: ImportOptions = {}): Parsed {
    const book = XLSX.read(bytes, { type: 'array' });
    const name = sheetName && book.Sheets[sheetName] ? sheetName : book.SheetNames[0];
    return parseTable(rowsFromSheet(book.Sheets[name]), { ...options, sheetName: name ?? '' });
}
const TEXT_FIELDS: Array<[ImportField, string]> = [
    ['en', '英文'], ['zh', '中文'], ['pos', '词性'], ['phonetic', '音标'],
    ['example', '例句'], ['collocation', '搭配'], ['difficulty', '等级'], ['tags', '标签'],
];
/** 文本文件先转成与工作表相同的原始行；解析、诊断与映射只发生一次。 */
export function textWorkbook(input: string, ext: string): ImportSheet[] {
    const text = input.replace(/^\uFEFF/, '');
    if (ext === 'json') {
        const obj = JSON.parse(text);
        const arr = Array.isArray(obj) ? obj : obj.words;
        if (!Array.isArray(arr))
            throw Error('JSON 需要单词数组或 {"words": [...]}');
        if (arr.some(x => !x || typeof x !== 'object'))
            throw Error('JSON 每条必须为单词对象或数组');
        if (Array.isArray(arr[0]))
            return [{ name: 'JSON', rows: arr as unknown[][], rowCount: arr.length }];
        const rows: unknown[][] = [TEXT_FIELDS.map(([, label]) => label)];
        for (const o of arr as Array<Record<string, unknown>>) {
            rows.push(TEXT_FIELDS.map(([field, label]) => {
                const key = Object.keys(o).find(k => aliases[field].includes(norm(k)) || norm(k) === norm(label));
                const v = key ? o[key] : '';
                return Array.isArray(v) ? v.join('；') : v;
            }));
        }
        return [{ name: 'JSON', rows, rowCount: rows.length }];
    }
    if (ext === 'csv' || ext === 'tsv') {
        const book = XLSX.read(text, { type: 'string', raw: true, FS: ext === 'tsv' ? '\t' : ',' });
        return book.SheetNames.map(name => {
            const rows = rowsFromSheet(book.Sheets[name]);
            return { name, rows, rowCount: rows.length };
        });
    }
    const rows = text.split(/\r?\n/).map(line => {
        if (line.includes('\t'))
            return line.split('\t');
        const m = line.trim().match(/^(.+?)\s+(?=[\u3400-\u9fff]|(?:n|v|adj|adv|vt|vi)\.)((?:.|\s)+)$/);
        return m ? [m[1], m[2]] : [line.trim()];
    });
    return [{ name: 'TXT', rows, rowCount: rows.length }];
}
export function parseText(text: string, ext: string): Parsed {
    const sheet = textWorkbook(text, ext)[0];
    return parseTable(sheet.rows, { sheetName: sheet.name });
}
export async function parseFile(file: File): Promise<Parsed> {
    const workbook = await readImportFile(file);
    return parseTable(workbook.sheets[0].rows, { sheetName: workbook.sheets[0].name });
}
/** 唯一文件读取入口：25 MB 上限、GB18030 回退、保留所有列与原始行。 */
export async function readImportFile(file: File): Promise<WorkbookInspection> {
    if (file.size > 25 * 1024 * 1024)
        throw Error('单次文件上限 25 MB，请拆分词书。');
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!['txt', 'csv', 'tsv', 'xlsx', 'xls', 'json'].includes(ext))
        throw Error('请选择 TXT / CSV / XLSX / JSON');
    const bytes = await file.arrayBuffer();
    if (ext === 'xlsx' || ext === 'xls')
        return readWorkbook(bytes);
    let text = new TextDecoder().decode(bytes);
    if (text.includes('\ufffd'))
        text = new TextDecoder('gb18030').decode(bytes);
    return { sheets: textWorkbook(text, ext) };
}
export interface ImportDecision {
    skip: boolean;
    reason: string;
    overlap: number;
    incoming: number;
    existing: number;
    matchedBookName: string;
    newWords: number;
    newSenses: number;
}
interface IncomingWord {
    en: string;
    zh?: string;
    pos?: string;
}
function senseSet(value: string | undefined): Set<string> {
    return new Set(senseList(value ?? '').map(norm));
}
/**
 * 重复导入规则：同名词书且内容没有新增（词、释义、词性都已被旧词书覆盖）才跳过。
 * - 同名词书出现新词或新释义时，允许作为独立词书导入，并明确说明原因；
 * - 不同名称的词书永远保持独立进度，即使词完全相同；
 * - 绝不静默跳过未匹配的行或新释义。
 */
export function bookImportDecision(input: { name: string; english?: string[]; rows?: IncomingWord[] }, books: Array<Pick<WordBook, 'id' | 'name'>>, words: Array<Pick<Word, 'en' | 'bookId'> & Partial<Pick<Word, 'zh' | 'pos'>>>): ImportDecision {
    const incomingList: IncomingWord[] = input.rows ?? (input.english ?? []).map(en => ({ en }));
    const incoming = new Map<string, IncomingWord>();
    for (const row of incomingList) {
        const key = norm(row.en);
        if (!key)
            continue;
        const prior = incoming.get(key);
        incoming.set(key, prior ? { en: prior.en, zh: [prior.zh, row.zh].filter(Boolean).join('；'), pos: [prior.pos, row.pos].filter(Boolean).join('；') } : { en: row.en, zh: row.zh, pos: row.pos });
    }
    const incomingKeys = new Set(incoming.keys());
    const overlap = new Set(words.filter(w => incomingKeys.has(norm(w.en))).map(w => norm(w.en))).size;
    const base: ImportDecision = { skip: false, reason: '', overlap, incoming: incomingKeys.size, existing: 0, matchedBookName: '', newWords: 0, newSenses: 0 };
    const hasSenses = incomingList.some(r => (r.zh ?? '').trim() || (r.pos ?? '').trim());
    for (const book of books.filter(b => norm(b.name) === norm(input.name))) {
        const existing = words.filter(w => w.bookId === book.id);
        if (!incomingKeys.size || !existing.length)
            continue;
        const byKey = new Map<string, Array<Pick<Word, 'en'> & Partial<Pick<Word, 'zh' | 'pos'>>>>();
        for (const w of existing) {
            const key = norm(w.en);
            const list = byKey.get(key) ?? [];
            list.push(w);
            byKey.set(key, list);
        }
        let matched = 0;
        let newWords = 0;
        let newSenses = 0;
        for (const [key, row] of incoming) {
            const prior = byKey.get(key);
            if (!prior?.length) {
                newWords++;
                continue;
            }
            matched++;
            if (!hasSenses)
                continue;
            const oldSenses = new Set(prior.flatMap(w => [...senseSet(w.zh)]));
            const oldPos = new Set(prior.flatMap(w => [...senseSet(w.pos)]));
            const freshSenses = [...senseSet(row.zh)].filter(s => !oldSenses.has(s));
            const freshPos = [...senseSet(row.pos)].filter(s => !oldPos.has(s));
            newSenses += freshSenses.length + freshPos.length;
        }
        const ratio = matched / incomingKeys.size;
        if (newWords === 0 && newSenses === 0 && (hasSenses || ratio >= 0.98)) {
            return {
                ...base, skip: true, matchedBookName: book.name, existing: existing.length, newWords, newSenses,
                reason: `已导入过（同名内容已经导入）：「${book.name}」${matched}/${incomingKeys.size} 个词、释义与词性都已在旧词书里；同一本书不会重复创建，学习进度保持独立。要练新内容请换词书名称。`,
            };
        }
        const detail = [newWords ? `${newWords} 个新词` : '', newSenses ? `${newSenses} 个新释义/词性` : ''].filter(Boolean).join('、');
        return {
            ...base, matchedBookName: book.name, existing: existing.length, newWords, newSenses,
            reason: `同名词书「${book.name}」已存在，但这次有 ${detail || '内容变化'}。将作为独立词书导入，不改动旧词书的学习进度。`,
        };
    }
    return base;
}
export function exportWords(words: Word[], ext: string): Blob {
    const rows = [['英文', '中文', '词性', '音标', '例句', '搭配', '等级', '标签'], ...words.map(w => [w.en, w.zh, w.pos, w.phonetic, w.example, w.collocation, w.difficulty, w.tags])];
    if (ext === 'txt')
        return new Blob(['\ufeff' + words.map(w => w.en + '\t' + w.zh).join('\n')], { type: 'text/plain;charset=utf-8' });
    const safeRows = rows.map(r => r.map(s => /^[=+@-]/.test(s) ? "'" + s : s));
    const sheet = XLSX.utils.aoa_to_sheet(safeRows);
    if (ext === 'csv')
        return new Blob(['\ufeff' + XLSX.utils.sheet_to_csv(sheet)], { type: 'text/csv;charset=utf-8' });
    const b = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(b, sheet, '词书');
    return new Blob([XLSX.write(b, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
