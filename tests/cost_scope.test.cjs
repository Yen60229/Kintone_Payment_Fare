'use strict';

// 測試：費用歸屬部門限制.js
//   (1) 掛帳單位（費用歸屬）只能是費用所屬人部內  (2) 不能跨部門
//   (3) 申請人在「費用歸屬不限部門」群組 → 不受限制；create.show／edit.show 先算好存起來
//   (5) 申請人與費用所屬人要同部門（申請部門、費用所屬人部門各自往上爬到的部相同）
//   組織樹：費用所屬人部門沿上層爬到費用歸屬主檔出現過的部門
// 單獨執行：node tests/cost_scope.test.cjs

const assert = require('assert');
const { createEnv, createRunner } = require('./lib/pr_env.cjs');

const { check, done } = createRunner('cost_scope.test.cjs');

// 組織樹：物流部 ← 物流部-NEXT1 ← 物流部-NEXT1-CS課；總務部 ← 總務課；安全品質推動部；營業戰略部；人事部（沒有費用歸屬代碼）
const ORGS = [
  { code: 'LOG', parentCode: null },
  { code: 'LOG-N1', parentCode: 'LOG' },
  { code: 'LOG-N1-CS', parentCode: 'LOG-N1' },
  { code: 'GA', parentCode: null },
  { code: 'GA-1', parentCode: 'GA' },
  { code: 'QA', parentCode: null },
  { code: 'STR', parentCode: null },
  { code: 'HR', parentCode: null },
];
// 照 661 實際資料：AJ30（總公司）在主檔建了三筆，分屬營業戰略部、安全品質推動部、總務部
// AJ00：主檔建給所有部門都能用（測「申請人與費用所屬人不同部，但費用歸屬兩邊都能用」）
const DEPTS_OF_CODE = { AJ50: ['LOG'], AJ51: ['LOG'], AJ30: ['STR', 'QA', 'GA'], AJ99: ['GA'], AJ00: ['LOG', 'GA', 'QA', 'STR'] };
const ORG_NAMES = { LOG: '物流部', GA: '總務部', QA: '安全品質推動部', STR: '營業戰略部' };

/**
 * @param {Object} o
 * @param {Object<string,string[]>} [o.groups] 使用者代碼 → 群組名稱
 * @param {boolean} [o.groupFail] 群組 API 失敗
 * @param {boolean} [o.orgFail] 組織 API 失敗
 * @param {string[]} [o.validCodes] 使用中的費用歸屬代碼
 */
const setup = ({ groups = {}, groupFail = false, orgFail = false, validCodes = Object.keys(DEPTS_OF_CODE), loginCode = 'ME' } = {}) => {
  const calls = [];
  const env = createEnv({
    loginCode,
    api: (url, method, params) => {
      calls.push({ url, params });
      if (url === '/v1/user/groups.json') {
        if (groupFail) return Promise.reject(new Error('group boom'));
        return Promise.resolve({ groups: (groups[params.code] || []).map((name) => ({ code: `G_${name}`, name })) });
      }
      if (url === '/v1/organizations.json') {
        if (orgFail) return Promise.reject(new Error('org boom'));
        return Promise.resolve({ organizations: ORGS.slice(params.offset, params.offset + params.size) });
      }
      return Promise.reject(new Error(`未預期的 API ${url}`));
    },
  });
  env.load('payment_request_config.js');
  // 費用歸屬主檔快取（main 提供）的替身
  env.stub('payment_request_main.js', {
    COST_CENTER: {
      ensureLoaded: () => Promise.resolve(),
      getValidCodes: () => new Set(validCodes),
      getDeptsOfCode: () => DEPTS_OF_CODE,
      getDeptNames: () => ORG_NAMES,
    },
  });
  env.load('費用歸屬部門限制.js');
  return { env, calls, S: env.import('費用歸屬部門限制.js').COST_SCOPE, C: env.window.PR_CONFIG };
};

const { C } = setup();
const F = C.FIELDS;
const T = F.TRAFFIC_TABLE;

