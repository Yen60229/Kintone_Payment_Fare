'use strict';

// 測試：交通費明細規則.js
//   1. 高鐵 → 賣方統編 00000000、格式 22，並鎖住；改選其他交通工具清空並解鎖
//   2. 稅額＝含稅金額 ÷ 1.05 × 0.05，四捨五入到個位數（只算高鐵票／發票，其他寫 0）；只重算變更事件改到的那一列，開畫面／存檔不動；稅額不鎖
//   3. 憑證種類＝高鐵票／發票才開放發票號碼；其他種類清空並鎖住；存檔必填、本單不可重複、重算發票號碼記錄
//   4. 有計程車 → 是否有紙本憑證自動選「是」、理由動態必填（紅色 *）；存檔驗證
//   5. 交通工具限制憑證種類：變更事件清掉不能用的、只有一種就帶入；存檔擋；桌面版選單藏起不能選的項目
//   6. 憑證種類＝無 → 賣方統編、格式、稅額清空並鎖住（show／變更事件／存檔前）；改回別的只回到權限給的鎖定狀態
//   7. 是否有紙本憑證＝否 → 會計課承辦註記是否收到單據紙本 寫「不適用」；變更事件改回「是」→ 未收到
//   8. 手續費：只有「可填手續費」的交通工具（高鐵）能填，其他清空並鎖住；稅額只看金額；不可為負數
// 單獨執行：node tests/traffic_rules.test.cjs

const assert = require('assert');
const { createEnv, createRunner } = require('./lib/pr_env.cjs');

const { check, done } = createRunner('traffic_rules.test.cjs');

const setup = () => {
  const env = createEnv();
  env.load('payment_request_config.js');
  env.load('發票號碼寫入獨立欄位檢查.js');
  env.load('交通費明細規則.js');
  return { env, R: env.import('交通費明細規則.js').TRAFFIC_RULES, C: env.window.PR_CONFIG };
};

const { env: env0, C } = setup();
const F = C.FIELDS;
const T = F.TRAFFIC_TABLE;
const COLS = T.COLS;
const SEP = C.SEP;
void env0;

const row = (over = {}) => {
  const value = {};
  Object.values(COLS).forEach((code) => (value[code] = { value: '' }));
  Object.entries(over).forEach(([code, v]) => (value[code] = { value: v }));
  return { value };
};
const record = (rows, over = {}) => ({
  [T.CODE]: { value: rows },
  [F.PAPER_RECEIPT]: { value: '否' },
  [F.PAPER_RECEIVED]: { value: '未收到' },
  [F.REASON]: { value: '' },
  [F.INVOICE_AGG]: { value: '' },
  ...over,
});

// ── 新增列複製上一列（只在新增畫面）────────────────────────────────────────
check('create／edit 加列：新列複製上一列（發票號碼不帶、稅額依金額重算）；非空白列、第一列不動', async () => {
  const prev = () => row({ 拜訪客戶: '台積電', [COLS.VEHICLE]: '計程車', 起訖點: '台北-新竹', 費用歸屬: 'AJ30', 憑證日期: '2026-11-19', [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'AB12345678', [COLS.AMOUNT]: '1050' });
  const { env } = setup();
  let r = record([prev(), row()]);
  let ev = await fireRowChange(env, `app.record.create.change.${T.CODE}`, r, 1);
  const added = ev.record[T.CODE].value[1].value;
  assert.strictEqual(added.拜訪客戶.value, '台積電');
  assert.strictEqual(added[COLS.VEHICLE].value, '計程車');
  assert.strictEqual(added[COLS.AMOUNT].value, '1050');
  assert.strictEqual(added[COLS.INVOICE_NO].value, '', '發票號碼不複製');
  assert.strictEqual(added[COLS.TAX].value, '50', '稅額依複製來的金額重算');

  r = record([prev(), row()]);
  ev = await fireRowChange(env, `app.record.edit.change.${T.CODE}`, r, 1);
  assert.strictEqual(ev.record[T.CODE].value[1].value.拜訪客戶.value, '台積電', 'edit 也複製');
  assert.strictEqual(ev.record[T.CODE].value[1].value[COLS.INVOICE_NO].value, '', 'edit 也不帶發票號碼');

  r = record([prev(), row({ 拜訪客戶: '別家' })]);
  ev = await fireRowChange(env, `app.record.create.change.${T.CODE}`, r, 1);
  assert.strictEqual(ev.record[T.CODE].value[1].value[COLS.VEHICLE].value, '', '不是空白列不複製');

  r = record([row(), prev()]);
  ev = await fireRowChange(env, `app.record.create.change.${T.CODE}`, r, 0);
  assert.strictEqual(ev.record[T.CODE].value[0].value.拜訪客戶.value, '', '第一列沒有上一列');
});

// ── 2. 稅額 ─────────────────────────────────────────────────────────────────
check('calcTax：含稅金額 ÷ 1.05 × 0.05 四捨五入到個位數', () => {
  const { R } = setup();
  assert.strictEqual(R.calcTax('1050'), '50');
  assert.strictEqual(R.calcTax('100'), '5'); // 4.76 → 5
  assert.strictEqual(R.calcTax('1234'), '59'); // 58.76 → 59
  assert.strictEqual(R.calcTax('10'), '0'); // 0.476 → 0
  assert.strictEqual(R.calcTax('11'), '1'); // 0.5238 → 1
  assert.strictEqual(R.calcTax(2100), '100');
  assert.strictEqual(R.calcTax('0'), '0');
});

check('calcTax：空白／非數字 → 空字串；負數（退款）照絕對值四捨五入再補負號', () => {
  const { R } = setup();
  assert.strictEqual(R.calcTax(''), '');
  assert.strictEqual(R.calcTax(undefined), '');
  assert.strictEqual(R.calcTax('abc'), '');
  assert.strictEqual(R.calcTax('-1234'), '-59');
  assert.strictEqual(R.calcTax('-5'), '0');
});

// 變更事件：kintone 用 event.changes.row 指出改到的那一列
const fireRowChange = (env, type, r, index) => env.fire(type, { record: r, changes: { row: r[T.CODE].value[index], field: {} } });
const taxOf = (r, i) => r[T.CODE].value[i].value[COLS.TAX].value;

check('金額變更事件 → 只重算被改的那一列；其他列（例如會計手改的）不動；稅額不鎖', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '發票' }), row({ [COLS.AMOUNT]: '315', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.TAX]: '14' })]);
  const ev = await fireRowChange(env, `app.record.create.change.${COLS.AMOUNT}`, r, 0);
  assert.strictEqual(taxOf(ev.record, 0), '50');
  assert.strictEqual(taxOf(ev.record, 1), '14', '第 2 列手改的 14 保留（系統算是 15）');
  assert.notStrictEqual(ev.record[T.CODE].value[0].value[COLS.TAX].disabled, true);
});

