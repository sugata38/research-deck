// ============================================================
// ResearchDeck - サイドパネル
// 開いているタブの商品ページから content.js が読み取った情報を受け取り、
// SP-API 経由の Amazon の情報と合わせて、利益・出品できるかどうか・販売数の目安を表示する。
// 表示はこのパネルの中だけで行い、ショッピングサイトのページには何も書き込まない。
// ============================================================

// コピー用SVGアイコン
const COPY_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; display: inline-block; margin-left: 2px;"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;

// JAN のチェックデジットの確かめ方は、ページ側と同じもの（BaseProvider）を使う
const janChecker = new BaseProvider(document);

// 表示中のタブの状態。タブを切り替えると入れ替わる
let currentAmazonData = null;
let currentAutoCoupon = 0;
let currentAutoExtraRate = 0;
let currentAutoPointRate = 1.0;
let provider = null; // ページ側のプロバイダーの表示用の情報（siteName など）と JAN の確認
let currentPageTitle = "";
let activeTabId = null;
let myWindowId = null;
let viewToken = 0; // 表示を切り替えるたびに増やす。古い取得結果で上書きしないために使う

// タブごとの表示結果。切り替えて戻ったときに、SP-API を呼び直さずに出す
const tabStates = new Map();

/**
 * content.js が返したサイトの情報から、表示に使う provider を作る
 */
