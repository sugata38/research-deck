// ============================================================
// ResearchDeck - 月間販売数推定ロジック
// BSR（ベストセラーランキング）・Amazon 内部カテゴリID（websiteDisplayGroup）・
// Keepa 統計データから、月間の販売個数の目安を算出する計算モジュール
// ============================================================

/**
 * 安全マージン（悲観的バッファ）
 * 実測データの幾何平均（倍率のずれを均等に扱う中央値）に対して 15% 控えめに寄せ、
 * 不良在庫リスクを抑えつつ Amazon 公式の購入数下限とも整合しやすい値にする
 */
const SAFETY_BUFFER = 0.85;

/**
 * Amazon.co.jp の大分類カテゴリID（websiteDisplayGroup）ごとの推定係数テーブル
 *
 * 推定式: 月間販売数 ≈ coefficient × BSR^(-exponent) × SAFETY_BUFFER
 *
 * 2026-12 に Keepa API（Amazon.co.jp 実測サンプル 214 件・全 22 有効カテゴリ＋下位帯 6 カテゴリ）で
 * キャリブレーションした幾何平均ベース係数。
 * - ドラッグストア: 上位帯（122〜3,146位）と中下位帯（11,342〜47,053位）を統合して算出（R²=0.979）
 * - ホビー・ゲーム・ミュージック・DVD: サンプルが 50+ に密集し傾きが浅く出たため、
 *   同規模カテゴリの傾き（e=0.80〜0.82）で拘束し、下位帯での過大推定を防止
 */
const DISPLAY_GROUP_COEFFICIENTS = {
  // --- 大規模カテゴリ ---
  kitchen_display_on_website: { coefficient: 25129000, exponent: 1.199, label: "ホーム＆キッチン" },
  health_and_beauty_display_on_website: { coefficient: 16492000, exponent: 1.166, label: "ドラッグストア" },
  beauty_display_on_website: { coefficient: 16628000, exponent: 1.175, label: "ビューティー" },
  grocery_display_on_website: { coefficient: 6162000, exponent: 1.074, label: "食品・飲料・お酒" },
  ce_display_on_website: { coefficient: 3186000, exponent: 1.072, label: "家電＆カメラ" },
  fashion_display_on_website: { coefficient: 641000, exponent: 0.855, label: "ファッション" },

  // --- 中規模カテゴリ ---
  office_product_display_on_website: { coefficient: 438000, exponent: 0.869, label: "文房具・オフィス用品" },
  home_improvement_display_on_website: { coefficient: 1031000, exponent: 0.995, label: "DIY・工具・ガーデン" },
  pc_display_on_website: { coefficient: 1071000, exponent: 1.005, label: "パソコン・周辺機器" },
  book_display_on_website: { coefficient: 260000, exponent: 0.805, label: "本" },
  pet_products_display_on_website: { coefficient: 681000, exponent: 0.947, label: "ペット用品" },
  toy_display_on_website: { coefficient: 247000, exponent: 0.827, label: "おもちゃ" },
  sports_display_on_website: { coefficient: 99000, exponent: 0.730, label: "スポーツ＆アウトドア" },
  hobby_display_on_website: { coefficient: 157000, exponent: 0.800, label: "ホビー" },
  automotive_display_on_website: { coefficient: 93000, exponent: 0.742, label: "車＆バイク" },
  biss_basic_display_on_website: { coefficient: 196000, exponent: 0.864, label: "産業・研究開発用品" },
  baby_product_display_on_website: { coefficient: 235000, exponent: 0.978, label: "ベビー＆マタニティ" },

  // --- 小規模カテゴリ ---
  video_games_display_on_website: { coefficient: 41200, exponent: 0.820, label: "ゲーム" },
  musical_instruments_display_on_website: { coefficient: 33300, exponent: 0.813, label: "楽器・音響機器" },
  music_display_on_website: { coefficient: 31200, exponent: 0.820, label: "ミュージック" },
  dvd_display_on_website: { coefficient: 29600, exponent: 0.820, label: "DVD" },
  major_appliances_display_on_website: { coefficient: 41000, exponent: 0.957, label: "大型家電" },

  // --- 旧区分・実測対象外カテゴリ（過大推定を避ける控えめ係数） ---
  apparel_display_on_website: { coefficient: 641000, exponent: 0.855, label: "服＆ファッション小物" },
  shoes_display_on_website: { coefficient: 160000, exponent: 0.850, label: "シューズ＆バッグ" },
  watch_display_on_website: { coefficient: 35000, exponent: 0.820, label: "腕時計" },
  jewelry_display_on_website: { coefficient: 30000, exponent: 0.820, label: "ジュエリー" },
  english_book_display_on_website: { coefficient: 31200, exponent: 0.820, label: "洋書" },
  software_display_on_website: { coefficient: 35000, exponent: 0.920, label: "PCソフト" },
};