check('稅額只算高鐵票／發票：收據、車票、沒選憑證種類 → 改到那一列時稅額寫 0（無 → 清空，見 6.）', async () => {
  const { env } = setup();
  for (const receipt of ['收據', '車票（高鐵外）', '']) {
    const r = record([row({ [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: receipt, [COLS.TAX]: '50' })]);
    const ev = await fireRowChange(env, `app.record.edit.change.${COLS.AMOUNT}`, r, 0);
    assert.strictEqual(taxOf(ev.record, 0), '0', receipt || '沒選');
  }
});

check('憑證種類改成發票 → 那一列稅額重算；改回收據 → 變 0', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.AMOUNT]: '1490', [COLS.RECEIPT_TYPE]: '發票' })]);
  let ev = await fireRowChange(env, `app.record.create.change.${COLS.RECEIPT_TYPE}`, r, 0);
  assert.strictEqual(taxOf(ev.record, 0), '71');
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '收據';
  ev = await fireRowChange(env, `app.record.create.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  assert.strictEqual(taxOf(ev.record, 0), '0');
});

check('改交通工具成高鐵 → 自動帶入高鐵票後，那一列稅額照高鐵票算', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '高鐵', [COLS.AMOUNT]: '1490' })]);
  const ev = await fireRowChange(env, `app.record.edit.change.${COLS.VEHICLE}`, r, 0);
  assert.strictEqual(ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value, '高鐵票');
  assert.strictEqual(taxOf(ev.record, 0), '71');
});

check('新增列（子表格變更）→ 只算新的那一列，舊列手改的稅額不動；刪除列（沒有 changes.row）→ 都不動', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '發票', [COLS.TAX]: '49' }), row()]);
  let ev = await fireRowChange(env, `app.record.edit.change.${T.CODE}`, r, 1);
  assert.strictEqual(taxOf(ev.record, 0), '49');
  assert.strictEqual(taxOf(ev.record, 1), '50', '新列複製上一列（發票 1050）→ 稅額重算，不沿用手改的 49');
  ev = await env.fire(`app.record.edit.change.${T.CODE}`, { record: ev.record, changes: { row: null } });
  assert.strictEqual(taxOf(ev.record, 0), '49');
});

check('changes.row 是另一份物件（同列 id）時也找得到畫面上那一列', () => {
  const { R } = setup();
  const r = record([{ id: '11', ...row() }, { id: '22', ...row() }]);
  assert.strictEqual(R.changedRow({ record: r, changes: { row: { id: '22', value: {} } } }), r[T.CODE].value[1]);
  assert.strictEqual(R.changedRow({ record: r }), null);
});

check('高鐵票／發票但金額空白 → 稅額空白', () => {
  const { R } = setup();
  const r = record([row({ [COLS.RECEIPT_TYPE]: '發票' })]);
  R.recalcRowTax(r[T.CODE].value[0]);
  assert.strictEqual(taxOf(r, 0), '');
});

check('開畫面不動稅額、不鎖稅額，也不解開帳號權限設定已鎖的稅額', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '發票', [COLS.TAX]: '49' }), row({ [COLS.AMOUNT]: '315' })]);
  r[T.CODE].value[1].value[COLS.TAX].disabled = true; // 權限模組鎖的
  const ev = await env.fire('app.record.edit.show', { record: r });
  assert.strictEqual(taxOf(ev.record, 0), '49', '會計手改的保留');
  assert.notStrictEqual(ev.record[T.CODE].value[0].value[COLS.TAX].disabled, true);
  assert.strictEqual(ev.record[T.CODE].value[1].value[COLS.TAX].disabled, true);
});

// ── 1. 高鐵 ─────────────────────────────────────────────────────────────────
check('交通工具＝高鐵 → 賣方統編 00000000、格式 22，兩欄鎖住', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '高鐵', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '21' })]);
  const ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, { record: r });
  const v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.SELLER_TAX_ID].value, '00000000');
  assert.strictEqual(v[COLS.FORMAT].value, '22');
  assert.strictEqual(v[COLS.SELLER_TAX_ID].disabled, true);
  assert.strictEqual(v[COLS.FORMAT].disabled, true);
});

check('改選高鐵以外（變更事件）→ 賣方統編還是高鐵固定值時，賣方統編、格式清空並解鎖', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.SELLER_TAX_ID]: '00000000', [COLS.FORMAT]: '22' })]);
  const ev = await env.fire(`app.record.create.change.${COLS.VEHICLE}`, { record: r });
  const v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.SELLER_TAX_ID].disabled, false);
  assert.strictEqual(v[COLS.FORMAT].disabled, false);
  assert.strictEqual(v[COLS.SELLER_TAX_ID].value, '');
  assert.strictEqual(v[COLS.FORMAT].value, '');
});

check('改選高鐵以外：使用者自己填的賣方統編、格式不清', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '22' })]);
  const ev = await env.fire(`app.record.create.change.${COLS.VEHICLE}`, { record: r });
  const v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.SELLER_TAX_ID].value, '12345678');
  assert.strictEqual(v[COLS.FORMAT].value, '22');
});

check('開畫面（show）只加鎖不解鎖：不蓋掉帳號權限設定已鎖的欄位', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'AB12345678' })]);
  r[T.CODE].value[0].value[COLS.SELLER_TAX_ID].disabled = true; // 權限模組鎖的
  r[T.CODE].value[0].value[COLS.INVOICE_NO].disabled = true;
  const ev = await env.fire('app.record.edit.show', { record: r });
  const v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.SELLER_TAX_ID].disabled, true);
  assert.strictEqual(v[COLS.INVOICE_NO].disabled, true);
  assert.strictEqual(v[COLS.INVOICE_NO].value, 'AB12345678');
});

// ── 3. 發票號碼 ─────────────────────────────────────────────────────────────
check('憑證種類＝發票／高鐵票 → 發票號碼開放；其他種類 → 清空並鎖住，發票號碼記錄跟著重算', async () => {
  const { env } = setup();
  const r = record([
    row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'AB11111111' }),
    row({ [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: 'T001' }),
    row({ [COLS.RECEIPT_TYPE]: '收據', [COLS.INVOICE_NO]: 'XX99999999' }),
  ]);
  const ev = await env.fire(`app.record.create.change.${COLS.RECEIPT_TYPE}`, { record: r });
  const rows = ev.record[T.CODE].value;
  assert.strictEqual(rows[0].value[COLS.INVOICE_NO].disabled, false);
  assert.strictEqual(rows[1].value[COLS.INVOICE_NO].disabled, false);
  assert.strictEqual(rows[2].value[COLS.INVOICE_NO].disabled, true);
  assert.strictEqual(rows[2].value[COLS.INVOICE_NO].value, '');
  assert.strictEqual(ev.record[F.INVOICE_AGG].value, `${SEP}AB11111111${SEP}T001${SEP}`);
});

check('新增列（子表格變更事件）→ 新列沒選憑證種類，發票號碼鎖住', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'A1' }), row()]);
  const ev = await env.fire(`app.record.edit.change.${T.CODE}`, { record: r });
  assert.strictEqual(ev.record[T.CODE].value[1].value[COLS.INVOICE_NO].disabled, true);
});

check('validate：發票／高鐵票沒填發票號碼 → 必填錯誤，點名第幾行', () => {
  const { R } = setup();
  const errs = R.validate(record([row({ [COLS.RECEIPT_TYPE]: '發票' }), row({ [COLS.RECEIPT_TYPE]: '收據' })]));
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('第 1 行') && errs[0].includes(COLS.INVOICE_NO), errs[0]);
});

check('validate：賣方統編有填但不是 8 碼數字 → 錯誤點名第幾行；8 碼或空白通過', () => {
  const { R } = setup();
  const rec = (ids) => record(ids.map((id) => row({ [COLS.VEHICLE]: '火車', [COLS.RECEIPT_TYPE]: '收據', [COLS.SELLER_TAX_ID]: id })));
  const errs = R.validate(rec(['1234567', '12345678', '', '123456789', 'AB345678']));
  assert.strictEqual(errs.length, 3, errs.join('\n'));
  [['第 1 行', '1234567'], ['第 4 行', '123456789'], ['第 5 行', 'AB345678']].forEach(([line, id], k) => {
    assert.ok(errs[k].includes(line) && errs[k].includes(COLS.SELLER_TAX_ID) && errs[k].includes(id), errs[k]);
  });
  assert.deepStrictEqual([...R.validate(rec(['12345678', '', ' 87654321 ']))], []);
});

check('validate：同一張發票在本單填兩次 → 錯誤列出重複的行；前後空白視為相同', () => {
  const { R } = setup();
  const r = record([
    row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'AB12345678' }),
    row({ [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: '12345678' }),
    row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: ' AB12345678 ' }),
  ]);
  const errs = R.validate(r);
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('AB12345678') && errs[0].includes('1、3'), errs[0]);
});

check('normalize：存檔前不動稅額（會計手改的保留），高鐵固定值、清掉非發票列的號碼並重算發票號碼記錄（去重）', () => {
  const { R } = setup();
  const r = record([
    row({ [COLS.VEHICLE]: '高鐵', [COLS.AMOUNT]: '1490', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: ' T9 ', [COLS.TAX]: '71' }),
    row({ [COLS.AMOUNT]: '200', [COLS.RECEIPT_TYPE]: '收據', [COLS.INVOICE_NO]: 'ZZ' }),
    row({ [COLS.AMOUNT]: '300', [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'T9' }),
  ]);
  r[F.INVOICE_AGG].value = `${SEP}OLD${SEP}`;
  r[T.CODE].value[2].value[COLS.TAX].value = '13'; // 會計手改（系統算是 14）
  R.normalize(r);
  const rows = r[T.CODE].value;
  assert.strictEqual(rows[0].value[COLS.TAX].value, '71');
  assert.strictEqual(rows[2].value[COLS.TAX].value, '13');
  assert.strictEqual(rows[0].value[COLS.SELLER_TAX_ID].value, '00000000');
  assert.strictEqual(rows[0].value[COLS.FORMAT].value, '22');
  assert.strictEqual(rows[0].value[COLS.INVOICE_NO].value, 'T9');
  assert.strictEqual(rows[1].value[COLS.INVOICE_NO].value, '');
  assert.strictEqual(r[F.INVOICE_AGG].value, `${SEP}T9${SEP}`);
  assert.ok(R.validate(r).some((e) => e.includes('T9')), '整理後本單重複要被抓到');
});

// ── 4. 計程車 ───────────────────────────────────────────────────────────────
check('有計程車 → 是否有紙本憑證自動選「是」；沒有計程車不動', async () => {
  const { env } = setup();
  let ev = await env.fire(`app.record.create.change.${COLS.VEHICLE}`, { record: record([row({ [COLS.VEHICLE]: '計程車' })]) });
  assert.strictEqual(ev.record[F.PAPER_RECEIPT].value, '是');
  ev = await env.fire(`app.record.create.change.${COLS.VEHICLE}`, { record: record([row({ [COLS.VEHICLE]: '高鐵' })]) });
  assert.strictEqual(ev.record[F.PAPER_RECEIPT].value, '否');
});

check('validate：有計程車但紙本憑證不是「是」、理由空白 → 兩條錯誤；補齊後通過', () => {
  const { R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車' })]);
  let errs = R.validate(r);
  assert.strictEqual(errs.length, 2);
  assert.ok(errs[0].includes(F.PAPER_RECEIPT) && errs[1].includes(F.REASON));
  r[F.PAPER_RECEIPT].value = '是';
  r[F.REASON].value = '   ';
  errs = R.validate(r);
  assert.strictEqual(errs.length, 1, '只有空白也算沒填');
  r[F.REASON].value = '深夜無大眾運輸';
  assert.deepStrictEqual([...R.validate(r)], []);
});

check('validate：沒有計程車 → 理由與紙本憑證不檢查', () => {
  const { R } = setup();
  assert.deepStrictEqual([...R.validate(record([row({ [COLS.VEHICLE]: '高鐵' })]))], []);
});

check('理由動態必填：有計程車在「理由」標籤後加紅色 *；沒有計程車／找不到標籤不報錯', async () => {
  const { env, R } = setup();
  const label = { textContent: '理由（計程車）', children: [], appendChild(c) { this.children.push(c); } };
  const other = { textContent: '備註', children: [], appendChild(c) { this.children.push(c); } };
  env.setQuerySelectorAll((sel) => (sel === '.control-label-text-gaia' ? [other, label] : []));
  await env.fire(`app.record.create.change.${COLS.VEHICLE}`, { record: record([row({ [COLS.VEHICLE]: '計程車' })]) });
  assert.strictEqual(label.children.length, 1);
  assert.strictEqual(label.children[0].textContent, '*');
  assert.strictEqual(other.children.length, 0);

  assert.doesNotThrow(() => R.updateReasonRequiredMark(false));
  env.setQuerySelectorAll(() => []);
  assert.doesNotThrow(() => R.updateReasonRequiredMark(true));
});

check('事件註冊：create/edit 的 show，以及子表格／交通工具／金額／憑證種類的 change', () => {
  const { env } = setup();
  const types = env.registeredTypes();
  ['app.record.create.show', 'app.record.edit.show'].forEach((t) => assert.ok(types.includes(t), t));
  [T.CODE, COLS.VEHICLE, COLS.AMOUNT, COLS.RECEIPT_TYPE].forEach((code) => {
    assert.ok(types.includes(`app.record.create.change.${code}`), code);
    assert.ok(types.includes(`app.record.edit.change.${code}`), code);
  });
});

// ── 5. 交通工具限制憑證種類 ─────────────────────────────────────────────────
check('改交通工具：憑證種類不能用就清空（計程車不能選高鐵票），可以用就保留', async () => {
  const { env } = setup();
  let ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, {
    record: record([row({ [COLS.VEHICLE]: '計程車', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: 'T1' })]),
  });
  let v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.RECEIPT_TYPE].value, '');
  assert.strictEqual(v[COLS.INVOICE_NO].value, '', '憑證種類清掉，發票號碼跟著清');
  ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, { record: record([row({ [COLS.VEHICLE]: '計程車', [COLS.RECEIPT_TYPE]: '收據' })]) });
  assert.strictEqual(ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value, '收據');
});

check('改憑證種類：選了這個交通工具不能用的 → 清空', async () => {
  const { env } = setup();
  const ev = await env.fire(`app.record.create.change.${COLS.RECEIPT_TYPE}`, { record: record([row({ [COLS.VEHICLE]: 'Uber', [COLS.RECEIPT_TYPE]: '無' })]) });
  assert.strictEqual(ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value, '');
});

check('選高鐵：只能高鐵票 → 自動帶入，發票號碼開放', async () => {
  const { env } = setup();
  const ev = await env.fire(`app.record.create.change.${COLS.VEHICLE}`, { record: record([row({ [COLS.VEHICLE]: '高鐵', [COLS.RECEIPT_TYPE]: '發票' })]) });
  const v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.RECEIPT_TYPE].value, '高鐵票');
  assert.strictEqual(v[COLS.INVOICE_NO].disabled, false);
});

check('開畫面不改憑證種類（舊單照原樣顯示），存檔時 validate 擋下並列出可選項目', async () => {
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: 'T1' })]);
  const ev = await env.fire('app.record.edit.show', { record: r });
  assert.strictEqual(ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value, '高鐵票');
  const errs = R.validate(r);
  assert.ok(errs.some((e) => e.includes('第 1 行') && e.includes('計程車') && e.includes('高鐵票') && e.includes('發票、收據')), errs.join('\n'));
});

check('allowedReceiptTypes：交通工具空白 → null（不限制）', () => {
  const { R } = setup();
  assert.strictEqual(R.allowedReceiptTypes(''), null);
  assert.deepStrictEqual([...R.allowedReceiptTypes('高鐵')], ['高鐵票']);
});

// ── 6. 憑證種類＝無 → 賣方統編、格式、稅額清空並鎖住 ───────────────────────
const NO_COLS = [COLS.SELLER_TAX_ID, COLS.FORMAT, COLS.TAX];
const assertNoReceiptRow = (v, label) => {
  NO_COLS.forEach((code) => {
    assert.strictEqual(v[code].value, '', `${label}：${code} 清空`);
    assert.strictEqual(v[code].disabled, true, `${label}：${code} 鎖住`);
  });
};

check('改憑證種類成「無」（create／edit 變更事件）→ 賣方統編、格式、稅額清空並鎖住；別的列不動', async () => {
  for (const type of ['create', 'edit']) {
    const { env } = setup();
    const r = record([
      row({ [COLS.VEHICLE]: '捷運／公車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '無', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '21', [COLS.TAX]: '50' }),
      row({ [COLS.VEHICLE]: '計程車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '發票', [COLS.SELLER_TAX_ID]: '87654321', [COLS.FORMAT]: '21', [COLS.TAX]: '50' }),
    ]);
    const ev = await fireRowChange(env, `app.record.${type}.change.${COLS.RECEIPT_TYPE}`, r, 0);
    assertNoReceiptRow(ev.record[T.CODE].value[0].value, type);
    const other = ev.record[T.CODE].value[1].value;
    assert.strictEqual(other[COLS.SELLER_TAX_ID].value, '87654321');
    assert.strictEqual(other[COLS.TAX].value, '50');
    assert.notStrictEqual(other[COLS.TAX].disabled, true);
  }
});

check('create.show／edit.show：已選「無」的列清空並鎖住', async () => {
  for (const type of ['create', 'edit']) {
    const { env } = setup();
    const r = record([row({ [COLS.VEHICLE]: '捷運／公車', [COLS.RECEIPT_TYPE]: '無', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '21', [COLS.TAX]: '5' })]);
    const ev = await env.fire(`app.record.${type}.show`, { record: r });
    assertNoReceiptRow(ev.record[T.CODE].value[0].value, `${type}.show`);
  }
});

check('detail.show 不處理（唯讀頁面不清值）', async () => {
  const { env } = setup();
  assert.ok(!env.registeredTypes().includes('app.record.detail.show'));
});

check('從「無」改回發票 → 三欄解鎖，稅額重算', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '捷運／公車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '無' })]);
  let ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, r, 0);
  ev.record[T.CODE].value[0].value[COLS.VEHICLE].value = '計程車'; // 「無」只有捷運／公車能選，要改回發票得先換成能開發票的交通工具
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '發票';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  const v = ev.record[T.CODE].value[0].value;
  NO_COLS.forEach((code) => assert.strictEqual(v[code].disabled, false, code));
  assert.strictEqual(v[COLS.TAX].value, '50');
});

// ── 6. 憑證種類＝收據 → 賣方統編、格式清空並鎖住，稅額 0 並鎖住 ──────────────
const assertPlainReceiptRow = (v, label) => {
  assert.strictEqual(v[COLS.SELLER_TAX_ID].value, '', `${label}：賣方統編清空`);
  assert.strictEqual(v[COLS.FORMAT].value, '', `${label}：格式清空`);
  assert.strictEqual(v[COLS.TAX].value, '0', `${label}：稅額 0`);
  assert.strictEqual(v[COLS.INVOICE_NO].value, '', `${label}：發票號碼清空`);
  [...NO_COLS, COLS.INVOICE_NO].forEach((code) => assert.strictEqual(v[code].disabled, true, `${label}：${code} 鎖住`));
};

check('改憑證種類成「收據」（create／edit 變更事件）→ 賣方統編、格式、發票號碼清空鎖住，稅額 0 鎖住；別的列不動', async () => {
  for (const type of ['create', 'edit']) {
    const { env } = setup();
    const r = record([
      row({ [COLS.VEHICLE]: '計程車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '收據', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '21', [COLS.TAX]: '50', [COLS.INVOICE_NO]: 'AB12345678' }),
      row({ [COLS.VEHICLE]: '計程車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '發票', [COLS.SELLER_TAX_ID]: '87654321', [COLS.FORMAT]: '21', [COLS.TAX]: '50' }),
    ]);
    const ev = await fireRowChange(env, `app.record.${type}.change.${COLS.RECEIPT_TYPE}`, r, 0);
    assertPlainReceiptRow(ev.record[T.CODE].value[0].value, type);
    const other = ev.record[T.CODE].value[1].value;
    assert.strictEqual(other[COLS.SELLER_TAX_ID].value, '87654321');
    assert.strictEqual(other[COLS.TAX].value, '50');
    assert.notStrictEqual(other[COLS.TAX].disabled, true);
  }
});

check('create.show／edit.show、改金額、存檔前 normalize：收據的列一律清空鎖住、稅額 0', async () => {
  for (const type of ['create', 'edit']) {
    const { env } = setup();
    const r = record([row({ [COLS.VEHICLE]: '火車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '收據', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '21', [COLS.TAX]: '50' })]);
    const ev = await env.fire(`app.record.${type}.show`, { record: r });
    assertPlainReceiptRow(ev.record[T.CODE].value[0].value, `${type}.show`);
  }
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.AMOUNT]: '2100', [COLS.RECEIPT_TYPE]: '收據' })]);
  const ev = await fireRowChange(env, `app.record.edit.change.${COLS.AMOUNT}`, r, 0);
  assertPlainReceiptRow(ev.record[T.CODE].value[0].value, '改金額');
  const r2 = record([row({ [COLS.RECEIPT_TYPE]: '收據', [COLS.SELLER_TAX_ID]: '1', [COLS.FORMAT]: '2', [COLS.TAX]: '3' })]);
  R.normalize(r2);
  const v2 = r2[T.CODE].value[0].value;
  assert.deepStrictEqual([v2[COLS.SELLER_TAX_ID].value, v2[COLS.FORMAT].value, v2[COLS.TAX].value], ['', '', '0']);
});

check('從「無」改收據 → 仍鎖住、稅額 0；收據改發票 → 解鎖、稅額重算', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '捷運／公車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '無' })]);
  let ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, r, 0);
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '收據';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  ev.record[T.CODE].value[0].value[COLS.VEHICLE].value = '計程車'; // 捷運／公車不能選發票，先換成能開發票的交通工具
  assertPlainReceiptRow(ev.record[T.CODE].value[0].value, '無→收據');
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '發票';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  const v = ev.record[T.CODE].value[0].value;
  [...NO_COLS, COLS.INVOICE_NO].forEach((code) => assert.strictEqual(v[code].disabled, false, code));
  assert.strictEqual(v[COLS.TAX].value, '50');
});

check('lockedColsOf：收據＝賣方統編、格式、稅額寫 0；車票＝只有賣方統編；發票、高鐵票、空白＝不鎖', () => {
  const { R } = setup();
  const of = (t) => JSON.parse(JSON.stringify(R.lockedColsOf(row({ [COLS.RECEIPT_TYPE]: t }))));
  assert.deepStrictEqual(of('收據'), { sellerTaxId: true, format: true, tax: '0' });
  assert.deepStrictEqual(of('車票（高鐵外）'), { sellerTaxId: true, format: false, tax: null });
  ['發票', '高鐵票', ''].forEach((t) => assert.deepStrictEqual(of(t), { sellerTaxId: false, format: false, tax: null }, t));
});

check('憑證種類＝車票 → 賣方統編清空並鎖住；格式、稅額不鎖（稅額照舊寫 0）；改成收據以外解鎖', async () => {
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '火車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '車票（高鐵外）', [COLS.SELLER_TAX_ID]: '12345678', [COLS.FORMAT]: '21' })]);
  let ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, r, 0);
  let v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.SELLER_TAX_ID].value, '');
  assert.strictEqual(v[COLS.SELLER_TAX_ID].disabled, true);
  assert.strictEqual(v[COLS.FORMAT].value, '21', '格式不動');
  assert.notStrictEqual(v[COLS.FORMAT].disabled, true);
  assert.strictEqual(v[COLS.TAX].value, '0');
  assert.notStrictEqual(v[COLS.TAX].disabled, true);
  ev.record[T.CODE].value[0].value[COLS.VEHICLE].value = '計程車';
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '發票';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  assert.strictEqual(ev.record[T.CODE].value[0].value[COLS.SELLER_TAX_ID].disabled, false, '改發票解鎖');
  // 開畫面與存檔前也清空鎖住
  const r2 = record([row({ [COLS.VEHICLE]: '火車', [COLS.RECEIPT_TYPE]: '車票（高鐵外）', [COLS.SELLER_TAX_ID]: '99999999' })]);
  ev = await env.fire('app.record.create.show', { record: r2 });
  v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.SELLER_TAX_ID].value, '');
  assert.strictEqual(v[COLS.SELLER_TAX_ID].disabled, true);
  const r3 = record([row({ [COLS.RECEIPT_TYPE]: '車票（高鐵外）', [COLS.SELLER_TAX_ID]: '99999999' })]);
  R.normalize(r3);
  assert.strictEqual(r3[T.CODE].value[0].value[COLS.SELLER_TAX_ID].value, '');
});

check('改回別的種類時只回到開畫面的權限狀態：帳號權限設定鎖住的稅額不會被打開', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.AMOUNT]: '1050', [COLS.RECEIPT_TYPE]: '收據' })]);
  r[T.CODE].value[0].value[COLS.TAX].disabled = true; // 權限模組鎖的
  let ev = await env.fire('app.record.edit.show', { record: r });
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '無';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  assert.strictEqual(ev.record[T.CODE].value[0].value[COLS.TAX].disabled, true);
  ev.record[T.CODE].value[0].value[COLS.RECEIPT_TYPE].value = '發票';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.RECEIPT_TYPE}`, ev.record, 0);
  const v = ev.record[T.CODE].value[0].value;
  assert.strictEqual(v[COLS.TAX].disabled, true, '權限鎖的稅額維持鎖住');
  assert.strictEqual(v[COLS.SELLER_TAX_ID].disabled, false, '權限沒鎖的賣方統編解鎖');
});

