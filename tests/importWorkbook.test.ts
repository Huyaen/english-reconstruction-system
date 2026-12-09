import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import * as XLSX from 'xlsx';
import { autoColumns, bookImportDecision, parseTable, parseWorkbook, readWorkbook, textWorkbook } from '../src/import.ts';
import { closeDB, emptyData, loadData, replaceData, saveImportedBook } from '../src/db.ts';
import { makeWord } from '../src/core.ts';

const HEADER = ['类别', '原书编号', 'PDF物理页', '原书英文', '词性', '中文释义', '导入词头', '导入行', '原图状态', '备注'];
const row = (en: string, zh: string, pos = 'v.') => ['词汇', '1', '12', en, pos, zh, en, '3', '清晰', ''];

test('十列表头：默认原书英文 + 中文释义 + 词性，不把表头当数据', () => {
    const rows = [HEADER, row('abandon', '放弃；抛弃'), row('adequate', '足够的', 'adj.')];
    const auto = autoColumns(rows);
    assert.equal(auto.headerRow, 0);
    assert.equal(auto.columns.en, 3);
    assert.equal(auto.columns.zh, 5);
    assert.equal(auto.columns.pos, 4);
    assert.equal(auto.needsMapping, false);
    const p = parseTable(rows);
    assert.deepEqual(p.rows.map(r => r.en), ['abandon', 'adequate']);
    assert.equal(p.rows[0].zh, '放弃；抛弃');
    assert.equal(p.rows[1].pos, 'adj.');
    assert.equal(p.diagnostics.headerRow, 0);
    assert.equal(p.diagnostics.mapping.en!.header, '原书英文');
});

test('表头变体：NFKC、内部空格、全角空格都能识别', () => {
    const rows = [
        ['原书 英文', '中文　释义', '词 性'],
        ['look after', '照顾', 'phr.'],
    ];
    const auto = autoColumns(rows);
    assert.equal(auto.headerRow, 0);
    assert.equal(auto.columns.en, 0);
    assert.equal(auto.columns.zh, 1);
    assert.equal(auto.columns.pos, 2);
    const p = parseTable(rows);
    assert.equal(p.rows[0].en, 'look after');
    assert.equal(p.rows[0].zh, '照顾');
});

test('多工作表：可选择非第一个工作表，且只解析选中的表', () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['说明'], ['这本不是词表']]), '说明');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([HEADER, row('maintain', '维持')]), '词书');
    const bytes = XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const inspected = readWorkbook(bytes);
    assert.deepEqual(inspected.sheets.map(s => s.name), ['说明', '词书']);
    const p = parseWorkbook(bytes, '词书');
    assert.equal(p.rows.length, 1);
    assert.equal(p.rows[0].en, 'maintain');
    assert.equal(p.sheetName, '词书');
});

test('文本/CSV 只解析一次并保留可选列，不丢音标/例句', () => {
    const sheet = textWorkbook('英文,中文,词性,音标,例句\ngive up,放弃,v.,/ɡɪv/,Give up now.', 'csv')[0];
    const p = parseTable(sheet.rows, { sheetName: sheet.name });
    assert.equal(p.rows[0].en, 'give up');
    assert.equal(p.rows[0].phonetic, '/ɡɪv/');
    assert.equal(p.rows[0].example, 'Give up now.');
    assert.equal(p.diagnostics.mapping.phonetic?.column, 3);
});

test('无表头：只有可靠的两列才自动推断，多列必须手动映射', () => {
    const two = parseTable([['abandon', '放弃'], ['adequate', '足够的']]);
    assert.equal(two.rows.length, 2);
    assert.equal(two.diagnostics.headerRow, null);
    // 列顺序可识别：中文列在前、英文列在后时按文字方向归位
    const swapped = parseTable([['放弃', 'abandon'], ['足够的', 'adequate']]);
    assert.equal(swapped.rows[0].en, 'abandon');
    assert.equal(swapped.rows[0].zh, '放弃');
    const many = parseTable([
        ['词汇', '1', '12', 'abandon', 'v.', '放弃', 'abandon', '3', '清晰', ''],
        ['词汇', '2', '13', 'adequate', 'adj.', '足够的', 'adequate', '4', '清晰', ''],
    ]);
    assert.equal(many.needsMapping, true);
    assert.equal(many.rows.length, 0);
    assert.match(many.errors[0], /映射/);
    const manual = parseTable([
        ['词汇', '1', '12', 'abandon', 'v.', '放弃'],
        ['词汇', '2', '13', 'adequate', 'adj.', '足够的'],
    ], { headerRow: null, columns: { en: 3, zh: 5, pos: 4 } });
    assert.equal(manual.rows.length, 2);
    assert.equal(manual.rows[1].zh, '足够的');
});

test('同词多义合并、完全重复跳过；诊断区分空白/无效/重复/合并', () => {
    const rows = [
        HEADER,
        row('look', '看'),
        row('look', '显得；看起来'),
        row('look', '看'),
        ['词汇', '2', '13', '', 'v.', '', 'blank', '4', '清晰', ''],
        row('adequate', '足够的'),
    ];
    const p = parseTable(rows);
    assert.equal(p.rows.length, 2);
    assert.equal(p.rows[0].zh, '看；显得；看起来');
    assert.equal(p.duplicates, 1);
    assert.equal(p.diagnostics.exactDuplicates, 1);
    assert.equal(p.diagnostics.mergedGroups, 1);
    assert.equal(p.diagnostics.mergedRows, 1);
    assert.equal(p.diagnostics.missingEnglish, 1);
    assert.equal(p.diagnostics.uniqueEnglish, 2);
    assert.ok(p.diagnostics.invalidRows >= 1);
});