const record = ({ applicant = 'ME', applicantOrg = null, ownerOrg = { code: 'LOG-N1-CS', name: '物流部-NEXT1-CS課' }, codes = [] } = {}) => ({
  [F.APPLICANT]: { value: applicant ? [{ code: applicant, name: applicant }] : [] },
  [F.APPLICANT_ORG]: { value: applicantOrg ? [applicantOrg] : [] },
  [F.EXPENSE_OWNER_ORG]: { value: ownerOrg ? [ownerOrg] : [] },
  [T.CODE]: { value: codes.map((c) => ({ value: { [T.COLS.EXPENSE]: { value: c } } })) },
});

// ── 組織樹與規則（純函式）──────────────────────────────────────────────────
check('resolveDeptOfOrg：往上爬到主檔出現過的部門；自己就是部門直接回；爬到頂找不到回自己', () => {
  const { S } = setup();
  const parentOf = Object.fromEntries(ORGS.map((o) => [o.code, o.parentCode]));
  const depts = new Set(Object.values(DEPTS_OF_CODE).flat());
  assert.strictEqual(S.resolveDeptOfOrg('LOG-N1-CS', parentOf, depts), 'LOG');
  assert.strictEqual(S.resolveDeptOfOrg('GA-1', parentOf, depts), 'GA');
  assert.strictEqual(S.resolveDeptOfOrg('QA', parentOf, depts), 'QA', '只出現在共用代碼的部門也算主檔裡的部門');
  assert.strictEqual(S.resolveDeptOfOrg('HR', parentOf, depts), 'HR');
});

check('resolveDeptOfOrg：組織資料有迴圈也不會卡死', () => {
  const { S } = setup();
  assert.strictEqual(S.resolveDeptOfOrg('A', { A: 'B', B: 'A' }, new Set(['Z'])), 'A');
});

check('checkScope：全部是部內代碼 → 通過（大小寫、空白列不影響）', () => {
  const { S } = setup();
  assert.strictEqual(S.checkScope({ codes: ['aj50', '', 'AJ51 '], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'LOG' }).length, 0);
});

check('checkScope：(1) 部外代碼 → 錯誤列出第幾行、代碼與所屬部門', () => {
  const { S } = setup();
  const errs = S.checkScope({ codes: ['AJ99'], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'LOG', orgNames: ORG_NAMES });
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('只能是費用所屬人的部內') && errs[0].includes('物流部'), errs[0]);
  assert.ok(errs[0].includes('▸第 1 行 AJ99（總務部）'), errs[0]);
});

check('checkScope：(2) 跨部門 → 另外一條「不能跨部門」', () => {
  const { S } = setup();
  const errs = S.checkScope({ codes: ['AJ50', 'AJ99'], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'LOG', orgNames: ORG_NAMES });
  assert.strictEqual(errs.length, 2);
  assert.ok(errs[0].includes('不能跨部門') && errs[0].includes('物流部、總務部'), errs[0]);
  assert.ok(errs[1].includes('第 2 行 AJ99'), errs[1]);
});

check('checkScope：共用代碼（AJ30 屬營業戰略部／安全品質推動部／總務部）→ 三個部的人都算部內', () => {
  const { S } = setup();
  ['STR', 'QA', 'GA'].forEach((ownerDept) => {
    assert.strictEqual(S.checkScope({ codes: ['AJ30'], deptsOfCode: DEPTS_OF_CODE, ownerDept, orgNames: ORG_NAMES }).length, 0, ownerDept);
  });
});

check('checkScope：共用代碼＋單一部門代碼，只要有共同的部就不算跨部門', () => {
  const { S } = setup();
  assert.strictEqual(S.checkScope({ codes: ['AJ30', 'AJ99'], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'GA', orgNames: ORG_NAMES }).length, 0);
  // 營業戰略部的人：AJ30 是部內，AJ99 只屬總務部 → 只報部外，不報跨部門（兩個代碼的共同部是總務部）
  const errs = S.checkScope({ codes: ['AJ30', 'AJ99'], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'STR', orgNames: ORG_NAMES });
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('▸第 2 行 AJ99（總務部）') && !errs[0].includes('AJ30'), errs[0]);
});

