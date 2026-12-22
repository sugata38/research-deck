// ============================================================
// ResearchDeck - サイドパネル
// 開いているタブの商品ページから content.js が読み取った情報を受け取り、
// SP-API 経由の Amazon の情報と合わせて、利益・出品できるかどうか・販売数の目安を表示する。
// 表示はこのパネルの中だけで行い、ショッピングサイトのページには何も書き込まない。
// ============================================================

// 線のアイコン（絵文字は環境で見た目が変わるので使わない）
const REFRESH_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>`;
const GEAR_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EXTERNAL_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>`;

// JAN のチェックデジットの確かめ方は、ページ側と同じもの（BaseProvider）を使う
const janChecker = new BaseProvider(document);

// 表示中のタブの状態。タブを切り替えると入れ替わる
let currentAmazonData = null;
let provider = null; // ページ側のプロバイダーの表示用の情報（siteName など）と JAN の確認
let currentPageTitle = "";
let activeTabId = null;
let myWindowId = null;
let viewToken = 0; // 表示を切り替えるたびに増やす。古い取得結果で上書きしないために使う

// タブごとの表示結果。切り替えて戻ったときに、SP-API を呼び直さずに出す
const tabStates = new Map();
// タブごとの最後の shopData。同じページを読み直したときに、手で入れた値を引き継ぐ
const lastShopData = new Map();

/**
 * content.js が返したサイトの情報から、表示に使う provider を作る
 */
function makeProvider(site) {
  return {
    siteName: site.siteName,
    mode: site.mode || "retail",
    pointsName: site.pointsName,
    extraPointName: site.extraPointName,
    extraPointRateDefault: site.extraPointRateDefault || 0,
    dotClass: site.dotClass,
    isValidJanCode: (code) => janChecker.isValidJanCode(code),
  };
}

/** 現在のページが BtoB 卸サイトモードかどうか */
function isWholesaleMode(shopData) {
  return Boolean((provider && provider.mode === "wholesale") || (shopData && shopData.mode === "wholesale"));
}

/**
 * タブの商品ページから、商品の情報を読み取ってもらう（content.js が答える）
 * 対応していないページや、拡張機能を入れる前から開いていたタブでは null
 */
async function extractFromTab(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "RD_EXTRACT" });
    if (!response || !response.isDetail || !response.shopData || !response.site) return null;
    return response;
  } catch {
    return null;
  }
}

// ============================================================
// 2. 利益計算
// ============================================================

/**
 * 利益を計算する
 * 粗利益 = Amazon販売価格 - FBA手数料合計 - ポイント（出品者負担） - 実質仕入れ値
 * totalFees には、手数料とポイントを足した額を渡す（amazonDeductions）
 * Amazon価格が無いときと、仕入れ値をまだ入れていないとき（netCost が null）は、利益を出さない
 */
function calculateProfit(amazonPrice, totalFees, netCost) {
  if (!amazonPrice || amazonPrice <= 0 || netCost === null || netCost === undefined) {
    return { profit: null, profitRate: null };
  }

  const profit = amazonPrice - totalFees - netCost;
  const profitRate = (profit / amazonPrice) * 100;

  return {
    profit: Math.round(profit),
    profitRate: Math.round(profitRate * 10) / 10,
  };
}

/** Amazon価格から引くもの（手数料の合計とポイント）の合計 */
function amazonDeductions(amazonData) {
  return (amazonData.totalFees || 0) + (amazonData.amazonPoints || 0);
}

// ============================================================
// 3. UIの描画（ダッシュボードモーダル）
// ============================================================

/**
 * FBA月間保管手数料の計算内訳からツールチップに表示するテキストを生成する
 */
function generateStorageFeeTooltipText(details) {
  if (!details) return "";
  
  const sizeType = details.isStandardSize ? "標準サイズ" : "大型サイズ";
  const apparelText = details.isApparel ? " (アパレル判定)" : "";
  const seasonText = details.isQ4 ? "繁忙期 (10-12月)" : "通常期 (1-9月)";
  
  return `サイズ区分: ${sizeType}${apparelText}\n` +
         `梱包寸法: ${details.longestSide} × ${details.medianSide} × ${details.shortestSide} cm\n` +
         // 重量が Amazon のカタログに無いときは 0 になる。0 kg と出すと誤解されるので、取れなかったと出す
         `重量: ${details.weight > 0 ? `${details.weight} kg` : "Amazon に登録が無いため不明"}\n` +
         `算出体積: ${formatNumber(details.volume)} cm³\n` +
         `基準単価: ${details.baseRate.toFixed(3)}円 / 1,000cm³\n` +
         `適用時期: ${seasonText}\n` +
         `計算式: ${details.baseRate.toFixed(3)}円 × (${formatNumber(details.volume)} / 1,000)`;
}

/**
 * 数値を3桁ごとにカンマ区切りでフォーマットする
 */
