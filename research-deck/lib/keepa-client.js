// ============================================================
// ResearchDeck - Keepa API クライアント（任意連携）
// ユーザーが設定画面で Keepa API キーを登録・許可した場合のみ動作する。
// API キーはこのブラウザの chrome.storage.local にのみ保存し、中継サーバーには送信しない。
// ============================================================

const KEEPA_API_ORIGIN = "https://api.keepa.com/*";
const KEEPA_API_BASE = "https://api.keepa.com";
const KEEPA_DOMAIN_JP = 5; // Amazon.co.jp
const KEEPA_AMAZON_JP_SELLER_ID = "AN1VRQENFRJN5"; // Amazon.co.jp 直販の出品者 ID
const KEEPA_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6時間キャッシュ（トークン重複消費の防止）
const KEEPA_CACHE_MAX_ENTRIES = 200;
const KEEPA_TIMEOUT_MS = 8000;
const KEEPA_SESSION_CACHE_KEY = "keepa_product_cache_v4";
const KEEPA_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

// Service Worker メモリ内キャッシュ（storage.session の読み書き回数を減らす）
const keepaMemoryCache = new Map();
// 同じ ASIN への並行リクエストを 1 回（1 トークン）にまとめる
const keepaInFlight = new Map();

/** Keepa API キーの前後の空白を取り除く */
function normalizeKeepaApiKey(rawKey) {
  return String(rawKey ?? "").trim();
}

/** https://api.keepa.com/* の任意権限が許可されているか確認する */
async function hasKeepaHostPermission() {
  try {
    return await chrome.permissions.contains({ origins: [KEEPA_API_ORIGIN] });
  } catch {
    return false;
  }
}

/**
 * Keepa API の設定状態を取得する
 * キーが保存されており、かつホスト権限が許可されているときだけ enabled: true
 */
async function getKeepaConfig() {
  const [stored, hasPermission] = await Promise.all([
    chrome.storage.local.get(["keepa_api_key", "keepa_tokens_left", "keepa_tokens_updated_at", "keepa_include_buybox"]),
    hasKeepaHostPermission(),
  ]);
  const apiKey = normalizeKeepaApiKey(stored.keepa_api_key);
  return {
    configured: Boolean(apiKey),
    hasPermission,
    enabled: Boolean(apiKey && hasPermission),
    apiKey,
    includeBuyBox: stored.keepa_include_buybox === true,
    tokensLeft: typeof stored.keepa_tokens_left === "number" ? stored.keepa_tokens_left : null,
    tokensUpdatedAt: stored.keepa_tokens_updated_at || null,
  };
}

/** タイムアウト付き fetch ヘルパー */
async function keepaFetchWithTimeout(url, timeoutMs = KEEPA_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { method: "GET", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Keepa の /token エンドポイントで API キーの有効性と残りトークン数を確認する（0トークン消費）
 *
 * @param {string} rawKey - Keepa API キー
 * @returns {Promise<{tokensLeft: number, refillRate: number|null, refillIn: number|null}>}
 */
async function checkKeepaToken(rawKey) {
  const apiKey = normalizeKeepaApiKey(rawKey);
  if (!KEEPA_KEY_PATTERN.test(apiKey)) {
    throw new Error("Keepa API キーの形式が正しくありません。Keepa の設定画面からコピーして貼り付けてください。");
  }
  const hasPermission = await hasKeepaHostPermission();
  if (!hasPermission) {
    throw new Error("Keepa（api.keepa.com）への通信許可がありません。設定画面から再度保存してください。");
  }

  let response;
  try {
    response = await keepaFetchWithTimeout(`${KEEPA_API_BASE}/token?key=${encodeURIComponent(apiKey)}`);
  } catch (err) {
    throw new Error("Keepa サーバーに接続できませんでした。通信状態を確認して、もう一度お試しください。");
  }

  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }

  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new Error("Keepa API キーが無効です。キーに誤りや期限切れがないか確認してください。");
  }
  if (!response.ok || typeof body.tokensLeft !== "number") {
    throw new Error(`Keepa API の確認に失敗しました (HTTP ${response.status})。時間をおいてもう一度お試しください。`);
  }

  return {
    tokensLeft: body.tokensLeft,
    refillRate: typeof body.refillRate === "number" ? body.refillRate : null,
    refillIn: typeof body.refillIn === "number" ? body.refillIn : null,
  };
}

/** Keepa の商品キャッシュをすべてクリアする */
async function clearKeepaCache() {
  keepaMemoryCache.clear();
  try {
    if (chrome.storage.session) {
      await chrome.storage.session.remove(KEEPA_SESSION_CACHE_KEY);
    }
  } catch {
    // session ストレージが使えない環境でも処理は続行
  }
}

