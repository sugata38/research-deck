// ============================================================
// ResearchDeck - SP-API クライアント
// Amazon Selling Partner APIとの通信を担当するモジュール
// LWAトークン管理、各APIエンドポイントへのリクエストを一元管理
// ============================================================

// --- SP-API の基本設定 ---
// Far East リージョン（日本）のエンドポイント
const SP_API_ENDPOINT = "https://sellingpartnerapi-fe.amazon.com";
// 日本のマーケットプレイスID
const MARKETPLACE_ID_JP = "A1VC38T7YXB528";

// --- 認証の中継サーバー（Emery Mart の emery-auth） ---
// LWA のクライアントシークレットはこのサーバーにだけ置き、拡張機能には入れない。
// サーバーは何も保存しない。出品者のリフレッシュトークンはこの拡張機能の保存領域（chrome.storage.local）にだけ置く。
const AUTH_RELAY = "https://emery-auth.selltana.workers.dev/researchdeck";

// --- 招待コード ---
// ResearchDeck は招待した出品者だけが使う。中継サーバーが、連携の開始とアクセストークンの取得のたびにコードを確かめる。
// コードは英数字 8〜32 文字（入力のハイフンや小文字はそろえる）。拡張機能の保存領域の rd_invite_code に置く。
const INVITE_CODE_PATTERN = /^[A-Z0-9]{8,32}$/;

/** 招待コードを大文字・英数字だけにそろえる（中継サーバーの normalizeInviteCode と同じ） */
function normalizeInviteCode(code) {
  return String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * 招待コードを中継サーバーで確かめる
 * @throws {Error} 無効なコード、または確かめられなかったとき（利用者に見せる文）
 */
async function verifyInviteCode(code) {
  if (!INVITE_CODE_PATTERN.test(code)) {
    throw new Error("招待コードを入れてください（英数字 10 文字。ハイフンはあってもなくてもかまいません）。");
  }
  let response;
  try {
    response = await fetch(`${AUTH_RELAY}/invite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
  } catch {
    throw new Error("招待コードを確かめられませんでした。通信の状態を確かめて、もう一度お試しください。");
  }
  if (response.status === 403) throw new Error("招待コードが違うか、取り消されています。");
  if (!response.ok) throw new Error(`招待コードを確かめられませんでした (HTTP ${response.status})。時間をおいてもう一度お試しください。`);
}

// ============================================================
// トークン管理
// ============================================================

/**
 * chrome.storage.local から連携情報を取得する
 * 設定画面の「Amazonと連携する」で保存された値を読み出す
 *
 * @returns {Promise<Object|null>} { refreshToken, sellerId }、未連携ならnull
 */
async function getCredentials() {
  const data = await chrome.storage.local.get(["sp_refresh_token", "sp_seller_id", "rd_invite_code"]);
  if (!data.sp_refresh_token || !data.sp_seller_id) {
    return null;
  }
  return {
    refreshToken: data.sp_refresh_token,
    sellerId: data.sp_seller_id,
    inviteCode: data.rd_invite_code || "",
  };
}

/**
 * リフレッシュトークンをアクセストークンに換える（中継サーバー経由）
 * アクセストークンは1時間有効。期限の5分前までは保存済みのものを使う。
 *
 * @param {Object} credentials - 連携情報 { refreshToken, inviteCode }
 * @param {Object} [options]
 * @param {boolean} [options.forceRefresh=false] - true なら保存済みのトークンを使わず、中継サーバーから取り直す（「接続を確認する」用）
 * @returns {Promise<string>} アクセストークン文字列
 * @throws {Error} 取得に失敗した場合。連携が取り消されていれば message は "SP-API_REAUTH_REQUIRED"、
 *   招待コードが無い・取り消されていれば "SP-API_INVITE_INVALID"
 */
// 中継サーバーへトークンを取りに行っている最中の Promise。
// 複数のタブの読み取りが同時に来ても、/token への問い合わせは1回にまとめる
let tokenRequestInFlight = null;

async function fetchAccessToken(credentials, { forceRefresh = false } = {}) {
  const cached = forceRefresh ? {} : await chrome.storage.local.get(["sp_access_token", "sp_token_expires_at"]);
  if (cached.sp_access_token && cached.sp_token_expires_at) {
    if (Date.now() < cached.sp_token_expires_at - 5 * 60 * 1000) {
      return cached.sp_access_token;
    }
  }

  if (!tokenRequestInFlight) {
    tokenRequestInFlight = requestAccessToken(credentials).finally(() => {
      tokenRequestInFlight = null;
    });
  }
  return tokenRequestInFlight;
}

/**
 * 中継サーバーの /token から、アクセストークンを新しく取る（fetchAccessToken の中だけで使う）
 * 取れたトークンと有効期限は chrome.storage.local に保存する
 */
async function requestAccessToken(credentials) {
  const response = await fetch(`${AUTH_RELAY}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: credentials.refreshToken, invite: credentials.inviteCode }),
  });

  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }

  if (!response.ok || !body.access_token) {
    // 出品者がセラーセントラルで連携を取り消した、またはトークンが無効になった
    if ((response.status === 400 || response.status === 401) && (body.error === "invalid_grant" || body.error === "unauthorized_client")) {
      await chrome.storage.local.remove(["sp_access_token", "sp_token_expires_at"]);
      throw new Error("SP-API_REAUTH_REQUIRED");
    }
    // 招待コードが無い、または取り消された（中継サーバーが Amazon に聞かずに断った）
    if (response.status === 403 && body.error === "invalid_code") {
      await chrome.storage.local.remove(["sp_access_token", "sp_token_expires_at"]);
      throw new Error("SP-API_INVITE_INVALID");
    }
    throw new SpApiHttpError(`アクセストークンの取得に失敗しました (HTTP ${response.status}${body.error ? `: ${body.error}` : ""})`, response.status);
  }

  const expiresIn = Number(body.expires_in) || 3600;
  await chrome.storage.local.set({
    sp_access_token: body.access_token,
    sp_token_expires_at: Date.now() + expiresIn * 1000,
  });
  return body.access_token;
}