/**
 * Keepa のルートカテゴリ ID（Amazon.co.jp browseNodeId）から websiteDisplayGroup への対応表
 * SP-API 側で websiteDisplayGroup が取れなかった場合の補完に使う
 */
const KEEPA_ROOT_CATEGORY_TO_DISPLAY_GROUP = {
  3828871: "kitchen_display_on_website",
  160384011: "health_and_beauty_display_on_website",
  52374051: "beauty_display_on_website",
  57239051: "grocery_display_on_website",
  3210981: "ce_display_on_website",
  2229202051: "fashion_display_on_website",
  86731051: "office_product_display_on_website",
  2016929051: "home_improvement_display_on_website",
  2127209051: "pc_display_on_website",
  465392: "book_display_on_website",
  2127212051: "pet_products_display_on_website",
  13299531: "toy_display_on_website",
  14304371: "sports_display_on_website",
  2277721051: "hobby_display_on_website",
  2017304051: "automotive_display_on_website",
  3445393051: "biss_basic_display_on_website",
  344845011: "baby_product_display_on_website",
  637394: "video_games_display_on_website",
  2123629051: "musical_instruments_display_on_website",
  561956: "music_display_on_website",
  561958: "dvd_display_on_website",
  2277724051: "major_appliances_display_on_website",
  52033011: "english_book_display_on_website",
  637392: "software_display_on_website",
};

/**
 * カテゴリ名（日本語・英語・旧称）から websiteDisplayGroup へのフォールバック対応表
 * websiteDisplayGroup が取れない場合に、正規化したカテゴリ名で完全一致照合する
 */
const CATEGORY_NAME_TO_DISPLAY_GROUP = {
  "ホーム＆キッチン": "kitchen_display_on_website",
  "Home & Kitchen": "kitchen_display_on_website",
  "Kitchen": "kitchen_display_on_website",

  "ドラッグストア": "health_and_beauty_display_on_website",
  "ヘルス&ビューティー": "health_and_beauty_display_on_website",
  "Health & Beauty": "health_and_beauty_display_on_website",
  "Health & Personal Care": "health_and_beauty_display_on_website",

  "ビューティー": "beauty_display_on_website",
  "Beauty": "beauty_display_on_website",

  "食品・飲料・お酒": "grocery_display_on_website",
  "Grocery": "grocery_display_on_website",
  "Grocery & Gourmet Food": "grocery_display_on_website",

  "家電&カメラ": "ce_display_on_website",
  "Electronics": "ce_display_on_website",

  "パソコン・周辺機器": "pc_display_on_website",
  "Computers": "pc_display_on_website",

  "スポーツ&アウトドア": "sports_display_on_website",
  "Sports & Outdoors": "sports_display_on_website",

  "おもちゃ": "toy_display_on_website",
  "Toys & Games": "toy_display_on_website",
  "Toys": "toy_display_on_website",

  "ホビー": "hobby_display_on_website",
  "Hobby": "hobby_display_on_website",

  "ペット用品": "pet_products_display_on_website",
  "Pet Supplies": "pet_products_display_on_website",
  "Pet Products": "pet_products_display_on_website",

  "DIY・工具・ガーデン": "home_improvement_display_on_website",
  "Tools & Home Improvement": "home_improvement_display_on_website",

  "ベビー&マタニティ": "baby_product_display_on_website",
  "Baby": "baby_product_display_on_website",
  "Baby Products": "baby_product_display_on_website",

  "車&バイク": "automotive_display_on_website",
  "Automotive": "automotive_display_on_website",
  "Car & Bike Products": "automotive_display_on_website",

  "文房具・オフィス用品": "office_product_display_on_website",
  "Office Products": "office_product_display_on_website",
  "Stationery & Office Products": "office_product_display_on_website",

  "本": "book_display_on_website",
  "Books": "book_display_on_website",

  "洋書": "english_book_display_on_website",
  "Foreign Language Books": "english_book_display_on_website",

  "ミュージック": "music_display_on_website",
  "Music": "music_display_on_website",

  "DVD": "dvd_display_on_website",

  "ゲーム": "video_games_display_on_website",
  "Video Games": "video_games_display_on_website",

  "楽器・音響機器": "musical_instruments_display_on_website",
  "Musical Instruments": "musical_instruments_display_on_website",

  "産業・研究開発用品": "biss_basic_display_on_website",
  "Industrial & Scientific": "biss_basic_display_on_website",

  "PCソフト": "software_display_on_website",
  "Software": "software_display_on_website",

  "ファッション": "fashion_display_on_website",
  "Fashion": "fashion_display_on_website",
  "服&ファッション小物": "apparel_display_on_website",
  "Clothing": "apparel_display_on_website",
  "Apparel": "apparel_display_on_website",

  "シューズ&バッグ": "shoes_display_on_website",
  "Shoes & Bags": "shoes_display_on_website",

  "腕時計": "watch_display_on_website",
  "Watches": "watch_display_on_website",

  "ジュエリー": "jewelry_display_on_website",
  "Jewelry": "jewelry_display_on_website",

  "大型家電": "major_appliances_display_on_website",
  "Large Appliances": "major_appliances_display_on_website",
};