function formatNumber(num) {
  if (num === null || num === undefined) return "---";
  return num.toLocaleString("ja-JP");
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

/**
 * 消費税を除いた税抜価格を計算する（税率は consumptionTaxRate）
 */
function calculateTaxExcludedPrice(price, categoryName) {
  if (!price || price <= 0) return 0;
  return Math.floor(price / (1 + consumptionTaxRate(categoryName, currentPageTitle) / 100));
}

/** 額の rate% を、1円・1pt 未満を切り捨てて出す（12.5% のような小数の率も使える） */
function floorPercent(amount, rate) {
  return Math.floor((amount * (rate || 0)) / 100 + 1e-6);
}

/**
 * ポイント計算の元になる税抜価格（クーポン適用後）を返す
 * - 楽天: クーポンを引いた税込価格から税抜価格を出す（従来どおり）
 * - Yahoo!ショッピング等: 税抜価格からクーポン額を引く。
 *   2026-12 に注文確認画面で確かめた: 129,800円（税抜 118,000円）・クーポン 67,300円 → 付与の元は 50,700円（5% = 2,535pt）
 */
function calculatePointBasePrice(price, coupon, categoryName) {
  if (!price || price <= 0) return 0;
  if (provider && provider.siteName.includes("楽天")) {
    return calculateTaxExcludedPrice(Math.max(0, price - coupon), categoryName);
  }
  return Math.max(0, calculateTaxExcludedPrice(price, categoryName) - (coupon || 0));
}

/**
 * クーポン適用後のショップ獲得ポイントを計算する
 */
function calculateShopPoints(price, coupon, rawPoints, pointRate, categoryName) {
  if (price <= 0) return 0;
  
  const discountedPrice = Math.max(0, price - coupon);
  
  if (provider && provider.siteName.includes("楽天")) {
    const taxExcludedPrice = calculateTaxExcludedPrice(discountedPrice, categoryName);
    
    // 楽天カード通常分（1倍） = 税込価格 * 1%
    const cardPoints = Math.floor(discountedPrice * 0.01);
    
    // その他倍率分 = 税抜価格 * (ポイント倍率 - 1)%
    const otherRate = Math.max(0, (pointRate || 1.0) - 1.0);
    const otherPoints = Math.floor(taxExcludedPrice * (otherRate / 100));
    
    return cardPoints + otherPoints;
  } else {
    // Yahoo!ショッピング等: ページの獲得ポイント（クーポン前）を、ポイントの元になる税抜価格の比で縮める
    const fullBase = calculateTaxExcludedPrice(price, categoryName);
    if (fullBase <= 0) return 0;
    const base = calculatePointBasePrice(price, coupon, categoryName);
    return Math.floor(rawPoints * (base / fullBase));
  }
}

/**
 * innerHTML に入れる文字列をエスケープする（ページや API から来た値は必ずこれを通す）
 */
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * https:// で始まる URL だけを返す（それ以外は null）。リンクの href に外部の値を入れるときに使う
 */
function safeHttpsUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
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
 * Amazon のカテゴリが分かる前に使う仮のカテゴリ名（ページのタイトルから食品・飲料かどうかを推測する）
 */
function guessCategoryFromTitle() {
  const pageTitle = currentPageTitle || "";
  // 「香水」「防水」「化粧水」「水着」「食品保存容器」などを食品にしない
  return /お茶(?![碗わ])|緑茶|麦茶|紅茶|ミネラルウォーター|天然水|炭酸水|飲料(?!用)|食品(?!用|保存|乾燥|容器|サンプル)|グルメ|スイーツ/.test(pageTitle) ? "食品" : "";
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

/**
 * ショップ側の税抜価格・獲得ポイント・追加ポイント・実質仕入れ値を計算し直して shopData に入れる
 *
 * @param {Object} shopData - プロバイダーが抽出したデータ（price, coupon, couponPercentRate, rawPoints, pointRate, extraPointRate, shippingFee）と、
 *   サイドパネルで入れる数（buyQuantity: 買う数、listingCount: それで何出品できるか、unitsPerListing: 卸で1出品に入れる個数）
 * @param {string} categoryName - Amazon のカテゴリ名。まだ分からなければ guessCategoryFromTitle() の値
 */
function recalculateShopData(shopData, categoryName) {
  if (isWholesaleMode(shopData)) {
    const rawExTax = shopData.wholesalePrice !== undefined ? shopData.wholesalePrice : (shopData.price || 0);
    const defaultTaxRate = (shopData.taxRate === 8 || shopData.taxRate === 10)
      ? shopData.taxRate
      : (categoryName && /食品|飲料|グルメ|Grocery/i.test(categoryName) ? 8 : 10);
    const calc = calculateWholesaleCost(
      rawExTax,
      defaultTaxRate,
      shopData.packSize || 1,
      shopData.shippingPerUnit || 0
    );
    shopData.wholesalePrice = calc.wholesalePrice;
    shopData.price = calc.wholesalePrice;
    shopData.taxRate = calc.taxRate;
    shopData.packSize = calc.packSize;
    shopData.shippingPerUnit = calc.shippingPerUnit;
    shopData.taxAmount = calc.taxAmount;
    shopData.taxIncludedTotal = calc.taxIncludedTotal;
    shopData.unitExTax = calc.unitExTax;
    shopData.unitTax = calc.unitTax;
    shopData.unitTaxIncluded = calc.unitTaxIncluded;
    shopData.taxExcludedPrice = calc.unitExTax;
    shopData.points = 0;
    shopData.extraPoints = 0;
    shopData.netCost = calc.netCost * (shopData.unitsPerListing || 1);
    return;
  }

  const subtotal = getSubtotal(shopData);
  const totalCoupon = getTotalCoupon(shopData);
  const shippingFee = shopData.shippingFee || 0;

  // Amazon のページの「仕入れ想定」は、入れた値だけで計算する。仕入れ値を入れるまでは出さない（0円の仕入れにしない）
  if (provider.siteName === "Amazon.co.jp") {
    if (shopData.price === null || shopData.price === undefined) {
      shopData.points = 0;
      shopData.netCost = null;
      return;
    }
    shopData.points = floorPercent(subtotal, shopData.pointRate);
    shopData.netCost = subtotal - shopData.points - totalCoupon + shippingFee;
    return;
  }

  shopData.extraPointRate = shopData.extraPointRate !== undefined ? shopData.extraPointRate : provider.extraPointRateDefault;
  shopData.taxExcludedPrice = calculatePointBasePrice(subtotal, totalCoupon, categoryName);
  shopData.points = calculateShopPoints(subtotal, totalCoupon, (shopData.rawPoints || 0) * (shopData.buyQuantity || 1), shopData.pointRate, categoryName);
  shopData.extraPoints = floorPercent(shopData.taxExcludedPrice, shopData.extraPointRate);
  shopData.purchaseTotal = subtotal - shopData.points - shopData.extraPoints - totalCoupon + shippingFee;
  // 何出品かに分けるときは、1出品あたりにする（端数は切り上げて、利益を多く見せない）
  shopData.netCost = Math.ceil(shopData.purchaseTotal / (shopData.listingCount || 1));
}

/**
 * 金額の表示（マイナスは「−¥1,078」）。計算には使わない
 */
function formatYen(value) {
  if (value === null || value === undefined) return "---";
  return value < 0 ? `−¥${formatNumber(-value)}` : `¥${formatNumber(value)}`;
}

/**
 * 引く額の表示（「−¥673」）。0 も「−¥0」と出す
 */
function formatMinusYen(value) {
  return `−¥${formatNumber(Math.abs(value || 0))}`;
}

function formatPercent(value) {
  if (value === null || value === undefined) return "---";
  return value < 0 ? `−${Math.abs(value)}%` : `${value}%`;
}

/**
 * 出品できるかどうかのバッジ
 */
function getListingStatusBadge(amazonData) {
  if (!amazonData) return "";

  const link = safeHttpsUrl(amazonData.approvalLink);

  if (amazonData.canSell === true) {
    return `<span class="rd-badge rd-badge-ok">出品できる</span>`;
  } else if (amazonData.requiresApproval === true) {
    if (link) {
      return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="rd-badge rd-badge-warn" title="セラーセントラルの出品申請のページを開きます">要申請（申請する）</a>`;
    } else {
      return `<span class="rd-badge rd-badge-warn">要申請</span>`;
    }
  } else if (amazonData.canSell === false) {
    return `<span class="rd-badge rd-badge-ng">出品できない</span>`;
  }

  return `<span class="rd-badge">出品の可否 不明</span>`;
}

/**
 * 読み直す・設定のボタン（右上に置く）
 * ロゴと「ResearchDeck」の名前は Chrome のサイドパネルの枠の見出しに出るので、パネルの中には出さない（同じものが2段並ぶため）
 */
function toolsHtml(showRefresh) {
  return `
    <div class="rd-tools">
      ${showRefresh ? `<button class="rd-sq-btn" id="rd-refresh-btn" type="button" title="ページを読み直す（JAN が出ないときなど）" aria-label="ページを読み直す">${REFRESH_ICON_SVG}</button>` : ""}
      <button class="rd-sq-btn" id="rd-settings-btn" type="button" title="設定を開く" aria-label="設定を開く">${GEAR_ICON_SVG}</button>
    </div>`;
}

function setupSettingsButton() {
  const settingsBtn = document.getElementById("rd-settings-btn");
  if (settingsBtn) {
    settingsBtn.addEventListener("click", () => {
      chrome.runtime.openOptionsPage();
    });
  }
}

/**
 * 商品ページを開いていないときの表示
 */
function renderEmpty(message) {
  const dashboard = document.getElementById("rd-dashboard");
  dashboard.innerHTML = `
    <main class="rd-scroll">
      <div class="rd-empty">${toolsHtml(false)}<div>${message}</div></div>
    </main>`;
  setupSettingsButton();
}

const EMPTY_MESSAGE = `楽天市場・楽天ブックス・楽天ビック・Yahoo!ショッピング・LOHACO・Amazon.co.jp の商品ページを開くと、ここに計算結果が出ます。<br><br>NETSEA・スーパーデリバリーなどの追加対応サイトは、右上の設定画面から使うサイトを有効にしてご利用ください。<br><br>商品ページを開いているのに出ないときは、そのページを読み込み直してください。`;

// たためる帯の開き具合（chrome.storage.local の rd_fold に置き、次に開いたときも同じにする）
let foldState = { fees: true, details: false };

function foldAttr(key) {
  return foldState[key] ? "open" : "";
}

function setupFolds(elements = document.querySelectorAll("#rd-dashboard details[data-fold]")) {
  elements.forEach((el) => {
    el.addEventListener("toggle", () => {
      const key = el.getAttribute("data-fold");
      if (foldState[key] === el.open) return;
      foldState = { ...foldState, [key]: el.open };
      chrome.storage.local.set({ rd_fold: foldState }).catch(() => {});
    });
  });
}

/**
 * コピーできる JAN・ASIN の中身
 */
function copyValueHtml(value) {
  return `${escapeHtml(value)}`;
}

/**
 * JAN が無いときの表示
 * Amazon のページでは、JAN はカタログ（SP-API）から取る。取り終えても無いのは、Amazon に JAN が登録されていないとき
 * （セット商品など。2026-12 に B0D53P8QL4 で、カタログの識別子が空なのを確かめた）なので、読み直しを勧めない。
 * ほかのサイトでは、ページから JAN を読めなかったときなので、読み直しを勧める。
 */
function missingJanHtml(shopData, amazonData) {
  if (needsVariantChoice(shopData)) {
    return `<span class="rd-missing" id="rd-copy-jan" data-copy="">未選択</span>`;
  }
  if (provider.siteName === "Amazon.co.jp") {
    if (!amazonData) {
      return `<span class="rd-missing" id="rd-copy-jan" data-copy="">---</span>`;
    }
    if (!amazonData.error) {
      return `<span class="rd-missing rd-missing-none" id="rd-copy-jan" data-copy="" data-tip="Amazon にこの商品の JAN が登録されていません（セット商品などに多いです）。楽天・Yahoo の検索ボタンは、商品名で探します。">なし</span>`;
    }
    return `<span class="rd-missing" id="rd-copy-jan" data-copy="" data-tip="Amazon のデータを取れなかったため、JAN が分かりません。">---</span>`;
  }
  return `<span class="rd-missing" id="rd-copy-jan" data-copy="" data-tip="JAN が見つかりませんでした。ページの読み込みが終わってから、右上の読み直すボタンを押してください。">見つかりません</span>`;
}

/** 色・サイズなどで JAN か価格が違うのに、まだどれも選ばれていないか */
function needsVariantChoice(shopData) {
  return Array.isArray(shopData.variants) && shopData.variants.length > 1 && shopData.selectedVariantIndex < 0;
}

/**
 * バリエーションを選ぶプルダウン（卸サイトと、色・サイズごとに JAN か価格が違う楽天の商品）
 */
function variantSelectorHtml(shopData) {
  if (!Array.isArray(shopData.variants) || shopData.variants.length <= 1) {
    return "";
  }
  const selectedIdx = Number.isInteger(shopData.selectedVariantIndex) ? shopData.selectedVariantIndex : 0;
  const options = shopData.variants.map((v, idx) => {
    const parts = [v.label || `バリエーション${idx + 1}`];
    const price = v.unitPriceExTax ?? v.price;
    if (price > 0) {
      parts.push(`¥${formatNumber(price)}`);
    }
    if (v.setQuantity > 1) {
      parts.push(`${formatNumber(v.setQuantity)}点`);
    }
    if (v.stockStatus === "out_of_stock") {
      parts.push("品切れ");
    }
    const text = parts.length > 1 ? `${parts[0]} — ${parts.slice(1).join(" / ")}` : parts[0];
    return `<option value="${idx}"${idx === selectedIdx ? " selected" : ""}>${escapeHtml(text)}</option>`;
  }).join("");

  return `
      <div class="rd-variant-wrap">
        <label class="rd-variant-label" for="rd-variant-select">バリエーション（${shopData.variants.length}件）</label>
        <select id="rd-variant-select" class="rd-variant-select">${needsVariantChoice(shopData) ? `<option value="" selected>選んでください</option>` : ""}${options}</select>
      </div>`;
}

/** 今の JAN で選ばれている ASIN（同じ JAN の別の商品に切り替えたとき）。切り替えていなければ null */
function chosenAsin(shopData) {
  return (shopData.janCode && shopData._asinByJan && shopData._asinByJan[shopData.janCode]) || null;
}

/**
 * 同じ JAN の Amazon の商品（単品・まとめ売りなど）が2件以上あるときに、どれと比べるかを選ぶプルダウン
 * Amazon のページでは、開いている商品そのものを見るので出さない（別の ASIN は「詳しいこと」のリンクから開く）
 */
function asinSelectorHtml(shopData) {
  const items = (shopData.janCode && shopData._janItems && shopData._janItems[shopData.janCode]) || [];
  if (provider.siteName === "Amazon.co.jp" || items.length <= 1) return "";
  const selected = chosenAsin(shopData) || items[0].asin;
  const options = items.map((item) =>
    `<option value="${escapeHtml(item.asin)}"${item.asin === selected ? " selected" : ""}>${escapeHtml(`${item.title || "商品名なし"}（${item.asin}）`)}</option>`
  ).join("");
  const quantityLabel = isWholesaleMode(shopData) ? "1出品の個数" : "買う数";
  return `
      <div class="rd-variant-wrap">
        <label class="rd-variant-label" for="rd-asin-select">比べる Amazon の商品（同じ JAN が${items.length}件）</label>
        <select id="rd-asin-select" class="rd-variant-select">${options}</select>
        <div class="rd-field-note">セットの数が違うときは、下の「${quantityLabel}」を合わせてください。</div>
      </div>`;
}

/**
 * 商品の名前と、JAN・ASIN（押すとコピー）
 */
function productHtml(shopData, amazonData) {
  const title = (amazonData && amazonData.title) || currentPageTitle || "";
  const jan = shopData.janCode || "";
  const asin = (amazonData && amazonData.asin) || "";
  const { shopLinks, amazonLinks } = searchLinks(shopData, amazonData);
  return `
    <section class="rd-product">
      <div class="rd-product-top">
        <div class="rd-title">${escapeHtml(title)}</div>
        ${toolsHtml(true)}
      </div>
      ${variantSelectorHtml(shopData)}
      <div class="rd-codes">
        <div class="rd-code-row">
          <span class="rd-code">JAN
            ${jan
              ? `<button type="button" class="rd-copy" id="rd-copy-jan" title="押すとコピーします" data-copy="${escapeHtml(jan)}">${copyValueHtml(jan)}</button>`
              : missingJanHtml(shopData, amazonData)}
          </span>
          ${shopLinks}
        </div>
        <div class="rd-code-row">
          <span class="rd-code">ASIN
            ${asin
              ? `<button type="button" class="rd-copy" id="rd-copy-asin" title="押すとコピーします" data-copy="${escapeHtml(asin)}">${copyValueHtml(asin)}</button>`
              : `<span id="rd-copy-asin" data-copy="">---</span>`}
          </span>
          ${amazonLinks}
        </div>
      </div>
      ${asinSelectorHtml(shopData)}
    </section>`;
}

/**
 * 結論の帯の地の色と、粗利の説明に添える言葉。粗利がプラスなら黒字（緑）、マイナスなら赤字（赤）
 * 帯には「黒字」「赤字」の文字を出さない（マイナスの記号と色で分かる）
 */
function verdictTone(profit) {
  if (profit === null || profit === undefined) return { cls: "", label: "利益を出せません" };
  return profit >= 0 ? { cls: "rd-gain", label: "黒字" } : { cls: "rd-loss", label: "赤字" };
}

function hasAmazonKey(shopData) {
  return Boolean((shopData.janCode && provider.isValidJanCode(shopData.janCode)) || shopData.asin);
}

function verdictWaitHtml(shopData, loading) {
  if (!loading && needsVariantChoice(shopData)) {
    return `<div class="rd-verdict-wait"><span>色・サイズなどによって JAN か価格が違います。上の「バリエーション」か商品ページで、仕入れるものを選んでください。</span></div>`;
  }
  return loading
    ? `<div class="rd-verdict-wait"><span class="rd-spinner"></span><span>Amazon のデータを取得しています…</span></div>`
    : `<div class="rd-verdict-wait"><span>JAN が見つからないため、Amazon の利益を出せません。ページの読み込みが終わってから、右上の読み直すボタンを押してください。</span></div>`;
}

/**
 * 結論の帯（粗利・利益率・出品できるか・主な数字）
 */
function verdictHtml(shopData, amazonData) {
  if (!amazonData) {
    return `<section class="rd-verdict" id="rd-verdict">${verdictWaitHtml(shopData, hasAmazonKey(shopData))}</section>`;
  }

  if (amazonData.error) {
    return `
    <section class="rd-verdict rd-verdict-error" id="rd-verdict">
      <div class="rd-verdict-top"><span class="rd-verdict-label">Amazon のデータを出せません</span></div>
      <div class="rd-verdict-wait" role="status">${amazonErrorText(amazonData)}</div>
    </section>`;
  }

  const profitData = calculateProfit(amazonData.amazonPrice, amazonDeductions(amazonData), shopData.netCost);
  const tone = verdictTone(profitData.profit);


  const salesHtml = salesCellHtml(shopData, amazonData);

  const variationBadge = amazonData.hasVariations
    ? `<span class="rd-badge rd-badge-amazon" data-tip="Amazon で複数のバリエーションがある商品です。&#10;月間販売の目安は、全バリエーションを合わせた数の場合があります。">バリエーション</span>`
    : "";

  const reasonsHtml = (amazonData.restrictionReasons && amazonData.restrictionReasons.length > 0)
    ? `<div class="rd-reasons">${amazonData.restrictionReasons.map((r) => escapeHtml(r)).join("<br>")}</div>`
    : "";

  return `
    <section class="rd-verdict ${tone.cls}${amazonData.feesPending ? " rd-pending" : ""}" id="rd-verdict">
      <div class="rd-hero-row">
        <span class="rd-hero" id="rd-amazon-profit" title="粗利益（${tone.label}）">${profitData.profit !== null ? formatYen(profitData.profit) : "---"}</span>
        <span class="rd-hero-sub ${profitRateClass(profitData.profitRate)}" id="rd-amazon-profit-rate" title="利益率">${profitRateText(profitData.profitRate, shopData.netCost)}</span>
        <div class="rd-badges">${getListingStatusBadge(amazonData)}${variationBadge}</div>
      </div>
      <div class="rd-grid3">
        <div class="rd-kv"><div class="rd-k"${keepaPriceTipAttr(amazonData.keepaStats)}>Amazon価格</div>${priceCellHtml(amazonData)}</div>
        <div class="rd-kv"><div class="rd-k">実質仕入れ値</div><div class="rd-v" id="rd-amazon-net-cost">${formatYen(shopData.netCost)}</div></div>
        <div class="rd-kv"><div class="rd-k" data-tip="Amazon価格から、販売手数料・FBA配送手数料・月間保管手数料と、ポイント（出品者負担）を引いた額です">入金額</div><div class="rd-v" id="rd-amazon-payout">${amazonData.payout !== null && amazonData.payout !== undefined ? formatYen(amazonData.payout) : "---"}</div></div>
        <div class="rd-kv"><div class="rd-k">月間販売の目安</div>${salesHtml}</div>
        <div class="rd-kv"><div class="rd-k">ランキング</div>${rankCellHtml(amazonData)}</div>
        <div class="rd-kv"><div class="rd-k"${keepaOfferCountTipAttr(amazonData.keepaStats)}>出品者（新品）</div><div class="rd-v">${amazonData.numberOfNewOffers !== null && amazonData.numberOfNewOffers !== undefined ? `${amazonData.numberOfNewOffers}人` : "---"}</div></div>
      </div>
      ${reasonsHtml}
    </section>`;
}

/** 利益率の文字。Amazon のページで仕入れ値をまだ入れていないときは、入れるように案内する */
function profitRateText(profitRate, netCost) {
  return netCost === null ? "仕入れ値を入れてください" : formatPercent(profitRate);
}

function profitRateClass(profitRate) {
  if (profitRate === null || profitRate === undefined) return "";
  return profitRate >= 0 ? "rd-gain-text" : "rd-loss-text";
}

/**
 * 入力欄を変えたあとに、結論の帯の実質仕入れ値・粗利・利益率・地の色を出し直す
 */
function paintProfit(amazonData, netCost) {
  const amazonNetCostEl = document.getElementById("rd-amazon-net-cost");
  if (amazonNetCostEl) amazonNetCostEl.textContent = formatYen(netCost);

  // Amazon のデータが無い・取れなかったときは、帯に粗利の欄が無い（価格が無いだけのときは「---」に戻す）
  if (!amazonData || amazonData.error) return;
  const profitData = calculateProfit(amazonData.amazonPrice, amazonDeductions(amazonData), netCost);
  const profitEl = document.getElementById("rd-amazon-profit");
  if (profitEl) profitEl.textContent = profitData.profit !== null ? formatYen(profitData.profit) : "---";
  const profitRateEl = document.getElementById("rd-amazon-profit-rate");
  if (profitRateEl) {
    profitRateEl.textContent = profitRateText(profitData.profitRate, netCost);
    profitRateEl.className = `rd-hero-sub ${profitRateClass(profitData.profitRate)}`;
  }
  const tone = verdictTone(profitData.profit);
  const verdictEl = document.getElementById("rd-verdict");
  if (verdictEl) verdictEl.className = `rd-verdict ${tone.cls}${amazonData.feesPending ? " rd-pending" : ""}`;
  // 「黒字」「赤字」の文字は出さない（金額のマイナスと色で分かるため）。マウスを乗せたときの説明にだけ入れる
  if (profitEl) profitEl.title = `粗利益（${tone.label}）`;
}

/**
 * ランキングから出した月間販売数の推定を、細かく見えすぎない数にする。
 * 上 2 桁だけにする（27,953 → 約2.8万個、274 → 約270個）
 */
function formatSalesEstimate(n) {
  if (n === 0) return "1個未満";
  if (n < 100) return `約${n}個`;
  const rounded = Number(n.toPrecision(2));
  if (rounded < 10000) return `約${formatNumber(rounded)}個`;
  return `約${Number((rounded / 10000).toPrecision(2))}万個`;
}

/**
 * Amazon 公式の過去1か月購入数（「◯点以上購入されました」/ Keepa monthlySold）の下限表記
 * 過大評価を避けるため、公式の下限をそのまま「100個〜」「1万個〜」と表示する
 */
function formatSalesLowerBound(n) {
  if (n >= 10000) {
    return `${Number((n / 10000).toPrecision(2))}万個〜`;
  }
  return `${formatNumber(n)}個〜`;
}

/**
 * 「ランキング」の欄。
 * 大分類ランキングのみがある通常商品と、小分類ランキングしか無い商品を区別して表示する。
 * Keepa の 30日平均ランキングがあるときはツールチップに添える。
 */
function rankCellHtml(amazonData) {
  const rank = amazonData.salesRank;
  const ks = amazonData.keepaStats;
  if (!rank) {
    if (ks && ks.avg30Rank > 0) {
      return `<div class="rd-v">---</div><div class="rd-src" data-tip="Keepa の 30 日平均ランキングです">30日平均 ${formatNumber(ks.avg30Rank)}位</div>`;
    }
    return `<div class="rd-v">---</div>`;
  }

  if (amazonData.salesRankType === "classification") {
    const subName = amazonData.salesRankCategory ? `: ${escapeHtml(amazonData.salesRankCategory)}` : "";
    const tip = `小分類カテゴリ${amazonData.salesRankCategory ? `（${amazonData.salesRankCategory}）` : ""}のランキングです。大分類のランキングが無いため、誤推定を防ぐ目的で月間販売数の目安は算出対象外にしています。`;
    return `<div class="rd-v"><span data-tip="${escapeHtml(tip)}">${formatNumber(rank)}位</span></div><div class="rd-src">小分類${subName}</div>`;
  }

  const tipParts = [];
  if (amazonData.salesRankCategory || amazonData.categoryName) {
    tipParts.push(`大分類: ${amazonData.salesRankCategory || amazonData.categoryName}`);
  }
  if (ks && ks.avg30Rank > 0) {
    tipParts.push(`Keepa 30日平均: ${formatNumber(ks.avg30Rank)}位`);
  }
  if (tipParts.length > 0) {
    return `<div class="rd-v"><span data-tip="${escapeHtml(tipParts.join("\n"))}">${formatNumber(rank)}位</span></div>`;
  }
  return `<div class="rd-v">${formatNumber(rank)}位</div>`;
}

/**
 * 「月間販売の目安」の欄。
 * 優先順位:
 * 1. Keepa から取得した Amazon 公式購入数（monthlySold） → 下限そのまま（例: 200個〜）
 * 2. Amazon 商品ページ上の公式購入数（monthlyBought） → 下限そのまま（例: 100個〜）
 * 3. Keepa の 30日平均ランキング・順位変動回数による算出 → 約◯個 / 1個未満
 * 4. SP-API 大分類ランキング＋実測係数による標準推定 → 約◯個 / 1個未満
 * 5. 小分類ランキングのみ → ---（過大推定防止のため算出対象外）
 */
function salesCellHtml(shopData, amazonData) {
  const n = amazonData.estimatedMonthlySales;
  const source = amazonData.salesEstimateSource;
  const ks = amazonData.keepaStats;
  const pageBought = (shopData && shopData.monthlyBought && shopData.monthlyBought.count > 0
    && shopData.asin && shopData.asin === amazonData.asin)
    ? shopData.monthlyBought
    : null;

  // 1. Keepa 公式購入数（楽天・Yahoo! ページ上でも Amazon 公式値を取得可能）
  if (source === "keepa_monthly_sold" && n !== null && n !== undefined && n > 0) {
    const tipParts = [
      `Keepa から取得した Amazon 公式の過去1か月購入数（${formatNumber(n)}点以上）です。実際はこれより多いことがあります。`,
    ];
    if (ks && ks.avg30Rank > 0) {
      tipParts.push(`Keepa 30日平均ランキング: ${formatNumber(ks.avg30Rank)}位`);
    }
    if (amazonData.salesEstimateStandard !== null && amazonData.salesEstimateStandard !== undefined) {
      tipParts.push(`参考（標準ランキング推定）: ${formatSalesEstimate(amazonData.salesEstimateStandard)}`);
    }
    return `<div class="rd-v"><span data-tip="${escapeHtml(tipParts.join("\n"))}">${formatSalesLowerBound(n)}</span></div><div class="rd-src">Keepa・公式</div>`;
  }

  // 2. Amazon 商品ページの公式購入数バッジ（公式値と推定値の矛盾を防ぎ、公式下限をそのまま表示）
  if (pageBought) {
    const tipParts = [
      `Amazon の商品ページに出ている「過去1か月で${formatNumber(pageBought.count)}点以上購入されました」を表示しています。実際はこれより多いことがあります。`,
    ];
    if (n !== null && n !== undefined) {
      tipParts.push(`参考（ランキング推定）: ${formatSalesEstimate(n)}`);
    }
    return `<div class="rd-v"><span id="rd-amazon-bought" data-tip="${escapeHtml(tipParts.join("\n"))}">${formatSalesLowerBound(pageBought.count)}</span></div><div class="rd-src">Amazon公式</div>`;
  }

  // 3. Keepa 統計データ（30日平均BSR・順位変動回数）による算出（概ね 50 個未満のロングテール帯）
  if ((source === "keepa_stats" || source === "keepa_no_drops") && n !== null && n !== undefined) {
    const tipParts = [];
    if (source === "keepa_no_drops") {
      tipParts.push("Keepa の集計で過去 90 日間のランキング上昇が 0 回のため、月間 1 個未満と判定しています。");
    } else {
      const detail = [];
      if (ks && ks.avg30Rank > 0) detail.push(`30日平均 ${formatNumber(ks.avg30Rank)}位`);
      else if (ks && ks.avg90Rank > 0) detail.push(`90日平均 ${formatNumber(ks.avg90Rank)}位`);
      if (ks && ks.drops30 !== null && ks.drops30 !== undefined) detail.push(`30日順位変動 ${ks.drops30}回`);
      if (ks && ks.drops90 !== null && ks.drops90 !== undefined) detail.push(`90日 ${ks.drops90}回`);
      tipParts.push(`Keepa の統計データ（${detail.join("・")}）と実測係数から算出した目安です。`);
      if (amazonData.salesEstimateDefaultCategory) {
        tipParts.push("このカテゴリに専用の係数が無いため、控えめな既定の係数で出しています。");
      }
    }
    const band = amazonData.salesEstimateConfidence
      ? ` <small data-tip="ランキングの位置です（上位は1,000位以内、中位は1万位以内）。推定の当たり具合を示すものではありません">${escapeHtml(amazonData.salesEstimateConfidence)}</small>`
      : "";
    return `<div class="rd-v"><span data-tip="${escapeHtml(tipParts.join("\n"))}">${formatSalesEstimate(n)}</span>${band}</div><div class="rd-src">Keepa 30日平均</div>`;
  }

  // 4. 小分類ランキングのみ（過大推定による仕入れミスを防ぐため算出対象外）
  if (amazonData.salesEstimateExcludedReason === "classification_only") {
    const tip = "Amazon の大分類ランキングが無く小分類ランキングのみのため、過大推定による仕入れミスを防ぐ目的で算出対象外にしています。";
    return `<div class="rd-v"><span data-tip="${escapeHtml(tip)}">---</span></div><div class="rd-src">小分類のみ</div>`;
  }

  // 5. SP-API 標準推定（大分類ランキング＋実測係数）
  if (n !== null && n !== undefined) {
    const rank = amazonData.salesRank ? `大分類ランキング ${formatNumber(amazonData.salesRank)}位` : "ランキング";
    const cat = amazonData.salesEstimateCategoryUsed || amazonData.categoryName;
    const tipParts = [
      `${rank}${cat ? `（${cat}）` : ""}から、実測データに基づく係数で推定しています。実際の販売数とはずれることがあります。`,
    ];
    if (amazonData.salesEstimateDefaultCategory) {
      tipParts.push("このカテゴリに専用の係数が無いため、控えめな既定の係数で出しています。");
    }
    if (amazonData.keepaFallbackReason === "NO_TOKENS") {
      tipParts.push("Keepa のトークンが不足しているため、標準のランキング推定で表示しています。");
    } else if (amazonData.keepaFallbackReason === "INVALID_KEY") {
      tipParts.push("Keepa API キーが無効のため、標準のランキング推定で表示しています。設定画面で確認してください。");
    }
    const band = amazonData.salesEstimateConfidence
      ? ` <small data-tip="ランキングの位置です（上位は1,000位以内、中位は1万位以内）。推定の当たり具合を示すものではありません">${escapeHtml(amazonData.salesEstimateConfidence)}</small>`
      : "";
    return `<div class="rd-v"><span data-tip="${escapeHtml(tipParts.join("\n"))}">${formatSalesEstimate(n)}</span>${band}</div>`;
  }

  return '<div class="rd-v">---</div>';
}

/**
 * Amazon のデータを取れなかった理由の文（連携していない・連携が切れた・見つからないなど）
 */
function amazonErrorText(amazonData) {
  return amazonData.error === "PRODUCT_NOT_FOUND"
    ? "Amazon に該当する商品が見つかりませんでした。"
    : amazonData.error === "SP-API_NOT_CONFIGURED"
    ? "Amazon と連携していません。右上の設定から設定画面を開き、「Amazonと連携する」を押してください。"
    : amazonData.error === "SP-API_REAUTH_REQUIRED"
    ? "Amazon との連携が切れています。右上の設定から設定画面を開き、もう一度「Amazonと連携する」を押してください。"
    : amazonData.error === "SP-API_INVITE_INVALID"
    ? "招待コードが無効になっています。右上の設定から設定画面を開き、新しい招待コードを入れて「連携し直す」を押してください。"
    : `価格を取得できませんでした: ${escapeHtml(amazonData.error || amazonData.pricingError)}`;
}

/**
 * Amazon 直販が新品相場より大幅に高値放置（+15% 以上）されているか判定する
 * 1トークンモード（buybox=1 なし）で高値放置の直販を「カートを奪う直販」と誤認するのを防ぐ
 */
function isAmazonDirectOverpriced(amazonData, ks) {
  if (!ks) return false;
  const directRef = ks.avg90AmazonPrice > 0 ? ks.avg90AmazonPrice
    : (ks.avg30AmazonPrice > 0 ? ks.avg30AmazonPrice : null);
  const marketRef = ks.avg90NewPrice > 0 ? ks.avg90NewPrice
    : (ks.avg30NewPrice > 0 ? ks.avg30NewPrice
      : (amazonData && amazonData.amazonPrice > 0 ? amazonData.amazonPrice : null));
  return Boolean(directRef > 0 && marketRef > 0 && directRef >= marketRef * 1.15);
}

/**
 * Keepa の 30日・90日平均価格（カート・Amazon直販・新品最安値）と直販/カート統計のツールチップ属性を作る
 */
function keepaPriceTipAttr(ks) {
  if (!ks) return "";
  const priceLines = [];
  let hasBuyBoxPrice = false;
  let hasNewPrice = false;
  const row = (label, buyBoxP, direct, newP) => {
    const parts = [];
    if (buyBoxP > 0) {
      parts.push(`カート ¥${formatNumber(buyBoxP)}`);
      hasBuyBoxPrice = true;
    }
    if (direct > 0) parts.push(`直販 ¥${formatNumber(direct)}`);
    if (newP > 0) {
      parts.push(`新品 ¥${formatNumber(newP)}`);
      hasNewPrice = true;
    }
    if (parts.length > 0) priceLines.push(`${label}: ${parts.join(" / ")}`);
  };
  row("30日平均", ks.avg30BuyBoxPrice, ks.avg30AmazonPrice, ks.avg30NewPrice);
  row("90日平均", ks.avg90BuyBoxPrice, ks.avg90AmazonPrice, ks.avg90NewPrice);

  const lines = [...priceLines];
  if (typeof ks.amazonBuyBoxWinRate90 === "number" && ks.amazonBuyBoxWinRate90 >= 0) {
    lines.push(`Amazonカート取得率(90日): ${ks.amazonBuyBoxWinRate90}%`);
  }
  const stockParts = [];
  if (typeof ks.amazonInStockRate30 === "number" && ks.amazonInStockRate30 >= 0) {
    stockParts.push(`30日 ${ks.amazonInStockRate30}%`);
  }
  if (typeof ks.amazonInStockRate90 === "number" && ks.amazonInStockRate90 >= 0) {
    stockParts.push(`90日 ${ks.amazonInStockRate90}%`);
  }
  if (stockParts.length > 0) {
    lines.push(`直販の在庫率: ${stockParts.join(" / ")}`);
  }
  if (lines.length === 0) return "";
  const note = hasBuyBoxPrice && hasNewPrice
    ? "※Keepa 統計。カート平均は送料込み、新品平均は送料別です"
    : hasBuyBoxPrice
    ? "※Keepa 統計。カート平均は送料込みの価格です"
    : hasNewPrice
    ? "※Keepa 統計。新品平均は送料別の価格です"
    : "※Keepa 統計";
  lines.push(note);
  return ` data-tip="${escapeHtml(lines.join("\n"))}"`;
}

/**
 * Keepa の 30日・90日新品出品者数平均（COUNT_NEW）およびカート獲得状況のツールチップ属性を作る
 */
function keepaOfferCountTipAttr(ks) {
  if (!ks) return "";
  const lines = [];
  if (typeof ks.avg30NewOfferCount === "number" && ks.avg30NewOfferCount >= 0) {
    lines.push(`30日平均: ${formatNumber(ks.avg30NewOfferCount)}人`);
  }
  if (typeof ks.avg90NewOfferCount === "number" && ks.avg90NewOfferCount >= 0) {
    lines.push(`90日平均: ${formatNumber(ks.avg90NewOfferCount)}人`);
  }
  if (typeof ks.buyBoxSellerCount90 === "number" && ks.buyBoxSellerCount90 > 0) {
    const topText = typeof ks.buyBoxTopSellerShare90 === "number" ? `（最多 ${ks.buyBoxTopSellerShare90}%）` : "";
    lines.push(`90日カート獲得者: ${formatNumber(ks.buyBoxSellerCount90)}人${topText}`);
  }
  if (lines.length === 0) return "";
  lines.push("※Keepa 統計（新品出品者数の平均）");
  return ` data-tip="${escapeHtml(lines.join("\n"))}"`;
}

/**
 * 現在の Amazon 価格が Keepa の平均価格より大幅に高いとき（一時高騰の罠）に注意文を返す
 * 送料込みのカート平均を最優先し、未取得時は高値放置でない直販平均→新品平均の順に比較する
 * +25% 以上かつ +1,000円以上の乖離のみ警告する
 */
function keepaPriceSurgeAlert(amazonData) {
  const price = amazonData && amazonData.amazonPrice;
  const ks = amazonData && amazonData.keepaStats;
  if (!(price > 0) || !ks) return null;

  const directOverpriced = isAmazonDirectOverpriced(amazonData, ks);
  const ref = ks.avg90BuyBoxPrice > 0 ? { price: ks.avg90BuyBoxPrice, label: "カート 90日平均" }
    : ks.avg30BuyBoxPrice > 0 ? { price: ks.avg30BuyBoxPrice, label: "カート 30日平均" }
    : (!directOverpriced && ks.avg90AmazonPrice > 0) ? { price: ks.avg90AmazonPrice, label: "直販 90日平均" }
    : (!directOverpriced && ks.avg30AmazonPrice > 0) ? { price: ks.avg30AmazonPrice, label: "直販 30日平均" }
    : ks.avg90NewPrice > 0 ? { price: ks.avg90NewPrice, label: "新品 90日平均（送料別）" }
    : ks.avg30NewPrice > 0 ? { price: ks.avg30NewPrice, label: "新品 30日平均（送料別）" }
    : null;
  if (!ref) return null;

  const diff = price - ref.price;
  if (diff >= 1000 && price >= ref.price * 1.25) {
    return `現在のAmazon価格（¥${formatNumber(price)}）は、Keepa の${ref.label}（¥${formatNumber(ref.price)}）より大幅に高くなっています。一時的な高騰の可能性があるため、仕入れ前に価格推移を確認してください。`;
  }
  return null;
}

/**
 * 現在 Amazon 直販が切れている（またはカートを取っていない）が、過去に Amazon が強く入っていたとき（直販復活リスク）に注意文を返す
 * - カート詳細モード（buybox=1）時: 過去90日の Amazon カート取得率 >= 50% で厳密判定（高値放置 0% の誤報を完全に排除）
 * - 標準モード（1トークン）時: 過去90日（欠損時30日）直販在庫率 >= 50% かつ直販が高値放置（+15%以上）でない場合のみ警告
 */
function keepaAmazonRestockAlert(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return null;
  // 現在すでに直販がいる場合は復活リスクの対象外
  if (amazonData.amazonDirectPrice > 0 || amazonData.priceSource === "Amazon直販") return null;
  // 出品内訳が取得できていない（FBA・FBM もともに無し）場合は誤報防止のためスキップ
  if (!(amazonData.fbaLowestPrice > 0 || amazonData.fbmLowestPrice > 0)) return null;

  // カート詳細取得済み（buybox=1）のときは、在庫率ではなく実際の Amazon カート取得率で判定する
  if (typeof ks.amazonBuyBoxWinRate90 === "number" && ks.amazonBuyBoxWinRate90 >= 0) {
    if (ks.amazonBuyBoxWinRate90 >= 50) {
      return `現在 Amazon 直販はカートを取っていませんが、Keepa の過去90日の Amazon カート取得率は ${ks.amazonBuyBoxWinRate90}% です。直販が復活してカートを奪われる可能性があるため、仕入れ前に推移を確認してください。`;
    }
    return null;
  }

  // 1トークンモード時は、直販が新品相場より大幅に高値放置されている商品を誤検知から除外する
  if (isAmazonDirectOverpriced(amazonData, ks)) return null;

  const ref = (typeof ks.amazonInStockRate90 === "number" && ks.amazonInStockRate90 >= 0)
    ? { rate: ks.amazonInStockRate90, label: "過去90日" }
    : ((typeof ks.amazonInStockRate30 === "number" && ks.amazonInStockRate30 >= 0)
        ? { rate: ks.amazonInStockRate30, label: "過去30日" }
        : null);
  if (!ref) return null;

  if (ref.rate >= 50) {
    return `現在 Amazon 直販は切れていますが、Keepa の${ref.label}の直販在庫率は ${ref.rate}% です。直販が復活してカートを奪われる可能性があるため、仕入れ前に推移を確認してください。`;
  }
  return null;
}

/**
 * 過去90日のカートを Amazon 以外の 1 社が 80% 以上独占しているとき（メーカー直販・相乗り厳禁リスク）に注意文を返す
 */
function keepaExclusiveSellerAlert(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return null;
  if (ks.buyBoxTopSellerIsAmazon !== false) return null;
  if (typeof ks.buyBoxTopSellerShare90 !== "number" || ks.buyBoxTopSellerShare90 < 80) return null;

  const countText = (typeof ks.buyBoxSellerCount90 === "number" && ks.buyBoxSellerCount90 > 0)
    ? `（獲得者 ${formatNumber(ks.buyBoxSellerCount90)}人）`
    : "";
  return `過去90日のカート獲得を Amazon 以外の 1 社が ${ks.buyBoxTopSellerShare90}% 独占しています${countText}。メーカー直販や正規代理店の独占商品（相乗りリスク・カートが回りにくい）の可能性があるため、仕入れ前に出品者を確認してください。`;
}

/**
 * カート（Buy Box）が長期間または現在消失しているとき（カート剥奪による回転低下リスク）に注意文を返す
 */
function keepaBuyBoxLostAlert(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return null;

  const oos90 = (typeof ks.buyBoxOosRate90 === "number" && ks.buyBoxOosRate90 >= 0) ? ks.buyBoxOosRate90 : null;
  if (oos90 !== null && oos90 >= 50) {
    return `過去90日のうち ${oos90}% の期間でカート（Buy Box）が消失しています。カートが取れない商品は売れ行きが大きく落ちるため、仕入れ前に推移を確認してください。`;
  }
  if (ks.buyBoxIsUnqualified === true) {
    return "現在カート（Buy Box）が消失しています。価格高騰などによりカートが外れている可能性があるため、仕入れ前に商品ページと推移を確認してください。";
  }
  return null;
}

/**
 * 現在の新品出品者数が Keepa の平均出品者数より急増しているとき（値崩れの前兆）に注意文を返す
 * 少人数の日常ブレによる誤報を防ぐため、平均 1 人以上を前提に「1.5倍以上 かつ +5人以上」の複合条件で判定する
 */
function keepaOfferSurgeAlert(amazonData) {
  const current = amazonData && amazonData.numberOfNewOffers;
  const ks = amazonData && amazonData.keepaStats;
  if (typeof current !== "number" || current <= 0 || !ks) return null;

  const ref = (typeof ks.avg90NewOfferCount === "number" && ks.avg90NewOfferCount >= 1)
    ? { count: ks.avg90NewOfferCount, label: "90日平均" }
    : ((typeof ks.avg30NewOfferCount === "number" && ks.avg30NewOfferCount >= 1)
        ? { count: ks.avg30NewOfferCount, label: "30日平均" }
        : null);
  if (!ref) return null;

  const diff = current - ref.count;
  if (diff >= 5 && current >= ref.count * 1.5) {
    return `新品出品者数（${formatNumber(current)}人）が、Keepa の${ref.label}（${formatNumber(ref.count)}人）より急増しています。価格競争による値崩れの可能性があるため、仕入れ前に出品者推移を確認してください。`;
  }
  return null;
}

/**
 * Amazon の応答の注意（価格だけ取れなかった・手数料が概算・価格の出し方の代わり・Keepa リスク検知の注意）
 * Amazon のデータそのものを取れなかったとき（error）は、結論の帯の中に出す
 */
function alertsHtml(amazonData) {
  if (!amazonData) return "";
  const alerts = [];
  if (!amazonData.error && amazonData.pricingError) alerts.push(amazonErrorText(amazonData));
  // 手数料を取得できず概算にしたときの警告（利益が多めに見えるのを防ぐ）
  if (amazonData.feesError) alerts.push(escapeHtml(amazonData.feesError));
  if (amazonData.priceFallbackNote) alerts.push(escapeHtml(amazonData.priceFallbackNote));
  if (!amazonData.error) {
    const surgeAlert = keepaPriceSurgeAlert(amazonData);
    if (surgeAlert) alerts.push(escapeHtml(surgeAlert));
    const restockAlert = keepaAmazonRestockAlert(amazonData);
    if (restockAlert) alerts.push(escapeHtml(restockAlert));
    const exclusiveAlert = keepaExclusiveSellerAlert(amazonData);
    if (exclusiveAlert) alerts.push(escapeHtml(exclusiveAlert));
    const buyBoxLostAlert = keepaBuyBoxLostAlert(amazonData);
    if (buyBoxLostAlert) alerts.push(escapeHtml(buyBoxLostAlert));
    const offerSurgeAlert = keepaOfferSurgeAlert(amazonData);
    if (offerSurgeAlert) alerts.push(escapeHtml(offerSurgeAlert));
  }
  return alerts.map((text) => `<div class="rd-alert" role="status">${text}</div>`).join("");
}

/**
 * 数を入れる欄（−・欄・単位・+）
 */
function stepperHtml({ label, inputId, minusId, plusId, value, step, min = 0, max, unit, title, buttons = true, placeholder = "" }) {
  return `
    <div class="rd-field">
      <div class="rd-field-label">${label}</div>
      <div class="rd-stepper${buttons ? "" : " rd-stepper-plain"}">
        ${buttons ? `<button class="rd-spinner-btn" id="${minusId}" type="button" aria-label="${label}を減らす">−</button>` : ""}
        <input type="number" inputmode="decimal" id="${inputId}" min="${min}"${max !== undefined ? ` max="${max}"` : ""} step="${step}" value="${value}"${placeholder ? ` placeholder="${placeholder}"` : ""} class="rd-number-input" title="${title}" aria-label="${label}" />
        <span class="rd-unit">${unit}</span>
        ${buttons ? `<button class="rd-spinner-btn" id="${plusId}" type="button" aria-label="${label}を増やす">+</button>` : ""}
      </div>
    </div>`;
}

/**
 * 追加ポイントの行の説明（「税抜 ¥12,545 の 50%」）
 */
function extraPointNoteText(taxExcludedPrice, extraPointRate) {
  return `税抜 ¥${formatNumber(taxExcludedPrice)} の ${extraPointRate || 0}%`;
}

/** 送料の欄（ページから読めなかったときは空にして「不明」と出す） */
function shippingFeeStepperHtml(shopData) {
  return stepperHtml({ label: "送料", inputId: "rd-input-shipping-fee", value: shopData.shippingFee ?? "", step: 10, unit: "円", title: "買うもの全部での送料の合計（税込）を入れます", buttons: false, placeholder: "不明" });
}

function priceNoteText(shopData) {
  return shopData.buyQuantity > 1 ? `¥${formatNumber(shopData.price)} × ${shopData.buyQuantity}` : "";
}

function shippingNoteText(shopData) {
  return shopData.shippingFee === null || shopData.shippingFee === undefined ? "読み取れないため 0円で計算" : "";
}

/**
 * 仕入れ条件（ショップのページ）: 入力欄と、実質仕入れ値の内訳
 */
function shopSectionHtml(shopData) {
  const isRakuten = provider.siteName.includes("楽天");
  return `
    <div class="rd-band"><span>仕入れ条件</span><span class="rd-band-note">${escapeHtml(provider.siteName)}</span></div>
    <section class="rd-sec">
      <div class="rd-grid2">
        ${isRakuten ? stepperHtml({ label: "ポイント倍率", inputId: "rd-input-point-rate", minusId: "rd-point-rate-minus", plusId: "rd-point-rate-plus", value: shopData.pointRate || 1.0, step: 0.1, max: 100, unit: "倍", title: "楽天市場のポイント倍率を設定します" }) : ""}
        ${stepperHtml({ label: escapeHtml(provider.extraPointName), inputId: "rd-input-extra-point", minusId: "rd-extra-point-minus", plusId: "rd-extra-point-plus", value: shopData.extraPointRate || 0, step: 1, max: 100, unit: "%", title: "ポイント付与の対象の「税抜価格」に対して計算します" })}
        ${stepperHtml({ label: "クーポン", inputId: "rd-input-coupon", minusId: "rd-coupon-minus", plusId: "rd-coupon-plus", value: shopData.coupon || 0, step: 100, unit: "円", title: "クーポンの割引額を調整できます", buttons: false })}
        ${stepperHtml({ label: "クーポン", inputId: "rd-input-coupon-percent", minusId: "rd-coupon-percent-minus", plusId: "rd-coupon-percent-plus", value: shopData.couponPercentRate || 0, step: 1, max: 100, unit: "%", title: "割引率で指定するクーポンを設定できます" })}
        ${shippingFeeStepperHtml(shopData)}
        ${stepperHtml({ label: "買う数", inputId: "rd-input-buy-quantity", minusId: "rd-buy-quantity-minus", plusId: "rd-buy-quantity-plus", value: shopData.buyQuantity || 1, step: 1, min: 1, max: 1000, unit: "点", title: "このページの商品を買う数（Amazon が3個セットで、ここが単品なら 3）" })}
        ${stepperHtml({ label: "出品できる数", inputId: "rd-input-listing-count", minusId: "rd-listing-count-minus", plusId: "rd-listing-count-plus", value: shopData.listingCount || 1, step: 1, min: 1, max: 1000, unit: "出品", title: "買ったもので Amazon に何出品できるか（ここが3個セットで、Amazon が単品なら 3）" })}
      </div>
      <div class="rd-rows">
        <div class="rd-r"><span class="rd-k">価格（税込）<small id="rd-price-note">${priceNoteText(shopData)}</small></span><span class="rd-v" id="rd-rakuten-price">¥${formatNumber(getSubtotal(shopData))}</span></div>
        <div class="rd-r"><span class="rd-k">${escapeHtml(provider.pointsName)}</span><span class="rd-v" id="rd-rakuten-points">−${formatNumber(Math.abs(shopData.points))}pt</span></div>
        <div class="rd-r"><span class="rd-k">${escapeHtml(provider.extraPointName)}<small id="rd-tax-excluded-info">${extraPointNoteText(shopData.taxExcludedPrice, shopData.extraPointRate)}</small></span><span class="rd-v" id="rd-extra-points-display">−${formatNumber(Math.abs(shopData.extraPoints || 0))}pt</span></div>
        <div class="rd-r"><span class="rd-k">クーポン</span><span class="rd-v" id="rd-coupon-total">${formatMinusYen(getTotalCoupon(shopData))}</span></div>
        <div class="rd-r"><span class="rd-k">送料<small id="rd-shipping-fee-note">${shippingNoteText(shopData)}</small></span><span class="rd-v" id="rd-shipping-fee-display">+¥${formatNumber(shopData.shippingFee || 0)}</span></div>
        <div class="rd-r" id="rd-purchase-total-row"${shopData.listingCount > 1 ? "" : " hidden"}><span class="rd-k">合計<small id="rd-purchase-total-note">÷ ${shopData.listingCount || 1}出品</small></span><span class="rd-v" id="rd-purchase-total">${formatYen(shopData.purchaseTotal)}</span></div>
        <div class="rd-r rd-total"><span class="rd-k">実質仕入れ値</span><span class="rd-v" id="rd-rakuten-net-cost">${formatYen(shopData.netCost)}</span></div>
      </div>
    </section>`;
}

function unitsNoteText(shopData, calc) {
  return shopData.unitsPerListing > 1 ? `¥${formatNumber(calc.netCost)} × ${shopData.unitsPerListing}` : "";
}

/**
 * 仕入れ条件（BtoB 卸サイト専用）: 税抜卸値・消費税率（10%/8%）・入数・1個あたり送料と内訳
 */
function wholesaleSectionHtml(shopData) {
  const calc = calculateWholesaleCost(
    shopData.wholesalePrice !== undefined ? shopData.wholesalePrice : shopData.price,
    shopData.taxRate,
    shopData.packSize,
    shopData.shippingPerUnit
  );
  const packNote = calc.packSize > 1 ? `¥${formatNumber(calc.wholesalePrice)} ÷ ${calc.packSize}` : "";
  const lotNoteHtml = (shopData.setQuantity > 1)
    ? `<div class="rd-r"><span class="rd-k">発注ロット</span><span class="rd-v">${formatNumber(shopData.setQuantity)}点${shopData.setPriceIncTax > 0 ? `（セット税込 ¥${formatNumber(shopData.setPriceIncTax)}）` : (shopData.setPriceExTax > 0 ? `（セット税抜 ¥${formatNumber(shopData.setPriceExTax)}）` : "")}</span></div>`
    : "";
  const stockHtml = shopData.stockStatus === "out_of_stock"
    ? `<div class="rd-r"><span class="rd-k">在庫状況</span><span class="rd-v rd-loss-text">${escapeHtml(shopData.stockText || "品切れ中")}</span></div>`
    : (shopData.stockStatus === "low_stock"
        ? `<div class="rd-r"><span class="rd-k">在庫状況</span><span class="rd-v">${escapeHtml(shopData.stockText || "残りわずか")}</span></div>`
        : "");
  const priceHiddenHtml = shopData.priceHidden
    ? `<div class="rd-wholesale-note">この商品は卸価格が非公開です。税抜卸値を手動で入力すると利益を計算できます。</div>`
    : "";

  return `
    <div class="rd-band"><span>仕入れ条件（卸）</span><span class="rd-band-note">${escapeHtml(provider.siteName)}</span></div>
    <section class="rd-sec">
      ${priceHiddenHtml}
      <div class="rd-grid2">
        ${stepperHtml({ label: "税抜卸値", inputId: "rd-input-wholesale-price", minusId: "rd-wholesale-price-minus", plusId: "rd-wholesale-price-plus", value: calc.wholesalePrice, step: 10, min: 0, unit: "円", title: "1点あたりの税抜卸値（下代）を調整できます", buttons: false })}
        <div class="rd-field">
          <div class="rd-field-label" id="rd-wholesale-tax-label">消費税</div>
          <div class="rd-tax-segment" role="radiogroup" aria-labelledby="rd-wholesale-tax-label">
            <label><input type="radio" name="rd-wholesale-tax" value="10"${calc.taxRate === 10 ? " checked" : ""}><span>10%</span></label>
            <label><input type="radio" name="rd-wholesale-tax" value="8"${calc.taxRate === 8 ? " checked" : ""}><span>8%</span></label>
          </div>
        </div>
        ${stepperHtml({ label: "入数", inputId: "rd-input-pack-size", minusId: "rd-pack-size-minus", plusId: "rd-pack-size-plus", value: calc.packSize, step: 1, min: 1, max: 1000, unit: "個", title: "セット商品を1個単価に換算するときの割る数（例: 6個入りなら 6）" })}
        ${stepperHtml({ label: "1個あたり送料", inputId: "rd-input-shipping", minusId: "rd-shipping-minus", plusId: "rd-shipping-plus", value: calc.shippingPerUnit, step: 10, min: 0, unit: "円", title: "1個あたりの按分送料（税込）を入力します", buttons: false })}
        ${stepperHtml({ label: "1出品の個数", inputId: "rd-input-units-per-listing", minusId: "rd-units-per-listing-minus", plusId: "rd-units-per-listing-plus", value: shopData.unitsPerListing || 1, step: 1, min: 1, max: 1000, unit: "個", title: "Amazon の1出品に入れる個数（3個セットの ASIN なら 3）" })}
      </div>
      <div class="rd-rows">
        <div class="rd-r"><span class="rd-k">税抜卸値（1個）<small id="rd-wholesale-pack-note">${escapeHtml(packNote)}</small></span><span class="rd-v" id="rd-wholesale-unit-ex">¥${formatNumber(calc.unitExTax)}</span></div>
        <div class="rd-r"><span class="rd-k">消費税（<span id="rd-wholesale-tax-rate-label">${calc.taxRate}</span>%）</span><span class="rd-v" id="rd-wholesale-tax">+¥${formatNumber(calc.unitTax)}</span></div>
        <div class="rd-r"><span class="rd-k">1個あたり送料</span><span class="rd-v" id="rd-wholesale-shipping-display">+¥${formatNumber(calc.shippingPerUnit)}</span></div>
        <div class="rd-r rd-total"><span class="rd-k">実質仕入れ値<small id="rd-wholesale-units-note">${unitsNoteText(shopData, calc)}</small></span><span class="rd-v" id="rd-wholesale-net-cost">${formatYen(shopData.netCost)}</span></div>
        ${lotNoteHtml}
        ${stockHtml}
      </div>
    </section>`;
}

/**
 * 仕入れ想定（Amazon のページ）: ほかのサイトで買うときの値を入れる
 */
function purchaseSectionHtml(shopData) {
  return `
    <div class="rd-band"><span>仕入れ想定</span><span class="rd-band-note">ほかのサイトで買う場合</span></div>
    <section class="rd-sec">
      <div class="rd-grid2">
        ${stepperHtml({ label: "仕入れ値", inputId: "rd-input-purchase-price", minusId: "rd-purchase-price-minus", plusId: "rd-purchase-price-plus", value: shopData.price ?? "", step: 100, unit: "円", title: "ほかのサイトでの仕入れ値を入れます", buttons: false, placeholder: "未入力" })}
        ${stepperHtml({ label: "ポイント還元", inputId: "rd-input-point-rate", minusId: "rd-point-rate-minus", plusId: "rd-point-rate-plus", value: shopData.pointRate || 0, step: 1, max: 100, unit: "%", title: "ポイント還元率（%）を入れます" })}
        ${stepperHtml({ label: "クーポン", inputId: "rd-input-coupon", minusId: "rd-coupon-minus", plusId: "rd-coupon-plus", value: shopData.coupon || 0, step: 100, unit: "円", title: "クーポンの割引額を入れます", buttons: false })}
        ${shippingFeeStepperHtml(shopData)}
      </div>
      <div class="rd-rows">
        <div class="rd-r"><span class="rd-k">還元額</span><span class="rd-v" id="rd-amazon-purchase-points">${formatNumber(shopData.points || 0)}pt</span></div>
        <div class="rd-r rd-total"><span class="rd-k">実質仕入れ値</span><span class="rd-v" id="rd-amazon-purchase-net-cost">${formatYen(shopData.netCost)}</span></div>
      </div>
    </section>`;
}

/**
 * 手数料（税込）の明細。たためる
 */
function feesHtml(amazonData) {
  const storageTip = amazonData.monthlyStorageFeeDetails
    ? ` data-tip="${escapeHtml(generateStorageFeeTooltipText(amazonData.monthlyStorageFeeDetails))}"`
    : "";
  return `
    <details class="rd-fold" data-fold="fees" ${foldAttr("fees")}>
      <summary class="rd-band"><span>手数料（税込）</span><span class="rd-band-note">合計 ${formatMinusYen(amazonData.totalFees)}</span></summary>
      <section class="rd-sec rd-rows">
        <div class="rd-r"><span class="rd-k">販売手数料${amazonData.feesPending ? "（見積もり中）" : /概算/.test(amazonData.feesError || "") ? "（概算）" : ""}</span><span class="rd-v">${formatMinusYen(amazonData.referralFee)}</span></div>
        <div class="rd-r"><span class="rd-k">FBA配送手数料</span><span class="rd-v">${formatMinusYen(amazonData.fbaFulfillmentFee)}</span></div>
        <div class="rd-r"><span class="rd-k"><span${storageTip}>月間保管手数料（1か月）</span></span><span class="rd-v">${formatMinusYen(amazonData.monthlyStorageFee)}</span></div>
        ${amazonData.amazonPoints > 0 ? `<div class="rd-r"><span class="rd-k" data-tip="Amazon価格に使った出品に付いているポイントです（手で変えたときは、入れたポイントです）。同じだけ付けて売ると、売れたときに「Amazonポイントの費用」として入金から引かれます。手数料ではないので、上の合計には入りません">ポイント（出品者負担）</span><span class="rd-v">${formatMinusYen(amazonData.amazonPoints)}</span></div>` : ""}
        <div class="rd-r rd-total"><span class="rd-k" data-tip="Amazon価格から、販売手数料・FBA配送手数料・月間保管手数料と、ポイント（出品者負担）を引いた額です">入金額</span><span class="rd-v">${amazonData.payout !== null && amazonData.payout !== undefined ? formatYen(amazonData.payout) : "---"}</span></div>
      </section>
    </details>`;
}

// ============================================================
// Amazon価格を手で変える（結論の帯の Amazon価格とポイントは、その場で打ち換えられる欄）
// 手数料は、入れた価格とポイントで Amazon に聞き直す（background.js の ESTIMATE_FEES）。
// 聞き終わるまでは仮の額（販売手数料は取得した価格のときの割合、FBA配送手数料はそのまま）で、数字を薄く出す。
// 手で変えた値は、そのタブの amazonData に入れておく（タブを切り替えて戻っても同じ。読み直すと消える）。
// 答えが来ても帯は描き直さず、中の数字だけを書き換える（打っている欄からカーソルが外れないように）。
// ============================================================

// 取得した値のうち、手で変えると変わるもの（「戻す」で戻す）
const PRICE_KEYS = ["amazonPrice", "amazonPoints", "referralFee", "referralFeeRate", "fbaFulfillmentFee", "totalFees", "payout", "feesError", "priceSource", "priceFallbackNote", "pricingError"];
const FEE_ESTIMATE_DELAY_MS = 600; // 打ち終わるのを待ってから聞く
const MAX_MANUAL_PRICE = 10000000;
const feeRequests = new WeakMap(); // amazonData → { seq, timer }。新しい入力のあとに来た古い答えを捨てるため

/** 価格の横に出す、どの価格か（カート価格・手入力など）の文字 */
function priceSourceLabel(amazonData) {
  const label = amazonData.manualPrice ? "手入力" : (amazonData.priceSource || "");
  return label ? `${label}・` : "";
}

/**
 * 結論の帯の Amazon価格（その場で打てる欄）と、その下のポイントの欄
 * ASIN が分からないときは、手数料を聞き直せないので、ただの文字で出す
 */
function priceCellHtml(amazonData) {
  if (!amazonData.asin) {
    const text = amazonData.amazonPrice
      ? formatYen(amazonData.amazonPrice)
      : (amazonData.pricingError
          ? `<span class="rd-v-error" data-tip="${escapeHtml(amazonData.pricingError)}">取得エラー</span>`
          : "---");
    const src = [amazonData.priceSource, amazonData.amazonPoints > 0 ? `${formatNumber(amazonData.amazonPoints)}pt` : ""].filter(Boolean).join("・");
    return `<div class="rd-v">${text}</div>${src ? `<div class="rd-src">${escapeHtml(src)}</div>` : ""}`;
  }
  const price = amazonData.amazonPrice ? formatNumber(amazonData.amazonPrice) : "";
  const placeholder = amazonData.pricingError ? "取得エラー" : "---";
  return `
          <label class="rd-v rd-inline-price${amazonData.amazonPrice ? "" : " rd-inline-empty"}" title="数字を打つと、その価格で手数料と利益を出し直します（↑↓で 10 円、Shift を押しながらで 100 円）"><span class="rd-yen" aria-hidden="true">¥</span><input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" class="rd-inline-input" id="rd-amazon-price-input" value="${price}" placeholder="${placeholder}" aria-label="Amazon価格（円）" /></label>
          <div class="rd-src"><span id="rd-price-src">${escapeHtml(priceSourceLabel(amazonData))}</span><label title="出品に付けるポイント（出品者負担）です。利益から引きます"><input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" class="rd-inline-input rd-inline-points" id="rd-amazon-points-input" value="${formatNumber(amazonData.amazonPoints || 0)}" aria-label="ポイント（出品者負担）" />pt</label><button type="button" class="rd-text-btn rd-price-reset" id="rd-price-reset"${amazonData.manualPrice ? "" : " hidden"} title="Amazon から取得した価格とポイントに戻します">戻す</button></div>`;
}

/** 欄の文字を整数にする（「9,800」も読む）。空は empty、数でなければ NaN */
function parseYenInput(text, empty) {
  const t = String(text).normalize("NFKC").replace(/[,\s]/g, "");
  if (t === "") return empty;
  return /^\d+$/.test(t) ? Number(t) : NaN;
}

/** 手で入れた価格・ポイント・手数料（税込）を amazonData に入れ、入金額と合計を出し直す */
function applyManualPrice(amazonData, price, points, referralFee, fbaFulfillmentFee) {
  amazonData.amazonPrice = price;
  amazonData.amazonPoints = points;
  amazonData.referralFee = referralFee;
  amazonData.fbaFulfillmentFee = fbaFulfillmentFee;
  amazonData.totalFees = referralFee + fbaFulfillmentFee + (amazonData.monthlyStorageFee || 0);
  amazonData.payout = price - amazonData.totalFees - points;
  amazonData.priceSource = "手入力";
  amazonData.priceFallbackNote = null;
  amazonData.pricingError = null;
}

function restoreFetchedPrice(amazonData) {
  if (amazonData.fetched) Object.assign(amazonData, amazonData.fetched);
  amazonData.manualPrice = null;
  amazonData.feesPending = false;
  const req = feeRequests.get(amazonData);
  if (req) { clearTimeout(req.timer); req.seq++; }
}

/**
 * 価格が変わったときに、結論の帯の数字・注意・手数料の帯を書き換える。
 * 帯そのものは描き直さないので、打っている欄はそのまま（打っている欄の文字も書き換えない）
 */
function paintAmazonPrice(shopData, amazonData) {
  if (currentAmazonData !== amazonData) return; // 別のタブを見ているときは描かない（戻ったときに、この値で描く）
  paintProfit(amazonData, shopData.netCost);
  const payoutEl = document.getElementById("rd-amazon-payout");
  if (payoutEl) payoutEl.textContent = amazonData.payout !== null && amazonData.payout !== undefined ? formatYen(amazonData.payout) : "---";
  const srcEl = document.getElementById("rd-price-src");
  if (srcEl) srcEl.textContent = priceSourceLabel(amazonData);
  const resetEl = document.getElementById("rd-price-reset");
  if (resetEl) resetEl.hidden = !amazonData.manualPrice;
  const priceInput = document.getElementById("rd-amazon-price-input");
  if (priceInput && document.activeElement !== priceInput) {
    priceInput.value = amazonData.amazonPrice ? formatNumber(amazonData.amazonPrice) : "";
    setInputError(priceInput, null);
  }
  priceInput?.parentElement.classList.toggle("rd-inline-empty", !amazonData.amazonPrice && document.activeElement !== priceInput);
  const pointsInput = document.getElementById("rd-amazon-points-input");
  if (pointsInput && document.activeElement !== pointsInput) {
    pointsInput.value = formatNumber(amazonData.amazonPoints || 0);
    setInputError(pointsInput, null);
  }
  const alerts = document.getElementById("rd-alerts");
  if (alerts) alerts.innerHTML = alertsHtml(amazonData);
  const fees = document.querySelector('#rd-dashboard details[data-fold="fees"]');
  if (fees) {
    fees.outerHTML = feesHtml(amazonData);
    setupFolds(document.querySelectorAll('#rd-dashboard details[data-fold="fees"]'));
  }
}

/** 欄の誤りを示す（赤くし、読み上げにも伝える）。message が null なら消す */
function setInputError(input, message) {
  input.classList.toggle("rd-invalid", !!message);
  if (message) {
    input.title = message;
    input.setAttribute("aria-invalid", "true");
  } else {
    input.removeAttribute("title");
    input.removeAttribute("aria-invalid");
  }
}

function setupInlinePrice(shopData, amazonData) {
  const priceInput = document.getElementById("rd-amazon-price-input");
  const pointsInput = document.getElementById("rd-amazon-points-input");
  if (!priceInput || !pointsInput) return;
  const onChange = () => onManualPriceInput(shopData, amazonData, priceInput, pointsInput);

  for (const [input, small, large, emptyValue] of [[priceInput, 10, 100, NaN], [pointsInput, 1, 10, 0]]) {
    // 打つときはカンマを外し、全体を選んでおく（そのまま打ち換えられるように）
    let keepSelection = false;
    input.addEventListener("mousedown", () => { keepSelection = document.activeElement !== input; });
    input.addEventListener("focus", () => {
      input.value = input.value.replace(/[,，]/g, "");
      input.parentElement.classList.remove("rd-inline-empty");
      input.select();
    });
    // マウスで押して入ったときは、ボタンを離したところにカーソルが置かれて選択が外れるので、最初の 1 回だけ止める
    input.addEventListener("mouseup", (e) => {
      if (keepSelection) { e.preventDefault(); keepSelection = false; }
    });
    input.addEventListener("blur", () => paintAmazonPrice(shopData, amazonData));
    input.addEventListener("input", (e) => { if (!e.isComposing) onChange(); });
    input.addEventListener("compositionend", onChange);
    input.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return; // 日本語入力の変換中・確定の Enter
      if (e.key === "Enter") { input.blur(); return; }
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const current = parseYenInput(input.value, emptyValue);
      const base = Number.isNaN(current) ? 0 : current;
      const delta = (e.shiftKey ? large : small) * (e.key === "ArrowUp" ? 1 : -1);
      input.value = String(Math.max(input === priceInput ? 1 : 0, base + delta));
      onChange();
    });
  }

  const resetBtn = document.getElementById("rd-price-reset");
  // 押した瞬間に欄から出ると、欄の文字が戻って幅が縮み、ボタンが動いて押したことにならないことがある。
  // そのため押した瞬間には欄から出さず、戻してから出す
  resetBtn?.addEventListener("mousedown", (e) => e.preventDefault());
  resetBtn?.addEventListener("click", () => {
    restoreFetchedPrice(amazonData);
    if (document.activeElement === priceInput || document.activeElement === pointsInput) document.activeElement.blur();
    paintAmazonPrice(shopData, amazonData);
  });
}

function onManualPriceInput(shopData, amazonData, priceInput, pointsInput) {
  const price = parseYenInput(priceInput.value, NaN);
  const points = parseYenInput(pointsInput.value, 0);
  let req = feeRequests.get(amazonData);
  if (!req) { req = { seq: 0, timer: null }; feeRequests.set(amazonData, req); }
  clearTimeout(req.timer);

  // 上限は background.js の handleEstimateFees と同じ（超えると Amazon に聞けず、誤って「聞けなかった」と出るため）
  const priceOk = Number.isInteger(price) && price > 0 && price <= MAX_MANUAL_PRICE;
  const pointsOk = Number.isInteger(points) && points >= 0 && (!priceOk || points <= price);
  setInputError(priceInput, priceOk ? null : "価格は 1〜10,000,000 円の整数で入れてください");
  setInputError(pointsInput, pointsOk ? null : "ポイントは価格以下の整数で入れてください");
  if (!priceOk || !pointsOk) {
    req.seq++; // 聞いている途中の答えは使わない
    return;
  }

  if (!amazonData.fetched) {
    amazonData.fetched = Object.fromEntries(PRICE_KEYS.map((k) => [k, amazonData[k] ?? null]));
  }
  const fetched = amazonData.fetched;

  // 取得した価格とポイントに戻したときは、取得した値をそのまま使う（聞き直さない）
  if (price === fetched.amazonPrice && points === (fetched.amazonPoints || 0)) {
    restoreFetchedPrice(amazonData);
    paintAmazonPrice(shopData, amazonData);
    return;
  }

  // 聞き終わるまでの仮の額
  const approxReferral = fetched.amazonPrice > 0
    ? Math.round(fetched.referralFee * price / fetched.amazonPrice)
    : Math.round(price * 0.15 * 1.1);
  const approxFba = fetched.fbaFulfillmentFee || 0;
  amazonData.manualPrice = { price, points };
  applyManualPrice(amazonData, price, points, approxReferral, approxFba);
  amazonData.feesError = null;
  amazonData.feesPending = true;
  paintAmazonPrice(shopData, amazonData);

  const seq = ++req.seq;
  req.timer = setTimeout(async () => {
    let result = null;
    try {
      result = await chrome.runtime.sendMessage({ type: "ESTIMATE_FEES", asin: amazonData.asin, price, points });
    } catch (err) {
      console.log("ResearchDeck: 手数料を聞き直せませんでした", err);
    }
    if (seq !== req.seq) return; // あとから別の値が入った
    amazonData.feesPending = false;
    if (result && result.success) {
      applyManualPrice(amazonData, price, points, result.referralFee, result.fbaFulfillmentFee);
      amazonData.referralFeeRate = result.referralFeeRate;
      amazonData.feesError = result.feesError || null;
    } else {
      console.log("ResearchDeck: 手数料の見積もりに失敗しました", result && result.error);
      amazonData.feesError = fetched.amazonPrice > 0 && !fetched.feesError
        ? "手数料を Amazon に聞けなかったため、概算です。販売手数料は取得した価格のときの割合で、FBA配送手数料は取得した価格のときの額です。"
        : "手数料を Amazon に聞けなかったため、販売手数料は価格の15%の概算です。FBA配送手数料は含まれていないので、実際の利益はこれより少なくなります。";
    }
    paintAmazonPrice(shopData, amazonData);
  }, FEE_ESTIMATE_DELAY_MS);
}

/**
 * Amazon 直販・FBA 最安値・FBM 最安値の内訳（どれも取れなかったときは出さない）
 */
function offerBreakdownHtml(amazonData) {
  const items = [
    ["直販", amazonData.amazonDirectPrice, amazonData.amazonDirectPoints],
    ["FBA", amazonData.fbaLowestPrice, amazonData.fbaLowestPoints],
    ["FBM", amazonData.fbmLowestPrice, amazonData.fbmLowestPoints],
  ];
  if (items.every(([, price]) => price === null || price === undefined)) return "";
  const text = items
    .map(([label, price, points]) => {
      if (price === null || price === undefined) return `${label} なし`;
      return `${label} ¥${formatNumber(price)}${points > 0 ? `（${formatNumber(points)}pt）` : ""}`;
    })
    .join(" / ");
  return `
        <div class="rd-r">
          <span class="rd-k" data-tip="新品の出品の最安値です。送料込みの価格からポイントを引いた実質の価格で比べています。かっこの中は、その出品に付いているポイントです。どれを Amazon価格に使うかは、設定画面の「Amazon価格の出し方」で選べます">出品の内訳</span>
          <span class="rd-v">${text}</span>
        </div>`;
}

/**
 * 同じ JAN の別の ASIN（まとめ売りなど）。無いときは出さない
 */
function sameJanItemsHtml(items) {
  if (!Array.isArray(items) || items.length === 0) return "";
  const links = items.slice(0, 10).map((item) => {
    const asin = String(item.asin || "");
    if (!/^[A-Z0-9]{10}$/i.test(asin)) return "";
    return `<a href="https://www.amazon.co.jp/dp/${encodeURIComponent(asin)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(item.title || "")}">${escapeHtml(asin)}</a>`;
  }).filter(Boolean).join("");
  if (!links) return "";
  return `
        <div class="rd-r">
          <span class="rd-k" data-tip="同じ JAN が登録されている別の商品ページ（まとめ売りなど）です。ASIN にマウスを乗せると商品名が出ます">同じJANの別ASIN</span>
          <span class="rd-v rd-same-jan">${links}</span>
        </div>`;
}

/**
 * Keepa の 30日・90日平均価格（カート・Amazon 直販・新品最安値）。Keepa 未連携やデータ無しのときは出さない
 */
function keepaPriceAverageHtml(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return "";
  let hasBuyBoxPrice = false;
  const formatPeriod = (label, buyBoxP, direct, newP) => {
    const parts = [];
    if (buyBoxP > 0) {
      parts.push(`カート ¥${formatNumber(buyBoxP)}`);
      hasBuyBoxPrice = true;
    }
    if (direct > 0) parts.push(`直販 ¥${formatNumber(direct)}`);
    if (newP > 0) parts.push(`新品 ¥${formatNumber(newP)}`);
    return parts.length > 0 ? `${label}: ${parts.join(" / ")}` : "";
  };
  const lines = [
    formatPeriod("30日", ks.avg30BuyBoxPrice, ks.avg30AmazonPrice, ks.avg30NewPrice),
    formatPeriod("90日", ks.avg90BuyBoxPrice, ks.avg90AmazonPrice, ks.avg90NewPrice),
  ].filter(Boolean);
  if (lines.length === 0) return "";
  const tip = hasBuyBoxPrice
    ? "Keepa から取得した過去 30 日・90 日の平均価格です。カート平均は送料込み、新品最安値は送料別の価格です。現在の価格が一時的に高騰していないかの目安に使えます"
    : "Keepa から取得した過去 30 日・90 日の平均価格です。新品最安値は送料別の価格です。現在の価格が一時的に高騰していないかの目安に使えます";
  return `
        <div class="rd-r">
          <span class="rd-k" data-tip="${escapeHtml(tip)}">価格の平均（Keepa）</span>
          <span class="rd-v">${lines.map((l) => escapeHtml(l)).join("<br>")}</span>
        </div>`;
}

/**
 * Keepa の 90日カート（Buy Box）獲得状況（Amazon取得率・獲得者数・最多獲得率・消失率）。buybox=1 取得時のみ表示
 */
function keepaBuyBoxShareHtml(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return "";
  const parts = [];
  if (typeof ks.amazonBuyBoxWinRate90 === "number" && ks.amazonBuyBoxWinRate90 >= 0) {
    parts.push(`Amazon ${ks.amazonBuyBoxWinRate90}%`);
  }
  if (typeof ks.buyBoxSellerCount90 === "number" && ks.buyBoxSellerCount90 > 0) {
    parts.push(`獲得者 ${formatNumber(ks.buyBoxSellerCount90)}人`);
  }
  if (typeof ks.buyBoxTopSellerShare90 === "number" && ks.buyBoxTopSellerShare90 >= 0) {
    parts.push(`最多 ${ks.buyBoxTopSellerShare90}%`);
  }
  if (typeof ks.buyBoxOosRate90 === "number" && ks.buyBoxOosRate90 >= 20) {
    parts.push(`消失 ${ks.buyBoxOosRate90}%`);
  }
  if (parts.length === 0) return "";

  const tipParts = [
    "Keepa から取得した過去 90 日のカート（Buy Box）獲得状況です。Amazon の取得率が高い商品は直販復活に、Amazon 以外の 1 社が 80% 以上独占している商品はメーカー直販や相乗りリスクに注意してください。",
  ];
  if (typeof ks.buyBoxOosRate90 === "number" && ks.buyBoxOosRate90 >= 0) {
    tipParts.push(`過去90日のカート消失率: ${ks.buyBoxOosRate90}%`);
  }
  return `
        <div class="rd-r">
          <span class="rd-k" data-tip="${escapeHtml(tipParts.join("\n"))}">カート獲得（Keepa 90日）</span>
          <span class="rd-v">${escapeHtml(parts.join(" / "))}</span>
        </div>`;
}

/**
 * Keepa の 30日・90日 Amazon 直販在庫率。Keepa 未連携やデータ無しのときは出さない
 */
function keepaAmazonInStockHtml(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return "";
  const parts = [];
  if (typeof ks.amazonInStockRate30 === "number" && ks.amazonInStockRate30 >= 0) {
    parts.push(`30日 ${ks.amazonInStockRate30}%`);
  }
  if (typeof ks.amazonInStockRate90 === "number" && ks.amazonInStockRate90 >= 0) {
    parts.push(`90日 ${ks.amazonInStockRate90}%`);
  }
  if (parts.length === 0) return "";
  return `
        <div class="rd-r">
          <span class="rd-k" data-tip="Keepa から取得した過去 30 日・90 日に Amazon 直販が出品していた割合です。高値で出品し続けているだけのこともあるため、カート獲得率と合わせて確認してください">直販の在庫率（Keepa）</span>
          <span class="rd-v">${escapeHtml(parts.join(" / "))}</span>
        </div>`;
}

/**
 * Keepa の 30日・90日新品出品者数平均（COUNT_NEW）。Keepa 未連携やデータ無しのときは出さない
 */
function keepaOfferCountAverageHtml(amazonData) {
  const ks = amazonData && amazonData.keepaStats;
  if (!ks) return "";
  const parts = [];
  if (typeof ks.avg30NewOfferCount === "number" && ks.avg30NewOfferCount >= 0) {
    parts.push(`30日 ${formatNumber(ks.avg30NewOfferCount)}人`);
  }
  if (typeof ks.avg90NewOfferCount === "number" && ks.avg90NewOfferCount >= 0) {
    parts.push(`90日 ${formatNumber(ks.avg90NewOfferCount)}人`);
  }
  if (parts.length === 0) return "";
  return `
        <div class="rd-r">
          <span class="rd-k" data-tip="Keepa から取得した過去 30 日・90 日の新品出品者数の平均です。現在の出品者数が平均より急増している商品は、価格競争による値崩れに注意してください">出品者数の平均（Keepa）</span>
          <span class="rd-v">${escapeHtml(parts.join(" / "))}</span>
        </div>`;
}

/**
 * 詳しいこと（カテゴリ・出品の内訳・価格の平均・カート獲得・直販在庫率・出品者数の平均・同じ JAN の別 ASIN）。たためる
 */
function detailsHtml(amazonData) {
  return `
    <details class="rd-fold" data-fold="details" ${foldAttr("details")}>
      <summary class="rd-band"><span>詳しいこと</span></summary>
      <section class="rd-sec rd-rows">
        <div class="rd-r"><span class="rd-k">カテゴリ</span><span class="rd-v">${escapeHtml(amazonData.categoryName || "---")}</span></div>
        ${offerBreakdownHtml(amazonData)}
        ${keepaPriceAverageHtml(amazonData)}
        ${keepaBuyBoxShareHtml(amazonData)}
        ${keepaAmazonInStockHtml(amazonData)}
        ${keepaOfferCountAverageHtml(amazonData)}
        ${sameJanItemsHtml(amazonData.sameJanItems)}
      </section>
    </details>`;
}

/**
 * JAN・ASIN の行の右に並べる検索ボタン（2.0.3 と同じ位置）。
 * JAN の行: 楽天・Yahoo（JAN があれば JAN で、無ければ商品名で探す）。ASIN の行: Amazon・シミュ
 */
function searchLinks(shopData, amazonData) {
  const jan = shopData.janCode || "";
  let query = "";
  let by = "";
  if (jan) {
    query = encodeURIComponent(jan);
    by = "JAN";
  } else {
    const rawTitle = (amazonData && amazonData.title) || currentPageTitle || "";
    const cleanTitle = rawTitle
      .replace(/[【】\[\]（）()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    query = encodeURIComponent(cleanTitle.substring(0, 40));
    by = "キーワード";
  }
  const shop = [];
  if (query) {
    shop.push(`<a href="https://search.rakuten.co.jp/search/mall/${query}/" target="_blank" rel="noopener noreferrer" title="楽天市場で${by}検索">楽天${EXTERNAL_ICON_SVG}</a>`);
    shop.push(`<a href="https://shopping.yahoo.co.jp/search?p=${query}" target="_blank" rel="noopener noreferrer" title="Yahoo!ショッピングで${by}検索">Yahoo${EXTERNAL_ICON_SVG}</a>`);
  }
  const amazon = [];
  const asinQuery = (amazonData && amazonData.asin) ? encodeURIComponent(amazonData.asin) : "";
  if (asinQuery) {
    amazon.push(`<a href="https://www.amazon.co.jp/dp/${asinQuery}" target="_blank" rel="noopener noreferrer" title="Amazon の商品ページを開く">Amazon${EXTERNAL_ICON_SVG}</a>`);
    amazon.push(`<a href="https://sellercentral.amazon.co.jp/revcal?asin=${asinQuery}" target="_blank" rel="noopener noreferrer" title="FBA料金シミュレーターをこの ASIN で開く">シミュ${EXTERNAL_ICON_SVG}</a>`);
  }
  const wrap = (items, label) => items.length ? `<nav class="rd-links" aria-label="${label}">${items.join("")}</nav>` : "";
  return { shopLinks: wrap(shop, "ほかのサイトで探す"), amazonLinks: wrap(amazon, "Amazon で開く") };
}

/**
 * ResearchDeck の計算結果を、サイドパネルの中に描く
 */
function renderDashboard(shopData, amazonData) {
  const dashboard = document.getElementById("rd-dashboard");
  const isAmazonPage = onAmazonPage();
  const isWholesale = isWholesaleMode(shopData);

  // 描き直しても、読んでいた位置を変えない
  const oldScroll = dashboard.querySelector(".rd-scroll");
  const scrollTop = oldScroll ? oldScroll.scrollTop : 0;

  dashboard.innerHTML = `
    <main class="rd-scroll">
      ${productHtml(shopData, amazonData)}
      ${verdictHtml(shopData, amazonData)}
      <div class="rd-alerts" id="rd-alerts">${alertsHtml(amazonData)}</div>
      ${isAmazonPage ? purchaseSectionHtml(shopData) : (isWholesale ? wholesaleSectionHtml(shopData) : shopSectionHtml(shopData))}
      ${amazonData && !amazonData.error ? feesHtml(amazonData) + detailsHtml(amazonData) : ""}
    </main>
  `;

  const newScroll = dashboard.querySelector(".rd-scroll");
  if (newScroll) newScroll.scrollTop = scrollTop;

  // 各種イベントリスナーの設定
  const refreshBtn = document.getElementById("rd-refresh-btn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      refreshBtn.classList.add("rd-spinning");

      const tabId = activeTabId;
      // 読み直すときは表示の番号を進める。開いたときに予約した自動の読み直し（1.5〜10秒後）が、
      // 読み直した結果を古い値で上書きしないようにするため
      const token = ++viewToken;
      try {
        const response = await extractFromTab(tabId);
        if (token !== viewToken) return;
        if (!response) {
          tabStates.delete(tabId);
          renderEmpty(EMPTY_MESSAGE);
          return;
        }
        currentPageTitle = response.pageTitle || "";
        const newShopData = prepareShopData(tabId, response);

        // initializeDetailPage() と同じ条件（Amazon の商品ページは ASIN だけを持つ）
        saveTabState(tabId, newShopData);
        if ((newShopData.janCode && provider.isValidJanCode(newShopData.janCode)) || newShopData.asin) {
          await fetchAndRenderAmazonData(newShopData);
        } else {
          renderDashboard(newShopData, null);
        }
      } catch (err) {
        console.error("ResearchDeck: リフレッシュ中にエラーが発生しました -", err);
      } finally {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove("rd-spinning");
      }
    });
  }

  setupSettingsButton();
  setupFolds();
  if (amazonData && !amazonData.error) {
    setupInlinePrice(shopData, amazonData);
  }

  setupCopyClick("rd-copy-jan");
  setupCopyClick("rd-copy-asin");

  // バリエーションの切り替え
  const variantSelect = document.getElementById("rd-variant-select");
  if (variantSelect) {
    variantSelect.addEventListener("change", async () => {
      const nextIdx = parseInt(variantSelect.value, 10);
      if (!shopData.variants[nextIdx]) return;
      const prevJan = shopData.janCode || null;
      if (!shopData._amazonByJan) shopData._amazonByJan = {};
      if (prevJan && currentAmazonData && !currentAmazonData.error) shopData._amazonByJan[prevJan] = currentAmazonData;

      applyVariant(shopData, nextIdx);
      const nextJan = shopData.janCode;
      if (nextJan && nextJan === prevJan) {
        await switchAmazonData(shopData, currentAmazonData);
        return;
      }
      // 前に別の ASIN に切り替えていたら、その ASIN のデータを使う
      const asin = chosenAsin(shopData);
      await switchAmazonData(shopData, asin ? (shopData._amazonByAsin || {})[asin] : nextJan && shopData._amazonByJan[nextJan]);
    });
  }

  // 同じ JAN の別の ASIN への切り替え
  const asinSelect = document.getElementById("rd-asin-select");
  if (asinSelect) {
    asinSelect.addEventListener("change", async () => {
      shopData._asinByJan = { ...shopData._asinByJan, [shopData.janCode]: asinSelect.value };
      await switchAmazonData(shopData, shopData._amazonByAsin && shopData._amazonByAsin[asinSelect.value]);
    });
  }

  // 仕入れ条件の入力欄
  const onCostChange = () => {
    recalculateShopData(shopData, currentCategoryName());
    paintCosts(shopData, amazonData);
  };
  const specs = isWholesale ? WHOLESALE_INPUTS : (isAmazonPage ? PURCHASE_INPUTS : SHOP_INPUTS);
  for (const spec of specs) bindCostInput(shopData, spec, onCostChange);
  document.querySelectorAll('input[name="rd-wholesale-tax"]').forEach((radio) => radio.addEventListener("change", () => {
    if (radio.checked) setManualValue(shopData, "taxRate", radio.value === "8" ? 8 : 10);
    onCostChange();
  }));
}

/** 計算に使うカテゴリ名（Amazon のカテゴリ。まだ分からなければ、ページのタイトルからの推測） */
function currentCategoryName() {
  return (currentAmazonData && currentAmazonData.categoryName) || guessCategoryFromTitle();
}

// 仕入れ条件の入力欄。key は shopData に入れる名前、buttons は −・+ のボタンの id の先頭
const COUPON_INPUT = { key: "coupon", id: "rd-input-coupon", integer: true };
const SHIPPING_FEE_INPUT = { key: "shippingFee", id: "rd-input-shipping-fee", integer: true };
const POINT_RATE_INPUT = { key: "pointRate", id: "rd-input-point-rate", buttons: "rd-point-rate", step: 0.1, max: 100 };
const SHOP_INPUTS = [
  { ...POINT_RATE_INPUT, empty: 1 },
  { key: "extraPointRate", id: "rd-input-extra-point", buttons: "rd-extra-point", max: 100 },
  COUPON_INPUT,
  { key: "couponPercentRate", id: "rd-input-coupon-percent", buttons: "rd-coupon-percent", max: 100 },
  SHIPPING_FEE_INPUT,
  { key: "buyQuantity", id: "rd-input-buy-quantity", buttons: "rd-buy-quantity", integer: true, min: 1, max: 1000 },
  { key: "listingCount", id: "rd-input-listing-count", buttons: "rd-listing-count", integer: true, min: 1, max: 1000 },
];
const PURCHASE_INPUTS = [
  { key: "price", id: "rd-input-purchase-price", integer: true, empty: null },
  POINT_RATE_INPUT,
  COUPON_INPUT,
  SHIPPING_FEE_INPUT,
];
const WHOLESALE_INPUTS = [
  { key: "wholesalePrice", id: "rd-input-wholesale-price", integer: true },
  { key: "packSize", id: "rd-input-pack-size", buttons: "rd-pack-size", integer: true, min: 1, max: 1000 },
  { key: "shippingPerUnit", id: "rd-input-shipping", integer: true },
  { key: "unitsPerListing", id: "rd-input-units-per-listing", buttons: "rd-units-per-listing", integer: true, min: 1, max: 1000 },
];

/** 欄の文字を、範囲に収めた数にする（空や数でないものは empty） */
function readCostInput(text, { min = 0, max = 10000000, integer = false, empty = min }) {
  const raw = parseFloat(text);
  if (!Number.isFinite(raw)) return empty;
  const value = Math.min(max, Math.max(min, raw));
  return integer ? Math.floor(value) : value;
}

/** 手で入れた値を入れ、手で入れたことを覚える（自動の読み直しで上書きせず、「読み直す」でも引き継ぐ） */
function setManualValue(shopData, key, value) {
  shopData[key] = value;
  shopData._manual = { ...shopData._manual, [key]: true };
}

function bindCostInput(shopData, spec, onChange) {
  const input = document.getElementById(spec.id);
  if (!input) return;
  const commit = () => {
    setManualValue(shopData, spec.key, readCostInput(input.value, spec));
    onChange();
  };
  input.addEventListener("input", commit);
  // 打ち終わったら、計算に使った値（マイナスは 0 など）を欄にも出す
  input.addEventListener("change", () => { input.value = shopData[spec.key] ?? ""; });
  for (const [suffix, sign] of [["minus", -1], ["plus", 1]]) {
    const button = spec.buttons && document.getElementById(`${spec.buttons}-${suffix}`);
    button?.addEventListener("click", () => {
      const next = readCostInput(input.value, spec) + sign * (spec.step || 1);
      input.value = readCostInput(String(Math.round(next * 100) / 100), spec);
      commit();
    });
  }
}

/** 仕入れ条件の内訳と、結論の帯の数字を書き換える（入力欄は描き直さない） */
function paintCosts(shopData, amazonData) {
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  if (isWholesaleMode(shopData)) {
    const calc = calculateWholesaleCost(shopData.wholesalePrice, shopData.taxRate, shopData.packSize, shopData.shippingPerUnit);
    setText("rd-wholesale-pack-note", calc.packSize > 1 ? `¥${formatNumber(calc.wholesalePrice)} ÷ ${calc.packSize}` : "");
    setText("rd-wholesale-unit-ex", `¥${formatNumber(calc.unitExTax)}`);
    setText("rd-wholesale-tax-rate-label", String(calc.taxRate));
    setText("rd-wholesale-tax", `+¥${formatNumber(calc.unitTax)}`);
    setText("rd-wholesale-shipping-display", `+¥${formatNumber(calc.shippingPerUnit)}`);
    setText("rd-wholesale-units-note", unitsNoteText(shopData, calc));
    setText("rd-wholesale-net-cost", formatYen(shopData.netCost));
  } else if (provider.siteName === "Amazon.co.jp") {
    setText("rd-amazon-purchase-points", `${formatNumber(shopData.points)}pt`);
    setText("rd-amazon-purchase-net-cost", formatYen(shopData.netCost));
  } else {
    setText("rd-price-note", priceNoteText(shopData));
    setText("rd-rakuten-price", `¥${formatNumber(getSubtotal(shopData))}`);
    setText("rd-rakuten-points", `−${formatNumber(shopData.points)}pt`);
    setText("rd-tax-excluded-info", extraPointNoteText(shopData.taxExcludedPrice, shopData.extraPointRate));
    setText("rd-extra-points-display", `−${formatNumber(shopData.extraPoints)}pt`);
    setText("rd-coupon-total", formatMinusYen(getTotalCoupon(shopData)));
    setText("rd-shipping-fee-note", shippingNoteText(shopData));
    setText("rd-shipping-fee-display", `+¥${formatNumber(shopData.shippingFee || 0)}`);
    setText("rd-purchase-total-note", `÷ ${shopData.listingCount || 1}出品`);
    setText("rd-purchase-total", formatYen(shopData.purchaseTotal));
    const totalRow = document.getElementById("rd-purchase-total-row");
    if (totalRow) totalRow.hidden = !(shopData.listingCount > 1);
    setText("rd-rakuten-net-cost", formatYen(shopData.netCost));
  }
  paintProfit(amazonData, shopData.netCost);
}

/** バリエーションの JAN・価格などを shopData に入れる */
function applyVariant(shopData, index) {
  const variant = shopData.variants[index];
  shopData.selectedVariantIndex = index;
  shopData.janCode = variant.janCode || null;
  if (!isWholesaleMode(shopData)) {
    shopData.price = variant.price || 0;
    return;
  }
  shopData.wholesalePrice = variant.unitPriceExTax ?? 0;
  shopData.price = shopData.wholesalePrice;
  shopData.taxRate = variant.taxRate === 8 ? 8 : 10;
  shopData.setQuantity = variant.setQuantity || 1;
  shopData.setPriceExTax = variant.setPriceExTax || 0;
  shopData.setPriceIncTax = variant.setPriceIncTax ?? null;
  shopData.stockStatus = variant.stockStatus || "unknown";
  shopData.stockText = variant.stockText || "";
  shopData.priceHidden = !(shopData.wholesalePrice > 0);
  // 前のバリエーションで手で入れた卸値と税率は、引き継がない
  shopData._manual = { ...shopData._manual, wholesalePrice: false, taxRate: false };
}

/**
 * バリエーションや ASIN を切り替えたあとに、Amazon のデータを入れ替えて描く
 * cached（前に取ったデータ）があればそれを使い、無ければ取りに行く
 */
async function switchAmazonData(shopData, cached) {
  shopData._fetchSeq = (shopData._fetchSeq || 0) + 1; // 取得中の、前の選択の結果を使わない
  currentAmazonData = cached || null;
  recalculateShopData(shopData, currentCategoryName());
  saveTabState(activeTabId, shopData);
  renderDashboard(shopData, currentAmazonData);
  if (!cached && shopData.janCode && provider.isValidJanCode(shopData.janCode)) {
    await fetchAndRenderAmazonData(shopData);
  }
}

function setupCopyClick(elementId) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.addEventListener("click", async () => {
    const textToCopy = el.getAttribute("data-copy");
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      el.textContent = "コピーしました";
      el.classList.add("rd-copied");
      setTimeout(() => { el.innerHTML = copyValueHtml(textToCopy); el.classList.remove("rd-copied"); }, 1500);
    } catch (err) { console.log("ResearchDeck: コピーできませんでした（パネルにフォーカスが無いときなど）", err); }
  });
}