/** Keepa API キーを検証してブラウザ内に保存する */
async function saveKeepaApiKey(rawKey) {
  const apiKey = normalizeKeepaApiKey(rawKey);
  const tokenInfo = await checkKeepaToken(apiKey);
  await chrome.storage.local.set({
    keepa_api_key: apiKey,
    keepa_tokens_left: tokenInfo.tokensLeft,
    keepa_tokens_updated_at: Date.now(),
  });
  await clearKeepaCache();
  return tokenInfo;
}

/** 保存済みの Keepa API キーで接続と残りトークン数を確認する */
async function testKeepaConnection() {
  const config = await getKeepaConfig();
  if (!config.configured) {
    throw new Error("Keepa API キーが設定されていません。");
  }
  const tokenInfo = await checkKeepaToken(config.apiKey);
  await chrome.storage.local.set({
    keepa_tokens_left: tokenInfo.tokensLeft,
    keepa_tokens_updated_at: Date.now(),
  });
  return tokenInfo;
}

/** Keepa API 連携を解除し、保存したキーとキャッシュを消す */
async function disconnectKeepa() {
  await chrome.storage.local.remove([
    "keepa_api_key",
    "keepa_tokens_left",
    "keepa_tokens_updated_at",
    "keepa_include_buybox",
  ]);
  await clearKeepaCache();
}

/** 6時間キャッシュから ASIN のデータを読む */
async function readKeepaCache(asin) {
  const now = Date.now();
  const mem = keepaMemoryCache.get(asin);
  if (mem) {
    if (now - mem.cachedAt < KEEPA_CACHE_TTL_MS) {
      return mem.data;
    }
    keepaMemoryCache.delete(asin);
  }

  try {
    if (!chrome.storage.session) return null;
    const stored = await chrome.storage.session.get(KEEPA_SESSION_CACHE_KEY);
    const cache = stored[KEEPA_SESSION_CACHE_KEY];
    if (!cache || typeof cache !== "object") return null;
    const entry = cache[asin];
    if (entry && now - entry.cachedAt < KEEPA_CACHE_TTL_MS) {
      keepaMemoryCache.set(asin, entry);
      return entry.data;
    }
  } catch {
    // 読み取り失敗時はキャッシュミス扱い
  }
  return null;
}

/** 6時間キャッシュに ASIN のデータを保存する（上限 200 件で古いものから整理） */
async function writeKeepaCache(asin, data) {
  const now = Date.now();
  const entry = { cachedAt: now, data };
  keepaMemoryCache.set(asin, entry);

  try {
    if (!chrome.storage.session) return;
    const stored = await chrome.storage.session.get(KEEPA_SESSION_CACHE_KEY);
    const cache = (stored[KEEPA_SESSION_CACHE_KEY] && typeof stored[KEEPA_SESSION_CACHE_KEY] === "object")
      ? stored[KEEPA_SESSION_CACHE_KEY]
      : {};
    cache[asin] = entry;

    // 期限切れの削除と上限件数の調整
    const validEntries = Object.entries(cache)
      .filter(([, v]) => v && now - v.cachedAt < KEEPA_CACHE_TTL_MS)
      .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
      .slice(0, KEEPA_CACHE_MAX_ENTRIES);

    await chrome.storage.session.set({
      [KEEPA_SESSION_CACHE_KEY]: Object.fromEntries(validEntries),
    });
  } catch {
    // session ストレージへの保存失敗は致命的ではないため握りつぶす
  }
}

/**
 * Keepa の stats.buyBoxStats（過去90日の出品者別カート獲得統計）を要約する
 * @param {Object|null|undefined} buyBoxStats
 * @returns {{ amazonBuyBoxWinRate90: number|null, buyBoxSellerCount90: number|null, buyBoxTopSellerShare90: number|null, buyBoxTopSellerIsAmazon: boolean|null }}
 */