/**
 * カテゴリ名を比べやすい形にする。
 * 全角・半角、「&」「＆」「・」、空白、大文字・小文字の違いを吸収する
 */
function normalizeCategoryName(name) {
  return String(name || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s&・･,、/]/g, "");
}

// 正規化したカテゴリ名 → websiteDisplayGroup の参照マップ
const NORMALIZED_NAME_TO_DISPLAY_GROUP = new Map(
  Object.entries(CATEGORY_NAME_TO_DISPLAY_GROUP).map(([k, v]) => [normalizeCategoryName(k), v])
);

/**
 * どのカテゴリにも該当しない場合のデフォルト係数
 * 未知の大分類で過大推定しないよう、控えめな基準を維持する
 */
const DEFAULT_COEFFICIENTS = { coefficient: 60000, exponent: 0.78, label: "汎用（デフォルト）" };

/**
 * websiteDisplayGroup・Keepa rootCategory・カテゴリ名からランキング係数を取得する
 * 優先順位: 1. websiteDisplayGroup（言語に依存しない内部ID） → 2. Keepa rootCategory → 3. 正規化カテゴリ名の完全一致
 *
 * @param {string} categoryName - SP-APIから取得したカテゴリ名
 * @param {Object} [options]
 * @param {string} [options.websiteDisplayGroup] - Amazon 内部の大分類 ID
 * @param {number|string|null} [options.rootCategory] - Keepa のルートカテゴリ ID
 * @returns {{ coefficients: Object, matchedBy: string, isDefaultCategory: boolean }}
 */
function resolveCategoryCoefficients(categoryName, { websiteDisplayGroup = "", rootCategory = null } = {}) {
  const wd = String(websiteDisplayGroup || "").trim().toLowerCase();
  if (wd && DISPLAY_GROUP_COEFFICIENTS[wd]) {
    return {
      coefficients: DISPLAY_GROUP_COEFFICIENTS[wd],
      matchedBy: "websiteDisplayGroup",
      isDefaultCategory: false,
    };
  }

  if (rootCategory !== null && rootCategory !== undefined) {
    const mappedWd = KEEPA_ROOT_CATEGORY_TO_DISPLAY_GROUP[Number(rootCategory)];
    if (mappedWd && DISPLAY_GROUP_COEFFICIENTS[mappedWd]) {
      return {
        coefficients: DISPLAY_GROUP_COEFFICIENTS[mappedWd],
        matchedBy: "rootCategory",
        isDefaultCategory: false,
      };
    }
  }

  // 部分一致は使わない（「ボードゲーム」→「ゲーム」、「DVDプレーヤー」→「DVD」の誤爆を防ぐため）
  const normalized = normalizeCategoryName(categoryName);
  if (normalized) {
    const mappedWd = NORMALIZED_NAME_TO_DISPLAY_GROUP.get(normalized);
    if (mappedWd && DISPLAY_GROUP_COEFFICIENTS[mappedWd]) {
      return {
        coefficients: DISPLAY_GROUP_COEFFICIENTS[mappedWd],
        matchedBy: "categoryName",
        isDefaultCategory: false,
      };
    }
  }

  return {
    coefficients: DEFAULT_COEFFICIENTS,
    matchedBy: "default",
    isDefaultCategory: true,
  };
}