/**
 * Amazon のデータを取りに行くあいだ、結論の帯に「取得しています」を出す
 */
function showAmazonLoading() {
  const verdict = document.getElementById("rd-verdict");
  if (!verdict) return;
  verdict.className = "rd-verdict";
  verdict.innerHTML = verdictWaitHtml(null, true);
}

function removeAmazonLoading() {
  // 取得が終わると renderDashboard が結論の帯を描き直すので、ここで消すものは無い
}


/**
 * SP-APIからAmazonデータを非同期で取得し、ダッシュボードを更新・再描画する
 */
async function fetchAndRenderAmazonData(shopData) {
  const tabId = activeTabId;
  const token = viewToken;
  const seq = shopData._fetchSeq = (shopData._fetchSeq || 0) + 1;
  showAmazonLoading();
  try {
    const result = await chrome.runtime.sendMessage({
      type: "FETCH_AMAZON_DATA",
      janCode: shopData.janCode,
      asin: chosenAsin(shopData) || shopData.asin,
    });

    // 取得中に別のタブへ切り替えたときは、この結果を捨てる（戻ったときに取り直す）
    if (token !== viewToken) {
      tabStates.delete(tabId);
      return;
    }
    if (seq !== shopData._fetchSeq) return; // 取得中に、別のバリエーションや ASIN に切り替えた

    removeAmazonLoading();
    
    if (result && result.success && result.data) {
      if (provider.siteName === "Amazon.co.jp") {
        if (result.data.janCode) {
          shopData.janCode = result.data.janCode;
        }
      } else {
        recalculateShopData(shopData, result.data.categoryName || guessCategoryFromTitle());
      }
      
      currentAmazonData = result.data;
      if (shopData.janCode && !onAmazonPage()) rememberAmazonData(shopData, result.data);
      saveTabState(tabId, shopData);
      renderDashboard(shopData, result.data);
    } else {
      console.log("ResearchDeck: Amazonデータの取得に失敗しました。", result ? result.error : "");
      const errorData = {
        error: result ? result.error : "通信エラー",
        pricingError: result ? result.pricingError : null,
        amazonPrice: null,
        referralFee: 0,
        fbaFulfillmentFee: 0,
        monthlyStorageFee: 0,
        totalFees: 0,
        canSell: null,
        requiresApproval: false,
        restrictionReasons: [],
        salesRank: null,
        estimatedMonthlySales: null,
        categoryName: null,
      };
      currentAmazonData = errorData;
      saveTabState(tabId, shopData);
      renderDashboard(shopData, errorData);
    }
  } catch (err) {
    console.error("ResearchDeck: Amazonデータ取得中に例外が発生しました", err);
    if (token !== viewToken) {
      tabStates.delete(tabId);
      return;
    }
    if (seq !== shopData._fetchSeq) return;
    removeAmazonLoading();
    const exceptionData = {
      error: err.message || "予期しない通信エラー",
      amazonPrice: null,
      referralFee: 0,
      fbaFulfillmentFee: 0,
      monthlyStorageFee: 0,
      totalFees: 0,
      canSell: null,
      requiresApproval: false,
      restrictionReasons: [],
      salesRank: null,
      estimatedMonthlySales: null,
      categoryName: null,
    };
    currentAmazonData = exceptionData;
    saveTabState(tabId, shopData);
    renderDashboard(shopData, exceptionData);
  }
}

