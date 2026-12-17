'use strict';

// 測試：簽核注意 (3)(4) —— 申請人在「費用歸屬不限部門」群組 → 新增時自動切手動設定簽核流程（簽核人員自選）；
//   手動模式下改費用所屬人／部門不重排、不蓋掉自選的簽核人員，只帶會計單位承辦人。
// 單獨執行：node tests/signing_exempt_manual.test.cjs

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { loadInto } = require('./lib/esm_loader.cjs');
const { stubSigningDeps } = require('./lib/signing_deps.cjs');
/** 簽核人員相依模組的替身（見 tests/lib/signing_deps.cjs） */
let deps;

const rootDir = path.join(__dirname, '..');
const readSrc = (name) => fs.readFileSync(path.join(rootDir, name), 'utf8');
const clone = (o) => JSON.parse(JSON.stringify(o));

const SLOTS = ['單位主管1', '單位主管2', '單位主管3', '單位次長', '單位次長1', '單位部長_支店長'];
const API_OF = {
  單位主管1: '請購單位主管1',
  單位主管2: '請購單位主管2',
  單位主管3: '請購單位主管3',
  單位次長: '請購單位次長',
  單位次長1: '請購單位次長1',
  單位部長_支店長: '請購單位部長',
};
const COUNT_M = '部門主管簽核人數';
const COUNT_D = '部門次長簽核人數';
const U = (code) => ({ code, name: code });

const loadSigning = () => {
  const handlers = {};
  const env = { live: {}, shown: {}, apiCalls: [], alerts: [], orgs: {}, master: {}, accountingRecord: null, groups: {} };
  global.window = {};
  global.alert = (m) => env.alerts.push(m);
  global.confirm = () => true;
  // 特殊簽核流程用名稱查、其他用組織代碼查「簽核所屬單位」；假主檔用查詢鍵（名稱或組織代碼）對應
  const queryName = (q) => (q.match(/簽核流程名稱 = "(.*)"/) || q.match(/簽核所屬單位 in \("(.*?)"\)/) || [])[1];
// 假主檔：組織代碼查詢時補上「簽核所屬單位」（真的 API 會回傳），程式只取代碼完全相同的那筆
const masterRecords = (master, q) => {
  const key = queryName(q);
  const rec = master[key];
  if (!rec) return [];
  const byOrg = /簽核所屬單位 in/.test(q);
  return [byOrg && !rec["簽核所屬單位"] ? { ...rec, 簽核所屬單位: { value: [{ code: key, name: key }] } } : rec];
};
  global.kintone = {
    app: {
      getId: () => 749,
      record: {
        // 畫面上的資料：get 給複本、set 整份換掉，和 kintone 一樣
        get: () => ({ record: clone(env.live) }),
        set: (r) => {
          env.live = clone(r.record);
        },
        setFieldShown: (code, shown) => {
          env.shown[code] = shown;
        },
        setGroupFieldOpen: () => {},
      },
    },
    getLoginUser: () => ({ code: 'x' }),
    events: {
      on: (types, fn) => {
        [].concat(types).forEach((t) => {
          (handlers[t] = handlers[t] || []).push(fn);
        });
      },
    },
    api: Object.assign(
      (url, method, params, onOk) => {
        env.apiCalls.push({ url, params });
        if (url === '/v1/organizations.json') return Promise.resolve({ organizations: [] });
        if (url === '/v1/user/groups.json') {
          return Promise.resolve({ groups: (env.groups[params.code] || []).map((name) => ({ code: name, name })) });
        }
        if (url === '/v1/user/organizations.json') {
          return Promise.resolve({ organizationTitles: env.orgs[params.code] || [] });
        }
        const records = params.app === env.C.APPS.ACCOUNTING_MAP ? [env.accountingRecord] : masterRecords(env.master, params.query);
        if (typeof onOk === 'function') {
          setTimeout(() => onOk({ records }), 0); // 網路回應一定晚於 show 事件結束
          return undefined;
        }
        return Promise.resolve({ records });
      },
      { url: (p) => p },
    ),
  };
  // eslint-disable-next-line no-eval
  eval(readSrc('payment_request_config.js'));
  env.C = global.window.PR_CONFIG;
  // 簽核人員 import 的其他模組：預設「沒載入」的替身，測試中途用 deps.set／deps.reset 換
  deps = stubSigningDeps(null, { real: ['費用歸屬部門限制.js'] });
  loadInto(null, '費用歸屬部門限制.js');
  loadInto(null, 'signing_personnel_manager.js');
  const ACC = env.C.REF_FIELDS.ACCOUNTING_MAP;
  env.accountingRecord = { [ACC.APPLY_UNIT]: { value: 'U' }, [ACC.ACCOUNTING_UNIT]: { value: 'ACC_TPE' }, [ACC.ACCOUNTING_STAFF]: { value: [] }, [ACC.PERMISSION_USER]: { value: [] } };
  return { env, handlers };
};