check('改交通工具（變更事件）時「無」的列一樣清空並鎖住；normalize（存檔前）也清空', async () => {
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '捷運／公車', [COLS.RECEIPT_TYPE]: '無', [COLS.TAX]: '9', [COLS.FORMAT]: '21' })]);
  const ev = await fireRowChange(env, `app.record.edit.change.${COLS.VEHICLE}`, r, 0);
  assertNoReceiptRow(ev.record[T.CODE].value[0].value, '改交通工具');
  const r2 = record([row({ [COLS.RECEIPT_TYPE]: '無', [COLS.SELLER_TAX_ID]: '1', [COLS.FORMAT]: '2', [COLS.TAX]: '3' })]);
  R.normalize(r2);
  NO_COLS.forEach((code) => assert.strictEqual(r2[T.CODE].value[0].value[code].value, '', code));
});

check('lockedColsOf：無＝賣方統編、格式、稅額全部清空', () => {
  const { R } = setup();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(R.lockedColsOf(row({ [COLS.RECEIPT_TYPE]: '無' })))), { sellerTaxId: true, format: true, tax: '' });
});

// ── 7. 是否有紙本憑證＝否 → 會計課承辦註記是否收到單據紙本＝不適用 ─────────────
const receivedOf = (r) => r[F.PAPER_RECEIVED].value;