function onAmazonPage() {
  return provider.siteName === "Amazon.co.jp";
}

/**
 * 取った Amazon のデータを、JAN と ASIN ごとに覚える（バリエーションや ASIN を切り替えて戻したときに、取り直さない）
 * 同じ JAN の ASIN の一覧は、JAN で探したときのものを使い続ける（ASIN で取り直すと、一覧の順番や中身が変わるため）
 */
function rememberAmazonData(shopData, data) {
  const jan = shopData.janCode;
  shopData._amazonByJan = { ...shopData._amazonByJan, [jan]: data };
  shopData._amazonByAsin = { ...shopData._amazonByAsin, [data.asin]: data };
  if (shopData._janItems && shopData._janItems[jan]) return;
  const items = [{ asin: data.asin, title: data.title }, ...(data.sameJanItems || [])]
    .filter((item) => /^[A-Z0-9]{10}$/i.test(item.asin || ""));
  shopData._janItems = { ...shopData._janItems, [jan]: items };
}

/**
 * ページから読み取った結果に、サイドパネルで使う初めの値と、前に手で入れた値を足して計算する
 */
function prepareShopData(tabId, response) {
  const shopData = response.shopData;
  shopData._pageId = response.pageId || null;
  shopData._pageVariantIndex = shopData.selectedVariantIndex; // ページで選ばれているもの
  shopData.couponPercentRate = 0;
  shopData.buyQuantity = 1;
  shopData.listingCount = 1;
  shopData.unitsPerListing = 1;
  if (onAmazonPage()) shopData.shippingFee = 0;
  carryOverInputs(lastShopData.get(tabId), shopData);
  recalculateShopData(shopData, currentCategoryName());
  return shopData;
}

