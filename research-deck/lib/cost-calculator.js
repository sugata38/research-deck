// ============================================================
// ResearchDeck - 仕入れ値と利益の計算
// 画面や通信には触らず、渡された値だけで計算する（sidepanel.html と単体テストから読み込む）。
// 計算に使うページの情報は、page にまとめて渡す:
//   { siteName, mode, extraPointRateDefault, title, categoryName }
//   categoryName は Amazon のカテゴリ名。まだ分からなければ guessCategoryFromTitle() の値
// ============================================================

/**
 * 利益を計算する
 * 粗利益 = Amazon販売価格 - 手数料 - ポイント（出品者負担） - 経費（納品の費用か、自己発送の送料・梱包） - 実質仕入れ値
 * deductions には、手数料・ポイント・経費を足した額を渡す（amazonDeductions）
 * Amazon価格が無いときと、仕入れ値が分からないとき（netCost が null）は、利益を出さない
 */
function calculateProfit(amazonPrice, deductions, netCost) {
  if (!amazonPrice || amazonPrice <= 0 || netCost === null || netCost === undefined) {
    return { profit: null, profitRate: null };
  }

  const profit = amazonPrice - deductions - netCost;
  const profitRate = (profit / amazonPrice) * 100;

  return {
    profit: Math.round(profit),
    profitRate: Math.round(profitRate * 10) / 10,
  };
}

// ------------------------------------------------------------
// 売り方（selling）: { sellMethod: "fba" か "fbm"（自己発送）, fbaCost, fbmCost }
//   fbaCost は FBA への納品の費用、fbmCost は自己発送の送料・梱包（どちらも1出品あたり、税込）
// 目標（target）: { targetRate: 利益率（%）, minProfit: 最低利益額（円） }。決めていないものは null
// ------------------------------------------------------------

/** 保存した「利益の計算」の設定（rd_selling）を、使える値にそろえる。何も入れていなければ、FBA・経費 0円・目標なし */
function normalizeSellingSettings(saved) {
  const raw = saved && typeof saved === "object" ? saved : {};
  const number = (value, max) => (typeof value === "number" && value >= 0 && value <= max ? value : null);
  const yen = (value) => {
    const n = number(value, 10000000);
    return n === null ? null : Math.floor(n);
  };
  return {
    sellMethod: raw.sellMethod === "fbm" ? "fbm" : "fba",
    fbaCost: yen(raw.fbaCost) ?? 0,
    fbmCost: yen(raw.fbmCost) ?? 0,
    targetRate: number(raw.targetRate, 100),
    minProfit: yen(raw.minProfit),
  };
}

function isSelfShipping(selling) {
  return selling.sellMethod === "fbm";
}

/** 1出品あたりの経費（Amazon からの入金とは別に払うもの） */
function sellingCost(selling) {
  return (isSelfShipping(selling) ? selling.fbmCost : selling.fbaCost) || 0;
}

/** Amazon に払う手数料の合計（税込）。自己発送では、FBA配送手数料と月間保管手数料がかからない */
function amazonFees(amazonData, selling) {
  const common = (amazonData.referralFee || 0) + (amazonData.closingFee || 0);
  if (isSelfShipping(selling)) return common;
  return common + (amazonData.fbaFulfillmentFee || 0) + (amazonData.monthlyStorageFee || 0);
}

/** 入金額（Amazon価格 − 手数料 − ポイント）。価格が無いときは null */
function amazonPayout(amazonData, selling) {
  if (!(amazonData.amazonPrice > 0)) return null;
  return amazonData.amazonPrice - amazonFees(amazonData, selling) - (amazonData.amazonPoints || 0);
}

/** Amazon価格から引くもの（手数料・ポイント・経費）の合計 */
function amazonDeductions(amazonData, selling) {
  return amazonFees(amazonData, selling) + (amazonData.amazonPoints || 0) + sellingCost(selling);
}

/**
 * 目標の利益を残せる、実質仕入れ値の上限（円未満は切り捨て）
 * 利益率と最低利益額の両方があるときは、残す利益が多いほうに合わせる。
 * 目標を決めていないときと、Amazon価格が無いときは null。仕入れが 0円でも目標に届かないときはマイナスになる
 */
function purchaseLimit(amazonData, selling, target) {
  const { targetRate = null, minProfit = null } = target;
  if (!(amazonData.amazonPrice > 0) || (targetRate === null && minProfit === null)) return null;
  const rateProfit = Math.ceil((amazonData.amazonPrice * (targetRate || 0)) / 100 - 1e-6);
  return Math.floor(amazonData.amazonPrice - amazonDeductions(amazonData, selling) - Math.max(rateProfit, minProfit || 0));
}

/** 額の rate% を、1円・1pt 未満を切り捨てて出す（12.5% のような小数の率も使える） */
function floorPercent(amount, rate) {
  return Math.floor((amount * (rate || 0)) / 100 + 1e-6);
}

/**
 * Amazon のカテゴリが分かる前に使う仮のカテゴリ名（ページのタイトルから食品・飲料かどうかを推測する）
 */
