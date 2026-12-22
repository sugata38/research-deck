// ============================================================
// ResearchDeck - Service Worker（バックグラウンド処理）
// Content Scriptからのリクエストを受けて、
// SP-APIへの通信を実行し、結果を返却する
// ============================================================

// --- Service WorkerでモジュールをimportScript ---
// Manifest V3のService Workerではimportが使えないため、
// importScriptsで読み込む
importScripts("lib/sp-api-client.js", "lib/sales-estimator.js", "lib/keepa-client.js", "lib/optional-sites.js");

// ============================================================
// 追加対応サイト（optional_host_permissions + chrome.scripting）の同期
// 許可済みの追加サイトだけコンテンツスクリプトを動的登録し、
// 権限が取り消されたサイトは登録解除する。並行実行による競合を防ぐため直列化する。
// ============================================================
let optionalSitesSyncQueue = Promise.resolve();

function syncOptionalSiteScripts() {
  optionalSitesSyncQueue = optionalSitesSyncQueue
    .catch(() => {})
    .then(() => runSyncOptionalSiteScripts());
  return optionalSitesSyncQueue;
}

async function runSyncOptionalSiteScripts() {
  if (!chrome.scripting || !Array.isArray(OPTIONAL_SITES)) return [];

  let registered = [];
  try {
    registered = await chrome.scripting.getRegisteredContentScripts();
  } catch (err) {
    console.log("ResearchDeck: 動的スクリプト一覧の取得に失敗しました -", err?.message || err);
    return [];
  }
  const registeredMap = new Map(registered.map((item) => [item.id, item]));
  const knownIds = new Set(OPTIONAL_SITES.map((s) => s.scriptId));

  // レジストリから削除された旧 rd-site-* スクリプトがあれば掃除する
  const staleIds = registered
    .map((item) => item.id)
    .filter((id) => id.startsWith("rd-site-") && !knownIds.has(id));
  if (staleIds.length > 0) {
    try {
      await chrome.scripting.unregisterContentScripts({ ids: staleIds });
    } catch (err) {
      console.log("ResearchDeck: 旧動的スクリプトの解除に失敗しました -", err?.message || err);
    }
  }

  const statuses = [];
  for (const site of OPTIONAL_SITES) {
    let hasPermission = false;
    try {
      hasPermission = await chrome.permissions.contains({ origins: site.origins });
    } catch (err) {
      console.log(`ResearchDeck: ${site.id} の権限確認に失敗しました -`, err?.message || err);
    }

    const exists = registeredMap.has(site.scriptId);
    let registeredOk = exists;
    if (hasPermission) {
      const def = {
        id: site.scriptId,
        matches: site.matches,
        js: site.js,
        runAt: "document_idle",
        persistAcrossSessions: true,
      };
      try {
        if (exists) {
          await chrome.scripting.updateContentScripts([def]);
        } else {
          await chrome.scripting.registerContentScripts([def]);
        }
        registeredOk = true;
      } catch (err) {
        console.log(`ResearchDeck: ${site.id} のスクリプト登録に失敗しました -`, err?.message || err);
        registeredOk = exists;
      }
    } else if (exists) {
      try {
        await chrome.scripting.unregisterContentScripts({ ids: [site.scriptId] });
        registeredOk = false;
      } catch (err) {
        console.log(`ResearchDeck: ${site.id} のスクリプト解除に失敗しました -`, err?.message || err);
      }
    }

    statuses.push({
      id: site.id,
      hasPermission,
      enabled: hasPermission && registeredOk,
    });
  }

  return statuses;
}

// --- インストール・更新時の後片付けと追加サイトの復元 ---
// 公開版で削除したセルタナ連携の設定値が旧バージョンから残っている場合に削除する
// 旧版（利用者が自分の開発者キーを入れる方式）の値も消す。旧版のリフレッシュトークンは別のアプリのものなので、
// 新しい連携方式では使えない。その場合は連携し直してもらう。
chrome.runtime.onInstalled.addListener(async () => {
  chrome.storage.local.remove(["selltanaUrl", "selltanaApiKey"]);
  const legacy = await chrome.storage.local.get(["sp_client_id", "sp_client_secret"]);
  if (legacy.sp_client_id || legacy.sp_client_secret) {
    await chrome.storage.local.remove([
      "sp_client_id",
      "sp_client_secret",
      "sp_refresh_token",
      "sp_seller_id",
      "sp_access_token",
      "sp_token_expires_at",
    ]);
  }
  await syncOptionalSiteScripts();
});