/**
 * 同じページを読み直したときに、手で入れた値・選んだバリエーションと ASIN を引き継ぐ
 * ページを開き直したとき（_pageId が変わる）や、別の商品になったときは引き継がない
 */
function carryOverInputs(prev, next) {
  if (!prev || !prev._pageId || prev._pageId !== next._pageId || (prev.asin || null) !== (next.asin || null)) return;

  const variantKey = (data) => {
    const variant = data.variants && data.variants[data.selectedVariantIndex];
    return variant ? `${variant.id ?? ""}|${variant.label ?? ""}` : null;
  };
  const prevKey = variantKey(prev);
  // ページで選び直していなければ、パネルで選んだバリエーションのままにする
  if (prevKey && prev._pageVariantIndex === next._pageVariantIndex && prevKey !== variantKey(next)) {
    const index = next.variants ? next.variants.findIndex((v) => `${v.id ?? ""}|${v.label ?? ""}` === prevKey) : -1;
    if (index >= 0) applyVariant(next, index);
  }

  const sameVariant = prevKey === variantKey(next);
  next._manual = {};
  for (const [key, isManual] of Object.entries(prev._manual || {})) {
    if (!isManual || (!sameVariant && (key === "wholesalePrice" || key === "taxRate"))) continue;
    setManualValue(next, key, prev[key]);
  }
  if (next._manual.wholesalePrice) next.price = next.wholesalePrice;
  next._asinByJan = prev._asinByJan;
  next._janItems = prev._janItems;
}

