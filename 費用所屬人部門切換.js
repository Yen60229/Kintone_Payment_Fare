import { ORG_PICKER, SIGNING_CHAIN } from './signing_personnel_manager.js';

// 桌面版／手機版共用的 kintone 入口（見 payment_request_config.js 的 PR_KT）
const KT = window.PR_KT;

// =============================================================================
// 更換費用所屬人部門（2026-11-30）
//
//   部長等主管可能同時是多個部門的主管；費用所屬人部門鎖住、只依費用所屬人帶入，
//   所以在空白欄位 SPACES.CHANGE_DEP 放「更換費用所屬人部門」按鈕：
//     點了 → 查費用所屬人的所屬單位 → 視窗列出全部（目前的部門標「（目前）」）→ 選了就換，
//     換完跑和改費用所屬人帶入部門相同的後續（公司名稱、簽核人員、會計單位；ORG_PICKER.applyOwnerOrg）。
//   只在新增畫面、可編輯狀態與駁回狀態（和簽核人員重算同一套判斷 SIGNING_CHAIN.isEditableStatus），
//   且費用所屬人有兩個以上所屬單位時顯示；改費用所屬人會重新判斷。
//   所屬單位每人只查一次，存在本模組（重新整理頁面才重查）；按鈕處理中停用，避免連點。
// =============================================================================

const C = window.PR_CONFIG;
const F = C.FIELDS;

const notify = (icon, title, text) => {
  if (typeof Swal !== 'undefined') Swal.fire({ icon, title, text, width: 'auto', confirmButtonText: '好' });
  else alert(text ? `${title}\n${text}` : title);
};

/** 人員代碼 → 所屬單位的查詢結果（存 Promise，同時多處要用也只查一次；失敗不留，下次重查） */
const orgCache = new Map();
const orgsOf = (userCode) => {
  if (!orgCache.has(userCode)) {
    orgCache.set(
      userCode,
      ORG_PICKER.fetchUserOrgs(userCode).catch((err) => {
        orgCache.delete(userCode);
        throw err;
      }),
    );
  }
  return orgCache.get(userCode);
};

/** 按鈕點下：選部門並套用 */
const changeOwnerOrg = async () => {
  const record = KT.record().get().record;
  const owner = record[F.EXPENSE_OWNER]?.value?.[0];
  if (!owner?.code) return;
  const orgs = await orgsOf(owner.code);
  if (orgs.length < 2) return;
  const current = record[F.EXPENSE_OWNER_ORG]?.value?.[0];
  const picked = await ORG_PICKER.pickOrg(orgs, owner.name || owner.code, {
    heading: `目前所屬部門：${current?.name || '（未選）'}\n請選擇 ${owner.name || owner.code} 這張請款的所屬部門：`,
    hint: '更換後，簽核人員與會計單位會依新部門重新安排。',
    keepable: true,
    currentCode: current?.code || '',
  });
  if (!picked || picked.organization.code === current?.code) return;
  await ORG_PICKER.applyOwnerOrg({ code: picked.organization.code, name: picked.organization.name });
};

/**
 * 存檔被部門相關檢查擋下時的提示（payment_request_submit 接在錯誤訊息後面）。
 * 費用所屬人有多個所屬單位、畫面上又有按鈕（可編輯狀態）才回「※ …」一行，其餘回空字串；查詢失敗不影響原本的錯誤。
 */
const switchHint = async (record) => {
  const owner = record[F.EXPENSE_OWNER]?.value?.[0];
  if (!owner?.code || !SIGNING_CHAIN.isEditableStatus(record[F.STATUS_FIELD]?.value)) return '';
  try {
    const orgs = await orgsOf(owner.code);
    if (orgs.length < 2) return '';
  } catch (err) {
    console.warn('[更換費用所屬人部門] 查所屬單位失敗，不顯示切換提示:', err);
    return '';
  }
  const current = record[F.EXPENSE_OWNER_ORG]?.value?.[0]?.name || '（未選）';
  return `※ ${owner.name || owner.code} 有多個所屬部門，目前是「${current}」。若這張請款屬於其他部門，**請按表單上的「更換費用所屬人部門」按鈕**切換後再儲存`;
};

export const OWNER_ORG_SWITCH = Object.freeze({ switchHint });

const createButton = () => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pr-change-dep__btn';
  btn.textContent = '更換費用所屬人部門';
  btn.addEventListener('click', () => {
    if (btn.disabled) return;
    btn.disabled = true;
    changeOwnerOrg()
      .catch((err) => {
        console.error('[更換費用所屬人部門] 失敗:', err);
        notify('error', '更換費用所屬人部門失敗', '請稍後再試，或聯絡系統管理員。');
      })
      .finally(() => {
        btn.disabled = false;
      });
  });
  return btn;
};

// 開畫面時的狀態（change 事件沿用）；連續改費用所屬人時只讓最後一次的結果決定按鈕
let shownStatus;
let renderSeq = 0;

/** 依費用所屬人決定空白欄位要不要放按鈕：可編輯狀態且有兩個以上所屬單位才放 */
const refreshButton = async (record) => {
  const seq = ++renderSeq;
  const space = KT.record().getSpaceElement?.(C.SPACES.CHANGE_DEP);
  if (!space) return;
  space.replaceChildren();
  const owner = record?.[F.EXPENSE_OWNER]?.value?.[0];
  if (!owner?.code || !SIGNING_CHAIN.isEditableStatus(shownStatus)) return;
  try {
    const orgs = await orgsOf(owner.code);
    if (seq === renderSeq && orgs.length >= 2) space.replaceChildren(createButton());
  } catch (err) {
    console.warn('[更換費用所屬人部門] 查所屬單位失敗，不顯示按鈕:', err);
  }
};

/** create／edit.show */
const renderButton = (event) => {
  shownStatus = event.record?.[F.STATUS_FIELD]?.value;
  refreshButton(event.record);
  return event;
};

export { changeOwnerOrg, renderButton };

/** 入口檔 import '…?install' 時呼叫：註冊事件（載入時只定義函式） */
export const install = () => {
  KT.on(['app.record.create.show', 'app.record.edit.show'], renderButton);
  KT.on([`app.record.create.change.${F.EXPENSE_OWNER}`, `app.record.edit.change.${F.EXPENSE_OWNER}`], (event) => {
    refreshButton(event.record);
    return event;
  });
};
