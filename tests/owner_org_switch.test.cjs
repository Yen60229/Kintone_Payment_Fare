'use strict';

// 測試：費用所屬人部門切換.js（空白欄位 Change_Dep 的「更換所屬部門」按鈕）
//   create／edit.show 放按鈕（只在新增、可編輯、駁回狀態）；點了查費用所屬人的單位 → 視窗標出目前部門 → 選了就換，
//   換完公司名稱、簽核人員、會計單位照改費用所屬人帶部門的既有邏輯重跑（ORG_PICKER.applyOwnerOrg）。
// 單獨執行：node tests/owner_org_switch.test.cjs

const assert = require('assert');
const { createEnv, createRunner, readOrgPicker } = require('./lib/pr_env.cjs');

const { check, done } = createRunner('owner_org_switch.test.cjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const flush = async () => {
  for (let i = 0; i < 10; i++) await wait(0);
};
const plain = (v) => JSON.parse(JSON.stringify(v));
const org = (code, name) => ({ organization: { code, name }, title: { name: '部長' } });
const ORG_A = org('A', '物流部');
const ORG_B = org('B', '業務部');

const setup = ({ orgs = {}, pick } = {}) => {
  const calls = [];
  const dialogs = [];
  const env = createEnv({
    loginCode: 'someone',
    swalAnswer: { isConfirmed: true },
    api: (url, method, params) => {
      calls.push({ url, params });
      if (url === '/v1/user/organizations.json') return Promise.resolve({ organizationTitles: orgs[params.code] || [] });
      return Promise.resolve({ records: [] });
    },
  });
  env.onBodyAppend = (el) => {
    if (el.className !== 'pr-org-picker-overlay') return;
    dialogs.push(el);
    const view = readOrgPicker(el);
    if (pick === 'cancel') view.cancel.click();
    else if (typeof pick === 'number') view.options[pick].click();
  };
  env.load('payment_request_config.js');
  env.load('signing_personnel_manager.js');
  const before = env.handlers.length;
  const mod = env.load('費用所屬人部門切換.js');
  const mine = env.handlers.slice(before);
  const C = env.window.PR_CONFIG;
  const F = C.FIELDS;
  const record = ({ owner = 'u1', dept = [{ code: 'A', name: '物流部' }], status } = {}) => {
    const r = {
      [F.EXPENSE_OWNER]: { value: owner ? [{ code: owner, name: '王部長' }] : [] },
      [F.EXPENSE_OWNER_ORG]: { value: dept },
      [F.STATUS_FIELD]: { value: status },
      [F.ACCOUNTING_UNIT]: { value: [] },
      部門主管簽核人數: { value: '' },
      部門次長簽核人數: { value: '' },
    };
    env.currentRecord = plain(r);
    return r;
  };
  const show = (type, r) => mine.filter((h) => h.types.includes(type)).forEach((h) => h.handler({ type, record: r }));
  const button = () => env.spaces[C.SPACES.CHANGE_DEP].children[0];
  return { env, calls, dialogs, mine, mod, C, F, record, show, button };
};

check('事件註冊：create.show、edit.show；空白欄位 ID 是 Change_Dep', () => {
  const { mine, C } = setup();
  assert.deepStrictEqual(mine.flatMap((h) => h.types).sort(), ['app.record.create.show', 'app.record.edit.show']);
  assert.strictEqual(C.SPACES.CHANGE_DEP, 'Change_Dep');
});

check('新增、可編輯、駁回狀態放按鈕；其他狀態不放', () => {
  const { show, record, env, C, button } = setup();
  show('app.record.create.show', record());
  assert.strictEqual(button().textContent, '更換所屬部門');
  assert.strictEqual(button().className, 'pr-change-dep__btn');
  show('app.record.edit.show', record({ status: C.DIRECTOR_UPLINE.EDITABLE_STATUSES[0] }));
  assert.strictEqual(env.spaces[C.SPACES.CHANGE_DEP].children.length, 1);
  show('app.record.edit.show', record({ status: `主管${C.DIRECTOR_UPLINE.REJECT_SUFFIX}` }));
  assert.strictEqual(env.spaces[C.SPACES.CHANGE_DEP].children.length, 1);
  show('app.record.edit.show', record({ status: '會計審核中' }));
  assert.strictEqual(env.spaces[C.SPACES.CHANGE_DEP].children.length, 0);
});