// ブラウザ起動時や Chrome 設定画面から権限が変わったときも動的スクリプトを同期する
chrome.runtime.onStartup.addListener(() => {
  syncOptionalSiteScripts();
});
if (chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener(() => {
    syncOptionalSiteScripts();
  });
}
if (chrome.permissions?.onRemoved) {
  chrome.permissions.onRemoved.addListener(() => {
    syncOptionalSiteScripts();
  });
}

// ============================================================
// メッセージリスナー
// Content Scriptからのリクエストを受信して処理する
// ============================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // ここで受けるのは、この拡張機能のページ（サイドパネル・設定画面）からの依頼だけ。
  // 商品ページで動く content.js からの依頼は受けない（content.js は RD_PAGE_READY を送るだけで、
  // Amazon への問い合わせや連携の操作を頼むことはない）。万一ページ側から頼まれても動かないようにしておく。
  // 設定画面はふつうのタブで開くため sender.tab があるので、送り元のページの URL（chrome-extension://この拡張機能/）で見分ける
  const fromExtensionPage = typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""));
  if (sender.id !== chrome.runtime.id || !fromExtensionPage) return;

  // 非同期処理をラップして、return true でチャネルを維持
  if (message.type === "FETCH_AMAZON_DATA") {
    handleFetchAmazonData(message.janCode, message.asin)
      .then((result) => sendResponse(result))
      .catch((err) => {
        console.error("ResearchDeck: Amazon データ取得失敗 -", err);
        sendResponse({
          success: false,
          error: err.message,
        });
      });
    return true; // 非同期レスポンスのためチャネルを開いたままにする
  }

  // SP-API接続テストのリクエスト（Options Pageから）
  if (message.type === "TEST_SP_API_CONNECTION") {
    handleTestConnection()
      .then((result) => sendResponse(result))
      .catch((err) => {
        sendResponse({
          success: false,
          error: err.message,
        });
      });
    return true;
  }

  // Amazon と連携する（設定画面から）
  if (message.type === "CONNECT_AMAZON") {
    connectAmazon(message.inviteCode)
      .then((result) => sendResponse({ success: true, sellerId: result.sellerId }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // 連携を解除する（設定画面から）
  if (message.type === "DISCONNECT_AMAZON") {
    disconnectAmazon()
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Amazon価格を手で変えたときに、その価格とポイントで手数料を見積もり直す（サイドパネルから）
  if (message.type === "ESTIMATE_FEES") {
    handleEstimateFees(message.asin, message.price, message.points)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // 連携の状態（設定画面の表示用）
  if (message.type === "GET_CONNECTION_STATUS") {
    chrome.storage.local
      .get(["sp_seller_id", "sp_refresh_token", "sp_connected_at", "rd_invite_code"])
      .then((data) => sendResponse({
        // getCredentials() と同じ条件（出品者IDとリフレッシュトークンの両方がある）
        connected: Boolean(data.sp_seller_id && data.sp_refresh_token),
        inviteCode: data.rd_invite_code || "",
        sellerId: data.sp_seller_id || null,
        connectedAt: data.sp_connected_at || null,
      }))
      .catch(() => sendResponse({ connected: false }));
    return true;
  }

  // Keepa API 連携の状態（設定画面の表示用。API キー本体は返さない）
  if (message.type === "GET_KEEPA_STATUS") {
    getKeepaConfig()
      .then((config) => sendResponse({
        configured: config.configured,
        hasPermission: config.hasPermission,
        enabled: config.enabled,
        includeBuyBox: config.includeBuyBox,
        tokensLeft: config.tokensLeft,
        tokensUpdatedAt: config.tokensUpdatedAt,
      }))
      .catch(() => sendResponse({ configured: false, hasPermission: false, enabled: false, includeBuyBox: false }));
    return true;
  }

  // Keepa API キーの検証と保存（設定画面から）
  if (message.type === "SAVE_KEEPA_KEY") {
    saveKeepaApiKey(message.apiKey)
      .then((info) => sendResponse({ success: true, tokensLeft: info.tokensLeft, refillRate: info.refillRate }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Keepa API の接続と残りトークン数の確認（設定画面から）
  if (message.type === "TEST_KEEPA_CONNECTION") {
    testKeepaConnection()
      .then((info) => sendResponse({ success: true, tokensLeft: info.tokensLeft, refillRate: info.refillRate }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Keepa API 連携の解除（設定画面から）
  if (message.type === "DISCONNECT_KEEPA") {
    disconnectKeepa()
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // 追加対応サイトの状態取得・動的スクリプト同期（設定画面から）
  if (message.type === "GET_OPTIONAL_SITES_STATUS" || message.type === "SYNC_OPTIONAL_SITES") {
    syncOptionalSiteScripts()
      .then((sites) => sendResponse({ success: true, sites }))
      .catch((err) => sendResponse({ success: false, error: err.message, sites: [] }));
    return true;
  }

});

// ============================================================
// Amazonデータ取得の統合処理
// JANコードまたはASINを受け取り、各SP-APIを順次呼び出して結果をまとめる
// ============================================================
async function handleFetchAmazonData(janCode, asin = null) {
  // --- 1. 認証情報の取得 ---
  const credentials = await getCredentials();
  if (!credentials) {
    return {
      success: false,
      error: "SP-API_NOT_CONFIGURED",
    };
  }

  // --- 2. アクセストークンの取得（キャッシュ or 新規） ---
  let accessToken;
  try {
    accessToken = await fetchAccessToken(credentials);
  } catch (err) {
    return {
      success: false,
      error: (err.message === "SP-API_REAUTH_REQUIRED" || err.message === "SP-API_INVITE_INVALID") ? err.message : `認証エラー: ${err.message}`,
    };
  }

  // --- 3. Catalog Items API: カタログ情報の取得 ---
  let catalogData;
  try {
    if (asin) {
      catalogData = await getCatalogItemByAsin(asin, accessToken);
    } else {
      catalogData = await searchCatalogByJan(janCode, accessToken);
    }
  } catch (err) {
    return {
      success: false,
      error: `カタログ検索エラー: ${err.message}`,
    };
  }

  if (!catalogData) {
    return {
      success: false,
      error: "PRODUCT_NOT_FOUND",
    };
  }

  console.log("ResearchDeck: ASIN特定 →", catalogData.asin);

  // --- 4〜6. 価格・出品の内訳・出品可否・同じ JAN の別の ASIN・Keepa（任意）を並行取得 ---
  // それぞれ独立したAPI呼び出しなので、Promise.allSettledで並行実行
  const { rd_price_mode: priceMode = "cart" } = await chrome.storage.local.get("rd_price_mode");
  const [pricingResult, offersResult, restrictionsResult, sameJanResult, keepaResult] = await Promise.allSettled([
    // 4. Product Pricing API: カート価格
    getProductPricing(catalogData.asin, accessToken),
    // 4b. Get Item Offers: Amazon 直販・FBA・FBM の最安値
    getOfferBreakdown(catalogData.asin, accessToken),
    // 5. Listings Restrictions API: 出品可否
    getListingsRestrictions(catalogData.asin, credentials.sellerId, accessToken),
    // 6. 同じ JAN の別の ASIN（JAN から探したときは、検索の結果にもう入っている）
    catalogData.sameJanItems
      ? Promise.resolve(catalogData.sameJanItems)
      : (catalogData.janCode ? findItemsByJan(catalogData.janCode, accessToken) : Promise.resolve([])),
    // 6b. Keepa API（任意連携が有効なときだけ実行。未設定時は null）
    fetchKeepaProduct(catalogData.asin),
  ]);

  // --- 価格の取得結果を処理 ---
  let amazonPrice = null;
  let amazonPoints = 0; // Amazon価格に使った出品に付いているポイント
  let numberOfNewOffers = null; // 新品の出品者数（ライバル数）
  let pricingError = null; // エラーメッセージ保持用
  let rawPricingData = null; // デバッグ用生データ
  if (pricingResult.status === "fulfilled" && pricingResult.value) {
    amazonPrice = pricingResult.value.currentPrice;
    amazonPoints = pricingResult.value.currentPoints || 0;
    numberOfNewOffers = pricingResult.value.numberOfNewOffers;
    rawPricingData = {
      competitivePricing: pricingResult.value.rawData,
      getPricingFallback: pricingResult.value.rawFallbackData
    };
    if (amazonPrice === null) {
      pricingError = "APIからの応答に有効な現在価格（カート価格または最安値出品価格）が見つかりませんでした。";
    }
    console.log("ResearchDeck: Amazon価格の取得に成功しました。価格:", amazonPrice);
  } else if (pricingResult.status === "rejected") {
    pricingError = pricingResult.reason.message || String(pricingResult.reason);
    // 価格が無い商品や API の一時的な失敗は仕様どおりのことなので、拡張機能の管理画面が赤くならない console.log で残す
    console.log("ResearchDeck: Amazon価格の取得に失敗しました。原因:", pricingError);
  }

  // --- 出品の内訳（Amazon 直販・FBA・FBM）と、設定に合わせた価格の選び方 ---
  let offerBreakdown = null;
  if (offersResult.status === "fulfilled") {
    offerBreakdown = offersResult.value;
  } else {
    console.log("ResearchDeck: 出品の内訳（Get Item Offers）を取得できませんでした。", offersResult.reason?.message || offersResult.reason);
  }
  const cartPrice = amazonPrice;
  // カート価格の応答にポイントが無くても、Get Item Offers のカートと同じ価格なら、そちらのポイントを使う
  if (cartPrice !== null && amazonPoints === 0 && offerBreakdown && offerBreakdown.buyBox
      && offerBreakdown.buyBox.price === cartPrice) {
    amazonPoints = offerBreakdown.buyBox.points || 0;
  }
  let priceSource = cartPrice !== null ? "カート価格" : null;
  const selected = selectPriceByMode(priceMode, offerBreakdown);
  if (selected.price !== null) {
    amazonPrice = selected.price;
    amazonPoints = selected.points || 0;
    priceSource = selected.source;
  } else if (amazonPrice === null && offerBreakdown && offerBreakdown.lowestAll !== null) {
    // カート価格も最安値リストも無いときの最後の手段（以前の Get Item Offers へのフォールバックと同じ役目）
    amazonPrice = offerBreakdown.lowestAll;
    amazonPoints = offerBreakdown.lowestAllPoints || 0;
    priceSource = "出品の最安値";
  }
  if (!(amazonPrice > 0)) amazonPoints = 0;
  if (amazonPrice !== null) {
    pricingError = null;
  }
  // 選んだ出し方の価格が無く、カート価格で代わりにしたとき
  const priceFallbackNote = (priceMode !== "cart" && selected.price === null && amazonPrice !== null)
    ? "設定で選んだ出し方の価格が見つからなかったため、代わりの価格を使っています。"
    : null;

  const sameJanItems = sameJanResult.status === "fulfilled"
    ? (sameJanResult.value || []).filter((item) => item.asin && item.asin !== catalogData.asin)
    : [];

  // --- 7. 月間保管手数料の計算 ---
  const storageFeeResult = calculateMonthlyStorageFee(
    catalogData.dimensions,
    catalogData.categoryName
  );
  const monthlyStorageFee = storageFeeResult.fee;
  const monthlyStorageFeeDetails = storageFeeResult.details;

  // --- 手数料の取得（価格が判明した後に正確な計算） ---
  // 取得に失敗したときは、販売手数料を価格の15%（税抜）の概算にし、FBA配送手数料は不明（0）として警告を出す。
  // 手数料0円のまま粗利益を出すと、利益が多めに見えてしまうため。
  const ESTIMATED_REFERRAL_RATE = 0.15;
  let feesData = { referralFee: 0, fbaFulfillmentFee: 0, totalFees: 0 };
  let feesError = null;
  if (amazonPrice && amazonPrice > 0) {
    try {
      feesData = await getFeesEstimate(catalogData.asin, amazonPrice, accessToken, amazonPoints);
    } catch (err) {
      console.log("ResearchDeck: 手数料取得に失敗。販売手数料15%の概算を使用します。", err.message);
      feesData = {
        referralFee: Math.round(amazonPrice * ESTIMATED_REFERRAL_RATE),
        fbaFulfillmentFee: 0,
        totalFees: 0,
      };
      feesError = "手数料を取得できなかったため、販売手数料は価格の15%の概算です。FBA配送手数料は含まれていないので、実際の利益はこれより少なくなります。";
    }
    // 販売手数料だけが返ってきたとき（FBA配送手数料が 0 円のまま、利益が多く見えるのを防ぐ）
    if (!feesError && !(feesData.fbaFulfillmentFee > 0)) feesError = FBA_FEE_MISSING_NOTE;
  }

  // --- 手数料の計算（消費税 10% を足して、税込みにする。taxedFees を参照） ---
  const { referralFee: referralFeeTaxed, fbaFulfillmentFee } = taxedFees(feesData); // FBA配送手数料も税込
  const monthlyStorageFeeVal = monthlyStorageFee; // 月間保管手数料（すでに税込）

  // 各手数料を合計したFBA手数料合計
  const totalFeesTaxed = referralFeeTaxed + fbaFulfillmentFee + monthlyStorageFeeVal;

  // --- ポイント（出品者負担） ---
  // Amazon価格に使った出品と同じだけポイントを付けて売ると、売れたときに「Amazonポイントの費用」として入金から引かれる
  // （取引明細で確かめた: 15,800 円の注文で −158 円）。ポイントは消費税がかからないので、そのまま引く。
  // 販売手数料と FBA配送手数料は、ポイントを渡して聞いた Amazon の見積もりのまま使う。
  // ポイントを渡すと、Amazon は価格からポイントを引いた額をもとに販売手数料を出す
  // （2026-12 に B0D53P8QL4 で確かめた: 8,370 円・2,511pt で、税抜き 870 円が 609 円になった。率は同じ）。
  const pointsCost = amazonPoints;

  // --- 出品可否の取得結果を処理 ---
  let listingsData = { canSell: null, requiresApproval: false, reasons: [], approvalLink: null };
  if (restrictionsResult.status === "fulfilled" && restrictionsResult.value) {
    listingsData = restrictionsResult.value;
  } else if (restrictionsResult.status === "rejected") {
    console.log("ResearchDeck: 出品制限情報の取得に失敗しました。原因:", restrictionsResult.reason);
  }

  // --- 8. 月間販売数の推定（第1段階: 実測係数 ＋ 第2段階: Keepa 任意連携） ---
  const standardEstimate = estimateMonthlySales(
    catalogData.salesRank,
    catalogData.categoryName,
    {
      websiteDisplayGroup: catalogData.websiteDisplayGroup,
      salesRankType: catalogData.salesRankType,
    }
  );
  const keepaData = keepaResult.status === "fulfilled" ? keepaResult.value : null;
  const salesEstimate = estimateMonthlySalesWithKeepa(keepaData, catalogData, standardEstimate);

  // --- 全データをまとめて返却 ---
  return {
    success: true,
    data: {
      // 商品情報
      asin: catalogData.asin,
      title: catalogData.title,
      categoryName: catalogData.categoryName,
      websiteDisplayGroup: catalogData.websiteDisplayGroup || "",
      janCode: catalogData.janCode || null,

      // 価格・手数料
      amazonPrice,
      priceSource, // どの価格を使ったか（カート価格・Amazon直販・FBA最安値・FBM最安値など）
      priceMode,
      priceFallbackNote,
      cartPrice,
      amazonDirectPrice: offerBreakdown ? offerBreakdown.amazonDirect : null,
      fbaLowestPrice: offerBreakdown ? offerBreakdown.fbaLowest : null,
      fbmLowestPrice: offerBreakdown ? offerBreakdown.fbmLowest : null,
      amazonDirectPoints: offerBreakdown ? offerBreakdown.amazonDirectPoints : 0,
      fbaLowestPoints: offerBreakdown ? offerBreakdown.fbaLowestPoints : 0,
      fbmLowestPoints: offerBreakdown ? offerBreakdown.fbmLowestPoints : 0,
      amazonPoints: pointsCost, // Amazon価格に使った出品に付いているポイント（出品者負担として利益から引く）
      payout: amazonPrice > 0 ? amazonPrice - totalFeesTaxed - pointsCost : null, // 入金額（販売価格 - 手数料合計 - ポイント）
      sameJanItems, // 同じ JAN の別の ASIN
      referralFee: referralFeeTaxed,
      referralFeeRate: amazonPrice > 0 ? (feesData.referralFee / amazonPrice) : ESTIMATED_REFERRAL_RATE,
      fbaFulfillmentFee: fbaFulfillmentFee,
      monthlyStorageFee: monthlyStorageFeeVal, // 月間保管手数料（個別の値、税込）
      monthlyStorageFeeDetails, // 保管手数料の計算内訳
      totalFees: totalFeesTaxed, // 保管手数料加算後の手数料合計（税込）
      pricingError, // エラー内容をフロントへ伝播する
      feesError, // 手数料を取得できず概算にしたときの警告
      rawPricingData, // デバッグ用生データをフロントへ伝播する

      // 出品可否
      canSell: listingsData.canSell,
      requiresApproval: listingsData.requiresApproval,
      restrictionReasons: listingsData.reasons,
      approvalLink: listingsData.approvalLink, // 申請用リンク

      // 出品者数（ライバル数）
      numberOfNewOffers,

      // ランキング・販売推定
      salesRank: catalogData.salesRank,
      salesRankType: catalogData.salesRankType || null,
      salesRankCategory: catalogData.salesRankCategory || "",
      estimatedMonthlySales: salesEstimate.estimatedMonthlySales,
      salesEstimateConfidence: salesEstimate.confidence,
      salesEstimateCategoryUsed: salesEstimate.categoryUsed,
      salesEstimateDefaultCategory: salesEstimate.isDefaultCategory === true,
      salesEstimateSource: salesEstimate.source || null,
      salesEstimateIsLowerBound: salesEstimate.isLowerBound === true,
      salesEstimateExcludedReason: salesEstimate.excludedReason || null,
      salesEstimateStandard: salesEstimate.standardEstimateValue ?? standardEstimate.estimatedMonthlySales,
      keepaFallbackReason: salesEstimate.keepaFallbackReason || null,
      keepaStats: salesEstimate.keepaStats || null,
      hasVariations: catalogData.hasVariations,
    },
  };
}


const FBA_FEE_MISSING_NOTE = "FBA配送手数料を取得できませんでした。含まれていないので、実際の利益はこれより少なくなります。";

/**
 * getFeesEstimate の結果から、販売手数料と FBA配送手数料の税込みの額を出す
 * SP-API の応答は TaxAmount が 0 で返ってくるので、FinalFee が税込みかどうかは手数料ごとに違う。
 * - 販売手数料: FinalFee は税抜き（価格 × 料率）。取引明細では「基準額 + 税」に分かれる
 *   （LEGO の注文で 1,627 + 163）。そこで 1.1 を掛けて税込みにする。
 * - FBA配送手数料: FinalFee はすでに税込み。取引明細の出荷作業手数料「614 + 税 61 = 675」の合計が、
 *   同じ大きさの商品の FinalFee（675）と同じだった。そのまま使う。
 *   2.0.3〜3.0.1 はここにも 1.1 を掛けていて、1 割多く出ていた（B-LAB の報告で見つかった、2026-12-19）。
 * 応答の TaxAmount から税込みの額が分かったときは、そちらを使う（getFeesEstimate の feeWithTax）。
 */
function taxedFees(feesData) {
  const TAX_RATE = 1.10;
  return {
    referralFee: Math.round(feesData.referralFeeTaxIncluded ?? (feesData.referralFee * TAX_RATE)),
    fbaFulfillmentFee: Math.round(feesData.fbaFulfillmentFeeTaxIncluded ?? feesData.fbaFulfillmentFee),
  };
}

/**
 * Amazon価格を手で変えたときの手数料の見積もり（サイドパネルの ESTIMATE_FEES）
 * 取得したときと同じく、ポイントも渡して Amazon に聞く（販売手数料は価格からポイントを引いた額をもとに出る）。
 * 返す額は税込み。月間保管手数料は価格で変わらないので、サイドパネルが取得したときの額を使う。
 */
async function handleEstimateFees(asin, price, points) {
  if (typeof asin !== "string" || !/^[A-Z0-9]{10}$/i.test(asin)
      || !Number.isInteger(price) || price <= 0 || price > 10000000
      || !Number.isInteger(points) || points < 0 || points > price) {
    return { success: false, error: "INVALID_INPUT" };
  }
  const credentials = await getCredentials();
  if (!credentials) return { success: false, error: "SP-API_NOT_CONFIGURED" };
  const accessToken = await fetchAccessToken(credentials);
  const feesData = await getFeesEstimate(asin, price, accessToken, points);
  const taxed = taxedFees(feesData);
  return {
    success: true,
    referralFee: taxed.referralFee,
    fbaFulfillmentFee: taxed.fbaFulfillmentFee,
    referralFeeRate: feesData.referralFee / price,
    feesError: feesData.fbaFulfillmentFee > 0 ? null : FBA_FEE_MISSING_NOTE,
  };
}

/**
 * 商品寸法（dimensions）とカテゴリ名から、FBAの月間保管手数料を計算する
 * @param {Array} dimensions - SP-APIから取得したdimensions配列
 * @param {string} categoryName - カテゴリ名（アパレル判定に使用）
 * @returns {number} 1ヶ月分の月間保管手数料（円、端数四捨五入）。計算不可時は0
 */
function calculateMonthlyStorageFee(dimensions, categoryName) {
  if (!dimensions || !Array.isArray(dimensions) || dimensions.length === 0) {
    return { fee: 0, details: null };
  }

  // 日本マーケットプレイスの寸法データを取得
  const MARKETPLACE_ID_JP = "A1VC38T7YXB528";
  const jpDimensions = dimensions.find((d) => d.marketplaceId === MARKETPLACE_ID_JP) || dimensions[0];
  if (!jpDimensions) return { fee: 0, details: null };

  // 梱包サイズ（package）を優先し、無ければ商品サイズ（item）を使用
  const sizeObj = jpDimensions.package || jpDimensions.item;
  if (!sizeObj) return { fee: 0, details: null };

  const heightObj = sizeObj.height;
  const lengthObj = sizeObj.length;
  const widthObj = sizeObj.width;
  const weightObj = sizeObj.weight; // 重量データも取得
  if (!heightObj || !lengthObj || !widthObj) return { fee: 0, details: null };

  // 単位をセンチメートルに統一するヘルパー
  const convertToCm = (dim) => {
    if (!dim || dim.value === undefined) return 0;
    const val = parseFloat(dim.value) || 0;
    const unit = (dim.unit || "").toLowerCase();
    if (unit === "inches" || unit === "inch") {
      return val * 2.54;
    } else if (unit === "millimeters" || unit === "mm") {
      return val / 10;
    }
    return val; // デフォルトは centimeters
  };

  // 重量をkgに統一するヘルパー
  const convertToKg = (weight) => {
    if (!weight || weight.value === undefined) return 0;
    const val = parseFloat(weight.value) || 0;
    const unit = (weight.unit || "").toLowerCase();
    if (unit === "pounds" || unit === "lb" || unit === "lbs") {
      return val * 0.453592;
    } else if (unit === "ounces" || unit === "oz") {
      return val * 0.0283495;
    } else if (unit === "grams" || unit === "g") {
      return val / 1000;
    }
    return val; // デフォルトは kg
  };

  const h = convertToCm(heightObj);
  const l = convertToCm(lengthObj);
  const w = convertToCm(widthObj);
  const weight = convertToKg(weightObj);

  if (h <= 0 || l <= 0 || w <= 0) return { fee: 0, details: null };

  // 三辺を降順ソートして「最長辺」「中間辺」「最短辺」に分ける
  const sides = [h, l, w].sort((a, b) => b - a);
  const longestSide = sides[0];  // 最長辺
  const medianSide = sides[1];   // 中間辺
  const shortestSide = sides[2];  // 最短辺

  // FBAサイズ区分の判定 (小型/標準 vs 大型/特大型)
  // 標準サイズの要件：最長辺 45cm以下、中間辺 35cm以下、最短辺 20cm以下、かつ重量 9kg以下
  const isStandardSize = longestSide <= 45 && medianSide <= 35 && shortestSide <= 20 && weight <= 9;

  // 体積を立方センチメートル(cm3)で計算
  const volume = h * l * w;

  // 現在の月（1〜12）
  const currentMonth = new Date().getMonth() + 1;
  const isQ4 = currentMonth >= 10 && currentMonth <= 12; // 10〜12月は繁忙期レート

  // アパレル判定（服、靴、バッグなど）
  const isApparel = categoryName && (
    categoryName.includes("服") ||
    categoryName.includes("靴") ||
    categoryName.includes("シューズ") ||
    categoryName.includes("バッグ") ||
    categoryName.includes("Clothing") ||
    categoryName.includes("Shoes") ||
    categoryName.includes("Bags")
  );

  // 10cm x 10cm x 10cm (1,000 cm3) あたりの保管手数料基準額（日本・2026年最新体系）
  let baseRate = 0;
  if (isApparel) {
    baseRate = isQ4 ? 5.50 : 3.10;
  } else {
    if (isStandardSize) {
      baseRate = isQ4 ? 10.087 : 5.676;
    } else {
      // 大型/特大型サイズ
      baseRate = isQ4 ? 6.984 : 3.278;
    }
  }

  // 月間保管手数料 = 基準額 × (体積 / 1000)
  const fee = baseRate * (volume / 1000);
  
  return {
    fee: Math.round(fee),
    details: {
      longestSide: Math.round(longestSide * 10) / 10,
      medianSide: Math.round(medianSide * 10) / 10,
      shortestSide: Math.round(shortestSide * 10) / 10,
      weight: Math.round(weight * 100) / 100,
      volume: Math.round(volume),
      isStandardSize,
      isApparel,
      baseRate,
      isQ4
    }
  };
}

// ============================================================
// 接続テスト
// Options Pageから呼ばれ、SP-APIの疎通確認を行う
// ============================================================

/**
 * SP-API接続テスト
 * アクセストークンの取得を試みて、成功すれば接続OK
 *
 * @returns {Promise<Object>} { success, message }
 */
async function handleTestConnection() {
  const credentials = await getCredentials();
  if (!credentials) {
    return {
      success: false,
      error: "Amazonと連携していません。「Amazonと連携する」を押してください。",
    };
  }

  try {
    // 保存済みのトークンを使わず、中継サーバー経由で取り直して、連携が今も有効かを確かめる
    const accessToken = await fetchAccessToken(credentials, { forceRefresh: true });

    if (accessToken) {
      return {
        success: true,
        message: "Amazonとの接続を確認しました。",
      };
    } else {
      return {
        success: false,
        error: "トークンの取得に失敗しました。",
      };
    }
  } catch (err) {
    return {
      success: false,
      error: err.message === "SP-API_REAUTH_REQUIRED"
        ? "Amazonとの連携が切れています。もう一度「Amazonと連携する」を押してください。"
        : err.message === "SP-API_INVITE_INVALID"
        ? "招待コードが無効になっています。新しい招待コードを入れて「連携し直す」を押してください。"
        : `接続テスト失敗: ${err.message}`,
    };
  }
}

// ============================================================
// アイコンクリック時の動作
// 拡張機能のアイコンをクリックしたら、サイドパネル（計算結果の表示）を開く。
// 設定画面は、サイドパネルの歯車から開く
// ============================================================

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("ResearchDeck: サイドパネルの設定に失敗しました -", err));