check('create.show／edit.show：是否有紙本憑證＝否 → 寫「不適用」；＝是 → 不動（會計選的保留）', async () => {
  for (const type of ['create', 'edit']) {
    const { env } = setup();
    let ev = await env.fire(`app.record.${type}.show`, { record: record([row({ [COLS.VEHICLE]: '火車' })]) });
    assert.strictEqual(receivedOf(ev.record), '不適用', `${type}：否`);
    const r = record([row({ [COLS.VEHICLE]: '火車' })], { [F.PAPER_RECEIPT]: { value: '是' }, [F.PAPER_RECEIVED]: { value: '已收到' } });
    ev = await env.fire(`app.record.${type}.show`, { record: r });
    assert.strictEqual(receivedOf(ev.record), '已收到', `${type}：是`);
  }
});

check('是否有紙本憑證的變更事件：改成否 → 不適用；改回是 → 未收到', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '火車' })], { [F.PAPER_RECEIPT]: { value: '是' } });
  r[F.PAPER_RECEIPT].value = '否';
  let ev = await env.fire(`app.record.edit.change.${F.PAPER_RECEIPT}`, { record: r });
  assert.strictEqual(receivedOf(ev.record), '不適用');
  ev.record[F.PAPER_RECEIPT].value = '是';
  ev = await env.fire(`app.record.edit.change.${F.PAPER_RECEIPT}`, { record: ev.record });
  assert.strictEqual(receivedOf(ev.record), '未收到');
});