check('多個單位：視窗標出目前部門、可取消；選另一個 → 部門換掉並保持鎖住', async () => {
  const { show, record, dialogs, env, F, button } = setup({ orgs: { u1: [ORG_A, ORG_B] }, pick: 1 });
  show('app.record.create.show', record());
  button().click();
  await flush();
  assert.strictEqual(dialogs.length, 1);
  const view = readOrgPicker(dialogs[0]);
  assert.ok(view.title.includes('目前所屬部門：物流部'), view.title);
  assert.deepStrictEqual(view.labels, ['物流部（目前）', '業務部']);
  assert.ok(view.options[0].className.includes('is-current'));
  assert.ok(view.cancel, '可以取消');
  assert.deepStrictEqual(plain(env.currentRecord[F.EXPENSE_OWNER_ORG].value), [{ code: 'B', name: '業務部' }]);
  assert.strictEqual(env.currentRecord[F.EXPENSE_OWNER_ORG].disabled, true);
});

check('換部門後跑既有邏輯：查新部門的會計對應與費用所屬人職稱', async () => {
  const { show, record, calls, env, button } = setup({ orgs: { u1: [ORG_A, ORG_B] }, pick: 1 });
  show('app.record.create.show', record());
  button().click();
  await flush();
  assert.deepStrictEqual(env.logs.error.filter((m) => m.includes('更換所屬部門')), []);
  const appIds = calls.map((c) => c.params?.app).filter(Boolean);
  assert.ok(appIds.includes(env.window.PR_CONFIG.APPS.ACCOUNTING_MAP), '重帶會計單位');
  assert.ok(calls.filter((c) => c.url === '/v1/user/organizations.json').length >= 2, '重排簽核人員會再查職稱');
});

check('有設優先組織也能換：按鈕不看優先組織，選非優先的部門照樣寫入', async () => {
  const { show, record, env, F, button } = setup({ orgs: { u1: [ORG_A, ORG_B] }, pick: 1 });
  env.context.kintone.user = { getOrganizations: async () => [{ organization: { id: '1', code: 'A', primary: true } }] };
  show('app.record.create.show', record());
  button().click();
  await flush();
  assert.deepStrictEqual(plain(env.currentRecord[F.EXPENSE_OWNER_ORG].value), [{ code: 'B', name: '業務部' }]);
});

check('選目前的部門或按取消 → 不寫回', async () => {
  for (const pick of [0, 'cancel']) {
    const { show, record, env, button } = setup({ orgs: { u1: [ORG_A, ORG_B] }, pick });
    show('app.record.create.show', record());
    button().click();
    await flush();
    assert.strictEqual(env.setCalls.length, 0, String(pick));
  }
});

check('只有一個單位 → 提示不用更換；沒選費用所屬人 → 提示先選', async () => {
  const one = setup({ orgs: { u1: [ORG_A] } });
  one.show('app.record.create.show', one.record());
  one.button().click();
  await flush();
  assert.strictEqual(one.dialogs.length, 0);
  assert.strictEqual(one.env.swalCalls[0].title, '只有一個所屬單位');

  const none = setup();
  none.show('app.record.create.show', none.record({ owner: null }));
  none.button().click();
  await flush();
  assert.strictEqual(none.env.swalCalls[0].title, '請先選擇費用所屬人');
  assert.strictEqual(none.calls.length, 0);
});

check('存檔提示：多個單位＋可編輯狀態才有；單一單位、不可編輯、沒選費用所屬人 → 空字串', async () => {
  const multi = setup({ orgs: { u1: [ORG_A, ORG_B] } });
  const { switchHint } = multi.mod.OWNER_ORG_SWITCH;
  const hint = await switchHint(multi.record());
  assert.ok(hint.startsWith('※ ') && hint.includes('王部長') && hint.includes('「物流部」') && hint.includes('「更換所屬部門」'), hint);
  assert.strictEqual(await switchHint(multi.record({ status: '會計審核中' })), '');
  assert.strictEqual(await switchHint(multi.record({ owner: null })), '');
  const one = setup({ orgs: { u1: [ORG_A] } });
  assert.strictEqual(await one.mod.OWNER_ORG_SWITCH.switchHint(one.record()), '');
});

done();
