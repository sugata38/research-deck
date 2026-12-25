// 確認用: 拡張機能の API（chrome.*）を差し替えて、見本のデータでサイドパネルを動かす。
// 拡張機能には入れない（research-deck/ の外に置く）。
// 使い方: panel.html?s=<見本の名前>&theme=light|dark&impl=new|old

const RAKUTEN_SITE = { siteName: "楽天市場", pointsName: "獲得ポイント", extraPointName: "追加ポイント", extraPointRateDefault: 0, dotClass: "rd-dot-rakuten" };
const YAHOO_SITE = { siteName: "Yahoo!ショッピング", pointsName: "PayPayポイント等", extraPointName: "追加ポイント", extraPointRateDefault: 0, dotClass: "rd-dot-yahoo" };
const AMAZON_SITE = { siteName: "Amazon.co.jp", pointsName: "還元ポイント", extraPointName: "その他還元", extraPointRateDefault: 0, dotClass: "rd-dot-market" };
const NETSEA_SITE = { siteName: "NETSEA", mode: "wholesale", pointsName: "ポイント", extraPointName: "追加ポイント", extraPointRateDefault: 0, dotClass: "rd-dot-wholesale" };
const SUPERDELIVERY_SITE = { siteName: "スーパーデリバリー", mode: "wholesale", pointsName: "ポイント", extraPointName: "追加ポイント", extraPointRateDefault: 0, dotClass: "rd-dot-wholesale" };

const NETGEAR_AMAZON = {
  asin: "B08QRJVQ6N", title: "ネットギア NETGEAR ギガビット8ポート アンマネージスイッチ GS308EP PoE+ 対応 62W",
  categoryName: "パソコン・周辺機器", janCode: "0606449153064",
  amazonPrice: 7290, priceSource: "カート価格", priceMode: "cart", priceFallbackNote: null, cartPrice: 7290,
  amazonDirectPrice: null, fbaLowestPrice: 7290, fbmLowestPrice: 7480, sameJanItems: [],
  referralFee: 673, referralFeeRate: 0.084, fbaFulfillmentFee: 430, monthlyStorageFee: 38,
  monthlyStorageFeeDetails: { isStandardSize: true, isApparel: false, isQ4: true, longestSide: 26, medianSide: 16, shortestSide: 5, weight: 0.8, volume: 2080, baseRate: 18.31 },
  pricingError: null, feesError: null,
  canSell: true, requiresApproval: false, restrictionReasons: [], approvalLink: null,
  numberOfNewOffers: 49, salesRank: 3057, estimatedMonthlySales: 98, salesEstimateConfidence: "中位", hasVariations: true,
};

