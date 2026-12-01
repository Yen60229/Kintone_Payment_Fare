import { ORG_PICKER, SIGNING_CHAIN } from './signing_personnel_manager.js';

// 桌面版／手機版共用的 kintone 入口（見 payment_request_config.js 的 PR_KT）
const KT = window.PR_KT;

// =============================================================================
// 更換費用所屬人部門（2026-11-30）
//
//   部長等主管可能同時是多個部門的主管；費用所屬人部門鎖住、只依費用所屬人帶入，
//   所以在空白欄位 SPACES.CHANGE_DEP 放「更換所屬部門」按鈕：
//     點了 → 查費用所屬人的所屬單位 → 視窗列出全部（目前的部門標「（目前）」）→ 選了就換，
//     換完跑和改費用所屬人帶入部門相同的後續（公司名稱、簽核人員、會計單位；ORG_PICKER.applyOwnerOrg）。
//   只在新增畫面、可編輯狀態與駁回狀態顯示（和簽核人員重算同一套判斷 SIGNING_CHAIN.isEditableStatus）。
//   只有一個所屬單位 → 提示不用更換。
// =============================================================================

const C = window.PR_CONFIG;
const F = C.FIELDS;

const notify = (icon, title, text) => {
  if (typeof Swal !== 'undefined') Swal.fire({ icon, title, text, width: 'auto', confirmButtonText: '好' });
  else alert(text ? `${title}\n${text}` : title);
};

/** 按鈕點下：選部門並套用 */
const changeOwnerOrg = async () => {
  const record = KT.record().get().record;
  const owner = record[F.EXPENSE_OWNER]?.value?.[0];
  if (!owner?.code) {
    notify('info', '請先選擇費用所屬人', '所屬部門依費用所屬人的所屬單位選擇。');
    return;
  }
  const orgs = await ORG_PICKER.fetchUserOrgs(owner.code);
  if (orgs.length === 0) {
    ORG_PICKER.warnNoOrg('費用所屬人');
    return;
  }
  const current = record[F.EXPENSE_OWNER_ORG]?.value?.[0];
  if (orgs.length === 1) {
    notify('info', '只有一個所屬單位', `${owner.name || owner.code} 只屬於「${orgs[0].organization.name}」，不用更換。`);
    return;
  }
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
    const orgs = await ORG_PICKER.fetchUserOrgs(owner.code);
    if (orgs.length < 2) return '';
  } catch (err) {
    console.warn('[更換所屬部門] 查所屬單位失敗，不顯示切換提示:', err);
    return '';
  }
  const current = record[F.EXPENSE_OWNER_ORG]?.value?.[0]?.name || '（未選）';
  return `※ ${owner.name || owner.code} 有多個所屬部門，目前是「${current}」。若這張請款屬於其他部門，**請按表單上的「更換所屬部門」按鈕**切換後再儲存`;
};

export const OWNER_ORG_SWITCH = Object.freeze({ switchHint });

/** create／edit.show：在空白欄位放按鈕 */
const renderButton = (event) => {
  const space = KT.record().getSpaceElement?.(C.SPACES.CHANGE_DEP);
  if (!space) return event;
  space.replaceChildren();
  if (!SIGNING_CHAIN.isEditableStatus(event.record?.[F.STATUS_FIELD]?.value)) return event;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pr-change-dep__btn';
  btn.textContent = '更換所屬部門';
  btn.addEventListener('click', () => {
    changeOwnerOrg().catch((err) => {
      console.error('[更換所屬部門] 失敗:', err);
      notify('error', '更換所屬部門失敗', '請稍後再試，或聯絡系統管理員。');
    });
  });
  space.appendChild(btn);
  return event;
};

export { changeOwnerOrg, renderButton };

/** 入口檔 import '…?install' 時呼叫：註冊事件（載入時只定義函式） */
export const install = () => {
  KT.on(['app.record.create.show', 'app.record.edit.show'], renderButton);
};