check('checkScope：共用代碼不在費用所屬人部門 → 部外訊息列出代碼所屬的全部部門；和別部代碼沒有交集 → 跨部門', () => {
  const { S } = setup();
  const errs = S.checkScope({ codes: ['AJ30', 'AJ50'], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'LOG', orgNames: ORG_NAMES });
  assert.strictEqual(errs.length, 2);
  assert.ok(errs[0].includes('不能跨部門'), errs[0]);
  assert.ok(errs[1].includes('▸第 1 行 AJ30（營業戰略部、安全品質推動部、總務部）'), errs[1]);
});

check('checkScope：代碼在主檔沒設定所屬部門 → 請管理員補主檔', () => {
  const { S } = setup();
  const errs = S.checkScope({ codes: ['AJ77'], deptsOfCode: DEPTS_OF_CODE, ownerDept: 'LOG' });
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('沒有設定所屬部門') && errs[0].includes('▸AJ77'), errs[0]);
});

// ── 排除群組 ────────────────────────────────────────────────────────────────
check('排除群組：群組名稱或代碼相符都算', () => {
  const { S } = setup();
  assert.strictEqual(S.inExemptGroup([{ code: 'x', name: '費用歸屬不限部門' }]), true);
  assert.strictEqual(S.inExemptGroup([{ code: '費用歸屬不限部門', name: 'x' }]), true);
  assert.strictEqual(S.inExemptGroup([{ code: 'a', name: 'b' }]), false);
  assert.strictEqual(S.inExemptGroup(undefined), false);
});

check('create.show：先查申請人群組並存起來，isExempt() 直接讀；同一人不重查', async () => {
  const { env, calls, S } = setup({ groups: { BOSS: ['費用歸屬不限部門'] } });
  assert.strictEqual(S.isExempt(), false, '還沒算好前回 false');
  await env.fire('app.record.create.show', { record: record({ applicant: 'BOSS' }) });
  assert.strictEqual(await S.ensureExempt('BOSS'), true);
  assert.strictEqual(S.isExempt(), true);
  assert.strictEqual(calls.filter((c) => c.url === '/v1/user/groups.json').length, 1);
  assert.strictEqual(calls.find((c) => c.url === '/v1/user/groups.json').params.code, 'BOSS');
});

check('沒填申請人 → 用登入者；群組 API 失敗 → 當作不在排除名單（寧可多擋）', async () => {
  const { S } = setup({ groupFail: true, loginCode: 'ME' });
  assert.strictEqual(S.applicantCodeOf(record({ applicant: null })), 'ME');
  assert.strictEqual(await S.ensureExempt('ME'), false);
});

check('申請人改了（change）→ 重查新申請人', async () => {
  const { env, S } = setup({ groups: { BOSS: ['費用歸屬不限部門'] } });
  await env.fire('app.record.edit.show', { record: record({ applicant: 'ME' }) });
  await S.ensureExempt('ME');
  assert.strictEqual(S.isExempt(), false);
  await env.fire(`app.record.edit.change.${F.APPLICANT}`, { record: record({ applicant: 'BOSS' }) });
  await S.ensureExempt('BOSS');
  assert.strictEqual(S.isExempt(), true);
});

// ── 存檔驗證 ────────────────────────────────────────────────────────────────
check('validate：部內代碼通過；子單位的費用所屬人部門往上爬到物流部', async () => {
  const { S } = setup();
  assert.strictEqual((await S.validate(record({ codes: ['AJ50', 'AJ51'] }))).length, 0);
});

check('validate：部外代碼被擋，訊息用主檔的部門名稱', async () => {
  const { S } = setup();
  const errs = await S.validate(record({ codes: ['AJ50', 'AJ99'] }));
  assert.strictEqual(errs.length, 2);
  assert.ok(errs.join('\n').includes('總務部'));
});

check('validate：共用代碼 AJ30 → 總務課（往上爬到總務部）、安全品質推動部、營業戰略部的人都通過；物流部的人被擋', async () => {
  const { S } = setup();
  for (const ownerOrg of [{ code: 'GA-1', name: '總務課' }, { code: 'QA', name: '安全品質推動部' }, { code: 'STR', name: '營業戰略部' }]) {
    assert.strictEqual((await S.validate(record({ ownerOrg, codes: ['AJ30'] }))).length, 0, ownerOrg.name);
  }
  const errs = await S.validate(record({ codes: ['AJ30'] }));
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('AJ30（營業戰略部、安全品質推動部、總務部）'), errs[0]);
});