function parseKeepaBuyBoxStats(buyBoxStats) {
  if (!buyBoxStats || typeof buyBoxStats !== "object") {
    return {
      amazonBuyBoxWinRate90: null,
      buyBoxSellerCount90: null,
      buyBoxTopSellerShare90: null,
      buyBoxTopSellerIsAmazon: null,
    };
  }

  // "-1"（カートなし）・"-2"（不明）などの特殊キーを除外して有効な出品者だけを集計する
  const entries = [];
  for (const [sellerId, stat] of Object.entries(buyBoxStats)) {
    if (!sellerId || sellerId === "-1" || sellerId === "-2" || !stat || typeof stat !== "object") continue;
    const rawPct = typeof stat.percentageWon === "number"
      ? stat.percentageWon
      : (typeof stat.percentage === "number" ? stat.percentage : null);
    if (rawPct === null || rawPct < 0) continue;
    entries.push({ sellerId, pct: Math.min(100, Math.max(0, rawPct)) });
  }

  if (entries.length === 0) {
    return {
      amazonBuyBoxWinRate90: null,
      buyBoxSellerCount90: null,
      buyBoxTopSellerShare90: null,
      buyBoxTopSellerIsAmazon: null,
    };
  }

  const amazonEntry = entries.find((e) => e.sellerId === KEEPA_AMAZON_JP_SELLER_ID);
  let top = entries[0];
  for (const e of entries) {
    if (e.pct > top.pct) top = e;
  }

  return {
    // 有効なカート獲得記録があるのに Amazon が含まれない場合は 0% として扱う
    amazonBuyBoxWinRate90: amazonEntry ? Math.round(amazonEntry.pct) : 0,
    buyBoxSellerCount90: entries.length,
    buyBoxTopSellerShare90: Math.round(top.pct),
    buyBoxTopSellerIsAmazon: top.sellerId === KEEPA_AMAZON_JP_SELLER_ID,
  };
}

/**
 * Keepa Product API から軽量な統計データだけを取得する
 * - 標準モード（デフォルト）: 1 ASIN = 1 トークン（history=0&stats=90）
 * - カート詳細モード（設定で ON）: 1 ASIN = 3 トークン（history=0&stats=90&buybox=1）
 * 未設定時は null を返す。トークン切れ・通信エラー時は例外を投げず { ok: false, reason } を返し、
 * 呼び出し側で第1段階の標準推定へ自動フォールバックする。
 *
 * @param {string} asin - 10桁の ASIN
 * @returns {Promise<Object|null>}
 */