function guessCategoryFromTitle(title) {
  // 「香水」「防水」「化粧水」「水着」「食品保存容器」などを食品にしない
  return /お茶(?![碗わ])|緑茶|麦茶|紅茶|ミネラルウォーター|天然水|炭酸水|飲料(?!用)|食品(?!用|保存|乾燥|容器|サンプル)|グルメ|スイーツ/.test(title || "") ? "食品" : "";
}

/**
 * 消費税率（%）。食品・飲料は軽減税率の 8%、お酒とそのほかは 10%
 * Amazon のカテゴリは「食品・飲料・お酒」のようにお酒も一緒なので、お酒かどうかは商品名で見分ける。
 * 迷うときは 10% にする（税抜価格が低く出て、ポイントと利益を多く見せないため）
 */
function consumptionTaxRate(categoryName, title) {
  const category = categoryName || "";
  if (!/食品|飲料|ドリンク|グルメ|お茶|ミネラルウォーター|炭酸水|Grocery/i.test(category)) return 10;
  if (/ノンアル|ビールテイスト/.test(title || "")) return 8;
  const name = `${title || ""}`.replace(/ワイングラス|ワインビネガー/g, "");
  const isAlcohol = /ビール|発泡酒|日本酒|清酒|純米|吟醸|焼酎|泡盛|梅酒|ワイン|シャンパン|ウイスキー|ウィスキー|ブランデー|ウォッカ|テキーラ|リキュール|チューハイ|酎ハイ|サワー缶|ハイボール|みりん(?!風)/.test(name);
  return isAlcohol ? 10 : 8;
}

/** 消費税を除いた税抜価格 */
function calculateTaxExcludedPrice(price, page) {
  if (!price || price <= 0) return 0;
  return Math.floor(price / (1 + consumptionTaxRate(page.categoryName, page.title) / 100));
}

function isRakutenSite(page) {
  return String(page.siteName || "").includes("楽天");
}

/**
 * ポイント計算の元になる税抜価格（クーポン適用後）を返す
 * - 楽天: クーポンを引いた税込価格から税抜価格を出す
 * - Yahoo!ショッピング等: 税抜価格からクーポン額を引く。
 *   2026-12 に注文確認画面で確かめた: 129,800円（税抜 118,000円）・クーポン 67,300円 → 付与の元は 50,700円（5% = 2,535pt）
 */
function calculatePointBasePrice(price, coupon, page) {
  if (!price || price <= 0) return 0;
  if (isRakutenSite(page)) return calculateTaxExcludedPrice(Math.max(0, price - coupon), page);
  return Math.max(0, calculateTaxExcludedPrice(price, page) - (coupon || 0));
}

/**
 * クーポン適用後のショップ獲得ポイントを計算する
 */
function calculateShopPoints(price, coupon, rawPoints, pointRate, page) {
  if (price <= 0) return 0;
  const base = calculatePointBasePrice(price, coupon, page);

  if (isRakutenSite(page)) {
    // 楽天カード通常分（1倍）は税込価格の 1%、その他の倍率分は税抜価格に対して付く
    const cardPoints = Math.floor(Math.max(0, price - coupon) * 0.01);
    const otherRate = Math.max(0, (pointRate || 1.0) - 1.0);
    return cardPoints + Math.floor(base * (otherRate / 100));
  }

  // Yahoo!ショッピング等: ページの獲得ポイント（クーポン前）を、ポイントの元になる税抜価格の比で縮める
  const fullBase = calculateTaxExcludedPrice(price, page);
  return fullBase > 0 ? Math.floor(rawPoints * (base / fullBase)) : 0;
}

/** 買う数をかけた商品の合計（税込） */
function getSubtotal(shopData) {
  return (shopData.price || 0) * (shopData.buyQuantity || 1);
}

/**
 * 円引きクーポンと%クーポンを合わせた割引額（商品の合計を超えない）
 * shopData.coupon は円引きの額だけを持ち、%クーポンは shopData.couponPercentRate に分けて持つ
 * （合算値を coupon に入れると、自動更新のたびに%クーポンが二重に引かれるため）
 */
function getTotalCoupon(shopData) {
  const subtotal = getSubtotal(shopData);
  return Math.min(subtotal, (shopData.coupon || 0) + floorPercent(subtotal, shopData.couponPercentRate));
}

/**
 * BtoB 卸サイトの 1 個あたり実質仕入れ値を計算する
 * - 税抜卸値に消費税（10% / 8%、端数切り捨て）を加えた税込額を算出
 * - 入数（1 点に含まれる個数）で割って 1 個あたりの税込単価を出し、1 個あたり送料を加算する
 */