check('validate：排除群組的申請人不檢查（也不查組織樹）', async () => {
  const { S, calls } = setup({ groups: { BOSS: ['費用歸屬不限部門'] } });
  assert.strictEqual((await S.validate(record({ applicant: 'BOSS', codes: ['AJ30', 'AJ50'] }))).length, 0);
  assert.ok(!calls.some((c) => c.url === '/v1/organizations.json'));
});

check('validate：不在排除群組卻勾著手動設定簽核流程（複製來的）→ 擋；排除群組與管理員不擋', async () => {
  const manual = (applicant) => ({ ...record({ applicant, codes: ['AJ50'] }), [F.MANUAL_FLOW]: { value: [C.OPTIONS.MANUAL_FLOW.ON] } });
  const { S } = setup({ groups: { BOSS: ['費用歸屬不限部門'] } });
  const errs = await S.validate(manual('ME'));
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('手動設定簽核流程') && errs[0].includes('費用歸屬不限部門'), errs[0]);
  assert.strictEqual((await S.validate(manual('BOSS'))).length, 0);
  assert.strictEqual((await setup({ loginCode: '24136' }).S.validate(manual('ME'))).length, 0, '管理員略過');
  assert.strictEqual((await S.validate(record({ applicant: 'ME', codes: ['AJ50'] }))).length, 0, '沒勾不擋');
});

check('validate：沒填費用所屬人部門或沒有任何費用歸屬 → 略過', async () => {
  const { S } = setup();
  assert.strictEqual((await S.validate(record({ ownerOrg: null, codes: ['AJ30'] }))).length, 0);
  assert.strictEqual((await S.validate(record({ codes: ['', ' '] }))).length, 0);
});

check('validate：主檔沒有（非使用中）的代碼交給既有驗證報錯，這裡不重複報', async () => {
  const { S } = setup({ validCodes: ['AJ50'] });
  assert.strictEqual((await S.validate(record({ codes: ['AJ50', 'AJ30', 'NOPE'] }))).length, 0);
});

check('validate：部門沒有自己代碼的人（人事部）用別部門代碼 → 擋', async () => {
  const { S } = setup();
  const errs = await S.validate(record({ ownerOrg: { code: 'HR', name: '人事部' }, codes: ['AJ99'] }));
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('人事部'), errs[0]);
});

check('validate：組織 API 失敗 → 一條「無法檢查」錯誤擋下存檔', async () => {
  const { S } = setup({ orgFail: true });
  const errs = await S.validate(record({ codes: ['AJ50'] }));
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('無法取得'), errs[0]);
});

// ── 申請人與費用所屬人同部門 ────────────────────────────────────────────────
check('checkSameDept：同一個部 → 通過；不同部 → 列出兩邊的單位與所屬的部', () => {
  const { S } = setup();
  const a = { code: 'LOG-N1', name: '物流部-NEXT1' };
  const o = { code: 'GA-1', name: '總務課' };
  assert.strictEqual(S.checkSameDept({ applicantOrg: a, ownerOrg: a, applicantDept: 'LOG', ownerDept: 'LOG' }).length, 0);
  const errs = S.checkSameDept({ applicantOrg: a, ownerOrg: o, applicantDept: 'LOG', ownerDept: 'GA', orgNames: ORG_NAMES });
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('必須同部門'), errs[0]);
  assert.ok(errs[0].includes('▸申請部門：物流部-NEXT1（屬 物流部）'), errs[0]);
  assert.ok(errs[0].includes('▸費用所屬人部門：總務課（屬 總務部）'), errs[0]);
});

check('checkSameDept：單位本身就是部 → 不重複寫「屬 XX」', () => {
  const { S } = setup();
  const errs = S.checkSameDept({ applicantOrg: { code: 'LOG', name: '物流部' }, ownerOrg: { code: 'QA', name: '安全品質推動部' }, applicantDept: 'LOG', ownerDept: 'QA', orgNames: ORG_NAMES });
  assert.ok(errs[0].includes('▸申請部門：物流部\n') && !errs[0].includes('（屬'), errs[0]);
});