check('原本邏輯維持：有計程車 → 是否有紙本憑證強制「是」，不適用改回未收到；改否也會被拉回是', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車' })], { [F.PAPER_RECEIVED]: { value: '不適用' } });
  const ev = await env.fire(`app.record.create.change.${F.PAPER_RECEIPT}`, { record: r });
  assert.strictEqual(ev.record[F.PAPER_RECEIPT].value, '是');
  assert.strictEqual(receivedOf(ev.record), '未收到');
});

check('normalize（存檔前）：否 → 不適用；是＋不適用 → 不動（只有變更事件才改回）', () => {
  const { R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '火車' })]);
  R.normalize(r);
  assert.strictEqual(receivedOf(r), '不適用');
  const r2 = record([row({ [COLS.VEHICLE]: '火車' })], { [F.PAPER_RECEIPT]: { value: '是' }, [F.PAPER_RECEIVED]: { value: '不適用' } });
  R.normalize(r2);
  assert.strictEqual(receivedOf(r2), '不適用');
});

// 7-2. 鎖定：否 → 註記鎖、傳票可編；是 → 註記可編，已收到才可編傳票（解鎖只回到開畫面時的狀態）
const locksOf = (r) => [r[F.PAPER_RECEIVED].disabled, r[F.VOUCHER_NO].disabled, r[F.VOUCHER_DATE].disabled];
const withVoucher = (over, base = {}) =>
  record([row({ [COLS.VEHICLE]: '火車' })], {
    [F.VOUCHER_NO]: { value: '', disabled: base.no === true },
    [F.VOUCHER_DATE]: { value: '', disabled: base.date === true },
    ...over,
  });