/** 後方互換ラッパー: カテゴリ名またはオプションから係数オブジェクトだけを返す */
function getCategoryCoefficients(categoryName, options = {}) {
  return resolveCategoryCoefficients(categoryName, options).coefficients;
}

/**
 * ランキング位置ラベル（上位・中位・下位）を返す
 * 推定の的中率ではなく、ランキング帯の目安を示す
 */
function getRankBand(bsr, estimatedMonthlySales) {
  if (estimatedMonthlySales === null || estimatedMonthlySales === undefined || estimatedMonthlySales === 0) {
    return "";
  }
  if (!bsr || bsr <= 0) return "";
  if (bsr <= 1000) return "上位";
  if (bsr <= 10000) return "中位";
  return "下位";
}

/**
 * BSR とカテゴリから月間販売個数を推定する（第1段階: 標準推定）
 *
 * 推定式: 月間販売数 ≈ coefficient × BSR^(-exponent) × 0.85
 *
 * @param {number|null} bsr - ベストセラーランキング（順位）
 * @param {string} categoryName - Amazonのカテゴリ名
 * @param {Object} [options]
 * @param {string} [options.websiteDisplayGroup] - Amazon 内部の大分類 ID
 * @param {"displayGroup"|"classification"|null} [options.salesRankType] - 順位の種別
 * @param {number|string|null} [options.rootCategory] - Keepa のルートカテゴリ ID
 * @returns {Object}
 */
function estimateMonthlySales(bsr, categoryName, options = {}) {
  const { websiteDisplayGroup = "", salesRankType = null, rootCategory = null } = options || {};

  // 小分類ランキングしか取れない場合は、大分類係数による過大推定（仕入れミス）を防ぐため算出対象外とする
  if (salesRankType === "classification") {
    return {
      estimatedMonthlySales: null,
      rawGeometricEstimate: null,
      confidence: "",
      categoryUsed: categoryName || "不明",
      matchedBy: null,
      isDefaultCategory: false,
      isLowerBound: false,
      source: null,
      excludedReason: "classification_only",
    };
  }

  // BSRが無効な場合は推定不可
  if (!bsr || bsr <= 0) {
    return {
      estimatedMonthlySales: null,
      rawGeometricEstimate: null,
      confidence: "推定不可",
      categoryUsed: categoryName || "不明",
      matchedBy: null,
      isDefaultCategory: false,
      isLowerBound: false,
      source: null,
      excludedReason: "no_rank",
    };
  }

  const { coefficients, matchedBy, isDefaultCategory } = resolveCategoryCoefficients(categoryName, {
    websiteDisplayGroup,
    rootCategory,
  });

  // べき乗則による幾何平均ベースの推定値と、15% の安全マージン適用値
  const rawGeometricEstimate = coefficients.coefficient * Math.pow(bsr, -coefficients.exponent);
  const bufferedEstimate = rawGeometricEstimate * SAFETY_BUFFER;
  const estimatedMonthlySales = Math.max(0, Math.floor(bufferedEstimate));

  return {
    estimatedMonthlySales,
    rawGeometricEstimate,
    confidence: getRankBand(bsr, estimatedMonthlySales),
    categoryUsed: isDefaultCategory ? (categoryName || "汎用（デフォルト）") : coefficients.label,
    matchedBy,
    isDefaultCategory,
    isLowerBound: false,
    source: "sp_api_bsr",
    excludedReason: null,
  };
}

