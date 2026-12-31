// ==UserScript==
// @name         Uzum Ревизор ПВЗ
// @namespace    https://dp.uzum.uz/
// @version      2.4.0
// @description  Ревизия склада ПВЗ Uzum Market v2.3: Obsidian Aurora дизайн (Dark/Light), скрытые Chat ID, экспорт/импорт настроек с токеном, названия и фото товаров в недостачах, авто-определение ПВЗ и ID точки, потоварная инвентаризация, приёмка, возвраты, пересорт, партнёрские заказы (SX/RX), поиск в WMS, история и Excel
// @author       Хожиев Сухроб
// @match        https://dp.uzum.uz/*
// @icon         https://dp.uzum.uz/favicon.ico
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  if (window.__uzumInvLoaded) return;
  window.__uzumInvLoaded = true;

  const VERSION = '2.4.0';
  const API = 'https://api-wms.uzum.uz/de/delivery-point';
  const API_V3 = 'https://api-wms.uzum.uz/de/v3/delivery-point';
  const API_SKU = 'https://api-wms.uzum.uz/or/sku/basic';
  const API_DELIVERED = 'https://api-wms.uzum.uz/de/v2/order/sku/search/delivered';
  const API_ACCEPTANCE = 'https://api-wms.uzum.uz/de/v2/order/sku/search/acceptance';
  const API_ALL_BASE = 'https://api-wms.uzum.uz/de/delivery-point/all-base';
  const ALLOWED_PATHS = new Set([
    '/ISSUANCE/ORDERS/DEFAULT',
    '/ISSUANCE/ORDERS/DELIVERED',
    '/ISSUANCE/ORDERS/CHECKING_BY_CUSTOMER',
    '/ISSUANCE/ORDERS/WAITING_RETURN',
    '/ISSUANCE/ORDERS/ISSUED'
  ]);
  const isAllowedPage = () => {
    const p = String(location.pathname || '').replace(/\/+$/, '').toUpperCase();
    return ALLOWED_PATHS.has(p);
  };
  const HISTORY_KEY = 'uzum_inventory_history';
  const SETTINGS_KEY = 'uzum_inventory_settings';
  const NO_CELL = 'БЕЗ_ЯЧЕЙКИ';
  const BTN_GAP = 14;
  const RING_R = 32;
  const RING_C = 2 * Math.PI * RING_R;
  const DELIVERED_PAGE = 500;
  const DELIVERED_TTL = 90 * 1000;
  const DPKEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
  const DP_IN_URL_RE = /[?&](?:deliveryPointKey|dpKey)=([A-Za-z0-9_-]{1,40})/;
  const DP_IN_TEXT_RE = /"(?:deliveryPointKey|dpKey)"\s*:\s*"?([A-Za-z0-9_-]{1,40})"?/g;
  const PVZ_RE = /(?<![\p{L}\p{N}])([A-Za-zА-Яа-яЁё]{2,8}-\d{1,4})(?![\p{L}\p{N}])/u;
  const PARTNER_RE = /^(SX|RX)(?![A-Z])/i;
  const PARTNER_FULL_RE = /^(SX|RX)\d{4,}[A-Z0-9-]*$/i;
  const jwtRegex = /eyJ[a-zA-Z0-9_-]{25,}\.eyJ[a-zA-Z0-9_-]{25,}\.[a-zA-Z0-9_-]{25,}/g;

  // Telegram: token sozlamalarda kiritiladi, chat ID lar qat'iy belgilangan
  const TG_BOT_PREFIX = '9289308469:';
  const TG_TOKEN_RE = /^9289308469:[A-Za-z0-9_-]{20,}$/;
  const TG_CHAT_RE = /^-?\d{3,}$/;
  const TG_CHAT_IDS = ['2120794630', '1719740611'];

  // ---------------------------------------------------------------- settings
  const SETTINGS_DEFAULTS = {
    sound: true,               // skaner ovozlari
    volume: 80,                // ovoz balandligi, 0-100
    tgToken: '',               // Telegram bot tokeni
    autoDownload: true,        // saqlashda Excel avtomatik yuklansin
    autoFocus: true,           // skaner maydonini avtomatik fokus
    idleMinutes: 2,            // tanaffus chegarasi (daqiqa)
    lang: 'auto',              // auto | ru | uz
    hotkeys: true,             // Ctrl+Z — oxirgi skanni bekor qilish
    autoLookup: true,          // ro'yxatda yo'q kodni WMS da qidirish
    showImages: true,          // tovar rasmini ko'rsatish
    loadShortageDetails: true, // kamomad tovarlar nomi va rasmini WMS dan yuklash
    theme: 'dark',             // dark | light
    animations: true,          // animatsiyalar
    fontSize: 'normal',        // normal | large
    compact: false,            // ixcham ko'rinish
    historyLimit: 100,         // arxivda saqlanadigan reviziyalar soni
    confirmReset: true         // yangi reviziya oldidan tasdiqlash
  };
  const SETTINGS_META = {
    sound: { type: 'bool' },
    volume: { type: 'num', min: 0, max: 100 },
    tgToken: { type: 'str' },
    autoDownload: { type: 'bool' },
    autoFocus: { type: 'bool' },
    idleMinutes: { type: 'num', min: 1, max: 10 },
    lang: { type: 'enum', values: ['auto', 'ru', 'uz'] },
    hotkeys: { type: 'bool' },
    autoLookup: { type: 'bool' },
    showImages: { type: 'bool' },
    loadShortageDetails: { type: 'bool' },
    theme: { type: 'enum', values: ['dark', 'light'] },
    animations: { type: 'bool' },
    fontSize: { type: 'enum', values: ['normal', 'large'] },
    compact: { type: 'bool' },
    historyLimit: { type: 'num', min: 20, max: 300 },
    confirmReset: { type: 'bool' }
  };

  let S = { ...SETTINGS_DEFAULTS };
  let LANG = 'ru';
  let LANG_PREF = 'auto';
  let lastLocaleAt = 0;
  let IDLE_LIMIT_MS = 2 * 60 * 1000;
  let settingsTab = 'all';
  let settingsQuery = '';
  let tgTokenVisible = false;
  let tgBotCheckState = null; // null | { ok, text }
  let reportFilterText = '';
  let reportFilterSection = 'all';

  function getSettings() {
    let saved = {};
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object') saved = parsed;
    } catch (e) {}
    const out = { ...SETTINGS_DEFAULTS };
    Object.keys(SETTINGS_DEFAULTS).forEach(k => {
      if (saved[k] !== undefined) out[k] = saved[k];
    });
    return out;
  }

  function setSetting(key, value) {
    const meta = SETTINGS_META[key];
    if (!meta) return;
    let v;
    if (meta.type === 'bool') v = !!value;
    else if (meta.type === 'str') v = String(value == null ? '' : value).trim();
    else if (meta.type === 'num') {
      const n = Number(value);
      v = Number.isFinite(n) ? Math.min(meta.max, Math.max(meta.min, Math.round(n))) : SETTINGS_DEFAULTS[key];
    } else {
      v = meta.values.includes(value) ? value : SETTINGS_DEFAULTS[key];
    }
    const all = getSettings();
    all[key] = v;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(all)); } catch (e) {}
    if (key === 'tgToken') tgBotCheckState = null;
    applySettings();
  }

  function applySettings() {
    S = getSettings();
    IDLE_LIMIT_MS = S.idleMinutes * 60 * 1000;
    LANG_PREF = S.lang;
    applyModalClasses();
  }

  function applyModalClasses() {
    const m = document.getElementById('uzum-inv-modal');
    if (m) {
      m.classList.toggle('uz-large', S.fontSize === 'large');
      m.classList.toggle('uz-compact', !!S.compact);
      m.classList.toggle('uz-light', S.theme === 'light');
      m.classList.toggle('uz-no-anim', !S.animations);
    }
    const b = document.getElementById('uzum-inv-btn');
    if (b) b.classList.toggle('uz-light', S.theme === 'light');
  }

  // ---------------------------------------------------------------- i18n: RU
  const I18N_RU = {
    appName: 'Ревизор ПВЗ',
    navNew: 'Новая ревизия',
    navUnl: 'Поиск товара',
    navHist: 'История ревизий',
    navSet: 'Настройки',
    close: 'Закрыть',
    stepParams: 'Подключение',
    stepScan: 'Сканирование',
    stepReport: 'Итоги',
    pvz: 'ПВЗ',
    sideDp: 'ID точки (dpKey)',
    setupTitle: 'Подключение ПВЗ',
    setupHint: 'ПВЗ и ID точки программа определяет сама. Проверьте статус и начните ревизию.',
    infoPvz: 'ПВЗ',
    infoDp: 'ID точки (dpKey)',
    infoOrders: 'К выдаче (на странице)',
    infoTg: 'Telegram-токен',
    tgOk: 'Задан ✓',
    tgBad: 'Неверный формат',
    tgMissing: 'Не задан',
    detectIdle: 'Определение ещё не запускалось.',
    detecting: 'Определяем ПВЗ и ID точки...',
    detectOk: 'ПВЗ и ID точки определены автоматически ✓',
    detectFail: 'Не удалось определить ПВЗ или ID точки',
    detectBtn: 'Проверить снова',
    adminContact: '⚠️ Данные ПВЗ не определены. Обратитесь к администратору.',
    pvzNotFound: 'Название ПВЗ не найдено на странице. Откройте точку в дашборде и обновите страницу (F5).',
    dpNotFound: 'ID точки (dpKey) не определён или не подтверждён WMS. Обновите страницу (F5).',
    loadBtn: 'Выгрузить остатки и начать',
    loadingBtn: 'Загрузка...',
    loadAuth: 'Авторизация в WMS...',
    loadList: k => `Выгрузка реестра заказов (dpKey: ${k})...`,
    loadCollected: n => `Собрано заказов к выдаче: ${n}...`,
    loadItems: (a, b) => `Загрузка состава товаров: ${a} из ${b}`,
    confirmFailed: n => `Не удалось загрузить состав ${n} заказов (для них план принят как 1 шт).\nПродолжить ревизию?`,
    errLoadCancelled: 'Загрузка отменена. Повторите попытку.',
    dpInvalid: id => `ID ${id} не подтверждён WMS. Обновите страницу (F5).`,
    dpMismatch: (page, api) => `На странице «К выдаче»: ${page}, а в WMS по этому ID: ${api}. Продолжить?`,
    errNoToken: 'Токен не найден. Обновите вкладку «Заказы» (F5) и повторите.',
    errNoAccess: s => `Нет доступа к WMS API (${s}). Обновите страницу (F5).`,
    errApi: s => `Ошибка WMS API (${s}).`,
    tgNeedToken: '⚠️ Введите Telegram bot токен в Настройках. Без токена ревизия не начинается.',
    tgBadToken: p => `⚠️ Неверный токен. Он должен начинаться с ${p}`,
    tgNeedChat: '⚠️ Не заданы Telegram ID чатов для отчёта.',
    tgBadChat: '⚠️ Неверный ID чата.',
    tgCheckFail: '⚠️ Токен не прошёл проверку в Telegram (getMe). Проверьте токен и интернет.',
    tgSentFail: (s, n) => `⚠️ Отчёт в Telegram отправлен не полностью: ${s} из ${n}. Отправьте Excel вручную.`,
    scanTitle: pvz => `Сканирование · ${pvz}`,
    scanSub: 'Сначала отсканируйте ячейку, затем товары на ней.',
    reportTitle: pvz => `Итоги ревизии · ${pvz}`,
    reportSub: 'Сводка по всем позициям, фото недостач и рекомендации.',
    unlTitle: 'Поиск товара',
    unlSub: 'Поиск товара по штрихкоду: есть ли он в WMS, в каких заказах и ячейках этого ПВЗ.',
    histTitle: 'Архив ревизий',
    histSub: 'Ревизии, сохранённые в этом браузере.',
    setTitle: 'Настройки',
    setSub: 'Изменения сохраняются автоматически.',
    statOrders: 'Заказов к выдаче',
    statPlan: 'Товаров по плану',
    statScanned: 'Отсканировано',
    barLabel: (f, tot) => `Найдено ${f} из ${tot} шт`,
    timerLabel: 'Рабочее время',
    cellActive: 'Активная ячейка',
    cellPlaceholder: 'Отсканируйте ячейку',
    lastBarcode: 'Последний код',
    scanPlaceholder: 'Сканируйте код или введите вручную и нажмите Enter',
    hintNeedCell: 'Сначала отсканируйте штрихкод ячейки',
    hintScanItems: 'Сканируйте товары на этой полке',
    undo: 'Отменить скан',
    restartBtn: 'Новая ревизия',
    restartConfirm: 'Текущая ревизия будет сброшена. Продолжить?',
    cellItems: 'Учтено в текущей ячейке',
    finish: 'Итоги ревизии',
    emptyCell: 'Ячейка пуста. Сканируйте заказы на этой полке.',
    colOrderBarcode: 'Заказ / Код',
    colQty: 'Кол-во',
    badgeAcc: 'ПРИЁМКА',
    badgeRet: 'ВОЗВРАТ',
    badgeForeign: 'ЧУЖОЙ',
    badgeWms: 'WMS',
    badgeBank: 'UZUM BANK',
    badgePartner: 'ПАРТНЁР',
    orderLabel: n => `Заказ №${n}`,
    pcs: n => `${n} шт`,
    cellWord: 'ячейка',
    cellPrefix: 'ячейка ',
    msgNeedCell: '⚠️ Сначала отсканируйте штрихкод ячейки (полки)!',
    msgAlreadyFull: pid => `ℹ️ Заказ №${pid} уже учтён полностью.`,
    msgAccepted: (pid, name) => `✓ Заказ №${pid} (${name}) принят.`,
    msgSearching: '🔍 Проверка статуса в WMS...',
    msgAcceptanceHint: '⚠️ В ПРИЁМКЕ. Оставить в ячейке! Завершить приёмку в WMS.',
    msgAcceptanceDup: 'ℹ️ Эта позиция приёмки уже учтена.',
    msgReturnHint: '🔴 ВОЗВРАТ / ОТМЕНЁН! Срочно убрать с полки и отправить на склад.',
    msgReturnDup: 'ℹ️ Эта позиция возврата уже учтена.',
    msgForeignHint: '⛔ Чужой товар или посылка. Не числится на этом ПВЗ — отложить в возврат!',
    msgForeignKnown: 'ℹ️ Товар есть в WMS, но у этого ПВЗ нет выданного заказа с ним. Отмечен как чужой.',
    msgWmsMatched: (pid, title) => `✓ Найден в WMS и привязан к заказу №${pid}${title ? ` (${title})` : ''}.`,
    msgWmsUnlisted: '🔎 Найден в WMS, но заказа нет в списке ПВЗ.',
    msgWmsFull: 'ℹ️ Товар из заказа, который уже полностью учтён.',
    msgUndone: code => `↩️ Скан «${code}» отменён.`,
    msgNothingToUndo: 'Нечего отменять.',
    statusAcceptance: 'Размещён / В приёмке',
    statusReturn: 'Завершён (к возврату)',
    statusAcceptanceShort: 'В приёмке',
    statusOk: 'Совпадает',
    statusShort: 'Недостача',
    statusMis: 'Не на полке',
    statusBoth: 'Недостача и не на полке',
    notFoundShort: 'Не найден',
    btnXlsx: 'Скачать .xlsx',
    btnSendTg: 'Отправить в бот',
    btnSendingTg: 'Отправка…',
    btnSave: 'Завершить целиком',
    btnSaving: 'Сохранение...',
    btnSaved: 'Сохранено ✓',
    btnBack: 'Вернуться к сканированию',
    alreadySaved: 'Эта ревизия уже сохранена. Для новой нажмите «Новая ревизия».',
    savedOk: pvz => `✓ Ревизия ПВЗ ${pvz} сохранена в базу!\nДанные доступны во вкладке «История».`,
    saveFail: '⚠️ Не удалось сохранить ревизию в базу браузера (нет места). Excel будет скачан.',
    confirmDelete: 'Удалить эту ревизию из базы?',
    histEmpty: 'В базе пока нет сохранённых ревизий. После проверки нажмите «Итоги ревизии» → «Завершить целиком».',
    histNotFound: 'Ничего не найдено.',
    histSearch: 'Поиск по ПВЗ, PID или штрихкоду',
    chipOrders: n => `Заказов ${n}`,
    chipPlan: n => `План ${n}`,
    chipFact: n => `Факт ${n}`,
    chipTime: (tot, act) => `Время ${tot} · работа ${act}`,
    chipShort: n => `Недостач ${n}`,
    chipMis: n => `Не на полке ${n}`,
    chipAcc: n => `Приёмка/WMS ${n}`,
    chipRet: n => `Возвраты ${n}`,
    chipPartner: n => `Партнёры ${n}`,
    deleteTitle: 'Удалить из базы',
    metaOrders: 'Заказов',
    metaPlan: 'По плану',
    metaScanned: 'Отсканировано',
    timeStart: 'Начало',
    timeTotal: 'Общее время',
    timeActive: 'Рабочее время',
    timeSpeed: 'Скорость',
    speedVal: n => `${n} шт/ч`,
    speedNA: '—',
    tileShort: 'Недостачи',
    tileMis: 'Не на полке',
    tileUnl: 'Приёмка / без заказа',
    tileRet: 'Возвраты',
    tileSur: 'Чужие',
    tilePartner: 'Партнёрские',
    ofTotal: n => `из ${n}`,
    issuesPill: n => `проблем: ${n}`,
    reportSearchPh: 'Фильтр по товару, PID, SKU или ячейке…',
    reportAll: 'Все',
    loadingPhotos: (a, b) => `Фото и названия: ${a} / ${b}`,
    photosReady: 'Фото и названия загружены',
    noProductTitle: 'Название не указано',
    bannerUnl: n => `Приёмка без заказа: ${n} поз. — открыть отдельную страницу →`,
    secShort: 'Недостачи',
    secMis: 'Заказы не на своей полке',
    secRet: 'Отменённые / возвраты',
    secSur: 'Чужие товары',
    secPartner: 'Партнёрские заказы (SX / RX)',
    pos: n => `${n} поз.`,
    noShort: 'Недостач не обнаружено. Все заказы на месте!',
    noMis: 'Все заказы лежат строго на своих местах.',
    noRet: 'Отменённых заказов на полках не обнаружено.',
    noSur: 'Чужих товаров не обнаружено.',
    noPartner: 'Партнёрских заказов (SX / RX) в ревизии нет.',
    unlAccSec: 'Приняты, но не в списке заказов (в приёмке)',
    unlWmsSec: 'Найдены в WMS, но не в списке заказов ПВЗ',
    unlAccCnt: 'В приёмке',
    unlWmsCnt: 'Найдены в WMS',
    noAcc: 'Товаров в приёмке без заказа нет.',
    noWms: 'Товаров, найденных в WMS вне списка, нет.',
    lblSearch: 'Поиск товара в WMS',
    srchBtn: 'Найти',
    srchPh: 'Штрихкод товара, например 1000105322341',
    searchHint: 'Ищет товар по штрихкоду в каталоге WMS и показывает, в каких заказах и ячейках он числится у этого ПВЗ.',
    searchNone: 'Товар по этому штрихкоду не найден в WMS.',
    searchNoRows: 'У этого товара нет выданных (DELIVERED) заказов на ПВЗ.',
    stockLbl: 'Остаток WMS',
    yes: 'Да',
    no: 'Нет',
    pvzDdPlaceholder: 'Выберите PVZ из списка',
    pvzCount: n => `Всего PVZ: ${n}`,
    pvzShown: (a, b) => `Найдено: ${a} из ${b}`,
    pvzPartial: 'Список загружен не полностью. Нажмите ↻.',
    pvzRefresh: 'Обновить список',
    pvzOther: 'Другие',
    pvzPickTitle: 'PVZ аккаунта (из WMS)',
    pvzSearchPh: 'Поиск по названию или ключу',
    pvzPickEmpty: 'Ничего не найдено',
    pvzPickLoad: 'Загружаем список PVZ…',
    pvzPickFail: 'Не удалось загрузить список PVZ. Обновите страницу (F5) и повторите.',
    pvzPickBad: 'Этот PVZ не открывается в WMS. Выберите другой из списка.',
    pvzSelected: 'PVZ выбран вручную из списка',
    pvzVerified: 'PVZ подтверждён по списку WMS',
    tgVersion: v => `Версия скрипта: v${v}`,
    xVersion: 'Версия скрипта',
    vrdInOrder: 'Есть в списке заказов этого ПВЗ.',
    vrdNone: 'Не найден в WMS для этого ПВЗ.',
    thPhoto: 'Фото',
    xImgLink: 'Фото (ссылка)',
    xS6: 'РАЗДЕЛ 6. БЕЗ ЗАКАЗА И НАЙДЕННЫЕ В WMS (ПОДРОБНО — ЛИСТ 2)',
    xHdrUnl: ['№', 'Товар', 'Считанный код', 'Кол-во', 'Где найден (полка)', 'Статус', 'Заказ WMS', 'Ячейка WMS', 'Рекомендуемое действие'],
    msgWmsFailed: '⚠️ Ответ WMS не получен (сеть или токен). Отсканируйте код ещё раз — товар не помечен как чужой.',
    dlvRowsLbl: 'WMS: выданные заказы (DELIVERED)',
    accRowsLbl: 'WMS: приёмка (acceptance)',
    thPid: 'Заказ (PID)',
    thMissing: 'Не хватает',
    thShelf: 'Полка по плану',
    thClient: 'Клиент',
    thQty: 'Кол-во',
    thPlanCell: 'По плану',
    thActualCell: 'Лежит фактически',
    thBarcodeLoc: 'Код',
    thRec: 'Рекомендация',
    thBarcode: 'Код',
    thExtra: 'Лишнее кол-во',
    thFoundAt: 'Где найден',
    thStatus: 'Статус',
    thPlanFact: 'План / Факт',
    thLocation: 'Где лежит',
    thProduct: 'Товар',
    thWmsOrder: 'Заказ WMS',
    thWmsCell: 'Ячейка WMS',
    thInList: 'В списке ПВЗ',
    thWmsRef: 'WMS: заказ / ячейка',
    recAcc: 'Не отправлять на склад! Оставить в ячейке, провести приёмку.',
    recRet: 'Снять с полки! Оформить отгрузку на возвратный склад.',
    recPS: 'Товара нет на складе — проверить у партнёра.',
    recPM: 'Переложить на полку по плану.',
    recPB: 'Переложить на полку и проверить недостачу у партнёра.',
    recPO: 'Замечаний нет.',
    recWmsUnlisted: 'Проверить заказ в WMS, переложить в ячейку WMS или оформить как приёмку.',
    recWmsFull: 'Лишняя единица сверх плана — отложить и проверить заказ.',
    gAll: 'Все',
    gScanner: 'Сканер',
    gWms: 'Поиск в WMS',
    gReport: 'Отчёт и Telegram',
    gView: 'Вид и тема',
    gSystem: 'Система и данные',
    setSearchPh: 'Поиск настройки…',
    setNoMatch: 'Настройки по запросу не найдены.',
    setRequired: 'Обязательно',
    setSound: 'Звуки сканера',
    setSoundD: 'Звуковые сигналы при каждом скане',
    setVolume: 'Громкость сигналов',
    setVolumeD: 'От 0 (тихо) до 100%',
    setSoundTest: 'Проверка звуков',
    setSoundTestD: 'Нажмите, чтобы услышать сигнал сканера',
    sndOk: 'OK',
    sndCell: 'Ячейка',
    sndAcc: 'Приёмка',
    sndRet: 'Возврат',
    sndErr: 'Ошибка',
    setFocus: 'Автофокус сканера',
    setFocusD: 'Возвращать курсор в поле ввода после клика по странице',
    setHot: 'Горячие клавиши',
    setHotD: 'Ctrl+Z — отменить последний скан, Esc — закрыть окно',
    setLookup: 'Поиск неизвестных кодов в WMS',
    setLookupD: 'Код не из списка ищется в каталоге WMS и привязывается к заказу, если он там есть',
    setImages: 'Фото товаров',
    setImagesD: 'Показывать фото и данные товара при сканировании и в отчёте',
    setShortDetails: 'Фото и названия в недостачах',
    setShortDetailsD: 'Автоматически подгружать название и фото недостающих товаров из WMS (sku/basic)',
    setTgTok: 'Telegram bot токен',
    setTgTokD: 'Обязателен. Начинается с 9289308469: — без него ревизию не начать',
    setTgVerify: 'Проверить токен',
    setTgVerifying: 'Проверка…',
    setTgVerified: u => `Подключён бот @${u}`,
    setTgChats: 'Загрузка данных из бота (Chat ID)',
    setTgChatsD: 'Фиксированные ID чатов, чтобы скачать данные из бота',
    setShow: 'Показать',
    setHide: 'Скрыть',
    setAutoDl: 'Скачивать Excel автоматически',
    setAutoDlD: 'После сохранения сразу скачивать файл .xlsx на компьютер',
    setHistLimit: 'Хранить ревизий в архиве',
    setHistLimitD: 'От 20 до 300. Старые записи удаляются автоматически',
    setHistUsage: 'Занято в браузере',
    setHistUsageD: (cnt, lim, kb) => `Сохранено ${cnt} из ${lim} · ~${kb} КБ`,
    setLang: 'Язык интерфейса',
    setLangD: 'Авто — по языку сайта',
    langAuto: 'Авто',
    setTheme: 'Тема оформления',
    setThemeD: 'Тёмная для склада или светлая для яркого экрана',
    themeDark: 'Тёмная',
    themeLight: 'Светлая',
    setAnim: 'Анимации интерфейса',
    setAnimD: 'Плавные переходы, пульсация и подсветка сканов (выкл. для слабых ПК)',
    setFont: 'Размер шрифта',
    setFontD: 'Крупнее — удобнее на складе с плохим освещением',
    fontNormal: 'Обычный',
    fontLarge: 'Крупный',
    setCompact: 'Компактный вид',
    setCompactD: 'Меньше отступов — больше строк на экране',
    setIdle: 'Порог простоя (мин)',
    setIdleD: 'Пауза дольше этого значения не учитывается в рабочем времени',
    setConfirm: 'Подтверждать сброс ревизии',
    setConfirmD: 'Спрашивать перед «Новая ревизия» и повторной загрузкой',
    setShortcuts: 'Горячие клавиши',
    setShortcutsD: 'Быстрое управление во время ревизии',
    scEnter: 'Принять код / найти',
    scUndo: 'Отменить последний скан',
    scEsc: 'Закрыть фото или окно',
    setExportCfg: 'Экспорт настроек',
    setImportCfg: 'Импорт настроек',
    setExportHist: 'Экспорт архива (JSON)',
    setCfgExported: 'Настройки экспортированы ✓',
    setCfgImported: 'Настройки импортированы ✓',
    setCfgBad: 'Неверный файл настроек.',
    setHistExported: 'Архив экспортирован ✓',
    setVersion: 'Версия',
    setVersionD: 'Текущая версия скрипта',
    setOn: 'Вкл',
    setOff: 'Выкл',
    setSaved: 'Сохранено ✓',
    setReset: 'Сбросить настройки',
    setResetAsk: 'Сбросить все настройки к значениям по умолчанию? (Telegram-токен сохранится)',
    setResetOk: 'Настройки сброшены к значениям по умолчанию.',
    setClear: 'Очистить архив',
    setClearAsk: 'Удалить ВСЕ сохранённые ревизии из браузера?',
    setClearOk: 'Архив очищен.',
    unknown: 'Не определён',
    noName: '—',
    mgrName: 'Хожиев Сухроб',
    tgTitle: '📦 Ревизия ПВЗ завершена',
    tgPvz: (p, k) => `ПВЗ: ${p} (ID: ${k})`,
    tgDate: (d, tm) => `Дата: ${d} ${tm}`,
    tgAuditor: a => `Ревизор: ${a}`,
    tgOrders: n => `Заказов: ${n}`,
    tgPlan: n => `План: ${n} шт`,
    tgFact: n => `Факт: ${n} шт`,
    tgTime: (tot, act) => `⏱ Время: ${tot} (рабочее: ${act})`,
    tgShort: (c, u) => `🔴 Недостачи: ${c} поз. (-${u} шт)`,
    tgMis: (c, u) => `🟡 Не на полке: ${c} поз. (${u} шт)`,
    tgAcc: (c, u) => `⚠️ Приёмка / без заказа: ${c} поз. (${u} шт)`,
    tgRet: (c, u) => `🔴 Возвраты: ${c} поз. (${u} шт)`,
    tgSur: (c, u) => `⛔ Чужие: ${c} поз. (+${u} шт)`,
    tgPartner: (c, u) => `🤝 Партнёрские (SX/RX) с проблемой: ${c} поз. (${u} шт)`,
    sheetName: 'Акт ревизии',
    sheetName2: 'Приёмка без заказа',
    xTitle: 'АКТ ИНВЕНТАРИЗАЦИИ СКЛАДА ПВЗ',
    xTitle2: 'ПРИЁМКА БЕЗ ЗАКАЗА (WMS) — ОТДЕЛЬНЫЙ ЛИСТ',
    xPvz: 'Пункт выдачи:',
    xDate: 'Дата и время:',
    xMgr: 'Территориальный управляющий:',
    xAuditor: 'Ревизор:',
    xStatus: 'Статус проверки:',
    xStatusDone: 'Завершена целиком (сохранено в базу)',
    xSummary: '=== ИТОГОВАЯ СВОДКА РЕВИЗИИ ===',
    xHdrInd: 'Показатель',
    xHdrQty: 'Количество',
    xHdrStatus: 'Статус',
    xSumOrders: 'Всего клиентских заказов в плане WMS:',
    xSumPlan: 'Товаров по плану:',
    xSumScanned: 'Всего отсканировано товаров:',
    xSumShort: 'Чистая недостача (не найдены на складе):',
    xSumMis: 'Заказы не на своей полке:',
    xSumAcc: 'Приёмка без заказа (позиций):',
    xSumRet: 'Отменённые / возвраты (к отгрузке на склад):',
    xSumSur: 'Чужие товары (не числятся за ПВЗ):',
    xSumPartner: 'Партнёрские заказы SX/RX с проблемой:',
    xSumTime: 'Затраченное время (общее / рабочее):',
    xStPlanToIssue: 'План к выдаче',
    xStPlanPcs: 'План штук',
    xStFact: 'Факт на складе',
    xStShort: n => `Не хватает: -${n} шт`,
    xStMis: n => `${n} шт требуют перемещения`,
    xStAccSheet: 'Подробно — на листе 2',
    xStRet: n => `${n} шт (срочно снять с полки на склад)`,
    xStSur: n => `+${n} шт в коробку возвратов`,
    xStPartner: n => `${n} шт с проблемой`,
    xStTime: (act, s, e) => `Рабочее: ${act} · с ${s} до ${e}`,
    xS1: 'РАЗДЕЛ 1. НЕДОСТАЧИ (ЗАКАЗЫ, КОТОРЫХ НЕТ НА СКЛАДЕ)',
    xS2: 'РАЗДЕЛ 2. ЗАКАЗЫ НЕ НА СВОЕЙ ПОЛКЕ',
    xS3: 'РАЗДЕЛ 3. ОТМЕНЁННЫЕ ЗАКАЗЫ И ВОЗВРАТЫ (СРОЧНО УБРАТЬ С ПОЛКИ)',
    xS4: 'РАЗДЕЛ 4. ЧУЖИЕ ТОВАРЫ И НЕОПОЗНАННЫЕ ИЗЛИШКИ',
    xS5: 'РАЗДЕЛ 5. ПАРТНЁРСКИЕ ЗАКАЗЫ (SX / RX)',
    xB1: 'РАЗДЕЛ 1. ТОВАРЫ В ПРИЁМКЕ БЕЗ ЗАКАЗА (НЕ ОТПРАВЛЯТЬ НА СКЛАД!)',
    xB2: 'РАЗДЕЛ 2. ТОВАРЫ, НАЙДЕННЫЕ В WMS, НО НЕ В СПИСКЕ ЗАКАЗОВ ПВЗ',
    xOkShort: '✓ Недостач не обнаружено. Все заказы на месте!',
    xOkMis: '✓ Все найденные заказы лежат строго на своих местах.',
    xOkRet: '✓ Забытых отменённых заказов или возвратов на полках не обнаружено.',
    xOkSur: '✓ Лишних или чужих посылок на складе не обнаружено.',
    xOkPartner: 'Партнёрских заказов (SX / RX) в ревизии нет.',
    xOkAcc: '✓ Товаров в приёмке без заказа не обнаружено.',
    xOkWms: '✓ Товаров, найденных в WMS вне списка заказов, нет.',
    xHdrS1: ['№', 'Товар', 'Номер заказа (PID)', 'ID в WMS', 'Код (SKU / Место)', 'Не хватает', 'Полка по плану', 'Клиент', 'Телефон', 'Фото'],
    xHdrS2: ['№', 'Номер заказа (PID)', 'ID в WMS', 'Код (SKU / Место)', 'Кол-во', 'Полка по плану', 'Где лежит по факту', 'Клиент', 'Действие'],
    xHdrS3: ['№', 'Считанный код', 'ID заказа', 'Кол-во', 'Полка', 'Статус в WMS', '', '', 'Рекомендуемое действие'],
    xHdrS4: ['№', 'Считанный код', 'Товар', 'Кол-во', 'Где найден (полка)', 'Статус', '', '', 'Рекомендуемое действие'],
    xHdrS5: ['№', 'Заказ (PID)', 'ID в WMS', 'Статус', 'План (шт)', 'Факт (шт)', 'Где лежит', 'Клиент', 'Рекомендация'],
    xHdrAcc: ['№', 'Считанный код', 'Товар', 'Кол-во', 'Где найден (полка)', 'Статус', '', '', 'Рекомендуемое действие'],
    xHdrWms: ['№', 'Считанный код', 'Товар', 'Кол-во', 'Где найден (полка)', 'Заказ WMS', 'Ячейка WMS', '', 'Рекомендуемое действие'],
    xNotFound: 'НЕ НАЙДЕН',
    xActS2: n => `Переложить в ячейку ${n}`,
    xActS3: 'Оставить в ячейке! Завершить приёмку в WMS',
    xActS4: 'Снять с полки! Оформить отгрузку на возвратный склад',
    xActS5: 'Отложить в коробку возвратов',
    xActWms: 'Проверить заказ в WMS и переложить в ячейку WMS',
    xActWmsFull: 'Лишняя единица сверх плана — отложить и проверить',
    xStatusRetShort: 'Завершён (отгрузка)',
    xForeignStatus: 'Чужой ПВЗ / не числится',
    toastSaved: 'Ревизия сохранена в базу ✓',
    toastTgOk: (s, n) => `Telegram: отправлено ${s} / ${n}`,
    toastCopied: 'Скопировано ✓'
  };

  // ---------------------------------------------------------------- i18n: UZ
  const I18N_UZ = {
    appName: 'PVZ inventarizatsiya',
    navNew: 'Yangi inventarizatsiya',
    navUnl: 'Tovar qidirish',
    navHist: 'Inventarizatsiyalar tarixi',
    navSet: 'Sozlamalar',
    close: 'Yopish',
    stepParams: 'Ulanish',
    stepScan: 'Skanerlash',
    stepReport: 'Natija',
    pvz: 'PVZ',
    sideDp: 'Nuqta ID (dpKey)',
    setupTitle: 'PVZ ga ulanish',
    setupHint: 'PVZ va nuqta ID ni dastur o\'zi aniqlaydi. Holatni tekshirib, inventarizatsiyani boshlang.',
    infoPvz: 'PVZ',
    infoDp: 'Nuqta ID (dpKey)',
    infoOrders: 'Berishga (sahifada)',
    infoTg: 'Telegram token',
    tgOk: 'Kiritilgan ✓',
    tgBad: 'Format noto\'g\'ri',
    tgMissing: 'Kiritilmagan',
    detectIdle: 'Aniqlash hali boshlanmagan.',
    detecting: 'PVZ va nuqta ID aniqlanmoqda...',
    detectOk: 'PVZ va nuqta ID avtomatik aniqlandi ✓',
    detectFail: 'PVZ yoki nuqta ID ni aniqlab bo\'lmadi',
    detectBtn: 'Qayta tekshirish',
    adminContact: '⚠️ PVZ ma\'lumotlari aniqlanmadi. Iltimos, administratorga murojaat qiling.',
    pvzNotFound: 'Sahifada PVZ nomi topilmadi. Dashbordda nuqtani oching va sahifani yangilang (F5).',
    dpNotFound: 'Nuqta ID (dpKey) aniqlanmadi yoki WMS tasdiqlamadi. Sahifani yangilang (F5).',
    loadBtn: 'Qoldiqlarni yuklab boshlash',
    loadingBtn: 'Yuklanmoqda...',
    loadAuth: 'WMS ga avtorizatsiya...',
    loadList: k => `Buyurtmalar reestri yuklanmoqda (dpKey: ${k})...`,
    loadCollected: n => `Berishga yig'ilgan buyurtmalar: ${n}...`,
    loadItems: (a, b) => `Mahsulotlar tarkibi yuklanmoqda: ${a} / ${b}`,
    confirmFailed: n => `${n} ta buyurtma tarkibini yuklab bo'lmadi (ular uchun reja 1 dona deb olindi).\nDavom etasizmi?`,
    errLoadCancelled: 'Yuklash bekor qilindi. Qaytadan urining.',
    dpInvalid: id => `ID ${id} WMS tomonidan tasdiqlanmadi. Sahifani yangilang (F5).`,
    dpMismatch: (page, api) => `Sahifadagi «Berishga»: ${page} ta, WMS da: ${api} ta. Davom etasizmi?`,
    errNoToken: 'Token topilmadi. «Buyurtmalar» yorlig\'ini yangilang (F5) va qaytadan urining.',
    errNoAccess: s => `WMS API ga kirish yo'q (${s}). Sahifani yangilang (F5).`,
    errApi: s => `WMS API xatosi (${s}).`,
    tgNeedToken: '⚠️ Sozlamalarda Telegram bot tokenini kiriting. Tokensiz inventarizatsiyani boshlab bo\'lmaydi.',
    tgBadToken: p => `⚠️ Token noto'g'ri. U ${p} bilan boshlanishi kerak`,
    tgNeedChat: '⚠️ Hisobot uchun Telegram chat ID lari belgilanmagan.',
    tgBadChat: '⚠️ Chat ID noto\'g\'ri.',
    tgCheckFail: '⚠️ Token Telegram tekshiruvidan o\'tmadi (getMe). Tokenni va internetni tekshiring.',
    tgSentFail: (s, n) => `⚠️ Hisobot Telegram ga to'liq yuborilmadi: ${s} / ${n}. Excel faylni qo'lda yuboring.`,
    scanTitle: pvz => `Skanerlash · ${pvz}`,
    scanSub: 'Avval katakni skanerlang, so\'ng undagi mahsulotlarni.',
    reportTitle: pvz => `Inventarizatsiya natijalari · ${pvz}`,
    reportSub: 'Barcha pozitsiyalar, kamomad tovarlar surati va tavsiyalar.',
    unlTitle: 'Tovar qidirish',
    unlSub: 'Shtrixkod bo\'yicha tovarni qidiring: WMS da bor-yo\'qligi, qaysi buyurtma va katakda ekani.',
    histTitle: 'Inventarizatsiyalar arxivi',
    histSub: 'Ushbu brauzerda saqlangan inventarizatsiyalar.',
    setTitle: 'Sozlamalar',
    setSub: 'O\'zgarishlar avtomatik saqlanadi.',
    statOrders: 'Berishga buyurtmalar',
    statPlan: 'Reja bo\'yicha mahsulotlar',
    statScanned: 'Skanerlangan',
    barLabel: (f, tot) => `Topildi ${f} / ${tot} dona`,
    timerLabel: 'Ish vaqti',
    cellActive: 'Faol katak',
    cellPlaceholder: 'Katakni skanerlang',
    lastBarcode: 'Oxirgi kod',
    scanPlaceholder: 'Skanerlang yoki kodni qo\'lda kiriting va Enter bosing',
    hintNeedCell: 'Avval katak shtrixkodini skanerlang',
    hintScanItems: 'Ushbu javondagi mahsulotlarni skanerlang',
    undo: 'Skanni bekor qilish',
    restartBtn: 'Yangi inventarizatsiya',
    restartConfirm: 'Joriy inventarizatsiya bekor qilinadi. Davom etasizmi?',
    cellItems: 'Joriy katakda hisobga olingan',
    finish: 'Natijalarni ko\'rish',
    emptyCell: 'Katak bo\'sh. Ushbu javondagi buyurtmalarni skanerlang.',
    colOrderBarcode: 'Buyurtma / Kod',
    colQty: 'Miqdor',
    badgeAcc: 'QABULDA',
    badgeRet: 'QAYTARISH',
    badgeForeign: 'BEGONA',
    badgeWms: 'WMS',
    badgeBank: 'UZUM BANK',
    badgePartner: 'HAMKOR',
    orderLabel: n => `Buyurtma №${n}`,
    pcs: n => `${n} dona`,
    cellWord: 'katak',
    cellPrefix: 'katak ',
    msgNeedCell: '⚠️ Avval katak (javon) shtrixkodini skanerlang!',
    msgAlreadyFull: pid => `ℹ️ Buyurtma №${pid} to'liq hisobga olingan.`,
    msgAccepted: (pid, name) => `✓ Buyurtma №${pid} (${name}) qabul qilindi.`,
    msgSearching: '🔍 WMS da holat tekshirilmoqda...',
    msgAcceptanceHint: '⚠️ QABULDA. Katakda qoldiring! WMS da qabulni yakunlang.',
    msgAcceptanceDup: 'ℹ️ Bu qabul pozitsiyasi allaqachon hisobga olingan.',
    msgReturnHint: '🔴 QAYTARISH / BEKOR QILINGAN! Zudlik bilan javondan olib, omborga yuboring.',
    msgReturnDup: 'ℹ️ Bu qaytarish pozitsiyasi allaqachon hisobga olingan.',
    msgForeignHint: '⛔ Boshqa mahsulot yoki jo\'natma. Ushbu PVZ ga tegishli emas — qaytarishga ajratib qo\'ying!',
    msgForeignKnown: 'ℹ️ Mahsulot WMS da bor, lekin bu PVZ da unga tegishli berilmagan buyurtma yo\'q. Begona deb belgilandi.',
    msgWmsMatched: (pid, title) => `✓ WMS da topildi va №${pid} buyurtmaga bog'landi${title ? ` (${title})` : ''}.`,
    msgWmsUnlisted: '🔎 WMS da topildi, lekin buyurtma PVZ ro\'yxatida yo\'q.',
    msgWmsFull: 'ℹ️ Buyurtma mahsuloti allaqachon to\'liq hisobga olingan.',
    msgUndone: code => `↩️ «${code}» skani bekor qilindi.`,
    msgNothingToUndo: 'Bekor qilish uchun hech narsa yo\'q.',
    statusAcceptance: 'Joylashtirilgan / Qabulda',
    statusReturn: 'Yakunlangan (qaytarishga)',
    statusAcceptanceShort: 'Qabulda',
    statusOk: 'Mos',
    statusShort: 'Kamomad',
    statusMis: 'Joyida emas',
    statusBoth: 'Kamomad va joyida emas',
    notFoundShort: 'Topilmadi',
    btnXlsx: 'Excel yuklab olish',
    btnSendTg: 'Botga yuborish',
    btnSendingTg: 'Yuborilmoqda…',
    btnSave: 'Butunlay yakunlash',
    btnSaving: 'Saqlanmoqda...',
    btnSaved: 'Saqlangan ✓',
    btnBack: 'Skanerlashga qaytish',
    alreadySaved: 'Bu inventarizatsiya allaqachon saqlangan. Yangisi uchun «Yangi inventarizatsiya» tugmasini bosing.',
    savedOk: pvz => `✓ ${pvz} inventarizatsiyasi bazaga saqlandi!\nMa'lumotlar «Tarix» bo'limida mavjud.`,
    saveFail: '⚠️ Inventarizatsiyani brauzer bazasiga saqlab bo\'lmadi (joy yetarli emas). Excel yuklab olinadi.',
    confirmDelete: 'Bu inventarizatsiyani bazadan o\'chirasizmi?',
    histEmpty: 'Bazada hali saqlangan inventarizatsiyalar yo\'q. Tekshiruvdan keyin «Butunlay yakunlash» tugmasini bosing.',
    histNotFound: 'Hech narsa topilmadi.',
    histSearch: 'PVZ, PID yoki shtrixkod bo\'yicha qidiruv',
    chipOrders: n => `Buyurtmalar ${n}`,
    chipPlan: n => `Reja ${n}`,
    chipFact: n => `Fakt ${n}`,
    chipTime: (tot, act) => `Vaqt ${tot} · ish ${act}`,
    chipShort: n => `Kamomad ${n}`,
    chipMis: n => `Joyida emas ${n}`,
    chipAcc: n => `Qabul/WMS ${n}`,
    chipRet: n => `Qaytarish ${n}`,
    chipPartner: n => `Hamkor ${n}`,
    deleteTitle: 'Bazadan o\'chirish',
    metaOrders: 'Buyurtmalar',
    metaPlan: 'Reja bo\'yicha',
    metaScanned: 'Skanerlangan',
    timeStart: 'Boshlangan',
    timeTotal: 'Umumiy vaqt',
    timeActive: 'Ish vaqti',
    timeSpeed: 'Tezlik',
    speedVal: n => `${n} dona/soat`,
    speedNA: '—',
    tileShort: 'Kamomad',
    tileMis: 'Joyida emas',
    tileUnl: 'Qabul / buyurtmasiz',
    tileRet: 'Qaytarish',
    tileSur: 'Begona',
    tilePartner: 'Hamkor',
    ofTotal: n => `${n} tadan`,
    issuesPill: n => `muammoli: ${n}`,
    reportSearchPh: 'Tovar, PID, SKU yoki katak bo\'yicha filtr…',
    reportAll: 'Barchasi',
    loadingPhotos: (a, b) => `Rasm va nomlar: ${a} / ${b}`,
    photosReady: 'Rasm va nomlar yuklandi',
    noProductTitle: 'Nomi ko\'rsatilmagan',
    bannerUnl: n => `Buyurtmasiz qabul: ${n} poz. — alohida sahifani ochish →`,
    secShort: 'Kamomad',
    secMis: 'Noto\'g\'ri javondagi buyurtmalar',
    secRet: 'Bekor qilingan / qaytarishlar',
    secSur: 'Begona mahsulotlar',
    secPartner: 'Hamkor buyurtmalari (SX / RX)',
    pos: n => `${n} poz.`,
    noShort: 'Kamomad aniqlanmadi. Barcha buyurtmalar joyida!',
    noMis: 'Barcha buyurtmalar o\'z javonlarida.',
    noRet: 'Javonlarda bekor qilingan buyurtmalar topilmadi.',
    noSur: 'Begona mahsulotlar topilmadi.',
    noPartner: 'Ushbu inventarizatsiyada hamkor buyurtmalari (SX / RX) yo\'q.',
    unlAccSec: 'Qabulda, lekin buyurtmalar ro\'yxatida yo\'q',
    unlWmsSec: 'WMS da topilgan, lekin PVZ buyurtmalari ro\'yxatida yo\'q',
    unlAccCnt: 'Qabulda',
    unlWmsCnt: 'WMS da topildi',
    noAcc: 'Buyurtmasiz qabulda mahsulot yo\'q.',
    noWms: 'Ro\'yxatdan tashqari WMS mahsulotlari yo\'q.',
    lblSearch: 'WMS da mahsulot qidirish',
    srchBtn: 'Topish',
    srchPh: 'Mahsulot shtrixkodi, masalan 1000105322341',
    searchHint: 'Shtrixkod bo\'yicha WMS katalogidan mahsulotni topadi va uning ushbu PVZ dagi buyurtma va katakchalarini ko\'rsatadi.',
    searchNone: 'Bu shtrixkod bo\'yicha WMS da mahsulot topilmadi.',
    searchNoRows: 'Bu mahsulot bo\'yicha PVZ da berilgan (DELIVERED) buyurtmalar yo\'q.',
    stockLbl: 'WMS qoldig\'i',
    yes: 'Ha',
    no: 'Yo\'q',
    pvzDdPlaceholder: "Ro'yxatdan PVZ tanlang",
    pvzCount: n => `Jami PVZ: ${n}`,
    pvzShown: (a, b) => `Topildi: ${a} / ${b}`,
    pvzPartial: "Ro'yxat to'liq yuklanmadi. ↻ tugmasini bosing.",
    pvzRefresh: "Ro'yxatni yangilash",
    pvzOther: 'Boshqalar',
    pvzPickTitle: "Hisobdagi PVZlar (WMS dan)",
    pvzSearchPh: "Nomi yoki kalit bo'yicha qidirish",
    pvzPickEmpty: "Hech narsa topilmadi",
    pvzPickLoad: "PVZ ro'yxati yuklanmoqda…",
    pvzPickFail: "PVZ ro'yxatini yuklab bo'lmadi. Sahifani yangilang (F5) va qayta urining.",
    pvzPickBad: "Bu PVZ WMS da ochilmadi. Ro'yxatdan boshqasini tanlang.",
    pvzSelected: "PVZ ro'yxatdan qo'lda tanlandi",
    pvzVerified: "PVZ WMS ro'yxati bo'yicha tasdiqlandi",
    tgVersion: v => `Skript versiyasi: v${v}`,
    xVersion: "Skript versiyasi",
    vrdInOrder: "Bu PVZ buyurtmalar ro'yxatida bor.",
    vrdNone: "Bu PVZ uchun WMS da topilmadi.",
    thPhoto: 'Rasm',
    xImgLink: 'Rasm (havola)',
    xS6: 'BO\'LIM 6. BUYURTMASIZ VA WMS DA TOPILGANLAR (BATAFSIL — 2-VARAQ)',
    xHdrUnl: ['№', 'Mahsulot', 'O\'qilgan kod', 'Miqdor', 'Qayerda topildi (javon)', 'Holat', 'WMS buyurtma', 'WMS katak', 'Tavsiya etilgan harakat'],
    msgWmsFailed: '⚠️ WMS javobi olinmadi (tarmoq yoki token). Kodni qayta skanerlang — mahsulot begona deb belgilanmadi.',
    dlvRowsLbl: 'WMS: berilgan buyurtmalar (DELIVERED)',
    accRowsLbl: 'WMS: qabul (acceptance)',
    thPid: 'Buyurtma (PID)',
    thMissing: 'Yetishmaydi',
    thShelf: 'Reja bo\'yicha javon',
    thClient: 'Mijoz',
    thQty: 'Miqdor',
    thPlanCell: 'Reja bo\'yicha',
    thActualCell: 'Haqiqatda turibdi',
    thBarcodeLoc: 'Kod',
    thRec: 'Tavsiya',
    thBarcode: 'Kod',
    thExtra: 'Ortiqcha miqdor',
    thFoundAt: 'Qayerda topildi',
    thStatus: 'Holat',
    thPlanFact: 'Reja / Fakt',
    thLocation: 'Qayerda turibdi',
    thProduct: 'Mahsulot',
    thWmsOrder: 'WMS buyurtma',
    thWmsCell: 'WMS katak',
    thInList: 'PVZ ro\'yxatida',
    thWmsRef: 'WMS: buyurtma / katak',
    recAcc: 'Omborga yubormang! Katakda qoldiring, qabulni o\'tkazing.',
    recRet: 'Javondan oling! Qaytarish omboriga jo\'nating.',
    recPS: 'Omborda mahsulot yo\'q — hamkor bilan tekshiring.',
    recPM: 'Rejadagi javonga qo\'ying.',
    recPB: 'Javonga qo\'ying va hamkor bilan kamomadni tekshiring.',
    recPO: 'Muammo yo\'q.',
    recWmsUnlisted: 'WMS da buyurtmani tekshiring, WMS katagiga qo\'ying yoki qabul sifatida rasmiylashtiring.',
    recWmsFull: 'Rejadan ortiqcha birlik — ajratib qo\'ying va buyurtmani tekshiring.',
    gAll: 'Barchasi',
    gScanner: 'Skaner',
    gWms: 'WMS qidiruvi',
    gReport: 'Hisobot va Telegram',
    gView: 'Ko\'rinish va tema',
    gSystem: 'Tizim va ma\'lumotlar',
    setSearchPh: 'Sozlamani qidirish…',
    setNoMatch: 'Mos sozlama topilmadi.',
    setRequired: 'Majburiy',
    setSound: 'Skaner ovozlari',
    setSoundD: 'Har bir skanerlashda ovozli signal',
    setVolume: 'Signal balandligi',
    setVolumeD: '0 (sokin) dan 100% gacha',
    setSoundTest: 'Ovozlarni sinash',
    setSoundTestD: 'Skaner signalini eshitish uchun bosing',
    sndOk: 'OK',
    sndCell: 'Katak',
    sndAcc: 'Qabul',
    sndRet: 'Qaytarish',
    sndErr: 'Xato',
    setFocus: 'Skaner avtofokusi',
    setFocusD: 'Sahifani bosgandan keyin kursorni kiritish maydoniga qaytarish',
    setHot: 'Tezkor tugmalar',
    setHotD: 'Ctrl+Z — oxirgi skanni bekor qilish, Esc — oynani yopish',
    setLookup: 'Noma\'lum kodlarni WMS da qidirish',
    setLookupD: 'Ro\'yxatda bo\'lmagan kod WMS katalogidan qidiriladi va buyurtmaga bog\'lanadi',
    setImages: 'Mahsulot rasmlari',
    setImagesD: 'Skanerlash va hisobotda mahsulot rasmi va ma\'lumotini ko\'rsatish',
    setShortDetails: 'Kamomadda tovar nomi va rasmi',
    setShortDetailsD: 'Yetishmagan tovarlarning nomi va fotosini WMS (sku/basic) dan avtomatik yuklash',
    setTgTok: 'Telegram bot tokeni',
    setTgTokD: 'Majburiy. 9289308469: bilan boshlanadi — bo\'lmasa revizani boshlab bo\'lmaydi',
    setTgVerify: 'Tokenni tekshirish',
    setTgVerifying: 'Tekshirilmoqda…',
    setTgVerified: u => `Bot ulandi: @${u}`,
    setTgChats: "Ma'lumotlarni botdan yuklab olish (Chat ID)",
    setTgChatsD: "Ma'lumotlarni botdan yuklab olish uchun doimiy chat ID lar",
    setShow: 'Ko\'rsatish',
    setHide: 'Yashirish',
    setAutoDl: 'Excel ni avtomatik yuklash',
    setAutoDlD: 'Saqlagandan keyin .xlsx faylni darhol kompyuterga yuklab olish',
    setHistLimit: 'Arxivda saqlanadigan inventarizatsiyalar',
    setHistLimitD: '20 dan 300 gacha. Eski yozuvlar avtomatik o\'chadi',
    setHistUsage: 'Brauzer xotirasi',
    setHistUsageD: (cnt, lim, kb) => `Saqlangan: ${cnt} / ${lim} · ~${kb} KB`,
    setLang: 'Interfeys tili',
    setLangD: 'Avto — sayt tiliga qarab',
    langAuto: 'Avto',
    setTheme: 'Dizayn temasi',
    setThemeD: 'Ombor uchun qorong\'u yoki yorug\' ko\'rinish',
    themeDark: 'Qorong\'u',
    themeLight: 'Yorug\'',
    setAnim: 'Interfeys animatsiyalari',
    setAnimD: 'Silliq o\'tishlar va skan yorqinligi (zaif PK uchun o\'chiring)',
    setFont: 'Shrift o\'lchami',
    setFontD: 'Kattaroq — omborda yorug\'lik yomon bo\'lsa qulay',
    fontNormal: 'Oddiy',
    fontLarge: 'Katta',
    setCompact: 'Ixcham ko\'rinish',
    setCompactD: 'Kamroq bo\'shliq — ekranda ko\'proq qator',
    setIdle: 'Turib qolish chegarasi (daq)',
    setIdleD: 'Bu vaqtdan uzoq pauza ish vaqtiga kiritilmaydi',
    setConfirm: 'Inventarizatsiyani tiklashni tasdiqlash',
    setConfirmD: '«Yangi inventarizatsiya» va qayta yuklashdan oldin so\'rash',
    setShortcuts: 'Tezkor tugmalar',
    setShortcutsD: 'Inventarizatsiya vaqtida tez boshqarish',
    scEnter: 'Kodni qabul qilish / topish',
    scUndo: 'Oxirgi skanni bekor qilish',
    scEsc: 'Rasm yoki oynani yopish',
    setExportCfg: 'Sozlamalar eksporti',
    setImportCfg: 'Sozlamalar importi',
    setExportHist: 'Arxiv eksporti (JSON)',
    setCfgExported: 'Sozlamalar eksport qilindi ✓',
    setCfgImported: 'Sozlamalar import qilindi ✓',
    setCfgBad: 'Sozlamalar fayli noto\'g\'ri.',
    setHistExported: 'Arxiv eksport qilindi ✓',
    setVersion: 'Versiya',
    setVersionD: 'Skriptning joriy versiyasi',
    setOn: 'Yoqilgan',
    setOff: 'O\'chirilgan',
    setSaved: 'Saqlandi ✓',
    setReset: 'Sozlamalarni tiklash',
    setResetAsk: 'Barcha sozlamalar standart qiymatlarga qaytarilsinmi? (Telegram token saqlanadi)',
    setResetOk: 'Sozlamalar standart qiymatlarga qaytarildi.',
    setClear: 'Arxivni tozalash',
    setClearAsk: 'Brauzerdagi BARCHA saqlangan inventarizatsiyalar o\'chirilsinmi?',
    setClearOk: 'Arxiv tozalandi.',
    unknown: 'Noma\'lum',
    noName: '—',
    mgrName: 'Xojiyev Suxrob',
    tgTitle: '📦 PVZ inventarizatsiyasi yakunlandi',
    tgPvz: (p, k) => `PVZ: ${p} (ID: ${k})`,
    tgDate: (d, tm) => `Sana: ${d} ${tm}`,
    tgAuditor: a => `Inventarizatsiya o'tkazuvchi: ${a}`,
    tgOrders: n => `Buyurtmalar: ${n}`,
    tgPlan: n => `Reja: ${n} dona`,
    tgFact: n => `Fakt: ${n} dona`,
    tgTime: (tot, act) => `⏱ Vaqt: ${tot} (ish: ${act})`,
    tgShort: (c, u) => `🔴 Kamomad: ${c} poz. (-${u} dona)`,
    tgMis: (c, u) => `🟡 Joyida emas: ${c} poz. (${u} dona)`,
    tgAcc: (c, u) => `⚠️ Qabul / buyurtmasiz: ${c} poz. (${u} dona)`,
    tgRet: (c, u) => `🔴 Qaytarishlar: ${c} poz. (${u} dona)`,
    tgSur: (c, u) => `⛔ Begona: ${c} poz. (+${u} dona)`,
    tgPartner: (c, u) => `🤝 Hamkor (SX/RX) muammoli: ${c} poz. (${u} dona)`,
    sheetName: 'Inventarizatsiya akti',
    sheetName2: 'Qabul va buyurtmasiz',
    xTitle: 'PVZ OMBOR INVENTARIZATSIYA AKTI',
    xTitle2: 'BUYURTMASIZ QABUL (WMS) — ALOHIDA VARAQ',
    xPvz: 'Berish punkti:',
    xDate: 'Sana va vaqt:',
    xMgr: 'Hududiy boshqaruvchi:',
    xAuditor: 'Inventarizatsiya o\'tkazuvchi:',
    xStatus: 'Tekshiruv holati:',
    xStatusDone: 'To\'liq yakunlangan (bazaga saqlangan)',
    xSummary: '=== INVENTARIZATSIYA UMUMIY NATIJASI ===',
    xHdrInd: 'Ko\'rsatkich',
    xHdrQty: 'Miqdor',
    xHdrStatus: 'Holat',
    xSumOrders: 'WMS rejasidagi mijoz buyurtmalari:',
    xSumPlan: 'Reja bo\'yicha mahsulotlar:',
    xSumScanned: 'Jami skanerlangan mahsulotlar:',
    xSumShort: 'Sof kamomad (omborda topilmadi):',
    xSumMis: 'Noto\'g\'ri javondagi buyurtmalar:',
    xSumAcc: 'Buyurtmasiz qabul (pozitsiya):',
    xSumRet: 'Bekor qilingan / qaytarishlar (omborga jo\'natish):',
    xSumSur: 'Begona mahsulotlar (PVZ ga tegishli emas):',
    xSumPartner: 'Hamkor (SX/RX) buyurtmalari muammoli:',
    xSumTime: 'Sarflangan vaqt (umumiy / ish):',
    xStPlanToIssue: 'Berish rejasi',
    xStPlanPcs: 'Reja donalari',
    xStFact: 'Ombordagi fakt',
    xStShort: n => `Yetishmaydi: -${n} dona`,
    xStMis: n => `${n} dona joyini o'zgartirish kerak`,
    xStAccSheet: 'Batafsil — 2-varaqda',
    xStRet: n => `${n} dona (zudlik bilan javondan olib omborga)`,
    xStSur: n => `+${n} dona qaytarish qutisiga`,
    xStPartner: n => `${n} dona muammoli`,
    xStTime: (act, s, e) => `Ish vaqti: ${act} · ${s} dan ${e} gacha`,
    xS1: 'BO\'LIM 1. KAMOMAD (OMBORDA YO\'Q BUYURTMALAR)',
    xS2: 'BO\'LIM 2. NOTO\'G\'RI JAVONDAGI BUYURTMALAR',
    xS3: 'BO\'LIM 3. BEKOR QILINGAN BUYURTMALAR VA QAYTARISHLAR (ZUDLIK BILAN JAVONDAN OLING)',
    xS4: 'BO\'LIM 4. BEGONA MAHSULOTLAR VA ANIQLANMAGAN ORTIQCHALAR',
    xS5: 'BO\'LIM 5. HAMKOR BUYURTMALARI (SX / RX) — BARCHASI VA HOLATI',
    xB1: 'BO\'LIM 1. QABULDAGI MAHSULOTLAR, BUYURTMA YO\'Q (OMBORGA YUBORMANG!)',
    xB2: 'BO\'LIM 2. WMS DA TOPILGAN, LEKIN PVZ BUYURTMALARI RO\'YXATIDA YO\'Q MAHSULOTLAR',
    xOkShort: '✓ Kamomad aniqlanmadi. Barcha buyurtmalar joyida!',
    xOkMis: '✓ Topilgan buyurtmalar barchasi o\'z joyida.',
    xOkRet: '✓ Javonlarda unutilgan bekor qilingan buyurtma yoki qaytarish topilmadi.',
    xOkSur: '✓ Omborda ortiqcha yoki begona jo\'natmalar topilmadi.',
    xOkPartner: 'Ushbu inventarizatsiyada hamkor buyurtmalari (SX / RX) yo\'q.',
    xOkAcc: '✓ Buyurtmasiz qabulda mahsulot topilmadi.',
    xOkWms: '✓ Ro\'yxatdan tashqari WMS mahsulotlari topilmadi.',
    xHdrS1: ['№', 'Mahsulot', 'Buyurtma raqami (PID)', 'WMS ID', 'Kod (SKU / Joy)', 'Yetishmaydi', 'Reja bo\'yicha javon', 'Mijoz', 'Telefon', 'Rasm'],
    xHdrS2: ['№', 'Buyurtma raqami (PID)', 'WMS ID', 'Kod (SKU / Joy)', 'Miqdor', 'Reja bo\'yicha javon', 'Haqiqatda qayerda', 'Mijoz', 'Harakat'],
    xHdrS3: ['№', 'O\'qilgan kod', 'Buyurtma ID', 'Miqdor', 'Javon', 'WMS holati', '', '', 'Tavsiya etilgan harakat'],
    xHdrS4: ['№', 'O\'qilgan kod', 'Mahsulot', 'Miqdor', 'Qayerda topildi (javon)', 'Holat', '', '', 'Tavsiya etilgan harakat'],
    xHdrS5: ['№', 'Buyurtma (PID)', 'WMS ID', 'Holat', 'Reja (dona)', 'Fakt (dona)', 'Qayerda turibdi', 'Mijoz', 'Tavsiya'],
    xHdrAcc: ['№', 'O\'qilgan kod', 'Mahsulot', 'Miqdor', 'Qayerda topildi (javon)', 'Holat', '', '', 'Tavsiya etilgan harakat'],
    xHdrWms: ['№', 'O\'qilgan kod', 'Mahsulot', 'Miqdor', 'Qayerda topildi (javon)', 'WMS buyurtma', 'WMS katak', '', 'Tavsiya etilgan harakat'],
    xNotFound: 'TOPILMADI',
    xActS2: n => `${n} katakka o'tkazish`,
    xActS3: 'Katakda qoldiring! WMS da qabulni yakunlang',
    xActS4: 'Javondan oling! Qaytarish omboriga jo\'nating',
    xActS5: 'Qaytarish qutisiga ajratib qo\'ying',
    xActWms: 'WMS da buyurtmani tekshiring va WMS katagiga o\'tkazing',
    xActWmsFull: 'Rejadan ortiqcha birlik — ajratib qo\'ying va tekshiring',
    xStatusRetShort: 'Yakunlangan (jo\'natma)',
    xForeignStatus: 'Boshqa PVZ / ro\'yxatda yo\'q',
    toastSaved: 'Inventarizatsiya bazaga saqlandi ✓',
    toastTgOk: (s, n) => `Telegram: yuborildi ${s} / ${n}`,
    toastCopied: 'Nusxa olindi ✓'
  };

  const I18N = { ru: I18N_RU, uz: I18N_UZ };

  function t(key, ...args) {
    const dict = I18N[LANG] || I18N.ru;
    let v = dict[key];
    if (v === undefined) v = I18N.ru[key];
    if (v === undefined) return key;
    return typeof v === 'function' ? v(...args) : v;
  }

  // ---------------------------------------------------------------- storage / locale
  function readAllStorage(skipOwn) {
    const out = [];
    for (const s of [sessionStorage, localStorage]) {
      try {
        for (let i = 0; i < s.length; i++) {
          const key = s.key(i);
          if (skipOwn && /^uzum_inventory/.test(key)) continue;
          const raw = s.getItem(key);
          if (raw == null) continue;
          let parsed;
          try { parsed = JSON.parse(raw); } catch (e) { parsed = undefined; }
          out.push({ key, raw, parsed });
        }
      } catch (e) {}
    }
    return out;
  }

  function findDeep(obj, key, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
    for (const v of Object.values(obj)) {
      const r = findDeep(v, key, depth + 1);
      if (r !== undefined) return r;
    }
    return undefined;
  }

  function findDeepAny(obj, keys, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return undefined;
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] != null) return obj[k];
    }
    for (const v of Object.values(obj)) {
      const r = findDeepAny(v, keys, depth + 1);
      if (r !== undefined) return r;
    }
    return undefined;
  }

  function detectLocale() {
    const items = readAllStorage(false);
    const direct = items.find(i => i.key === 'locale');
    if (direct && typeof direct.parsed !== 'object') {
      const v = String(direct.parsed ?? direct.raw);
      return /^uz/i.test(v) ? 'uz' : 'ru';
    }
    for (const i of items) {
      const loc = findDeep(i.parsed, 'locale');
      if (typeof loc === 'string' && loc) return /^uz/i.test(loc) ? 'uz' : 'ru';
    }
    return 'ru';
  }

  function refreshLocale(force) {
    const now = Date.now();
    if (!force && now - lastLocaleAt < 30000) return;
    lastLocaleAt = now;
    LANG = LANG_PREF === 'auto' ? detectLocale() : LANG_PREF;
  }

  function titleCase(s) {
    return String(s || '').toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());
  }

  function getAuditorName() {
    let info = null;
    for (const i of readAllStorage(false)) {
      const u = findDeep(i.parsed, 'userInfo');
      if (u && typeof u === 'object' && (u.firstName || u.lastName)) { info = u; break; }
    }
    if (info) return titleCase(`${info.firstName || ''} ${info.lastName || ''}`.trim());
    return t('unknown');
  }

  // ---------------------------------------------------------------- utils
  function escHtml(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  const $ = id => document.getElementById(id);
  const pad2 = n => String(n).padStart(2, '0');
  const cut = (s, n) => { const v = String(s || ''); return v.length > n ? v.slice(0, n) + '…' : v; };
  const fmtMoney = v => (Number(v) || 0).toLocaleString('ru-RU') + ' UZS';

  function maskPhone(p) {
    if (!p) return '';
    const s = String(p);
    if (s.length <= 8) return '***';
    return s.slice(0, 6) + '***' + s.slice(-2);
  }

  function safeCustomer(c) {
    c = c || {};
    return { firstName: c.firstName || '', lastName: c.lastName || '', phone: maskPhone(c.phone) };
  }

  function fullName(c) {
    return `${c?.firstName || ''} ${c?.lastName || ''}`.trim() || t('noName');
  }

  function safeCustomerName(c) {
    return escHtml(c?.firstName || '');
  }

  function sanitizeFileName(s) {
    return String(s).replace(/[\\/:*?"<>|]+/g, '_');
  }

  function fmtDur(ms) {
    const s = Math.floor(Math.max(0, ms || 0) / 1000);
    return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
  }

  function fmtClock(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function normOrderId(o) {
    const v = o?.b2cOrderId ?? o?.orderId ?? o?.id;
    return v == null ? '' : String(v);
  }

  function normPid(o) {
    return String(o?.b2cOrderPublicId ?? o?.b2cPublicOrderId ?? o?.orderNumber ?? '').trim();
  }

  function findPartnerFullId(o) {
    if (!o || typeof o !== 'object') return '';
    let best = '';
    for (const v of Object.values(o)) {
      if (typeof v !== 'string') continue;
      const s = v.trim();
      if (PARTNER_FULL_RE.test(s) && s.length > best.length) best = s;
    }
    return best;
  }

  function pickPartnerPid(...vals) {
    let best = '';
    for (const v of vals) {
      const s = String(v == null ? '' : v).trim();
      if (PARTNER_FULL_RE.test(s) && s.length > best.length) best = s;
    }
    return best;
  }

  function normBarcode(o) {
    return String(o?.b2cOrderBarcode ?? o?.orderBarcode ?? '').trim();
  }

  function partnerTagOf(...vals) {
    for (const v of vals) {
      const s = String(v == null ? '' : v).trim();
      const m = s.match(PARTNER_RE);
      if (m) return m[1].toUpperCase();
    }
    return '';
  }

  function isBankOrder(o) {
    if (!o) return false;
    if (partnerTagOf(normPid(o), normBarcode(o))) return false;
    if (o.aerOrder === true) return true;
    return normBarcode(o).toUpperCase().startsWith('UZUM-BANK');
  }

  function isPartnerByType(...objs) {
    return objs.some(o => {
      if (!o || typeof o !== 'object') return false;
      if (o.partner === true || o.isPartner === true) return true;
      const typeStr = [o.orderType, o.type, o.deliveryType, o.sourceType]
        .filter(v => typeof v === 'string').join(' ').toUpperCase();
      return /PARTNER|HAMKOR/.test(typeStr);
    });
  }

  function detectKind(header, withItems, pidStr, barcodeStr) {
    if (isBankOrder(header)) return { kind: 'BANK', tag: '' };
    const tag = partnerTagOf(pidStr, barcodeStr);
    if (tag || isPartnerByType(header, withItems)) return { kind: 'PARTNER', tag };
    return { kind: 'ORDER', tag: '' };
  }

  function isItemable(h) {
    return !!h && h.b2cOrderId != null && !isBankOrder(h);
  }

  // Har qanday item obyektidan rasm URL ini ajratib olish
  function extractImageUrl(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const pick = v => {
      if (!v) return '';
      if (typeof v === 'string') {
        const s = v.trim();
        return /^https?:\/\//i.test(s) ? s : '';
      }
      if (typeof v === 'object') {
        return pick(v.url) || pick(v.link) || pick(v.src) || pick(v.high) || pick(v.original) || pick(v.low) || '';
      }
      return '';
    };
    const keys = ['imageUrl', 'photoUrl', 'skuImageUrl', 'skuImage', 'photo', 'image', 'thumbnailUrl', 'thumbnail', 'previewImage', 'preview', 'productImage', 'img'];
    for (const k of keys) {
      const u = pick(obj[k]);
      if (u) return u;
    }
    if (Array.isArray(obj.images) && obj.images.length) {
      const u = pick(obj.images[0]);
      if (u) return u;
    }
    if (Array.isArray(obj.photos) && obj.photos.length) {
      const u = pick(obj.photos[0]);
      if (u) return u;
    }
    return '';
  }

  function extractItemTitle(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const keys = ['title', 'name', 'skuTitle', 'productTitle', 'productName', 'fullName', 'itemName'];
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  }

  const CELL_KEYS = ['cellBarcode', 'cellKey', 'cell', 'cellInfo', 'cellCode', 'cellNumber', 'cellName'];
  function extractCell(...srcs) {
    for (const src of srcs) {
      if (!src || typeof src !== 'object') continue;
      for (const k of CELL_KEYS) {
        let v = src[k];
        if (v && typeof v === 'object') v = v.barcode || v.code || v.name || v.value || '';
        if (v != null && String(v).trim() !== '') return String(v).trim();
      }
    }
    return NO_CELL;
  }

  function isNoCell(c) {
    return !c || c === NO_CELL || c === 'null';
  }

  function cellLabel(c) {
    return isNoCell(c) ? t('unknown') : c;
  }

  function normCell(s) {
    return String(s).replace(/\s+/g, '').toUpperCase();
  }

  function kindTag(r) {
    if (!r) return '';
    if (r.kind === 'BANK') return t('badgeBank');
    if (r.kind === 'PARTNER') return r.tag ? `${t('badgePartner')} · ${r.tag}` : t('badgePartner');
    return '';
  }

  function pidText(r) {
    const base = r.pid || r.orderId;
    const k = kindTag(r);
    return k ? `${base} (${k})` : String(base);
  }

  function kindBadgeHtml(r) {
    if (!r || !r.kind || r.kind === 'ORDER') return '';
    const cls = r.kind === 'BANK' ? 's-info' : 's-par';
    return ` <span class="uz-tag ${cls}">${escHtml(kindTag(r))}</span>`;
  }

  function pidHtml(r) {
    return `<b class="uz-mono">${escHtml(r.pid || r.orderId)}</b>${kindBadgeHtml(r)}`;
  }

  function statusText(st) {
    const map = { OK: t('statusOk'), SHORT: t('statusShort'), MIS: t('statusMis'), BOTH: t('statusBoth') };
    return map[st] || '';
  }

  function statusCls(st) {
    return { OK: 's-ok', SHORT: 's-bad', MIS: 's-warn', BOTH: 's-bad' }[st] || 's-mut';
  }

  function partnerAction(st) {
    const map = { OK: t('recPO'), SHORT: t('recPS'), MIS: t('recPM'), BOTH: t('recPB') };
    return map[st] || '';
  }

  function plainFound(list) {
    return list && list.length ? list.map(f => `${f.cell} (${f.qty})`).join(', ') : t('notFoundShort');
  }

  function isRealLookupBarcode(code) {
    const s = String(code || '').trim();
    if (!s || s.length < 5) return false;
    if (/^10-\d{10}-\d+$/.test(s)) return false;
    if (/^UZUM-BANK/i.test(s)) return false;
    if (PARTNER_RE.test(s)) return false;
    return true;
  }

  // ---------------------------------------------------------------- toast & lightbox
  function showToast(msg, kind = 'info', ms = 3200) {
    const m = $('uzum-inv-modal');
    if (!m) return;
    let stack = $('u-toasts');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'u-toasts';
      stack.className = 'uz-toasts';
      m.appendChild(stack);
    }
    const cls = { ok: 's-ok', bad: 's-bad', warn: 's-warn', info: 's-info', acc: 's-acc' }[kind] || 's-info';
    const el = document.createElement('div');
    el.className = `uz-toast ${cls}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 260);
    }, ms);
  }

  function openLightbox(url, title, sub) {
    if (!url) return;
    const m = $('uzum-inv-modal');
    if (!m) return;
    let lb = $('u-lightbox');
    if (!lb) {
      lb = document.createElement('div');
      lb.id = 'u-lightbox';
      lb.className = 'uz-lb';
      lb.innerHTML = `<div class="uz-lb-card"><button type="button" class="uz-x uz-lb-x" aria-label="Close">✕</button><img class="uz-lb-img" alt="" referrerpolicy="no-referrer"><div class="uz-lb-cap"><b id="u-lb-t"></b><small id="u-lb-s"></small></div></div>`;
      lb.addEventListener('click', e => {
        if (e.target === lb || e.target.closest('.uz-lb-x')) closeLightbox();
      });
      m.appendChild(lb);
    }
    const img = lb.querySelector('.uz-lb-img');
    img.src = url;
    $('u-lb-t').textContent = title || '';
    $('u-lb-s').textContent = sub || '';
    lb.style.display = 'flex';
  }

  function closeLightbox() {
    const lb = $('u-lightbox');
    if (lb) lb.style.display = 'none';
  }

  // ---------------------------------------------------------------- token
  function decodeJwt(token) {
    try {
      const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(decodeURIComponent(atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')));
    } catch (e) { return null; }
  }

  function isTokenValid(token) {
    if (!token || typeof token !== 'string') return false;
    const payload = decodeJwt(token);
    return !!(payload && payload.exp && (payload.exp * 1000 > Date.now() + 10000));
  }

  function findTokenAnywhere() {
    if (isTokenValid(window.__uzumToken)) return window.__uzumToken;
    try {
      const appEl = document.querySelector('#app') || document.querySelector('#root');
      const pinia = appEl?.__vue_app__?.config?.globalProperties?.$pinia;
      if (pinia) {
        const matches = JSON.stringify(pinia.state.value).match(jwtRegex);
        if (matches) for (const tk of matches) if (isTokenValid(tk)) return tk;
      }
    } catch (e) {}
    for (const s of [sessionStorage, localStorage]) {
      try {
        for (let i = 0; i < s.length; i++) {
          const matches = s.getItem(s.key(i))?.match(jwtRegex);
          if (matches) for (const tk of matches) if (isTokenValid(tk)) return tk;
        }
      } catch (e) {}
    }
    return null;
  }

  function captureAuth(value) {
    if (value && /Bearer/i.test(value)) {
      const raw = String(value).replace(/Bearer\s+/i, '').trim();
      if (isTokenValid(raw)) window.__uzumToken = raw;
    }
  }

  function captureDpKeyFromUrl(url) {
    if (!url || !url.includes('delivery-point')) return;
    const m = url.match(DP_IN_URL_RE);
    if (m) window.__lastLiveDpKey = m[1];
  }

  function readAuthFromHeaders(h) {
    if (!h) return null;
    try {
      if (typeof Headers !== 'undefined' && h instanceof Headers) return h.get('authorization');
      if (Array.isArray(h)) {
        const f = h.find(x => String(x[0]).toLowerCase() === 'authorization');
        return f ? f[1] : null;
      }
      return h.authorization || h.Authorization || null;
    } catch (e) { return null; }
  }

  if (!window.__fetchPatched) {
    const origFetch = window.fetch;
    window.fetch = function (...args) {
      try {
        const first = args[0];
        const urlStr = typeof first === 'string' ? first : (first?.url || '');
        captureDpKeyFromUrl(urlStr);
        let auth = readAuthFromHeaders(args[1]?.headers);
        if (!auth && first && typeof first === 'object') auth = readAuthFromHeaders(first.headers);
        captureAuth(auth);
      } catch (e) {}
      return origFetch.apply(this, args);
    };
    window.__fetchPatched = true;
  }

  if (!window.__xhrPatched) {
    const oOpen = XMLHttpRequest.prototype.open;
    const oSet = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      try { captureDpKeyFromUrl(String(url)); } catch (e) {}
      return oOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try { if (/^authorization$/i.test(k)) captureAuth(v); } catch (e) {}
      return oSet.call(this, k, v);
    };
    window.__xhrPatched = true;
  }

  async function fetchJson(url, headers, timeoutMs = 20000, retries = 1, init = null) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(url, Object.assign({ headers, signal: ctrl.signal }, init || {}));
        clearTimeout(timer);
        if (res.status === 401 || res.status === 403) {
          const err = new Error(t('errNoAccess', res.status));
          err.isAccessError = true;
          err.status = res.status;
          throw err;
        }
        if (!res.ok) {
          const err = new Error(t('errApi', res.status));
          err.status = res.status;
          try { err.body = (await res.text()).slice(0, 300); } catch (e2) { err.body = ''; }
          throw err;
        }
        return await res.json();
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
        if (e && e.isAccessError) throw e;
      }
    }
    throw lastErr;
  }

  function authHeaders() {
    const token = findTokenAnywhere();
    if (!token) throw new Error(t('errNoToken'));
    return { 'accept': 'application/json', 'authorization': `Bearer ${token}` };
  }

  // ---------------------------------------------------------------- PVZ & dpKey detection
  function insideOurUi(el) {
    return !!(el.closest && (el.closest('#uzum-inv-modal') || el.closest('#uzum-inv-btn')));
  }

  function findPvzDropdown() {
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (insideOurUi(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top >= 0 && r.top <= 80 && r.right > window.innerWidth * 0.4 && r.width > 20 && r.height > 15) {
        const text = el.textContent?.trim() || '';
        const m = text.match(/^([A-Za-zА-Яа-яЁё]{2,8}-\d{1,4})/);
        if (m && !text.includes('build') && !text.includes('version') && text.length < 25) {
          let target = el;
          while (target.parentElement && target.parentElement.getBoundingClientRect().top <= 80) {
            const siblings = Array.from(target.parentElement.children);
            const hasSiblingButtons = siblings.some(s => s !== target && (s.textContent.includes('выдаче') || s.textContent.includes('Отменить') || s.tagName === 'BUTTON'));
            if (hasSiblingButtons) return target;
            if (target.parentElement.tagName === 'HEADER' || target.parentElement.tagName === 'BODY') break;
            target = target.parentElement;
          }
          return target;
        }
      }
    }
    return null;
  }

  function detectPvzName() {
    const dd = findPvzDropdown();
    if (dd) {
      const m = dd.textContent.trim().match(PVZ_RE);
      if (m) return m[1];
    }
    const els = Array.from(document.querySelectorAll('header *, nav *, div, button, span'));
    for (const el of els) {
      if (insideOurUi(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top >= 0 && r.top <= 80 && el.children.length <= 2) {
        const text = el.textContent?.trim() || '';
        const m = text.match(PVZ_RE);
        if (m && !text.includes('build') && !text.includes('version')) return m[1];
      }
    }
    for (const it of readAllStorage(true)) {
      const v = findDeepAny(it.parsed, ['deliveryPointName', 'pointName', 'dpName']);
      if (typeof v === 'string') {
        const m = v.match(PVZ_RE);
        if (m) return m[1];
      }
    }
    return '';
  }

  function readIssueCountStrict() {
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (insideOurUi(el)) continue;
      if (el.children.length > 2) continue;
      const m = (el.textContent || '').match(/К выдаче\s*(\d+)/i);
      if (m) return Number(m[1]);
    }
    return null;
  }

  function detectOrdersCount() {
    const c = readIssueCountStrict();
    return c == null ? '—' : String(c);
  }

  function collectDpKeyCandidates() {
    const out = [];
    const add = v => {
      const s = String(v == null ? '' : v).trim();
      if (DPKEY_RE.test(s) && !out.includes(s)) out.push(s);
    };
    try {
      const sp = new URLSearchParams(location.search);
      add(sp.get('dpKey'));
      add(sp.get('deliveryPointKey'));
    } catch (e) {}
    add(window.__lastLiveDpKey);
    try {
      const res = performance.getEntriesByType('resource');
      for (let i = res.length - 1; i >= 0; i--) {
        const u = res[i].name || '';
        if (!u.includes('api-wms.uzum.uz')) continue;
        const m = u.match(DP_IN_URL_RE);
        if (m) add(m[1]);
      }
    } catch (e) {}
    for (const it of readAllStorage(true)) {
      for (const m of it.raw.matchAll(DP_IN_TEXT_RE)) add(m[1]);
    }
    try {
      const appEl = document.querySelector('#app') || document.querySelector('#root');
      const pinia = appEl?.__vue_app__?.config?.globalProperties?.$pinia;
      if (pinia) for (const m of JSON.stringify(pinia.state.value).matchAll(DP_IN_TEXT_RE)) add(m[1]);
    } catch (e) {}
    return out.slice(0, 8);
  }

  async function probeDpKey(dpKey) {
    const headers = authHeaders();
    let data;
    try {
      data = await fetchJson(`${API_V3}/orders?page=0&size=1&status=DELIVERED%2CTEMP_DELIVERED&deliveryPointKey=${encodeURIComponent(dpKey)}&sortField=accepted_date&direction=ASC`, headers, 15000, 0);
    } catch (e) {
      if (e && e.isAccessError) throw e;
      return { ok: false, total: null, exact: false, status: e && e.status };
    }
    const isList = Array.isArray(data) || (data && Array.isArray(data.content));
    if (!isList) return { ok: false, total: null, exact: false };
    if (!Array.isArray(data) && typeof data.totalElements === 'number') {
      return { ok: true, total: data.totalElements, exact: true };
    }
    return { ok: true, total: Array.isArray(data) ? data.length : data.content.length, exact: false };
  }

  // ---------------------------------------------------------------- PVZ list (all-base)
  function pvzKeyOf(o) {
    const v = o && (o.dpKey ?? o.deliveryPointKey ?? o.key ?? o.id ?? o.code);
    return v == null ? '' : String(v).trim();
  }

  function pvzNameOf(o) {
    const v = o && (o.name ?? o.deliveryPointName ?? o.title ?? o.shortName ?? o.displayName);
    return v == null ? '' : String(v).trim();
  }

  function normPvzName(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9А-ЯЁ]/g, '');
  }

  const PVZ_LIST_TTL = 5 * 60 * 1000;
  const PVZ_MAX_PAGES = 500;
  const pvzCollator = new Intl.Collator(['ru', 'uz'], { numeric: true, sensitivity: 'base' });

  function pvzArrayOf(data) {
    if (Array.isArray(data)) return data;
    const v = data && (data.content ?? data.items ?? data.data ?? data.payload);
    if (Array.isArray(v)) return v;
    return v && Array.isArray(v.content) ? v.content : [];
  }

  // Barcha sahifalarni o'qiydi. Server "size" ni kichraytirsa ham davom etadi:
  // faqat bo'sh/takroriy sahifa yoki server "oxirgi" deganda to'xtaydi.
  async function fetchPvzList(force = false) {
    if (!force && state.pvzList && !state.pvzPartial && Date.now() - state.pvzListAt < PVZ_LIST_TTL) return state.pvzList;
    const headers = authHeaders();
    const seen = new Set();
    const list = [];
    let partial = false;
    let skipped = 0;
    let page = 0;
    for (; page < PVZ_MAX_PAGES; page++) {
      let data;
      try {
        data = await fetchJson(`${API_ALL_BASE}?size=100&page=${page}`, headers, 15000, 2);
      } catch (e) {
        if (page === 0) throw e;
        partial = true;
        break;
      }
      const arr = pvzArrayOf(data);
      let added = 0;
      arr.forEach(o => {
        const k = pvzKeyOf(o);
        if (!k) { skipped++; return; }
        if (seen.has(k)) return;
        seen.add(k);
        list.push({ dpKey: k, name: pvzNameOf(o) });
        added++;
      });
      if (!arr.length || !added) break;
      const totalPages = data.totalPages ?? data.page?.totalPages;
      if (data.last === true || (typeof totalPages === 'number' && page + 1 >= totalPages)) break;
    }
    if (page >= PVZ_MAX_PAGES) partial = true;
    list.sort((a, b) => pvzCollator.compare(a.name || a.dpKey, b.name || b.dpKey));
    console.info(`[uzum-inv] PVZ: ${list.length}, sahifalar: ${page + 1}, kalitsiz: ${skipped}${partial ? ', TO\'LIQ EMAS' : ''}`);
    state.pvzList = list;
    state.pvzListAt = Date.now();
    state.pvzPartial = partial;
    return list;
  }

  // Sahifa tepasidagi matndan ro'yxatdagi nomni qidiradi (istalgan formatdagi nom uchun)
  function matchPvzOnPage(list) {
    const texts = [];
    for (const el of document.querySelectorAll('header *, nav *, div, button, span')) {
      if (insideOurUi(el) || el.children.length > 2) continue;
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.top > 80) continue;
      const text = (el.textContent || '').trim();
      if (text && text.length <= 60) texts.push(text);
    }
    const found = list.filter(p => {
      if (!p.name || p.name.length < 3) return false;
      const esc = p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?<![\\p{L}\\p{N}-])${esc}(?![\\p{L}\\p{N}-])`, 'iu');
      return texts.some(tx => re.test(tx));
    });
    return found.length === 1 ? found[0] : null;
  }

  async function runAutoDetect() {
    if (state.detecting) return false;
    state.detecting = true;
    state.detectStatus = 'busy';
    state.detectError = '';
    renderSetup();
    let pvz = '';
    let best = null;
    let errText = '';
    try {
      pvz = detectPvzName();
      if (!pvz) errText = t('pvzNotFound');
      let list = [];
      try {
        list = await fetchPvzList(true);
      } catch (e) {
        if (e && e.isAccessError) throw e;
        list = [];
      }
      const pageCount = readIssueCountStrict();
      const byName = (pvz ? list.find(p => normPvzName(p.name) === normPvzName(pvz)) : null) || matchPvzOnPage(list);
      if (byName) errText = '';
      if (byName && (await probeDpKey(byName.dpKey)).ok) {
        best = { key: byName.dpKey, name: byName.name || pvz, source: 'list' };
      }
      if (!best) {
        const cands = collectDpKeyCandidates().filter(k => !list.length || state.pvzPartial || list.some(p => p.dpKey === k));
        let top = null;
        for (const k of cands) {
          const r = await probeDpKey(k);
          if (!r.ok) continue;
          const score = r.exact && pageCount != null && r.total === pageCount ? 3 : (r.total || 0) > 0 ? 2 : 1;
          if (!top || score > top.score) top = { key: k, score };
          if (score === 3) break;
        }
        if (top) {
          const entry = list.find(p => p.dpKey === top.key);
          best = { key: top.key, name: (entry && entry.name) || pvz, source: entry ? 'list' : 'auto' };
        }
      }
      if (!best) errText = [errText, t('dpNotFound')].filter(Boolean).join('\n');
    } catch (e) {
      errText = (e && e.message) || t('dpNotFound');
    }
    state.activePvzName = best ? (best.name || pvz || 'PVZ ' + best.key) : pvz;
    state.dpKey = best ? best.key : '';
    state.pvzSource = best ? best.source : '';
    state.detecting = false;
    state.detectStatus = best ? 'ok' : 'fail';
    state.detectError = best ? '' : errText;
    updateSidePvz();
    renderSetup();
    if (!best) openPvzPicker();
    return !!best;
  }

  async function selectPvzManually(item) {
    if (!item || !item.dpKey || state.detecting || state.detectStatus === 'busy') return false;
    state.detectStatus = 'busy';
    state.detectError = '';
    renderSetup();
    let r = { ok: false };
    try {
      r = await probeDpKey(item.dpKey);
    } catch (e) {
      r = { ok: false, status: e && e.status };
    }
    if (!r.ok) {
      state.detectStatus = 'fail';
      state.detectError = t('pvzPickBad') + (r.status ? ` (HTTP ${r.status})` : '');
      renderSetup();
      return false;
    }
    state.dpKey = item.dpKey;
    state.activePvzName = item.name || 'PVZ ' + item.dpKey;
    state.pvzSource = 'manual';
    state.detectStatus = 'ok';
    state.detectError = '';
    closePvzPicker();
    updateSidePvz();
    renderSetup();
    showToast(`${state.activePvzName} (${state.dpKey})`, 'ok');
    return true;
  }

  let pvzShown = [];
  let pvzCursor = -1;

  function isPvzPickerOpen() {
    const p = $('u-pvz-picker');
    return !!p && p.style.display !== 'none';
  }

  function setPvzExpanded(open) {
    const p = $('u-pvz-picker');
    const b = $('u-pick-btn');
    if (p) p.style.display = open ? '' : 'none';
    if (b) b.setAttribute('aria-expanded', String(open));
  }

  async function openPvzPicker() {
    if (!$('u-pvz-picker')) return;
    setPvzExpanded(true);
    const q = $('u-picker-q');
    q.value = '';
    await loadPvzListForPicker();
    if (!isPvzPickerOpen() || state.screen !== 'start') return;
    q.focus({ preventScroll: true });
    const box = $('u-picker-list');
    const cur = box.querySelector('.uz-pvzitem.on');
    if (cur) box.scrollTop += cur.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2;
    $('u-pvz-dd').scrollIntoView({ block: 'start' });
  }

  function closePvzPicker() {
    setPvzExpanded(false);
  }

  function togglePvzPicker() {
    if (isPvzPickerOpen()) closePvzPicker();
    else openPvzPicker();
  }

  async function loadPvzListForPicker(force = false) {
    const box = $('u-picker-list');
    if (!box) return;
    if (force || !state.pvzList || state.pvzPartial) {
      box.innerHTML = `<div class="uz-none"><span class="uz-spin"></span> ${escHtml(t('pvzPickLoad'))}</div>`;
      $('u-picker-foot').textContent = '';
      try {
        await fetchPvzList(force);
      } catch (e) {
        box.innerHTML = `<div class="uz-empty">${escHtml(t('pvzPickFail'))}</div>`;
        return;
      }
    }
    renderPvzPicker($('u-picker-q').value);
  }

  function pvzGroupOf(p) {
    const m = String(p.name || '').match(/^\p{L}+/u);
    return m ? m[0].toUpperCase() : '';
  }

  function renderPvzPicker(q) {
    const box = $('u-picker-list');
    const foot = $('u-picker-foot');
    if (!box || !state.pvzList) return;
    const needle = String(q || '').trim().toLowerCase();
    const loose = normPvzName(needle);
    const groups = new Map();
    state.pvzList
      .filter(p => !needle || p.name.toLowerCase().includes(needle) || p.dpKey.toLowerCase().includes(needle) || (loose && normPvzName(p.name).includes(loose)))
      .forEach(p => {
        const g = pvzGroupOf(p);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(p);
      });
    const keys = [...groups.keys()].sort((a, b) => (!a) - (!b) || pvzCollator.compare(a, b));

    pvzShown = [];
    let html = '';
    keys.forEach(g => {
      const items = groups.get(g);
      html += `<div class="uz-dd-grp" role="presentation"><span>${escHtml(g || t('pvzOther'))}</span><span>${items.length}</span></div>`;
      items.forEach(p => {
        const on = p.dpKey === state.dpKey;
        html += `<button type="button" role="option" aria-selected="${on}" tabindex="-1" class="uz-pvzitem${on ? ' on' : ''}" data-i="${pvzShown.length}"><b>${escHtml(p.name || t('noName'))}</b><small>${escHtml(p.dpKey)}</small></button>`;
        pvzShown.push(p);
      });
    });
    box.innerHTML = html || `<div class="uz-empty">${escHtml(t('pvzPickEmpty'))}</div>`;
    box.scrollTop = 0;
    pvzCursor = needle && pvzShown.length ? 0 : -1;
    highlightPvz();
    const count = needle ? t('pvzShown', pvzShown.length, state.pvzList.length) : t('pvzCount', state.pvzList.length);
    foot.textContent = state.pvzPartial ? `${count} · ${t('pvzPartial')}` : count;
  }

  function highlightPvz() {
    const box = $('u-picker-list');
    if (!box) return;
    box.querySelectorAll('.uz-pvzitem').forEach(el => el.classList.toggle('cur', Number(el.getAttribute('data-i')) === pvzCursor));
  }

  function onPvzKeydown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!pvzShown.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      pvzCursor = pvzCursor < 0 ? (step > 0 ? 0 : pvzShown.length - 1) : (pvzCursor + step + pvzShown.length) % pvzShown.length;
      highlightPvz();
      const cur = $('u-picker-list').querySelector('.uz-pvzitem.cur');
      if (cur) cur.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (pvzShown[pvzCursor]) selectPvzManually(pvzShown[pvzCursor]);
    }
  }

  // ---------------------------------------------------------------- work timing
  const timing = { startedAt: 0, endedAt: 0, activeMs: 0, lastActivityAt: 0, running: false };

  function resetTiming() {
    timing.startedAt = 0;
    timing.endedAt = 0;
    timing.activeMs = 0;
    timing.lastActivityAt = 0;
    timing.running = false;
  }

  function startTiming() {
    const now = Date.now();
    timing.startedAt = now;
    timing.endedAt = 0;
    timing.activeMs = 0;
    timing.lastActivityAt = now;
    timing.running = true;
  }

  function markActivity() {
    if (!timing.running) return;
    const now = Date.now();
    timing.activeMs += Math.min(Math.max(0, now - timing.lastActivityAt), IDLE_LIMIT_MS);
    timing.lastActivityAt = now;
  }

  function finishTiming() {
    if (!timing.running) return;
    const now = Date.now();
    timing.activeMs += Math.min(Math.max(0, now - timing.lastActivityAt), IDLE_LIMIT_MS);
    timing.lastActivityAt = now;
    timing.endedAt = now;
    timing.running = false;
  }

  function timingSnapshot() {
    const now = Date.now();
    const endedAt = timing.running ? now : timing.endedAt;
    const tail = timing.running ? Math.min(Math.max(0, now - timing.lastActivityAt), IDLE_LIMIT_MS) : 0;
    return {
      startedAt: timing.startedAt,
      endedAt,
      totalMs: timing.startedAt && endedAt ? Math.max(0, endedAt - timing.startedAt) : 0,
      activeMs: timing.activeMs + tail
    };
  }

  // ---------------------------------------------------------------- sound
  let audioCtx = null;
  function beep(freq = 800, duration = 0.08, type = 'sine', forcePlay = false) {
    if ((!S.sound && !forcePlay) || S.volume <= 0) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const peak = 0.3 * Math.min(1, S.volume / 100);
      osc.type = type;
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      const t0 = audioCtx.currentTime;
      gain.gain.setValueAtTime(peak, t0);
      gain.gain.exponentialRampToValueAtTime(0.00001, t0 + duration);
      osc.start(t0);
      osc.stop(t0 + duration);
    } catch (e) {}
  }

  const soundOk = (f = false) => beep(1046, 0.07, 'sine', f);
  const soundCell = (f = false) => { beep(587, 0.08, 'sine', f); setTimeout(() => beep(880, 0.08, 'sine', f), 90); };
  const soundDuplicate = (f = false) => { beep(880, 0.05, 'sine', f); setTimeout(() => beep(880, 0.05, 'sine', f), 80); };
  const soundAcceptance = (f = false) => { beep(659, 0.08, 'sine', f); setTimeout(() => beep(659, 0.08, 'sine', f), 100); };
  const soundReturn = (f = false) => { beep(440, 0.12, 'sine', f); setTimeout(() => beep(349, 0.15, 'sine', f), 130); };
  const soundSurplus = (f = false) => beep(220, 0.25, 'sawtooth', f);
  const soundWms = (f = false) => { beep(740, 0.08, 'sine', f); setTimeout(() => beep(988, 0.1, 'sine', f), 90); };
  const soundSuccess = () => {
    beep(523, 0.08);
    setTimeout(() => beep(659, 0.08), 90);
    setTimeout(() => beep(784, 0.08), 180);
    setTimeout(() => beep(1046, 0.16), 270);
  };

  // ---------------------------------------------------------------- state
  const state = {
    activePvzName: '',
    dpKey: '',
    detectStatus: 'idle',
    detectError: '',
    detecting: false,
    loading: false,
    totalOrdersCount: 0,
    totalPlanUnits: 0,
    totalScannedUnits: 0,
    ordersMap: {},
    codeToOrderId: {},
    skuIndex: {},
    factGlobal: {},
    planCellUnits: {},
    factCellUnits: {},
    acceptanceScans: {},
    returnScans: {},
    foreignScans: {},
    wmsScans: {},
    productByCode: {},
    skuMissingCache: new Set(),
    pvzList: null,
    pvzListAt: 0,
    pvzPartial: false,
    pvzSource: '',
    deliveredIndex: null,
    acceptanceIndex: null,
    deliveredAt: 0,
    deliveredLoading: null,
    scannedHistory: [],
    lookupCache: new Map(),
    activeCell: null,
    screen: 'start',
    workScreen: 'start',
    lastReport: null,
    savedInSession: false,
    enriching: false
  };

  function resetInventoryState() {
    state.totalOrdersCount = 0;
    state.totalPlanUnits = 0;
    state.totalScannedUnits = 0;
    state.ordersMap = {};
    state.codeToOrderId = {};
    state.skuIndex = {};
    state.factGlobal = {};
    state.planCellUnits = {};
    state.factCellUnits = {};
    state.acceptanceScans = {};
    state.returnScans = {};
    state.foreignScans = {};
    state.wmsScans = {};
    state.productByCode = {};
    state.skuMissingCache = new Set();
    state.deliveredIndex = null;
    state.deliveredAt = 0;
    state.deliveredFailAt = 0;
    state.acceptanceIndex = null;
    state.acceptanceAt = 0;
    state.acceptanceFailAt = 0;
    state.scannedHistory = [];
    state.lookupCache = new Map();
    state.activeCell = null;
    state.lastReport = null;
    state.savedInSession = false;
    state.enriching = false;
  }

  // ---------------------------------------------------------------- WMS lookups
  async function deepLookupShipmentStatus(code) {
    const cleanKey = 'deep:' + String(code).trim();
    if (state.lookupCache.has(cleanKey)) return state.lookupCache.get(cleanKey);

    let headers;
    try { headers = authHeaders(); } catch (e) { return null; }
    const dpKey = state.dpKey;
    if (!dpKey) return null;

    const cleanCode = encodeURIComponent(String(code).trim());
    const needle = String(code).trim().toLowerCase();
    const candidateUrls = [
      `${API}/shipments/search?code=${cleanCode}&dpKey=${dpKey}`,
      `${API}/search-shipments?code=${cleanCode}&dpKey=${dpKey}`
    ];

    let result = null;
    for (const url of candidateUrls) {
      try {
        const data = await fetchJson(url, headers, 8000, 0);
        const str = JSON.stringify(data).toLowerCase();
        if (!str.includes(needle)) continue;
        if (str.includes('отгрузк') || str.includes('завершен') || str.includes('возврат') || str.includes('return') || str.includes('cancel')) {
          const rawObj = Array.isArray(data) ? data[0] : (data.shipment?.[0] || data.returns?.[0] || data.content?.[0] || data);
          result = { type: 'RETURN', orderId: normOrderId(rawObj) || '', statusText: t('statusReturn') };
          break;
        }
      } catch (e) {
        if (e && e.isAccessError) break;
      }
    }
    state.lookupCache.set(cleanKey, result);
    return result;
  }

  async function fetchSkuBasic(code) {
    const data = await fetchJson(`${API_SKU}?barcode=${encodeURIComponent(code)}`, authHeaders(), 8000, 0);
    const p = Array.isArray(data) ? data[0] : data;
    if (!p || typeof p !== 'object' || p.id == null) return null;
    return {
      id: String(p.id),
      productId: p.productId,
      title: p.title || p.fullName || '',
      fullName: p.fullName || '',
      description: p.description || '',
      imageUrl: extractImageUrl(p),
      sellPrice: p.sellPrice,
      qtyAvailable: p.quantityAvailable,
      barcode: code
    };
  }

  async function searchWmsRows(baseUrl, code) {
    if (!state.dpKey) throw new Error('dpKey aniqlanmagan');
    const hdr = Object.assign({}, authHeaders(), { 'content-type': 'application/json' });
    const body = JSON.stringify({ barcode: String(code), dpKey: String(state.dpKey) });
    const data = await fetchJson(`${baseUrl}?page=0&size=${DELIVERED_PAGE}`, hdr, 15000, 1, { method: 'POST', body });
    return Array.isArray(data) ? data : ((data && data.content) || []);
  }

  function wmsErrText(e) {
    if (!e) return 'unknown';
    if (e.name === 'AbortError') return 'timeout';
    const body = e.body ? ' → ' + e.body : '';
    return String(e.message || e) + body;
  }

  async function lookupWms(code) {
    const key = 'wms:' + code;
    const cached = state.lookupCache.get(key);
    if (cached && Date.now() - cached._at < DELIVERED_TTL) return cached;

    let delivRows = [];
    let accRows = [];
    let dErr = '';
    let aErr = '';
    try { delivRows = await searchWmsRows(API_DELIVERED, code); } catch (e) { dErr = wmsErrText(e); }
    try { accRows = await searchWmsRows(API_ACCEPTANCE, code); } catch (e) { aErr = wmsErrText(e); }

    if (!delivRows.length && !accRows.length && (dErr || aErr)) {
      const reasons = [];
      if (dErr) reasons.push('delivered: ' + dErr);
      if (aErr) reasons.push('acceptance: ' + aErr);
      return { failed: true, reasons };
    }

    let product = null;
    try { product = await fetchSkuBasic(code); } catch (e) { product = null; }
    if (product) state.productByCode[code] = product;

    const byCargo = delivRows.concat(accRows).some(r => String(r.cargoPlaceBarcode || '') === String(code));
    const res = { product, delivered: delivRows, accepted: accRows, byCargo, _at: Date.now() };
    state.lookupCache.set(key, res);
    return res;
  }

  function imgOf(code) {
    const p = state.productByCode[code];
    return (p && p.imageUrl) || '';
  }

  function productTitle(code) {
    const p = state.productByCode[code];
    return (p && p.title) || '';
  }

  function pickOrderFromRows(rows, cell) {
    const nc = normCell(cell);
    let fallback = null;
    for (const r of rows) {
      const oid = String(r.b2cOrderId ?? '');
      const o = state.ordersMap[oid];
      if (!o) continue;
      if ((state.factGlobal[oid] || 0) >= o.planQty) continue;
      const cellMatch = Object.keys(o.cells).some(c => normCell(c) === nc) || normCell(String(r.cellId ?? '')) === nc;
      if (cellMatch) return oid;
      if (!fallback) fallback = oid;
    }
    return fallback;
  }

  // Kamomad buyurtmalari uchun WMS dan nom va rasm yuklash (kesh + parallel 5 oqim)
  let enrichRunId = 0;
  async function enrichShortageProducts(report, opts = {}) {
    if (!report || !Array.isArray(report.pureShortages) || !report.pureShortages.length) return;
    if (!S.loadShortageDetails && !opts.force) return;
    if (!findTokenAnywhere()) return;

    const myRun = ++enrichRunId;
    const toFetch = [];
    const seenSku = new Set();

    report.pureShortages.forEach(s => {
      const items = Array.isArray(s.items) ? s.items : [];
      items.forEach(it => {
        if (!it.sku || !isRealLookupBarcode(it.sku)) return;
        const cached = state.productByCode[it.sku];
        if (cached) {
          if (!it.title && cached.title) it.title = cached.title;
          if (!it.imageUrl && cached.imageUrl) it.imageUrl = cached.imageUrl;
          return;
        }
        if ((!it.title || !it.imageUrl) && !state.skuMissingCache.has(it.sku) && !seenSku.has(it.sku)) {
          seenSku.add(it.sku);
          toFetch.push(it.sku);
        }
      });
      syncShortageSummary(s);
    });

    if (opts.onRow) report.pureShortages.forEach((s, idx) => opts.onRow(s, idx));
    if (!toFetch.length) {
      if (opts.onStatus) opts.onStatus(toFetch.length, toFetch.length, true);
      return;
    }

    state.enriching = true;
    let done = 0;
    const total = toFetch.length;
    if (opts.onStatus) opts.onStatus(0, total, false);

    let cursor = 0;
    const worker = async () => {
      while (cursor < total) {
        if (opts.liveOnly && myRun !== enrichRunId) return;
        const sku = toFetch[cursor++];
        let p = null;
        try { p = await fetchSkuBasic(sku); } catch (e) { p = null; }
        if (p) {
          state.productByCode[sku] = p;
        } else {
          state.skuMissingCache.add(sku);
        }
        done++;
        report.pureShortages.forEach((s, idx) => {
          let changed = false;
          const items = Array.isArray(s.items) ? s.items : [];
          items.forEach(it => {
            if (it.sku !== sku || !p) return;
            if (!it.title && p.title) { it.title = p.title; changed = true; }
            if (!it.imageUrl && p.imageUrl) { it.imageUrl = p.imageUrl; changed = true; }
          });
          // ordersMap ni ham yangilaymiz
          const ord = state.ordersMap[s.orderId];
          if (ord && Array.isArray(ord.itemSkus) && p) {
            ord.itemSkus.forEach(it => {
              if (it.sku !== sku) return;
              if (!it.title && p.title) it.title = p.title;
              if (!it.imageUrl && p.imageUrl) it.imageUrl = p.imageUrl;
            });
          }
          if (changed) {
            syncShortageSummary(s);
            if (opts.onRow && (!opts.liveOnly || myRun === enrichRunId)) opts.onRow(s, idx);
          }
        });
        if (opts.onStatus && (!opts.liveOnly || myRun === enrichRunId)) opts.onStatus(done, total, done >= total);
      }
    };

    await Promise.all([worker(), worker(), worker(), worker(), worker()]);
    if (myRun === enrichRunId) state.enriching = false;
  }

  function syncShortageSummary(s) {
    const items = Array.isArray(s.items) ? s.items : [];
    const titles = [];
    const seenT = new Set();
    let img = s.imageUrl || '';
    items.forEach(it => {
      if (it.title && !seenT.has(it.title)) { seenT.add(it.title); titles.push(it.title); }
      if (!img && it.imageUrl) img = it.imageUrl;
    });
    if (titles.length) s.title = titles.join(' / ');
    if (img) s.imageUrl = img;
  }

  // ---------------------------------------------------------------- load data
  async function loadInventoryData(dpKey, onProgress) {
    onProgress(t('loadAuth'));
    authHeaders();

    let page = 0;
    const size = 100;
    const orderHeaders = [];
    const seenKeys = new Set();
    onProgress(t('loadList', dpKey));

    while (page < 500) {
      const data = await fetchJson(
        `${API_V3}/orders?page=${page}&size=${size}&status=DELIVERED%2CTEMP_DELIVERED&deliveryPointKey=${encodeURIComponent(dpKey)}&sortField=accepted_date&direction=ASC`,
        authHeaders(), 30000, 2
      );
      const content = Array.isArray(data) ? data : (data.content || []);
      content.forEach(o => {
        const key = normOrderId(o);
        if (!key || seenKeys.has(key)) return;
        seenKeys.add(key);
        orderHeaders.push(o);
      });
      const last = Array.isArray(data) ? content.length < size : (typeof data.last === 'boolean' ? data.last : content.length < size);
      page++;
      onProgress(t('loadCollected', orderHeaders.length));
      if (last || content.length === 0) break;
    }

    resetInventoryState();
    state.dpKey = dpKey;
    state.totalOrdersCount = orderHeaders.length;

    const headerMap = {};
    orderHeaders.forEach(h => { headerMap[normOrderId(h)] = h; });
    const orderIds = orderHeaders.map(h => normOrderId(h));

    const itemIds = orderIds.filter(id => isItemable(headerMap[id]));
    const chunkSize = 25;
    const itemsMap = {};
    let failedOrders = 0;

    for (let i = 0; i < itemIds.length; i += chunkSize) {
      const slice = itemIds.slice(i, i + chunkSize);
      onProgress(t('loadItems', Math.min(i + chunkSize, itemIds.length), itemIds.length));
      try {
        const r = await fetchJson(`${API}/b2c-orders/items?b2cOrderId=${slice.join(',')}`, authHeaders(), 30000, 2);
        const arr = Array.isArray(r) ? r : (r.content || []);
        arr.forEach(o => {
          const id = normOrderId(o);
          if (id) itemsMap[id] = o;
        });
      } catch (e) {
        if (e && e.isAccessError) throw e;
        failedOrders += slice.length;
      }
    }

    orderIds.forEach(orderIdStr => {
      const header = headerMap[orderIdStr] || {};
      const withItems = itemsMap[orderIdStr] || {};
      const isBank = isBankOrder(header);

      const pidStr = pickPartnerPid(
        normPid(header), normPid(withItems),
        findPartnerFullId(header), findPartnerFullId(withItems),
        normBarcode(header), normBarcode(withItems)
      ) || normPid(header) || normPid(withItems);
      const barcodeStr = normBarcode(header) || normBarcode(withItems);
      const pidShown = pidStr || (isBank ? barcodeStr : orderIdStr);
      const customer = header.customer || withItems.customer || {};
      const kinfo = detectKind(header, withItems, pidStr, barcodeStr);

      const uniq = new Set();
      uniq.add(orderIdStr);
      if (!isBank) {
        uniq.add(orderIdStr.padStart(10, '0'));
        uniq.add(`10-${orderIdStr.padStart(10, '0')}-1`);
      }
      if (pidStr) uniq.add(pidStr);
      if (barcodeStr) {
        uniq.add(barcodeStr);
        const m = barcodeStr.match(/^10-(\d{10})-\d+$/);
        if (m) {
          uniq.add(m[1]);
          uniq.add(String(parseInt(m[1], 10)));
        }
      }
      const addCargo = arr => {
        if (!Array.isArray(arr)) return;
        arr.forEach(c => {
          const code = typeof c === 'object' ? c?.barcode : c;
          if (!code) return;
          const s = String(code).trim();
          uniq.add(s);
          const m = s.match(/^10-(\d{10})-\d+$/);
          if (m) uniq.add(String(parseInt(m[1], 10)));
        });
      };
      addCargo(header.cargoPlaceBarcodes);
      addCargo(header.cargoPlaces);
      addCargo(withItems.cargoPlaceBarcodes);
      addCargo(withItems.cargoPlaces);

      const skuCodes = new Set();
      const items = withItems.items || header.items || [];
      const cells = {};
      let itemsQty = 0;
      const itemSkus = [];

      items.forEach(it => {
        const qty = Number(it.amount) > 0 ? Number(it.amount) : 1;
        const cell = extractCell(it, withItems, header);
        itemsQty += qty;
        cells[cell] = (cells[cell] || 0) + qty;
        const sku = String(it.skuBarcode || it.barcode || '').trim();
        const itemTitle = extractItemTitle(it);
        const itemImg = extractImageUrl(it);
        if (sku) {
          skuCodes.add(sku);
          itemSkus.push({ sku, qty, title: itemTitle, imageUrl: itemImg });
          if (itemTitle || itemImg) {
            const prev = state.productByCode[sku] || {};
            state.productByCode[sku] = {
              id: prev.id || String(it.skuId ?? sku),
              productId: prev.productId || it.productId,
              title: prev.title || itemTitle,
              fullName: prev.fullName || itemTitle,
              description: prev.description || '',
              imageUrl: prev.imageUrl || itemImg,
              sellPrice: prev.sellPrice ?? it.sellPrice ?? it.price,
              qtyAvailable: prev.qtyAvailable,
              barcode: sku
            };
          }
        } else if (itemTitle || itemImg) {
          itemSkus.push({ sku: '', qty, title: itemTitle, imageUrl: itemImg });
        }
        if (it.barcode) skuCodes.add(String(it.barcode).trim());
        if (it.sellerBarcode) skuCodes.add(String(it.sellerBarcode).trim());
        if (Array.isArray(it.barcodes)) it.barcodes.forEach(b => b && skuCodes.add(String(b).trim()));
      });

      if (itemsQty === 0) itemsQty = 1;
      if (Object.keys(cells).length === 0) cells[extractCell(header, withItems)] = itemsQty;

      const realCells = Object.keys(cells).filter(c => !isNoCell(c));
      state.ordersMap[orderIdStr] = {
        orderId: orderIdStr,
        pid: pidShown,
        kind: kinfo.kind,
        tag: kinfo.tag,
        cells,
        expectedCell: realCells.join(', ') || NO_CELL,
        customer,
        planQty: itemsQty,
        itemSkus,
        scannedCodes: new Set()
      };
      state.factGlobal[orderIdStr] = 0;

      uniq.forEach(a => {
        skuCodes.delete(a);
        state.codeToOrderId[a] = orderIdStr;
      });
      skuCodes.forEach(s => {
        if (!state.skuIndex[s]) state.skuIndex[s] = [];
        state.skuIndex[s].push(orderIdStr);
      });
      Object.entries(cells).forEach(([cell, qty]) => {
        if (!state.planCellUnits[cell]) state.planCellUnits[cell] = {};
        state.planCellUnits[cell][orderIdStr] = (state.planCellUnits[cell][orderIdStr] || 0) + qty;
      });
      state.totalPlanUnits += itemsQty;
    });

    Object.keys(state.planCellUnits).forEach(c => { state.factCellUnits[c] = {}; });

    if (failedOrders > 0 && !confirm(t('confirmFailed', failedOrders))) {
      resetInventoryState();
      throw new Error(t('errLoadCancelled'));
    }
  }

  // ---------------------------------------------------------------- scanning
  function resolveBarcode(code, cell) {
    code = code.trim();
    if (!code) return null;
    if (state.codeToOrderId[code]) return { orderId: state.codeToOrderId[code], viaSku: false };

    const mCargo = code.match(/^10-(\d{10})-\d+$/);
    if (mCargo) {
      const extractedId = String(parseInt(mCargo[1], 10));
      if (state.ordersMap[extractedId]) return { orderId: extractedId, viaSku: false };
    }
    if (/^\d{8,12}$/.test(code)) {
      const cleanNum = String(parseInt(code, 10));
      if (state.ordersMap[cleanNum]) return { orderId: cleanNum, viaSku: false };
    }

    const candidates = state.skuIndex[code];
    if (candidates && candidates.length) {
      const remaining = candidates.filter(id => (state.factGlobal[id] || 0) < state.ordersMap[id].planQty);
      if (remaining.length === 0) return { orderId: candidates[0], viaSku: true, full: true };
      const onCell = remaining.find(id => state.ordersMap[id].cells[cell]);
      return { orderId: onCell || remaining[0], viaSku: true };
    }

    for (const [knownCode, orderId] of Object.entries(state.codeToOrderId)) {
      if (knownCode.length >= 8 && code.startsWith(knownCode)) return { orderId, viaSku: false };
    }
    return null;
  }

  function canonicalCell(code) {
    const k = Object.keys(state.planCellUnits).find(c => normCell(c) === normCell(code));
    return k || code;
  }

  function looksLikeCell(code) {
    if (Object.keys(state.planCellUnits).some(c => normCell(c) === normCell(code))) return true;
    if (state.codeToOrderId[code] || state.skuIndex[code]) return false;
    if (PARTNER_RE.test(code)) return false;
    if (/^10-\d{10}-\d+$/.test(code)) return false;
    if (/^UZUM-BANK-/i.test(code)) return false;
    if (/^\d{8,}$/.test(code)) return false;
    return code.length <= 12;
  }

  let scanChain = Promise.resolve();
  function enqueueScan(code) {
    scanChain = scanChain.then(() => processScan(code)).catch(e => console.error('scan error', e));
  }

  async function processScan(raw) {
    const code = String(raw || '').trim();
    if (!code) return;

    if (looksLikeCell(code)) {
      state.activeCell = canonicalCell(code);
      if (!state.factCellUnits[state.activeCell]) state.factCellUnits[state.activeCell] = {};
      soundCell();
      updateScannerUI(code, 'CELL', t('hintScanItems'), null, true);
      return;
    }

    const cell = state.activeCell;
    if (!cell) {
      soundSurplus();
      updateScannerUI(code, 'INFO', t('msgNeedCell'), null, true);
      return;
    }

    const resolved = resolveBarcode(code, cell);
    if (resolved) {
      const { orderId, viaSku, full } = resolved;
      const order = state.ordersMap[orderId];
      const alreadyFull = full || (state.factGlobal[orderId] || 0) >= order.planQty;
      if ((!viaSku && order.scannedCodes.has(code)) || alreadyFull) {
        soundDuplicate();
        updateScannerUI(code, 'INFO', t('msgAlreadyFull', order.pid || orderId), state.productByCode[code] || null, true);
        return;
      }
      if (!state.factCellUnits[cell]) state.factCellUnits[cell] = {};
      if (!viaSku) order.scannedCodes.add(code);
      state.factCellUnits[cell][orderId] = (state.factCellUnits[cell][orderId] || 0) + 1;
      state.factGlobal[orderId] = (state.factGlobal[orderId] || 0) + 1;
      state.totalScannedUnits++;
      state.scannedHistory.push({ cell, code, type: 'ORDER', orderId });
      soundOk();
      const prod = state.productByCode[code] || (order.itemSkus && order.itemSkus[0] && order.itemSkus[0].sku ? state.productByCode[order.itemSkus[0].sku] : null);
      updateScannerUI(code, 'OK', t('msgAccepted', order.pid || orderId, order.customer?.firstName || ''), prod || null, true);
      return;
    }

    updateScannerUI(code, 'SEARCH', t('msgSearching'), null, false);

    const info = S.autoLookup ? await lookupWms(code) : null;

    if (info && info.failed) {
      soundDuplicate();
      console.warn('[uzum-inv] WMS xato', code, info.reasons);
      updateScannerUI(code, 'INFO', t('msgWmsFailed') + ' ' + (info.reasons || []).join(' | '), null, true);
      return;
    }

    if (info && info.delivered.length) {
      const oid = pickOrderFromRows(info.delivered, cell);
      if (oid) {
        const order = state.ordersMap[oid];
        if (!state.factCellUnits[cell]) state.factCellUnits[cell] = {};
        state.factCellUnits[cell][oid] = (state.factCellUnits[cell][oid] || 0) + 1;
        state.factGlobal[oid] = (state.factGlobal[oid] || 0) + 1;
        state.totalScannedUnits++;
        state.scannedHistory.push({ cell, code, type: 'ORDER', orderId: oid, viaWms: true });
        soundOk();
        updateScannerUI(code, 'OK', t('msgWmsMatched', order.pid || oid, (info.product && info.product.title) || ''), info.product || null, true);
        return;
      }
    }

    if (info && info.accepted.length) {
      if (!state.acceptanceScans[cell]) state.acceptanceScans[cell] = {};
      const prev = state.acceptanceScans[cell][code];
      if (info.byCargo && prev) {
        soundDuplicate();
        updateScannerUI(code, 'INFO', t('msgAcceptanceDup'), info.product || null, true);
        return;
      }
      const row = info.accepted[0];
      if (prev) {
        prev.count++;
      } else {
        state.acceptanceScans[cell][code] = { orderId: String(row.b2cOrderId ?? ''), statusText: t('statusAcceptance'), count: 1 };
      }
      state.totalScannedUnits++;
      state.scannedHistory.push({ cell, code, type: 'ACCEPTANCE' });
      soundAcceptance();
      updateScannerUI(code, 'ACCEPTANCE', t('msgAcceptanceHint'), info.product || null, true);
      return;
    }

    if (info && info.delivered.length) {
      const inList = info.delivered.some(r => state.ordersMap[String(r.b2cOrderId)]);
      if (!state.wmsScans[cell]) state.wmsScans[cell] = {};
      const w = state.wmsScans[cell][code] ||
        (state.wmsScans[cell][code] = { count: 0, rows: info.delivered, product: info.product || null, inList });
      w.count++;
      state.totalScannedUnits++;
      state.scannedHistory.push({ cell, code, type: 'WMS' });
      soundWms();
      updateScannerUI(code, 'WMS', inList ? t('msgWmsFull') : t('msgWmsUnlisted'), info.product || null, true);
      return;
    }

    const deep = S.autoLookup ? await deepLookupShipmentStatus(code) : null;
    if (deep && deep.type === 'RETURN') {
      if (!state.returnScans[cell]) state.returnScans[cell] = {};
      if (state.returnScans[cell][code]) {
        soundDuplicate();
        updateScannerUI(code, 'INFO', t('msgReturnDup'), null, true);
        return;
      }
      state.returnScans[cell][code] = { orderId: deep.orderId, statusText: deep.statusText, count: 1 };
      state.totalScannedUnits++;
      state.scannedHistory.push({ cell, code, type: 'RETURN' });
      soundReturn();
      updateScannerUI(code, 'RETURN', t('msgReturnHint'), (info && info.product) || null, true);
      return;
    }

    if (!state.foreignScans[cell]) state.foreignScans[cell] = {};
    state.foreignScans[cell][code] = (state.foreignScans[cell][code] || 0) + 1;
    state.totalScannedUnits++;
    state.scannedHistory.push({ cell, code, type: 'FOREIGN' });
    soundSurplus();
    updateScannerUI(code, 'FOREIGN', info && info.product ? t('msgForeignKnown') : t('msgForeignHint'), (info && info.product) || null, true);
  }

  function undoLastScan() {
    if (state.scannedHistory.length === 0) {
      updateScannerUI(null, 'INFO', t('msgNothingToUndo'), null, true);
      return;
    }
    const last = state.scannedHistory.pop();
    state.totalScannedUnits = Math.max(0, state.totalScannedUnits - 1);

    if (last.type === 'ORDER') {
      const order = state.ordersMap[last.orderId];
      if (order) order.scannedCodes.delete(last.code);
      state.factGlobal[last.orderId] = Math.max(0, (state.factGlobal[last.orderId] || 0) - 1);
      const cf = state.factCellUnits[last.cell];
      if (cf && cf[last.orderId]) {
        cf[last.orderId]--;
        if (cf[last.orderId] <= 0) delete cf[last.orderId];
      }
    } else if (last.type === 'ACCEPTANCE') {
      const a = state.acceptanceScans[last.cell] && state.acceptanceScans[last.cell][last.code];
      if (a) {
        a.count--;
        if (a.count <= 0) delete state.acceptanceScans[last.cell][last.code];
      }
    } else if (last.type === 'RETURN') {
      if (state.returnScans[last.cell]) delete state.returnScans[last.cell][last.code];
    } else if (last.type === 'FOREIGN') {
      const f = state.foreignScans[last.cell];
      if (f && f[last.code]) {
        f[last.code]--;
        if (f[last.code] <= 0) delete f[last.code];
      }
    } else if (last.type === 'WMS') {
      const w = state.wmsScans[last.cell] && state.wmsScans[last.cell][last.code];
      if (w) {
        w.count--;
        if (w.count <= 0) delete state.wmsScans[last.cell][last.code];
      }
    }
    updateScannerUI(null, 'INFO', t('msgUndone', last.code), null, false);
  }

  // ---------------------------------------------------------------- report
  function foundCellsOf(orderId) {
    const res = [];
    Object.keys(state.factCellUnits).forEach(cell => {
      const q = state.factCellUnits[cell][orderId] || 0;
      if (q > 0) res.push({ cell, qty: q });
    });
    return res;
  }

  function buildReport() {
    const report = {
      pureShortages: [], mismatchedCells: [], inAcceptance: [], canceledReturns: [],
      pureSurplus: [], wmsUnlisted: [], partnerOrders: [],
      totalShortageUnits: 0, totalMismatchUnits: 0, totalAcceptanceUnits: 0,
      totalReturnUnits: 0, totalSurplusUnits: 0, totalPartnerUnits: 0, totalWmsUnits: 0
    };
    const skuOf = order => (order.itemSkus.length && order.itemSkus[0].sku ? order.itemSkus[0].sku : `10-${order.orderId.padStart(10, '0')}-1`);

    Object.entries(state.ordersMap).forEach(([orderId, order]) => {
      const fact = state.factGlobal[orderId] || 0;
      const short = Math.max(0, order.planQty - fact);
      const found = foundCellsOf(orderId);
      const hasCells = !Object.keys(order.cells).every(isNoCell);

      const misByCell = [];
      if (hasCells) {
        found.forEach(f => {
          const extra = f.qty - (order.cells[f.cell] || 0);
          if (extra > 0) misByCell.push({ cell: f.cell, count: extra });
        });
      }
      const misQty = misByCell.reduce((a, m) => a + m.count, 0);
      const base = {
        orderId, pid: order.pid, kind: order.kind, tag: order.tag,
        sku: skuOf(order), expectedCell: order.expectedCell,
        customer: safeCustomer(order.customer)
      };

      if (order.kind === 'PARTNER') {
        let status = 'OK';
        if (short > 0 && misQty > 0) status = 'BOTH';
        else if (short > 0) status = 'SHORT';
        else if (misQty > 0) status = 'MIS';
        if (status !== 'OK') report.totalPartnerUnits += short + misQty;
        report.partnerOrders.push({ ...base, planQty: order.planQty, factQty: fact, short, misQty, status, found });
        return;
      }
      if (short > 0) {
        const items = (order.itemSkus || []).slice(0, 6).map(it => {
          const cached = it.sku ? state.productByCode[it.sku] : null;
          return {
            sku: it.sku || '',
            qty: it.qty || 1,
            title: it.title || (cached && cached.title) || '',
            imageUrl: it.imageUrl || (cached && cached.imageUrl) || ''
          };
        });
        const shObj = {
          ...base,
          missingCount: short,
          items,
          title: '',
          imageUrl: ''
        };
        syncShortageSummary(shObj);
        report.totalShortageUnits += short;
        report.pureShortages.push(shObj);
      }
      misByCell.forEach(m => {
        report.totalMismatchUnits += m.count;
        report.mismatchedCells.push({ ...base, count: m.count, actualCell: m.cell });
      });
    });

    const prio = { BOTH: 0, SHORT: 1, MIS: 2, OK: 3 };
    report.partnerOrders.sort((a, b) => (prio[a.status] - prio[b.status]) || String(a.pid).localeCompare(String(b.pid)));

    Object.entries(state.acceptanceScans).forEach(([cell, items]) => {
      Object.entries(items).forEach(([code, d]) => {
        report.totalAcceptanceUnits += d.count;
        report.inAcceptance.push({ code, orderId: d.orderId, foundCell: cell, count: d.count, statusText: d.statusText, title: productTitle(code), imageUrl: imgOf(code) });
      });
    });
    Object.entries(state.returnScans).forEach(([cell, items]) => {
      Object.entries(items).forEach(([code, d]) => {
        report.totalReturnUnits += d.count;
        report.canceledReturns.push({ code, orderId: d.orderId, foundCell: cell, count: d.count, statusText: d.statusText, title: productTitle(code) });
      });
    });
    Object.entries(state.foreignScans).forEach(([cell, items]) => {
      Object.entries(items).forEach(([code, qty]) => {
        report.totalSurplusUnits += qty;
        report.pureSurplus.push({ code, qty, foundCell: cell, title: productTitle(code) });
      });
    });
    Object.entries(state.wmsScans).forEach(([cell, items]) => {
      Object.entries(items).forEach(([code, d]) => {
        report.totalWmsUnits += d.count;
        const seen = new Set();
        const refs = [];
        d.rows.forEach(r => {
          const oid = String(r.b2cOrderId);
          if (seen.has(oid)) return;
          seen.add(oid);
          refs.push({ orderId: oid, cellId: String(r.cellId ?? ''), status: r.status || '' });
        });
        report.wmsUnlisted.push({ code, foundCell: cell, count: d.count, title: productTitle(code), inList: d.inList, refs, imageUrl: imgOf(code) });
      });
    });

    state.lastReport = report;
    return report;
  }

  // ---------------------------------------------------------------- telegram
  function buildTelegramText(entry) {
    const s = entry.stats || {};
    const tm = entry.timing || { totalMs: 0, activeMs: 0 };
    return [
      t('tgTitle'),
      t('tgVersion', VERSION),
      t('tgPvz', entry.pvzName, entry.dpKey),
      t('tgDate', entry.date, entry.time),
      t('tgAuditor', entry.auditor),
      '',
      t('tgOrders', s.totalOrders ?? 0),
      t('tgPlan', s.totalPlanUnits ?? 0),
      t('tgFact', s.totalScanned ?? 0),
      t('tgTime', fmtDur(tm.totalMs), fmtDur(tm.activeMs)),
      '',
      t('tgShort', s.shortageCount ?? 0, s.shortageUnits ?? 0),
      t('tgMis', s.mismatchCount ?? 0, s.mismatchUnits ?? 0),
      t('tgAcc', s.acceptanceCount ?? 0, s.acceptanceUnits ?? 0),
      t('tgRet', s.returnCount ?? 0, s.returnUnits ?? 0),
      t('tgSur', s.surplusCount ?? 0, s.surplusUnits ?? 0),
      t('tgPartner', s.partnerCount ?? 0, s.partnerUnits ?? 0)
    ].join('\n');
  }

  function checkTelegramConfigSync() {
    const token = getTgToken();
    if (!token) return t('tgNeedToken');
    if (!TG_TOKEN_RE.test(token)) return t('tgBadToken', TG_BOT_PREFIX);
    if (!getTgChats().length) return t('tgNeedChat');
    if (getTgChats().some(c => !TG_CHAT_RE.test(c))) return t('tgBadChat');
    return '';
  }

  async function verifyTelegramBot() {
    const syncErr = checkTelegramConfigSync();
    if (syncErr) return { ok: false, error: syncErr };
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(`https://api.telegram.org/bot${getTgToken()}/getMe`, { signal: ctrl.signal });
      clearTimeout(timer);
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || !j.ok) return { ok: false, error: t('tgCheckFail') };
      return { ok: true, username: (j.result && (j.result.username || j.result.first_name)) || 'bot' };
    } catch (e) {
      return { ok: false, error: t('tgCheckFail') };
    }
  }

  async function checkTelegramConfig() {
    const r = await verifyTelegramBot();
    return r.ok ? '' : r.error;
  }

  async function sendTgDocTo(token, chatId, blob, filename, caption) {
    const url = `https://api.telegram.org/bot${token}/sendDocument`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const form = new FormData();
        form.append('chat_id', chatId);
        form.append('caption', String(caption || '').slice(0, 1024));
        form.append('document', blob, filename);
        const res = await fetch(url, { method: 'POST', body: form, signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok) return true;
      } catch (e) {
        clearTimeout(timer);
      }
    }
    return false;
  }

  async function sendTelegramReport(blob, filename, caption) {
    const token = getTgToken();
    const chats = getTgChats();
    if (!TG_TOKEN_RE.test(token) || !chats.length) return 0;
    const results = await Promise.all(chats.map(id => sendTgDocTo(token, id, blob, filename, caption)));
    return results.filter(Boolean).length;
  }

  // ---------------------------------------------------------------- xlsx (kutubxonasiz)
  function createRealXlsxBlob(sheets, media) {
    const mediaList = Array.isArray(media) ? media : [];
    const encoder = new TextEncoder();
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[i] = c;
    }
    function getCrc(bytes) {
      let c = 0xFFFFFFFF;
      for (let i = 0; i < bytes.length; i++) c = (c >>> 8) ^ crcTable[(c ^ bytes[i]) & 0xFF];
      return (c ^ 0xFFFFFFFF) >>> 0;
    }
    function colName(n) {
      let s = '';
      while (n >= 0) {
        s = String.fromCharCode((n % 26) + 65) + s;
        n = Math.floor(n / 26) - 1;
      }
      return s;
    }
    function esc(str) {
      if (str == null) return '';
      return String(str)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    const HDR = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

    const drawingNoOf = {};
    let drawingCount = 0;
    sheets.forEach((s, idx) => { if (s.images && s.images.length) drawingNoOf[idx] = ++drawingCount; });

    const files = [];
    let ct = `${HDR}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`;
    if (mediaList.length) ct += `<Default Extension="png" ContentType="image/png"/>`;
    ct += `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`;
    sheets.forEach((_, idx) => { ct += `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`; });
    Object.values(drawingNoOf).forEach(dn => { ct += `<Override PartName="/xl/drawings/drawing${dn}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`; });
    ct += `</Types>`;
    files.push({ name: '[Content_Types].xml', data: ct });
    files.push({
      name: '_rels/.rels',
      data: `${HDR}<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    });

    let wbRels = `${HDR}<Relationships xmlns="${PKG_REL_NS}">`;
    sheets.forEach((_, idx) => { wbRels += `<Relationship Id="rId${idx + 1}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`; });
    wbRels += `</Relationships>`;
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: wbRels });

    let wb = `${HDR}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${DOC_REL}"><sheets>`;
    sheets.forEach((s, idx) => { wb += `<sheet name="${esc(s.name).slice(0, 31)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`; });
    wb += `</sheets></workbook>`;
    files.push({ name: 'xl/workbook.xml', data: wb });

    sheets.forEach((s, idx) => {
      const dn = drawingNoOf[idx];
      let ws = `${HDR}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${DOC_REL}">\n`;
      if (s.cols && Array.isArray(s.cols)) {
        ws += `<cols>\n`;
        s.cols.forEach((w, cIdx) => { ws += `<col min="${cIdx + 1}" max="${cIdx + 1}" width="${w}" customWidth="1"/>\n`; });
        ws += `</cols>\n`;
      }
      ws += `<sheetData>\n`;
      s.rows.forEach((row, rIdx) => {
        const rowNum = rIdx + 1;
        const ht = s.rowHeights ? s.rowHeights[rIdx] : 0;
        ws += `<row r="${rowNum}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>`;
        row.forEach((val, cIdx) => {
          if (val === '' || val === null || val === undefined) return;
          const ref = colName(cIdx) + rowNum;
          if (typeof val === 'number' && isFinite(val)) {
            ws += `<c r="${ref}"><v>${val}</v></c>`;
          } else if (typeof val === 'object' && val.f) {
            ws += `<c r="${ref}" t="str"><f>${esc(val.f)}</f><v>${esc(val.v)}</v></c>`;
          } else {
            ws += `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(val)}</t></is></c>`;
          }
        });
        ws += `</row>\n`;
      });
      ws += `</sheetData>\n`;
      if (dn) ws += `<drawing r:id="rId1"/>\n`;
      ws += `</worksheet>`;
      files.push({ name: `xl/worksheets/sheet${idx + 1}.xml`, data: ws });

      if (dn) {
        const emu = px => Math.round(px * 9525);
        let dx = `${HDR}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${DOC_REL}">`;
        let drels = `${HDR}<Relationships xmlns="${PKG_REL_NS}">`;
        s.images.forEach((im, k) => {
          const rid = `rId${k + 1}`;
          const cx = emu(im.w);
          const cy = emu(im.h);
          dx += `<xdr:oneCellAnchor><xdr:from><xdr:col>${im.col}</xdr:col><xdr:colOff>57150</xdr:colOff><xdr:row>${im.row}</xdr:row><xdr:rowOff>57150</xdr:rowOff></xdr:from><xdr:ext cx="${cx}" cy="${cy}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="Image ${k + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
          drels += `<Relationship Id="${rid}" Type="${DOC_REL}/image" Target="../media/image${im.mediaNo}.png"/>`;
        });
        dx += `</xdr:wsDr>`;
        drels += `</Relationships>`;
        files.push({ name: `xl/drawings/drawing${dn}.xml`, data: dx });
        files.push({ name: `xl/drawings/_rels/drawing${dn}.xml.rels`, data: drels });
        files.push({ name: `xl/worksheets/_rels/sheet${idx + 1}.xml.rels`, data: `${HDR}<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${DOC_REL}/drawing" Target="../drawings/drawing${dn}.xml"/></Relationships>` });
      }
    });

    mediaList.forEach(m => files.push({ name: `xl/media/${m.name}`, bytes: m.bytes }));

    const DOS_TIME = 0;
    const DOS_DATE = 0x21;
    const fileEntries = [];
    let offset = 0;
    const parts = [];

    files.forEach(f => {
      const nameBytes = encoder.encode(f.name);
      const dataBytes = f.bytes ? f.bytes : encoder.encode(f.data);
      const crc = getCrc(dataBytes);
      const size = dataBytes.length;
      const lh = new Uint8Array(30 + nameBytes.length);
      const dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, DOS_TIME, true);
      dv.setUint16(12, DOS_DATE, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, size, true);
      dv.setUint32(22, size, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);
      parts.push(lh);
      parts.push(dataBytes);
      fileEntries.push({ nameBytes, crc, size, offset });
      offset += lh.length + size;
    });

    const centralDirOffset = offset;
    let centralDirSize = 0;
    fileEntries.forEach(fe => {
      const cdh = new Uint8Array(46 + fe.nameBytes.length);
      const dv = new DataView(cdh.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 20, true);
      dv.setUint16(8, 0x0800, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, DOS_TIME, true);
      dv.setUint16(14, DOS_DATE, true);
      dv.setUint32(16, fe.crc, true);
      dv.setUint32(20, fe.size, true);
      dv.setUint32(24, fe.size, true);
      dv.setUint16(28, fe.nameBytes.length, true);
      dv.setUint16(30, 0, true);
      dv.setUint16(32, 0, true);
      dv.setUint16(34, 0, true);
      dv.setUint16(36, 0, true);
      dv.setUint32(38, 0, true);
      dv.setUint32(42, fe.offset, true);
      cdh.set(fe.nameBytes, 46);
      parts.push(cdh);
      centralDirSize += cdh.length;
    });

    const eocd = new Uint8Array(22);
    const dv = new DataView(eocd.buffer);
    dv.setUint32(0, 0x06054b50, true);
    dv.setUint16(4, 0, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, fileEntries.length, true);
    dv.setUint16(10, fileEntries.length, true);
    dv.setUint32(12, centralDirSize, true);
    dv.setUint32(16, centralDirOffset, true);
    dv.setUint16(20, 0, true);
    parts.push(eocd);

    return new Blob(parts, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function buildCleanXlsxFile(reportData, auditMeta, imgs) {
    refreshLocale();
    const report = reportData || state.lastReport || buildReport();
    const m = auditMeta || {};
    const now = new Date();
    const dateStr = m.date || now.toLocaleDateString('ru-RU');
    const timeStr = m.time || now.toLocaleTimeString('ru-RU');
    const pvzName = m.pvzName || state.activePvzName;
    const dpKey = m.dpKey || state.dpKey;
    const auditor = m.auditor || getAuditorName();
    const totalOrders = m.totalOrders ?? state.totalOrdersCount;
    const totalPlanUnits = m.totalPlanUnits ?? state.totalPlanUnits;
    const totalScanned = m.totalScanned ?? state.totalScannedUnits;
    const partners = report.partnerOrders || [];
    const partnerIssues = partners.filter(p => p.status !== 'OK');
    const acc = report.inAcceptance || [];
    const wms = report.wmsUnlisted || [];
    const tm = auditMeta ? (auditMeta.timing || null) : (timing.startedAt ? timingSnapshot() : null);

    const media = [];
    const mediaNoByUrl = new Map();
    const makeImgCell = (url, rowIdx, col, anchors, heights) => {
      if (!url) return '';
      const png = imgs ? imgs.get(url) : null;
      if (png) {
        let k = mediaNoByUrl.get(url);
        if (!k) {
          k = media.length + 1;
          media.push({ name: `image${k}.png`, bytes: png.bytes });
          mediaNoByUrl.set(url, k);
        }
        anchors.push({ row: rowIdx, col, mediaNo: k, w: png.w, h: png.h });
        heights[rowIdx] = 66;
        return '';
      }
      if (url.length <= 240) {
        const label = t('xImgLink');
        return { f: `HYPERLINK("${url.replace(/"/g, '""')}","${label.replace(/"/g, '""')}")`, v: label };
      }
      return '';
    };

    const s1Imgs = [];
    const s1Heights = {};
    const rows = [];
    rows.push([t('xTitle')]);
    rows.push([t('xPvz'), `${pvzName} (ID: ${dpKey})`, '', t('xDate'), `${dateStr} ${timeStr}`]);
    rows.push([t('xMgr'), t('mgrName'), '', t('xStatus'), t('xStatusDone')]);
    rows.push([t('xAuditor'), auditor]);
    rows.push([t('xVersion'), 'v' + VERSION]);
    rows.push([]);
    rows.push([t('xSummary')]);
    rows.push([t('xHdrInd'), t('xHdrQty'), t('xHdrStatus')]);
    rows.push([t('xSumOrders'), totalOrders, t('xStPlanToIssue')]);
    rows.push([t('xSumPlan'), totalPlanUnits, t('xStPlanPcs')]);
    rows.push([t('xSumScanned'), totalScanned, t('xStFact')]);
    rows.push([t('xSumShort'), report.pureShortages.length, t('xStShort', report.totalShortageUnits)]);
    rows.push([t('xSumMis'), report.mismatchedCells.length, t('xStMis', report.totalMismatchUnits)]);
    rows.push([t('xSumAcc'), acc.length + wms.length, t('xStAccSheet')]);
    rows.push([t('xSumRet'), report.canceledReturns.length, t('xStRet', report.totalReturnUnits)]);
    rows.push([t('xSumSur'), report.pureSurplus.length, t('xStSur', report.totalSurplusUnits)]);
    rows.push([t('xSumPartner'), partnerIssues.length, t('xStPartner', report.totalPartnerUnits || 0)]);
    rows.push([
      t('xSumTime'),
      tm ? fmtDur(tm.totalMs) : t('noName'),
      tm ? t('xStTime', fmtDur(tm.activeMs), fmtClock(tm.startedAt), fmtClock(tm.endedAt)) : t('noName')
    ]);
    rows.push([]);

    // Bo'lim 1: Kamomad (tovar nomi va rasm bilan)
    rows.push([t('xS1')]);
    if (report.pureShortages.length === 0) rows.push([t('xOkShort')]);
    else {
      rows.push(t('xHdrS1'));
      report.pureShortages.forEach((r, idx) => {
        rows.push([
          idx + 1,
          r.title || t('noName'),
          pidText(r),
          r.orderId,
          r.sku,
          `-${t('pcs', r.missingCount)}`,
          cellLabel(r.expectedCell),
          fullName(r.customer),
          r.customer?.phone || t('noName'),
          makeImgCell(r.imageUrl || '', rows.length, 9, s1Imgs, s1Heights)
        ]);
      });
    }
    rows.push([]);

    rows.push([t('xS2')]);
    if (report.mismatchedCells.length === 0) rows.push([t('xOkMis')]);
    else {
      rows.push(t('xHdrS2'));
      report.mismatchedCells.forEach((r, idx) => {
        rows.push([idx + 1, pidText(r), r.orderId, r.sku, t('pcs', r.count), cellLabel(r.expectedCell), r.actualCell, fullName(r.customer), t('xActS2', r.actualCell)]);
      });
    }
    rows.push([]);

    rows.push([t('xS3')]);
    if (report.canceledReturns.length === 0) rows.push([t('xOkRet')]);
    else {
      rows.push(t('xHdrS3'));
      report.canceledReturns.forEach((r, idx) => {
        rows.push([idx + 1, r.code, r.orderId || t('noName'), `+${t('pcs', r.count)}`, `${t('cellPrefix')}${r.foundCell}`, r.statusText || t('xStatusRetShort'), '', '', t('xActS4')]);
      });
    }
    rows.push([]);

    rows.push([t('xS4')]);
    if (report.pureSurplus.length === 0) rows.push([t('xOkSur')]);
    else {
      rows.push(t('xHdrS4'));
      report.pureSurplus.forEach((r, idx) => {
        rows.push([idx + 1, r.code, r.title || t('noName'), `+${t('pcs', r.qty)}`, `${t('cellPrefix')}${r.foundCell}`, t('xForeignStatus'), '', '', t('xActS5')]);
      });
    }
    rows.push([]);

    rows.push([t('xS5')]);
    if (partners.length === 0) rows.push([t('xOkPartner')]);
    else {
      rows.push(t('xHdrS5'));
      partners.forEach((p, idx) => {
        rows.push([idx + 1, pidText(p), p.orderId, statusText(p.status), p.planQty, p.factQty, plainFound(p.found), fullName(p.customer), partnerAction(p.status)]);
      });
    }

    if (acc.length || wms.length) {
      rows.push([]);
      rows.push([t('xS6')]);
      rows.push([...t('xHdrUnl'), t('thPhoto')]);
      let n6 = 0;
      acc.forEach(r => {
        n6++;
        rows.push([
          n6, r.title || t('noName'), r.code, `+${t('pcs', r.count)}`, `${t('cellPrefix')}${r.foundCell}`,
          r.statusText || t('statusAcceptanceShort'), '', '', t('xActS3'),
          makeImgCell(r.imageUrl, rows.length, 9, s1Imgs, s1Heights)
        ]);
      });
      wms.forEach(r => {
        n6++;
        rows.push([
          n6, r.title || t('noName'), r.code, `+${t('pcs', r.count)}`, `${t('cellPrefix')}${r.foundCell}`,
          r.refs.map(x => `#${x.orderId}`).join(', '), r.refs.map(x => x.cellId).join(', '), '',
          r.inList ? t('xActWmsFull') : t('xActWms'),
          makeImgCell(r.imageUrl, rows.length, 9, s1Imgs, s1Heights)
        ]);
      });
    }

    const rows2 = [];
    rows2.push([t('xTitle2')]);
    rows2.push([t('xPvz'), `${pvzName} (ID: ${dpKey})`, '', t('xDate'), `${dateStr} ${timeStr}`]);
    rows2.push([]);
    rows2.push([t('xB1')]);
    const s2Imgs = [];
    const s2Heights = {};
    if (acc.length === 0) rows2.push([t('xOkAcc')]);
    else {
      const ha = t('xHdrAcc');
      rows2.push([ha[0], t('thPhoto'), ha[1], ha[2], ha[3], ha[4], ha[5], '', ha[8]]);
      acc.forEach((r, idx) => {
        rows2.push([
          idx + 1, makeImgCell(r.imageUrl, rows2.length, 1, s2Imgs, s2Heights), r.code, r.title || t('noName'),
          `+${t('pcs', r.count)}`, `${t('cellPrefix')}${r.foundCell}`, r.statusText || t('statusAcceptanceShort'), '', t('xActS3')
        ]);
      });
    }
    rows2.push([]);
    rows2.push([t('xB2')]);
    if (wms.length === 0) rows2.push([t('xOkWms')]);
    else {
      const hw = t('xHdrWms');
      rows2.push([hw[0], t('thPhoto'), hw[1], hw[2], hw[3], hw[4], hw[5], hw[6], hw[8]]);
      wms.forEach((r, idx) => {
        rows2.push([
          idx + 1, makeImgCell(r.imageUrl, rows2.length, 1, s2Imgs, s2Heights), r.code, r.title || t('noName'),
          `+${t('pcs', r.count)}`, `${t('cellPrefix')}${r.foundCell}`,
          r.refs.map(x => `#${x.orderId}`).join(', '), r.refs.map(x => x.cellId).join(', '),
          r.inList ? t('xActWmsFull') : t('xActWms')
        ]);
      });
    }

    const blob = createRealXlsxBlob([
      { name: t('sheetName'), rows, cols: [6, 38, 22, 16, 24, 16, 18, 24, 24, 18], images: s1Imgs, rowHeights: s1Heights },
      { name: t('sheetName2'), rows: rows2, cols: [6, 18, 18, 40, 14, 22, 30, 16, 46], images: s2Imgs, rowHeights: s2Heights }
    ], media);
    const filename = sanitizeFileName(`${t('sheetName')}_${pvzName}_${String(dateStr).replace(/\./g, '-')}.xlsx`);
    return { blob, filename };
  }

  const imgPngCache = new Map();
  function imageToPng(url) {
    if (imgPngCache.has(url)) return imgPngCache.get(url);
    const job = (async () => {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        clearTimeout(timer);
        if (!res.ok) return null;
        const blob = await res.blob();
        if (!blob.size) return null;
        const bmp = await createImageBitmap(blob);
        const scale = Math.min(80 / bmp.width, 80 / bmp.height, 1);
        const dw = Math.max(1, Math.round(bmp.width * scale));
        const dh = Math.max(1, Math.round(bmp.height * scale));
        const cv = document.createElement('canvas');
        cv.width = dw * 2;
        cv.height = dh * 2;
        cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
        const png = await new Promise((resolve, reject) => {
          cv.toBlob(b => (b ? resolve(b) : reject(new Error('png'))), 'image/png');
        });
        return { bytes: new Uint8Array(await png.arrayBuffer()), w: dw, h: dh };
      } catch (e) {
        return null;
      }
    })();
    imgPngCache.set(url, job);
    return job;
  }

  async function prepareReportImages(report) {
    const urls = [];
    const seen = new Set();
    [report.pureShortages, report.inAcceptance, report.wmsUnlisted].forEach(list => (list || []).forEach(x => {
      if (x.imageUrl && !seen.has(x.imageUrl) && urls.length < 300) {
        seen.add(x.imageUrl);
        urls.push(x.imageUrl);
      }
    }));
    const out = new Map();
    let i = 0;
    const worker = async () => {
      while (i < urls.length) {
        const u = urls[i++];
        out.set(u, await imageToPng(u));
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    return out;
  }

  async function buildCleanXlsxFileAsync(reportData, auditMeta) {
    const report = reportData || state.lastReport || buildReport();
    if (!auditMeta && S.loadShortageDetails) {
      await enrichShortageProducts(report);
    }
    const imgs = await prepareReportImages(report);
    return buildCleanXlsxFile(report, auditMeta, imgs);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function exportCleanXlsx(reportData, auditMeta) {
    const f = await buildCleanXlsxFileAsync(reportData, auditMeta);
    downloadBlob(f.blob, f.filename);
  }

  // ---------------------------------------------------------------- history
  function getHistoryList() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function historySizeKb() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY) || '';
      return Math.round((raw.length * 2) / 1024);
    } catch (e) { return 0; }
  }

  function writeHistory(list) {
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
        return true;
      } catch (e) {
        if (list.length <= 1) return false;
        list.pop();
      }
    }
    return false;
  }

  async function saveAuditPermanently() {
    refreshLocale(true);
    if (state.savedInSession) {
      showToast(t('alreadySaved'), 'warn');
      return;
    }

    const saveBtn = $('u-act-save');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<span class="uz-spin"></span> ${escHtml(t('btnSaving'))}`;
    }

    const report = buildReport();
    if (S.loadShortageDetails) {
      await enrichShortageProducts(report);
    }
    const now = new Date();
    const partnerIssues = report.partnerOrders.filter(p => p.status !== 'OK');
    const tm = timingSnapshot();

    const auditEntry = {
      id: `INV-${Date.now()}`,
      date: now.toLocaleDateString('ru-RU'),
      time: now.toLocaleTimeString('ru-RU'),
      pvzName: state.activePvzName,
      dpKey: state.dpKey,
      auditor: getAuditorName(),
      timing: { startedAt: tm.startedAt, endedAt: tm.endedAt, totalMs: tm.totalMs, activeMs: tm.activeMs },
      stats: {
        totalOrders: state.totalOrdersCount,
        totalPlanUnits: state.totalPlanUnits,
        totalScanned: state.totalScannedUnits,
        shortageCount: report.pureShortages.length,
        shortageUnits: report.totalShortageUnits,
        mismatchCount: report.mismatchedCells.length,
        mismatchUnits: report.totalMismatchUnits,
        acceptanceCount: report.inAcceptance.length + report.wmsUnlisted.length,
        acceptanceUnits: report.totalAcceptanceUnits + report.totalWmsUnits,
        returnCount: report.canceledReturns.length,
        returnUnits: report.totalReturnUnits,
        surplusCount: report.pureSurplus.length,
        surplusUnits: report.totalSurplusUnits,
        partnerCount: partnerIssues.length,
        partnerUnits: report.totalPartnerUnits
      },
      report
    };

    const list = getHistoryList();
    list.unshift(auditEntry);
    while (list.length > S.historyLimit) list.pop();
    const saved = writeHistory(list);
    if (saved) {
      state.savedInSession = true;
      finishTiming();
    }
    soundSuccess();
    updateBadges();

    const file = await buildCleanXlsxFileAsync(report, {
      date: auditEntry.date,
      time: auditEntry.time,
      pvzName: auditEntry.pvzName,
      dpKey: auditEntry.dpKey,
      auditor: auditEntry.auditor,
      totalOrders: auditEntry.stats.totalOrders,
      totalPlanUnits: auditEntry.stats.totalPlanUnits,
      totalScanned: auditEntry.stats.totalScanned,
      timing: auditEntry.timing
    });
    if (S.autoDownload) {
      downloadBlob(file.blob, file.filename);
    }
    renderHeadActions('report');

    if (!saved) {
      showToast(t('saveFail'), 'warn', 5000);
      return;
    }
    const total = getTgChats().length;
    const sent = await sendTelegramReport(file.blob, file.filename, buildTelegramText(auditEntry));
    if (sent === total) {
      showToast(`${t('toastSaved')} · ${t('toastTgOk', sent, total)}`, 'ok', 4500);
    } else {
      showToast(t('tgSentFail', sent, total), 'warn', 6000);
    }
  }

  const getTgToken = () => String(S.tgToken || '').trim();
  const getTgChats = () => TG_CHAT_IDS.slice();

  // ---------------------------------------------------------------- CSS (v2.3.0 Obsidian Aurora / Porcelain Minimal)
  const CSS = `
@keyframes uzBackdropIn{from{opacity:0;backdrop-filter:blur(0)}to{opacity:1;backdrop-filter:blur(14px)}}
@keyframes uzModalIn{from{opacity:0;transform:translateY(22px) scale(.96)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes uzScreenIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}
@keyframes uzPopIn{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes uzRowIn{from{opacity:0;transform:translateX(-12px)}to{opacity:1;transform:translateX(0)}}
@keyframes uzSpin{to{transform:rotate(360deg)}}
@keyframes uzPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.8)}}
@keyframes uzAurora{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}
@keyframes uzShimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}
@keyframes uzShake{0%,100%{transform:translateX(0)}20%,60%{transform:translateX(-5px)}40%,80%{transform:translateX(5px)}}
@keyframes uzFlash{0%{box-shadow:0 0 0 0 var(--flash-c,rgba(139,92,246,.6)),inset 0 0 0 999px var(--flash-bg,rgba(139,92,246,.14))}100%{box-shadow:0 0 0 14px transparent,inset 0 0 0 999px transparent}}
@keyframes uzToastIn{from{opacity:0;transform:translateY(16px) scale(.95)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes uzToastOut{to{opacity:0;transform:translateY(8px) scale(.95)}}
@keyframes uzHighlight{0%{box-shadow:0 0 0 3px var(--primary),0 0 28px color-mix(in srgb,var(--primary) 35%,transparent)}100%{box-shadow:0 0 0 0 transparent}}
@keyframes uzHaloSpin{to{transform:rotate(360deg)}}

#uzum-inv-btn{position:fixed;top:12px;left:0;z-index:999999;display:inline-flex;align-items:center;gap:9px;height:40px;padding:0 18px;margin:0;border:1px solid rgba(255,255,255,.22);border-radius:14px;cursor:pointer;color:#fff;font:700 13px/1 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;letter-spacing:-.1px;white-space:nowrap;background:linear-gradient(120deg,#7c3aed 0%,#4f46e5 48%,#06b6d4 100%);background-size:180% 180%;animation:uzAurora 7s ease infinite;box-shadow:0 10px 28px rgba(79,70,229,.42),inset 0 1px 0 rgba(255,255,255,.32);transition:transform .18s cubic-bezier(.22,1,.36,1),box-shadow .2s ease,filter .2s ease;outline:none}
#uzum-inv-btn:hover{transform:translateY(-2px) scale(1.02);box-shadow:0 14px 34px rgba(124,58,237,.52),inset 0 1px 0 rgba(255,255,255,.4);filter:brightness(1.06)}
#uzum-inv-btn:active{transform:translateY(0) scale(.99)}
#uzum-inv-btn:focus-visible{box-shadow:0 0 0 3px rgba(139,92,246,.5)}
#uzum-inv-btn .uz-btn-dot{width:8px;height:8px;border-radius:50%;background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.3);animation:uzPulse 1.7s ease-in-out infinite}

#uzum-inv-modal{
  --bg:#060a14;
  --bg-grad:radial-gradient(ellipse 65% 48% at 10% -8%,rgba(139,92,246,.22),transparent 62%),radial-gradient(ellipse 55% 44% at 92% 108%,rgba(6,182,212,.16),transparent 60%),radial-gradient(ellipse 40% 35% at 70% 10%,rgba(99,102,241,.11),transparent 65%);
  --side:linear-gradient(180deg,#0b1020 0%,#080d1a 100%);
  --surface:rgba(15,23,42,.86);
  --surface-2:rgba(22,33,58,.86);
  --surface-3:rgba(30,45,78,.92);
  --line:rgba(148,163,184,.12);
  --line-2:rgba(148,163,184,.22);
  --spec:inset 0 1px 0 rgba(255,255,255,.06);
  --text:#f1f5ff;--muted:#8fa3c7;
  --primary:#8b5cf6;--primary-2:#6366f1;--accent:#22d3ee;
  --primary-grad:linear-gradient(135deg,#8b5cf6 0%,#6366f1 55%,#0ea5e9 100%);
  --ok:#10b981;--bad:#f43f5e;--warn:#f59e0b;--acc:#06b6d4;--ret:#a78bfa;--info:#3b82f6;--par:#e879f9;--mut:#64748b;
  --shadow:0 36px 100px rgba(0,0,0,.85);--card-shadow:0 10px 30px rgba(0,0,0,.28),var(--spec);
  --backdrop:rgba(2,6,18,.78);
  display:none;position:fixed;inset:0;z-index:1000000;align-items:center;justify-content:center;padding:18px;
  background:var(--backdrop);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  font-family:"Inter",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;line-height:1.45;color:var(--text);
  animation:uzBackdropIn .22s ease both
}
#uzum-inv-modal.uz-light{
  --bg:#f4f6fb;
  --bg-grad:radial-gradient(ellipse 65% 48% at 10% -8%,rgba(139,92,246,.11),transparent 62%),radial-gradient(ellipse 55% 44% at 92% 108%,rgba(6,182,212,.1),transparent 60%);
  --side:linear-gradient(180deg,#11182c 0%,#0b1120 100%);
  --surface:#ffffff;--surface-2:#f6f8fd;--surface-3:#eaeff9;
  --line:rgba(15,23,42,.07);--line-2:rgba(15,23,42,.15);
  --spec:inset 0 1px 0 rgba(255,255,255,.8);
  --text:#0f172a;--muted:#5b6c89;
  --shadow:0 30px 84px rgba(15,23,42,.22);--card-shadow:0 6px 22px rgba(15,23,42,.05),var(--spec);
  --backdrop:rgba(15,23,42,.44)
}
#uzum-inv-modal *{box-sizing:border-box}
#uzum-inv-modal button,#uzum-inv-modal input,#uzum-inv-modal select{font:inherit}
#uzum-inv-modal.uz-no-anim,#uzum-inv-modal.uz-no-anim *{animation:none!important;transition:none!important}
@media (prefers-reduced-motion:reduce){#uzum-inv-modal,#uzum-inv-modal *,#uzum-inv-btn{animation:none!important;transition:none!important}}

#uzum-inv-modal .s-ok{--c:var(--ok);--cs:color-mix(in srgb,var(--ok) 13%,transparent)}
#uzum-inv-modal .s-bad{--c:var(--bad);--cs:color-mix(in srgb,var(--bad) 13%,transparent)}
#uzum-inv-modal .s-warn{--c:var(--warn);--cs:color-mix(in srgb,var(--warn) 14%,transparent)}
#uzum-inv-modal .s-acc{--c:var(--acc);--cs:color-mix(in srgb,var(--acc) 13%,transparent)}
#uzum-inv-modal .s-ret{--c:var(--ret);--cs:color-mix(in srgb,var(--ret) 13%,transparent)}
#uzum-inv-modal .s-info{--c:var(--info);--cs:color-mix(in srgb,var(--info) 13%,transparent)}
#uzum-inv-modal .s-par{--c:var(--par);--cs:color-mix(in srgb,var(--par) 13%,transparent)}
#uzum-inv-modal .s-mut{--c:var(--mut);--cs:color-mix(in srgb,var(--mut) 13%,transparent)}
#uzum-inv-modal .s-search{--c:var(--primary);--cs:color-mix(in srgb,var(--primary) 13%,transparent)}
#uzum-inv-modal.uz-large{font-size:15.5px}

#uzum-inv-modal .uz-app{position:relative;width:min(1200px,100%);height:min(92vh,900px);display:grid;grid-template-columns:246px minmax(0,1fr);background:var(--bg);background-image:var(--bg-grad);border:1px solid var(--line-2);border-radius:26px;overflow:hidden;box-shadow:var(--shadow);animation:uzModalIn .3s cubic-bezier(.22,1,.36,1) both}
#uzum-inv-modal .uz-app::before{content:"";position:absolute;top:0;left:0;right:0;height:3px;z-index:5;background:linear-gradient(90deg,#8b5cf6,#6366f1,#22d3ee,#10b981,#8b5cf6);background-size:200% 100%;animation:uzAurora 6s linear infinite;pointer-events:none}

#uzum-inv-modal .uz-side{position:relative;display:flex;flex-direction:column;gap:18px;padding:26px 14px 18px;background:var(--side);color:#fff;min-height:0;overflow:auto;border-right:1px solid rgba(255,255,255,.07)}
#uzum-inv-modal .uz-side::before{content:"";position:absolute;top:-60px;left:-40px;width:220px;height:220px;border-radius:50%;background:radial-gradient(circle,rgba(139,92,246,.22),transparent 70%);pointer-events:none}
#uzum-inv-modal .uz-brand{position:relative;display:flex;align-items:center;gap:12px;padding:4px 8px}
#uzum-inv-modal .uz-logo{width:44px;height:44px;flex-shrink:0;border-radius:14px;display:grid;place-items:center;font-weight:900;font-size:20px;color:#fff;background:var(--primary-grad);box-shadow:0 10px 24px rgba(139,92,246,.46),inset 0 1px 0 rgba(255,255,255,.35)}
#uzum-inv-modal .uz-brand-t{font-weight:800;font-size:15.5px;color:#fff;letter-spacing:-.3px}
#uzum-inv-modal .uz-brand-s{display:inline-flex;align-items:center;gap:6px;padding:1px 7px;border-radius:999px;background:rgba(255,255,255,.09);font-size:11px;color:rgba(255,255,255,.78);margin-top:3px;font-weight:700}
#uzum-inv-modal .uz-nav{position:relative;display:flex;flex-direction:column;gap:5px}
#uzum-inv-modal .uz-navbtn{position:relative;display:flex;align-items:center;gap:11px;width:100%;padding:11px 12px;border:1px solid transparent;border-radius:14px;background:transparent;color:rgba(255,255,255,.74);font-weight:650;font-size:13.5px;text-align:left;cursor:pointer;transition:all .16s cubic-bezier(.22,1,.36,1)}
#uzum-inv-modal .uz-navbtn:hover{background:rgba(255,255,255,.08);color:#fff;transform:translateX(3px)}
#uzum-inv-modal .uz-navbtn.active{background:linear-gradient(135deg,rgba(139,92,246,.28),rgba(34,211,238,.12));border-color:rgba(139,92,246,.45);color:#fff;box-shadow:0 8px 20px rgba(99,102,241,.22),inset 0 1px 0 rgba(255,255,255,.12)}
#uzum-inv-modal .uz-navic{width:26px;height:26px;flex-shrink:0;display:grid;place-items:center;border-radius:9px;background:rgba(255,255,255,.07);font-size:14px;line-height:1;transition:transform .16s ease}
#uzum-inv-modal .uz-navbtn:hover .uz-navic{transform:scale(1.08)}
#uzum-inv-modal .uz-navbtn.active .uz-navic{background:var(--primary-grad);color:#fff;box-shadow:0 4px 12px rgba(139,92,246,.4)}
#uzum-inv-modal .uz-badge{margin-left:auto;min-width:22px;height:20px;padding:0 7px;border-radius:999px;display:grid;place-items:center;font-size:11px;font-weight:800;color:#fff;background:rgba(255,255,255,.16)}
#uzum-inv-modal .uz-pvzcard{position:relative;padding:14px 15px;border-radius:16px;background:linear-gradient(145deg,rgba(255,255,255,.08),rgba(255,255,255,.03));border:1px solid rgba(255,255,255,.1);display:flex;flex-direction:column;gap:4px}
#uzum-inv-modal .uz-pvzcard .uz-lbl{color:rgba(255,255,255,.52);font-size:9.5px}
#uzum-inv-modal .uz-pvzcard b{font-size:15px;font-weight:800;color:#fff;word-break:break-all}
#uzum-inv-modal .uz-pvzcard small{color:#67e8f9;font-family:ui-monospace,Consolas,monospace;font-size:12px;word-break:break-all}
#uzum-inv-modal .uz-navbottom{position:relative;margin-top:auto;display:flex;flex-direction:column;gap:7px;padding-top:14px;border-top:1px solid rgba(255,255,255,.09)}
#uzum-inv-modal .uz-quickrow{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:0 2px}
#uzum-inv-modal .uz-qbtn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:36px;border-radius:11px;border:1px solid rgba(255,255,255,.11);background:rgba(255,255,255,.05);color:rgba(255,255,255,.88);font-size:12px;font-weight:750;cursor:pointer;transition:all .15s ease}
#uzum-inv-modal .uz-qbtn:hover{background:rgba(255,255,255,.14);border-color:rgba(139,92,246,.5);transform:translateY(-1px)}

#uzum-inv-modal .uz-main{display:flex;flex-direction:column;min-width:0;min-height:0}
#uzum-inv-modal .uz-head{display:flex;align-items:center;flex-wrap:wrap;gap:12px 14px;padding:26px 28px 12px;flex-shrink:0}
#uzum-inv-modal .uz-head-l{flex:1;min-width:0}
#uzum-inv-modal .uz-h1{margin:0;font-size:24px;font-weight:850;letter-spacing:-.6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#uzum-inv-modal .uz-sub{margin:3px 0 0;font-size:13px;color:var(--muted)}
#uzum-inv-modal .uz-head-a{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
#uzum-inv-modal .uz-x{width:40px;height:40px;flex-shrink:0;display:grid;place-items:center;border-radius:13px;border:1px solid var(--line-2);background:var(--surface);color:var(--muted);cursor:pointer;font-size:14px;font-weight:700;transition:all .18s cubic-bezier(.22,1,.36,1)}
#uzum-inv-modal .uz-x:hover{color:#fff;border-color:var(--bad);background:var(--bad);transform:rotate(90deg)}

#uzum-inv-modal .uz-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:0 28px 16px;flex-shrink:0}
#uzum-inv-modal .uz-step{position:relative;display:flex;align-items:center;gap:10px;min-width:0;padding:10px 14px;border-radius:14px;background:var(--surface);border:1px solid var(--line);box-shadow:var(--spec);font-size:12.5px;font-weight:700;color:var(--muted);transition:all .25s ease}
#uzum-inv-modal .uz-step .lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#uzum-inv-modal .uz-dot{width:26px;height:26px;flex-shrink:0;border-radius:9px;display:grid;place-items:center;font-size:11.5px;font-weight:850;background:var(--surface-3);color:var(--muted);transition:all .25s ease}
#uzum-inv-modal .uz-step.done{color:var(--text);border-color:color-mix(in srgb,var(--ok) 35%,transparent);background:color-mix(in srgb,var(--ok) 8%,var(--surface))}
#uzum-inv-modal .uz-step.done .uz-dot{background:var(--ok);color:#fff}
#uzum-inv-modal .uz-step.on{color:var(--text);border-color:color-mix(in srgb,var(--primary) 55%,transparent);background:color-mix(in srgb,var(--primary) 11%,var(--surface));box-shadow:0 6px 20px color-mix(in srgb,var(--primary) 20%,transparent)}
#uzum-inv-modal .uz-step.on .uz-dot{background:var(--primary-grad);color:#fff}

#uzum-inv-modal .uz-body{flex:1;min-height:0;overflow-y:auto;padding:4px 28px 28px;scroll-behavior:smooth}
#uzum-inv-modal .uz-body>section{animation:uzScreenIn .26s cubic-bezier(.22,1,.36,1) both}
#uzum-inv-modal .uz-body::-webkit-scrollbar,#uzum-inv-modal .uz-list::-webkit-scrollbar,#uzum-inv-modal .uz-picker-list::-webkit-scrollbar{width:8px;height:8px}
#uzum-inv-modal .uz-body::-webkit-scrollbar-thumb,#uzum-inv-modal .uz-list::-webkit-scrollbar-thumb,#uzum-inv-modal .uz-picker-list::-webkit-scrollbar-thumb{background:var(--line-2);border-radius:999px}
#uzum-inv-modal .uz-body::-webkit-scrollbar-track,#uzum-inv-modal .uz-list::-webkit-scrollbar-track,#uzum-inv-modal .uz-picker-list::-webkit-scrollbar-track{background:transparent}

#uzum-inv-modal .uz-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:0 16px;border-radius:13px;border:1px solid var(--line-2);background:var(--surface);box-shadow:var(--spec);color:var(--text);font-weight:700;font-size:13.5px;cursor:pointer;white-space:nowrap;transition:all .16s cubic-bezier(.22,1,.36,1)}
#uzum-inv-modal .uz-btn:not(:disabled):hover{border-color:var(--primary);color:var(--primary);background:var(--surface-2);transform:translateY(-1px)}
#uzum-inv-modal .uz-btn:active{transform:scale(.98)}
#uzum-inv-modal .uz-btn:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
#uzum-inv-modal .uz-btn:disabled{opacity:.46;cursor:default;transform:none}
#uzum-inv-modal .uz-btn.sm{min-height:34px;padding:0 12px;font-size:12.5px;border-radius:10px}
#uzum-inv-modal .uz-btn.pri{background:var(--primary-grad);color:#fff;border-color:transparent;box-shadow:0 8px 22px rgba(99,102,241,.36),inset 0 1px 0 rgba(255,255,255,.25)}
#uzum-inv-modal .uz-btn.pri:not(:disabled):hover{color:#fff;filter:brightness(1.08);box-shadow:0 12px 28px rgba(139,92,246,.46)}
#uzum-inv-modal .uz-btn.ok{background:linear-gradient(135deg,#10b981,#059669);color:#fff;border-color:transparent;box-shadow:0 8px 22px rgba(16,185,129,.32)}
#uzum-inv-modal .uz-btn.ok:not(:disabled):hover{color:#fff;filter:brightness(1.06)}
#uzum-inv-modal .uz-btn.ghost{background:transparent;box-shadow:none}
#uzum-inv-modal .uz-btn.danger{background:color-mix(in srgb,var(--bad) 12%,transparent);color:var(--bad);border-color:color-mix(in srgb,var(--bad) 26%,transparent);box-shadow:none}
#uzum-inv-modal .uz-btn.danger:not(:disabled):hover{color:#fff;background:var(--bad);border-color:var(--bad)}
#uzum-inv-modal .uz-btn.big{width:100%;min-height:54px;font-size:15px;border-radius:15px}

#uzum-inv-modal .uz-spin{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:uzSpin .65s linear infinite;vertical-align:middle}
#uzum-inv-modal .uz-card{background:var(--surface);border:1px solid var(--line);border-radius:20px;padding:20px;min-width:0;box-shadow:var(--card-shadow);backdrop-filter:blur(10px)}
#uzum-inv-modal .uz-lbl{font-size:10.5px;font-weight:800;letter-spacing:.75px;text-transform:uppercase;color:var(--muted)}
#uzum-inv-modal .uz-muted{color:var(--muted);font-size:12.5px}
#uzum-inv-modal .uz-note{margin-top:8px;font-size:12.5px;color:var(--muted)}
#uzum-inv-modal .uz-empty{padding:28px;text-align:center;color:var(--muted);background:var(--surface-2);border:1px dashed var(--line-2);border-radius:16px}

#uzum-inv-modal .uz-setup{max-width:700px;margin:0 auto}
#uzum-inv-modal .uz-hero-wrap{position:relative;width:96px;height:96px;margin:2px auto 18px;display:grid;place-items:center}
#uzum-inv-modal .uz-hero-wrap::before{content:"";position:absolute;inset:0;border-radius:28px;background:conic-gradient(from 0deg,rgba(139,92,246,.5),rgba(34,211,238,.5),rgba(99,102,241,.2),rgba(139,92,246,.5));opacity:.45;padding:2px;-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude}
#uzum-inv-modal .uz-hero-wrap[data-st="busy"]::before{opacity:1;animation:uzHaloSpin 2s linear infinite}
#uzum-inv-modal .uz-hero-wrap[data-st="ok"]::before{opacity:1;background:linear-gradient(135deg,#10b981,#22d3ee)}
#uzum-inv-modal .uz-hero-wrap[data-st="fail"]::before{opacity:1;background:linear-gradient(135deg,#f43f5e,#f59e0b)}
#uzum-inv-modal .uz-hero{width:78px;height:78px;border-radius:22px;display:grid;place-items:center;font-size:36px;background:linear-gradient(145deg,rgba(139,92,246,.22),rgba(34,211,238,.16));border:1px solid var(--line-2);box-shadow:0 14px 32px color-mix(in srgb,var(--primary) 24%,transparent)}
#uzum-inv-modal .uz-infos{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:8px 0 4px}
#uzum-inv-modal .uz-info{position:relative;display:flex;flex-direction:column;gap:6px;padding:15px 17px;border-radius:15px;background:var(--cs,var(--surface-2));border:1px solid color-mix(in srgb,var(--c,var(--line-2)) 36%,transparent);overflow:hidden;min-width:0;transition:transform .16s ease,border-color .16s ease}
#uzum-inv-modal .uz-info::before{content:"";position:absolute;top:0;left:0;width:4px;height:100%;background:var(--c,var(--line-2))}
#uzum-inv-modal .uz-info:hover{transform:translateY(-2px)}
#uzum-inv-modal .uz-info b{font-size:16px;font-weight:850;color:var(--c,var(--text));word-break:break-all;font-family:ui-monospace,Consolas,monospace}
#uzum-inv-modal .uz-dpst{display:flex;align-items:center;gap:10px;margin-top:12px;padding:12px 15px;border-radius:13px;font-weight:750;font-size:13px;color:var(--c,var(--muted));background:var(--cs,var(--surface-2));border:1px solid color-mix(in srgb,var(--c,var(--muted)) 35%,transparent)}
#uzum-inv-modal .uz-admin{margin-top:12px;padding:13px 15px;border-radius:13px;color:var(--bad);background:color-mix(in srgb,var(--bad) 10%,transparent);border:1px solid color-mix(in srgb,var(--bad) 30%,transparent);font-size:13px;display:flex;flex-direction:column;gap:4px}
#uzum-inv-modal .uz-admin small{color:var(--muted);white-space:pre-line}
#uzum-inv-modal .uz-setup-acts{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}
#uzum-inv-modal .uz-setup-acts .uz-btn{flex:1 1 180px}
#uzum-inv-modal .uz-prog{min-height:22px;margin-top:10px;text-align:center;font-size:13px;font-weight:700;color:var(--accent)}

#uzum-inv-modal .uz-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) 122px;gap:12px;margin-bottom:14px}
#uzum-inv-modal .uz-stat{position:relative;overflow:hidden;background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:16px 18px;min-width:0;box-shadow:var(--card-shadow);transition:transform .16s ease,border-color .16s ease}
#uzum-inv-modal .uz-stat::before{content:"";position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,transparent,var(--primary),transparent);opacity:.55}
#uzum-inv-modal .uz-stat:hover{transform:translateY(-2px);border-color:var(--line-2)}
#uzum-inv-modal .uz-stat b{display:block;margin-top:7px;font-size:28px;font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text);letter-spacing:-.5px}
#uzum-inv-modal .uz-stat.hl{background:var(--primary-grad);border-color:transparent;box-shadow:0 12px 30px rgba(99,102,241,.42),inset 0 1px 0 rgba(255,255,255,.28)}
#uzum-inv-modal .uz-stat.hl::before{display:none}
#uzum-inv-modal .uz-stat.hl .uz-lbl{color:rgba(255,255,255,.82)}
#uzum-inv-modal .uz-stat.hl b{color:#fff}
#uzum-inv-modal .uz-stat-ring{display:flex;align-items:center;justify-content:center;padding:10px}
#uzum-inv-modal .uz-ring{position:relative;width:80px;height:80px}
#uzum-inv-modal .uz-ring svg{width:100%;height:100%;transform:rotate(-90deg)}
#uzum-inv-modal .uz-ring circle{fill:none;stroke-width:7}
#uzum-inv-modal .uz-ring .bg{stroke:var(--surface-3)}
#uzum-inv-modal .uz-ring .fg{stroke:var(--accent);stroke-linecap:round;transition:stroke-dashoffset .45s cubic-bezier(.22,1,.36,1)}
#uzum-inv-modal .uz-ring-t{position:absolute;inset:0;display:grid;place-items:center;font-weight:900;font-size:15px;font-variant-numeric:tabular-nums}

#uzum-inv-modal .uz-meter{height:10px;border-radius:999px;background:var(--surface-3);overflow:hidden;box-shadow:inset 0 1px 2px rgba(0,0,0,.22)}
#uzum-inv-modal .uz-meter>div{height:100%;width:0;border-radius:999px;background:linear-gradient(90deg,#8b5cf6,#6366f1,#22d3ee,#10b981,#8b5cf6);background-size:200% 100%;animation:uzShimmer 3s linear infinite;transition:width .4s cubic-bezier(.22,1,.36,1)}
#uzum-inv-modal .uz-barrow{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px 14px;margin:10px 2px 16px}
#uzum-inv-modal .uz-barlbl{font-size:12.5px;font-weight:750;color:var(--muted)}
#uzum-inv-modal .uz-timer{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:12.5px;font-weight:700;color:var(--muted);padding:5px 13px;border-radius:999px;background:var(--surface);border:1px solid var(--line);box-shadow:var(--spec)}
#uzum-inv-modal .uz-timer::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--ok);animation:uzPulse 1.6s ease-in-out infinite}
#uzum-inv-modal .uz-timer b{font-size:16px;font-weight:900;color:var(--accent);font-variant-numeric:tabular-nums}

#uzum-inv-modal .uz-work{display:grid;grid-template-columns:minmax(0,.95fr) minmax(0,1.35fr);gap:14px;margin-bottom:14px}
#uzum-inv-modal .uz-cellcard{position:relative;display:flex;flex-direction:column;justify-content:center;min-height:164px;border-radius:20px;padding:22px 24px;color:#fff;background:radial-gradient(rgba(255,255,255,.16) 1px,transparent 1px) 0 0/16px 16px,linear-gradient(140deg,#7c3aed 0%,#4f46e5 52%,#0284c7 100%);box-shadow:0 16px 36px rgba(79,70,229,.38),inset 0 1px 0 rgba(255,255,255,.28);overflow:hidden;min-width:0}
#uzum-inv-modal .uz-cellcard::after{content:"";position:absolute;bottom:-46px;right:-46px;width:150px;height:150px;border-radius:50%;background:rgba(34,211,238,.25);filter:blur(18px);pointer-events:none}
#uzum-inv-modal .uz-cellcard .uz-lbl{position:relative;color:rgba(255,255,255,.82);display:flex;align-items:center;gap:8px}
#uzum-inv-modal .uz-cellcard .uz-lbl .dot{width:8px;height:8px;border-radius:50%;background:#34d399;box-shadow:0 0 0 4px rgba(52,211,153,.28);animation:uzPulse 1.6s infinite}
#uzum-inv-modal .uz-cell{position:relative;margin-top:10px;font-size:clamp(30px,4.2vw,44px);font-weight:900;line-height:1.05;word-break:break-all;letter-spacing:-.8px;font-family:ui-monospace,Consolas,monospace}
#uzum-inv-modal .uz-cell.empty{font-family:inherit;font-size:15px;font-weight:700;opacity:.9;letter-spacing:0}
#uzum-inv-modal .uz-lastcard{display:flex;flex-direction:column;gap:10px;justify-content:center;transition:border-color .2s ease}
#uzum-inv-modal .uz-lastcard.uz-flash{animation:uzFlash .55s ease-out both}
#uzum-inv-modal .uz-lastcard.uz-shake{animation:uzShake .36s ease-in-out both,uzFlash .55s ease-out both}
#uzum-inv-modal .uz-code{font:800 17px/1.3 ui-monospace,Consolas,monospace;word-break:break-all;letter-spacing:.3px}
#uzum-inv-modal .uz-hint{display:flex;align-items:center;gap:8px;padding:11px 14px;border-radius:12px;font-weight:750;font-size:13px;color:var(--c,var(--muted));background:var(--cs,var(--surface-2));border:1px solid color-mix(in srgb,var(--c,var(--muted)) 28%,transparent)}

#uzum-inv-modal .uz-prod{display:flex;gap:12px;align-items:center;padding:10px 12px;border-radius:14px;background:var(--surface-2);border:1px solid var(--line);min-width:0;animation:uzPopIn .2s ease both}
#uzum-inv-modal .uz-prod-lg{padding:14px;margin-top:10px}
#uzum-inv-modal .uz-pimg{width:62px;height:62px;flex-shrink:0;object-fit:cover;border-radius:12px;background:var(--surface-3);border:1px solid var(--line-2);cursor:zoom-in;transition:transform .16s ease,box-shadow .16s ease}
#uzum-inv-modal .uz-pimg:hover{transform:scale(1.08);box-shadow:0 8px 20px rgba(0,0,0,.38)}
#uzum-inv-modal .uz-pimg-sm{width:48px;height:48px;border-radius:11px}
#uzum-inv-modal .uz-prod-lg .uz-pimg{width:96px;height:96px}
#uzum-inv-modal .uz-pimg-ph{width:48px;height:48px;flex-shrink:0;border-radius:11px;display:grid;place-items:center;background:var(--surface-3);color:var(--muted);border:1px solid var(--line);font-size:18px}
#uzum-inv-modal .uz-pimg-skel{width:48px;height:48px;flex-shrink:0;border-radius:11px;background:linear-gradient(90deg,var(--surface-2) 25%,var(--surface-3) 50%,var(--surface-2) 75%);background-size:200% 100%;animation:uzShimmer 1.3s ease-in-out infinite}
#uzum-inv-modal .uz-pinfo{display:flex;flex-direction:column;gap:3px;min-width:0}
#uzum-inv-modal .uz-pinfo b{font-size:13.5px;font-weight:800;word-break:break-word}
#uzum-inv-modal .uz-pinfo small{color:var(--muted);font-size:12px;word-break:break-word}
#uzum-inv-modal .uz-sh-prod{display:flex;flex-direction:column;gap:3px;min-width:190px;max-width:340px}
#uzum-inv-modal .uz-sh-prod b{font-size:13px;font-weight:750;line-height:1.3;word-break:break-word}
#uzum-inv-modal .uz-sh-prod small{font-size:11.5px;color:var(--muted);font-family:ui-monospace,Consolas,monospace;word-break:break-all}
#uzum-inv-modal .uz-sh-multi{display:flex;flex-direction:column;gap:6px}
#uzum-inv-modal .uz-sh-item{display:flex;align-items:center;gap:8px}

#uzum-inv-modal .uz-scanrow{display:flex;gap:10px;margin-bottom:16px}
#uzum-inv-modal .uz-scanwrap{position:relative;flex:1;min-width:0;display:flex;align-items:center}
#uzum-inv-modal .uz-scanic{position:absolute;left:15px;width:20px;height:20px;color:var(--primary);opacity:.85;pointer-events:none}
#uzum-inv-modal .uz-scanwrap .uz-scan{padding-left:44px}
#uzum-inv-modal .uz-scan{width:100%;flex:1;min-width:0;min-height:52px;padding:0 16px;border-radius:14px;border:2px solid color-mix(in srgb,var(--primary) 58%,var(--line-2));background:var(--surface);box-shadow:var(--spec);color:var(--text);font-size:15px;font-weight:650;outline:none;transition:border-color .16s,box-shadow .16s}
#uzum-inv-modal .uz-scan:focus{border-color:var(--accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 18%,transparent),0 8px 24px color-mix(in srgb,var(--primary) 20%,transparent)}
#uzum-inv-modal .uz-listh{display:flex;align-items:center;justify-content:space-between;margin:0 2px 10px}
#uzum-inv-modal .uz-listh span{font-weight:800;font-size:14px}
#uzum-inv-modal .uz-list{max-height:310px;overflow:auto;background:var(--surface);border:1px solid var(--line);border-radius:18px;box-shadow:var(--card-shadow)}
#uzum-inv-modal .uz-list tbody tr:first-child{animation:uzRowIn .24s ease both}
#uzum-inv-modal .uz-search{margin-bottom:14px}
#uzum-inv-modal .uz-search .uz-scanrow{margin:10px 0 0}
#uzum-inv-modal .uz-search .uz-scanrow .uz-scan{min-height:48px;font-size:14px}

#uzum-inv-modal .uz-tw{overflow-x:auto}
#uzum-inv-modal .uz-tbl{width:100%;min-width:560px;border-collapse:separate;border-spacing:0;font-size:13px}
#uzum-inv-modal .uz-tbl th{position:sticky;top:0;z-index:1;padding:12px 15px;text-align:left;background:var(--surface-2);color:var(--muted);font-size:10.5px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;white-space:nowrap}
#uzum-inv-modal .uz-tbl td{padding:12px 15px;border-top:1px solid var(--line);vertical-align:middle}
#uzum-inv-modal .uz-tbl tbody tr{transition:background .12s ease}
#uzum-inv-modal .uz-tbl tbody tr:hover td{background:color-mix(in srgb,var(--primary) 6%,var(--surface-2))}
#uzum-inv-modal .uz-tbl .r{text-align:right;font-weight:800;white-space:nowrap}
#uzum-inv-modal .uz-mono{font-family:ui-monospace,Consolas,monospace;font-weight:700}
#uzum-inv-modal .uz-tag{display:inline-flex;align-items:center;padding:3px 9px;margin-left:6px;border-radius:7px;font-size:10.5px;font-weight:800;white-space:nowrap;vertical-align:middle;color:var(--c,var(--muted));background:var(--cs,var(--surface-2));border:1px solid color-mix(in srgb,var(--c,var(--muted)) 28%,transparent)}
#uzum-inv-modal .uz-st{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;white-space:nowrap;color:var(--c,var(--muted))}
#uzum-inv-modal .uz-st::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}

#uzum-inv-modal .uz-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(138px,1fr));gap:11px;margin-bottom:14px}
#uzum-inv-modal .uz-tile{position:relative;overflow:hidden;min-width:0;padding:16px 15px;border-radius:17px;color:var(--c,var(--muted));background:var(--surface);border:1px solid color-mix(in srgb,var(--c,var(--muted)) 26%,var(--line));box-shadow:var(--card-shadow);cursor:pointer;transition:transform .18s cubic-bezier(.22,1,.36,1),box-shadow .18s ease,border-color .18s ease;animation:uzPopIn .28s cubic-bezier(.22,1,.36,1) both}
#uzum-inv-modal .uz-tile::before{content:"";position:absolute;top:0;left:0;right:0;height:3px;background:var(--c,var(--muted));opacity:.85}
#uzum-inv-modal .uz-tile:hover{transform:translateY(-3px);border-color:var(--c,var(--primary));box-shadow:0 12px 26px color-mix(in srgb,var(--c,var(--primary)) 22%,transparent)}
#uzum-inv-modal .uz-tile .n{font-size:29px;font-weight:900;line-height:1;font-variant-numeric:tabular-nums;letter-spacing:-.5px}
#uzum-inv-modal .uz-tile .t{margin-top:8px;font-size:12px;font-weight:750;color:var(--text);opacity:.88;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#uzum-inv-modal .uz-tile .u{margin-top:3px;font-size:12px;font-weight:800;color:var(--c,var(--muted));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

#uzum-inv-modal .uz-rep-bar{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px}
#uzum-inv-modal .uz-rep-bar .uz-hsearch{margin-bottom:0;flex:1 1 240px}
#uzum-inv-modal .uz-photo-st{display:inline-flex;align-items:center;gap:7px;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:750;color:var(--info);background:color-mix(in srgb,var(--info) 12%,transparent);border:1px solid color-mix(in srgb,var(--info) 28%,transparent)}
#uzum-inv-modal .uz-photo-st.ok{color:var(--ok);background:color-mix(in srgb,var(--ok) 12%,transparent);border-color:color-mix(in srgb,var(--ok) 28%,transparent)}

#uzum-inv-modal .uz-banner{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 16px;margin-bottom:12px;border-radius:14px;font-weight:800;color:var(--c);background:var(--cs);border:1px solid color-mix(in srgb,var(--c) 35%,transparent)}
#uzum-inv-modal .uz-meta{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
#uzum-inv-modal .uz-chip{display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:999px;background:var(--surface);border:1px solid var(--line);box-shadow:var(--spec);font-size:12.5px;font-weight:700;color:var(--muted)}
#uzum-inv-modal .uz-chip b{color:var(--text);font-weight:900;font-variant-numeric:tabular-nums}
#uzum-inv-modal .uz-sec{background:var(--surface);border:1px solid var(--line);border-radius:18px;overflow:hidden;margin-bottom:14px;box-shadow:var(--card-shadow)}
#uzum-inv-modal .uz-sec.uz-hl{animation:uzHighlight 1.1s ease both}
#uzum-inv-modal .uz-sec-h{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:13px 18px;border-bottom:1px solid var(--line);background:var(--cs,var(--surface-2))}
#uzum-inv-modal .uz-sec-t{display:flex;align-items:center;gap:10px;font-weight:800;font-size:14px;color:var(--c,var(--text))}
#uzum-inv-modal .uz-sec-t::before{content:"";width:10px;height:10px;border-radius:4px;background:var(--c,var(--muted))}
#uzum-inv-modal .uz-pill{font-size:12px;font-weight:750;color:var(--muted);background:var(--surface);border:1px solid var(--line);padding:4px 11px;border-radius:999px;white-space:nowrap}
#uzum-inv-modal .uz-none{padding:18px;color:var(--muted);font-size:13px}
#uzum-inv-modal .uz-none.ok{color:var(--ok);font-weight:700}

#uzum-inv-modal .uz-hsearch{width:min(360px,100%);min-height:42px;padding:0 14px;margin-bottom:14px;border-radius:13px;border:1px solid var(--line-2);background:var(--surface);color:var(--text);outline:none;transition:border-color .15s,box-shadow .15s}
#uzum-inv-modal .uz-hsearch:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 18%,transparent)}
#uzum-inv-modal .uz-hcard{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:14px;padding:18px 20px;margin-bottom:12px;background:var(--surface);border:1px solid var(--line);border-radius:18px;box-shadow:var(--card-shadow);transition:transform .16s ease,border-color .16s ease}
#uzum-inv-modal .uz-hcard:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--primary) 42%,var(--line-2))}
#uzum-inv-modal .uz-hname{font-weight:800;font-size:15px;min-width:0}
#uzum-inv-modal .uz-hname small{display:block;margin-top:3px;font-size:12px;color:var(--muted);font-weight:600}
#uzum-inv-modal .uz-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
#uzum-inv-modal .uz-tc{font-size:11.5px;font-weight:800;padding:4px 10px;border-radius:8px;color:var(--c,var(--muted));background:var(--cs,var(--surface-2))}
#uzum-inv-modal .uz-acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center}

#uzum-inv-modal .uz-set-top{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px}
#uzum-inv-modal .uz-set-top .uz-hsearch{margin-bottom:0;flex:1 1 220px}
#uzum-inv-modal .uz-set-tabs{display:flex;flex-wrap:wrap;gap:6px}
#uzum-inv-modal .uz-stab{padding:7px 14px;border-radius:999px;border:1px solid var(--line-2);background:var(--surface);color:var(--muted);font-size:12.5px;font-weight:750;cursor:pointer;transition:all .16s ease}
#uzum-inv-modal .uz-stab:hover{border-color:var(--primary);color:var(--text);transform:translateY(-1px)}
#uzum-inv-modal .uz-stab.on{background:var(--primary-grad);border-color:transparent;color:#fff;box-shadow:0 6px 16px rgba(99,102,241,.36)}
#uzum-inv-modal .uz-grp{display:flex;align-items:center;gap:8px;font-size:11.5px;font-weight:900;letter-spacing:.75px;text-transform:uppercase;color:var(--accent);margin:16px 3px 7px}
#uzum-inv-modal .uz-setcard{padding:4px 18px;margin-bottom:14px}
#uzum-inv-modal .uz-setrow{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:15px 0;border-bottom:1px solid var(--line)}
#uzum-inv-modal .uz-setrow:last-child{border-bottom:0}
#uzum-inv-modal .uz-setlead{display:flex;align-items:center;gap:13px;min-width:0;flex:1}
#uzum-inv-modal .uz-setic{width:38px;height:38px;flex-shrink:0;border-radius:12px;display:grid;place-items:center;font-size:17px;background:var(--surface-2);border:1px solid var(--line-2);box-shadow:var(--spec)}
#uzum-inv-modal .uz-setinfo{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
#uzum-inv-modal .uz-setinfo b{display:flex;align-items:center;flex-wrap:wrap;gap:7px;font-size:14px;font-weight:800}
#uzum-inv-modal .uz-setinfo .uz-muted{font-size:12.5px;line-height:1.4}
#uzum-inv-modal .uz-setctl{flex-shrink:0;display:flex;align-items:center;flex-wrap:wrap;gap:8px;justify-content:flex-end}
#uzum-inv-modal .uz-in{min-height:40px;padding:0 12px;border-radius:12px;border:1px solid var(--line-2);background:var(--surface-2);color:var(--text);font-size:13.5px;font-weight:700;outline:none;transition:border-color .15s,box-shadow .15s}
#uzum-inv-modal .uz-in:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 18%,transparent)}
#uzum-inv-modal .uz-in-sm{width:auto;min-width:108px}
#uzum-inv-modal .uz-in-wide{width:min(280px,52vw);font-size:13px;font-family:ui-monospace,Consolas,monospace}

#uzum-inv-modal .uz-toggle{position:relative;display:inline-flex;align-items:center;gap:10px;padding:0;border:0;background:transparent;color:var(--muted);font-weight:750;font-size:12.5px;cursor:pointer}
#uzum-inv-modal .uz-toggle-track{position:relative;width:50px;height:28px;border-radius:999px;background:var(--surface-3);border:1px solid var(--line-2);transition:background .2s ease,border-color .2s ease}
#uzum-inv-modal .uz-toggle-k{position:absolute;top:2px;left:2px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.28);transition:transform .24s cubic-bezier(.34,1.56,.64,1)}
#uzum-inv-modal .uz-toggle.on{color:var(--ok)}
#uzum-inv-modal .uz-toggle.on .uz-toggle-track{background:linear-gradient(135deg,#10b981,#06b6d4);border-color:transparent}
#uzum-inv-modal .uz-toggle.on .uz-toggle-k{transform:translateX(22px)}

#uzum-inv-modal .uz-seg{display:inline-flex;padding:3px;border-radius:12px;background:var(--surface-2);border:1px solid var(--line)}
#uzum-inv-modal .uz-seg button{padding:6px 12px;border:0;border-radius:9px;background:transparent;color:var(--muted);font-size:12.5px;font-weight:750;cursor:pointer;transition:all .16s ease;white-space:nowrap}
#uzum-inv-modal .uz-seg button:hover{color:var(--text)}
#uzum-inv-modal .uz-seg button.on{background:var(--primary-grad);color:#fff;box-shadow:0 4px 12px rgba(99,102,241,.36)}

#uzum-inv-modal .uz-range-w{display:flex;align-items:center;gap:10px}
#uzum-inv-modal .uz-range{width:150px;accent-color:var(--primary);cursor:pointer}
#uzum-inv-modal .uz-kbd{display:inline-flex;align-items:center;padding:3px 8px;border-radius:7px;background:var(--surface-2);border:1px solid var(--line-2);font:700 11.5px/1.2 ui-monospace,Consolas,monospace;color:var(--text)}
#uzum-inv-modal .uz-setfoot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:8px;padding:15px 20px;border-radius:18px;background:var(--surface);border:1px solid var(--line);box-shadow:var(--card-shadow)}
#uzum-inv-modal .uz-usage{width:185px}
#uzum-inv-modal .uz-usage .uz-meter{height:8px;margin-top:5px}
#uzum-inv-modal .uz-tg-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap;justify-content:flex-end}
#uzum-inv-modal .uz-tg-st{font-size:12px;font-weight:750;padding:4px 10px;border-radius:8px;color:var(--c,var(--muted));background:var(--cs,var(--surface-2));border:1px solid color-mix(in srgb,var(--c,var(--muted)) 25%,transparent)}

#uzum-inv-modal .uz-dd{display:flex;flex-direction:column;gap:6px;margin-top:14px}
#uzum-inv-modal .uz-dd-btn{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:52px;padding:8px 16px;border-radius:14px;border:1px solid var(--line-2);background:var(--surface-2);color:var(--text);text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s}
#uzum-inv-modal .uz-dd-btn:not(:disabled):hover,#uzum-inv-modal .uz-dd-btn[aria-expanded="true"]{border-color:var(--primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary) 18%,transparent)}
#uzum-inv-modal .uz-dd-btn:disabled{opacity:.55;cursor:default}
#uzum-inv-modal .uz-dd-val{display:flex;flex-direction:column;min-width:0}
#uzum-inv-modal .uz-dd-val b{font-size:14.5px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#uzum-inv-modal .uz-dd-val small{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--muted)}
#uzum-inv-modal .uz-dd-arrow{color:var(--muted);transition:transform .18s ease}
#uzum-inv-modal .uz-dd-btn[aria-expanded="true"] .uz-dd-arrow{transform:rotate(180deg)}
#uzum-inv-modal .uz-picker{padding:10px;border-radius:14px;background:var(--surface-2);border:1px solid var(--line-2);animation:uzPopIn .16s ease both}
#uzum-inv-modal .uz-dd-tools{display:flex;gap:8px}
#uzum-inv-modal .uz-dd-tools .uz-scan{min-height:44px;font-size:14px}
#uzum-inv-modal .uz-picker-list{max-height:300px;overflow:auto;margin-top:8px;border-radius:12px;background:var(--surface);border:1px solid var(--line)}
#uzum-inv-modal .uz-dd-grp{position:sticky;top:0;z-index:1;display:flex;justify-content:space-between;padding:6px 14px;background:var(--surface-3);font-size:10.5px;font-weight:800;letter-spacing:.7px;color:var(--muted)}
#uzum-inv-modal .uz-pvzitem{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:10px 14px;scroll-margin-top:28px;border:0;border-top:1px solid var(--line);background:transparent;color:var(--text);text-align:left;cursor:pointer}
#uzum-inv-modal .uz-pvzitem:hover,#uzum-inv-modal .uz-pvzitem.cur{background:color-mix(in srgb,var(--primary) 14%,transparent)}
#uzum-inv-modal .uz-pvzitem.on b{color:var(--primary)}
#uzum-inv-modal .uz-pvzitem.on b::before{content:"✓ "}
#uzum-inv-modal .uz-pvzitem b{font-size:13.5px;font-weight:750;min-width:0;word-break:break-word}
#uzum-inv-modal .uz-pvzitem small{flex-shrink:0;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--muted)}

#uzum-inv-modal .uz-toasts{position:fixed;right:26px;bottom:26px;z-index:1000010;display:flex;flex-direction:column;gap:8px;max-width:min(380px,90vw);pointer-events:none}
#uzum-inv-modal .uz-toast{padding:12px 17px;border-radius:14px;font-size:13px;font-weight:750;color:#fff;background:color-mix(in srgb,var(--c,var(--primary)) 86%,#060a14);border:1px solid rgba(255,255,255,.18);box-shadow:0 14px 34px rgba(0,0,0,.42);backdrop-filter:blur(8px);animation:uzToastIn .24s cubic-bezier(.22,1,.36,1) both}
#uzum-inv-modal .uz-toast.out{animation:uzToastOut .22s ease both}

#uzum-inv-modal .uz-lb{position:fixed;inset:0;z-index:1000020;display:none;align-items:center;justify-content:center;padding:24px;background:rgba(2,6,18,.84);backdrop-filter:blur(10px);animation:uzBackdropIn .18s ease both}
#uzum-inv-modal .uz-lb-card{position:relative;max-width:min(580px,92vw);max-height:88vh;display:flex;flex-direction:column;gap:12px;padding:18px;border-radius:22px;background:var(--surface);border:1px solid var(--line-2);box-shadow:var(--shadow);animation:uzModalIn .22s cubic-bezier(.22,1,.36,1) both}
#uzum-inv-modal .uz-lb-x{position:absolute;top:12px;right:12px;z-index:2}
#uzum-inv-modal .uz-lb-img{max-width:100%;max-height:66vh;object-fit:contain;border-radius:15px;background:var(--surface-2)}
#uzum-inv-modal .uz-lb-cap{display:flex;flex-direction:column;gap:3px;padding-right:40px}
#uzum-inv-modal .uz-lb-cap b{font-size:14.5px;font-weight:800}
#uzum-inv-modal .uz-lb-cap small{color:var(--muted);font-family:ui-monospace,Consolas,monospace}

#uzum-inv-modal.uz-compact .uz-card{padding:13px 15px}
#uzum-inv-modal.uz-compact .uz-tbl td,#uzum-inv-modal.uz-compact .uz-tbl th{padding:8px 11px}
#uzum-inv-modal.uz-compact .uz-sec-h{padding:9px 14px}
#uzum-inv-modal.uz-compact .uz-body{padding:4px 18px 18px}
#uzum-inv-modal.uz-compact .uz-setrow{padding:10px 0}
#uzum-inv-modal .uz-c{color:var(--c,var(--text))}

@media (max-width:980px){
  #uzum-inv-modal .uz-app{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}
  #uzum-inv-modal .uz-side{flex-direction:row;flex-wrap:wrap;align-items:center;gap:10px;padding:16px 16px 12px;overflow:visible}
  #uzum-inv-modal .uz-side::before,#uzum-inv-modal .uz-brand-s,#uzum-inv-modal .uz-pvzcard{display:none}
  #uzum-inv-modal .uz-nav{flex-direction:row;flex:1;min-width:0}
  #uzum-inv-modal .uz-navbtn{width:auto;padding:8px 11px}
  #uzum-inv-modal .uz-navbottom{flex-direction:row;margin-top:0;padding-top:0;border-top:0;align-items:center}
  #uzum-inv-modal .uz-quickrow{display:none}
  #uzum-inv-modal .uz-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  #uzum-inv-modal .uz-stat-ring{grid-column:span 2}
}
@media (max-width:640px){
  #uzum-inv-modal{padding:0}
  #uzum-inv-modal .uz-app{width:100%;height:100%;border-radius:0;border:0;box-shadow:none}
  #uzum-inv-modal .uz-side{gap:8px;padding:13px 12px 10px}
  #uzum-inv-modal .uz-brand-t{display:none}
  #uzum-inv-modal .uz-navbtn{padding:8px 9px;white-space:nowrap}
  #uzum-inv-modal .uz-navbtn>span:not(.uz-navic):not(.uz-badge){display:none}
  #uzum-inv-modal .uz-head{padding:14px 16px 10px}
  #uzum-inv-modal .uz-h1{font-size:18px;white-space:normal}
  #uzum-inv-modal .uz-steps{padding:0 16px 12px;gap:8px}
  #uzum-inv-modal .uz-step{justify-content:center;padding:8px}
  #uzum-inv-modal .uz-step .lbl{display:none}
  #uzum-inv-modal .uz-body{padding:4px 14px 22px}
  #uzum-inv-modal .uz-infos{grid-template-columns:1fr}
  #uzum-inv-modal .uz-setup-acts .uz-btn{flex:1 1 100%}
  #uzum-inv-modal .uz-work{grid-template-columns:1fr}
  #uzum-inv-modal .uz-stats{gap:8px}
  #uzum-inv-modal .uz-stat b{font-size:21px}
  #uzum-inv-modal .uz-tbl{min-width:0}
  #uzum-inv-modal .uz-tbl thead{display:none}
  #uzum-inv-modal .uz-tbl,#uzum-inv-modal .uz-tbl tbody,#uzum-inv-modal .uz-tbl tr,#uzum-inv-modal .uz-tbl td{display:block;width:100%}
  #uzum-inv-modal .uz-tbl tr{padding:10px 14px;border-top:1px solid var(--line)}
  #uzum-inv-modal .uz-tbl td{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:5px 0;border:0;text-align:right}
  #uzum-inv-modal .uz-tbl td::before{content:attr(data-l);flex-shrink:0;font-size:10.5px;font-weight:800;text-transform:uppercase;color:var(--muted);text-align:left}
  #uzum-inv-modal .uz-tbl td:empty{display:none}
  #uzum-inv-modal .uz-hcard{flex-direction:column;align-items:stretch}
  #uzum-inv-modal .uz-acts .uz-btn{flex:1}
  #uzum-inv-modal .uz-setrow{flex-direction:column;align-items:flex-start}
  #uzum-inv-modal .uz-setctl{width:100%;justify-content:flex-start}
  #uzum-inv-modal .uz-setic{width:34px;height:34px;font-size:15px}
  #uzum-inv-modal .uz-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
}
`;

  function ensureStyle() {
    if ($('uzum-inv-style')) return;
    const st = document.createElement('style');
    st.id = 'uzum-inv-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ---------------------------------------------------------------- UI helpers
  function tbl(heads, rows, rowAttrs) {
    const head = heads.map(h => `<th>${escHtml(h)}</th>`).join('');
    const body = rows.map((cells, rIdx) => {
      const attr = rowAttrs && rowAttrs[rIdx] ? ' ' + rowAttrs[rIdx] : '';
      return `<tr${attr}>${cells.map((c, i) => `<td data-l="${escHtml(heads[i] || '')}">${c}</td>`).join('')}</tr>`;
    }).join('');
    return `<div class="uz-tw"><table class="uz-tbl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  function sectionHtml(id, cls, title, cnt, units, body, extraHeaderHtml = '') {
    return `<section id="${escHtml(id)}" class="uz-sec ${cls}"><div class="uz-sec-h"><span class="uz-sec-t">${escHtml(title)}</span><div class="uz-acts">${extraHeaderHtml}<span class="uz-pill">${escHtml(t('pos', cnt))} · ${escHtml(units)}</span></div></div>${body}</section>`;
  }

  function noneHtml(txt, ok) {
    return `<div class="uz-none ${ok ? 'ok' : ''}">${escHtml(txt)}</div>`;
  }

  function setInfo(id, value, kind) {
    const el = $(id);
    if (!el) return;
    const cls = { ok: 's-ok', bad: 's-bad', busy: 's-search', warn: 's-warn', mut: 's-mut' }[kind] || 's-mut';
    el.className = 'uz-info ' + cls;
    el.querySelector('b').textContent = value;
  }

  function isModalOpen() {
    const m = $('uzum-inv-modal');
    return !!m && m.style.display === 'flex';
  }

  function isScanningActive() {
    return isModalOpen() && state.screen === 'scan';
  }

  function isTypingElsewhere() {
    const a = document.activeElement;
    if (!a || a === $('u-barcode-input')) return false;
    return a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable;
  }

  function focusScanInput() {
    const inp = $('u-barcode-input');
    if (inp && isScanningActive()) inp.focus({ preventScroll: true });
  }

  function closeModal() {
    closeLightbox();
    const m = $('uzum-inv-modal');
    if (m) m.style.display = 'none';
  }

  function productImgHtml(p, small = false) {
    if (!S.showImages || !p || !p.imageUrl) return '';
    const title = escHtml(p.title || p.fullName || '');
    const sub = escHtml(p.barcode || p.sku || p.id || '');
    return `<img class="uz-pimg${small ? ' uz-pimg-sm' : ''}" src="${escHtml(p.imageUrl)}" data-zoom="${escHtml(p.imageUrl)}" data-zoom-t="${title}" data-zoom-s="${sub}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  }

  function shortageImgHtml(sh, loading = false) {
    if (!S.showImages) return '<span class="uz-muted">—</span>';
    if (sh.imageUrl) {
      return productImgHtml({ imageUrl: sh.imageUrl, title: sh.title || '', sku: sh.sku || '' }, true);
    }
    if (loading) return `<div class="uz-pimg-skel"></div>`;
    return `<div class="uz-pimg-ph" title="${escHtml(t('noProductTitle'))}">📦</div>`;
  }

  function shortageProductHtml(sh) {
    const items = Array.isArray(sh.items) ? sh.items : [];
    if (items.length > 1) {
      return `<div class="uz-sh-prod uz-sh-multi">${items.map(it => {
        const name = it.title || t('noProductTitle');
        const sku = it.sku ? `SKU ${it.sku} · ${t('pcs', it.qty)}` : t('pcs', it.qty);
        return `<div class="uz-sh-item"><div><b>${escHtml(cut(name, 80))}</b><br><small>${escHtml(sku)}</small></div></div>`;
      }).join('')}</div>`;
    }
    const name = sh.title || (items[0] && items[0].title) || t('noProductTitle');
    const sku = (items[0] && items[0].sku) || sh.sku || '';
    return `<div class="uz-sh-prod"><b>${escHtml(cut(name, 110))}</b>${sku ? `<small>${escHtml(sku)}</small>` : ''}</div>`;
  }

  function productCardHtml(p, large) {
    if (!p) return '';
    const price = p.sellPrice ? `<span class="uz-tc s-mut">${escHtml(fmtMoney(p.sellPrice))}</span>` : '';
    return `<div class="uz-prod ${large ? 'uz-prod-lg' : ''}">${productImgHtml(p)}<div class="uz-pinfo">
      <b>${escHtml(p.title || p.fullName || t('noName'))}</b>
      <small>SKU ${escHtml(p.id)}${p.productId ? ' · ID ' + escHtml(p.productId) : ''}</small>
      ${p.description ? `<small>${escHtml(cut(p.description, 140))}</small>` : ''}
      <div class="uz-chips"><span class="uz-tc s-ok">${escHtml(t('stockLbl'))}: ${escHtml(String(p.qtyAvailable ?? '—'))}</span>${price}</div>
    </div></div>`;
  }

  function deliveredRowsHtml(rows) {
    if (!rows.length) return noneHtml(t('searchNoRows'), false);
    return tbl([t('thWmsOrder'), t('thWmsCell'), t('thStatus'), t('thQty'), t('thInList')], rows.map(r => {
      const inList = !!state.ordersMap[String(r.b2cOrderId)];
      return [
        `<span class="uz-mono">${escHtml(String(r.b2cOrderId))}</span>`,
        `<span class="uz-mono">${escHtml(String(r.cellId ?? '—'))}</span>`,
        escHtml(String(r.status || '—')),
        `<span class="r">${escHtml(t('pcs', Number(r.itemAmount) || 1))}</span>`,
        inList ? `<span class="uz-st s-ok">${escHtml(t('yes'))}</span>` : `<span class="uz-st s-warn">${escHtml(t('no'))}</span>`
      ];
    }));
  }

  function refsHtml(refs) {
    if (!refs || !refs.length) return '—';
    const shown = refs.slice(0, 3).map(x =>
      `<span class="uz-mono">#${escHtml(x.orderId)}</span> <span class="uz-muted">${escHtml(t('cellWord'))} ${escHtml(x.cellId || '—')}</span>`
    ).join('<br>');
    return refs.length > 3 ? `${shown}<br><span class="uz-muted">+${refs.length - 3}</span>` : shown;
  }

  function updateBadges() {
    const bh = $('u-badge-hist');
    if (bh) {
      const n = getHistoryList().length;
      bh.textContent = String(n);
      bh.style.display = n > 0 ? 'grid' : 'none';
    }
    const bu = $('u-badge-unl');
    if (bu) bu.style.display = 'none';
    const btn = $('uzum-inv-btn');
    if (btn) {
      let dot = btn.querySelector('.uz-btn-dot');
      const running = timing.running && state.totalOrdersCount > 0;
      if (running && !dot) {
        dot = document.createElement('span');
        dot.className = 'uz-btn-dot';
        btn.appendChild(dot);
      } else if (!running && dot) {
        dot.remove();
      }
    }
  }

  function updateSidePvz() {
    const a = $('u-side-pvz');
    if (a) a.textContent = state.activePvzName || '—';
    const b = $('u-side-dp');
    if (b) b.textContent = state.dpKey || '—';
  }

  // ---------------------------------------------------------------- setup
  function renderSetup() {
    if (!$('u-start-screen')) return;
    const ds = state.detectStatus;
    setInfo('u-i-pvz', state.activePvzName || '—', state.activePvzName ? 'ok' : 'bad');
    setInfo('u-i-dp', state.dpKey || '—', state.dpKey ? 'ok' : 'bad');
    setInfo('u-i-orders', detectOrdersCount(), 'mut');
    const tok = getTgToken();
    if (!tok) setInfo('u-i-tg', t('tgMissing'), 'bad');
    else if (!TG_TOKEN_RE.test(tok)) setInfo('u-i-tg', t('tgBad'), 'bad');
    else setInfo('u-i-tg', t('tgOk'), 'ok');

    const map = {
      idle: ['s-mut', t('detectIdle'), ''],
      busy: ['s-search', t('detecting'), '<span class="uz-spin"></span>'],
      ok: ['s-ok', t('detectOk'), ''],
      fail: ['s-bad', t('detectFail'), '']
    };
    let [cls, txt, ic] = map[ds] || map.idle;
    if (ds === 'ok' && state.pvzSource === 'manual') txt = t('pvzSelected');
    else if (ds === 'ok' && state.pvzSource === 'list') txt = t('pvzVerified');
    const st = $('u-detect-status');
    st.className = 'uz-dpst ' + cls;
    st.innerHTML = `${ic}<span>${escHtml(txt)}</span>`;
    const heroWrap = $('u-start-hero');
    if (heroWrap) heroWrap.setAttribute('data-st', ds);

    const adm = $('u-admin');
    if (ds === 'fail') {
      adm.style.display = '';
      adm.innerHTML = `<b>${escHtml(t('adminContact'))}</b>${state.detectError ? `<small>${escHtml(state.detectError)}</small>` : ''}`;
    } else {
      adm.style.display = 'none';
      adm.innerHTML = '';
    }
    const picked = !!state.dpKey;
    $('u-dd-name').textContent = picked ? state.activePvzName : t('pvzDdPlaceholder');
    $('u-dd-key').textContent = picked ? state.dpKey : '';
    $('u-pick-btn').disabled = state.detecting || ds === 'busy' || state.loading;
    $('u-load-btn').disabled = ds !== 'ok' || state.loading;
    $('u-detect-btn').disabled = state.detecting;
  }

  // ---------------------------------------------------------------- scan screen
  function triggerScanFeedback(statusType) {
    const card = document.querySelector('#u-scan-screen .uz-lastcard');
    if (!card || !S.animations) return;
    const flashMap = {
      OK: ['rgba(16,185,129,.5)', 'rgba(16,185,129,.12)', false],
      CELL: ['rgba(124,92,255,.55)', 'rgba(124,92,255,.12)', false],
      ACCEPTANCE: ['rgba(6,182,212,.5)', 'rgba(6,182,212,.12)', false],
      RETURN: ['rgba(167,139,250,.55)', 'rgba(167,139,250,.14)', false],
      WMS: ['rgba(59,130,246,.5)', 'rgba(59,130,246,.12)', false],
      FOREIGN: ['rgba(244,63,94,.6)', 'rgba(244,63,94,.14)', true],
      INFO: ['rgba(245,158,11,.5)', 'rgba(245,158,11,.12)', false]
    };
    const cfg = flashMap[statusType];
    if (!cfg) return;
    card.style.setProperty('--flash-c', cfg[0]);
    card.style.setProperty('--flash-bg', cfg[1]);
    card.classList.remove('uz-flash', 'uz-shake');
    void card.offsetWidth;
    card.classList.add(cfg[2] ? 'uz-shake' : 'uz-flash');
  }

  function renderCellItems() {
    const box = $('u-cell-items');
    if (!box) return;
    const cell = state.activeCell;
    const orderItems = (cell && state.factCellUnits[cell]) || {};
    const accItems = (cell && state.acceptanceScans[cell]) || {};
    const retItems = (cell && state.returnScans[cell]) || {};
    const forItems = (cell && state.foreignScans[cell]) || {};
    const wmsItems = (cell && state.wmsScans[cell]) || {};
    const rows = [];

    Object.entries(orderItems).forEach(([oId, qty]) => {
      const o = state.ordersMap[oId] || {};
      rows.push([
        `<b>${escHtml(t('orderLabel', o.pid || oId))}</b>${kindBadgeHtml(o)} <span class="uz-muted">${safeCustomerName(o.customer)}</span>`,
        `<span class="r uz-c s-ok">${escHtml(t('pcs', qty))}</span>`
      ]);
    });
    Object.entries(accItems).forEach(([code, d]) => {
      rows.push([`<span class="uz-mono">${escHtml(code)}</span><span class="uz-tag s-acc">${escHtml(t('badgeAcc'))}</span>`, `<span class="r uz-c s-acc">+${escHtml(t('pcs', d.count))}</span>`]);
    });
    Object.entries(retItems).forEach(([code, d]) => {
      rows.push([`<span class="uz-mono">${escHtml(code)}</span><span class="uz-tag s-ret">${escHtml(t('badgeRet'))}</span>`, `<span class="r uz-c s-ret">+${escHtml(t('pcs', d.count))}</span>`]);
    });
    Object.entries(wmsItems).forEach(([code, d]) => {
      rows.push([
        `<span class="uz-mono">${escHtml(code)}</span><span class="uz-tag s-info">${escHtml(t('badgeWms'))}</span>${d.product ? `<br><small class="uz-muted">${escHtml(cut(d.product.title, 50))}</small>` : ''}`,
        `<span class="r uz-c s-info">+${escHtml(t('pcs', d.count))}</span>`
      ]);
    });
    Object.entries(forItems).forEach(([code, qty]) => {
      rows.push([`<span class="uz-mono">${escHtml(code)}</span><span class="uz-tag s-bad">${escHtml(t('badgeForeign'))}</span>`, `<span class="r uz-c s-bad">+${escHtml(t('pcs', qty))}</span>`]);
    });

    if (!rows.length) {
      box.innerHTML = `<div class="uz-empty">${escHtml(cell ? t('emptyCell') : t('hintNeedCell'))}</div>`;
      return;
    }
    box.innerHTML = tbl([t('colOrderBarcode'), t('colQty')], rows);
  }

  function renderProduct(p) {
    const el = $('u-product');
    if (el) el.innerHTML = p ? productCardHtml(p, false) : '';
  }

  function updateTimerUI() {
    const a = $('u-timer');
    if (!a) return;
    const tm = timingSnapshot();
    a.textContent = fmtDur(tm.activeMs);
    const tot = $('u-timer-total');
    if (tot) tot.textContent = `${t('timeTotal')}: ${fmtDur(tm.totalMs)}`;
  }

  function updateScannerUI(lastBarcode, statusType, hintText, product, flash = false) {
    const cellEl = $('u-active-cell');
    if (!cellEl) return;
    cellEl.textContent = state.activeCell || t('cellPlaceholder');
    cellEl.classList.toggle('empty', !state.activeCell);
    if (lastBarcode != null) {
      $('u-last-barcode').textContent = lastBarcode;
      renderProduct(product || null);
    }
    $('u-sc-orders').textContent = state.totalOrdersCount;
    $('u-sc-plan').textContent = t('pcs', state.totalPlanUnits);
    $('u-sc-total').textContent = t('pcs', state.totalScannedUnits);

    const found = Object.values(state.factGlobal).reduce((a, b) => a + b, 0);
    const pct = state.totalPlanUnits ? Math.min(100, Math.round((found / state.totalPlanUnits) * 100)) : 0;
    const fg = $('u-ring-fg');
    fg.style.strokeDasharray = String(RING_C);
    fg.style.strokeDashoffset = String(RING_C * (1 - pct / 100));
    $('u-ring-t').textContent = pct + '%';
    $('u-bar-fill').style.width = pct + '%';
    $('u-bar-label').textContent = t('barLabel', found, state.totalPlanUnits);

    const hintCls = { OK: 's-ok', INFO: 's-warn', ACCEPTANCE: 's-acc', RETURN: 's-ret', FOREIGN: 's-bad', SEARCH: 's-search', CELL: 's-search', WMS: 's-info' };
    const hint = $('u-scan-hint');
    hint.className = 'uz-hint ' + (hintCls[statusType] || '');
    const spin = statusType === 'SEARCH' ? '<span class="uz-spin"></span> ' : '';
    hint.innerHTML = spin + escHtml(hintText || (state.activeCell ? t('hintScanItems') : t('hintNeedCell')));

    if (flash && statusType) triggerScanFeedback(statusType);

    renderCellItems();
    updateTimerUI();
    updateBadges();
  }

  // ---------------------------------------------------------------- report screen
  function filterRowsByQuery(list, q) {
    if (!q) return list;
    return list.filter(item => JSON.stringify(item).toLowerCase().includes(q));
  }

  function renderReportScreen() {
    refreshLocale();
    const r = buildReport();
    const partnerIssues = r.partnerOrders.filter(p => p.status !== 'OK');
    const unlCnt = r.inAcceptance.length + r.wmsUnlisted.length;
    const unlUnits = r.totalAcceptanceUnits + r.totalWmsUnits;
    const issues = r.pureShortages.length + r.mismatchedCells.length + unlCnt + r.canceledReturns.length + r.pureSurplus.length + partnerIssues.length;

    const q = String(reportFilterText || '').trim().toLowerCase();
    const secFilter = reportFilterSection || 'all';
    const showSec = key => secFilter === 'all' || secFilter === key;

    const tiles = [
      ['s-bad', t('tileShort'), r.pureShortages.length, `-${t('pcs', r.totalShortageUnits)}`, 'sec-short'],
      ['s-warn', t('tileMis'), r.mismatchedCells.length, t('pcs', r.totalMismatchUnits), 'sec-mis'],
      ['s-acc', t('tileUnl'), unlCnt, t('pcs', unlUnits), 'sec-acc'],
      ['s-ret', t('tileRet'), r.canceledReturns.length, t('pcs', r.totalReturnUnits), 'sec-ret'],
      ['s-mut', t('tileSur'), r.pureSurplus.length, `+${t('pcs', r.totalSurplusUnits)}`, 'sec-sur'],
      ['s-par', t('tilePartner'), partnerIssues.length, t('ofTotal', r.partnerOrders.length), 'sec-partner']
    ].map(([c, label, n, u, targetId], idx) =>
      `<div class="uz-tile ${c}" style="animation-delay:${idx * 40}ms" data-scroll="${targetId}"><div class="n">${n}</div><div class="t">${escHtml(label)}</div><div class="u">${escHtml(u)}</div></div>`
    ).join('');

    let html = `<div class="uz-meta">
      <span class="uz-chip">${escHtml(t('metaOrders'))} <b>${state.totalOrdersCount}</b></span>
      <span class="uz-chip">${escHtml(t('metaPlan'))} <b>${escHtml(t('pcs', state.totalPlanUnits))}</b></span>
      <span class="uz-chip">${escHtml(t('metaScanned'))} <b>${escHtml(t('pcs', state.totalScannedUnits))}</b></span>
      <span class="uz-chip">${escHtml(t('issuesPill', issues))}</span>
      ${timeMetaHtml()}
    </div>`;
    html += `<div class="uz-tiles">${tiles}</div>`;
    html += `<div class="uz-rep-bar">
      <input type="search" id="u-rep-search" class="uz-hsearch" placeholder="${escHtml(t('reportSearchPh'))}" value="${escHtml(reportFilterText)}">
      <div class="uz-set-tabs" id="u-rep-tabs">
        ${[
          ['all', t('reportAll')],
          ['short', t('tileShort')],
          ['mis', t('tileMis')],
          ['acc', t('unlAccCnt')],
          ['ret', t('tileRet')],
          ['partner', t('tilePartner')]
        ].map(([k, lbl]) => `<button type="button" class="uz-stab${secFilter === k ? ' on' : ''}" data-rf="${k}">${escHtml(lbl)}</button>`).join('')}
      </div>
    </div>`;

    const shortages = filterRowsByQuery(r.pureShortages, q);
    const mismatched = filterRowsByQuery(r.mismatchedCells, q);
    const returns = filterRowsByQuery(r.canceledReturns, q);
    const acceptance = filterRowsByQuery(r.inAcceptance, q);
    const wmsList = filterRowsByQuery(r.wmsUnlisted, q);
    const surplus = filterRowsByQuery(r.pureSurplus, q);
    const partners = filterRowsByQuery(r.partnerOrders, q);

    if (showSec('short')) {
      const shBadge = S.loadShortageDetails && r.pureShortages.some(x => !x.title || !x.imageUrl)
        ? `<span id="u-sh-photo-st" class="uz-photo-st"><span class="uz-spin"></span> <span></span></span>`
        : '';
      html += sectionHtml('sec-short', 's-bad', t('secShort'), shortages.length, `-${t('pcs', r.totalShortageUnits)}`,
        shortages.length === 0 ? noneHtml(t('noShort'), true) :
        tbl([t('thPhoto'), t('thProduct'), t('thPid'), t('thMissing'), t('thShelf'), t('thClient')], shortages.map(x => {
          const origIdx = r.pureShortages.indexOf(x);
          const loading = S.loadShortageDetails && !x.imageUrl && Array.isArray(x.items) && x.items.some(it => it.sku && isRealLookupBarcode(it.sku) && !state.skuMissingCache.has(it.sku));
          return [
            `<div id="u-sh-img-${origIdx}">${shortageImgHtml(x, loading)}</div>`,
            `<div id="u-sh-title-${origIdx}">${shortageProductHtml(x)}</div>`,
            pidHtml(x),
            `<span class="r uz-c s-bad">-${escHtml(t('pcs', x.missingCount))}</span>`,
            `<span class="uz-mono">${escHtml(cellLabel(x.expectedCell))}</span>`,
            `${safeCustomerName(x.customer)} <span class="uz-muted">${escHtml(x.customer?.phone || '')}</span>`
          ];
        })), shBadge);
    }

    if (showSec('mis')) {
      html += sectionHtml('sec-mis', 's-warn', t('secMis'), mismatched.length, t('pcs', r.totalMismatchUnits),
        mismatched.length === 0 ? noneHtml(t('noMis'), true) :
        tbl([t('thPid'), t('thQty'), t('thPlanCell'), t('thActualCell')], mismatched.map(x => [
          pidHtml(x),
          `<span class="r">${escHtml(t('pcs', x.count))}</span>`,
          `<span class="uz-c s-bad uz-mono">${escHtml(cellLabel(x.expectedCell))}</span>`,
          `<span class="uz-c s-ok uz-mono">${escHtml(x.actualCell)}</span>`
        ])));
    }

    if (showSec('ret')) {
      html += sectionHtml('sec-ret', 's-ret', t('secRet'), returns.length, t('pcs', r.totalReturnUnits),
        returns.length === 0 ? noneHtml(t('noRet'), false) :
        tbl([t('thBarcodeLoc'), t('thProduct'), t('thQty'), t('thFoundAt'), t('thRec')], returns.map(x => [
          `<span class="uz-mono">${escHtml(x.code)}</span>`,
          escHtml(x.title || t('noName')),
          `<span class="r uz-c s-ret">+${escHtml(t('pcs', x.count))}</span>`,
          escHtml(`${t('cellWord')} ${x.foundCell}`),
          `<b>${escHtml(t('recRet'))}</b>`
        ])));
    }

    if (showSec('acc')) {
      html += sectionHtml('sec-acc', 's-acc', t('unlAccSec'), acceptance.length, t('pcs', r.totalAcceptanceUnits),
        acceptance.length === 0 ? noneHtml(t('noAcc'), true) :
        tbl([t('thPhoto'), t('thBarcodeLoc'), t('thProduct'), t('thQty'), t('thFoundAt'), t('thStatus')], acceptance.map(x => [
          productImgHtml({ imageUrl: x.imageUrl, title: x.title, sku: x.code }, true) || '<div class="uz-pimg-ph">📦</div>',
          `<span class="uz-mono">${escHtml(x.code)}</span>`,
          escHtml(x.title || t('noName')),
          `<span class="r uz-c s-acc">+${escHtml(t('pcs', x.count))}</span>`,
          escHtml(`${t('cellWord')} ${x.foundCell}`),
          escHtml(x.statusText || t('statusAcceptanceShort'))
        ])));

      html += sectionHtml('sec-wms', 's-info', t('unlWmsSec'), wmsList.length, t('pcs', r.totalWmsUnits),
        wmsList.length === 0 ? noneHtml(t('noWms'), true) :
        tbl([t('thPhoto'), t('thBarcodeLoc'), t('thProduct'), t('thFoundAt'), t('thWmsRef'), t('thQty'), t('thRec')], wmsList.map(x => [
          productImgHtml({ imageUrl: x.imageUrl, title: x.title, sku: x.code }, true) || '<div class="uz-pimg-ph">📦</div>',
          `<span class="uz-mono">${escHtml(x.code)}</span>`,
          escHtml(x.title || t('noName')),
          escHtml(`${t('cellWord')} ${x.foundCell}`),
          refsHtml(x.refs),
          `<span class="r uz-c s-info">+${escHtml(t('pcs', x.count))}</span>`,
          `<b>${escHtml(x.inList ? t('recWmsFull') : t('recWmsUnlisted'))}</b>`
        ])));
    }

    if (showSec('all')) {
      html += sectionHtml('sec-sur', 's-mut', t('secSur'), surplus.length, `+${t('pcs', r.totalSurplusUnits)}`,
        surplus.length === 0 ? noneHtml(t('noSur'), false) :
        tbl([t('thBarcode'), t('thProduct'), t('thExtra'), t('thFoundAt')], surplus.map(x => [
          `<span class="uz-mono">${escHtml(x.code)}</span>`,
          escHtml(x.title || t('noName')),
          `<span class="r uz-c s-bad">+${escHtml(t('pcs', x.qty))}</span>`,
          escHtml(`${t('cellWord')} ${x.foundCell}`)
        ])));
    }

    if (showSec('partner')) {
      html += sectionHtml('sec-partner', 's-par', t('secPartner'), partners.length, t('pcs', r.totalPartnerUnits),
        partners.length === 0 ? noneHtml(t('noPartner'), false) :
        tbl([t('thPid'), t('thStatus'), t('thPlanFact'), t('thLocation'), t('thClient'), t('thRec')], partners.map(p => [
          pidHtml(p),
          `<span class="uz-st ${statusCls(p.status)}">${escHtml(statusText(p.status))}</span>`,
          `<span class="uz-mono">${p.planQty} / ${p.factQty}</span>`,
          escHtml(plainFound(p.found)),
          `${safeCustomerName(p.customer)} <span class="uz-muted">${escHtml(p.customer?.phone || '')}</span>`,
          escHtml(partnerAction(p.status))
        ])));
    }

    const root = $('u-report-screen');
    root.innerHTML = html;

    const sInput = $('u-rep-search');
    if (sInput) {
      sInput.oninput = e => {
        const pos = e.target.selectionStart;
        reportFilterText = e.target.value;
        renderReportScreen();
        const ni = $('u-rep-search');
        if (ni) { ni.focus(); try { ni.setSelectionRange(pos, pos); } catch (err) {} }
      };
    }
    root.querySelectorAll('[data-rf]').forEach(btn => {
      btn.onclick = () => {
        reportFilterSection = btn.getAttribute('data-rf');
        renderReportScreen();
      };
    });

    // Kamomad tovarlar nomi va fotosini jonli yuklash
    if (S.loadShortageDetails && r.pureShortages.length > 0 && showSec('short')) {
      enrichShortageProducts(r, {
        liveOnly: true,
        onRow: (sh, idx) => {
          const imgEl = $(`u-sh-img-${idx}`);
          const ttlEl = $(`u-sh-title-${idx}`);
          if (imgEl) imgEl.innerHTML = shortageImgHtml(sh, false);
          if (ttlEl) ttlEl.innerHTML = shortageProductHtml(sh);
        },
        onStatus: (done, total, finished) => {
          const badge = $('u-sh-photo-st');
          if (!badge) return;
          if (finished) {
            if (total === 0) { badge.remove(); return; }
            badge.className = 'uz-photo-st ok';
            badge.innerHTML = `✓ ${escHtml(t('photosReady'))}`;
            setTimeout(() => { if (badge && badge.parentNode) badge.remove(); }, 2500);
          } else {
            badge.className = 'uz-photo-st';
            badge.innerHTML = `<span class="uz-spin"></span> ${escHtml(t('loadingPhotos', done, total))}`;
          }
        }
      });
    }
  }

  function timeMetaHtml() {
    const tm = timingSnapshot();
    const hrs = tm.activeMs / 3600000;
    const scanned = state.totalScannedUnits;
    const speed = tm.activeMs >= 60000 && scanned > 0 ? t('speedVal', Math.round(scanned / hrs)) : t('speedNA');
    const items = [
      [t('timeStart'), fmtClock(tm.startedAt)],
      [t('timeTotal'), fmtDur(tm.totalMs)],
      [t('timeActive'), fmtDur(tm.activeMs)],
      [t('timeSpeed'), speed]
    ];
    return items.map(([k, v]) => `<span class="uz-chip">${escHtml(k)} <b>${escHtml(v)}</b></span>`).join('');
  }

  // ---------------------------------------------------------------- product search screen
  function renderUnlistedScreen() {
    const box = $('u-unlisted-body');
    if (box) box.innerHTML = '';
  }

  function searchVerdictHtml(info) {
    let txt;
    let cls;
    if (info.accepted.length) { txt = t('msgAcceptanceHint'); cls = 's-acc'; }
    else if (info.delivered.some(r => state.ordersMap[String(r.b2cOrderId)])) { txt = t('vrdInOrder'); cls = 's-ok'; }
    else if (info.delivered.length) { txt = t('msgWmsUnlisted'); cls = 's-info'; }
    else { txt = t('vrdNone'); cls = 's-mut'; }
    return `<div class="uz-banner ${cls}"><span>${escHtml(txt)}</span></div>`;
  }

  async function runManualSearch(q) {
    const box = $('u-srch-result');
    const code = String(q || '').trim();
    if (!code || !box) return;
    box.innerHTML = `<div class="uz-none"><span class="uz-spin"></span> ${escHtml(t('msgSearching'))}</div>`;
    state.lookupCache.delete('wms:' + code);
    const info = await lookupWms(code);
    if (!info || info.failed || (!info.product && !info.delivered.length && !info.accepted.length)) {
      box.innerHTML = `<div class="uz-empty">${escHtml(t(info && info.failed ? 'msgWmsFailed' : 'searchNone'))}</div>`;
      return;
    }
    box.innerHTML = searchVerdictHtml(info) + productCardHtml(info.product, true) +
      `<div class="uz-grp">${escHtml(t('dlvRowsLbl'))}</div>${deliveredRowsHtml(info.delivered)}` +
      (info.accepted.length ? `<div class="uz-grp">${escHtml(t('accRowsLbl'))}</div>${deliveredRowsHtml(info.accepted)}` : '');
  }

  // ---------------------------------------------------------------- history
  function renderHistoryScreen(filter = '') {
    refreshLocale();
    const box = $('u-hist-container');
    if (!box) return;
    const list = getHistoryList();
    if (!list.length) {
      box.innerHTML = `<div class="uz-empty">${escHtml(t('histEmpty'))}</div>`;
      return;
    }
    const q = String(filter || '').trim().toLowerCase();
    const items = q ? list.filter(x => JSON.stringify(x).toLowerCase().includes(q)) : list;
    if (!items.length) {
      box.innerHTML = `<div class="uz-empty">${escHtml(t('histNotFound'))}</div>`;
      return;
    }

    box.innerHTML = items.map(item => {
      const s = item.stats || {};
      const tm = item.timing;
      const chips = [
        `<span class="uz-tc">${escHtml(t('chipOrders', s.totalOrders ?? 0))}</span>`,
        `<span class="uz-tc">${escHtml(t('chipPlan', s.totalPlanUnits ?? 0))}</span>`,
        `<span class="uz-tc">${escHtml(t('chipFact', s.totalScanned ?? 0))}</span>`,
        tm ? `<span class="uz-tc s-info">${escHtml(t('chipTime', fmtDur(tm.totalMs || 0), fmtDur(tm.activeMs || 0)))}</span>` : '',
        `<span class="uz-tc s-bad">${escHtml(t('chipShort', s.shortageCount ?? 0))}</span>`,
        `<span class="uz-tc s-warn">${escHtml(t('chipMis', s.mismatchCount ?? 0))}</span>`,
        `<span class="uz-tc s-acc">${escHtml(t('chipAcc', s.acceptanceCount ?? 0))}</span>`,
        `<span class="uz-tc s-ret">${escHtml(t('chipRet', s.returnCount ?? 0))}</span>`,
        `<span class="uz-tc s-par">${escHtml(t('chipPartner', s.partnerCount ?? 0))}</span>`
      ].join('');
      return `
        <div class="uz-hcard">
          <div class="uz-hname">
            ${escHtml(item.pvzName)}
            <small>ID ${escHtml(item.dpKey)} · ${escHtml(item.date)} ${escHtml(item.time)} · ${escHtml(item.auditor || '')}</small>
            <div class="uz-chips">${chips}</div>
          </div>
          <div class="uz-acts">
            <button type="button" class="uz-btn pri u-dl" data-id="${escHtml(item.id)}">📤 ${escHtml(t('btnSendTg'))}</button>
            <button type="button" class="uz-btn danger u-del" data-id="${escHtml(item.id)}" title="${escHtml(t('deleteTitle'))}">✕</button>
          </div>
        </div>`;
    }).join('');

    box.querySelectorAll('.u-dl').forEach(b => {
      b.onclick = async () => {
        const found = getHistoryList().find(x => x.id === b.getAttribute('data-id'));
        if (!found) return;
        const tgErr = checkTelegramConfigSync();
        if (tgErr) {
          showToast(tgErr, 'bad', 5000);
          return;
        }
        b.disabled = true;
        b.innerHTML = `<span class="uz-spin"></span> ${escHtml(t('btnSendingTg'))}`;
        try {
          const file = await buildCleanXlsxFileAsync(found.report, {
            date: found.date, time: found.time, pvzName: found.pvzName, dpKey: found.dpKey,
            auditor: found.auditor, totalOrders: found.stats?.totalOrders,
            totalPlanUnits: found.stats?.totalPlanUnits, totalScanned: found.stats?.totalScanned,
            timing: found.timing || null
          });
          const total = getTgChats().length;
          const sent = await sendTelegramReport(file.blob, file.filename, buildTelegramText(found));
          if (sent === total) showToast(t('toastTgOk', sent, total), 'ok', 4000);
          else showToast(t('tgSentFail', sent, total), 'warn', 6000);
        } catch (e) {
          showToast((e && e.message) || String(e), 'bad', 5000);
        } finally {
          b.disabled = false;
          b.innerHTML = `📤 ${escHtml(t('btnSendTg'))}`;
        }
      };
    });
    box.querySelectorAll('.u-del').forEach(b => {
      b.onclick = () => {
        if (!confirm(t('confirmDelete'))) return;
        const id = b.getAttribute('data-id');
        writeHistory(getHistoryList().filter(x => x.id !== id));
        updateBadges();
        renderHistoryScreen($('u-hist-search').value);
      };
    });
  }

  // ---------------------------------------------------------------- settings (Enhanced v2.3)
  function setRow(title, desc, control, badge = '', icon = '') {
    const bHtml = badge ? `<span class="uz-tag s-warn">${escHtml(badge)}</span>` : '';
    const icHtml = icon ? `<span class="uz-setic" aria-hidden="true">${icon}</span>` : '';
    return `<div class="uz-setrow"><div class="uz-setlead">${icHtml}<div class="uz-setinfo"><b>${escHtml(title)}${bHtml}</b><span class="uz-muted">${escHtml(desc)}</span></div></div><div class="uz-setctl">${control}</div></div>`;
  }

  function toggleCtl(key, on) {
    return `<button type="button" class="uz-toggle ${on ? 'on' : ''}" data-set="${key}" data-type="bool" aria-pressed="${!!on}"><span class="uz-toggle-track"><span class="uz-toggle-k"></span></span><span>${escHtml(on ? t('setOn') : t('setOff'))}</span></button>`;
  }

  function numCtl(key, val, min, max) {
    return `<input type="number" class="uz-in uz-in-sm" data-set="${key}" data-type="num" min="${min}" max="${max}" value="${val}">`;
  }

  function segCtl(key, opts, cur) {
    return `<div class="uz-seg">${opts.map(([v, l]) => `<button type="button" class="${cur === v ? 'on' : ''}" data-set="${key}" data-type="seg" data-val="${escHtml(v)}">${escHtml(l)}</button>`).join('')}</div>`;
  }

  function renderSettingsScreen() {
    refreshLocale();
    const root = $('u-settings-screen');
    if (!root) return;

    const tok = getTgToken();
    const tokCls = !tok ? 's-bad' : (TG_TOKEN_RE.test(tok) ? 's-ok' : 's-bad');
    const tokLbl = !tok ? t('tgMissing') : (TG_TOKEN_RE.test(tok) ? t('tgOk') : t('tgBad'));
    const histCount = getHistoryList().length;
    const histPct = Math.min(100, Math.round((histCount / Math.max(1, S.historyLimit)) * 100));
    const kb = historySizeKb();

    const groups = [
      {
        id: 'scanner',
        icon: '🔫',
        title: t('gScanner'),
        rows: [
          { text: t('setSound') + ' ' + t('setSoundD'), html: setRow(t('setSound'), t('setSoundD'), toggleCtl('sound', S.sound), '', '🔊') },
          { text: t('setVolume') + ' ' + t('setVolumeD'), html: setRow(t('setVolume'), t('setVolumeD'), `<div class="uz-range-w"><input type="range" class="uz-range" data-set="volume" data-type="range" min="0" max="100" value="${S.volume}"><b id="u-vol-lbl" class="uz-mono">${S.volume}%</b></div>`, '', '🎚️') },
          {
            text: t('setSoundTest') + ' ' + t('setSoundTestD'),
            html: setRow(t('setSoundTest'), t('setSoundTestD'), `<div class="uz-acts">
              <button type="button" class="uz-btn sm" data-snd="ok">${escHtml(t('sndOk'))}</button>
              <button type="button" class="uz-btn sm" data-snd="cell">${escHtml(t('sndCell'))}</button>
              <button type="button" class="uz-btn sm" data-snd="acc">${escHtml(t('sndAcc'))}</button>
              <button type="button" class="uz-btn sm" data-snd="ret">${escHtml(t('sndRet'))}</button>
              <button type="button" class="uz-btn sm danger" data-snd="err">${escHtml(t('sndErr'))}</button>
            </div>`, '', '🎵')
          },
          { text: t('setFocus') + ' ' + t('setFocusD'), html: setRow(t('setFocus'), t('setFocusD'), toggleCtl('autoFocus', S.autoFocus), '', '🎯') },
          { text: t('setHot') + ' ' + t('setHotD'), html: setRow(t('setHot'), t('setHotD'), toggleCtl('hotkeys', S.hotkeys), '', '⌨️') }
        ]
      },
      {
        id: 'wms',
        icon: '🔎',
        title: t('gWms'),
        rows: [
          { text: t('setLookup') + ' ' + t('setLookupD'), html: setRow(t('setLookup'), t('setLookupD'), toggleCtl('autoLookup', S.autoLookup), '', '🧭') },
          { text: t('setImages') + ' ' + t('setImagesD'), html: setRow(t('setImages'), t('setImagesD'), toggleCtl('showImages', S.showImages), '', '🖼️') },
          { text: t('setShortDetails') + ' ' + t('setShortDetailsD'), html: setRow(t('setShortDetails'), t('setShortDetailsD'), toggleCtl('loadShortageDetails', S.loadShortageDetails), '', '📦') }
        ]
      },
      {
        id: 'report',
        icon: '📤',
        title: t('gReport'),
        rows: [
          {
            text: t('setTgTok') + ' ' + t('setTgTokD') + ' telegram token',
            html: setRow(t('setTgTok'), t('setTgTokD'), `<div class="uz-tg-row">
              <span class="uz-tg-st ${tokCls}">${escHtml(tokLbl)}</span>
              <input type="${tgTokenVisible ? 'text' : 'password'}" class="uz-in uz-in-wide" data-set="tgToken" data-type="str" autocomplete="off" spellcheck="false" placeholder="${escHtml(TG_BOT_PREFIX)}..." value="${escHtml(S.tgToken)}">
              <button type="button" class="uz-btn sm" id="u-tg-eye" title="${escHtml(tgTokenVisible ? t('setHide') : t('setShow'))}">${tgTokenVisible ? '🙈' : '👁'}</button>
              <button type="button" class="uz-btn sm pri" id="u-tg-check">${escHtml(t('setTgVerify'))}</button>
              ${tgBotCheckState ? `<span class="uz-tg-st ${tgBotCheckState.ok ? 's-ok' : 's-bad'}">${escHtml(tgBotCheckState.text)}</span>` : ''}
            </div>`, t('setRequired'), '🤖')
          },
          { text: t('setAutoDl') + ' ' + t('setAutoDlD'), html: setRow(t('setAutoDl'), t('setAutoDlD'), toggleCtl('autoDownload', S.autoDownload), '', '⬇️') },
          { text: t('setHistLimit') + ' ' + t('setHistLimitD'), html: setRow(t('setHistLimit'), t('setHistLimitD'), numCtl('historyLimit', S.historyLimit, 20, 300), '', '🗂️') },
          {
            text: t('setHistUsage') + ' memory storage',
            html: setRow(t('setHistUsage'), t('setHistUsageD', histCount, S.historyLimit, kb), `<div class="uz-usage"><div class="uz-meter"><div style="width:${histPct}%;animation:none"></div></div></div>`, '', '💾')
          }
        ]
      },
      {
        id: 'view',
        icon: '🎨',
        title: t('gView'),
        rows: [
          { text: t('setTheme') + ' ' + t('setThemeD'), html: setRow(t('setTheme'), t('setThemeD'), segCtl('theme', [['dark', '🌙 ' + t('themeDark')], ['light', '☀️ ' + t('themeLight')]], S.theme), '', '🌓') },
          { text: t('setLang') + ' ' + t('setLangD'), html: setRow(t('setLang'), t('setLangD'), segCtl('lang', [['auto', t('langAuto')], ['ru', 'Русский'], ['uz', "O'zbekcha"]], S.lang), '', '🌐') },
          { text: t('setFont') + ' ' + t('setFontD'), html: setRow(t('setFont'), t('setFontD'), segCtl('fontSize', [['normal', t('fontNormal')], ['large', t('fontLarge')]], S.fontSize), '', '🔤') },
          { text: t('setCompact') + ' ' + t('setCompactD'), html: setRow(t('setCompact'), t('setCompactD'), toggleCtl('compact', S.compact), '', '📐') },
          { text: t('setAnim') + ' ' + t('setAnimD'), html: setRow(t('setAnim'), t('setAnimD'), toggleCtl('animations', S.animations), '', '✨') }
        ]
      },
      {
        id: 'system',
        icon: '⚙️',
        title: t('gSystem'),
        rows: [
          { text: t('setIdle') + ' ' + t('setIdleD'), html: setRow(t('setIdle'), t('setIdleD'), numCtl('idleMinutes', S.idleMinutes, 1, 10), '', '⏱️') },
          { text: t('setConfirm') + ' ' + t('setConfirmD'), html: setRow(t('setConfirm'), t('setConfirmD'), toggleCtl('confirmReset', S.confirmReset), '', '🛡️') },
          {
            text: t('setShortcuts') + ' enter ctrl+z esc',
            html: setRow(t('setShortcuts'), t('setShortcutsD'), `<div class="uz-chips" style="margin:0">
              <span class="uz-tc"><span class="uz-kbd">Enter</span> ${escHtml(t('scEnter'))}</span>
              <span class="uz-tc"><span class="uz-kbd">Ctrl+Z</span> ${escHtml(t('scUndo'))}</span>
              <span class="uz-tc"><span class="uz-kbd">Esc</span> ${escHtml(t('scEsc'))}</span>
            </div>`, '', '⚡')
          },
          {
            text: t('setExportCfg') + ' ' + t('setImportCfg') + ' ' + t('setExportHist'),
            html: setRow('JSON', `${t('setExportCfg')} / ${t('setImportCfg')}`, `<div class="uz-acts">
              <button type="button" class="uz-btn sm" id="u-cfg-exp">${escHtml(t('setExportCfg'))}</button>
              <button type="button" class="uz-btn sm" id="u-cfg-imp">${escHtml(t('setImportCfg'))}</button>
              <button type="button" class="uz-btn sm" id="u-hist-exp">${escHtml(t('setExportHist'))}</button>
              <input type="file" id="u-cfg-file" accept=".json,application/json" style="display:none">
            </div>`, '', '🔁')
          },
          { text: t('setVersion') + ' ' + t('setVersionD'), html: setRow(t('setVersion'), t('setVersionD'), `<span class="uz-tag s-search uz-mono">v${VERSION}</span>`, '', '🏷️') }
        ]
      }
    ];

    const sq = String(settingsQuery || '').trim().toLowerCase();
    const tabs = [['all', t('gAll')], ...groups.map(g => [g.id, `${g.icon} ${g.title}`])];
    const bodyHtml = groups.map(g => {
      if (settingsTab !== 'all' && settingsTab !== g.id) return '';
      const matched = sq ? g.rows.filter(r => (r.text + ' ' + g.title).toLowerCase().includes(sq)) : g.rows;
      if (!matched.length) return '';
      return `<div class="uz-grp"><span>${g.icon}</span><span>${escHtml(g.title)}</span></div><div class="uz-card uz-setcard">${matched.map(r => r.html).join('')}</div>`;
    }).join('');

    root.innerHTML = `
      <div class="uz-set-top">
        <input type="search" id="u-set-search" class="uz-hsearch" placeholder="${escHtml(t('setSearchPh'))}" value="${escHtml(settingsQuery)}">
        <div class="uz-set-tabs">${tabs.map(([id, lbl]) => `<button type="button" class="uz-stab${settingsTab === id ? ' on' : ''}" data-stab="${id}">${escHtml(lbl)}</button>`).join('')}</div>
      </div>
      ${bodyHtml || `<div class="uz-empty">${escHtml(t('setNoMatch'))}</div>`}
      <div class="uz-setfoot">
        <span class="uz-muted" id="u-set-msg"></span>
        <div class="uz-acts">
          <button type="button" class="uz-btn danger sm" id="u-set-clear">${escHtml(t('setClear'))}</button>
          <button type="button" class="uz-btn ghost sm" id="u-set-reset">${escHtml(t('setReset'))}</button>
        </div>
      </div>
    `;

    const sInp = $('u-set-search');
    if (sInp) {
      sInp.oninput = e => {
        const pos = e.target.selectionStart;
        settingsQuery = e.target.value;
        renderSettingsScreen();
        const ni = $('u-set-search');
        if (ni) { ni.focus(); try { ni.setSelectionRange(pos, pos); } catch (err) {} }
      };
    }
    root.querySelectorAll('[data-stab]').forEach(b => {
      b.onclick = () => {
        settingsTab = b.getAttribute('data-stab');
        renderSettingsScreen();
      };
    });
    root.querySelectorAll('[data-set]').forEach(el => {
      const key = el.getAttribute('data-set');
      const type = el.getAttribute('data-type');
      if (type === 'bool') {
        el.onclick = () => { setSetting(key, !el.classList.contains('on')); afterSettingsChange(); };
      } else if (type === 'seg') {
        el.onclick = () => { setSetting(key, el.getAttribute('data-val')); afterSettingsChange(); };
      } else if (type === 'range') {
        el.oninput = () => {
          setSetting(key, el.value);
          const l = $('u-vol-lbl');
          if (l) l.textContent = S.volume + '%';
        };
      } else if (key === 'tgToken') {
        el.oninput = () => {
          setSetting('tgToken', el.value);
          const stEl = el.parentElement && el.parentElement.querySelector('.uz-tg-st');
          if (stEl) {
            const tok = getTgToken();
            stEl.className = 'uz-tg-st ' + (!tok ? 's-bad' : (TG_TOKEN_RE.test(tok) ? 's-ok' : 's-bad'));
            stEl.textContent = !tok ? t('tgMissing') : (TG_TOKEN_RE.test(tok) ? t('tgOk') : t('tgBad'));
          }
        };
      } else {
        el.onchange = () => { setSetting(key, el.value); afterSettingsChange(); };
      }
    });
    root.querySelectorAll('[data-snd]').forEach(b => {
      b.onclick = () => {
        const kind = b.getAttribute('data-snd');
        if (kind === 'ok') soundOk(true);
        else if (kind === 'cell') soundCell(true);
        else if (kind === 'acc') soundAcceptance(true);
        else if (kind === 'ret') soundReturn(true);
        else soundSurplus(true);
      };
    });
    const eye = $('u-tg-eye');
    if (eye) eye.onclick = () => { tgTokenVisible = !tgTokenVisible; renderSettingsScreen(); };
    const chk = $('u-tg-check');
    if (chk) {
      chk.onclick = async () => {
        chk.disabled = true;
        chk.innerHTML = `<span class="uz-spin"></span> ${escHtml(t('setTgVerifying'))}`;
        const res = await verifyTelegramBot();
        tgBotCheckState = res.ok
          ? { ok: true, text: t('setTgVerified', res.username) }
          : { ok: false, text: res.error };
        renderSettingsScreen();
        showToast(tgBotCheckState.text, res.ok ? 'ok' : 'bad');
      };
    }
    const cfgExp = $('u-cfg-exp');
    if (cfgExp) {
      cfgExp.onclick = () => {
        const copy = { ...getSettings() };
        downloadBlob(new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' }), `uzum-revizor-settings-v${VERSION}.json`);
        showToast(t('setCfgExported'), 'ok');
      };
    }
    const cfgImp = $('u-cfg-imp');
    const cfgFile = $('u-cfg-file');
    if (cfgImp && cfgFile) {
      cfgImp.onclick = () => cfgFile.click();
      cfgFile.onchange = async () => {
        const f = cfgFile.files && cfgFile.files[0];
        if (!f) return;
        try {
          const parsed = JSON.parse(await f.text());
          if (!parsed || typeof parsed !== 'object') throw new Error('bad');
          Object.keys(SETTINGS_META).forEach(k => {
            if (parsed[k] !== undefined) setSetting(k, parsed[k]);
          });
          if (parsed.tgToken !== undefined) tgBotCheckState = null;
          afterSettingsChange();
          showToast(t('setCfgImported'), 'ok');
        } catch (e) {
          showToast(t('setCfgBad'), 'bad');
        }
        cfgFile.value = '';
      };
    }
    const histExp = $('u-hist-exp');
    if (histExp) {
      histExp.onclick = () => {
        const data = JSON.stringify(getHistoryList(), null, 2);
        downloadBlob(new Blob([data], { type: 'application/json' }), `uzum-revizor-history-${new Date().toISOString().slice(0, 10)}.json`);
        showToast(t('setHistExported'), 'ok');
      };
    }
    $('u-set-clear').onclick = () => {
      if (!confirm(t('setClearAsk'))) return;
      writeHistory([]);
      updateBadges();
      renderSettingsScreen();
      flashSettingsMsg(t('setClearOk'));
    };
    $('u-set-reset').onclick = () => {
      if (!confirm(t('setResetAsk'))) return;
      const savedTok = S.tgToken;
      try { localStorage.removeItem(SETTINGS_KEY); } catch (e) {}
      setSetting('tgToken', savedTok);
      afterSettingsChange();
      flashSettingsMsg(t('setResetOk'));
    };
  }

  function afterSettingsChange() {
    refreshLocale(true);
    applyStaticTexts();
    updateSidePvz();
    updatePageHead(state.screen);
    if (state.screen === 'settings') renderSettingsScreen();
    else if (state.screen === 'report') renderReportScreen();
    else if (state.screen === 'history') renderHistoryScreen($('u-hist-search')?.value || '');
    else if (state.screen === 'start') renderSetup();
    flashSettingsMsg(t('setSaved'));
  }

  function flashSettingsMsg(text) {
    const el = $('u-set-msg');
    if (!el) return;
    el.textContent = text;
    clearTimeout(flashSettingsMsg._t);
    flashSettingsMsg._t = setTimeout(() => { if (el) el.textContent = ''; }, 2200);
  }

  // ---------------------------------------------------------------- modal & navigation
  function ensureModal() {
    ensureStyle();
    if ($('uzum-inv-modal')) return;

    const modal = document.createElement('div');
    modal.id = 'uzum-inv-modal';
    modal.innerHTML = `
      <div class="uz-app" role="dialog" aria-modal="true" aria-labelledby="u-h1">
        <aside class="uz-side">
          <div class="uz-brand">
            <div class="uz-logo">R</div>
            <div>
              <div class="uz-brand-t" id="u-app-name"></div>
              <div class="uz-brand-s">v${VERSION}</div>
            </div>
          </div>
          <nav class="uz-nav">
            <button type="button" class="uz-navbtn active" id="u-tab-new"><span class="uz-navic">＋</span><span id="u-tab-new-t"></span></button>
            <button type="button" class="uz-navbtn" id="u-tab-unlisted"><span class="uz-navic">⌕</span><span id="u-tab-unlisted-t"></span><span class="uz-badge" id="u-badge-unl" style="display:none">0</span></button>
            <button type="button" class="uz-navbtn" id="u-tab-history"><span class="uz-navic">◫</span><span id="u-tab-history-t"></span><span class="uz-badge" id="u-badge-hist" style="display:none">0</span></button>
          </nav>
          <div class="uz-pvzcard">
            <span class="uz-lbl" id="u-side-lbl"></span>
            <b id="u-side-pvz">—</b>
            <span class="uz-lbl" id="u-side-dplbl"></span>
            <small id="u-side-dp">—</small>
          </div>
          <nav class="uz-navbottom">
            <div class="uz-quickrow">
              <button type="button" class="uz-qbtn" id="u-q-theme" title="Theme">🌙</button>
              <button type="button" class="uz-qbtn" id="u-q-lang" title="Language">RU/UZ</button>
            </div>
            <button type="button" class="uz-navbtn" id="u-tab-settings"><span class="uz-navic">⚙</span><span id="u-tab-settings-t"></span></button>
          </nav>
        </aside>

        <main class="uz-main">
          <header class="uz-head">
            <div class="uz-head-l">
              <h1 class="uz-h1" id="u-h1"></h1>
              <p class="uz-sub" id="u-sub"></p>
            </div>
            <div class="uz-head-a" id="u-head-actions"></div>
            <button type="button" class="uz-x" id="u-close">✕</button>
          </header>

          <div class="uz-steps" id="u-steps">
            <div class="uz-step" data-step="start"><span class="uz-dot">1</span><span class="lbl" id="u-step-1"></span></div>
            <div class="uz-step" data-step="scan"><span class="uz-dot">2</span><span class="lbl" id="u-step-2"></span></div>
            <div class="uz-step" data-step="report"><span class="uz-dot">3</span><span class="lbl" id="u-step-3"></span></div>
          </div>

          <div class="uz-body">
            <section id="u-start-screen" class="uz-setup" style="display:none">
              <div class="uz-card">
                <div class="uz-hero-wrap" id="u-start-hero" data-st="idle"><div class="uz-hero" aria-hidden="true">📦</div></div>
                <div class="uz-infos">
                  <div class="uz-info" id="u-i-pvz"><span class="uz-lbl" id="u-li-pvz"></span><b>—</b></div>
                  <div class="uz-info" id="u-i-dp"><span class="uz-lbl" id="u-li-dp"></span><b>—</b></div>
                  <div class="uz-info" id="u-i-orders"><span class="uz-lbl" id="u-li-orders"></span><b>—</b></div>
                  <div class="uz-info" id="u-i-tg"><span class="uz-lbl" id="u-li-tg"></span><b>—</b></div>
                </div>
                <div id="u-detect-status" class="uz-dpst s-mut"></div>
                <div id="u-admin" class="uz-admin" style="display:none"></div>
                <div id="u-pvz-dd" class="uz-dd">
                  <span class="uz-lbl" id="u-picker-title"></span>
                  <button type="button" id="u-pick-btn" class="uz-dd-btn" aria-haspopup="listbox" aria-expanded="false">
                    <span class="uz-dd-val"><b id="u-dd-name"></b><small id="u-dd-key"></small></span>
                    <span class="uz-dd-arrow" aria-hidden="true">▾</span>
                  </button>
                  <div id="u-pvz-picker" class="uz-picker" style="display:none">
                    <div class="uz-dd-tools">
                      <input type="search" id="u-picker-q" class="uz-scan" autocomplete="off" spellcheck="false">
                      <button type="button" id="u-picker-refresh" class="uz-btn">↻</button>
                    </div>
                    <div id="u-picker-list" class="uz-picker-list" role="listbox"></div>
                    <div id="u-picker-foot" class="uz-note"></div>
                  </div>
                </div>
                <div class="uz-setup-acts">
                  <button type="button" id="u-detect-btn" class="uz-btn ghost"></button>
                  <button type="button" id="u-load-btn" class="uz-btn pri big" disabled></button>
                </div>
                <div id="u-progress" class="uz-prog"></div>
              </div>
            </section>

            <section id="u-scan-screen" style="display:none">
              <div class="uz-stats">
                <div class="uz-stat"><span class="uz-lbl" id="u-lbl-stat-orders"></span><b id="u-sc-orders">0</b></div>
                <div class="uz-stat"><span class="uz-lbl" id="u-lbl-stat-plan"></span><b id="u-sc-plan">0</b></div>
                <div class="uz-stat hl"><span class="uz-lbl" id="u-lbl-stat-scanned"></span><b id="u-sc-total">0</b></div>
                <div class="uz-stat uz-stat-ring">
                  <div class="uz-ring">
                    <svg viewBox="0 0 80 80"><circle class="bg" cx="40" cy="40" r="${RING_R}"></circle><circle class="fg" id="u-ring-fg" cx="40" cy="40" r="${RING_R}"></circle></svg>
                    <div class="uz-ring-t" id="u-ring-t">0%</div>
                  </div>
                </div>
              </div>
              <div class="uz-meter"><div id="u-bar-fill"></div></div>
              <div class="uz-barrow">
                <span class="uz-barlbl" id="u-bar-label"></span>
                <span class="uz-timer"><span id="u-lbl-timer"></span><b id="u-timer">00:00:00</b><span id="u-timer-total"></span></span>
              </div>
              <div class="uz-work">
                <div class="uz-cellcard">
                  <span class="uz-lbl"><span class="dot"></span><span id="u-lbl-cell"></span></span>
                  <div id="u-active-cell" class="uz-cell empty"></div>
                </div>
                <div class="uz-card uz-lastcard">
                  <span class="uz-lbl" id="u-lbl-last"></span>
                  <div id="u-last-barcode" class="uz-code">—</div>
                  <div id="u-scan-hint" class="uz-hint"></div>
                  <div id="u-product"></div>
                </div>
              </div>
              <div class="uz-scanrow">
                <div class="uz-scanwrap">
                  <svg class="uz-scanic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8v8M10.5 8v8M14 8v8M17 8v8"/></svg>
                  <input type="text" id="u-barcode-input" class="uz-scan" autocomplete="off" spellcheck="false">
                </div>
                <button type="button" id="u-undo-btn" class="uz-btn"></button>
              </div>
              <div class="uz-listh"><span id="u-lbl-cell-items"></span></div>
              <div id="u-cell-items" class="uz-list"></div>
            </section>

            <section id="u-report-screen" style="display:none"></section>

            <section id="u-unlisted-screen" style="display:none">
              <div class="uz-card uz-search">
                <span class="uz-lbl" id="u-lbl-search"></span>
                <div class="uz-scanrow">
                  <input type="text" id="u-srch-input" class="uz-scan" autocomplete="off" spellcheck="false">
                  <button type="button" id="u-srch-btn" class="uz-btn pri"></button>
                </div>
                <div class="uz-note" id="u-srch-hint"></div>
                <div id="u-srch-result"></div>
              </div>
              <div id="u-unlisted-body"></div>
            </section>

            <section id="u-history-screen" style="display:none">
              <input type="search" id="u-hist-search" class="uz-hsearch">
              <div id="u-hist-container"></div>
            </section>

            <section id="u-settings-screen" style="display:none"></section>
          </div>
        </main>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('keydown', () => markActivity(), true);
    modal.addEventListener('pointerdown', () => markActivity(), true);
    modal.addEventListener('click', e => {
      if (e.target === modal) { closeModal(); return; }
      if (e.target.closest && !e.target.closest('#u-pvz-dd')) closePvzPicker();
      const zoomEl = e.target.closest && e.target.closest('[data-zoom]');
      if (zoomEl) {
        openLightbox(zoomEl.getAttribute('data-zoom'), zoomEl.getAttribute('data-zoom-t'), zoomEl.getAttribute('data-zoom-s'));
        return;
      }
      const sc = e.target.closest && e.target.closest('[data-scroll]');
      if (sc) {
        const target = $(sc.getAttribute('data-scroll'));
        if (target) {
          target.scrollIntoView({ behavior: S.animations ? 'smooth' : 'auto', block: 'start' });
          target.classList.remove('uz-hl');
          void target.offsetWidth;
          target.classList.add('uz-hl');
        }
        return;
      }
      const go = e.target.closest && e.target.closest('[data-go]');
      if (go) { showScreen(go.getAttribute('data-go')); return; }
      if (S.autoFocus && isScanningActive() && !e.target.closest('button,input,select,textarea,a,[data-zoom]')) {
        setTimeout(focusScanInput, 10);
      }
    });

    $('u-close').onclick = closeModal;
    $('u-tab-new').onclick = () => showScreen(state.workScreen || 'start');
    $('u-tab-unlisted').onclick = () => showScreen('unlisted');
    $('u-tab-history').onclick = () => showScreen('history');
    $('u-tab-settings').onclick = () => showScreen('settings');
    $('u-q-theme').onclick = () => {
      setSetting('theme', S.theme === 'dark' ? 'light' : 'dark');
      afterSettingsChange();
    };
    $('u-q-lang').onclick = () => {
      const next = LANG === 'ru' ? 'uz' : 'ru';
      setSetting('lang', next);
      afterSettingsChange();
    };
    $('u-hist-search').oninput = e => renderHistoryScreen(e.target.value);
    $('u-detect-btn').onclick = () => runAutoDetect();
    $('u-pick-btn').onclick = togglePvzPicker;
    $('u-picker-q').oninput = e => renderPvzPicker(e.target.value);
    $('u-picker-q').addEventListener('keydown', onPvzKeydown);
    $('u-picker-refresh').onclick = () => loadPvzListForPicker(true);
    $('u-picker-list').onclick = e => {
      const item = e.target.closest('.uz-pvzitem');
      if (item) selectPvzManually(pvzShown[Number(item.getAttribute('data-i'))]);
    };
    $('u-load-btn').onclick = onLoadClick;
    $('u-undo-btn').onclick = () => { undoLastScan(); focusScanInput(); };
    $('u-srch-btn').onclick = () => runManualSearch($('u-srch-input').value);
    $('u-srch-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runManualSearch($('u-srch-input').value);
      }
    });
    $('u-barcode-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const inp = $('u-barcode-input');
        const val = inp.value;
        inp.value = '';
        if (val.trim()) enqueueScan(val);
      }
    });

    applyStaticTexts();
    applyModalClasses();
    updateBadges();
  }

  function applyStaticTexts() {
    const set = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    const ph = (id, txt) => { const el = $(id); if (el) el.placeholder = txt; };
    set('u-app-name', t('appName'));
    set('u-btn-label', t('appName'));
    set('u-tab-new-t', t('navNew'));
    set('u-tab-unlisted-t', t('navUnl'));
    set('u-tab-history-t', t('navHist'));
    set('u-tab-settings-t', t('navSet'));
    set('u-side-lbl', t('pvz'));
    set('u-side-dplbl', t('sideDp'));
    set('u-step-1', t('stepParams'));
    set('u-step-2', t('stepScan'));
    set('u-step-3', t('stepReport'));
    set('u-li-pvz', t('infoPvz'));
    set('u-li-dp', t('infoDp'));
    set('u-li-orders', t('infoOrders'));
    set('u-li-tg', t('infoTg'));
    set('u-detect-btn', t('detectBtn'));
    if (!state.loading) set('u-load-btn', t('loadBtn'));
    set('u-picker-title', t('pvzPickTitle'));
    ph('u-picker-q', t('pvzSearchPh'));
    const rf = $('u-picker-refresh');
    if (rf) rf.title = t('pvzRefresh');
    if (isPvzPickerOpen()) renderPvzPicker($('u-picker-q').value);
    set('u-lbl-stat-orders', t('statOrders'));
    set('u-lbl-stat-plan', t('statPlan'));
    set('u-lbl-stat-scanned', t('statScanned'));
    set('u-lbl-timer', t('timerLabel'));
    set('u-lbl-cell', t('cellActive'));
    set('u-lbl-last', t('lastBarcode'));
    ph('u-barcode-input', t('scanPlaceholder'));
    set('u-undo-btn', '↩ ' + t('undo'));
    set('u-lbl-cell-items', t('cellItems'));
    set('u-lbl-search', t('lblSearch'));
    set('u-srch-btn', t('srchBtn'));
    ph('u-srch-input', t('srchPh'));
    set('u-srch-hint', t('searchHint'));
    ph('u-hist-search', t('histSearch'));
    const qt = $('u-q-theme');
    if (qt) qt.textContent = S.theme === 'dark' ? '☀️' : '🌙';
    const ql = $('u-q-lang');
    if (ql) ql.textContent = LANG.toUpperCase();
  }

  function confirmRestart() {
    if (state.totalScannedUnits > 0 && S.confirmReset && !confirm(t('restartConfirm'))) return;
    resetInventoryState();
    resetTiming();
    state.workScreen = 'start';
    reportFilterText = '';
    reportFilterSection = 'all';
    updateBadges();
    showScreen('start');
    renderSetup();
  }

  function renderHeadActions(screen) {
    const box = $('u-head-actions');
    if (!box) return;
    if (screen === 'scan') {
      box.innerHTML = `<button type="button" class="uz-btn ghost" id="u-act-restart">${escHtml(t('restartBtn'))}</button><button type="button" class="uz-btn pri" id="u-act-finish">${escHtml(t('finish'))} →</button>`;
      $('u-act-restart').onclick = confirmRestart;
      $('u-act-finish').onclick = () => showScreen('report');
    } else if (screen === 'report') {
      const saveLbl = state.savedInSession ? t('btnSaved') : t('btnSave');
      box.innerHTML = `<button type="button" class="uz-btn ghost" id="u-act-back">← ${escHtml(t('btnBack'))}</button><button type="button" class="uz-btn ${state.savedInSession ? 'ok' : 'pri'}" id="u-act-save" ${state.savedInSession ? 'disabled' : ''}>${escHtml(saveLbl)}</button>${state.savedInSession ? `<button type="button" class="uz-btn ghost" id="u-act-new">${escHtml(t('restartBtn'))}</button>` : ''}`;
      $('u-act-back').onclick = () => showScreen('scan');
      $('u-act-save').onclick = saveAuditPermanently;
      if ($('u-act-new')) $('u-act-new').onclick = confirmRestart;
    } else {
      box.innerHTML = '';
    }
  }

  function updatePageHead(screen) {
    const pvz = state.activePvzName || '—';
    const meta = {
      start: [t('setupTitle'), t('setupHint')],
      scan: [t('scanTitle', pvz), t('scanSub')],
      report: [t('reportTitle', pvz), t('reportSub')],
      unlisted: [t('unlTitle'), t('unlSub')],
      history: [t('histTitle'), t('histSub')],
      settings: [t('setTitle'), t('setSub')]
    };
    const [h1, sub] = meta[screen] || meta.start;
    if ($('u-h1')) $('u-h1').textContent = h1;
    if ($('u-sub')) $('u-sub').textContent = sub;

    const steps = $('u-steps');
    const isWork = screen === 'start' || screen === 'scan' || screen === 'report';
    if (steps) {
      steps.style.display = isWork ? '' : 'none';
      const order = ['start', 'scan', 'report'];
      const curIdx = order.indexOf(screen);
      steps.querySelectorAll('.uz-step').forEach(el => {
        const idx = order.indexOf(el.getAttribute('data-step'));
        el.classList.toggle('on', idx === curIdx);
        el.classList.toggle('done', idx < curIdx);
      });
    }

    const navMap = { start: 'u-tab-new', scan: 'u-tab-new', report: 'u-tab-new', unlisted: 'u-tab-unlisted', history: 'u-tab-history', settings: 'u-tab-settings' };
    document.querySelectorAll('#uzum-inv-modal .uz-navbtn').forEach(b => b.classList.remove('active'));
    const act = $(navMap[screen]);
    if (act) act.classList.add('active');

    renderHeadActions(screen);
  }

  function showScreen(name) {
    state.screen = name;
    if (name === 'start' || name === 'scan' || name === 'report') state.workScreen = name;
    const screens = {
      start: 'u-start-screen',
      scan: 'u-scan-screen',
      report: 'u-report-screen',
      unlisted: 'u-unlisted-screen',
      history: 'u-history-screen',
      settings: 'u-settings-screen'
    };
    Object.entries(screens).forEach(([k, id]) => {
      const el = $(id);
      if (el) el.style.display = k === name ? '' : 'none';
    });
    updatePageHead(name);
    updateSidePvz();

    if (name === 'start') renderSetup();
    else if (name === 'scan') { updateScannerUI(null, null, null, null, false); setTimeout(focusScanInput, 60); }
    else if (name === 'report') renderReportScreen();
    else if (name === 'unlisted') { renderUnlistedScreen(); setTimeout(() => { const inp = $('u-srch-input'); if (inp) inp.focus(); }, 60); }
    else if (name === 'history') renderHistoryScreen($('u-hist-search')?.value || '');
    else if (name === 'settings') renderSettingsScreen();
    updateBadges();
  }

  async function onLoadClick() {
    if (state.loading) return;
    if (state.totalScannedUnits > 0 && S.confirmReset && !confirm(t('restartConfirm'))) return;

    const btn = $('u-load-btn');
    const prog = $('u-progress');
    state.loading = true;
    btn.disabled = true;
    btn.innerHTML = `<span class="uz-spin"></span> ${escHtml(t('loadingBtn'))}`;
    prog.textContent = '';

    try {
      const tgErr = await checkTelegramConfig();
      if (tgErr) {
        prog.textContent = tgErr;
        showToast(tgErr, 'bad', 5000);
        return;
      }
      if (!state.dpKey) {
        prog.textContent = t('dpNotFound');
        return;
      }
      const probe = await probeDpKey(state.dpKey);
      if (!probe.ok) {
        prog.textContent = t('dpInvalid', state.dpKey);
        return;
      }
      const pageCount = readIssueCountStrict();
      if (probe.exact && pageCount != null && probe.total !== pageCount) {
        if (!confirm(t('dpMismatch', pageCount, probe.total))) return;
      }
      await loadInventoryData(state.dpKey, msg => { prog.textContent = msg; });
      startTiming();
      updateSidePvz();
      showScreen('scan');
      showToast(`${state.activePvzName}: ${state.totalOrdersCount}`, 'ok');
    } catch (e) {
      const msg = (e && e.message) || String(e);
      prog.textContent = msg;
      showToast(msg, 'bad', 5000);
    } finally {
      state.loading = false;
      btn.disabled = state.detectStatus !== 'ok';
      btn.textContent = t('loadBtn');
    }
  }

  function openModal() {
    if (!isAllowedPage()) return;
    applySettings();
    refreshLocale(true);
    ensureModal();
    const modal = $('uzum-inv-modal');
    modal.style.display = 'flex';
    applyStaticTexts();
    applyModalClasses();
    updateSidePvz();
    showScreen(state.screen || 'start');
    if (state.detectStatus === 'idle') runAutoDetect();
  }

  // ---------------------------------------------------------------- launcher button & route guard
  function syncRouteVisibility() {
    const allowed = isAllowedPage();
    if (!allowed) {
      const btn = $('uzum-inv-btn');
      if (btn) btn.style.display = 'none';
      if (isModalOpen()) closeModal();
      return;
    }
    mountButton();
    const btn = $('uzum-inv-btn');
    if (btn) btn.style.display = 'inline-flex';
    positionButton();
  }

  function mountButton() {
    if (!isAllowedPage()) return;
    ensureStyle();
    let btn = $('uzum-inv-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'uzum-inv-btn';
      btn.type = 'button';
      btn.innerHTML = `<span>📦</span><span id="u-btn-label">${escHtml(t('appName'))}</span>`;
      btn.onclick = openModal;
      document.body.appendChild(btn);
    }
    btn.classList.toggle('uz-light', S.theme === 'light');
    btn.style.display = 'inline-flex';
    positionButton();
  }

  function positionButton() {
    const btn = $('uzum-inv-btn');
    if (!btn) return;
    if (!isAllowedPage()) {
      btn.style.display = 'none';
      return;
    }
    const dd = findPvzDropdown();
    const bw = btn.offsetWidth || 150;
    if (dd) {
      const r = dd.getBoundingClientRect();
      const left = Math.max(12, Math.min(window.innerWidth - bw - 12, r.left - bw - BTN_GAP));
      const top = Math.max(8, Math.round(r.top + (r.height - btn.offsetHeight) / 2));
      btn.style.left = `${left}px`;
      btn.style.top = `${top}px`;
      btn.style.right = 'auto';
    } else {
      btn.style.left = 'auto';
      btn.style.right = '16px';
      btn.style.top = '12px';
    }
  }

  // ---------------------------------------------------------------- global events & boot
  document.addEventListener('keydown', e => {
    if (!isModalOpen()) return;
    if (e.key === 'Escape') {
      const lb = $('u-lightbox');
      if (lb && lb.style.display === 'flex') { closeLightbox(); return; }
      if (state.screen === 'start' && isPvzPickerOpen()) {
        e.preventDefault();
        closePvzPicker();
        $('u-pick-btn').focus();
        return;
      }
      closeModal();
      return;
    }
    if (S.hotkeys && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && isScanningActive() && !isTypingElsewhere()) {
      e.preventDefault();
      undoLastScan();
      focusScanInput();
    }
  });

  setInterval(() => {
    if (isScanningActive()) updateTimerUI();
  }, 1000);

  applySettings();
  refreshLocale(true);
  syncRouteVisibility();
  updateBadges();

  let lastHref = location.href;
  let posTimer = null;
  const checkRoute = () => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      syncRouteVisibility();
    }
  };
  if (!window.__uzumHistoryPatched) {
    const oPush = history.pushState;
    const oReplace = history.replaceState;
    history.pushState = function (...args) {
      const r = oPush.apply(this, args);
      setTimeout(checkRoute, 0);
      return r;
    };
    history.replaceState = function (...args) {
      const r = oReplace.apply(this, args);
      setTimeout(checkRoute, 0);
      return r;
    };
    window.__uzumHistoryPatched = true;
  }
  window.addEventListener('popstate', checkRoute);
  window.addEventListener('hashchange', checkRoute);

  const schedulePos = () => {
    checkRoute();
    if (!isAllowedPage()) return;
    clearTimeout(posTimer);
    posTimer = setTimeout(positionButton, 120);
  };
  window.addEventListener('resize', schedulePos);
  window.addEventListener('scroll', schedulePos, true);
  try {
    const mo = new MutationObserver(schedulePos);
    mo.observe(document.body, { childList: true, subtree: true });
  } catch (e) {}
})();