check('show：否 → 註記不適用且鎖定、傳票可編輯；是＋未收到 → 傳票鎖定；是＋已收到 → 傳票可編輯', async () => {
  for (const type of ['create', 'edit']) {
    const { env } = setup();
    let ev = await env.fire(`app.record.${type}.show`, { record: withVoucher({}) });
    assert.deepStrictEqual(locksOf(ev.record), [true, false, false], `${type}：否`);
    ev = await env.fire(`app.record.${type}.show`, { record: withVoucher({ [F.PAPER_RECEIPT]: { value: '是' } }) });
    assert.deepStrictEqual(locksOf(ev.record), [false, true, true], `${type}：是＋未收到`);
    ev = await env.fire(`app.record.${type}.show`, { record: withVoucher({ [F.PAPER_RECEIPT]: { value: '是' }, [F.PAPER_RECEIVED]: { value: '已收到' } }) });
    assert.deepStrictEqual(locksOf(ev.record), [false, false, false], `${type}：是＋已收到`);
  }
});

check('change：是否有紙本憑證、收件註記改了，鎖定跟著變；帳號權限設定原本鎖住的不會被打開', async () => {
  const { env } = setup();
  let ev = await env.fire('app.record.edit.show', { record: withVoucher({ [F.PAPER_RECEIPT]: { value: '是' } }) });
  ev.record[F.PAPER_RECEIVED].value = '已收到';
  ev = await env.fire(`app.record.edit.change.${F.PAPER_RECEIVED}`, { record: ev.record });
  assert.deepStrictEqual(locksOf(ev.record), [false, false, false], '改已收到 → 傳票解鎖');
  ev.record[F.PAPER_RECEIVED].value = '未收到';
  ev = await env.fire(`app.record.edit.change.${F.PAPER_RECEIVED}`, { record: ev.record });
  assert.deepStrictEqual(locksOf(ev.record), [false, true, true], '改未收到 → 傳票鎖定');
  ev.record[F.PAPER_RECEIPT].value = '否';
  ev = await env.fire(`app.record.edit.change.${F.PAPER_RECEIPT}`, { record: ev.record });
  assert.deepStrictEqual(locksOf(ev.record), [true, false, false], '改否 → 註記鎖、傳票解鎖');

  const { env: env2 } = setup();
  ev = await env2.fire('app.record.edit.show', { record: withVoucher({}, { no: true, date: true }) });
  assert.deepStrictEqual(locksOf(ev.record), [true, true, true], '帳號權限設定鎖住的傳票維持鎖定');
});