test('可疑映射和异常重复率会被拦下，而不是静默导入', () => {
    const chineseInEnglish = [
        ['english', 'chinese'],
        ...Array.from({ length: 8 }, (_, i) => ['苹果' + i, 'apple' + i]),
    ];
    assert.throws(() => parseTable(chineseInEnglish), /映射|英文/);
    const duplicates = [
        ['english', 'chinese'],
        ...Array.from({ length: 20 }, () => ['same', '同一个']),
    ];
    assert.throws(() => parseTable(duplicates), /重复/);
});

test('窄映射保护：数字/中文列即使只有一行也拒绝；英文列不能等于中文列', () => {
    assert.throws(() => parseTable([['english', 'chinese'], ['12345', '数字']]), /数字|英文/);
    assert.throws(() => parseTable([['english', 'chinese'], ['苹果', '数字']]), /英文/);
    const same = parseTable([['english', 'chinese'], ['apple', '苹果']], { headerRow: 0, columns: { en: 0, zh: 0 } });
    assert.equal(same.needsMapping, true);
    assert.match(same.errors[0], /同一列/);
});

test('冗余行与逐字重复分开统计', () => {
    const rows = [
        HEADER,
        row('maintain', '维持'),
        row('maintain', '维持'), // 逐字相同
        ['词汇', '2', '13', 'maintain', 'v.', '维持', 'maintain', '4', '清晰', '备注不同'], // 冗余但非逐字
    ];
    const p = parseTable(rows);
    assert.equal(p.rows.length, 1);
    assert.equal(p.duplicates, 2);
    assert.equal(p.diagnostics.exactDuplicates, 1);
    assert.equal(p.diagnostics.redundantRows, 1);
    assert.equal(p.diagnostics.mergedRows, 0);
    assert.equal(p.diagnostics.validRows, 3);
});

test('重复导入规则：同名且词表一致才跳过；不同词书保持独立进度', () => {
    const books = [{ id: 'b1', name: '高中核心词汇' }, { id: 'b2', name: '另一本书' }];
    const words = ['abandon', 'adequate', 'maintain'].map((en, i) => ({ en, bookId: 'b1', id: `w${i}` }));
    const same = bookImportDecision({ name: ' 高中核心词汇 ', english: ['abandon', 'adequate', 'maintain'] }, books, words);
    assert.equal(same.skip, true);
    assert.match(same.reason, /已经导入/);
    const differentName = bookImportDecision({ name: '高中核心词汇（第二版）', english: ['abandon', 'adequate', 'maintain'] }, books, words);
    assert.equal(differentName.skip, false, '不同词书即使词相同也应保持独立进度');
    assert.equal(differentName.overlap, 3);
    const partial = bookImportDecision({ name: '高中核心词汇', english: ['abandon', 'brand-new'] }, books, words);
    assert.equal(partial.skip, false);
    const newSense = bookImportDecision({
        name: '高中核心词汇',
        rows: [{ en: 'abandon', zh: '放弃；抛弃', pos: 'v.' }],
    }, books, [{ en: 'abandon', zh: '放弃', pos: 'v.', bookId: 'b1' }]);
    assert.equal(newSense.skip, false, '新释义不能被静默跳过');
    assert.equal(newSense.newSenses, 1);
    assert.match(newSense.reason, /新释义/);
});

test('导入写入只碰 books/words：不覆盖已有 ID/调度，也不动记录', async () => {
    await replaceData(emptyData());
    const d = await loadData();
    d.books = [{ id: 'old', name: '旧词书', created: 1 }];
    const old = makeWord({ en: 'keep', zh: '保留' }, 'old', 0);
    old.state.total = 3;
    old.state.correct = 2;
    old.schedule.due = 123456;
    d.words = [old];
    d.records = [{ id: 'r1', wordId: old.id, sessionId: 's1', at: 1, direction: 'en-zh', correct: true, ms: 900, selectedId: null, reason: 'answer', before: 'new', after: 'normal', scheduled: false }];
    await replaceData(d);
    const imported = makeWord({ en: 'new-word', zh: '新词' }, 'new-book', 0);
    await saveImportedBook({ id: 'new-book', name: '新词书', created: 2 }, [imported]);
    const after = await loadData();
    assert.equal(after.books.length, 2);
    assert.equal(after.words.length, 2);
    const kept = after.words.find(w => w.id === old.id)!;
    assert.equal(kept.state.total, 3);
    assert.equal(kept.schedule.due, 123456);
    assert.equal(after.records.length, 1, '导入不得触碰学习记录');
    await assert.rejects(() => saveImportedBook({ id: 'new-book', name: '重复 ID', created: 3 }, [makeWord({ en: 'x', zh: 'x' }, 'new-book', 0)]));
    assert.equal((await loadData()).books.length, 2, '重复词书 ID 不得部分写入');
    closeDB();
});