const SCENARIOS = {
  // 2.0.2 のストアのスクリーンショットと同じ値（赤字）
  rakuten: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】NETGEAR GS308EP ギガビット8ポート PoE+",
    shopData: { janCode: "0606449153064", price: 13800, points: 138, rawPoints: 138, coupon: 0, pointRate: 2.3, extraPointRate: 50, netCost: 13662 },
    amazon: NETGEAR_AMAZON,
  },
  // 黒字・要申請・制限の理由・概算の手数料・価格の出し方の代わり・同じ JAN の別 ASIN
  gain: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】サンプル ワイヤレスマウス 静音",
    shopData: { janCode: "4900000000030", price: 1980, points: 19, rawPoints: 19, coupon: 200, pointRate: 5, extraPointRate: 10, netCost: 1761 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0DM249793", title: "見本 ワイヤレスマウス 静音 グレー", categoryName: "パソコン・周辺機器", janCode: "4900000000030",
      amazonPrice: 3280, priceSource: "FBA最安値", priceMode: "direct_fba", priceFallbackNote: "直販の出品が無いため、FBA の最安値を使いました。",
      amazonDirectPrice: null, fbaLowestPrice: 3280, fbmLowestPrice: 3400,
      referralFee: 328, fbaFulfillmentFee: 434, monthlyStorageFee: 0, monthlyStorageFeeDetails: null,
      feesError: "ESTIMATED_WITHOUT_FBA",
      canSell: false, requiresApproval: true, approvalLink: "https://sellercentral.amazon.co.jp/hz/approvalrequest?asin=B0DM249793",
      restrictionReasons: ["このブランドの出品には申請が必要です。"],
      numberOfNewOffers: 7, salesRank: 28787, estimatedMonthlySales: 86, salesEstimateConfidence: "下位", hasVariations: false,
      sameJanItems: [{ asin: "B0DM249794", title: "見本 ワイヤレスマウス 2個セット" }, { asin: "B0DM249795", title: "見本 ワイヤレスマウス 3個セット" }],
    },
  },
  // 色・サイズごとに JAN と価格が違い、まだ選ばれていない（送料はページから読めない）
  sku: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 リンクルクリーム 全3種",
    shopData: {
      janCode: null, price: 6600, points: 66, rawPoints: 66, coupon: 0, pointRate: 1, extraPointRate: 20, shippingFee: null, netCost: 6534, selectedVariantIndex: -1,
      variants: [
        { id: "21468", label: "ラージサイズ 本体", janCode: "4901755678963", price: 8800 },
        { id: "21493", label: "ラージサイズ レフィル", janCode: "4946842700219", price: 8470 },
        { id: "21490", label: "通常サイズ 本体", janCode: null, price: 6600 },
      ],
    },
    amazon: { ...NETGEAR_AMAZON, asin: "B0SKU00001", title: "見本 リンクルクリーム", categoryName: "ビューティー", janCode: "4901755678963", amazonPrice: 10800, referralFee: 1100, fbaFulfillmentFee: 434, hasVariations: false },
  },
  // 同じ JAN に3個セットと単品がある（先に3個セットが見つかる）・送料 550円
  book: {
    // カテゴリー成約料がかかる商品（税込 88円の見本）
    pageTitle: "【楽天市場】見本の本",
    site: { siteName: "楽天ブックス", pointsName: "獲得ポイント", extraPointName: "追加ポイント", extraPointRateDefault: 0, dotClass: "rakuten" },
    shopData: { janCode: "9784000000000", price: 990, coupon: 0, rawPoints: 9, pointRate: 1, extraPointRate: 0, shippingFee: 0 },
    amazon: { ...NETGEAR_AMAZON, asin: "4000000000", title: "見本の本", categoryName: "本", janCode: "9784000000000", amazonPrice: 1980, cartPrice: 1980, fbaLowestPrice: 1980, fbmLowestPrice: 1900, referralFee: 327, closingFee: 88, fbaFulfillmentFee: 288, monthlyStorageFee: 5, monthlyStorageFeeDetails: null, hasVariations: false },
  },
  samejan: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】サンプル ワイヤレスマウス 静音",
    shopData: { janCode: "4900000000030", price: 1980, points: 19, rawPoints: 19, coupon: 0, pointRate: 1, extraPointRate: 0, shippingFee: 550, netCost: 1961 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0DM249795", title: "見本 ワイヤレスマウス 静音 グレー 3個セット", janCode: "4900000000030",
      amazonPrice: 8280, referralFee: 911, fbaFulfillmentFee: 631, monthlyStorageFee: 38, hasVariations: false,
      sameJanItems: [{ asin: "B0DM249793", title: "見本 ワイヤレスマウス 静音 グレー" }, { asin: "B0DM249794", title: "見本 ワイヤレスマウス 静音 グレー 2個セット" }],
    },
    amazonByAsin: {
      B0DM249793: {
        ...NETGEAR_AMAZON, asin: "B0DM249793", title: "見本 ワイヤレスマウス 静音 グレー", janCode: "4900000000030",
        amazonPrice: 3280, referralFee: 328, fbaFulfillmentFee: 434, monthlyStorageFee: 0, hasVariations: false, sameJanItems: [],
      },
    },
  },
  // Yahoo!ショッピング・食品（8%）・%クーポンなし・ポイント倍率の欄なし
  yahoo: {
    site: YAHOO_SITE, pageTitle: "Yahoo!ショッピング 見本 緑茶 500ml×24本",
    shopData: { janCode: "4901085089286", price: 2980, points: 135, rawPoints: 135, coupon: 300, pointRate: 1, extraPointRate: 5, netCost: 2545 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B00ABCDEFG", title: "見本 緑茶 500ml×24本", categoryName: "食品・飲料・お酒", janCode: "4901085089286",
      amazonPrice: 3580, priceSource: "カート価格", amazonDirectPrice: 3580, fbaLowestPrice: 3620, fbmLowestPrice: null,
      referralFee: 315, fbaFulfillmentFee: 514, monthlyStorageFee: 50, monthlyStorageFeeDetails: null,
      numberOfNewOffers: 12, salesRank: 812, estimatedMonthlySales: 640, salesEstimateConfidence: "上位", hasVariations: false,
    },
  },
  // Amazon の商品ページ（仕入れ想定を入れる）
  amazon: {
    site: AMAZON_SITE, pageTitle: "Amazon.co.jp: 見本 ワイヤレスマウス",
    shopData: { asin: "B0DM249793", janCode: null, price: null, points: 0, rawPoints: 0, coupon: 0, pointRate: 0, extraPointRate: 0, netCost: null, monthlyBought: { count: 100, text: "過去1か月で100点以上購入" } },
    amazon: { ...NETGEAR_AMAZON, asin: "B0DM249793", title: "見本 ワイヤレスマウス 静音 グレー", janCode: "4900000000030", amazonPrice: 3280, referralFee: 328, fbaFulfillmentFee: 434, monthlyStorageFee: 0, hasVariations: false },
  },
  // Amazon価格を取れなかった（手で価格を入れると利益が出る）
  noprice: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】NETGEAR GS308EP",
    shopData: { janCode: "0606449153064", price: 13800, points: 138, rawPoints: 138, coupon: 0, pointRate: 2.3, extraPointRate: 50, netCost: 13662 },
    amazon: {
      ...NETGEAR_AMAZON, amazonPrice: null, priceSource: null, cartPrice: null, fbaLowestPrice: null, fbmLowestPrice: null,
      referralFee: 0, referralFeeRate: 0.15, fbaFulfillmentFee: 0,
      pricingError: "カート価格も、出品の最安値もありません。",
    },
  },
  // JAN が見つからない
  nojan: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 オリジナル福袋 2027",
    shopData: { janCode: null, price: 5500, points: 55, rawPoints: 55, coupon: 0, pointRate: 1, extraPointRate: 0, netCost: 5445 },
    amazon: null,
  },
  // 連携が切れている
  reauth: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】NETGEAR GS308EP",
    shopData: { janCode: "0606449153064", price: 13800, points: 138, rawPoints: 138, coupon: 0, pointRate: 2.3, extraPointRate: 50, netCost: 13662 },
    amazonFail: { success: false, error: "SP-API_REAUTH_REQUIRED" },
  },
  // 取得中のまま（読み込みの見た目を確かめる）
  loading: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】NETGEAR GS308EP",
    shopData: { janCode: "0606449153064", price: 13800, points: 138, rawPoints: 138, coupon: 0, pointRate: 2.3, extraPointRate: 50, netCost: 13662 },
    amazonNever: true,
  },
  // 小分類ランキングのみ（過大推定防止のため月間販売の目安は算出対象外）
  subrank: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 ボタニカル化粧水 200ml",
    shopData: { janCode: "4900000000030", price: 1480, points: 14, rawPoints: 14, coupon: 0, pointRate: 1, extraPointRate: 0, netCost: 1466 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0SUBRANK01", title: "見本 ボタニカル化粧水 200ml（小分類順位のみ）", categoryName: "化粧水", janCode: "4900000000030",
      amazonPrice: 2480, referralFee: 273, fbaFulfillmentFee: 400, monthlyStorageFee: 17,
      numberOfNewOffers: 4, salesRank: 12, salesRankType: "classification", salesRankCategory: "化粧水",
      estimatedMonthlySales: null, salesEstimateConfidence: "", salesEstimateExcludedReason: "classification_only", hasVariations: false,
    },
  },
  // Keepa 連携: Amazon 公式の過去1か月購入数あり（楽天ページ上でも公式値を表示）
  keepasold: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 美容液 30ml",
    shopData: { janCode: "4900000000030", price: 2200, points: 22, rawPoints: 22, coupon: 100, pointRate: 3, extraPointRate: 5, netCost: 1988 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0KEEPASOLD", title: "見本 美容液 30ml（Keepa 連携・公式購入数）", categoryName: "ビューティー", janCode: "4900000000030",
      amazonPrice: 3480, referralFee: 383, fbaFulfillmentFee: 400, monthlyStorageFee: 17,
      numberOfNewOffers: 11, salesRank: 8420, salesRankType: "displayGroup", salesRankCategory: "ビューティー",
      estimatedMonthlySales: 300, salesEstimateConfidence: "", salesEstimateSource: "keepa_monthly_sold", salesEstimateIsLowerBound: true,
      salesEstimateStandard: 340,
      keepaStats: {
        monthlySold: 300, avg30Rank: 8120, avg90Rank: 9010,
        avg30AmazonPrice: 3380, avg90AmazonPrice: 3350, avg30NewPrice: 3420, avg90NewPrice: 3390,
        amazonInStockRate30: 20, amazonInStockRate90: 25,
        avg30NewOfferCount: 11, avg90NewOfferCount: 10,
        drops30: 36, drops90: 104, fromCache: false,
      },
      hasVariations: false,
    },
  },
  // Keepa 連携: ロングテール（monthlySold 無し・30日平均 BSR＋順位変動で算出）
  keepatail: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 交換用フィルター 2個入",
    shopData: { janCode: "4900000000030", price: 1100, points: 11, rawPoints: 11, coupon: 0, pointRate: 1, extraPointRate: 0, netCost: 1089 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0KEEPATAIL", title: "見本 交換用フィルター 2個入（Keepa ロングテール）", categoryName: "家電＆カメラ", janCode: "4900000000030",
      amazonPrice: 1980, referralFee: 174, fbaFulfillmentFee: 410, monthlyStorageFee: 16,
      numberOfNewOffers: 3, salesRank: 74200, salesRankType: "displayGroup", salesRankCategory: "家電＆カメラ",
      estimatedMonthlySales: 18, salesEstimateConfidence: "下位", salesEstimateSource: "keepa_stats", salesEstimateIsLowerBound: false,
      salesEstimateStandard: 16,
      keepaStats: {
        monthlySold: null, avg30Rank: 71500, avg90Rank: 78000,
        avg30AmazonPrice: 1890, avg90AmazonPrice: 1850, avg30NewPrice: 1820, avg90NewPrice: 1800,
        amazonInStockRate30: 0, amazonInStockRate90: 0,
        avg30NewOfferCount: 3, avg90NewOfferCount: 3,
        drops30: 6, drops90: 17, fromCache: true,
      },
      hasVariations: false,
    },
  },
  // Keepa 連携: 一時高騰の注意が出る見本（現在 ¥4,980 / 直販 90日平均 ¥2,980）
  keepasurge: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 限定ボードゲーム",
    shopData: { janCode: "4900000000030", price: 3200, points: 32, rawPoints: 32, coupon: 0, pointRate: 1, extraPointRate: 0, netCost: 3168 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0KEEPASURG", title: "見本 限定ボードゲーム（一時高騰の注意）", categoryName: "おもちゃ", janCode: "4900000000030",
      amazonPrice: 4980, referralFee: 548, fbaFulfillmentFee: 434, monthlyStorageFee: 18,
      numberOfNewOffers: 2, salesRank: 4200, salesRankType: "displayGroup", salesRankCategory: "おもちゃ",
      estimatedMonthlySales: 100, salesEstimateConfidence: "", salesEstimateSource: "keepa_monthly_sold", salesEstimateIsLowerBound: true,
      salesEstimateStandard: 210,
      keepaStats: {
        monthlySold: 100, avg30Rank: 4800, avg90Rank: 5100,
        avg30AmazonPrice: 3180, avg90AmazonPrice: 2980, avg30NewPrice: 3250, avg90NewPrice: 3050,
        amazonInStockRate30: 15, amazonInStockRate90: 30,
        avg30NewOfferCount: 2, avg90NewOfferCount: 3,
        drops30: 28, drops90: 84, fromCache: false,
      },
      hasVariations: false,
    },
  },
  // Keepa 連携: 直販復活リスク（現在直販なし・90日在庫率 85%）＋新品出品者急増（現在 18人 / 90日平均 5人）
  keeparisk: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 電動歯ブラシ 替えブラシ 8本入",
    shopData: { janCode: "4900000000030", price: 2480, points: 24, rawPoints: 24, coupon: 100, pointRate: 3, extraPointRate: 5, netCost: 2248 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0KEEPARISK", title: "見本 電動歯ブラシ 替えブラシ 8本入（直販復活・出品者急増）", categoryName: "ドラッグストア", janCode: "4900000000030",
      amazonPrice: 3980, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 3980, fbmLowestPrice: 4120,
      referralFee: 410, fbaFulfillmentFee: 434, monthlyStorageFee: 16,
      numberOfNewOffers: 18, salesRank: 5200, salesRankType: "displayGroup", salesRankCategory: "ドラッグストア",
      estimatedMonthlySales: 200, salesEstimateConfidence: "", salesEstimateSource: "keepa_monthly_sold", salesEstimateIsLowerBound: true,
      salesEstimateStandard: 240,
      keepaStats: {
        monthlySold: 200, avg30Rank: 5400, avg90Rank: 6100,
        avg30AmazonPrice: 3880, avg90AmazonPrice: 3850, avg30NewPrice: 3920, avg90NewPrice: 3900,
        amazonInStockRate30: 70, amazonInStockRate90: 85,
        avg30NewOfferCount: 9, avg90NewOfferCount: 5,
        drops30: 32, drops90: 95, fromCache: false,
      },
      hasVariations: false,
    },
  },
  // Keepa 連携（カート詳細 3トークン）: 独占セラー（94%）＋カート消失（62%）＋送料込みカート平均
  keepabuybox: {
    site: RAKUTEN_SITE, pageTitle: "【楽天市場】見本 メーカー専売 プロテイン 1kg",
    shopData: { janCode: "4900000000030", price: 3280, points: 32, rawPoints: 32, coupon: 0, pointRate: 2, extraPointRate: 5, netCost: 3067 },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B0KEEPABBOX", title: "見本 メーカー専売 プロテイン 1kg（独占セラー・カート消失）", categoryName: "ドラッグストア", janCode: "4900000000030",
      amazonPrice: 4980, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 4980, fbmLowestPrice: 5200,
      referralFee: 498, fbaFulfillmentFee: 434, monthlyStorageFee: 18,
      numberOfNewOffers: 3, salesRank: 2800, salesRankType: "displayGroup", salesRankCategory: "ドラッグストア",
      estimatedMonthlySales: 400, salesEstimateConfidence: "", salesEstimateSource: "keepa_monthly_sold", salesEstimateIsLowerBound: true,
      salesEstimateStandard: 460,
      keepaStats: {
        buyBoxEnabled: true,
        monthlySold: 400, avg30Rank: 2950, avg90Rank: 3100,
        avg30BuyBoxPrice: 4880, avg90BuyBoxPrice: 4850,
        avg30AmazonPrice: null, avg90AmazonPrice: null, avg30NewPrice: 4820, avg90NewPrice: 4800,
        amazonInStockRate30: 0, amazonInStockRate90: 0,
        amazonBuyBoxWinRate90: 0, buyBoxSellerCount90: 2, buyBoxTopSellerShare90: 94, buyBoxTopSellerIsAmazon: false,
        buyBoxOosRate30: 55, buyBoxOosRate90: 62, buyBoxIsUnqualified: false,
        avg30NewOfferCount: 3, avg90NewOfferCount: 2,
        drops30: 42, drops90: 120, fromCache: false,
      },
      hasVariations: false,
    },
  },
  // NETSEA（卸・食品8%・単品）
  netsea_food: {
    site: NETSEA_SITE, pageTitle: "見本 梅干しタブレット 24粒",
    shopData: {
      mode: "wholesale", title: "見本 梅干しタブレット 24粒", janCode: "4946842700219",
      price: 161, wholesalePrice: 161, taxRate: 8, packSize: 1, shippingPerUnit: 0,
      setQuantity: 1, setPriceExTax: 161, setPriceIncTax: 173, stockStatus: "in_stock", stockText: "在庫あり",
      priceHidden: false, selectedVariantIndex: 0,
      variants: [{ id: "9917624-1", label: "単品1個", janCode: "4946842700219", unitPriceExTax: 161, setQuantity: 1, setPriceExTax: 161, setPriceIncTax: 173, taxRate: 8, stockStatus: "in_stock", stockText: "在庫あり" }],
    },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B00NETSEA01", title: "見本 梅干しタブレット 24粒", categoryName: "食品・飲料・お酒", janCode: "4946842700219",
      amazonPrice: 680, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 680, fbmLowestPrice: 720,
      referralFee: 60, fbaFulfillmentFee: 310, monthlyStorageFee: 8, monthlyStorageFeeDetails: null,
      numberOfNewOffers: 6, salesRank: 4320, estimatedMonthlySales: 180, salesEstimateConfidence: "中位", hasVariations: false,
    },
  },
  // NETSEA（卸・24点ケース・10%・複数バリエーション切替）
  netsea_variants: {
    site: NETSEA_SITE, pageTitle: "見本 除菌トイレクリーナー 500ml",
    shopData: {
      mode: "wholesale", title: "見本 除菌トイレクリーナー 500ml", janCode: "4901301018755",
      price: 235, wholesalePrice: 235, taxRate: 10, packSize: 1, shippingPerUnit: 20,
      setQuantity: 24, setPriceExTax: 5640, setPriceIncTax: 6204, stockStatus: "low_stock", stockText: "残りわずか",
      priceHidden: false, selectedVariantIndex: 1,
      variants: [
        { id: "17446907-1", label: "本体 500ml（旧パッケージ）", janCode: "4900000000030", unitPriceExTax: 220, setQuantity: 24, setPriceExTax: 5280, setPriceIncTax: 5808, taxRate: 10, stockStatus: "out_of_stock", stockText: "品切れ中" },
        { id: "17446907-2", label: "本体 500ml（現行品）", janCode: "4901301018755", unitPriceExTax: 235, setQuantity: 24, setPriceExTax: 5640, setPriceIncTax: 6204, taxRate: 10, stockStatus: "low_stock", stockText: "残りわずか" },
        { id: "17446907-3", label: "業務用 2L（JANなし見本）", janCode: null, unitPriceExTax: 780, setQuantity: 6, setPriceExTax: 4680, setPriceIncTax: 5148, taxRate: 10, stockStatus: "in_stock", stockText: "在庫あり" },
      ],
    },
    amazonByJan: {
      "4901301018755": {
        ...NETGEAR_AMAZON, asin: "B00NETSEA02", title: "見本 除菌トイレクリーナー 500ml", categoryName: "ドラッグストア", janCode: "4901301018755",
        amazonPrice: 980, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 980, fbmLowestPrice: 1050,
        referralFee: 86, fbaFulfillmentFee: 390, monthlyStorageFee: 12, monthlyStorageFeeDetails: null,
        numberOfNewOffers: 9, salesRank: 2150, estimatedMonthlySales: 320, salesEstimateConfidence: "中位", hasVariations: true,
      },
      "4900000000030": {
        ...NETGEAR_AMAZON, asin: "B00NETSEA03", title: "見本 除菌トイレクリーナー 500ml（旧パッケージ）", categoryName: "ドラッグストア", janCode: "4900000000030",
        amazonPrice: 1280, priceSource: "FBA最安値", amazonDirectPrice: null, fbaLowestPrice: 1280, fbmLowestPrice: 1350,
        referralFee: 112, fbaFulfillmentFee: 396, monthlyStorageFee: 12, monthlyStorageFeeDetails: null,
        numberOfNewOffers: 3, salesRank: 8900, estimatedMonthlySales: 75, salesEstimateConfidence: "中位", hasVariations: false,
      },
    },
  },
  // スーパーデリバリー（卸・食品8%・キャンペーン割引・10点ロット）
  sd_food: {
    site: SUPERDELIVERY_SITE, pageTitle: "※黒胡麻いわしせんべい 55g",
    shopData: {
      mode: "wholesale", title: "※黒胡麻いわしせんべい 55g", janCode: "4946842700219",
      price: 209, wholesalePrice: 209, taxRate: 8, packSize: 1, shippingPerUnit: 30,
      setQuantity: 10, setPriceExTax: 2090, setPriceIncTax: null, stockStatus: "in_stock", stockText: "在庫あり",
      priceHidden: false, selectedVariantIndex: 0,
      variants: [{ id: "S1", label: "10袋セット", janCode: "4946842700219", unitPriceExTax: 209, setQuantity: 10, setPriceExTax: 2090, setPriceIncTax: null, taxRate: 8, stockStatus: "in_stock", stockText: "在庫あり" }],
    },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B00SD000001", title: "見本 黒胡麻いわしせんべい 55g", categoryName: "食品・飲料・お酒", janCode: "4946842700219",
      amazonPrice: 780, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 780, fbmLowestPrice: 820,
      referralFee: 68, fbaFulfillmentFee: 310, monthlyStorageFee: 10, monthlyStorageFeeDetails: null,
      numberOfNewOffers: 5, salesRank: 5400, estimatedMonthlySales: 140, salesEstimateConfidence: "中位", hasVariations: false,
    },
  },
  // スーパーデリバリー（卸・複数バリエーション・ロット違い・SOLD OUT 混在）
  sd_variants: {
    site: SUPERDELIVERY_SITE, pageTitle: "見本 2WAY ボディバッグ スクエア",
    shopData: {
      mode: "wholesale", title: "見本 2WAY ボディバッグ スクエア", janCode: "4573634922735",
      price: 1485, wholesalePrice: 1485, taxRate: 10, packSize: 1, shippingPerUnit: 50,
      setQuantity: 5, setPriceExTax: 7425, setPriceIncTax: null, stockStatus: "in_stock", stockText: "在庫あり",
      priceHidden: false, selectedVariantIndex: 1,
      variants: [
        { id: "S1", label: "グレー(1点)", janCode: "4573634922735", unitPriceExTax: 1650, setQuantity: 1, setPriceExTax: 1650, setPriceIncTax: null, taxRate: 10, stockStatus: "out_of_stock", stockText: "SOLD OUT" },
        { id: "S2", label: "ブラック(5点セット)", janCode: "4573634922735", unitPriceExTax: 1485, setQuantity: 5, setPriceExTax: 7425, setPriceIncTax: null, taxRate: 10, stockStatus: "in_stock", stockText: "在庫あり" },
        { id: "S3", label: "ネイビー(1点)", janCode: "4901755678963", unitPriceExTax: 1650, setQuantity: 1, setPriceExTax: 1650, setPriceIncTax: null, taxRate: 10, stockStatus: "in_stock", stockText: "在庫あり" },
      ],
    },
    amazonByJan: {
      "4573634922735": {
        ...NETGEAR_AMAZON, asin: "B00SD000002", title: "見本 2WAY ボディバッグ ブラック", categoryName: "ファッション", janCode: "4573634922735",
        amazonPrice: 3300, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 3300, fbmLowestPrice: 3480,
        referralFee: 495, fbaFulfillmentFee: 455, monthlyStorageFee: 16, monthlyStorageFeeDetails: null,
        numberOfNewOffers: 4, salesRank: 6200, estimatedMonthlySales: 90, salesEstimateConfidence: "中位", hasVariations: true,
      },
      "4901755678963": {
        ...NETGEAR_AMAZON, asin: "B00SD000003", title: "見本 2WAY ボディバッグ ネイビー", categoryName: "ファッション", janCode: "4901755678963",
        amazonPrice: 3480, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 3480, fbmLowestPrice: 3680,
        referralFee: 522, fbaFulfillmentFee: 455, monthlyStorageFee: 16, monthlyStorageFeeDetails: null,
        numberOfNewOffers: 2, salesRank: 9800, estimatedMonthlySales: 55, salesEstimateConfidence: "中位", hasVariations: true,
      },
    },
  },
  // スーパーデリバリー（取引申請前・卸価格非公開・JANあり）
  sd_hidden: {
    site: SUPERDELIVERY_SITE, pageTitle: "見本 輸入フレグランスバー 85g",
    shopData: {
      mode: "wholesale", title: "見本 輸入フレグランスバー 85g", janCode: "0012044030042",
      price: 0, wholesalePrice: 0, taxRate: 10, packSize: 1, shippingPerUnit: 0,
      setQuantity: 12, setPriceExTax: 0, setPriceIncTax: null, stockStatus: "in_stock", stockText: "在庫あり",
      priceHidden: true, selectedVariantIndex: 0,
      variants: [
        { id: "S1", label: "12個セット", janCode: "0012044030042", unitPriceExTax: 0, setQuantity: 12, setPriceExTax: 0, setPriceIncTax: null, taxRate: 10, stockStatus: "in_stock", stockText: "在庫あり" },
      ],
    },
    amazon: {
      ...NETGEAR_AMAZON, asin: "B00SD000004", title: "見本 輸入フレグランスバー 85g", categoryName: "ビューティー", janCode: "0012044030042",
      amazonPrice: 1180, priceSource: "カート価格", amazonDirectPrice: null, fbaLowestPrice: 1180, fbmLowestPrice: 1280,
      referralFee: 118, fbaFulfillmentFee: 400, monthlyStorageFee: 12, monthlyStorageFeeDetails: null,
      numberOfNewOffers: 7, salesRank: 3400, estimatedMonthlySales: 160, salesEstimateConfidence: "中位", hasVariations: false,
    },
  },
  // 商品ページではない
  empty: null,
};