/**
 * 表示中のタブの結果を覚えておく（切り替えて戻ったときに使う）
 */
function saveTabState(tabId, shopData) {
  tabStates.set(tabId, {
    provider,
    pageTitle: currentPageTitle,
    shopData,
    amazonData: currentAmazonData,
  });
  lastShopData.set(tabId, shopData);
}

/**
 * 詳細ページでの統合初期化処理（content.js が読み取った結果を受け取る）
 */
async function initializeDetailPage(response) {
  console.log("ResearchDeck: 詳細ページの初期化を開始します...");
  const tabId = activeTabId;
  const token = viewToken;

  provider = makeProvider(response.site);
  currentPageTitle = response.pageTitle || "";
  currentAmazonData = null;
  const shopData = prepareShopData(tabId, response);

  console.log("ResearchDeck: 抽出結果", shopData);

  // まずショップデータのみで描画
  saveTabState(tabId, shopData);
  renderDashboard(shopData, null);

  // JANコードまたはASINがある場合はAmazonデータ取得へ
  if (shopData.janCode && provider.isValidJanCode(shopData.janCode)) {
    await fetchAndRenderAmazonData(shopData);
  } else if (shopData.asin) {
    await fetchAndRenderAmazonData(shopData);
  } else {
    console.log("ResearchDeck: 正しいJANコードが検出されませんでした。");
    shopData.janCode = null;
    saveTabState(tabId, shopData);
    renderDashboard(shopData, null);
  }

  // 非同期読み込みのための自動ポーリング
  const pollIntervals = [1500, 3000, 5000, 10000];
  pollIntervals.forEach(delay => {
    setTimeout(async () => {
      if (token !== viewToken) return; // 別のタブに切り替えたあとは読み直さない
      if (provider.siteName === "Amazon.co.jp") return; // Amazonページの場合はポーリングをスキップ
      if (isWholesaleMode(shopData)) return; // 卸サイトは初回DOMに価格表が揃っており、手入力・バリエーション操作との競合を防ぐためスキップ
      console.log(`ResearchDeck: 自動再スキャンを実行します (${delay}ms)...`);
      const response = await extractFromTab(tabId);
      if (token !== viewToken || !response) return;
      const newData = response.shopData;
      let updated = false;

      // 遅れて表示された値を入れる（手で入れた欄はそのまま）
      const manual = shopData._manual || {};
      for (const key of ["coupon", "pointRate", "extraPointRate", "shippingFee"]) {
        const value = newData[key];
        if (manual[key] || value === undefined || value === null || value === shopData[key]) continue;
        console.log(`ResearchDeck: ${key} が更新されました: ${shopData[key]} -> ${value}`);
        shopData[key] = value;
        updated = true;
      }

      if (!shopData.janCode && !needsVariantChoice(shopData) && newData.janCode && provider.isValidJanCode(newData.janCode)) {
        console.log(`ResearchDeck: JANコードが新しく検出されました: ${newData.janCode}`);
        shopData.janCode = newData.janCode;
        updated = true;
      }

      if (shopData.price === 0 && newData.price > 0) {
        console.log(`ResearchDeck: 価格が新しく検出されました: ${newData.price}`);
        shopData.price = newData.price;
        updated = true; // 税抜価格などは下の recalculateShopData でまとめて計算し直す
      }

      if (newData.rawPoints !== shopData.rawPoints && newData.rawPoints > 0) {
        console.log(`ResearchDeck: ポイント値が更新されました: ${shopData.rawPoints} -> ${newData.rawPoints}`);
        shopData.rawPoints = newData.rawPoints;
        updated = true;
      }

      if (updated) {
        recalculateShopData(shopData, currentCategoryName());
        saveTabState(tabId, shopData);

        const janCopyEl = document.getElementById("rd-copy-jan");
        if (shopData.janCode && (!currentAmazonData || currentAmazonData.error)) {
          await fetchAndRenderAmazonData(shopData);
        } else if (janCopyEl && shopData.janCode && !janCopyEl.getAttribute("data-copy")) {
          renderDashboard(shopData, currentAmazonData); // JAN が後から見つかったときは、コピーできる形に描き直す
        } else {
          // 入力欄を残したまま、読み直した値だけを入れ直す（描き直すと入力中の欄が消えるため）
          for (const { key, id } of SHOP_INPUTS) {
            const input = document.getElementById(id);
            if (input && !(shopData._manual && shopData._manual[key])) input.value = shopData[key] ?? "";
          }
          paintCosts(shopData, currentAmazonData);
        }
      }
    }, delay);
  });
}