function makeProvider(site) {
  return {
    siteName: site.siteName,
    pointsName: site.pointsName,
    extraPointName: site.extraPointName,
    extraPointRateDefault: site.extraPointRateDefault || 0,
    dotClass: site.dotClass,
    isValidJanCode: (code) => janChecker.isValidJanCode(code),
  };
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
 * 粗利益 = Amazon販売価格 - FBA手数料合計 - 実質仕入れ値
 */
function calculateProfit(amazonPrice, totalFees, netCost) {
  if (!amazonPrice || amazonPrice <= 0) {
    return { profit: null, profitRate: null };
  }

  const profit = amazonPrice - totalFees - netCost;
  const profitRate = (profit / amazonPrice) * 100;

  return {
    profit: Math.round(profit),
    profitRate: Math.round(profitRate * 10) / 10,
  };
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
         `重量: ${details.weight} kg\n` +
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
 * 消費税を除いた税抜価格を計算する
 * 食品・飲料の場合は8%軽減税率、その他は10%標準税率で逆算
 */
function calculateTaxExcludedPrice(price, categoryName) {
  if (!price || price <= 0) return 0;

  // 食品・飲料系カテゴリの判定キーワード（楽天・ヤフショ両方に対応）
  const isFoodOrBeverage = categoryName && 
    (categoryName.includes("食品") || 
     categoryName.includes("飲料") || 
     categoryName.includes("お酒") || 
     categoryName.includes("水") || 
     categoryName.includes("お茶") || 
     categoryName.includes("ドリンク") || 
     categoryName.includes("Grocery") || 
     categoryName.includes("食品・飲料・お酒") ||
     categoryName.includes("食品、ドリンク、お酒") ||
     categoryName.includes("グルメ"));
  
  const taxRate = isFoodOrBeverage ? 0.08 : 0.10;
  return Math.floor(price / (1 + taxRate));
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

/**
 * 円引きクーポンと%クーポンを合わせた割引額
 * shopData.coupon は円引きの額だけを持ち、%クーポンは shopData.couponPercentRate に分けて持つ
 * （合算値を coupon に入れると、自動更新のたびに%クーポンが二重に引かれるため）
 */
function getTotalCoupon(shopData) {
  const percentDiscount = Math.floor((shopData.price || 0) * ((shopData.couponPercentRate || 0) / 100));
  return (shopData.coupon || 0) + percentDiscount;
}

/**
 * Amazon のカテゴリが分かる前に使う仮のカテゴリ名（ページのタイトルから食品・飲料かどうかを推測する）
 */
function guessCategoryFromTitle() {
  const pageTitle = currentPageTitle || "";
  return /お茶|水|炭酸|飲料|食品|グルメ|スイーツ|ビール|酒/i.test(pageTitle) ? "食品" : "";
}

/**
 * ショップ側の税抜価格・獲得ポイント・追加ポイント・実質仕入れ値を計算し直して shopData に入れる
 *
 * @param {Object} shopData - プロバイダーが抽出したデータ（price, coupon, couponPercentRate, rawPoints, pointRate, extraPointRate）
 * @param {string} categoryName - Amazon のカテゴリ名。まだ分からなければ guessCategoryFromTitle() の値
 */
function recalculateShopData(shopData, categoryName) {
  const totalCoupon = getTotalCoupon(shopData);
  shopData.extraPointRate = shopData.extraPointRate !== undefined ? shopData.extraPointRate : provider.extraPointRateDefault;
  shopData.taxExcludedPrice = calculatePointBasePrice(shopData.price, totalCoupon, categoryName);
  shopData.points = calculateShopPoints(shopData.price, totalCoupon, shopData.rawPoints, shopData.pointRate, categoryName);
  shopData.extraPoints = Math.abs(Math.floor(shopData.taxExcludedPrice * (shopData.extraPointRate / 100)));
  shopData.netCost = shopData.price - shopData.points - shopData.extraPoints - totalCoupon;
}

/**
 * 出品ステータスのバッジHTMLを生成する
 */
function getListingStatusBadge(amazonData) {
  if (!amazonData) return "";

  const link = safeHttpsUrl(amazonData.approvalLink);

  if (amazonData.canSell === true) {
    return `<span class="rd-badge rd-badge-ok">✅ 出品可能</span>`;
  } else if (amazonData.requiresApproval === true) {
    if (link) {
      return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="rd-badge rd-badge-warn" title="クリックして出品申請ページを開く（外部サイト）">⚠️ 要申請 (申請する ↗)</a>`;
    } else {
      return `<span class="rd-badge rd-badge-warn">⚠️ 要申請</span>`;
    }
  } else if (amazonData.canSell === false) {
    return `<span class="rd-badge rd-badge-ng">❌ 出品不可</span>`;
  }

  return `<span class="rd-badge rd-badge-unknown">― 不明</span>`;
}

/**
 * ヘッダー（ロゴと、更新・設定のボタン）
 */
function headerHtml(showRefresh) {
  return `
    <div class="rd-header">
      <div class="rd-logo">
        <span class="rd-logo-icon">◈</span>
        <span class="rd-logo-text">ResearchDeck</span>
      </div>
      <div class="rd-header-actions">
        ${showRefresh ? `<button class="rd-icon-btn" id="rd-refresh-btn" title="最新情報に更新（JAN未取得時の再読み込み）">🔄</button>` : ""}
        <button class="rd-icon-btn" id="rd-settings-btn" title="設定を開く">⚙️</button>
      </div>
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
    ${headerHtml(false)}
    <div class="rd-body">
      <div class="rd-empty">${message}</div>
    </div>`;
  setupSettingsButton();
}

const EMPTY_MESSAGE = `楽天市場・楽天ブックス・楽天ビック・Yahoo!ショッピング・LOHACO・Amazon.co.jp の商品ページを開くと、ここに計算結果が出ます。<br><br>商品ページを開いているのに出ないときは、そのページを読み込み直してください。`;

/**
 * ResearchDeckのダッシュボードを、サイドパネルの中に描く
 */
/**
 * Amazon 直販・FBA 最安値・FBM 最安値の内訳の行（どれも取れなかったときは出さない）
 */
function offerBreakdownHtml(amazonData) {
  const items = [
    ["直販", amazonData.amazonDirectPrice],
    ["FBA", amazonData.fbaLowestPrice],
    ["FBM", amazonData.fbmLowestPrice],
  ];
  if (items.every(([, price]) => price === null || price === undefined)) return "";
  const text = items
    .map(([label, price]) => `${label} ${price !== null && price !== undefined ? `¥${formatNumber(price)}` : "なし"}`)
    .join(" / ");
  return `
          <div class="rd-data-row rd-offer-breakdown">
            <span class="rd-data-label rd-tooltip" data-tooltip="新品の出品の最安値です（送料込み・ポイントは含みません）。どれを Amazon価格に使うかは、設定画面の「Amazon価格の出し方」で選べます">出品の内訳</span>
            <span class="rd-data-value rd-text-small">${text}</span>
          </div>`;
}

/**
 * 同じ JAN の別の ASIN（まとめ売りなど）の行。無いときは出さない
 */
function sameJanItemsHtml(items) {
  if (!Array.isArray(items) || items.length === 0) return "";
  const links = items.slice(0, 10).map((item) => {
    const asin = String(item.asin || "");
    if (!/^[A-Z0-9]{10}$/i.test(asin)) return "";
    return `<a href="https://www.amazon.co.jp/dp/${encodeURIComponent(asin)}" target="_blank" rel="noopener noreferrer" class="rd-same-jan-link" title="${escapeHtml(item.title || "")}">${escapeHtml(asin)}</a>`;
  }).filter(Boolean).join("");
  if (!links) return "";
  return `
          <div class="rd-data-row rd-same-jan-row">
            <span class="rd-data-label rd-tooltip" data-tooltip="同じ JAN が登録されている別の商品ページ（まとめ売りなど）です。ASIN にマウスを乗せると商品名が出ます">同じJANの別ASIN</span>
            <span class="rd-data-value rd-same-jan-links">${links}</span>
          </div>`;
}

function renderDashboard(shopData, amazonData) {
  const dashboard = document.getElementById("rd-dashboard");

  // --- Amazonセクションの構築 ---
  let amazonSectionHtml = "";

  if (amazonData) {
    const profitData = calculateProfit(
      amazonData.amazonPrice,
      amazonData.totalFees,
      shopData.netCost
    );

    const profitClass = profitData.profit !== null
      ? (profitData.profit >= 0 ? "rd-profit-positive" : "rd-profit-negative")
      : "";

    const profitRateClass = profitData.profitRate !== null
      ? (profitData.profitRate >= 0 ? "rd-profit-positive" : "rd-profit-negative")
      : "";

    const amazonErrorHtml = (amazonData.error || amazonData.pricingError)
      ? `<div class="rd-alert rd-alert-info" style="margin-top: 8px; border-color: #f0ddb8; background-color: #fdf5e6; color: #8b6914;">
           <span class="rd-alert-icon">⚠️</span>
           <span>${amazonData.error === "PRODUCT_NOT_FOUND"
             ? "Amazon上に該当商品が見つかりませんでした"
             : amazonData.error === "SP-API_NOT_CONFIGURED"
             ? "Amazonと連携していません。右上の歯車から設定画面を開き、「Amazonと連携する」を押してください"
             : amazonData.error === "SP-API_REAUTH_REQUIRED"
             ? "Amazonとの連携が切れています。右上の歯車から設定画面を開き、もう一度「Amazonと連携する」を押してください"
             : amazonData.error === "SP-API_INVITE_INVALID"
             ? "招待コードが無効になっています。右上の歯車から設定画面を開き、新しい招待コードを入れて「連携し直す」を押してください"
             : `価格取得エラー: ${escapeHtml(amazonData.error || amazonData.pricingError)}`}</span>
         </div>`
      : "";

    // 手数料を取得できず概算にしたときの警告（利益が多めに見えるのを防ぐ）
    const feesWarningHtml = amazonData.feesError
      ? `<div class="rd-alert rd-alert-info" style="margin-top: 8px; border-color: #f0ddb8; background-color: #fdf5e6; color: #8b6914;">
           <span class="rd-alert-icon">⚠️</span>
           <span>${escapeHtml(amazonData.feesError)}</span>
         </div>`
      : "";

    const restrictionReasonsHtml = (amazonData.restrictionReasons && amazonData.restrictionReasons.length > 0)
      ? `<div class="rd-restriction-reasons" style="margin-top: 4px;">
           ${amazonData.restrictionReasons.map(r => `<span class="rd-restriction-reason">${escapeHtml(r)}</span>`).join("")}
         </div>`
      : "";

    amazonSectionHtml = `
      <!-- 出品ステータスセクション -->
      <div class="rd-section" style="margin-bottom: 12px;">
        <div class="rd-status-compact" style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <div style="display: flex; align-items: center; gap: 6px;">
            <span class="rd-section-dot rd-dot-listing"></span>
            <span class="rd-section-title" style="margin-bottom: 0;">出品ステータス</span>
          </div>
          ${getListingStatusBadge(amazonData)}
        </div>
        ${restrictionReasonsHtml}
      </div>

      <!-- 利益計算セクション -->
      <div class="rd-section">
        <div class="rd-section-header">
          <span class="rd-section-dot rd-dot-profit"></span>
          <span class="rd-section-title">利益計算</span>
        </div>
        ${amazonErrorHtml}
        ${feesWarningHtml}
        ${amazonData.priceFallbackNote ? `<div class="rd-alert rd-alert-info" style="margin-top: 8px; border-color: #f0ddb8; background-color: #fdf5e6; color: #8b6914;">
           <span class="rd-alert-icon">⚠️</span>
           <span>${escapeHtml(amazonData.priceFallbackNote)}</span>
         </div>` : ""}
        <div class="rd-data-grid">
          <div class="rd-data-row">
            <span class="rd-data-label">Amazon価格${amazonData.priceSource ? `<span class="rd-price-source">（${escapeHtml(amazonData.priceSource)}）</span>` : ""}</span>
            <span class="rd-data-value">
              ${amazonData.amazonPrice 
                ? `¥${formatNumber(amazonData.amazonPrice)}` 
                : (amazonData.pricingError 
                    ? `<span style="color: #b44a3a; font-size: 11px; font-weight: normal;" title="${escapeHtml(amazonData.pricingError)}">取得エラー ⚠️</span>` 
                    : "---")}
            </span>
          </div>
          ${offerBreakdownHtml(amazonData)}
          <div class="rd-data-row">
            <span class="rd-data-label">販売手数料${amazonData.feesError ? "（概算）" : ""}</span>
            <span class="rd-data-value rd-text-fee">-¥${formatNumber(amazonData.referralFee || 0)}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">FBA配送手数料</span>
            <span class="rd-data-value rd-text-fee">-¥${formatNumber(amazonData.fbaFulfillmentFee || 0)}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">月間保管手数料 (1ヶ月)</span>
            <span class="rd-data-value rd-text-fee ${amazonData.monthlyStorageFeeDetails ? 'rd-tooltip' : ''}" ${amazonData.monthlyStorageFeeDetails ? `data-tooltip="${generateStorageFeeTooltipText(amazonData.monthlyStorageFeeDetails)}"` : ''}>-¥${formatNumber(amazonData.monthlyStorageFee || 0)}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label rd-tooltip" data-tooltip="Amazon価格から、販売手数料・FBA配送手数料・月間保管手数料を引いた額です">入金額</span>
            <span class="rd-data-value">${amazonData.payout !== null && amazonData.payout !== undefined ? `¥${formatNumber(amazonData.payout)}` : "---"}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">実質仕入れ値</span>
            <span class="rd-data-value rd-text-fee" id="rd-amazon-net-cost">-¥${formatNumber(shopData.netCost)}</span>
          </div>
          <div class="rd-divider"></div>
          <div class="rd-data-row rd-highlight-row">
            <span class="rd-data-label rd-text-bold">粗利益</span>
            <span class="rd-data-value rd-profit-value ${profitClass}" id="rd-amazon-profit">${profitData.profit !== null ? `¥${formatNumber(profitData.profit)}` : "---"}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">利益率</span>
            <span class="rd-data-value ${profitRateClass}" id="rd-amazon-profit-rate">${profitData.profitRate !== null ? `${profitData.profitRate}%` : "---"}</span>
          </div>
        </div>
      </div>

      <!-- 市場データセクション -->
      <div class="rd-section">
        <div class="rd-section-header">
          <span class="rd-section-dot rd-dot-market"></span>
          <span class="rd-section-title">市場データ</span>
        </div>
        <div class="rd-data-grid">
          <div class="rd-data-row">
            <span class="rd-data-label">カテゴリ</span>
            <span class="rd-data-value rd-text-small">${escapeHtml(amazonData.categoryName || "---")}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">ランキング</span>
            <span class="rd-data-value">${amazonData.salesRank ? `#${formatNumber(amazonData.salesRank)}` : "---"}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">出品者数 (新品)</span>
            <span class="rd-data-value">${amazonData.numberOfNewOffers !== null && amazonData.numberOfNewOffers !== undefined ? `${amazonData.numberOfNewOffers}人` : "---"}</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">月間推定販売数</span>
            <span class="rd-data-value rd-text-emphasis">
              ${(amazonData.estimatedMonthlySales !== null && amazonData.estimatedMonthlySales !== undefined) ? `約${formatNumber(amazonData.estimatedMonthlySales)}個` : "---"}
              ${amazonData.hasVariations ? `<span class="rd-tooltip" data-tooltip="Amazonで複数のバリエーションが存在する商品です。\n表示されている推定販売数は、ページ全体の全バリエーション合算値の可能性があります。" style="color: #ef6c00; font-size: 11px; margin-left: 4px; cursor: help; vertical-align: middle;">⚠️</span>` : ""}
            </span>
          </div>
          ${amazonData.salesEstimateConfidence ? `
          <div class="rd-data-row">
            <span class="rd-data-label">推定精度</span>
            <span class="rd-data-value rd-text-muted">${escapeHtml(amazonData.salesEstimateConfidence)}</span>
          </div>
          ` : ""}
          ${sameJanItemsHtml(amazonData.sameJanItems)}
        </div>
      </div>
    `;
  }

  // JAN/ASINの各種外部検索リンクURLを構築
  const extSearchJan = escapeHtml(shopData.janCode || '');
  const janQuery = encodeURIComponent(shopData.janCode || '');
  const asin = (amazonData && amazonData.asin) ? escapeHtml(amazonData.asin) : '';
  const asinQuery = (amazonData && amazonData.asin) ? encodeURIComponent(amazonData.asin) : '';
  let searchButtonsHtml = '';
  if (extSearchJan) {
    searchButtonsHtml = `
      <a href="https://search.rakuten.co.jp/search/mall/${janQuery}/" target="_blank" rel="noopener noreferrer" class="rd-link-btn rd-link-btn-rakuten" title="楽天市場でJAN検索">楽天 ↗</a>
      <a href="https://shopping.yahoo.co.jp/search?p=${janQuery}" target="_blank" rel="noopener noreferrer" class="rd-link-btn rd-link-btn-yahoo" title="Yahoo!ショッピングでJAN検索">ヤフ ↗</a>
    `;
  } else {
    const rawTitle = (amazonData && amazonData.title) || currentPageTitle || "";
    const cleanTitle = rawTitle
      .replace(/[【】\[\]（）()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const searchKeyword = encodeURIComponent(cleanTitle.substring(0, 40));
    if (searchKeyword) {
      searchButtonsHtml = `
        <a href="https://search.rakuten.co.jp/search/mall/${searchKeyword}/" target="_blank" rel="noopener noreferrer" class="rd-link-btn rd-link-btn-rakuten" title="楽天市場でキーワード検索">楽天 ↗</a>
        <a href="https://shopping.yahoo.co.jp/search?p=${searchKeyword}" target="_blank" rel="noopener noreferrer" class="rd-link-btn rd-link-btn-yahoo" title="Yahoo!ショッピングでキーワード検索">ヤフ ↗</a>
      `;
    }
  }

  // ドットの色（ショップごとに変更）
  const shopDotClass = provider.dotClass;

  // ショップセクションのHTML
  let shopSectionHtml = "";
  if (provider.siteName === "Amazon.co.jp") {
    shopSectionHtml = `
      <!-- 仕入れ想定セクション（Amazon用） -->
      <div class="rd-section">
        <div class="rd-section-header">
          <span class="rd-section-dot ${shopDotClass}"></span>
          <span class="rd-section-title">仕入れ想定（他EC等）</span>
        </div>
        <div class="rd-data-grid">
          <div class="rd-data-row">
            <span class="rd-data-label">仕入れ値 (¥)</span>
            <span class="rd-data-value" style="display: flex; align-items: center; gap: 4px;">
              <span>¥</span>
              <div class="rd-spinner-container">
                <button class="rd-spinner-btn" id="rd-purchase-price-minus" type="button">−</button>
                <input type="number" id="rd-input-purchase-price" min="0" step="100" value="${shopData.price || 0}" class="rd-number-input" title="他ECでの仕入れ想定金額を入力します" style="width: 70px;" />
                <button class="rd-spinner-btn" id="rd-purchase-price-plus" type="button">+</button>
              </div>
            </span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">ポイント還元 (%)</span>
            <span class="rd-data-value" style="display: flex; align-items: center; gap: 4px;">
              <div class="rd-spinner-container">
                <button class="rd-spinner-btn" id="rd-point-rate-minus" type="button">−</button>
                <input type="number" id="rd-input-point-rate" min="0" max="100" step="1" value="${shopData.pointRate || 0}" class="rd-number-input" title="ポイント還元率（%）を入力します" style="width: 55px;" />
                <button class="rd-spinner-btn" id="rd-point-rate-plus" type="button">+</button>
              </div>
              <span>%</span>
            </span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">還元額</span>
            <span class="rd-data-value rd-text-accent" id="rd-amazon-purchase-points">${formatNumber(shopData.points || 0)}pt</span>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">クーポン割引 (¥)</span>
            <span class="rd-data-value rd-text-accent" style="display: flex; align-items: center; gap: 4px;">
              <span>-¥</span>
              <div class="rd-spinner-container">
                <button class="rd-spinner-btn" id="rd-coupon-minus" type="button">−</button>
                <input type="number" id="rd-input-coupon" min="0" step="100" value="${shopData.coupon || 0}" class="rd-number-input" title="クーポン割引金額を入力します" style="width: 70px;" />
                <button class="rd-spinner-btn" id="rd-coupon-plus" type="button">+</button>
              </div>
            </span>
          </div>
          <div class="rd-divider"></div>
          <div class="rd-data-row rd-highlight-row">
            <span class="rd-data-label rd-text-bold">実質仕入れ値</span>
            <span class="rd-data-value rd-net-cost" id="rd-amazon-purchase-net-cost">¥${formatNumber(shopData.netCost || 0)}</span>
          </div>
        </div>
      </div>
    `;
  } else {
    shopSectionHtml = `
      <!-- ショップセクション -->
      <div class="rd-section">
        <div class="rd-section-header">
          <span class="rd-section-dot ${shopDotClass}"></span>
          <span class="rd-section-title">${provider.siteName}</span>
        </div>
        <div class="rd-data-grid">
          <div class="rd-data-row">
            <span class="rd-data-label">価格（税込）</span>
            <span class="rd-data-value" id="rd-rakuten-price">¥${formatNumber(shopData.price)}</span>
          </div>
          ${provider.siteName.includes("楽天") ? `
          <div class="rd-data-row" style="flex-wrap: wrap;">
            <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
              <span class="rd-data-label">ポイント倍率 (倍)</span>
              <span class="rd-data-value" style="display: flex; align-items: center; gap: 4px;">
                <div class="rd-spinner-container">
                  <button class="rd-spinner-btn" id="rd-point-rate-minus" type="button">−</button>
                  <input type="number" id="rd-input-point-rate" min="0" max="100" step="0.1" value="${shopData.pointRate || 1.0}" class="rd-number-input" title="楽天市場のポイント倍率を設定します" style="width: 55px;" />
                  <button class="rd-spinner-btn" id="rd-point-rate-plus" type="button">+</button>
                </div>
                <span>倍</span>
              </span>
            </div>
          </div>
          ` : ''}
          <div class="rd-data-row">
            <span class="rd-data-label">${provider.pointsName}</span>
            <span class="rd-data-value rd-text-accent" id="rd-rakuten-points">${formatNumber(Math.abs(shopData.points))}pt</span>
          </div>
          <div class="rd-data-row" style="flex-wrap: wrap;">
            <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
              <span class="rd-data-label">${provider.extraPointName} (%)</span>
              <span class="rd-data-value" style="display: flex; align-items: center; gap: 4px;">
                <div class="rd-spinner-container">
                  <button class="rd-spinner-btn" id="rd-extra-point-minus" type="button">−</button>
                  <input type="number" id="rd-input-extra-point" min="0" max="100" step="1" value="${shopData.extraPointRate || 0}" class="rd-number-input" title="ポイント付与対象である「税抜価格」を基準に計算します" />
                  <button class="rd-spinner-btn" id="rd-extra-point-plus" type="button">+</button>
                </div>
                <span>%</span>
              </span>
            </div>
            <div style="width: 100%; text-align: right; margin-top: 2px;">
              <span id="rd-tax-excluded-info" style="font-size: 10px; color: #b0aaa3;">(税抜価格 ¥${formatNumber(shopData.taxExcludedPrice)} に対して : <span id="rd-extra-points-display" style="color: #6b7f94; font-weight: 700;">${formatNumber(Math.abs(shopData.extraPoints || 0))}</span>pt)</span>
            </div>
          </div>
          <div class="rd-data-row">
            <span class="rd-data-label">クーポン (¥)</span>
            <span class="rd-data-value rd-text-accent" style="display: flex; align-items: center; gap: 4px;">
              <span>-¥</span>
              <div class="rd-spinner-container">
                <button class="rd-spinner-btn" id="rd-coupon-minus" type="button">−</button>
                <input type="number" id="rd-input-coupon" min="0" step="100" value="${shopData.coupon || 0}" class="rd-number-input" title="クーポン割引金額を手動で調整できます" />
                <button class="rd-spinner-btn" id="rd-coupon-plus" type="button">+</button>
              </div>
            </span>
          </div>
          <div class="rd-data-row" style="flex-wrap: wrap; margin-bottom: 2px;">
            <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
              <span class="rd-data-label">クーポン (%)</span>
              <span class="rd-data-value" style="display: flex; align-items: center; gap: 4px;">
                <div class="rd-spinner-container">
                  <button class="rd-spinner-btn" id="rd-coupon-percent-minus" type="button">−</button>
                  <input type="number" id="rd-input-coupon-percent" min="0" max="100" step="1" value="${shopData.couponPercentRate || 0}" class="rd-number-input" title="パーセンテージ指定のクーポン割引率を設定できます" />
                  <button class="rd-spinner-btn" id="rd-coupon-percent-plus" type="button">+</button>
                </div>
                <span>%</span>
              </span>
            </div>
          </div>
          <div class="rd-divider"></div>
          <div class="rd-data-row rd-highlight-row">
            <span class="rd-data-label rd-text-bold">実質仕入れ値</span>
            <span class="rd-data-value rd-net-cost" id="rd-rakuten-net-cost">¥${formatNumber(shopData.netCost)}</span>
          </div>
        </div>
      </div>
    `;
  }

  // ダッシュボードのHTML構造
  dashboard.innerHTML = `
    ${headerHtml(true)}

    <div class="rd-body">
      <!-- 識別子セクション（JAN / ASIN） -->
      <div class="rd-identifier-section">
        <div class="rd-identifier-row">
          <span class="rd-identifier-label">JAN</span>
          <span class="rd-identifier-value" id="rd-copy-jan" title="クリックでコピー" data-copy="${extSearchJan}">
            ${extSearchJan || '<span style="color: #b44a3a; font-size: 9.5px; font-family: inherit; font-weight: 700; white-space: nowrap;" title="JANコードが見つかりませんでした。ページ読み込み完了後に、右上の更新ボタン（🔄）を押して再取得してください。">⚠️ 未検出 (🔄更新)</span>'}
            ${extSearchJan ? `<span class="rd-copy-icon">${COPY_ICON_SVG}</span>` : ''}
          </span>
          <div class="rd-identifier-buttons">
            ${searchButtonsHtml}
          </div>
        </div>
        <div class="rd-identifier-row">
          <span class="rd-identifier-label">ASIN</span>
          <span class="rd-identifier-value" id="rd-copy-asin" title="クリックでコピー" data-copy="${asin}">
            ${asin || "---"}
            ${asin ? `<span class="rd-copy-icon">${COPY_ICON_SVG}</span>` : ''}
          </span>
          <div class="rd-identifier-buttons">
            ${asin ? `
              <a href="https://www.amazon.co.jp/dp/${asinQuery}" target="_blank" rel="noopener noreferrer" class="rd-link-btn rd-link-btn-amazon" title="Amazonの商品ページを開く">Amazon ↗</a>
              <a href="https://sellercentral.amazon.co.jp/revcal?asin=${asinQuery}" target="_blank" rel="noopener noreferrer" class="rd-link-btn rd-link-btn-sim" title="FBA料金シミュレーターを一発で起動する">シミュ ↗</a>
            ` : ''}
          </div>
        </div>
      </div>

      ${shopSectionHtml}

      ${amazonSectionHtml}

    </div>
  `;

  // 各種イベントリスナーの設定
  const refreshBtn = document.getElementById("rd-refresh-btn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      refreshBtn.classList.add("rd-disabled");

      const tabId = activeTabId;
      const token = viewToken;
      try {
        const response = await extractFromTab(tabId);
        if (token !== viewToken) return;
        if (!response) {
          tabStates.delete(tabId);
          renderEmpty(EMPTY_MESSAGE);
          return;
        }
        currentPageTitle = response.pageTitle || "";
        const newShopData = response.shopData;
        newShopData.couponPercentRate = 0;
        const categoryName = (currentAmazonData && currentAmazonData.categoryName) || guessCategoryFromTitle();
        recalculateShopData(newShopData, categoryName);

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
        refreshBtn.classList.remove("rd-disabled");
      }
    });
  }

  setupSettingsButton();

  setupCopyClick("rd-copy-jan");
  setupCopyClick("rd-copy-asin");

  const pointRateInput = document.getElementById("rd-input-point-rate");
  const extraPointInput = document.getElementById("rd-input-extra-point");
  const couponInput = document.getElementById("rd-input-coupon");
  const couponPercentInput = document.getElementById("rd-input-coupon-percent");

  function updateCalculations() {
    if (provider.siteName === "Amazon.co.jp") {
      const purchasePriceInput = document.getElementById("rd-input-purchase-price");
      const pointRateInput = document.getElementById("rd-input-point-rate");
      const couponInput = document.getElementById("rd-input-coupon");

      const purchasePrice = parseInt(purchasePriceInput?.value || 0, 10);
      const pointRate = parseFloat(pointRateInput?.value || 0);
      const couponYen = parseInt(couponInput?.value || 0, 10);

      const points = Math.floor(purchasePrice * (pointRate / 100));
      const netCost = purchasePrice - points - couponYen;

      const pointsDisplayEl = document.getElementById("rd-amazon-purchase-points");
      if (pointsDisplayEl) {
        pointsDisplayEl.textContent = `${formatNumber(points)}pt`;
      }

      const shopNetCostEl = document.getElementById("rd-amazon-purchase-net-cost");
      if (shopNetCostEl) shopNetCostEl.textContent = `¥${formatNumber(netCost)}`;
      
      const amazonNetCostEl = document.getElementById("rd-amazon-net-cost");
      if (amazonNetCostEl) amazonNetCostEl.textContent = `-¥${formatNumber(netCost)}`;

      if (amazonData && amazonData.amazonPrice) {
        const profitData = calculateProfit(amazonData.amazonPrice, amazonData.totalFees, netCost);
        const profitEl = document.getElementById("rd-amazon-profit");
        if (profitEl) {
          profitEl.textContent = profitData.profit !== null ? `¥${formatNumber(profitData.profit)}` : "---";
          profitEl.className = "rd-data-value rd-profit-value " + (profitData.profit !== null ? (profitData.profit >= 0 ? "rd-profit-positive" : "rd-profit-negative") : "");
        }
        const profitRateEl = document.getElementById("rd-amazon-profit-rate");
        if (profitRateEl) {
          profitRateEl.textContent = profitData.profitRate !== null ? `${profitData.profitRate}%` : "---";
          profitRateEl.className = "rd-data-value " + (profitData.profitRate !== null ? (profitData.profitRate >= 0 ? "rd-profit-positive" : "rd-profit-negative") : "");
        }
      }

      // shopDataオブジェクトを同期
      shopData.price = purchasePrice;
      shopData.points = points;
      shopData.coupon = couponYen;
      shopData.netCost = netCost;
      shopData.pointRate = pointRate;
      return;
    }

    const extraPointRate = parseInt(extraPointInput?.value || 0, 10);
    const couponYen = parseInt(couponInput?.value || 0, 10);
    const couponPercent = parseInt(couponPercentInput?.value || 0, 10);
    const pointRate = pointRateInput ? parseFloat(pointRateInput.value || 1.0) : (shopData.pointRate || 1.0);

    // 合計クーポン割引額 = 円引きクーポン額 + (商品価格 * クーポンパーセント)
    const percentDiscount = Math.floor(shopData.price * (couponPercent / 100));
    const totalCouponValue = couponYen + percentDiscount;

    const discountedPrice = Math.max(0, shopData.price - totalCouponValue);
    const discountedPoints = calculateShopPoints(shopData.price, totalCouponValue, shopData.rawPoints, pointRate, (currentAmazonData && currentAmazonData.categoryName) || "");

    const pointsDisplayEl = document.getElementById("rd-rakuten-points");
    if (pointsDisplayEl) {
      pointsDisplayEl.textContent = `${formatNumber(discountedPoints)}pt`;
    }

    const categoryName = (currentAmazonData && currentAmazonData.categoryName) || "";
    const taxExcludedPrice = calculatePointBasePrice(shopData.price, totalCouponValue, categoryName);
    const extraPoints = Math.floor(taxExcludedPrice * (extraPointRate / 100));

    const taxExcludedInfoEl = document.getElementById("rd-tax-excluded-info");
    if (taxExcludedInfoEl) {
      taxExcludedInfoEl.innerHTML = `(税抜価格 ¥${formatNumber(taxExcludedPrice)} に対して : <span id="rd-extra-points-display" style="color: #6b7f94; font-weight: 700;">${formatNumber(Math.abs(extraPoints))}</span>pt)`;
    }

    const netCost = shopData.price - discountedPoints - Math.abs(extraPoints) - totalCouponValue;
    const shopNetCostEl = document.getElementById("rd-rakuten-net-cost");
    if (shopNetCostEl) shopNetCostEl.textContent = `¥${formatNumber(netCost)}`;
    const amazonNetCostEl = document.getElementById("rd-amazon-net-cost");
    if (amazonNetCostEl) amazonNetCostEl.textContent = `-¥${formatNumber(netCost)}`;
    
    if (amazonData && amazonData.amazonPrice) {
      const profitData = calculateProfit(amazonData.amazonPrice, amazonData.totalFees, netCost);
      const profitEl = document.getElementById("rd-amazon-profit");
      if (profitEl) {
        profitEl.textContent = profitData.profit !== null ? `¥${formatNumber(profitData.profit)}` : "---";
        profitEl.className = "rd-data-value rd-profit-value " + (profitData.profit !== null ? (profitData.profit >= 0 ? "rd-profit-positive" : "rd-profit-negative") : "");
      }
      const profitRateEl = document.getElementById("rd-amazon-profit-rate");
      if (profitRateEl) {
        profitRateEl.textContent = profitData.profitRate !== null ? `${profitData.profitRate}%` : "---";
        profitRateEl.className = "rd-data-value " + (profitData.profitRate !== null ? (profitData.profitRate >= 0 ? "rd-profit-positive" : "rd-profit-negative") : "");
      }
    }

    // shopDataオブジェクトを常に画面上の最新の値に同期する
    shopData.points = discountedPoints;
    shopData.extraPoints = extraPoints;
    shopData.coupon = couponYen; // 円引きの額だけ。%クーポンは couponPercentRate に分けて持つ
    shopData.netCost = netCost;
    shopData.pointRate = pointRate;
    shopData.extraPointRate = extraPointRate;
    shopData.couponPercentRate = couponPercent;
  }

  // カスタムスピンボタンのクリックイベントを設定
  const rateMinus = document.getElementById("rd-point-rate-minus");
  const ratePlus = document.getElementById("rd-point-rate-plus");
  if (rateMinus && ratePlus && pointRateInput) {
    rateMinus.addEventListener("click", () => {
      const val = Math.max(0, Math.round((parseFloat(pointRateInput.value || 1.0) - 0.1) * 10) / 10);
      pointRateInput.value = val.toFixed(1);
      updateCalculations();
    });
    ratePlus.addEventListener("click", () => {
      const val = Math.min(100, Math.round((parseFloat(pointRateInput.value || 1.0) + 0.1) * 10) / 10);
      pointRateInput.value = val.toFixed(1);
      updateCalculations();
    });
  }

  const couponMinus = document.getElementById("rd-coupon-minus");
  const couponPlus = document.getElementById("rd-coupon-plus");
  if (couponMinus && couponPlus && couponInput) {
    couponMinus.addEventListener("click", () => {
      const val = Math.max(0, parseInt(couponInput.value || 0, 10) - 100);
      couponInput.value = val;
      updateCalculations();
    });
    couponPlus.addEventListener("click", () => {
      const val = parseInt(couponInput.value || 0, 10) + 100;
      couponInput.value = val;
      updateCalculations();
    });
  }

  const couponPercentMinus = document.getElementById("rd-coupon-percent-minus");
  const couponPercentPlus = document.getElementById("rd-coupon-percent-plus");
  if (couponPercentMinus && couponPercentPlus && couponPercentInput) {
    couponPercentMinus.addEventListener("click", () => {
      const val = Math.max(0, parseInt(couponPercentInput.value || 0, 10) - 1);
      couponPercentInput.value = val;
      updateCalculations();
    });
    couponPercentPlus.addEventListener("click", () => {
      const val = Math.min(100, parseInt(couponPercentInput.value || 0, 10) + 1);
      couponPercentInput.value = val;
      updateCalculations();
    });
  }

  const extraPointMinus = document.getElementById("rd-extra-point-minus");
  const extraPointPlus = document.getElementById("rd-extra-point-plus");
  if (extraPointMinus && extraPointPlus && extraPointInput) {
    extraPointMinus.addEventListener("click", () => {
      const val = Math.max(0, parseInt(extraPointInput.value || 0, 10) - 1);
      extraPointInput.value = val;
      updateCalculations();
    });
    extraPointPlus.addEventListener("click", () => {
      const val = Math.min(100, parseInt(extraPointInput.value || 0, 10) + 1);
      extraPointInput.value = val;
      updateCalculations();
    });
  }

  if (provider.siteName === "Amazon.co.jp") {
    const purchasePriceMinus = document.getElementById("rd-purchase-price-minus");
    const purchasePricePlus = document.getElementById("rd-purchase-price-plus");
    const purchasePriceInput = document.getElementById("rd-input-purchase-price");

    if (purchasePriceMinus && purchasePricePlus && purchasePriceInput) {
      purchasePriceMinus.addEventListener("click", () => {
        const val = Math.max(0, parseInt(purchasePriceInput.value || 0, 10) - 100);
        purchasePriceInput.value = val;
        updateCalculations();
      });
      purchasePricePlus.addEventListener("click", () => {
        const val = parseInt(purchasePriceInput.value || 0, 10) + 100;
        purchasePriceInput.value = val;
        updateCalculations();
      });
    }

    if (purchasePriceInput) purchasePriceInput.addEventListener("input", updateCalculations);
  }

  if (pointRateInput) pointRateInput.addEventListener("input", updateCalculations);
  if (extraPointInput) extraPointInput.addEventListener("input", updateCalculations);
  if (couponInput) couponInput.addEventListener("input", updateCalculations);
  if (couponPercentInput) couponPercentInput.addEventListener("input", updateCalculations);
}

function setupCopyClick(elementId) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.addEventListener("click", async () => {
    const textToCopy = el.getAttribute("data-copy");
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      const originalHTML = el.innerHTML;
      el.innerHTML = `コピー済 ✓`;
      el.style.color = "#2e7d32";
      setTimeout(() => { el.innerHTML = originalHTML; el.style.color = ""; }, 1500);
    } catch (err) { console.error("ResearchDeck: コピー失敗", err); }
  });
}

function showAmazonLoading() {
  const body = document.querySelector("#rd-dashboard .rd-body");
  if (!body) return;
  const loading = document.createElement("div");
  loading.id = "rd-amazon-loading";
  loading.className = "rd-section";
  loading.innerHTML = `<div class="rd-section-header"><span class="rd-section-dot rd-dot-profit"></span><span class="rd-section-title">Amazon データ</span></div><div class="rd-loading"><span class="rd-loading-spinner"></span><span>SP-API からデータを取得中...</span></div>`;
  body.appendChild(loading);
}

function removeAmazonLoading() {
  const loading = document.getElementById("rd-amazon-loading");
  if (loading) loading.remove();
}

/**
 * SP-APIからAmazonデータを非同期で取得し、ダッシュボードを更新・再描画する
 */
async function fetchAndRenderAmazonData(shopData) {
  const tabId = activeTabId;
  const token = viewToken;
  showAmazonLoading();
  try {
    const result = await chrome.runtime.sendMessage({
      type: "FETCH_AMAZON_DATA",
      janCode: shopData.janCode,
      asin: shopData.asin,
    });

    // 取得中に別のタブへ切り替えたときは、この結果を捨てる（戻ったときに取り直す）
    if (token !== viewToken) {
      tabStates.delete(tabId);
      return;
    }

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

/**
 * 表示中のタブの結果を覚えておく（切り替えて戻ったときに使う）
 */
function saveTabState(tabId, shopData) {
  tabStates.set(tabId, {
    provider,
    pageTitle: currentPageTitle,
    shopData,
    amazonData: currentAmazonData,
    autoCoupon: currentAutoCoupon,
    autoExtraRate: currentAutoExtraRate,
    autoPointRate: currentAutoPointRate,
  });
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
  const shopData = response.shopData;
  
  shopData.couponPercentRate = 0;
  recalculateShopData(shopData, guessCategoryFromTitle());

  console.log("ResearchDeck: 抽出結果", shopData);

  currentAutoCoupon = shopData.coupon;
  currentAutoExtraRate = shopData.extraPointRate;
  currentAutoPointRate = shopData.pointRate || 1.0;
  currentAmazonData = null;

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
      console.log(`ResearchDeck: 自動再スキャンを実行します (${delay}ms)...`);
      const response = await extractFromTab(tabId);
      if (token !== viewToken || !response) return;
      const newData = response.shopData;
      let updated = false;

      const couponInput = document.getElementById("rd-input-coupon");
      const currentCouponVal = couponInput ? parseInt(couponInput.value || 0, 10) : shopData.coupon;

      const pointRateInput = document.getElementById("rd-input-point-rate");
      const currentPointRateVal = pointRateInput ? parseFloat(pointRateInput.value || 1.0) : shopData.pointRate;

      const extraPointInput = document.getElementById("rd-input-extra-point");
      const currentExtraPointRateVal = extraPointInput ? parseInt(extraPointInput.value || 0, 10) : shopData.extraPointRate;

      if (newData.coupon !== currentAutoCoupon && currentCouponVal === currentAutoCoupon) {
        console.log(`ResearchDeck: クーポン値が更新されました: ${currentAutoCoupon} -> ${newData.coupon}`);
        shopData.coupon = newData.coupon;
        currentAutoCoupon = newData.coupon;
        updated = true;
      }

      if (newData.pointRate !== currentAutoPointRate && currentPointRateVal === currentAutoPointRate) {
        console.log(`ResearchDeck: ポイント倍率が更新されました: ${currentAutoPointRate}倍 -> ${newData.pointRate}倍`);
        shopData.pointRate = newData.pointRate;
        currentAutoPointRate = newData.pointRate;
        updated = true;
      }

      if (newData.extraPointRate !== undefined && newData.extraPointRate !== currentAutoExtraRate && currentExtraPointRateVal === currentAutoExtraRate) {
        console.log(`ResearchDeck: 追加ポイント率が更新されました: ${currentAutoExtraRate}% -> ${newData.extraPointRate}%`);
        shopData.extraPointRate = newData.extraPointRate;
        currentAutoExtraRate = newData.extraPointRate;
        updated = true;
      }

      if (!shopData.janCode && newData.janCode && provider.isValidJanCode(newData.janCode)) {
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
        const categoryName = (currentAmazonData && currentAmazonData.categoryName) || guessCategoryFromTitle();
        recalculateShopData(shopData, categoryName);
        saveTabState(tabId, shopData);

        if (shopData.janCode && (!currentAmazonData || currentAmazonData.error)) {
          await fetchAndRenderAmazonData(shopData);
        } else {
          // チラつき防止ピンポイント更新
          const couponInput = document.getElementById("rd-input-coupon");
          const couponPercentInput = document.getElementById("rd-input-coupon-percent");
          const pointRateInput = document.getElementById("rd-input-point-rate");
          const extraPointInput = document.getElementById("rd-input-extra-point");
          if (couponInput) {
            couponInput.value = shopData.coupon;
            if (couponPercentInput) {
              couponPercentInput.value = shopData.couponPercentRate || 0;
            }
            if (pointRateInput) {
              pointRateInput.value = shopData.pointRate || 1.0;
            }
            if (extraPointInput) {
              extraPointInput.value = shopData.extraPointRate || 0;
            }

            const priceEl = document.getElementById("rd-rakuten-price");
            if (priceEl) priceEl.textContent = `¥${formatNumber(shopData.price)}`;

            const pointsEl = document.getElementById("rd-rakuten-points");
            if (pointsEl) pointsEl.textContent = `${formatNumber(Math.abs(shopData.points))}pt`;

            const taxExcludedInfoEl = document.getElementById("rd-tax-excluded-info");
            if (taxExcludedInfoEl) {
              const currentExtraPoints = Math.floor(shopData.taxExcludedPrice * (shopData.extraPointRate / 100));
              taxExcludedInfoEl.innerHTML = `(税抜価格 ¥${formatNumber(shopData.taxExcludedPrice)} に対して : <span id="rd-extra-points-display" style="color: #6b7f94; font-weight: 700;">${formatNumber(Math.abs(currentExtraPoints))}</span>pt)`;
            }

            const janCopyEl = document.getElementById("rd-copy-jan");
            if (janCopyEl && shopData.janCode && !janCopyEl.getAttribute("data-copy")) {
              janCopyEl.setAttribute("data-copy", shopData.janCode);
              janCopyEl.innerHTML = `${escapeHtml(shopData.janCode)} <span class="rd-copy-icon">${COPY_ICON_SVG}</span>`;
            }

            couponInput.dispatchEvent(new Event("input"));
          } else {
            renderDashboard(shopData, currentAmazonData);
          }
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
    currentAutoCoupon = saved.autoCoupon;
    currentAutoExtraRate = saved.autoExtraRate;
    currentAutoPointRate = saved.autoPointRate;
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
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || !sender.tab) return;
  if (message?.type === "RD_PAGE_READY" && sender.tab.id === activeTabId && sender.tab.windowId === myWindowId) {
    showTab(sender.tab.id, { reload: true });
  }
});

(async () => {
  try {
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
