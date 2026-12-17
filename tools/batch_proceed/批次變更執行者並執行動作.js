/*
 * 批次：把執行者換成登入使用者 → 執行指定動作（一次性工具，不打包、不上傳）
 *
 * 用法：用「App 管理者」帳號打開請款單的列表頁 → F12 → Console → 貼上整份 → Enter。
 *   1. 輸入記錄範圍「起-迄」（記錄 ID，例 120-185）；留空＝用目前列表的篩選條件
 *   2. 輸入目前狀態（只處理停在這個狀態的單）
 *   3. 輸入要執行的動作名稱（流程管理的按鈕名稱）
 *   4. 確認筆數後開始：逐筆換執行者 → 每 100 筆一批執行動作（整批失敗就改逐筆，找出失敗的單）
 *
 * 注意：
 * - 換執行者的 API 需要 App 管理權限；登入者本身也要符合該動作的條件（例如欄位條件）。
 * - 執行者是「換成」登入者（不保留原執行者）；動作執行完會依下一個狀態的設定重新指派，不影響後續流程。
 * - 結果印在 Console（console.table）。
 */
(async () => {
  const STATUS_FIELD = '狀態'; // 狀態欄位代碼
  const DEFAULT_STATUS = '費用所屬人確認中';
  const DEFAULT_ACTION = '提交單位部長確認';
  const CHUNK = 100;

  const app = kintone.app.getId();
  if (!app) { alert('請在請款單的列表頁執行'); return; }
  const login = kintone.getLoginUser().code;
  const api = (path, method, body) => kintone.api(kintone.api.url(path, true), method, body);
  const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const errMsg = (e) => e?.message || JSON.stringify(e?.errors || e);

  // ---- 1. 輸入條件 ----
  const range = prompt('記錄 ID 範圍「起-迄」（例 120-185）；留空＝用目前列表的篩選條件', '');
  if (range === null) return;
  let cond;
  if (range.trim()) {
    const m = range.trim().match(/^(\d+)\s*[-~～]\s*(\d+)$/);
    if (!m) { alert('範圍格式要「起-迄」，例 120-185'); return; }
    const [from, to] = [Number(m[1]), Number(m[2])].sort((a, b) => a - b);
    cond = `$id >= ${from} and $id <= ${to}`;
  } else {
    cond = kintone.app.getQueryCondition() || '';
  }
  const status = prompt('目前狀態（只處理停在這個狀態的單）', DEFAULT_STATUS);
  if (!status) return;
  const action = prompt('要執行的動作名稱', DEFAULT_ACTION);
  if (!action) return;

  // ---- 2. 讀取記錄 ----
  const where = [cond && `(${cond})`, `${STATUS_FIELD} in (${q(status)})`].filter(Boolean).join(' and ');
  const records = [];
  for (let offset = 0; ; offset += 500) {
    const res = await api('/k/v1/records', 'GET', {
      app, query: `${where} order by $id asc limit 500 offset ${offset}`, fields: ['$id'],
    });
    records.push(...res.records);
    if (res.records.length < 500) break;
  }
  const ids = records.map((r) => r.$id.value);
  if (!ids.length) { alert(`沒有符合的單\n條件：${where}`); return; }
  if (!confirm(`共 ${ids.length} 筆（ID ${ids[0]}～${ids[ids.length - 1]}）\n` +
    `狀態：${status}\n執行者 → ${login}\n動作：${action}\n\n確定執行？`)) return;

  const failures = [];
  // ---- 3. 逐筆換執行者 ----
  const joined = [];
  for (const [i, id] of ids.entries()) {
    try {
      await api('/k/v1/record/assignees', 'PUT', { app, id, assignees: [login] });
      joined.push(id);
    } catch (e) {
      failures.push({ id, step: '換執行者', message: errMsg(e) });
    }
    console.log(`換執行者 ${i + 1}/${ids.length}`);
  }

  // ---- 4. 執行動作（100 筆一批；整批失敗改逐筆）----
  let done = 0;
  for (let i = 0; i < joined.length; i += CHUNK) {
    const part = joined.slice(i, i + CHUNK);
    try {
      await api('/k/v1/records/status', 'PUT', { app, records: part.map((id) => ({ id, action })) });
      done += part.length;
    } catch {
      for (const id of part) {
        try {
          await api('/k/v1/record/status', 'PUT', { app, id, action });
          done += 1;
        } catch (e) {
          failures.push({ id, step: '執行動作', message: errMsg(e) });
        }
      }
    }
    console.log(`執行動作 ${Math.min(i + CHUNK, joined.length)}/${joined.length}`);
  }

  // ---- 5. 結果 ----
  console.log(`完成：${done}/${ids.length} 筆已執行「${action}」`);
  if (failures.length) console.table(failures);
  alert(`完成：${done}/${ids.length} 筆已執行「${action}」` +
    (failures.length ? `\n失敗 ${failures.length} 筆，明細見 Console` : ''));
})();