// ============================================================
// タブの切り替えと読み込みに合わせて表示を変える
// ============================================================

/**
 * タブの内容を表示する。覚えている結果があればそれを出し、なければページから読み取る
 */
async function showTab(tabId, { reload = false } = {}) {
  activeTabId = tabId;
  const token = ++viewToken;

  const saved = reload ? null : tabStates.get(tabId);
  if (saved) {
    provider = saved.provider;
    currentPageTitle = saved.pageTitle;
    currentAmazonData = saved.amazonData;
    renderDashboard(saved.shopData, saved.amazonData);
    return;
  }

  tabStates.delete(tabId);
  const response = await extractFromTab(tabId);
  if (token !== viewToken) return;
  if (!response) {
    renderEmpty(EMPTY_MESSAGE);
    return;
  }
  try {
    await initializeDetailPage(response);
  } catch (err) {
    console.error("ResearchDeck: 表示中にエラーが発生しました -", err);
  }
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (windowId === myWindowId) showTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // ページを移ったら、そのタブの結果は捨てる。表示は content.js の RD_PAGE_READY を待って出し直す
  if (changeInfo.status === "loading") {
    tabStates.delete(tabId);
    if (tabId === activeTabId) {
      viewToken++;
      renderEmpty("ページを読み込んでいます…");
    }
  } else if (changeInfo.status === "complete" && tabId === activeTabId && !tabStates.has(tabId)) {
    // 対応していないページでは RD_PAGE_READY が来ないので、読み込みが終わったら案内を出す
    showTab(tabId, { reload: true });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
  lastShopData.delete(tabId);
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || !sender.tab) return;
  if (message?.type === "RD_PAGE_READY" && sender.tab.id === activeTabId && sender.tab.windowId === myWindowId) {
    showTab(sender.tab.id, { reload: true });
  }
});

(async () => {
  try {
    const { rd_fold: savedFold } = await chrome.storage.local.get("rd_fold");
    if (savedFold && typeof savedFold === "object") {
      foldState = { ...foldState, fees: savedFold.fees !== false, details: savedFold.details === true };
    }
    const win = await chrome.windows.getCurrent();
    myWindowId = win.id;
    const [tab] = await chrome.tabs.query({ active: true, windowId: myWindowId });
    if (tab) {
      await showTab(tab.id);
    } else {
      renderEmpty(EMPTY_MESSAGE);
    }
  } catch (err) {
    console.error("ResearchDeck: 予期しないエラーが発生しました -", err);
  }
})();