const T = loadSigning();
const { env } = T;
const C = env.C;
const F = C.FIELDS;
const ORG_EVENT = `app.record.create.change.${F.EXPENSE_OWNER_ORG}`;

/** 簽核流程主檔的一筆：給 { 單位主管1: 'A1', ... }，沒給的格子是空的 */
const masterOf = (people) => {
  const rec = { 簽核流程名稱: { value: 'X' } };
  SLOTS.forEach((slot) => {
    rec[API_OF[slot]] = { value: people[slot] ? [U(people[slot])] : [] };
  });
  return rec;
};
const FULL = { 單位主管1: 'A1', 單位主管2: 'A2', 單位主管3: 'A3', 單位次長: 'D0', 單位次長1: 'D1', 單位部長_支店長: 'H' };

const makeLive = ({ orgName, owner = 'OWN' }) => {
  const r = {
    [F.APPLICANT]: { type: 'USER_SELECT', value: [U('APPLICANT')] },
    [F.EXPENSE_OWNER]: { type: 'USER_SELECT', value: owner ? [U(owner)] : [] },
    [F.EXPENSE_OWNER_ORG]: { type: 'ORGANIZATION_SELECT', value: orgName ? [{ code: orgName, name: orgName }] : [] },
    [F.MANUAL_FLOW]: { type: 'CHECK_BOX', value: [] },
    [F.ACCOUNTING_UNIT]: { type: 'GROUP_SELECT', value: [] },
    [F.ACCOUNTING_STAFF]: { type: 'USER_SELECT', value: [] },
    [F.PERMISSION_STAFF]: { type: 'USER_SELECT', value: [] },
    [COUNT_M]: { value: '' },
    [COUNT_D]: { value: '' },
  };
  SLOTS.forEach((f) => (r[f] = { type: 'USER_SELECT', value: [] }));
  return r;
};