// ============================================================
// Amazon との連携（OAuth）
// ============================================================

/** CSRF 対策の state（URL に使える英数字 43 文字） */
function createOAuthState() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * セラーセントラルの承認画面を開き、承認されたらリフレッシュトークンと出品者IDを保存する
 * 流れ: 招待コードの確認 → 中継サーバー /start → セラーセントラルで承認 → 中継サーバー /callback → https://<拡張機能ID>.chromiumapp.org/
 *
 * @param {string} rawInviteCode - 設定画面で入れた招待コード
 * @returns {Promise<{sellerId: string}>}
 */
async function connectAmazon(rawInviteCode) {
  const inviteCode = normalizeInviteCode(rawInviteCode);
  await verifyInviteCode(inviteCode);

  const state = createOAuthState();
  const startUrl = `${AUTH_RELAY}/start?state=${encodeURIComponent(state)}&invite=${encodeURIComponent(inviteCode)}`;

  let redirectedTo;
  try {
    redirectedTo = await chrome.identity.launchWebAuthFlow({ url: startUrl, interactive: true });
  } catch (err) {
    // 利用者がウィンドウを閉じた場合もここに来る
    console.log("ResearchDeck: 承認の画面が最後まで進みませんでした -", err.message);
    throw new Error("承認が完了しませんでした。承認の画面を閉じた場合は、もう一度「Amazonと連携する」を押してください。");
  }

  if (!redirectedTo) {
    throw new Error("承認が完了しませんでした。もう一度お試しください。");
  }
  const result = new URL(redirectedTo);
  const params = result.searchParams;
  if (params.get("state") !== state) {
    throw new Error("承認の確認に失敗しました（state が一致しません）。もう一度お試しください。");
  }
  const error = params.get("error");
  if (error === "denied") throw new Error("セラーセントラルで承認されませんでした。");
  if (error) throw new Error(`承認に失敗しました（${error}）。時間をおいてもう一度お試しください。`);

  const refreshToken = params.get("refresh_token") || "";
  const sellerId = params.get("selling_partner_id") || "";
  if (!refreshToken.startsWith("Atzr|") || !sellerId) {
    throw new Error("承認の結果を受け取れませんでした。もう一度お試しください。");
  }

  await chrome.storage.local.remove(["sp_access_token", "sp_token_expires_at"]);
  await chrome.storage.local.set({
    sp_refresh_token: refreshToken,
    sp_seller_id: sellerId,
    sp_connected_at: Date.now(),
    rd_invite_code: inviteCode,
  });
  return { sellerId };
}

/**
 * 連携を解除する（この拡張機能に保存したトークンを消す。招待コードは、連携し直すときのために残す）
 * Amazon 側の承認の取り消しは、出品者がセラーセントラルの「アプリとサービス → アプリの管理」で行う
 */
async function disconnectAmazon() {
  await chrome.storage.local.remove([
    "sp_refresh_token",
    "sp_seller_id",
    "sp_connected_at",
    "sp_access_token",
    "sp_token_expires_at",
  ]);
}

// ============================================================
// API リクエスト共通処理
// ============================================================

/** HTTP エラー（再試行しない）を表す。リトライ判定で通信エラーと区別するために使う */
class SpApiHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "SpApiHttpError";
    this.status = status;
  }
}

/**
 * Amazon への問い合わせの失敗を、画面に出す日本語の文にする（何が起きたかと、次にすること）
 * Amazon の応答は英語で、そのままでは意味が伝わらないので、画面には出さず console に残す（呼ぶ側で記録する）
 * 連携が切れた・招待コードが無効のときは、画面ごとに案内が違うので、目印の文字のまま返す
 */
function describeAmazonError(err) {
  if (err.message === "SP-API_REAUTH_REQUIRED" || err.message === "SP-API_INVITE_INVALID") return err.message;
  const { status } = err;
  if (err instanceof TypeError) return "通信できませんでした。インターネットの接続を確かめて、もう一度お試しください。";
  if (status === 429) return "Amazon への問い合わせが混み合っています。1分ほど待ってから、もう一度お試しください。";
  if (status >= 500) return `Amazon との通信で一時的なエラーが起きています。時間をおいて、もう一度お試しください。（HTTP ${status}）`;
  if (status === 401 || status === 403) return `Amazon に問い合わせを断られました。もう一度試しても同じなら、設定画面の「接続を確認する」で連携の状態を確かめてください。（HTTP ${status}）`;
  return `Amazon から情報を取得できませんでした。時間をおいて、もう一度お試しください。${status ? `（HTTP ${status}）` : ""}`;
}

/**
 * SP-API にリクエストを送る共通処理
 * 再試行するのは、通信エラー（fetch の例外）・HTTP 429・HTTP 5xx だけ。最大3回、2秒・4秒・8秒待つ。
 * 400/401/403/404 などはすぐにエラーにする。
 *
 * @param {string} method - "GET" または "POST"
 * @param {string} path - APIのパス（例: "/catalog/2022-04-01/items"）
 * @param {Object|null} params - クエリパラメータ（GET 用）
 * @param {Object|null} body - リクエストボディ（POST 用）
 * @param {number} [maxRetries=3] - 再試行の回数の上限
 * @param {string} accessToken - LWAアクセストークン
 * @returns {Promise<Object>} APIレスポンスのJSONデータ
 */