check('不適用選項：是否有紙本憑證＝是 → body 掛 pr-hide-paper-na（CSS 藏選項）；改否 → 拿掉', async () => {
  const { env } = setup();
  const hidden = () => env.document.body.classList.contains('pr-hide-paper-na');
  let ev = await env.fire('app.record.edit.show', { record: withVoucher({ [F.PAPER_RECEIPT]: { value: '是' } }) });
  assert.strictEqual(hidden(), true);
  ev.record[F.PAPER_RECEIPT].value = '否';
  await env.fire(`app.record.edit.change.${F.PAPER_RECEIPT}`, { record: ev.record });
  assert.strictEqual(hidden(), false);
  const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'payment_request.css'), 'utf8');
  assert.ok(css.includes('body.pr-hide-paper-na .input-radio-item-cybozu:has(input[value="不適用"])'));
});

check('事件註冊：是否有紙本憑證的 create／edit change', () => {
  const { env } = setup();
  const types = env.registeredTypes();
  assert.ok(types.includes(`app.record.create.change.${F.PAPER_RECEIPT}`));
  assert.ok(types.includes(`app.record.edit.change.${F.PAPER_RECEIPT}`));
});

/** 假 DOM：一列子表格（交通工具、憑證種類兩欄）＋一個選單 */
const fakeEl = (tag, { text = '', cls = [] } = {}) => {
  const el = {
    tag,
    textContent: text,
    children: [],
    parentNode: null,
    classes: new Set(cls),
    classList: { toggle: (c, on) => (on ? el.classes.add(c) : el.classes.delete(c)) },
    append(...kids) {
      kids.forEach((k) => {
        k.parentNode = el;
        el.children.push(k);
      });
      return el;
    },
    matches: (sel) => sel.split(',').some((s) => (s.trim().startsWith('.') ? el.classes.has(s.trim().slice(1)) : el.tag === s.trim())),
    closest(sel) {
      for (let n = el; n; n = n.parentNode) if (n.matches(sel)) return n;
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const [first, second] = sel.split(' ');
      const walk = (n, inFirst) => n.children.forEach((k) => {
        const hit = second ? inFirst && k.matches(second) : k.matches(first);
        if (hit) out.push(k);
        walk(k, inFirst || (second && k.matches(first)));
      });
      walk(el, false);
      return out;
    },
  };
  return el;
};

check('menuContext：點憑證種類欄的下拉 → 依這列交通工具限制；點交通工具欄 → 不限制；不是交通費明細 → undefined', () => {
  const { env, R } = setup();
  env.currentRecord = record([row({ [COLS.VEHICLE]: '計程車' })]);
  const thead = fakeEl('thead').append(fakeEl('tr').append(fakeEl('th', { text: '交通工具*' }), fakeEl('th', { text: '憑證種類*' })));
  const vehicleSel = fakeEl('div', { cls: ['gaia-argoui-select'] });
  const receiptSel = fakeEl('div', { cls: ['gaia-argoui-select'] });
  const tbody = fakeEl('tbody').append(fakeEl('tr').append(fakeEl('td').append(vehicleSel), fakeEl('td').append(receiptSel)));
  fakeEl('table').append(thead, tbody);
  assert.deepStrictEqual([...R.menuContext(receiptSel).allowed], ['發票', '收據']);
  assert.strictEqual(R.menuContext(vehicleSel).allowed, null);
  const other = fakeEl('div', { cls: ['gaia-argoui-select'] });
  fakeEl('table').append(fakeEl('thead').append(fakeEl('tr').append(fakeEl('th', { text: '公司' }))), fakeEl('tbody').append(fakeEl('tr').append(fakeEl('td').append(other))));
  assert.strictEqual(R.menuContext(other), undefined);
});

check('filterMenuItems：藏起不能選的憑證種類、不碰「-----」；allowed＝null 全部還原', () => {
  const { R } = setup();
  const items = ['-----', '高鐵票', '車票（高鐵外）', '發票', '收據', '無'].map((t) => fakeEl('div', { text: t, cls: ['goog-menuitem'] }));
  const menu = fakeEl('div', { cls: ['goog-menu'] }).append(...items);
  assert.strictEqual(R.filterMenuItems(menu, ['發票', '收據']), 3);
  assert.deepStrictEqual(items.filter((i) => i.classes.has('pr-option-hidden')).map((i) => i.textContent), ['高鐵票', '車票（高鐵外）', '無']);
  assert.strictEqual(R.filterMenuItems(menu, null), 0);
  assert.ok(items.every((i) => !i.classes.has('pr-option-hidden')));
});

// ── 8. 手續費 ───────────────────────────────────────────────────────────────
const feeCell = (r, i = 0) => r[T.CODE].value[i].value[COLS.FEE];

check('手續費：高鐵列可填、值保留、不鎖；稅額只看金額（金額 1490、手續費 20 → 稅額 71）', async () => {
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '高鐵', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.AMOUNT]: '1490', [COLS.FEE]: '20' })]);
  const ev = await fireRowChange(env, `app.record.create.change.${COLS.FEE}`, r, 0);
  assert.strictEqual(feeCell(ev.record).value, '20');
  assert.notStrictEqual(feeCell(ev.record).disabled, true);
  assert.strictEqual(taxOf(ev.record, 0), '71');
  assert.strictEqual(R.isFeeAllowed(ev.record[T.CODE].value[0]), true);
});

check('手續費：非高鐵（計程車）有值 → 變更事件清空並鎖住；空交通工具也一樣', async () => {
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.FEE]: '20' }), row({ [COLS.FEE]: '5' })]);
  const ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, { record: r });
  [0, 1].forEach((i) => {
    assert.strictEqual(feeCell(ev.record, i).value, '');
    assert.strictEqual(feeCell(ev.record, i).disabled, true);
  });
  assert.strictEqual(R.isFeeAllowed(ev.record[T.CODE].value[0]), false);
});