/** 在目前的畫面資料上依序跑某個事件的所有處理函式，kintone 會把 event.record 套回畫面 */
const fire = async (type) => {
  for (const fn of T.handlers[type] || []) {
    const event = { type, record: clone(env.live) };
    const out = await fn(event);
    env.live = clone((out || event).record);
  }
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/**
 * 設定費用所屬人（OWN）在 orgName 的職稱與簽核流程主檔，觸發費用所屬人部門變更。
 * @param {{orgName:string, title:string, queryName?:string, master?:Object|null}} o
 */
const run = async ({ orgName, title, queryName = orgName, master = masterOf(FULL), owner = 'OWN', eventType = ORG_EVENT, manual = false }) => {
  env.apiCalls.length = 0;
  env.alerts.length = 0;
  env.shown = {};
  env.master = master ? { [queryName]: master } : {};
  env.orgs = { [owner]: [{ organization: { code: orgName, name: orgName, primary: true }, title: { name: title } }] };
  env.live = makeLive({ orgName, owner });
  if (manual) env.live[F.MANUAL_FLOW].value = [C.OPTIONS.MANUAL_FLOW.ON]; // 複製了手動設定的單
  await fire(eventType);
  await settle();
};
const filledSlots = () => SLOTS.filter((f) => env.live[f].value.length > 0);
const approvalCall = () => env.apiCalls.find((c) => c.params.app === C.APPS.APPROVAL_FLOW);

let passed = 0;
const check = async (label, fn) => {
  await fn();
  passed += 1;
  process.stdout.write(`  ok - ${label}\n`);
};

const NAME = '航空貨物部-台北營業課';
const CREATE = 'app.record.create.show';
const manualOn = () => env.live[F.MANUAL_FLOW].value.length > 0;

(async () => {
  console.log('signing_exempt_manual.test.cjs');
  const origLog = console.log;
  console.log = () => {};
  console.error = () => {};

  await check('一般申請人新增：不切手動，照簽核流程主檔排人', async () => {
    env.groups = {};
    await run({ orgName: NAME, title: '一般', eventType: CREATE });
    assert.strictEqual(manualOn(), false);
    assert.deepStrictEqual(filledSlots(), SLOTS);
    assert.ok(env.apiCalls.some((c) => c.url === '/v1/user/groups.json' && c.params.code === 'APPLICANT'));
  });

  await check('排除群組的申請人新增：不自動勾手動設定簽核流程，照簽核流程主檔排人（要用再自己勾）', async () => {
    env.groups = { APPLICANT: ['費用歸屬不限部門'] };
    loadInto(null, '費用歸屬部門限制.js', { install: false }).COST_SCOPE._reset(); // 模擬重新開頁（同一申請人的群組結果會快取）
    const enterCalls = [];
    deps.set('MANUAL_SIGNERS', { signersOf: () => [null, null, null], enter: (r, opts) => enterCalls.push(opts), leave: () => {} });
    await run({ orgName: NAME, title: '一般', eventType: CREATE });
    deps.reset('MANUAL_SIGNERS');
    assert.strictEqual(manualOn(), false);
    assert.deepStrictEqual(enterCalls, []);
    assert.deepStrictEqual(filledSlots(), SLOTS);
    assert.ok(approvalCall(), '照簽核流程主檔排人');
  });

  await check('排除群組的申請人複製手動設定的單：維持手動、不排人、不提示', async () => {
    env.groups = { APPLICANT: ['費用歸屬不限部門'] };
    loadInto(null, '費用歸屬部門限制.js', { install: false }).COST_SCOPE._reset();
    const leaveCalls = [];
    deps.set('MANUAL_SIGNERS', { signersOf: () => [null, null, null], enter: () => {}, leave: (r) => leaveCalls.push(r) });
    await run({ orgName: NAME, title: '一般', eventType: CREATE, manual: true });
    deps.reset('MANUAL_SIGNERS');
    assert.strictEqual(manualOn(), true);
    assert.deepStrictEqual(leaveCalls, []);
    assert.strictEqual(approvalCall(), undefined, '手動模式不排人');
    assert.deepStrictEqual(env.alerts, []);
  });

  await check('不在群組的申請人複製手動設定的單：取消勾選、清掉手動簽核人、提示，改回照簽核流程主檔排人', async () => {
    env.groups = {};
    loadInto(null, '費用歸屬部門限制.js', { install: false }).COST_SCOPE._reset();
    const leaveCalls = [];
    deps.set('MANUAL_SIGNERS', { signersOf: () => [null, null, null], enter: () => {}, leave: (r) => leaveCalls.push(r) });
    await run({ orgName: NAME, title: '一般', eventType: CREATE, manual: true });
    deps.reset('MANUAL_SIGNERS');
    assert.strictEqual(manualOn(), false);
    assert.strictEqual(leaveCalls.length, 1, '手動簽核人交給 leave 清掉');
    assert.ok(env.alerts.some((m) => m.includes('已改回系統自動排簽核人員')));
    assert.deepStrictEqual(filledSlots(), SLOTS);
    assert.ok(approvalCall());
  });

  await check('手動模式下改費用所屬人部門：不重排、不清掉自選的簽核人員', async () => {
    env.groups = {};
    env.apiCalls.length = 0;
    env.master = { [NAME]: masterOf(FULL) };
    env.orgs = { OWN: [{ organization: { code: 'ORG', name: NAME, primary: true }, title: { name: '一般' } }] };
    env.live = makeLive({ orgName: NAME });
    env.live[F.MANUAL_FLOW].value = [C.OPTIONS.MANUAL_FLOW.ON];
    env.live['單位部長_支店長'].value = [U('SELF_PICK')];
    await fire(ORG_EVENT);
    await settle();
    assert.deepStrictEqual(env.live['單位部長_支店長'].value.map((u) => u.code), ['SELF_PICK']);
    assert.strictEqual(approvalCall(), undefined);
  });

  await check('排人的 API 回來前使用者才勾手動：不蓋掉', async () => {
    env.groups = {};
    env.apiCalls.length = 0;
    env.master = { [NAME]: masterOf(FULL) };
    env.orgs = { OWN: [{ organization: { code: 'ORG', name: NAME, primary: true }, title: { name: '一般' } }] };
    env.live = makeLive({ orgName: NAME });
    await fire(ORG_EVENT); // 先送出查詢（職稱 → 簽核流程主檔）
    env.live[F.MANUAL_FLOW].value = [C.OPTIONS.MANUAL_FLOW.ON]; // 查詢回來前勾了手動
    await settle();
    assert.ok(approvalCall(), '查詢確實送出了，是寫回前的檢查擋下');
    assert.deepStrictEqual(filledSlots(), []);
  });

  console.log = origLog;
  console.log(`\n${passed} assertions passed.`);
})().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
