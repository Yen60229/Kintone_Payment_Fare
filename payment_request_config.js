(() => {
  'use strict';

  // =============================================================================
  // 交通費請款單 共用設定檔 —— 單一事實來源（測試區／正式區的差異只在 ENV_SETTINGS，執行時自動判斷）
  //
  // 【載入順序】此檔必須排在 kintone「JavaScript 自訂」清單的「最上面」，
  //   其餘檔案才能透過 window.PR_CONFIG 取用。
  // =============================================================================

  // ── 桌面版／手機版共用的 kintone 入口（window.PR_KT）────────────────────────
  //   手機版打包（src/mobile.js）在載入本檔前先設 window.PR_BUILD_TARGET = 'mobile'；桌面版不設。
  //   模組一律寫桌面版的事件名稱，API 走 PR_KT：
  //     PR_KT.on('app.record.create.show', fn) → 手機版改註冊 'mobile.app.record.create.show'；
  //       處理程式拿到的 event.type 仍是去掉「mobile.」的名稱，模組裡比對 event.type 不用分兩套。
  //       手機版沒有的事件（列印、列表直接編輯／刪除）略過不註冊。
  //     PR_KT.record()／PR_KT.app() → 手機版是 kintone.mobile.app.record／kintone.mobile.app。
  //   呼叫當下才取 kintone 物件（測試替身換掉 kintone 也照樣生效）。
  const IS_MOBILE = window.PR_BUILD_TARGET === 'mobile';
  const MOBILE_UNSUPPORTED_EVENT = /^app\.record\.(print\.show|index\.edit\.|index\.delete\.)/;

  /** 手機版：處理程式執行期間把 event.type 換成桌面版名稱，結束（含 Promise 結束）後換回來 */
  const withDesktopType = (handler) => (event) => {
    const mobileType = event.type;
    const restore = () => {
      event.type = mobileType;
    };
    event.type = String(mobileType).replace(/^mobile\./, '');
    let result;
    try {
      result = handler(event);
    } catch (err) {
      restore();
      throw err;
    }
    if (result && typeof result.then === 'function') {
      return result.then(
        (value) => {
          restore();
          return value;
        },
        (err) => {
          restore();
          throw err;
        },
      );
    }
    restore();
    return result;
  };

  const PR_KT = Object.freeze({
    IS_MOBILE,
    /** 註冊事件（寫桌面版名稱）；桌面版原封不動交給 kintone.events.on */
    on: (types, handler) => {
      const list = [].concat(types);
      if (!IS_MOBILE) return kintone.events.on(types, handler);
      const mobileTypes = list.filter((t) => !MOBILE_UNSUPPORTED_EVENT.test(t)).map((t) => `mobile.${t}`);
      if (mobileTypes.length === 0) return undefined;
      return kintone.events.on(mobileTypes, withDesktopType(handler));
    },
    /** kintone.app.record（手機版 kintone.mobile.app.record） */
    record: () => (IS_MOBILE ? kintone.mobile.app.record : kintone.app.record),
    /** kintone.app（手機版 kintone.mobile.app） */
    app: () => (IS_MOBILE ? kintone.mobile.app : kintone.app),
    /**
     * 非同步查詢回來後要 record().get()／set() 時用：fn 先「同步」執行一次；
     * 若別的模組的處理程式還在跑（例如 show 事件在等主檔），kintone 會丟
     * 「cannot call kintone.app.record.get() in handler」，就每 100ms 重跑 fn，最多等 timeoutMs。
     * fn 要在呼叫 get() 之前沒有副作用（重跑才安全）。
     * @param {Function} [fn] 預設＝回傳 record().get()
     * @returns {Promise<*>} fn 的回傳值
     */
    whenIdle: (fn = () => (IS_MOBILE ? kintone.mobile.app.record : kintone.app.record).get(), timeoutMs = 15000) => {
      const deadline = Date.now() + timeoutMs;
      return new Promise((resolve, reject) => {
        const attempt = () => {
          try {
            resolve(fn());
          } catch (err) {
            if (/in handler|processing a handler/.test(String(err?.message)) && Date.now() < deadline) setTimeout(attempt, 100);
            else reject(err);
          }
        };
        attempt();
      });
    },
    /**
     * 分頁讀出符合條件的全部記錄：用「$id > 上一頁最後一筆」往下翻，不用 cursor。
     * cursor 的好處是能一次取完超過 1 萬筆（offset 上限 10,000）且可自訂排序，適合匯出、批次；
     * 但整個 kintone 網域（全公司、所有 App）同時最多只能開 10 個，用完會報「已達可建立游標的上限」。
     * 這裡每次開畫面／存檔都會讀，月底大家同時開單會建不起來、連帶擋住存檔，所以改用 $id 翻頁
     * （不佔額度；代價是只能照 $id 排序，資料量也不到需要 cursor 的程度）。
     * @param {{ app: number, fields?: string[], query?: string, pageSize?: number, maxPages?: number }} p
     *   query 只放條件，不要加 order by／limit；fields 會自動補 $id（翻頁要用）
     * @returns {Promise<Object[]>}
     */
    fetchAllRecords: async ({ app, fields, query = '', pageSize = 500, maxPages = 100 }) => {
      const url = kintone.api.url('/k/v1/records', true);
      const params = { app };
      if (fields) params.fields = [...new Set(['$id', ...fields])];
      const records = [];
      let lastId = 0;
      for (let page = 0; page < maxPages; page++) {
        const cond = query ? `(${query}) and $id > ${lastId}` : `$id > ${lastId}`;
        // eslint-disable-next-line no-await-in-loop
        const resp = await kintone.api(url, 'GET', { ...params, query: `${cond} order by $id asc limit ${pageSize}` });
        const list = resp.records || [];
        records.push(...list);
        if (list.length < pageSize) return records;
        lastId = list[list.length - 1].$id.value;
      }
      throw new Error(`App ${app} 符合條件的記錄超過 ${pageSize * maxPages} 筆，沒有讀完`);
    },
  });
  window.PR_KT = PR_KT;

  // ── 共用 log（window.PR_LOG）──────────────────────────────────────────────
  //   debug／info：只有除錯開關打開才印；warn／error：一律印。
  //   開關（擇一，載入頁面時讀一次，改完要重新整理）：
  //     Console 輸入 localStorage['pr-debug'] = '1'（關掉：localStorage.removeItem('pr-debug')）
  //     或網址加 ?pr-debug=1
  //   模組裡不要直接寫 console.log（tests/logger.test.cjs 會擋），改用 PR_LOG.debug／info。
  const readDebugSwitch = () => {
    try {
      if (window.localStorage?.getItem('pr-debug') === '1') return true;
    } catch (_) {
      // 無痕模式或封鎖網站資料時 localStorage 會丟錯，當作沒開
    }
    try {
      return /[?&]pr-debug=1(?:&|#|$)/.test(String(window.location?.search || ''));
    } catch (_) {
      return false;
    }
  };
  const DEBUG_ON = readDebugSwitch();
  const noop = () => {};
  window.PR_LOG = Object.freeze({
    enabled: DEBUG_ON,
    debug: DEBUG_ON ? (...args) => console.log('[PR]', ...args) : noop,
    info: DEBUG_ON ? (...args) => console.log('[PR]', ...args) : noop,
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args),
  });

  // ── 同一次存檔的錯誤訊息匯總（window.PR_SAVE_ERRORS）──────────────────────
  //   比 payment_request_submit 早跑的存檔檢查（帳號權限設定的必填）把訊息放這裡，
  //   payment_request_submit 在同一個 SweetAlert 視窗一起顯示，避免兩個視窗互相蓋掉。
  let pendingSaveErrors = [];
  window.PR_SAVE_ERRORS = Object.freeze({
    /** 加入要顯示的錯誤訊息（格式同 payment_request_submit：可分行，▸ 開頭＝項目、※ 開頭＝提示） */
    add: (messages) => {
      pendingSaveErrors.push(...[].concat(messages).filter(Boolean));
    },
    /** 取出並清空 */
    take: () => {
      const out = pendingSaveErrors;
      pendingSaveErrors = [];
      return out;
    },
  });

  // ── 測試區／正式區設定（執行時依目前 App ID 自動判斷）──────────────────────────
  //   【只有這裡的值會因環境不同】，其他常數兩區共用；兩區的鍵必須完全一致（config.test 會檢查）。
  //   判斷：目前 App ID ＝ 某環境的 APPS.TRAFFIC_PAYMENT（請款單）、APPS.TRAFFIC_RULE_MASTER
  //     （規則主檔，存檔檢查在那裡跑）或 APPS.EMPLOYEE_ACCOUNT（員工匯款帳號主檔，匯入／存檔 trim 在那裡跑）→ 用那個環境。
  //   都對不到 → 用 test（維持現況），Console 警告一次。要強制指定可在本檔前設 window.PR_ENV = 'test' | 'prod'。
  //   正式區和測試區共用同一批主檔、管理員與群組：prod 照抄 test，只有 TRAFFIC_PAYMENT（請款單本身）不同。
  //     哪一項之後要分開，就在 prod 裡覆寫那一項。null 永遠對不到 App ID；選到的環境若還有 null，本檔直接報錯。
  //   主檔共用 → 在規則主檔／員工匯款帳號主檔執行時兩區都對得到，取先列的 test（TRAFFIC_PAYMENT＝測試區請款單）；
  //     規則主檔檢查例外：固定讀 prod 的 TRAFFIC_PAYMENT（正式區請款單）下拉選項；兩區請款單的子表格選項要保持一致。
  //   DIRECTOR_UPLINE_RULES 與請款單（請購_庶務_轉請款單）的 DIRECTOR_UPLINE 相同，改一邊要同步另一邊。
  const ENV_SETTINGS = (() => {
    const test = Object.freeze({
      APPS: Object.freeze({
        COST_CENTER: 661, // 費用歸屬代碼（CostCenter）
        ACCOUNTING_MAP: 433, // 申請單位 → 會計單位／承辦人 對應
        APPROVAL_FLOW: 139, // 簽核流程主檔
        SAP_MAPPING: 751, // 交通費轉出欄位對應（另建，不和請款單共用 SAP 對應 App；欄位為交通費套表 A～Q）
        PDF_FONT: 488, // PDF 產生用字型
        PERMISSION: 673, // 帳號權限設定（欄位顯隱／可編輯／必填規則）
        HOLIDAY_CALENDAR: 620, // 行事曆（國定假日、週末、補行上班日），預計付款日用
        TRAFFIC_RULE_MASTER: 752, // 交通費明細規則主檔（交通工具／憑證種類的規則；讀不到就退回 TRAFFIC_RULES）
        // 交通費請款單的固定 App ID：判斷環境用，以及【在規則主檔執行的檢查程式】用（交通費明細規則主檔檢查.js；
        //   在規則主檔裡 getId() 拿到的是規則主檔自己的 ID）。請款單自己的程式一律用 APPS.PAYMENT。
        TRAFFIC_PAYMENT: 749,
        // 員工匯款帳號主檔（SYS-01-6_NXAS-G員工帳號）：受款人選人視窗從這裡查；查不到＝尚未建立匯款帳號，可在視窗內新增
        //   （新增後由該 App 的 kintone 記錄通知告知承辦人建立匯款資料）
        EMPLOYEE_ACCOUNT: 754,
      }),
      ADMIN_USERS: Object.freeze(['24136', '24136T', '24145', '24145T']),
      SUPER_ADMIN: '24136', // 唯一開發者本人；比 ADMIN_USERS 更窄的權限（僅限「JS 自定義設定」按鈕），刻意不與四人白名單混用
      DIRECTOR_UPLINE_RULES: Object.freeze(
        [
          { org: '台中營業部', title: '部長', group: 'BH_部長' },
          { org: '營業戰略部', title: '部長', group: 'HQ_部長' },
          { org: '航空貨物部', title: '部長', group: 'BH_FF_部長' },
          { org: '海運貨物部', title: '部長', group: 'BH_FF_部長' },
          { org: '汽車貨運部', title: '部長', group: 'BH_LT_部長' },
          { org: '安全品質推動部', title: '部長', group: 'HQ_部長' },
          { org: '事業本部', title: '部長', group: 'HQ_部長' },
          { org: '事業本部', title: '顧問', group: 'BH_部長' },
          { org: '總務部', title: '部長', group: 'HQ_ACC_課長' },
          { org: '物流運輸事業部', title: '部長', group: 'BH_部長' },
        ].map((r) => Object.freeze(r)),
      ),
      // 會計單位代號 → kintone 會計群組代碼（ACCOUNTING.MAP）
      ACCOUNTING_MAP: Object.freeze({ TPE: 'ACC_TPE', TPE海運: 'ACC_TPE海運', CKS: 'ACC_CKS', KHH: 'ACC_KHH', TEPZ: 'ACC_TEPZ', NEXT: 'ACC_NEXT' }),
    });
    // 正式區：主檔、名單、群組都和 test 共用，只有請款單 App 不同
    const prod = Object.freeze({
      ...test,
      APPS: Object.freeze({
        ...test.APPS,
        TRAFFIC_PAYMENT: 758,
      }),
    });
    return Object.freeze({ test, prod });
  })();

  const CURRENT_APP_ID = PR_KT.app().getId();

  /** 目前環境名稱（'test'／'prod'）：window.PR_ENV 強制指定 > App ID 對到 > 退回 test */
  const ENV = (() => {
    const forced = window.PR_ENV;
    if (forced !== undefined && forced !== null && forced !== '') {
      if (!ENV_SETTINGS[forced]) throw new Error(`交通費請款單設定：window.PR_ENV＝「${forced}」不是 ${Object.keys(ENV_SETTINGS).join('／')}`);
      return forced;
    }
    const appId = Number(CURRENT_APP_ID);
    const matched = Object.keys(ENV_SETTINGS).find((name) => {
      const apps = ENV_SETTINGS[name].APPS;
      return [apps.TRAFFIC_PAYMENT, apps.TRAFFIC_RULE_MASTER, apps.EMPLOYEE_ACCOUNT].some((id) => id !== null && id === appId);
    });
    if (matched) return matched;
    if (typeof console !== 'undefined') console.warn(`交通費請款單設定：App ${CURRENT_APP_ID} 不在任何環境的對照裡，先用測試區（test）設定`);
    return 'test';
  })();

  /** 列出某環境還沒填（null／undefined）的設定路徑 */
  const missingEnvKeys = (node, path) => {
    if (node === null || node === undefined) return [path];
    if (typeof node !== 'object') return [];
    return Object.keys(node).flatMap((key) => missingEnvKeys(node[key], `${path}.${key}`));
  };
  {
    const missing = missingEnvKeys(ENV_SETTINGS[ENV], ENV);
    if (missing.length) throw new Error(`交通費請款單設定：${ENV} 環境還有未填的值：${missing.join('、')}`);
  }
  const ENV_CFG = ENV_SETTINGS[ENV];

  // ── App ID 對照 ─────────────────────────────────────────────────────────────
  //   各 App ID 見上方 ENV_SETTINGS（依環境）；PAYMENT 一律動態取得。
  const APPS = Object.freeze({
    PAYMENT: CURRENT_APP_ID, // 本 App（交通費請款單），動態取得
    ...ENV_CFG.APPS,
  });

  // ── 會計單位（kintone 群組）───────────────────────────────────────────────
  //   會計單位一律依費用所屬人部門查會計對應主檔（APPS.ACCOUNTING_MAP）帶入；
  //   這裡列出全部會計群組，給流程管理檢查（process_management）比對用。群組代碼依環境，見 ENV_SETTINGS 的 ACCOUNTING_MAP。
  const ACCOUNTING = Object.freeze({
    MAP: ENV_CFG.ACCOUNTING_MAP,
    // 會計單位代碼 → 中文名（和流程狀態「單位會計處理中(○○)」括號內一字不差；手動簽核人設定的簽核路線用，和請購庶務一致）
    LABELS: Object.freeze({ ACC_TPE: '台北', ACC_TPE海運: '台北海運', ACC_CKS: '桃園&新竹', ACC_TEPZ: '台中', ACC_NEXT: '物流', ACC_KHH: '高雄' }),
  });

  // ── 預計付款日 ─────────────────────────────────────────────────────────────
  //   會計需要 LEAD_WORKDAYS 個工作日作業，之後的第一個付款日（每月 PAY_DAYS 與月底）付款，付款日遇假日往後順延。
  //   起算日＝請款日期（不含當天）。工作日依行事曆 App（APPS.HOLIDAY_CALENDAR）：
  //   有記錄就看「是否假日」（是＝放假、否＝補行上班），沒有記錄的日子才看星期（週六日放假）。
  //   存檔時由程式寫入、使用者不可改。
  const EXPECTED_PAY_DATE = Object.freeze({
    LEAD_WORKDAYS: 5,
    PAY_DAYS: Object.freeze([10, 20]), // 另加每月月底
    // 一次向行事曆查多少天（付款日最晚約落在起算日後 5 個工作日＋一個付款週期＋連假，60 天綽綽有餘）
    LOOKAHEAD_DAYS: 60,
    NOTE: '員工代墊款項支付日期為每月10、20、月底，遇假日順延',
  });

  // ── 對照主檔欄位代碼（別的 App 的欄位，與本表單 FIELDS 分開）─────────────
  const REF_FIELDS = Object.freeze({
    COST_CENTER: Object.freeze({
      CODE: 'CostCenter',
      NAME: '中文名稱',
      IN_USE: '使用狀況', // 值 '使用中'；query 篩選用
      // ORGANIZATION_SELECT（單選），值一律為「部」層級。掛帳單位限部內（COST_SCOPE）靠它判斷代碼屬於哪個部門
      DEPT: '所屬部門',
      // GROUP_SELECT：這個代碼／部門的部長群組（舊的「依費用歸屬帶部長」用，2026-11-16 起程式不再讀）
      DIRECTOR_GROUP: '部門部長',
      // CHECK_BOX：同一代碼有好幾筆時，哪一筆是主要管理部門（值 MAIN_DEPT_ON）；2026-11-16 起程式不再讀
      MAIN_DEPT: '主要管理部門',
      MAIN_DEPT_ON: '是',
      BUSINESS_AREA: 'BusinessArea', // SINGLE_LINE_TEXT：Cost Center 對應的 Business Area（交通費轉出 J 欄）
    }),
    // 員工匯款帳號主檔（APPS.EMPLOYEE_ACCOUNT）：一筆＝一位員工；受款人文字＝「員工編號 中文姓名」
    EMPLOYEE_ACCOUNT: Object.freeze({
      CODE: 'five_digit_num', // SINGLE_LINE_TEXT（必填、唯一）：5 碼員工編號
      NAME: 'chinese_name', // SINGLE_LINE_TEXT（必填）：中文姓名
      BP_CODE: 'bp_code', // SINGLE_LINE_TEXT（唯一）：標籤 BP_CODE
      BANK_DETAIL_ID: 'BANK_DETAIL_ID', // SINGLE_LINE_TEXT
      // 流程管理（2026-12-03）：初始狀態 →「發送建立通知」→ 待設定帳號（承辦人的未處理）→「建立完畢」→ 完成。
      //   初始狀態有 BP_CODE 時也能直接「建立完畢」；待設定帳號要 BP_CODE、BANK_DETAIL_ID 都有值才能「建立完畢」。
      STATUS_PENDING: '待設定帳號',
      STATUS_DONE: '完成',
      ACTION_NOTIFY: '發送建立通知',
      ACTION_DONE: '建立完畢',
    }),
    // 交通費明細規則主檔（APPS.TRAFFIC_RULE_MASTER）：一筆記錄＝一個交通工具或一個憑證種類。
    //   名稱要和 749 子表格下拉選項一字不差；只讀「使用中」。讀不到或資料不合法時退回 TRAFFIC_RULES。
    TRAFFIC_RULE_MASTER: Object.freeze({
      TYPE: '類型', // RADIO_BUTTON
      TYPE_VEHICLE: '交通工具',
      TYPE_RECEIPT: '憑證種類',
      NAME: '名稱', // SINGLE_LINE_TEXT（唯一）
      IN_USE: '使用狀況', // DROP_DOWN；query 篩選用
      IN_USE_VALUE: '使用中',
      ALLOWED_RECEIPTS: '可選憑證種類', // CHECK_BOX（交通工具用）；全不勾＝不限制
      FIXED_SELLER_TAX_ID: '固定賣方統編', // 交通工具用；有填＝自動帶入並鎖住
      FIXED_FORMAT: '固定格式', // 交通工具用；有填固定賣方統編才可填
      VEHICLE_FLAGS: '交通工具規則', // CHECK_BOX
      FLAG_PAPER_RECEIPT: '需紙本憑證', // 有搭乘 → 是否有紙本憑證選「是」
      FLAG_REASON_REQUIRED: '理由必填', // 有搭乘 → 理由必填
      FLAG_FEE: '可填手續費', // 有搭乘的列才可填手續費；其他交通工具清空並鎖住
      RECEIPT_FLAGS: '憑證種類規則', // CHECK_BOX
      FLAG_TAX: '要算稅',
      FLAG_INVOICE_NO: '開放發票號碼',
      // CHECK_BOX（憑證種類用）：選這個憑證種類時，勾選的欄位清空並鎖住；改成別的種類只解回權限狀態
      //   稅額清空與稅額寫0 只能擇一，且優先於「要算稅」
      LOCK_COLS: '鎖住欄位',
      LOCK_SELLER_TAX_ID: '賣方統編清空',
      LOCK_FORMAT: '格式清空',
      LOCK_TAX_EMPTY: '稅額清空',
      LOCK_TAX_ZERO: '稅額寫0',
    }),
    // 簽核流程主檔（APPS.APPROVAL_FLOW）：一般單位用「簽核所屬單位」（組織欄位，存組織代碼）查，
    //   改組織名稱不用改程式；依職稱改查的合併流程（特殊簽核流程，例如「物流部次長級」）才用「簽核流程名稱」查。
    APPROVAL_FLOW: Object.freeze({
      FLOW_NAME: '簽核流程名稱',
      ORG: '簽核所屬單位', // ORGANIZATION_SELECT
      IN_USE: '使用狀況',
      IN_USE_VALUE: '使用中',
    }),
    ACCOUNTING_MAP: Object.freeze({
      APPLY_UNIT: '申請單位', // 查詢鍵
      ACCOUNTING_UNIT: '請款會計單位',
      ACCOUNTING_STAFF: '請款會計人員',
      PERMISSION_USER: '權限開放人員',
    }),
    // 行事曆（APPS.HOLIDAY_CALENDAR）：只記「不是一般平日」的日子——週末、國定假日、補假（是）與補行上班日（否）；
    //   一般平日沒有記錄。每週一定有週末記錄，所以超過 7 天沒有任何記錄＝那段還沒建檔。
    HOLIDAY_CALENDAR: Object.freeze({
      DATE: 'date',
      IS_HOLIDAY: 'isHoliday', // 文字欄，值 '是'／'否'
      HOLIDAY_VALUE: '是',
      WORKDAY_VALUE: '否', // 補行上班日
    }),
  });

  // ── 其他共用常數 ───────────────────────────────────────────────────────────
  const ADMIN_USERS = ENV_CFG.ADMIN_USERS; // 名單見 ENV_SETTINGS（依環境）
  const SUPER_ADMIN = ENV_CFG.SUPER_ADMIN; // 比 ADMIN_USERS 更窄（僅限「JS 自定義設定」按鈕），刻意不與白名單混用
  const SEP = ' / '; // 發票號碼記錄的分隔字元
  const VOID_FIELD = '表單作廢'; // 欄位代碼（與 STATUS.VOID 字串相同但語意不同，見下）

  // ── 空白欄位 ID（kintone getSpaceElement 用）單一事實來源 ───────────────────
  const SPACES = Object.freeze({
    NOTI_1: 'Space_Noti_1',
    NOTI_2: 'Space_Noti_2',
    NOTI_3: 'Space_Noti_3',
    APPLY_BUTTON: 'apply_button', // 「同申請人」受款人按鈕
    EXPECTED_PAY_DATE_NOTE: 'Space_Expected_Pay_Date', // 預計付款日旁的說明文字
    MANUAL_SIGNERS: 'Space_Manual_Signers', // 簽核流程群組裡的「設定簽核人」按鈕（手動簽核人設定）
    PDF_BUTTON: 'Purchase_button', // 詳細頁「下載此筆交通費請款單PDF」按鈕（檔案批次）
    CHANGE_DEP: 'Change_Dep', // 「更換費用所屬人部門」按鈕（費用所屬人部門切換）
  });

  // ── 欄位代碼註冊表：邏輯名 → kintone 欄位代碼（單一事實來源）───────────────
  //   主表欄位平鋪；子表格用 { CODE, COLS } 巢狀。改欄位代碼時只改此處。
  const FIELDS = Object.freeze({
    APPLICANT: '申請人', // USER_SELECT；填單的人，預設登入者
    APPLICANT_ORG: '申請人部門', // ORGANIZATION_SELECT；標籤「申請部門」
    EXPENSE_OWNER: '費用所屬人', // USER_SELECT；簽核人員依此人排
    EXPENSE_OWNER_ORG: '費用所屬人部門', // ORGANIZATION_SELECT；簽核流程、會計單位、公司名稱依此部門
    // DROP_DOWN（需要／不需要）；程式寫入、畫面鎖住。流程管理：需要 → 草稿先送「費用所屬人確認中」（見 OWNER_CONFIRM）
    OWNER_CONFIRM: '費用所屬人確認',
    PAYMENT_DATE: '請款日期',
    PAY_METHOD: '付款方式',
    PAYEE: '受款人',
    COMPANY_NAME: '公司名稱',
    ACCOUNTING_UNIT: '會計單位',
    ACCOUNTING_STAFF: '會計單位承辦人',
    INVOICE_AGG: '發票號碼記錄',
    VOUCHER_NO: '傳票編號', // 標籤「申請單號（Application Number）」
    VOUCHER_DATE: '傳票日期', // 標籤「過帳日期（Posting Date）」
    ATTACHMENT: '附件',
    PAPER_RECEIPT: '是否有紙本憑證',
    // RADIO_BUTTON；是否有紙本憑證＝否 → 程式寫「不適用」（舊代碼「…單據正本」，rev 1869 已改）
    PAPER_RECEIVED: '會計課承辦註記是否收到單據紙本',
    REASON: '理由', // 主表 MULTI_LINE_TEXT；標籤「理由（計程車）」
    RECORD_NO: '交通費請款單號', // RECORD_NUMBER；批次下載／PDF 產生時用來標示記錄
    TOTAL_AMOUNT: '總金額', // CALC；＝交通費請款單.金額 合計＋手續費 合計（交通費轉出 Excel 的 {總金額}）
    TOTAL_TAX: '總稅額', // CALC；＝交通費請款單.稅額 合計（交通費轉出 Excel 的 {總稅額}；為 0 就不轉出稅額列）
    DEV_ONLY_DATA: '帶入的資料_開發人員用', // 僅 ADMIN_USERS 可見的除錯用群組欄位
    SIGN_FLOW_GROUP: '簽核流程', // 簽核流程群組欄位
    MANUAL_FLOW: '手動設定簽核流程',
    PERMISSION_STAFF: '權限開放人員',
    EXPECTED_PAY_DATE: '預計付款日', // DATE；存檔時依請款日期與行事曆計算（EXPECTED_PAY_DATE）
    STATUS_FIELD: '狀態', // 流程狀態欄位代碼（與 STATUS.* 的「狀態值」不同）
    // 【刻意不收】表單作廢：既有 VOID_FIELD 已是該欄位代碼的單一事實來源

    TRAFFIC_TABLE: Object.freeze({
      CODE: '交通費請款單',
      COLS: Object.freeze({
        DATE: '憑證日期',
        VEHICLE: '交通工具',
        VISIT_CUSTOMER: '拜訪客戶',
        ROUTE: '起訖點',
        AMOUNT: '金額',
        FEE: '手續費', // NUMBER；高鐵 ibon 手續費，金額只填票價，稅額只看金額
        EXPENSE: '費用歸屬',
        RECEIPT_TYPE: '憑證種類',
        INVOICE_NO: '發票號碼', // 標籤「發票號碼／高鐵票號」
        SELLER_TAX_ID: '賣方統編',
        FORMAT: '格式',
        TAX: '稅額',
      }),
    }),
    SIGN_TABLE: Object.freeze({
      CODE: '簽核記錄',
      COLS: Object.freeze({
        DATETIME: '日期與時間',
        ACTION: '動作',
        SIGNER: '簽核人員',
      }),
    }),
  });

  // ── 交通費明細子表格的版面（詳細頁／列印頁的欄寬用，payment_request_main 的 layoutTrafficTable）────
  //   來源：kintone MCP 讀 749 表單 rev 1887（form_snapshots/749_rev1887_traffic_table.json，測試會比對）。
  //   COLUMNS 依畫面上的欄位順序；label＝表頭文字（用來找出畫面上是哪一欄），type／unit 決定顯示文字怎麼算。
  //   表單改了子表格欄位（順序、標籤、型別）→ 用 MCP 重讀、更新快照與這裡。
  const TRAFFIC_TABLE_LAYOUT = Object.freeze({
    COLUMNS: Object.freeze(
      [
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.DATE,
          label: '憑證日期',
          type: 'DATE',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.VEHICLE,
          label: '交通工具',
          type: 'DROP_DOWN',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.RECEIPT_TYPE,
          label: '憑證種類',
          type: 'DROP_DOWN',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.ROUTE,
          label: '起訖點',
          type: 'SINGLE_LINE_TEXT',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.VISIT_CUSTOMER,
          label: '拜訪客戶（目的）',
          type: 'SINGLE_LINE_TEXT',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.AMOUNT,
          label: '金額（含稅）',
          type: 'NUMBER',
          unit: '元',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.FEE,
          label: '手續費',
          type: 'NUMBER',
          unit: '元',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.EXPENSE,
          label: '費用歸屬',
          type: 'SINGLE_LINE_TEXT',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.INVOICE_NO,
          label: '發票號碼／高鐵票號',
          type: 'SINGLE_LINE_TEXT',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.SELLER_TAX_ID,
          label: '賣方統編',
          type: 'SINGLE_LINE_TEXT',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.FORMAT,
          label: '格式',
          type: 'SINGLE_LINE_TEXT',
        },
        {
          code: FIELDS.TRAFFIC_TABLE.COLS.TAX,
          label: '稅額',
          type: 'NUMBER',
          unit: '元',
        },
      ].map(Object.freeze),
    ),
    // 欄寬＝文字單位數（中文 2、英數 1）× PX_PER_UNIT ＋ PADDING_PX，限制在 MIN～MAX；表頭文字也算進去
    WIDTH: Object.freeze({
      PX_PER_UNIT: 8,
      PADDING_PX: 32,
      MIN_PX: 64,
      MAX_PX: 320,
    }),
    // 表頭上的說明文件連結（表頭查詢連結.js）：key 是欄位代碼，text 要是該欄 label 裡的文字。
    //   一個表頭可放多個連結，依 label 裡出現的順序排；網址換了改這裡，重新打包上傳。
    HEADER_LINKS: Object.freeze({
      [FIELDS.TRAFFIC_TABLE.COLS.INVOICE_NO]: Object.freeze([
        Object.freeze({
          text: '發票號碼',
          url: 'https://nipponexpressgroup.sharepoint.com/:b:/r/sites/EAR-NXTW-Bulletin/Shared%20Documents/Kintone%20%E7%B0%BD%E6%A0%B8%E7%B3%BB%E7%B5%B1%E7%9B%B8%E9%97%9C%E8%B3%87%E6%96%99/%E8%A1%A8%E5%96%AE%E6%93%8D%E4%BD%9C%E6%89%8B%E5%86%8A/ACC-%E7%B8%BD%E5%8B%99%E9%83%A8%E6%9C%83%E8%A8%88%E8%AA%B2/ACC-02-2_%E4%BA%A4%E9%80%9A%E8%B2%BB%E8%AB%8B%E6%AC%BE%E5%96%AE/%E7%99%BC%E7%A5%A8%E8%99%9F%E7%A2%BC_%E8%AA%AA%E6%98%8E.pdf?d=wa33a4304906f4aa1a7093cc94f0b339e&csf=1&web=1&e=nPlbYE',
          title: '點選查看 發票號碼說明',
        }),
        Object.freeze({
          text: '高鐵票號',
          url: 'https://nipponexpressgroup.sharepoint.com/:b:/r/sites/EAR-NXTW-Bulletin/Shared%20Documents/Kintone%20%E7%B0%BD%E6%A0%B8%E7%B3%BB%E7%B5%B1%E7%9B%B8%E9%97%9C%E8%B3%87%E6%96%99/%E8%A1%A8%E5%96%AE%E6%93%8D%E4%BD%9C%E6%89%8B%E5%86%8A/ACC-%E7%B8%BD%E5%8B%99%E9%83%A8%E6%9C%83%E8%A8%88%E8%AA%B2/ACC-02-2_%E4%BA%A4%E9%80%9A%E8%B2%BB%E8%AB%8B%E6%AC%BE%E5%96%AE/%E9%AB%98%E9%90%B5%E7%A5%A8%E8%99%9F_%E8%AA%AA%E6%98%8E.pdf?d=w99ebf9d9c09c467cb3e98758c573e9d3&csf=1&web=1&e=Ta78w5',
          title: '點選查看 高鐵票號說明',
        }),
      ]),
      [FIELDS.TRAFFIC_TABLE.COLS.SELLER_TAX_ID]: Object.freeze([
        Object.freeze({
          text: '賣方統編',
          url: 'https://nipponexpressgroup.sharepoint.com/:b:/r/sites/EAR-NXTW-Bulletin/Shared%20Documents/Kintone%20%E7%B0%BD%E6%A0%B8%E7%B3%BB%E7%B5%B1%E7%9B%B8%E9%97%9C%E8%B3%87%E6%96%99/%E8%A1%A8%E5%96%AE%E6%93%8D%E4%BD%9C%E6%89%8B%E5%86%8A/ACC-%E7%B8%BD%E5%8B%99%E9%83%A8%E6%9C%83%E8%A8%88%E8%AA%B2/ACC-02-2_%E4%BA%A4%E9%80%9A%E8%B2%BB%E8%AB%8B%E6%AC%BE%E5%96%AE/%E8%B3%A3%E6%96%B9%E7%99%BC%E7%A5%A8_%E7%B5%B1%E7%B7%A8%E8%AA%AA%E6%98%8E.pdf?d=w9b44a6de2f0e44c791c3d238c2b001ff&csf=1&web=1&e=mps4KF',
          title: '點選查看 發票 賣方統編說明',
        }),
      ]),
    }),
  });

  // ── 列表直接編輯（payment_request_main 的 index.edit.show）────────────────
  //   列表直接編輯不會跑新增／編輯畫面的程式（部門帶入、簽核排人、存檔驗證、稅額重算…），
  //   所以列表上一律鎖住，只留 EDITABLE 這幾欄；這幾欄能不能改再交給帳號權限設定 App 的規則決定。
  //   要開放其他欄位在列表直接改，先確認那個欄位沒有程式邏輯，再加進 EDITABLE。
  const INLINE_EDIT = Object.freeze({
    EDITABLE: Object.freeze([FIELDS.VOUCHER_NO, FIELDS.VOUCHER_DATE, VOID_FIELD]),
  });

  // ── 流程狀態字串註冊表（query 內拼字錯誤會「靜默查不到」，故一併收斂）──────
  //   注意：STATUS.VOID 是「流程狀態值」，VOID_FIELD 是「欄位代碼」，
  //   兩者字串相同（'表單作廢'）但語意不同，刻意分開兩個常數，不可互換使用。
  const STATUS = Object.freeze({
    VOID: '表單作廢',
    REIMBURSEMENT_FILL: '報銷人填單',
    APPLY_START: '草稿（未送出）',
    OWNER_CONFIRMING: '費用所屬人確認中',
  });

  // ── 流程動作名稱註冊表（kintone 流程管理「按鈕上的字」）──────────────────────
  //   注意：ACTIONS.* 是「動作名稱」，STATUS.* 是「狀態值」，兩者在 kintone 是不同東西——
  //   `/k/v1/record/status` API 吃的是動作名稱，不是目標狀態名稱。
  const ACTIONS = Object.freeze({
    VOID: '作廢',
    APPLY_START: '點擊流程開始',
  });

  // ── 批次填傳票／入帳完成（批次填傳票_入帳完成.js 用，2026-11-18 從請購庶務搬來）────────────
  //   FROM_STATUSES：流程管理裡「入帳完成」動作所在的七個單位會計狀態（要與後台一字不差，含半形括號與 &）。
  //   ASSIGNEE_FIELD：流程「作業者」欄位（STATUS_ASSIGNEE）代碼；只有目前作業者本人能執行動作。（2026-11-24）視窗改列所有看得到的單；不是執行者但在該單「會計單位」群組裡的人，執行前透過狀態驅動動作外掛（NXSdaApi）把自己加進執行者（改執行者需要 App 管理權限，外掛 token 要勾）。
  const BATCH_VOUCHER = Object.freeze({
    ACTION: '入帳完成', // 動作名稱（不是狀態值，見 ACTIONS 註解）
    TARGET_STATUS: '請款流程結束', // 執行動作後到達的狀態
    FROM_STATUSES: Object.freeze([
      '單位會計處理中(台北)',
      '單位會計處理中(台北海運)',
      '單位會計處理中(桃園&新竹)',
      '單位會計處理中(台中)',
      '單位會計處理中(物流)',
      '單位會計處理中(高雄)',
      '單位會計處理中',
    ]),
    ASSIGNEE_FIELD: '執行者',
    ACCOUNTING_UNIT_FIELD: FIELDS.ACCOUNTING_UNIT, // GROUP_SELECT：在這些群組裡的人才能把自己加進執行者
    ASSIGNEE_MAX: 100, // kintone 執行者上限
    CHUNK_SIZE: 100, // REST API 單次 PUT 上限
    PAGE_LIMIT: 500, // 查詢每頁筆數
  });

  // ── 建單後自動推進流程設定（流程自動推進.js 用）───────────────────
  //   【要改狀態／動作名稱改這裡】三個字串必須與 kintone 流程管理後台一字不差
  //   （含全形括號、底線、空白），任一不符：API 回 400、單子留在原狀態。
  const AUTO_ADVANCE = Object.freeze({
    ENABLED: true, // 總開關：設 false 即完全停用（事件仍註冊，但不打任何 API）
    FROM_STATUS: STATUS.REIMBURSEMENT_FILL, // ① 建單後的初始狀態（推進前）＝「報銷人填單」
    TO_STATUS: STATUS.APPLY_START, // ② 推進後應到達的狀態＝「草稿（未送出）」
    ACTION_NAME: ACTIONS.APPLY_START, // ③ 要執行的動作名稱（不是狀態，見 ACTIONS 註解）
    // 是否連同 assignee（作業者）一起送出。
    //   後台該動作的下一關若有「多位候選作業者」→ 必須送，否則 API 會要求指定作業者；
    //   若下一關是「自動指定／單一人選」→ 送了反而可能被判定為非法作業者而 400。
    SEND_ASSIGNEE: true,
    COMPENSATE_ON_DETAIL: true, // 建單後跳頁導致推進中斷時，於詳細頁自動補推一次
    CREATE_MAX_RETRIES: 2, // 建單當下的重試次數（頁面即將跳轉，不宜久候）
    COMPENSATE_MAX_RETRIES: 3, // 詳細頁補償的重試次數
    TIMEOUT_MS: 12000, // 單次 PUT 的逾時上限
    GUARD_PREFIX: 'pr_auto_advance_', // 防迴圈守衛的 sessionStorage key 前綴
  });

  // ── 欄位選項字串註冊表（Checkbox / Radio / Dropdown 選項值單一事實來源）──────
  const OPTIONS = Object.freeze({
    MANUAL_FLOW: Object.freeze({ ON: '手動設定簽核流程' }),
    // 主表「費用所屬人確認」
    OWNER_CONFIRM: Object.freeze({ NEED: '需要', NO_NEED: '不需要' }),
    // 子表格「交通工具」
    VEHICLE: Object.freeze({
      HSR: '高鐵',
      MRT_BUS: '捷運／公車',
      PARKING: '停車費',
      TRAIN: '火車',
      TAXI: '計程車',
      UBER: 'Uber',
      RENTAL: '汽機車短租',
    }),
    // 子表格「憑證種類」
    RECEIPT_TYPE: Object.freeze({ HSR_TICKET: '高鐵票', TICKET: '車票（高鐵外）', INVOICE: '發票', RECEIPT: '收據', NONE: '無' }),
    // 主表「是否有紙本憑證」
    PAPER_RECEIPT: Object.freeze({ YES: '是', NO: '否' }),
    // 主表「會計課承辦註記是否收到單據紙本」（kintone 預設值＝未收到）
    PAPER_RECEIVED: Object.freeze({ RECEIVED: '已收到', NOT_RECEIVED: '未收到', NOT_APPLICABLE: '不適用' }),
  });

  // ── 共用工具 ───────────────────────────────────────────────────────────────

  const isAdmin = (code) => ADMIN_USERS.includes(code || kintone.getLoginUser().code);

  // ── 交通費明細規則（交通費明細規則.js 用）────────────────────────
  //   規則的主要來源是 APPS.TRAFFIC_RULE_MASTER（REF_FIELDS.TRAFFIC_RULE_MASTER）；
  //   這份只在主檔讀不到（沒權限、逾時、API 失敗）或資料不合法時才用，內容要和主檔初始記錄等價（有測試比對）。
  //   TAX_RATE_PERCENT、REASON_LABEL_PREFIX 不放主檔，一律用這裡。
  const TRAFFIC_RULES = Object.freeze({
    // 讀主檔的等待上限（毫秒），超過就退回這份規則
    MASTER_TIMEOUT_MS: 5000,
    // 交通工具選高鐵 → 賣方統編、格式固定寫入
    HSR_SELLER_TAX_ID: '00000000',
    HSR_FORMAT: '22',
    // 金額含稅；稅額＝金額 ÷ (1＋稅率) × 稅率，四捨五入到個位數
    TAX_RATE_PERCENT: 5,
    // 這些憑證種類才算稅額；其他種類（含空白）稅額一律寫 0
    TAX_RECEIPT_TYPES: Object.freeze([OPTIONS.RECEIPT_TYPE.HSR_TICKET, OPTIONS.RECEIPT_TYPE.INVOICE]),
    // 這些憑證種類才開放填發票號碼（存檔時必填、不可重複）
    INVOICE_RECEIPT_TYPES: Object.freeze([OPTIONS.RECEIPT_TYPE.HSR_TICKET, OPTIONS.RECEIPT_TYPE.INVOICE]),
    // 憑證種類 → 清空並鎖住的欄位（值＝主檔「鎖住欄位」的選項；create/edit 的 show、變更事件、存檔前都套用）
    //   無：賣方統編、格式、稅額清空；收據：賣方統編、格式清空，稅額寫 0；車票：賣方統編清空。沒列＝不鎖
    LOCK_BY_RECEIPT: Object.freeze({
      [OPTIONS.RECEIPT_TYPE.NONE]: Object.freeze([
        REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_SELLER_TAX_ID,
        REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_FORMAT,
        REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_TAX_EMPTY,
      ]),
      [OPTIONS.RECEIPT_TYPE.RECEIPT]: Object.freeze([
        REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_SELLER_TAX_ID,
        REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_FORMAT,
        REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_TAX_ZERO,
      ]),
      [OPTIONS.RECEIPT_TYPE.TICKET]: Object.freeze([REF_FIELDS.TRAFFIC_RULE_MASTER.LOCK_SELLER_TAX_ID]),
    }),
    // 交通工具 → 可選的憑證種類（沒列在這裡的交通工具不限制）。憑證種類「無」只有捷運／公車能選。
    //   變更事件：選了不能用的組合就清空憑證種類；只有一種可選時自動帶入。存檔時再驗一次。
    //   桌面版：憑證種類的下拉選單只列出可選的項目（手機版選單是系統原生的，只靠變更事件清空）。
    RECEIPT_BY_VEHICLE: Object.freeze({
      [OPTIONS.VEHICLE.HSR]: Object.freeze([OPTIONS.RECEIPT_TYPE.HSR_TICKET]),
      [OPTIONS.VEHICLE.TRAIN]: Object.freeze([OPTIONS.RECEIPT_TYPE.TICKET, OPTIONS.RECEIPT_TYPE.RECEIPT]),
      [OPTIONS.VEHICLE.MRT_BUS]: Object.freeze([OPTIONS.RECEIPT_TYPE.TICKET, OPTIONS.RECEIPT_TYPE.RECEIPT, OPTIONS.RECEIPT_TYPE.NONE]),
      [OPTIONS.VEHICLE.TAXI]: Object.freeze([OPTIONS.RECEIPT_TYPE.INVOICE, OPTIONS.RECEIPT_TYPE.RECEIPT]),
      [OPTIONS.VEHICLE.UBER]: Object.freeze([OPTIONS.RECEIPT_TYPE.INVOICE, OPTIONS.RECEIPT_TYPE.RECEIPT]),
      [OPTIONS.VEHICLE.PARKING]: Object.freeze([OPTIONS.RECEIPT_TYPE.INVOICE, OPTIONS.RECEIPT_TYPE.RECEIPT]),
      [OPTIONS.VEHICLE.RENTAL]: Object.freeze([OPTIONS.RECEIPT_TYPE.INVOICE, OPTIONS.RECEIPT_TYPE.RECEIPT]),
    }),
    // 這些交通工具才可填「手續費」（現在是高鐵 ibon）；其他交通工具清空並鎖住。金額只填票價，稅額只看金額
    FEE_VEHICLES: Object.freeze([OPTIONS.VEHICLE.HSR]),
    // 有計程車時「理由」動態必填：畫面上找標籤文字以此開頭的欄位加紅色 *
    REASON_LABEL_PREFIX: '理由',
  });

  // ── 掛帳單位限部內（費用歸屬部門限制.js 用）──────────────────────
  //   費用歸屬代碼的「所屬部門」（REF_FIELDS.COST_CENTER.DEPT）必須是費用所屬人部門往上爬到的那個部。
  //   申請人在 EXEMPT_GROUP 群組內 → 不受限制，且新增時自動切成手動設定簽核流程（簽核人員自選）。
  const COST_SCOPE = Object.freeze({
    EXEMPT_GROUP: '費用歸屬不限部門', // kintone 群組（角色）；比對群組代碼或名稱
    ORG_TREE: Object.freeze({
      CACHE_KEY: 'pr749_org_parents_v1', // localStorage：組織代碼 → 上一層組織代碼
      CACHE_TTL_MS: 6 * 60 * 60 * 1000, // 6 小時過期重抓
      PAGE_SIZE: 100, // 組織 API 單次最多 100 筆
      MAX_PAGES: 20,
      MAX_DEPTH: 20, // 往上爬最多 20 層，防組織資料有迴圈
    }),
  });

  // ── 部長的上一階主管（部長上一階主管.js 用，2026-11-16 取代依費用歸屬帶部長）──────
  //   費用所屬人在「費用所屬人部門」的職稱＋該部門名稱對到 RULES 其中一筆 → 讀那個群組的成員（扣掉本人）放進 SLOT，
  //   其餘簽核格清空，部門主管簽核人數＝0人、部門次長簽核人數＝0人（流程管理：主管、次長都 0 人且部長格有人＝直接到部長確認）。
  //   對不到的人照原本簽核流程主檔（APPS.APPROVAL_FLOW）的排法。群組扣掉本人後沒人／查不到 → 擋存檔。
  //   只在新增、EDITABLE_STATUSES 與駁回狀態（REJECT_SUFFIX 結尾）重算；手動設定簽核流程、表單作廢不處理。
  //   對照表（RULES）依環境，寫在 ENV_SETTINGS 的 DIRECTOR_UPLINE_RULES；與請款單（請購_庶務_轉請款單）的 DIRECTOR_UPLINE 相同，改一邊要同步另一邊。
  const DIRECTOR_UPLINE = Object.freeze({
    SLOT: '單位部長_支店長',
    CLEAR_FIELDS: Object.freeze(['單位主管1', '單位主管2', '單位主管3', '單位次長', '單位次長1']),
    COUNT_FIELDS: Object.freeze({ MANAGER: '部門主管簽核人數', DEPUTY: '部門次長簽核人數' }),
    RULES: ENV_CFG.DIRECTOR_UPLINE_RULES,
    EDITABLE_STATUSES: Object.freeze([STATUS.REIMBURSEMENT_FILL, STATUS.APPLY_START]),
    REJECT_SUFFIX: '駁回',
    GROUP_PAGE_SIZE: 100, // /v1/group/users.json 一次最多 100 筆
    GROUP_MAX_PAGES: 20,
  });

  /** 部門名稱＋職稱 → 上一階主管群組代碼；對不到回 null */
  const directorUplineGroupOf = (orgName, title) =>
    DIRECTOR_UPLINE.RULES.find((r) => r.org === String(orgName ?? '').trim() && r.title === String(title ?? '').trim())?.group || null;

  // ── 公司卡支付／受款人明細（公司卡付款來源.js 用，從請款單的交際費搬來；員工選人視窗共用 PR_PAYEE）─────────────
  //   是否為公司卡支付＝是 → 選公司卡支付方式：
  //     全額支付 → 主表受款人＝TEXT.FULL_PAYEE，受款人明細不用填（清成一列空白）
  //     部分支付 → 主表受款人＝TEXT.PARTIAL_PAYEE，受款人明細逐列填付款來源／受款人／金額：
  //       至少一列公司信用卡、一列員工代墊；員工代墊只能一位（5 碼員工編號＋中文姓名）；公司信用卡列受款人＝TEXT.CARD_PAYEE；
  //       明細金額合計＝FIELDS.TOTAL_AMOUNT
  //   749 表單還沒有這幾個欄位時整支程式不動作。
  const CARD_PAY = Object.freeze({
    FLAG: '是否為公司卡支付', // CHECK_BOX（唯一選項 是；與請款單交際費相同）
    MODE: '公司卡支付方式', // CHECK_BOX（全額支付／部分支付，程式保留一個）
    TABLE: Object.freeze({
      CODE: '受款人明細',
      COLS: Object.freeze({ PAY_SOURCE: '付款來源_受款人明細', PAYEE: '受款人_受款人明細', AMOUNT: '金額_受款人明細' }),
    }),
    OPTIONS: Object.freeze({
      FLAG: Object.freeze({ YES: '是' }),
      MODE: Object.freeze({ FULL: '全額支付', PARTIAL: '部分支付' }),
      SOURCE: Object.freeze({ EMPLOYEE: '員工代墊', CARD: '公司信用卡' }),
    }),
    TEXT: Object.freeze({ CARD_PAYEE: '公司信用卡', PARTIAL_PAYEE: '公司卡部分支付', FULL_PAYEE: '公司卡全額支付' }),
  });

  // ── 手動簽核人（手動簽核人設定.js 用）────────────────────────────
  //   勾「手動設定簽核流程」→ 跳視窗由申請人指定 1～3 位簽核人，依 FIELDS 順序簽，簽完和自動單一樣依會計單位送「單位會計處理中(…)」；ACCOUNTING_FIELD 只給畫面路線顯示。
  //   手動模式不用原本的 6 格（單位主管1～單位部長_支店長）：人數歸 0人、欄位清空。
  //   只限 COST_SCOPE.EXEMPT_GROUP 群組的申請人；流程管理依 COUNT_FIELD 決定第 1 關之後送到哪。
  const MANUAL_SIGNERS = Object.freeze({
    FIELDS: Object.freeze(['手動簽核人1', '手動簽核人2', '手動簽核人3']),
    COUNT_FIELD: '手動簽核人數', // DROP_DOWN（1人／2人／3人）；程式依實際填的人數寫入，畫面不顯示
    ACCOUNTING_FIELD: '手動會計承辦人', // USER_SELECT：依會計對應主檔自動帶入（＝會計單位承辦人），視窗不能選；流程不用它，只給路線顯示
    COUNT_UNIT: '人',
    EDITABLE_STATUSES: Object.freeze([STATUS.REIMBURSEMENT_FILL, STATUS.APPLY_START]), // 另加駁回狀態（REJECT_SUFFIX 結尾）
    REJECT_SUFFIX: '駁回',
    RECENT_KEY: 'pr_manual_signers_recent', // localStorage：這台電腦最近選過的簽核人（只是方便，讀不到也沒關係）
    RECENT_MAX: 6,
    USER_PAGE_SIZE: 100, // /v1/users.json 一次最多 100 筆
  });

  // ── 費用所屬人確認（費用所屬人確認.js 用，2026-11-20）──────────────────────
  //   申請人≠費用所屬人，且費用所屬人不在 EXEMPT_GROUP 群組 → FIELDS.OWNER_CONFIRM＝需要，
  //   草稿送出時先到 STATUS.OWNER_CONFIRMING（作業者＝費用所屬人），確認後再照原本的主管流程走；其他情況＝不需要。
  //   只在新增、EDITABLE_STATUSES 與駁回狀態（REJECT_SUFFIX 結尾）重算；表單作廢不處理。
  //   查群組失敗 → 擋存檔（不能靜默略過確認）。
  const OWNER_CONFIRM = Object.freeze({
    EXEMPT_GROUP: '費用所屬人免確認', // kintone 群組（角色）；比對群組代碼或名稱
    EDITABLE_STATUSES: Object.freeze([STATUS.REIMBURSEMENT_FILL, STATUS.APPLY_START]),
    REJECT_SUFFIX: '駁回',
    // 停在費用所屬人確認中時鎖住（改了會讓已排好的流程對不上）
    LOCK_FIELDS: Object.freeze([FIELDS.APPLICANT, FIELDS.EXPENSE_OWNER, FIELDS.EXPENSE_OWNER_ORG]),
  });

  window.PR_CONFIG = Object.freeze({
    ENV, // 目前環境名稱（'test'／'prod'），除錯用
    ENV_SETTINGS,
    APPS,
    ACCOUNTING,
    EXPECTED_PAY_DATE,
    REF_FIELDS,
    ADMIN_USERS,
    SUPER_ADMIN,
    SEP,
    VOID_FIELD,
    SPACES,
    FIELDS,
    TRAFFIC_TABLE_LAYOUT,
    INLINE_EDIT,
    STATUS,
    ACTIONS,
    BATCH_VOUCHER,
    AUTO_ADVANCE,
    OPTIONS,
    TRAFFIC_RULES,
    COST_SCOPE,
    DIRECTOR_UPLINE,
    CARD_PAY,
    MANUAL_SIGNERS,
    OWNER_CONFIRM,
    directorUplineGroupOf,
    isAdmin,
  });
})();