/**
 * Keepa の統計データ（monthlySold・30日平均BSR・順位変動回数）を組み合わせて
 * 単一の月間販売数目安を算出する（第2段階: Keepa API 任意連携）
 *
 * 算出優先順位:
 * 1. monthlySold（Amazon 公式の過去1か月購入数）がある → 公式下限をそのまま採用（例: 200個〜）
 * 2. monthlySold が無いロングテール帯 →
 *    - 直近90日で順位変動が 0 回 → 0個（1個未満）
 *    - 30日平均 BSR による実測係数推定と、順位変動回数（drops）のデッドタイム補正値を幾何平均で統合
 * 3. Keepa 未取得・トークン切れ・指標不足 → 第1段階の標準推定へ自動フォールバック
 *
 * @param {Object|null} keepaData - keepa-client.js の fetchKeepaProduct 戻り値
 * @param {Object} catalogInfo - { categoryName, websiteDisplayGroup, salesRank, salesRankType }
 * @param {Object} standardEstimate - estimateMonthlySales の結果
 * @returns {Object}
 */
function estimateMonthlySalesWithKeepa(keepaData, catalogInfo, standardEstimate) {
  if (!keepaData || !keepaData.ok) {
    return {
      ...standardEstimate,
      standardEstimateValue: standardEstimate.estimatedMonthlySales,
      keepaFallbackReason: keepaData ? (keepaData.reason || null) : null,
      keepaStats: null,
    };
  }

  const keepaStats = {
    buyBoxEnabled: keepaData.buyBoxEnabled === true,
    monthlySold: keepaData.monthlySold ?? null,
    avg30Rank: keepaData.avg30Rank ?? null,
    avg90Rank: keepaData.avg90Rank ?? null,
    avg30AmazonPrice: keepaData.avg30AmazonPrice ?? null,
    avg90AmazonPrice: keepaData.avg90AmazonPrice ?? null,
    avg30NewPrice: keepaData.avg30NewPrice ?? null,
    avg90NewPrice: keepaData.avg90NewPrice ?? null,
    avg30BuyBoxPrice: keepaData.avg30BuyBoxPrice ?? null,
    avg90BuyBoxPrice: keepaData.avg90BuyBoxPrice ?? null,
    amazonInStockRate30: keepaData.amazonInStockRate30 ?? null,
    amazonInStockRate90: keepaData.amazonInStockRate90 ?? null,
    amazonBuyBoxWinRate90: keepaData.amazonBuyBoxWinRate90 ?? null,
    buyBoxSellerCount90: keepaData.buyBoxSellerCount90 ?? null,
    buyBoxTopSellerShare90: keepaData.buyBoxTopSellerShare90 ?? null,
    buyBoxTopSellerIsAmazon: keepaData.buyBoxTopSellerIsAmazon ?? null,
    buyBoxOosRate30: keepaData.buyBoxOosRate30 ?? null,
    buyBoxOosRate90: keepaData.buyBoxOosRate90 ?? null,
    buyBoxIsUnqualified: keepaData.buyBoxIsUnqualified ?? null,
    avg30NewOfferCount: keepaData.avg30NewOfferCount ?? null,
    avg90NewOfferCount: keepaData.avg90NewOfferCount ?? null,
    drops30: keepaData.drops30 ?? null,
    drops90: keepaData.drops90 ?? null,
    rootCategory: keepaData.rootCategory ?? null,
    fromCache: keepaData.fromCache === true,
  };

  // 1. Amazon 公式の過去1か月購入数（monthlySold）が取れていれば最優先（下限値としてそのまま表示）
  if (keepaStats.monthlySold && keepaStats.monthlySold > 0) {
    return {
      ...standardEstimate,
      estimatedMonthlySales: keepaStats.monthlySold,
      confidence: "",
      isLowerBound: true,
      source: "keepa_monthly_sold",
      excludedReason: null,
      standardEstimateValue: standardEstimate.estimatedMonthlySales,
      keepaFallbackReason: null,
      keepaStats,
    };
  }

  // 2. monthlySold が無い領域（概ね 50 個未満のロングテール帯）
  const hasDrops30 = typeof keepaStats.drops30 === "number" && keepaStats.drops30 >= 0;
  const hasDrops90 = typeof keepaStats.drops90 === "number" && keepaStats.drops90 >= 0;

  // 過去90日間の順位上昇（売れ行き変動）が完全に 0 回なら、月間 1 個未満と判定
  if ((hasDrops30 && keepaStats.drops30 === 0) && (hasDrops90 && keepaStats.drops90 === 0)) {
    return {
      ...standardEstimate,
      estimatedMonthlySales: 0,
      confidence: "",
      isLowerBound: false,
      source: "keepa_no_drops",
      excludedReason: null,
      standardEstimateValue: standardEstimate.estimatedMonthlySales,
      keepaFallbackReason: null,
      keepaStats,
    };
  }

  // 2a. Keepa の 30日平均（無ければ90日平均）大分類 BSR に実測係数テーブルを適用
  const avgRank = (keepaStats.avg30Rank && keepaStats.avg30Rank > 0)
    ? keepaStats.avg30Rank
    : ((keepaStats.avg90Rank && keepaStats.avg90Rank > 0) ? keepaStats.avg90Rank : null);

  let bsrEstimate = null;
  let resolvedCatInfo = null;
  if (avgRank) {
    resolvedCatInfo = estimateMonthlySales(avgRank, catalogInfo?.categoryName || "", {
      websiteDisplayGroup: catalogInfo?.websiteDisplayGroup || "",
      salesRankType: "displayGroup", // Keepa の avg30[3] は常に大分類 BSR
      rootCategory: keepaStats.rootCategory,
    });
    if (resolvedCatInfo.rawGeometricEstimate !== null) {
      bsrEstimate = resolvedCatInfo.rawGeometricEstimate * SAFETY_BUFFER;
    }
  }

  // 2b. 順位変動回数（drops）のデッドタイム補正値（非飽和帯: dropAvg < 30）
  // 実測下位帯（6カテゴリ 36件）で外挿値との比 0.96〜1.30x で一致した換算式に同じ安全マージンを適用
  let dropsEstimate = null;
  let dropAvg = null;
  if (hasDrops30 && hasDrops90) {
    dropAvg = (keepaStats.drops30 + keepaStats.drops90 / 3) / 2;
  } else if (hasDrops30) {
    dropAvg = keepaStats.drops30;
  } else if (hasDrops90) {
    dropAvg = keepaStats.drops90 / 3;
  }

  if (dropAvg !== null) {
    if (dropAvg <= 0) {
      dropsEstimate = 0;
    } else if (dropAvg < 30) {
      dropsEstimate = -160 * Math.log(1 - Math.min(dropAvg, 41) / 42) * SAFETY_BUFFER;
    }
    // dropAvg >= 30 は Keepa のドロップ計測が飽和し始める領域のため、bsrEstimate 側を優先する
  }

  let combined = null;
  if (bsrEstimate !== null && dropsEstimate !== null) {
    combined = dropsEstimate <= 0 ? 0 : Math.sqrt(bsrEstimate * dropsEstimate);
  } else if (bsrEstimate !== null) {
    combined = bsrEstimate;
  } else if (dropsEstimate !== null) {
    combined = dropsEstimate;
  }

  if (combined !== null) {
    const estimatedMonthlySales = Math.max(0, Math.floor(combined));
    return {
      estimatedMonthlySales,
      rawGeometricEstimate: combined / SAFETY_BUFFER,
      confidence: getRankBand(avgRank || catalogInfo?.salesRank, estimatedMonthlySales),
      categoryUsed: resolvedCatInfo ? resolvedCatInfo.categoryUsed : standardEstimate.categoryUsed,
      matchedBy: resolvedCatInfo ? resolvedCatInfo.matchedBy : standardEstimate.matchedBy,
      isDefaultCategory: resolvedCatInfo ? resolvedCatInfo.isDefaultCategory : standardEstimate.isDefaultCategory,
      isLowerBound: false,
      source: "keepa_stats",
      excludedReason: null,
      standardEstimateValue: standardEstimate.estimatedMonthlySales,
      keepaFallbackReason: null,
      keepaStats,
    };
  }

  // 3. Keepa に有効な統計が無かった場合は標準推定へフォールバック
  return {
    ...standardEstimate,
    standardEstimateValue: standardEstimate.estimatedMonthlySales,
    keepaFallbackReason: "NO_DATA",
    keepaStats,
  };
}