async function fetchKeepaProduct(asin) {
  if (typeof asin !== "string" || !/^[A-Z0-9]{10}$/i.test(asin)) return null;
  const normalizedAsin = asin.toUpperCase();

  const config = await getKeepaConfig();
  if (!config.enabled) return null;

  const includeBuyBox = config.includeBuyBox === true;
  // 標準（1トークン）とカート詳細（3トークン）でキャッシュを分け、設定切替時に即座に反映されるようにする
  const cacheKey = `${normalizedAsin}:${includeBuyBox ? "bb1" : "bb0"}`;

  // 1. 6時間キャッシュを確認
  const cached = await readKeepaCache(cacheKey);
  if (cached) {
    console.log(`ResearchDeck: Keepa キャッシュを使用しました (${cacheKey})`);
    return { ...cached, fromCache: true };
  }

  // 2. 同じ ASIN・同じモードの同時リクエストをまとめる
  if (keepaInFlight.has(cacheKey)) {
    return keepaInFlight.get(cacheKey);
  }

  const requestPromise = (async () => {
    const buyboxParam = includeBuyBox ? "&buybox=1" : "";
    const url = `${KEEPA_API_BASE}/product?key=${encodeURIComponent(config.apiKey)}&domain=${KEEPA_DOMAIN_JP}&asin=${encodeURIComponent(normalizedAsin)}&history=0&stats=90${buyboxParam}`;
    let response;
    try {
      response = await keepaFetchWithTimeout(url);
    } catch (err) {
      console.log(`ResearchDeck: Keepa 通信エラー (${normalizedAsin}) -`, err.message);
      return { ok: false, reason: "NETWORK_ERROR" };
    }

    let body = {};
    try {
      body = await response.json();
    } catch {
      body = {};
    }

    // 最新の残トークン数を保存しておく（設定画面の表示用）
    if (typeof body.tokensLeft === "number") {
      chrome.storage.local.set({
        keepa_tokens_left: body.tokensLeft,
        keepa_tokens_updated_at: Date.now(),
      }).catch(() => {});
    }

    if (response.status === 429) {
      console.log(`ResearchDeck: Keepa トークン不足のため標準推定へフォールバックします (${normalizedAsin})`);
      return { ok: false, reason: "NO_TOKENS", tokensLeft: body.tokensLeft ?? 0 };
    }
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      console.log(`ResearchDeck: Keepa API キーエラー (HTTP ${response.status}) のため標準推定へフォールバックします`);
      return { ok: false, reason: "INVALID_KEY" };
    }
    if (!response.ok) {
      console.log(`ResearchDeck: Keepa HTTP エラー (${response.status}) のため標準推定へフォールバックします`);
      return { ok: false, reason: "HTTP_ERROR" };
    }

    const product = Array.isArray(body.products) ? body.products[0] : null;
    if (!product) {
      return { ok: false, reason: "NOT_FOUND" };
    }

    const stats = product.stats || {};
    const pickStat = (arr, idx) => (Array.isArray(arr) && typeof arr[idx] === "number" && arr[idx] > 0 ? Math.round(arr[idx]) : null);
    const pickNonNegativeInt = (arr, idx) => (Array.isArray(arr) && typeof arr[idx] === "number" && arr[idx] >= 0 ? Math.round(arr[idx]) : null);
    const pickPercent = (arr, idx) => (
      Array.isArray(arr) && typeof arr[idx] === "number" && arr[idx] >= 0 && arr[idx] <= 100
        ? Math.round(arr[idx])
        : null
    );
    // Keepa の outOfStockPercentage30/90 は在庫切れ率（0〜100、-1=データ不足）のため、
    // 呼び出し側での逆転ミスを防ぐ目的で「直販在庫率（100 - 欠品率）」へ変換して保持する
    const pickInStockRate = (arr, idx) => {
      const oos = pickPercent(arr, idx);
      return oos === null ? null : (100 - oos);
    };

    const buyBoxSummary = includeBuyBox
      ? parseKeepaBuyBoxStats(stats.buyBoxStats)
      : {
          amazonBuyBoxWinRate90: null,
          buyBoxSellerCount90: null,
          buyBoxTopSellerShare90: null,
          buyBoxTopSellerIsAmazon: null,
        };

    // Keepa の domain=5（日本）は価格が 1 円単位の整数。
    // インデックス: 0 = Amazon直販, 1 = 新品最安値（送料別）, 3 = 大分類ランキング, 11 = 新品出品者数（COUNT_NEW）, 18 = カート価格（BUY_BOX_SHIPPING・送料込み）
    const extracted = {
      ok: true,
      buyBoxEnabled: includeBuyBox,
      monthlySold: typeof product.monthlySold === "number" && product.monthlySold > 0 ? product.monthlySold : null,
      avg30Rank: pickStat(stats.avg30, 3),
      avg90Rank: pickStat(stats.avg90, 3),
      avg30AmazonPrice: pickStat(stats.avg30, 0),
      avg90AmazonPrice: pickStat(stats.avg90, 0),
      avg30NewPrice: pickStat(stats.avg30, 1),
      avg90NewPrice: pickStat(stats.avg90, 1),
      // 送料込みカート価格の 30日・90日平均（buybox=1 時のみ）
      avg30BuyBoxPrice: includeBuyBox ? pickStat(stats.avg30, 18) : null,
      avg90BuyBoxPrice: includeBuyBox ? pickStat(stats.avg90, 18) : null,
      // Amazon 直販の過去 30日・90日在庫率（%）。0%〜100%（0% も有効値）
      amazonInStockRate30: pickInStockRate(stats.outOfStockPercentage30, 0),
      amazonInStockRate90: pickInStockRate(stats.outOfStockPercentage90, 0),
      // カート獲得統計（buybox=1 時のみ: Amazon取得率・獲得者数・最多獲得率・最多がAmazonか）
      amazonBuyBoxWinRate90: buyBoxSummary.amazonBuyBoxWinRate90,
      buyBoxSellerCount90: buyBoxSummary.buyBoxSellerCount90,
      buyBoxTopSellerShare90: buyBoxSummary.buyBoxTopSellerShare90,
      buyBoxTopSellerIsAmazon: buyBoxSummary.buyBoxTopSellerIsAmazon,
      // カート消失率（buybox=1 時のみ: 過去30日/90日にカートが消えていた割合、および現在カート剥奪中フラグ）
      buyBoxOosRate30: includeBuyBox ? pickPercent(stats.outOfStockPercentage30, 18) : null,
      buyBoxOosRate90: includeBuyBox ? pickPercent(stats.outOfStockPercentage90, 18) : null,
      buyBoxIsUnqualified: includeBuyBox && typeof stats.buyBoxIsUnqualified === "boolean" ? stats.buyBoxIsUnqualified : null,
      // 新品出品者数（COUNT_NEW）の過去 30日・90日平均（人）。0人も有効値
      avg30NewOfferCount: pickNonNegativeInt(stats.avg30, 11),
      avg90NewOfferCount: pickNonNegativeInt(stats.avg90, 11),
      drops30: typeof stats.salesRankDrops30 === "number" && stats.salesRankDrops30 >= 0 ? stats.salesRankDrops30 : null,
      drops90: typeof stats.salesRankDrops90 === "number" && stats.salesRankDrops90 >= 0 ? stats.salesRankDrops90 : null,
      rootCategory: typeof product.rootCategory === "number" && product.rootCategory > 0 ? product.rootCategory : null,
      tokensLeft: typeof body.tokensLeft === "number" ? body.tokensLeft : null,
      fromCache: false,
    };

    await writeKeepaCache(cacheKey, extracted);
    return extracted;
  })().finally(() => {
    keepaInFlight.delete(cacheKey);
  });

  keepaInFlight.set(cacheKey, requestPromise);
  return requestPromise;
}