(function installStub() {
  const params = new URLSearchParams(location.search);
  const name = params.get("s") || "rakuten";
  const scenario = SCENARIOS[name];
  const theme = params.get("theme") || "auto";
  // 利益の計算の設定。例: &selling={"sellMethod":"fbm","fbmCost":800,"targetRate":10}
  let selling;
  try { selling = JSON.parse(params.get("selling") || "null") || undefined; } catch { selling = undefined; }
  const store = { rd_selling: selling, rd_theme: theme, rd_fold: params.get("fold") === "all" ? { fees: true, details: true } : undefined };
  const listeners = [];
  const noopEvent = { addListener() {} };
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

  let keepaConnected = params.get("keepa") === "1";
  const grantedOrigins = new Set();
  if (keepaConnected) grantedOrigins.add("https://api.keepa.com/*");
  if (params.get("netsea") === "1") grantedOrigins.add("https://www.netsea.jp/*");
  if (params.get("superdelivery") === "1") grantedOrigins.add("https://www.superdelivery.com/*");

  const hasAllOrigins = (origins = []) => origins.length > 0 && origins.every((o) => grantedOrigins.has(o));

  window.chrome = {
    permissions: {
      async contains({ origins = [] } = {}) { return hasAllOrigins(origins); },
      async request({ origins = [] } = {}) { origins.forEach((o) => grantedOrigins.add(o)); return true; },
      async remove({ origins = [] } = {}) { origins.forEach((o) => grantedOrigins.delete(o)); return true; },
    },
    runtime: {
      id: "preview",
      async sendMessage(message) {
        if (message.type === "GET_CONNECTION_STATUS") {
          // 設定画面の見本。出品者ID は架空の値
          return params.get("conn") === "0" ? { connected: false } : { connected: true, sellerId: "A1EXAMPLE00000", connectedAt: "2026-12-17T09:00:00+09:00", inviteCode: "ABCDE-12345" };
        }
        if (message.type === "TEST_SP_API_CONNECTION") return { success: true, message: "Amazon に接続できました。" };
        if (message.type === "GET_OPTIONAL_SITES_STATUS" || message.type === "SYNC_OPTIONAL_SITES") {
          const list = typeof OPTIONAL_SITES !== "undefined" ? OPTIONAL_SITES : [];
          return {
            success: true,
            sites: list.map((s) => {
              const hasPermission = hasAllOrigins(s.origins);
              return { id: s.id, hasPermission, enabled: hasPermission };
            }),
          };
        }
        if (message.type === "GET_KEEPA_STATUS") {
          const keepaPermGranted = grantedOrigins.has("https://api.keepa.com/*");
          return keepaConnected
            ? { configured: true, hasPermission: keepaPermGranted, enabled: keepaPermGranted, tokensLeft: 185, tokensUpdatedAt: Date.now() }
            : { configured: false, hasPermission: false, enabled: false, tokensLeft: null, tokensUpdatedAt: null };
        }
        if (message.type === "SAVE_KEEPA_KEY") {
          keepaConnected = true;
          return { success: true, tokensLeft: 200, refillRate: 5 };
        }
        if (message.type === "TEST_KEEPA_CONNECTION") {
          return { success: true, tokensLeft: 185, refillRate: 5 };
        }
        if (message.type === "DISCONNECT_KEEPA") {
          keepaConnected = false;
          return { success: true };
        }
        if (message.type === "ESTIMATE_FEES") {
          // 見本の手数料: 販売手数料は（価格 − ポイント）の見本の割合、FBA配送手数料は 1,000 円以下で安くする。feefail=1 で失敗させる
          await new Promise((r) => setTimeout(r, 400));
          if (params.get("feefail") === "1") return { success: false, error: "見本の失敗" };
          const rate = (scenario && scenario.amazon && scenario.amazon.referralFeeRate) || 0.1;
          const base = message.price - message.points;
          const referral = Math.round(base * rate);
          const fba = base <= 1000 ? 290 : 434;
          window.__feeRequests = (window.__feeRequests || 0) + 1;
          return { success: true, referralFee: Math.round(referral * 1.1), closingFee: scenario?.amazon?.closingFee || 0, fbaFulfillmentFee: Math.round(fba * 1.1), referralFeeRate: referral / message.price };
        }
        if (message.type !== "FETCH_AMAZON_DATA" || !scenario) return null;
        if (scenario.amazonNever) return new Promise(() => {});
        await new Promise((r) => setTimeout(r, 150));
        if (scenario.amazonFail) return clone(scenario.amazonFail);
        if (scenario.amazonByAsin && message.asin && message.asin !== scenario.amazon.asin) {
          const picked = scenario.amazonByAsin[message.asin];
          return picked ? { success: true, data: clone(picked) } : { success: false, error: "PRODUCT_NOT_FOUND" };
        }
        if (scenario.amazonByJan && message.janCode) {
          const matched = scenario.amazonByJan[message.janCode];
          return matched ? { success: true, data: clone(matched) } : { success: false, error: "PRODUCT_NOT_FOUND" };
        }
        return scenario.amazon ? { success: true, data: clone(scenario.amazon) } : { success: false, error: "PRODUCT_NOT_FOUND" };
      },
      openOptionsPage() { window.open("../../research-deck/options.html?preview=1"); },
      onMessage: noopEvent,
      getManifest() { return { version: "3.7.1" }; },
    },
    storage: {
      local: {
        async get(key) { return { [key]: store[key] }; },
        async set(obj) {
          Object.assign(store, obj);
          for (const [k, v] of Object.entries(obj)) listeners.forEach((fn) => fn({ [k]: { newValue: v } }, "local"));
        },
      },
      onChanged: { addListener(fn) { listeners.push(fn); } },
    },
    windows: { async getCurrent() { return { id: 1 }; } },
    tabs: {
      async query() { return [{ id: 1, windowId: 1 }]; },
      async sendMessage() {
        if (!scenario) return { isDetail: false };
        return { isDetail: true, pageId: "preview", site: clone(scenario.site), shopData: clone(scenario.shopData), pageTitle: scenario.pageTitle };
      },
      onActivated: noopEvent,
      onUpdated: noopEvent,
      onRemoved: noopEvent,
    },
  };
  window.__previewScenario = name;
})();