check('手續費：create.show 清空並鎖住不可填的列；高鐵列不鎖；normalize 也清空', async () => {
  const { env, R } = setup();
  const r = record([row({ [COLS.VEHICLE]: '計程車', [COLS.FEE]: '20' }), row({ [COLS.VEHICLE]: '高鐵', [COLS.FEE]: '20' })]);
  const ev = await env.fire('app.record.create.show', { record: r });
  assert.strictEqual(feeCell(ev.record, 0).value, '');
  assert.strictEqual(feeCell(ev.record, 0).disabled, true);
  assert.strictEqual(feeCell(ev.record, 1).value, '20');
  assert.notStrictEqual(feeCell(ev.record, 1).disabled, true);
  const r2 = record([row({ [COLS.VEHICLE]: '火車', [COLS.FEE]: '9' })]);
  R.normalize(r2);
  assert.strictEqual(feeCell(r2).value, '');
  assert.strictEqual(R.validate(r2).length, 0);
});

check('手續費：高鐵 → 火車 清空並鎖住；火車 → 高鐵 解鎖（回到基礎狀態）', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '高鐵', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.FEE]: '20' })]);
  r[T.CODE].value[0].value[COLS.VEHICLE].value = '火車';
  let ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, { record: r });
  assert.strictEqual(feeCell(ev.record).value, '');
  assert.strictEqual(feeCell(ev.record).disabled, true);
  ev.record[T.CODE].value[0].value[COLS.VEHICLE].value = '高鐵';
  ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, { record: ev.record });
  assert.notStrictEqual(feeCell(ev.record).disabled, true);
});

check('手續費：權限模組先鎖（show 前 disabled＝true）→ 切到高鐵仍維持鎖住', async () => {
  const { env } = setup();
  const r = record([row({ [COLS.VEHICLE]: '火車' })]);
  feeCell(r).disabled = true;
  let ev = await env.fire('app.record.edit.show', { record: r });
  ev.record[T.CODE].value[0].value[COLS.VEHICLE].value = '高鐵';
  ev = await env.fire(`app.record.edit.change.${COLS.VEHICLE}`, { record: ev.record });
  assert.strictEqual(feeCell(ev.record).disabled, true);
});

check('手續費：validate 負數 → 錯誤；0 與正數可；舊資料沒有手續費欄不報錯', () => {
  const { R } = setup();
  const bad = record([row({ [COLS.VEHICLE]: '高鐵', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: '12345678', [COLS.FEE]: '-5' })]);
  assert.ok(R.validate(bad).some((e) => e.includes('第 1 行「手續費」') && e.includes('不能是負數')));
  const ok = record([row({ [COLS.VEHICLE]: '高鐵', [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: '12345678', [COLS.FEE]: '0' })]);
  assert.strictEqual(R.validate(ok).length, 0);
  const old = row({ [COLS.VEHICLE]: '計程車', [COLS.RECEIPT_TYPE]: '收據' });
  delete old.value[COLS.FEE];
  const r = record([old], { [F.REASON]: { value: '客戶拜訪' } });
  R.normalize(r);
  assert.strictEqual(R.validate(r).length, 0);
  // 不可填的交通工具直接驗證（沒先 normalize）→ 擋下
  const direct = record([row({ [COLS.VEHICLE]: '計程車', [COLS.FEE]: '3' })]);
  assert.ok(R.validate(direct).some((e) => e.includes('不能填「手續費」')));
});

check('事件註冊：手續費的 create／edit change', () => {
  const { env } = setup();
  const types = env.registeredTypes();
  assert.ok(types.includes(`app.record.create.change.${COLS.FEE}`));
  assert.ok(types.includes(`app.record.edit.change.${COLS.FEE}`));
});

check('發票號碼／賣方統編 change：只留英文數字（全形轉半形），高鐵票號不是 8 碼數字 → 欄位標錯', async () => {
  const { env } = setup();
  const r = record([
    row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'ab-1234_5678 ', [COLS.SELLER_TAX_ID]: '1234-５６７８' }),
    row({ [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: '1234-567' }),
  ]);
  let ev = await fireRowChange(env, `app.record.create.change.${COLS.INVOICE_NO}`, r, 0);
  let rows = ev.record[T.CODE].value;
  assert.strictEqual(rows[0].value[COLS.INVOICE_NO].value, 'ab12345678');
  assert.strictEqual(rows[0].value[COLS.SELLER_TAX_ID].value, '12345678');
  assert.strictEqual(rows[0].value[COLS.INVOICE_NO].error, null);
  assert.ok(ev.record[F.INVOICE_AGG].value.startsWith(`${SEP}ab12345678${SEP}`));
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.INVOICE_NO}`, ev.record, 1);
  rows = ev.record[T.CODE].value;
  assert.strictEqual(rows[1].value[COLS.INVOICE_NO].value, '1234567');
  assert.ok(String(rows[1].value[COLS.INVOICE_NO].error).includes('8 碼'));
  rows[1].value[COLS.INVOICE_NO].value = '1234-5678';
  ev = await fireRowChange(env, `app.record.edit.change.${COLS.INVOICE_NO}`, ev.record, 1);
  assert.strictEqual(ev.record[T.CODE].value[1].value[COLS.INVOICE_NO].error, null);
});

check('validate：高鐵票號不是 8 碼數字 → 擋存檔；發票不受 8 碼限制', () => {
  const { R } = setup();
  const r = record([
    row({ [COLS.RECEIPT_TYPE]: '高鐵票', [COLS.INVOICE_NO]: 'A1234567' }),
    row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'AB12345678' }),
  ]);
  const errs = R.validate(r);
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('第 1 行') && errs[0].includes('8 碼'), errs[0]);
  r[T.CODE].value[0].value[COLS.INVOICE_NO].value = '12345678';
  assert.deepStrictEqual([...R.validate(r)], []);
});

check('validate：發票號碼不是 10 碼（2 碼英文＋8 碼數字）→ 擋存檔', () => {
  const { R } = setup();
  const r = record([row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: '1234567890' }), row({ [COLS.RECEIPT_TYPE]: '發票', [COLS.INVOICE_NO]: 'AB1234567' })]);
  const errs = R.validate(r);
  assert.strictEqual(errs.length, 2);
  assert.ok(errs.every((e) => e.includes('10 碼')), errs.join('|'));
  r[T.CODE].value[0].value[COLS.INVOICE_NO].value = 'AB12345678';
  r[T.CODE].value[1].value[COLS.INVOICE_NO].value = 'cd87654321';
  assert.deepStrictEqual([...R.validate(r)], []);
});

done();