function calculateWholesaleCost(wholesalePrice, taxRate, packSize, shippingPerUnit) {
  const exTax = Math.max(0, Math.round(Number(wholesalePrice) || 0));
  const rate = Number(taxRate) === 8 ? 8 : 10;
  const pack = Math.max(1, Math.floor(Number(packSize) || 1));
  const shipping = Math.max(0, Math.round(Number(shippingPerUnit) || 0));

  const taxAmount = Math.floor(exTax * (rate / 100));
  const taxIncludedTotal = exTax + taxAmount;
  const unitTaxIncluded = pack === 1 ? taxIncludedTotal : Math.round(taxIncludedTotal / pack);
  const unitExTax = pack === 1 ? exTax : Math.round(exTax / pack);
  const unitTax = unitTaxIncluded - unitExTax;
  const netCost = unitTaxIncluded + shipping;

  return {
    wholesalePrice: exTax,
    taxRate: rate,
    packSize: pack,
    shippingPerUnit: shipping,
    taxAmount,
    taxIncludedTotal,
    unitExTax,
    unitTax,
    unitTaxIncluded,
    netCost,
  };
}

/** 卸値が分かっているか（取引申請前で非公開の商品は null。手で 0 と入れたときは 0円の仕入れとして計算する） */
function hasWholesalePrice(shopData) {
  return shopData.wholesalePrice !== null && shopData.wholesalePrice !== undefined;
}

/**
 * ショップ側の税抜価格・獲得ポイント・追加ポイント・実質仕入れ値を計算し直して shopData に入れる
 * 仕入れの価格が分からないときは、実質仕入れ値を null にする（0円の仕入れとして利益を出さない）
 *
 * @param {Object} shopData - プロバイダーが抽出したデータ（price, coupon, couponPercentRate, rawPoints, pointRate, extraPointRate, shippingFee）と、
 *   サイドパネルで入れる数（buyQuantity: 買う数、listingCount: それで何出品できるか、unitsPerListing: 卸で1出品に入れる個数）
 * @param {Object} page - ページの情報（このファイルの先頭を参照）
 */
function recalculateShopData(shopData, page) {
  if (page.mode === "wholesale" || shopData.mode === "wholesale") {
    recalculateWholesale(shopData, page);
  } else if (page.siteName === "Amazon.co.jp") {
    recalculatePurchase(shopData);
  } else {
    recalculateShop(shopData, page);
  }
}

/** 卸サイト */
function recalculateWholesale(shopData, page) {
  const known = hasWholesalePrice(shopData);
  const taxRate = (shopData.taxRate === 8 || shopData.taxRate === 10)
    ? shopData.taxRate
    : (/食品|飲料|グルメ|Grocery/i.test(page.categoryName || "") ? 8 : 10);
  const calc = calculateWholesaleCost(shopData.wholesalePrice, taxRate, shopData.packSize || 1, shopData.shippingPerUnit || 0);
  shopData.wholesalePrice = known ? calc.wholesalePrice : null;
  shopData.price = shopData.wholesalePrice;
  shopData.taxRate = calc.taxRate;
  shopData.packSize = calc.packSize;
  shopData.shippingPerUnit = calc.shippingPerUnit;
  shopData.netCost = known ? calc.netCost * (shopData.unitsPerListing || 1) : null;
}

/** Amazon のページの「仕入れ想定」。入れた値だけで計算する */
function recalculatePurchase(shopData) {
  if (shopData.price === null || shopData.price === undefined) {
    shopData.points = 0;
    shopData.netCost = null;
    return;
  }
  const subtotal = getSubtotal(shopData);
  shopData.points = floorPercent(subtotal, shopData.pointRate);
  shopData.netCost = subtotal - shopData.points - getTotalCoupon(shopData) + (shopData.shippingFee || 0);
}

/** 楽天・Yahoo!ショッピングなどの小売サイト */
function recalculateShop(shopData, page) {
  const subtotal = getSubtotal(shopData);
  const totalCoupon = getTotalCoupon(shopData);
  const rawPoints = (shopData.rawPoints || 0) * (shopData.buyQuantity || 1);

  shopData.extraPointRate = shopData.extraPointRate ?? page.extraPointRateDefault ?? 0;
  shopData.taxExcludedPrice = calculatePointBasePrice(subtotal, totalCoupon, page);
  shopData.points = calculateShopPoints(subtotal, totalCoupon, rawPoints, shopData.pointRate, page);
  shopData.extraPoints = floorPercent(shopData.taxExcludedPrice, shopData.extraPointRate);
  if (!(shopData.price > 0)) { // ページから価格を読めなかった
    shopData.purchaseTotal = null;
    shopData.netCost = null;
    return;
  }
  shopData.purchaseTotal = subtotal - shopData.points - shopData.extraPoints - totalCoupon + (shopData.shippingFee || 0);
  // 何出品かに分けるときは、1出品あたりにする（端数は切り上げて、利益を多く見せない）
  shopData.netCost = Math.ceil(shopData.purchaseTotal / (shopData.listingCount || 1));
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    calculateProfit, normalizeSellingSettings, isSelfShipping, sellingCost, amazonFees, amazonPayout, amazonDeductions, purchaseLimit, floorPercent, guessCategoryFromTitle, consumptionTaxRate, calculateTaxExcludedPrice,
    calculateShopPoints, getSubtotal, getTotalCoupon, calculateWholesaleCost, hasWholesalePrice, recalculateShopData,
  };
}