check('validate：申請部門與費用所屬人部門往上爬到同一個部（物流部的不同課）→ 通過', async () => {
  const { S } = setup();
  const errs = await S.validate(record({ applicantOrg: { code: 'LOG-N1', name: '物流部-NEXT1' }, codes: ['AJ50'] }));
  assert.strictEqual(errs.length, 0, errs.join('\n'));
});

check('validate：申請人與費用所屬人不同部門 → 擋下（沒有填費用歸屬也照樣檢查）', async () => {
  const { S } = setup();
  const errs = await S.validate(record({ applicantOrg: { code: 'GA-1', name: '總務課' } }));
  assert.strictEqual(errs.length, 1);
  assert.ok(errs[0].includes('必須同部門') && errs[0].includes('總務部') && errs[0].includes('物流部'), errs[0]);
});

check('validate：不同部門＋部外代碼（兩邊都不能用）→ 兩條錯誤一起列出，同部門的排前面', async () => {
  const { S } = setup();
  const errs = await S.validate(record({ applicantOrg: { code: 'QA', name: '安全品質推動部' }, codes: ['AJ99'] }));
  assert.strictEqual(errs.length, 2);
  assert.ok(errs[0].includes('必須同部門'), errs[0]);
  assert.ok(errs[1].includes('只能是費用所屬人的部內'), errs[1]);
});

check('checkSameDept：每一列費用歸屬都設定申請人的部也能用 → 不擋；有一列不行就照擋', () => {
  const { S } = setup();
  const p = { applicantOrg: { code: 'GA-1', name: '總務課' }, ownerOrg: { code: 'LOG', name: '物流部' }, applicantDept: 'GA', ownerDept: 'LOG', deptsOfCode: DEPTS_OF_CODE };
  assert.strictEqual(S.checkSameDept({ ...p, codes: ['aj00', ''] }).length, 0, '不分大小寫、空白列略過');
  assert.strictEqual(S.checkSameDept({ ...p, codes: ['AJ00', 'AJ50'] }).length, 1, 'AJ50 只屬物流部');
  assert.strictEqual(S.checkSameDept({ ...p, codes: [] }).length, 1, '沒填費用歸屬照擋');
  const errs = S.checkSameDept({ ...p, codes: ['AJ50'], orgNames: ORG_NAMES });
  assert.ok(errs[0].includes('兩個部門都能使用的費用歸屬'), errs[0]);
});

check('validate：HR（總務部）幫物流部主管請款、填全部門可用的 AJ00 → 通過；填 AJ30（物流部不能用）→ 照擋', async () => {
  const { S } = setup();
  const hr = { code: 'GA-1', name: '總務課' };
  const ok = await S.validate(record({ applicantOrg: hr, codes: ['AJ00'] }));
  assert.strictEqual(ok.length, 0, ok.join('\n'));
  const errs = await S.validate(record({ applicantOrg: hr, codes: ['AJ30'] }));
  assert.ok(errs.some((e) => e.includes('只能是費用所屬人的部內')), errs.join('\n'));
});

check('validate：排除群組的申請人不檢查同部門', async () => {
  const { S } = setup({ groups: { BOSS: ['費用歸屬不限部門'] } });
  assert.strictEqual((await S.validate(record({ applicant: 'BOSS', applicantOrg: { code: 'GA-1', name: '總務課' } }))).length, 0);
});

check('validate：申請部門沒填 → 不檢查同部門', async () => {
  const { S } = setup();
  assert.strictEqual((await S.validate(record({ codes: ['AJ50'] }))).length, 0);
});

check('組織樹：分頁抓完後記在記憶體，第二次不再呼叫 API', async () => {
  const { S, calls } = setup();
  await S.loadOrgParents();
  await S.loadOrgParents();
  assert.strictEqual(calls.filter((c) => c.url === '/v1/organizations.json').length, 1, '6 筆 < 100 一頁就結束');
});

done();