async function spApiRequest(method, path, { params = null, body = null, maxRetries = 3 } = {}, accessToken) {
  const MAX_RETRIES = maxRetries;
  const url = new URL(path, SP_API_ENDPOINT);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null) {
      url.searchParams.append(key, value);
    }
  }
  const init = {
    method,
    headers: {
      "x-amz-access-token": accessToken,
      "Content-Type": "application/json",
    },
  };
  if (body !== null) init.body = JSON.stringify(body);

  for (let attempt = 0; ; attempt++) {
    const delay = Math.pow(2, attempt + 1) * 1000; // 2秒, 4秒, 8秒
    let response;
    try {
      response = await fetch(url.toString(), init);
    } catch (err) {
      // ネットワーク瞬断などの通信エラー
      if (attempt < MAX_RETRIES) {
        console.log(`ResearchDeck: 通信エラー (${err.message})。${delay / 1000}秒後にリトライします (${attempt + 1}/${MAX_RETRIES})...`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      throw err;
    }

    // レート制限（429）または一時的なサーバーエラー（5xx）
    if ((response.status === 429 || response.status >= 500) && attempt < MAX_RETRIES) {
      console.log(`ResearchDeck: 一時的エラー (HTTP ${response.status})。${delay / 1000}秒後にリトライします (${attempt + 1}/${MAX_RETRIES})...`);
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }

    if (!response.ok) {
      const errorBody = await response.text();
      // 保存しているアクセストークンが期限前に使えなくなったとき（401、または 403 で access token が期限切れ・無効と言われたとき）は、
      // 保存分を捨てる。捨てないと、保存した有効期限（最長55分）が来るまで同じエラーが続く。次の問い合わせで取り直す
      if (response.status === 401 || (response.status === 403 && /access token/i.test(errorBody))) {
        await chrome.storage.local.remove(["sp_access_token", "sp_token_expires_at"]);
      }
      throw new SpApiHttpError(`SP-API エラー (${path}, HTTP ${response.status}): ${errorBody}`, response.status);
    }
    return response.json();
  }
}

/** SP-API への GET */
function spApiGet(path, params, accessToken, { maxRetries } = {}) {
  return spApiRequest("GET", path, { params, maxRetries }, accessToken);
}

/** SP-API への POST */
function spApiPost(path, body, accessToken) {
  return spApiRequest("POST", path, { body }, accessToken);
}

// ============================================================
// 各SP-APIエンドポイントのラッパー関数
// ============================================================

/**
 * カタログ項目から、タイトル・カテゴリ・ランキング・バリエーションの有無を取り出す
 * 大分類ランキング（displayGroupRanks）と小分類ランキング（classificationRanks）を明確に分離し、
 * Amazon 内部の大分類 ID（websiteDisplayGroup）もあわせて返す
 *
 * @param {Object} item - Catalog Items API の項目
 * @returns {{
 *   title: string,
 *   categoryName: string,
 *   websiteDisplayGroup: string,
 *   salesRank: number|null,
 *   salesRankType: "displayGroup"|"classification"|null,
 *   salesRankCategory: string,
 *   hasVariations: boolean
 * }}
 */
function extractCatalogSummary(item) {
  let title = "";
  let browseCategory = "";
  let summaryDisplayGroup = "";
  let summaryDisplayGroupName = "";
  if (item.summaries && item.summaries.length > 0) {
    const summary = item.summaries.find((s) => s.marketplaceId === MARKETPLACE_ID_JP) || item.summaries[0];
    title = summary.itemName || "";
    summaryDisplayGroup = summary.websiteDisplayGroup || "";
    summaryDisplayGroupName = summary.websiteDisplayGroupName || "";
    if (summary.browseClassification) {
      browseCategory = summary.browseClassification.displayName || "";
    }
  }

  // 売れ筋ランキング: 日本のものを優先。大分類（displayGroupRanks）と小分類（classificationRanks）を分けて扱う
  // 小分類のみの商品は大分類係数で過大推定されるため、salesRankType で区別して販売数推定側で遮断する
  let salesRank = null;
  let salesRankType = null;
  let salesRankCategory = "";
  let rankDisplayGroup = "";
  if (item.salesRanks && item.salesRanks.length > 0) {
    const jpRanks = item.salesRanks.find((r) => r.marketplaceId === MARKETPLACE_ID_JP) || item.salesRanks[0];
    const displayRank = jpRanks?.displayGroupRanks && jpRanks.displayGroupRanks[0];
    const classRank = jpRanks?.classificationRanks && jpRanks.classificationRanks[0];
    if (displayRank && displayRank.rank > 0) {
      salesRank = displayRank.rank;
      salesRankType = "displayGroup";
      salesRankCategory = displayRank.title || "";
      rankDisplayGroup = displayRank.websiteDisplayGroup || "";
    } else if (classRank && classRank.rank > 0) {
      salesRank = classRank.rank;
      salesRankType = "classification";
      salesRankCategory = classRank.title || "";
    }
  }

  const websiteDisplayGroup = String(rankDisplayGroup || summaryDisplayGroup || "").trim().toLowerCase();
  // 表示・保管手数料・税率判定に使うカテゴリ名: 大分類名を優先し、無ければ小分類名や browseClassification を使う
  const categoryName = (salesRankType === "displayGroup" ? salesRankCategory : "")
    || summaryDisplayGroupName
    || salesRankCategory
    || browseCategory;

  // バリエーション関係（VARIATION）の有無
  const hasVariations = (item.relationships || []).some((relGroup) =>
    (relGroup.relationships || []).some((r) =>
      r.type === "VARIATION" &&
      ((r.parentAsins && r.parentAsins.length > 0) || (r.childAsins && r.childAsins.length > 0))
    )
  );

  return {
    title,
    categoryName,
    websiteDisplayGroup,
    salesRank,
    salesRankType,
    salesRankCategory,
    hasVariations,
  };
}

/**
 * カタログの識別子から JAN を1つ選ぶ。JAN が複数あるときは、日本の JAN（45・49 で始まる13桁）を優先する
 *
 * @param {Array} identifiers - Catalog Items API の identifiers
 * @returns {string|null} JAN
 */
function pickJanCode(identifiers) {
  if (!Array.isArray(identifiers) || identifiers.length === 0) return null;
  const jp = identifiers.find((id) => id.marketplaceId === MARKETPLACE_ID_JP) || identifiers[0];
  const codes = (jp?.identifiers || [])
    .filter((i) => i.identifierType === "EAN" || i.identifierType === "JAN")
    .map((i) => String(i.identifier || "").trim())
    .filter(Boolean);
  if (codes.length === 0) return null;
  return codes.find((c) => /^4[59]\d{11}$/.test(c)) || codes[0];
}

/**
 * Catalog Items API: JANコード（EAN）からASINとカテゴリ情報を取得する
 *
 * @param {string} janCode - JANコード（13桁）
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object|null>} { asin, title, categoryName, salesRank } またはnull
 */
async function searchCatalogByJan(janCode, accessToken) {
  try {
    const data = await spApiGet(
      "/catalog/2022-04-01/items",
      {
        identifiers: janCode,
        identifiersType: "EAN",
        marketplaceIds: MARKETPLACE_ID_JP,
        includedData: "summaries,salesRanks,identifiers,dimensions,relationships",
        locale: "ja_JP", // 日本語のカテゴリ名・タイトルを確実に取得する
      },
      accessToken
    );

    // 検索結果が空の場合
    if (!data.items || data.items.length === 0) {
      return null;
    }

    const item = data.items[0];
    const asin = item.asin;

    const {
      title,
      categoryName,
      websiteDisplayGroup,
      salesRank,
      salesRankType,
      salesRankCategory,
      hasVariations,
    } = extractCatalogSummary(item);

    return {
      asin,
      title,
      categoryName,
      websiteDisplayGroup,
      salesRank,
      salesRankType,
      salesRankCategory,
      dimensions: item.dimensions || null,
      hasVariations,
      // 同じ JAN の別の ASIN（まとめ売りなど）
      sameJanItems: data.items.slice(1).map(summarizeSameJanItem),
    };
  } catch (err) {
    console.log("ResearchDeck: Catalog Items API エラー -", err.message);
    throw err;
  }
}

/** 同じ JAN の別の ASIN を、表示に使う ASIN とタイトルだけにする */
function summarizeSameJanItem(item) {
  return { asin: item.asin, title: extractCatalogSummary(item).title };
}

/**
 * Catalog Items API: JAN から、その JAN の商品の ASIN をすべて探す（Amazon の商品ページで、同じ JAN の別の ASIN を出すため）
 *
 * @param {string} janCode - JANコード
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Array<{asin: string, title: string}>>}
 */
async function findItemsByJan(janCode, accessToken) {
  const data = await spApiGet(
    "/catalog/2022-04-01/items",
    {
      identifiers: janCode,
      identifiersType: "EAN",
      marketplaceIds: MARKETPLACE_ID_JP,
      includedData: "summaries",
      locale: "ja_JP",
    },
    accessToken
  );
  return (data.items || []).map(summarizeSameJanItem);
}

/**
 * Catalog Items API: ASINから商品情報を直接取得する
 *
 * @param {string} asin - ASIN
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object|null>} カタログ情報
 */
async function getCatalogItemByAsin(asin, accessToken) {
  try {
    const item = await spApiGet(
      `/catalog/2022-04-01/items/${asin}`,
      {
        marketplaceIds: MARKETPLACE_ID_JP,
        includedData: "summaries,salesRanks,identifiers,dimensions,relationships",
        locale: "ja_JP",
      },
      accessToken
    );

    if (!item) {
      return null;
    }

    const {
      title,
      categoryName,
      websiteDisplayGroup,
      salesRank,
      salesRankType,
      salesRankCategory,
      hasVariations,
    } = extractCatalogSummary(item);

    const ean = pickJanCode(item.identifiers);

    return {
      asin,
      title,
      categoryName,
      websiteDisplayGroup,
      salesRank,
      salesRankType,
      salesRankCategory,
      dimensions: item.dimensions || null,
      hasVariations,
      janCode: ean, // EANを格納
    };
  } catch (err) {
    console.log("ResearchDeck: Catalog Items API (ASIN) エラー -", err.message);
    throw err;
  }
}


/**
 * Product Pricing API (Get Pricing) から新品の最安値を取得するフォールバック処理
 * カート獲得者（Buy Box）が不在などの理由で competitivePrice から価格が取得できない場合に実行されます。
 * @param {string} asin - Amazon商品識別コード
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<number|null>} 最安値の数値（円）または取得失敗時はnull
 */
// ============================================================
// 価格抽出ヘルパー関数（APIレスポンスのキー大文字小文字の揺れを吸収する）
// ============================================================

/**
 * MoneyType オブジェクトから数値を安全に抽出する
 * @param {Object} moneyObj - MoneyType オブジェクト（例: ListingPrice）
 * @returns {number} 抽出された数値
 */
function getMoneyAmount(moneyObj) {
  if (!moneyObj) return 0;
  // Amount (PascalCase) または amount (camelCase) のいずれかから取得
  const amt = moneyObj.Amount !== undefined ? moneyObj.Amount : moneyObj.amount;
  return parseFloat(amt) || 0;
}

/**
 * PriceType オブジェクトから、売るときの価格（出品価格 + 送料）を取り出す
 * 日本の LandedPrice は「出品価格 + 送料 − ポイント」なので、そのまま使うとポイント分だけ安くなる
 * （2026-12 に料金シミュレーターと比べて分かった。直販の 1% ポイントの分、3,851 円が 3,812 円になっていた）。
 * そこで ListingPrice + Shipping を優先し、ListingPrice が無いときだけ LandedPrice にポイントを足し戻して使う。
 * @param {Object} priceObj - PriceType オブジェクト
 * @returns {number} 抽出された数値
 */
function getPriceVal(priceObj) {
  if (!priceObj) return 0;
  const pick = (upper, lower) => (priceObj[upper] !== undefined ? priceObj[upper] : priceObj[lower]);
  const listing = getMoneyAmount(pick("ListingPrice", "listingPrice"));
  if (listing > 0) {
    return listing + getMoneyAmount(pick("Shipping", "shipping"));
  }
  const landed = getMoneyAmount(pick("LandedPrice", "landedPrice"));
  if (landed > 0) {
    const points = pick("Points", "points");
    const pointsValue = points ? getMoneyAmount(points.PointsMonetaryValue || points.pointsMonetaryValue) : 0;
    return landed + pointsValue;
  }
  return 0;
}

/**
 * 価格や出品のオブジェクトから、付いているポイント（pt）を取り出す
 * PointsNumber が無ければ PointsMonetaryValue（円）で読む。無ければ 0。
 * 出品者が付けたポイントは、売れたときに「Amazonポイントの費用」として入金から引かれる。
 * @param {Object} obj - Price・Offer・LowestPrice などの、Points を持つオブジェクト
 * @returns {number}
 */
function getPointsVal(obj) {
  if (!obj) return 0;
  const points = obj.Points !== undefined ? obj.Points : obj.points;
  if (!points) return 0;
  const number = points.PointsNumber !== undefined ? points.PointsNumber : points.pointsNumber;
  if (number !== undefined && number !== null && !isNaN(Number(number))) return Math.max(0, Math.round(Number(number)));
  return Math.max(0, Math.round(getMoneyAmount(points.PointsMonetaryValue || points.pointsMonetaryValue)));
}

/**
 * Product Pricing API (Get Pricing) から新品の最安値を取得するフォールバック処理
 * カート獲得者（Buy Box）が不在などの理由で competitivePrice から価格が取得できない場合に実行されます。
 * @param {string} asin - Amazon商品識別コード
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<number|null>} 最安値の数値（円）または取得失敗時はnull
 */
async function getLowestPriceFallback(asin, accessToken) {
  try {
    console.log("ResearchDeck: カート価格が未検出のため、Get Pricingから最安値を取得します...");
    const data = await spApiGet(
      "/products/pricing/v0/price",
      {
        MarketplaceId: MARKETPLACE_ID_JP,
        Asins: asin,
        ItemType: "Asin",
      },
      accessToken
    );

    if (data.payload && data.payload.length > 0) {
      const product = data.payload[0];
      
      // 個別ASINに対するステータスを検証（Success以外のエラー時は例外を投げる）
      if (product.status !== "Success") {
        const errMsg = product.errors && product.errors.length > 0 
          ? product.errors[0].message 
          : `API処理エラー (Status: ${product.status})`;
        console.log(`ResearchDeck: Price API 個別エラー (${asin}) -`, errMsg);
        throw new Error(errMsg);
      }
      
      const prodObj = product.Product || product.product;

      // 1. LowestOffers（出品中の最安値リスト）から新品（New/new）の最安値を探す
      const lowestOffers = prodObj ? (prodObj.LowestOffers || prodObj.lowestOffers) : null;
      if (lowestOffers && lowestOffers.length > 0) {
        let lowestPrice = null;
        let lowestPoints = 0;
        for (const offer of lowestOffers) {
          // 新品のみを判定対象とする
          const condition = offer.lowestOfferCondition || offer.LowestOfferCondition || offer.condition;
          if (condition && condition.toLowerCase() === "new") {
            const priceObj = offer.Price || offer.price;
            if (priceObj) {
              const amount = getPriceVal(priceObj);
              if (amount > 0 && (lowestPrice === null || amount < lowestPrice)) {
                lowestPrice = amount;
                lowestPoints = getPointsVal(priceObj);
              }
            }
          }
        }
        if (lowestPrice !== null) {
          console.log("ResearchDeck: Get Pricing から最安値を取得しました:", lowestPrice);
          return { lowestPrice, lowestPoints, rawData: data };
        }
      }
      
      // 2. フォールバックのフォールバック：Offersリスト（個別出品者情報）から最安値を取得
      const offers = prodObj ? (prodObj.Offers || prodObj.offers) : null;
      if (offers && offers.length > 0) {
        let lowestOfferPrice = null;
        let lowestOfferPoints = 0;
        for (const offer of offers) {
          const buyingPriceObj = offer.BuyingPrice || offer.buyingPrice;
          if (buyingPriceObj) {
            const price = getPriceVal(buyingPriceObj);
            if (price > 0 && (lowestOfferPrice === null || price < lowestOfferPrice)) {
              lowestOfferPrice = price;
              lowestOfferPoints = getPointsVal(buyingPriceObj);
            }
          }
        }
        if (lowestOfferPrice !== null) {
          console.log("ResearchDeck: Offersリストから価格を取得しました:", lowestOfferPrice);
          return { lowestPrice: lowestOfferPrice, lowestPoints: lowestOfferPoints, rawData: data };
        }
      }
    }
    return { lowestPrice: null, rawData: data };
  } catch (err) {
    console.log("ResearchDeck: Get Pricing フォールバック取得に失敗しました:", err.message);
    return { lowestPrice: null, rawData: null, error: err.message };
  }
}

// Amazon.co.jp が自分で売っている（直販）出品の出品者ID
const AMAZON_JP_SELLER_ID = "AN1VRQENFRJN5";

/**
 * Product Pricing API (Get Item Offers): 新品の出品を、Amazon 直販・FBA・FBM（自社配送）に分けて最安値を出す
 * 価格は商品の価格と送料を足したもの（ポイントは引かない）。その出品に付いているポイントも一緒に返す。
 * Offers は安い順の上位20件までしか返らないので、FBA・FBM の最安値が見つからないときは
 * Summary.LowestPrices（出品方法ごとの最安値）で補う。
 *
 * @param {string} asin - Amazon商品識別コード
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<{amazonDirect: number|null, fbaLowest: number|null, fbmLowest: number|null, lowestAll: number|null, rawData: Object}>}
 */
async function getOfferBreakdown(asin, accessToken) {
  const data = await spApiGet(
    `/products/pricing/v0/items/${asin}/offers`,
    {
      MarketplaceId: MARKETPLACE_ID_JP,
      ItemCondition: "New",
    },
    accessToken,
    // Get Item Offers は呼べる回数が少ない（目安は2秒に1回）。混んでいるときに長く待つと、
    // パネル全体の表示が遅れるので、再試行は1回（2秒）だけにする。取れなければ内訳なしで表示する。
    { maxRetries: 1 }
  );

  // 区分ごとの最安の出品と、その出品に付いているポイント。
  // 安さは、価格からポイントを引いた実質の価格で比べる（買う人から見た値段。カートもポイントを踏まえて決まる）
  const best = { direct: null, fba: null, fbm: null };
  const keep = (key, price, points) => {
    if (best[key] === null || price - points < best[key].price - best[key].points) best[key] = { price, points };
  };

  const payload = data.payload || {};
  const offers = payload.Offers || payload.offers || [];
  for (const offer of offers) {
    const listing = getMoneyAmount(offer.ListingPrice || offer.listingPrice);
    if (!(listing > 0)) continue;
    const price = listing + getMoneyAmount(offer.Shipping || offer.shipping);
    const points = getPointsVal(offer);
    const sellerId = offer.SellerId || offer.sellerId || "";
    const isFba = (offer.IsFulfilledByAmazon ?? offer.isFulfilledByAmazon) === true;
    if (sellerId === AMAZON_JP_SELLER_ID) {
      keep("direct", price, points);
    } else if (isFba) {
      keep("fba", price, points);
    } else {
      keep("fbm", price, points);
    }
  }

  // 上位20件に入っていなかったときの補い
  const summary = payload.Summary || payload.summary || {};
  const lowestPrices = summary.LowestPrices || summary.lowestPrices || [];
  for (const entry of lowestPrices) {
    const condition = String(entry.condition || entry.Condition || "").toLowerCase();
    if (condition && condition !== "new") continue;
    const channel = String(entry.fulfillmentChannel || entry.FulfillmentChannel || "");
    const price = getPriceVal(entry);
    if (!(price > 0)) continue;
    if (channel === "Merchant" && best.fbm === null) {
      best.fbm = { price, points: getPointsVal(entry) };
    } else if (channel === "Amazon" && best.fba === null && price !== (best.direct && best.direct.price)) {
      // 出品方法が「Amazon」の最安値には直販も含まれるので、直販と同じ価格なら FBA とはみなさない
      best.fba = { price, points: getPointsVal(entry) };
    }
  }

  // カート（新品）のポイント。カート価格を competitivePrice で取ったときに、ポイントが分からない場合の補い
  let buyBox = null;
  const buyBoxPrices = summary.BuyBoxPrices || summary.buyBoxPrices || [];
  for (const entry of buyBoxPrices) {
    const condition = String(entry.condition || entry.Condition || "").toLowerCase();
    if (condition && condition !== "new") continue;
    const price = getPriceVal(entry);
    if (price > 0) {
      buyBox = { price, points: getPointsVal(entry) };
      break;
    }
  }

  const priceOf = (key) => (best[key] ? best[key].price : null);
  const pointsOf = (key) => (best[key] ? best[key].points : 0);
  // 3つの区分のうち、実質の価格がいちばん安い出品
  let lowestKey = null;
  for (const key of ["direct", "fba", "fbm"]) {
    if (!best[key]) continue;
    if (lowestKey === null || best[key].price - best[key].points < best[lowestKey].price - best[lowestKey].points) lowestKey = key;
  }
  const lowestAll = lowestKey ? priceOf(lowestKey) : null;
  return {
    amazonDirect: priceOf("direct"),
    fbaLowest: priceOf("fba"),
    fbmLowest: priceOf("fbm"),
    amazonDirectPoints: pointsOf("direct"),
    fbaLowestPoints: pointsOf("fba"),
    fbmLowestPoints: pointsOf("fbm"),
    lowestAll,
    lowestAllPoints: lowestKey ? pointsOf(lowestKey) : 0,
    buyBox,
    rawData: data,
  };
}

/**
 * 設定の「Amazon 価格の出し方」に合わせて、Amazon 直販・FBA・FBM の最安値から1つ選ぶ
 * 安さは、価格からポイントを引いた実質の価格で比べる。選んだ出品の価格とポイントを返す
 * 見つからなければ null（呼び出し側でカート価格を使う）
 *
 * @param {string} mode - "cart" | "lowest_all" | "direct_fba" | "direct_fbm" | "fbm"
 * @param {{amazonDirect: number|null, fbaLowest: number|null, fbmLowest: number|null}|null} b
 * @returns {{price: number|null, source: string|null, points: number}}
 */
function selectPriceByMode(mode, b) {
  if (!b || mode === "cart") return { price: null, source: null, points: 0 };
  const pick = (candidates) => {
    let best = null;
    for (const [price, source, points] of candidates) {
      // 実質の価格（価格 − ポイント）で比べる
      if (price !== null && price !== undefined && (best === null || price - (points || 0) < best.price - best.points)) best = { price, source, points: points || 0 };
    }
    return best;
  };
  const direct = [b.amazonDirect, "Amazon直販", b.amazonDirectPoints];
  const fba = [b.fbaLowest, "FBA最安値", b.fbaLowestPoints];
  const fbm = [b.fbmLowest, "FBM最安値", b.fbmLowestPoints];
  let chosen = null;
  if (mode === "lowest_all") {
    chosen = pick([direct, fba, fbm]);
  } else if (mode === "direct_fba") {
    chosen = pick([direct, fba]) || pick([fbm]);
  } else if (mode === "direct_fbm") {
    chosen = pick([direct, fbm]) || pick([fba]);
  } else if (mode === "fbm") {
    chosen = pick([fbm]) || pick([direct, fba]);
  }
  return chosen || { price: null, source: null, points: 0 };
}

/**
 * Product Pricing API: ASINのAmazon現在価格を取得する
 * 1. カート価格（Buy Box）、2. 個別オファー最安値、3. Get Pricing APIによる最安値リストを順に試行します。
 *
 * @param {string} asin - Amazon商品識別コード
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object>} { currentPrice, currencyCode, rawData, rawFallbackData }
 */
async function getProductPricing(asin, accessToken) {
  try {
    // 他社商品や未出品の商品でもカート価格（最安値）を確実に取得するため、
    // まずは competitivePrice エンドポイントを使用する
    const data = await spApiGet(
      "/products/pricing/v0/competitivePrice",
      {
        MarketplaceId: MARKETPLACE_ID_JP,
        Asins: asin,
        ItemType: "Asin",
      },
      accessToken
    );

    let currentPrice = null;
    let currentPoints = 0; // その価格の出品に付いているポイント
    let numberOfNewOffers = null; // 新品の出品者数（ライバル数）
    const currencyCode = "JPY";

    if (data.payload && data.payload.length > 0) {
      const product = data.payload[0];
      
      // 個別ASINに対するステータスを検証（Success以外のエラー時は例外を投げる）
      if (product.status !== "Success") {
        const errMsg = product.errors && product.errors.length > 0 
          ? product.errors[0].message 
          : `API処理エラー (Status: ${product.status})`;
        console.log(`ResearchDeck: Price API 個別エラー (${asin}) -`, errMsg);
        throw new Error(errMsg);
      }
      
      const prodObj = product.Product || product.product;
      const competitivePricing = prodObj ? (prodObj.CompetitivePricing || prodObj.competitivePricing) : null;

      // 1. カート価格（Buy Box）などの競争力のある価格を優先取得
      if (competitivePricing) {
        const competitivePrices = competitivePricing.CompetitivePrices || competitivePricing.competitivePrices;
        if (competitivePrices && competitivePrices.length > 0) {
          for (const price of competitivePrices) {
            const priceObj = price.Price || price.price;
            if (priceObj) {
              const amount = getPriceVal(priceObj);
              if (amount > 0) {
                currentPrice = amount;
                currentPoints = getPointsVal(priceObj);
                break; // 最初の有効な価格を採用
              }
            }
          }
        }

        // 出品者数（NumberOfOffers）を抽出する
        // CompetitivePricing → NumberOfOfferListings (または numberOfOfferListings) から新品のオファー数を取得
        const offerListings = competitivePricing.NumberOfOfferListings || competitivePricing.numberOfOfferListings;
        if (offerListings && offerListings.length > 0) {
          for (const listing of offerListings) {
            const condition = listing.condition || listing.Condition || "";
            if (condition.toLowerCase() === "new") {
              numberOfNewOffers = listing.Count || listing.count || 0;
              break;
            }
          }
          // 条件別のデータが無い場合は、最初のエントリの値を使用
          if (numberOfNewOffers === null && offerListings.length > 0) {
            numberOfNewOffers = offerListings[0].Count || offerListings[0].count || 0;
          }
        }
      }
      
      // 2. カート価格が取れない場合のフォールバックとして個別オファーの最安値を取得
      const offers = prodObj ? (prodObj.Offers || prodObj.offers) : null;
      if (currentPrice === null && offers && offers.length > 0) {
        for (const offer of offers) {
          const buyingPriceObj = offer.BuyingPrice || offer.buyingPrice;
          if (buyingPriceObj) {
            const price = getPriceVal(buyingPriceObj);
            if (price > 0 && (currentPrice === null || price < currentPrice)) {
              currentPrice = price;
              currentPoints = getPointsVal(buyingPriceObj);
            }
          }
        }
      }
    }

    // 3. カート価格も個別オファーも取得できなかった場合、Get Pricing API (LowestOffers) にフォールバック
    let rawFallbackData = null;
    if (currentPrice === null) {
      const fallbackResult = await getLowestPriceFallback(asin, accessToken);
      if (fallbackResult) {
        currentPrice = fallbackResult.lowestPrice;
        currentPoints = fallbackResult.lowestPoints || 0;
        rawFallbackData = fallbackResult.rawData || fallbackResult.error;
      }
    }

    // 4. それでも取れないとき（出品が少ない商品など）は、呼び出し側が Get Item Offers（getOfferBreakdown）の最安値を使う。
    //    Get Item Offers は呼べる回数が少ないので、ここでは呼ばない。

    return { currentPrice, currentPoints, currencyCode, numberOfNewOffers, rawData: data, rawFallbackData };
  } catch (err) {
    console.log("ResearchDeck: Product Pricing API エラー -", err.message);
    throw err;
  }
}

/**
 * 手数料の明細（FeeDetail）から、消費税込みの額を出す
 * TaxAmount が入っていれば、FinalFee がそれを含んでいるかを FeeAmount・FeePromotion との差で見分ける。
 * TaxAmount が無い・0 のとき、または見分けられないときは null（呼び出し側の従来の扱いに任せる）。
 *
 * @param {Object} feeDetail - FeeDetail
 * @returns {number|null}
 */
function feeWithTax(feeDetail) {
  const finalFee = getMoneyAmount(feeDetail.FinalFee || feeDetail.finalFee);
  const tax = getMoneyAmount(feeDetail.TaxAmount || feeDetail.taxAmount);
  if (!(tax > 0)) return null;
  const base = getMoneyAmount(feeDetail.FeeAmount || feeDetail.feeAmount) - getMoneyAmount(feeDetail.FeePromotion || feeDetail.feePromotion);
  if (Math.abs(finalFee - (base + tax)) < 1) return finalFee; // FinalFee が税込み
  if (Math.abs(finalFee - base) < 1) return finalFee + tax; // FinalFee が税抜き
  return null;
}

/**
 * Product Fees API: ASIN FBA手数料を見積もる
 *
 * @param {string} asin - Amazon商品識別コード
 * @param {number} price - 想定販売価格（円）
 * @param {string} accessToken - アクセストークン
 * @param {number} [points=0] - 付けるポイント。Amazon は、価格からポイントを引いた額で 1,000 円以下の FBA の料金を決めるので渡す
 * @returns {Promise<Object>} { referralFee, fbaFulfillmentFee, totalFees }
 */
async function getFeesEstimate(asin, price, accessToken, points = 0) {
  const priceToEstimateFees = {
    ListingPrice: {
      CurrencyCode: "JPY",
      Amount: price,
    },
  };
  if (points > 0) {
    priceToEstimateFees.Points = { PointsNumber: points };
  }
  try {
    const data = await spApiPost(
      `/products/fees/v0/items/${asin}/feesEstimate`,
      {
        FeesEstimateRequest: {
          MarketplaceId: MARKETPLACE_ID_JP,
          IsAmazonFulfilled: true, // FBA前提
          PriceToEstimateFees: priceToEstimateFees,
          Identifier: `rd-${asin}`, // リクエスト識別子
        },
      },
      accessToken
    );

    let referralFee = 0; // 販売手数料（カテゴリごとに8~15%）
    let fbaFulfillmentFee = 0; // FBA配送手数料
    let totalFees = 0;
    // 応答の TaxAmount から、消費税込みの額が分かったときだけ入れる（分からなければ null）
    let referralFeeTaxIncluded = null;
    let fbaFulfillmentFeeTaxIncluded = null;
    const feeDetailsForLog = [];

    const payload = data.payload;
    const feesEstimateResult = payload ? (payload.FeesEstimateResult || payload.feesEstimateResult) : null;
    // Amazon は、見積もれなかったときも HTTP 200 で返し、中の Status に ClientError・ServiceError を入れる。
    // そのまま進むと手数料が 0 円になり、利益が多く見えてしまうので、失敗として扱う（呼び出し側が概算と警告を出す）
    const feesStatus = feesEstimateResult ? (feesEstimateResult.Status || feesEstimateResult.status) : null;
    if (feesStatus && feesStatus !== "Success") {
      const feesFailure = feesEstimateResult.Error || feesEstimateResult.error || {};
      throw new Error(`手数料の見積もりに失敗しました（${feesStatus}: ${feesFailure.Code || feesFailure.code || "理由不明"}）`);
    }
    if (feesEstimateResult) {
      const feesEstimate = feesEstimateResult.FeesEstimate || feesEstimateResult.feesEstimate;
      const feeDetailList = feesEstimate ? (feesEstimate.FeeDetailList || feesEstimate.feeDetailList) : null;
      if (feeDetailList && feeDetailList.length > 0) {
        for (const feeDetail of feeDetailList) {
          const finalFee = feeDetail.FinalFee || feeDetail.finalFee;
          const amount = getMoneyAmount(finalFee);
          
          const feeType = feeDetail.FeeType || feeDetail.feeType;
          const taxIncluded = feeWithTax(feeDetail);
          feeDetailsForLog.push({
            feeType,
            feeAmount: getMoneyAmount(feeDetail.FeeAmount || feeDetail.feeAmount),
            feePromotion: getMoneyAmount(feeDetail.FeePromotion || feeDetail.feePromotion),
            taxAmount: getMoneyAmount(feeDetail.TaxAmount || feeDetail.taxAmount),
            finalFee: amount,
          });
          if (feeType === "ReferralFee" || feeType === "referralFee") {
            referralFee = amount;
            referralFeeTaxIncluded = taxIncluded;
          } else if (feeType === "FBAFees" || feeType === "fbaFees" || feeType === "FulfillmentFees" || feeType === "fulfillmentFees") {
            fbaFulfillmentFee = amount;
            fbaFulfillmentFeeTaxIncluded = taxIncluded;
          }
        }
        // 合計手数料
        const totalFeesEstimate = feesEstimate.TotalFeesEstimate || feesEstimate.totalFeesEstimate;
        if (totalFeesEstimate) {
          totalFees = getMoneyAmount(totalFeesEstimate) || (referralFee + fbaFulfillmentFee);
        } else {
          totalFees = referralFee + fbaFulfillmentFee;
        }
      }
    }

    if (!(referralFee > 0)) {
      throw new Error("手数料の見積もりに、販売手数料が入っていませんでした");
    }

    // 消費税の扱いを料金シミュレーターと比べて確かめられるように、内訳を出しておく
    console.log("ResearchDeck: 手数料の内訳（FeeAmount・FeePromotion・TaxAmount・FinalFee）", feeDetailsForLog);

    return { referralFee, fbaFulfillmentFee, totalFees, referralFeeTaxIncluded, fbaFulfillmentFeeTaxIncluded, feeDetails: feeDetailsForLog };
  } catch (err) {
    console.log("ResearchDeck: Product Fees API エラー -", err.message);
    throw err;
  }
}

/**
 * Listings Restrictions API: 出品制限の有無を確認する
 * 自分のアカウントでその商品を出品できるか判定
 *
 * @param {string} asin - Amazon商品識別コード
 * @param {string} sellerId - 出品者ID
 * @param {string} accessToken - アクセストークン
 * @returns {Promise<Object>} { canSell, requiresApproval, reasons, approvalLink }
 */
async function getListingsRestrictions(asin, sellerId, accessToken) {
  try {
    const data = await spApiGet(
      "/listings/2021-08-01/restrictions",
      {
        asin: asin,
        sellerId: sellerId,
        marketplaceIds: MARKETPLACE_ID_JP,
        conditionType: "new_new", // 新品での出品可否を確認
      },
      accessToken
    );

    // restrictions が空配列なら出品制限なし（出品可能）
    if (!data.restrictions || data.restrictions.length === 0) {
      return {
        canSell: true,
        requiresApproval: false,
        reasons: [],
        approvalLink: null,
      };
    }

    // 制限がある場合、詳細を解析
    const reasons = [];
    let requiresApproval = false;
    let canSell = true;
    let approvalLink = null;

    for (const restriction of data.restrictions) {
      // conditionType が一致する制限のみチェック
      if (restriction.reasons) {
        for (const reason of restriction.reasons) {
          reasons.push(reason.message || "出品制限あり");

          // 承認申請が可能な場合
          if (reason.links && reason.links.length > 0) {
            requiresApproval = true;
            // 申請用URL（resourceプロパティ）を取り出す
            const linkObj = reason.links[0];
            if (linkObj && linkObj.resource) {
              approvalLink = linkObj.resource;
            }
          }
        }
      }
    }

    // 制限がある時点で単純な出品はできない
    canSell = false;

    return {
      canSell,
      requiresApproval,
      reasons,
      approvalLink,
    };
  } catch (err) {
    console.log("ResearchDeck: Listings Restrictions API エラー -", err.message);
    throw err;
  }
}
