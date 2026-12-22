// ============================================================
// ResearchDeck - RakutenProvider
// 楽天市場の商品詳細ページからデータを抽出するプロバイダー
// ============================================================

class RakutenProvider extends BaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "楽天市場";
    this.pointsName = "獲得ポイント";
    this.extraPointName = "追加ポイント";
    this.extraPointRateDefault = 0;
    this.dotClass = "rd-dot-rakuten";
  }

  /**
   * 楽天市場の商品ページから全データを抽出する
   * @returns {Object} 共通データ構造
   */
  extractData() {
    let janCode = null;
    let price = 0;
    let points = 0;
    let coupon = 0;

    // 1. JSON-LD (構造化データ) からの抽出を最優先とする
    const jsonLdData = this.extractFromJsonLd();
    if (jsonLdData) {
      if (jsonLdData.jan) janCode = jsonLdData.jan;
      if (jsonLdData.price) price = jsonLdData.price;
    }

    // 2. script#item-page-app-data (JSON) からの抽出を試みる
    const item = this.readItemInfo();
    let skuInfo = null; // SKU（色・サイズなど）ごとに JAN か価格が違うときの一覧
    if (item) {
      const skus = (Array.isArray(item.sku) ? item.sku : []).filter((s) => s && !s.hidden);
      if (skus.length > 0) {
        skuInfo = this.readSkus(item, skus);
      } else {
        // 2026-12 時点の楽天のページでは、SKU を持たない商品の JAN と価格が
        // itemInfoSku の直下（articleNumber・taxIncludedPrice）に入っている
        janCode = janCode || this.readArticleNumber(item);
        if (price === 0) price = Number(item.taxIncludedPrice) || 0;
      }
    }

    // 3. DOMからのフォールバック抽出
    // SKU のどれかに JAN があるときは、本文から探さない（別の色・サイズの JAN を拾わないため）
    if (!janCode && !(skuInfo && skuInfo.hasJan)) {
      janCode = this.extractJanCode();
    }
    if (skuInfo) {
      janCode = skuInfo.hasJan ? skuInfo.janCode : (skuInfo.undecided ? null : janCode);
      if (skuInfo.price > 0) price = skuInfo.price;
    }

    if (price === 0) {
      price = this.extractPrice();
    }

    // ポイント倍率から獲得予定ポイントを概算
    if (item && price > 0) {
      const basePointRate = (item.newShopPoints && item.newShopPoints[0] && item.newShopPoints[0].all) || 1;
      points = Math.floor(price * (basePointRate / 100));
    }

    // ポイントは「SPU等を含むユーザーの実際の保有ポイント」がDOMに表示されていればそれを優先
    const domPoints = this.extractPoints();
    if (domPoints > 0) {
      points = domPoints;
    } else if (points === 0 && price > 0) {
      // 最終フォールバックとして 1% を仮定
      points = Math.floor(price * 0.01);
    }

    // クーポンもDOMから抽出（商品価格を渡して適用条件を判定できるようにする）
    coupon = this.extractCoupon(price);

    // 獲得ポイント値のマイナスやプラス符号の混入を防ぐため、常に絶対値にする
    const absolutePoints = Math.abs(points);
    const pointRate = this.extractPointRate();
    const extraPointRate = this.extractExtraPointRate(item);

    const data = {
      janCode,
      price,
      points: absolutePoints,
      rawPoints: absolutePoints, // クーポン値引き前の生のポイント
      coupon,
      pointRate,
      extraPointRate,
      shippingFee: this.extractShippingFee(item, skuInfo), // 読めないときは null（サイドパネルが「読み取れません」と出す）
      netCost: price - absolutePoints - coupon
    };
    // SKU ごとに JAN か価格が違うときは、どれを仕入れるかをサイドパネルでも選べるようにする
    if (skuInfo && skuInfo.variants) {
      const fallbackJan = skuInfo.hasJan ? null : this.extractJanCode();
      data.variants = skuInfo.variants.map((v) => ({ ...v, janCode: v.janCode || fallbackJan }));
      data.selectedVariantIndex = skuInfo.selectedIndex; // まだ選ばれていなければ -1
    }
    return data;
  }

  /** ページに埋め込まれた商品データ（item-page-app-data）。無ければ null */
  readItemInfo() {
    const el = this.doc.getElementById("item-page-app-data");
    if (!el) return null;
    try {
      const root = JSON.parse(el.textContent);
      return root?.newApi?.itemInfoSku || root?.api?.data?.itemInfoSku || null;
    } catch (e) {
      console.log("ResearchDeck: item-page-app-dataのパースに失敗しました", e);
      return null;
    }
  }

  /** 商品・SKU の articleNumber から JAN を読む（店の独自品番は JAN ではないので null） */
  readArticleNumber(target) {
    const raw = target && target.articleNumber;
    return this.normalizeJanCode(raw && typeof raw === "object" ? raw.value : raw);
  }

  /**
   * SKU（色・サイズなど）から、いま選ばれているものの JAN と価格を読む
   * 選ぶと URL に ?variantId=<SKU の番号> が付く（2026-12 に実際のページで確かめた）。
   * どれも選ばれていなくて、SKU によって JAN か価格が違うときは undecided（先頭の SKU を勝手に使わない）。
   */
  readSkus(item, skus) {
    const labelMaps = (item.variantSelectors || []).map((sel) => new Map((sel.values || []).map((v) => [v.value, v.label])));
    const variants = skus.map((sku) => ({
      id: String(sku.variantId ?? ""),
      label: (sku.selectorValues || []).map((v, i) => labelMaps[i]?.get(v) || v).join(" / "),
      janCode: this.readArticleNumber(sku),
      price: Number(sku.taxIncludedPrice) || 0,
    }));
    const selectedId = new URLSearchParams(window.location.search).get("variantId");
    const selectedIndex = selectedId ? variants.findIndex((v) => v.id === selectedId) : -1;
    const hasJan = variants.some((v) => v.janCode);
    const differs = variants.some((v) => v.janCode !== variants[0].janCode || v.price !== variants[0].price);
    const undecided = differs && selectedIndex < 0;
    const current = variants[Math.max(0, selectedIndex)];
    const prices = variants.map((v) => v.price).filter((v) => v > 0);
    return {
      variants: differs ? variants : null,
      selectedIndex,
      selectedSku: skus[Math.max(0, selectedIndex)],
      hasJan,
      undecided,
      janCode: undecided ? null : current.janCode,
      price: undecided ? (prices.length > 0 ? Math.min(...prices) : 0) : current.price,
    };
  }

  /**
   * 送料を読む。読めなければ null
   * 商品データの「送料込み」か、価格の横の「送料無料」「送料550円」の表示から読む
   */
  extractShippingFee(item, skuInfo) {
    const shipping = (skuInfo && skuInfo.selectedSku && skuInfo.selectedSku.shipping) || (item && item.shipping);
    if (shipping && shipping.postageIncluded === true) return 0;
    // 順に、楽天市場・楽天ビック・楽天ブックスの価格欄
    for (const area of this.doc.querySelectorAll("[class*='item-price'], .p-productDetailv2__price, .productPrice")) {
      if (area.closest(RakutenProvider.EXCLUDED_AREA_SELECTOR)) continue;
      const fee = this.parseShippingText(area.textContent);
      if (fee !== null) return fee;
    }
    return null;
  }

  /** ほかの商品の情報が入る、共通エリア・おすすめ欄のセレクタ */
  static get EXCLUDED_AREA_SELECTOR() {
    return "header, footer, nav, menu, [class*='recommend' i]";
  }

  /** 共通エリア・おすすめ欄とスクリプトを除いた本文のテキスト */
  getScanText() {
    if (!this.doc.body) return "";
    const clone = this.doc.body.cloneNode(true);
    clone.querySelectorAll(`script, style, noscript, ${RakutenProvider.EXCLUDED_AREA_SELECTOR}`).forEach((el) => el.remove());
    return clone.textContent || "";
  }

  /**
   * 商品説明テーブル内やテキストからJANコードを抽出する
   */
  extractJanCode() {
    // 楽天ビック (biccamera.rakuten.co.jp) の場合、URLのパスからJANコード (13桁または8桁の数値) を最優先で抽出
    if (window.location.hostname.includes("biccamera.rakuten.co.jp")) {
      const urlMatch = window.location.pathname.match(/\/item\/(\d{13}|\d{8})\b/);
      if (urlMatch && this.isValidJanCode(urlMatch[1])) {
        console.log(`ResearchDeck: 楽天ビックのURLからJANコードを検出しました -> ${urlMatch[1]}`);
        return urlMatch[1];
      }
    }

    // 楽天ブックス (books.rakuten.co.jp) の場合、メタタグや専用要素からJANコード (ISBN) を最優先で抽出
    if (window.location.hostname.includes("books.rakuten.co.jp")) {
      const metaIsbn = this.doc.querySelector('meta[property="books:isbn"]');
      if (metaIsbn && metaIsbn.getAttribute("content") && this.isValidJanCode(metaIsbn.getAttribute("content").trim())) {
        console.log(`ResearchDeck: 楽天ブックスのmetaタグからJANコード (ISBN) を検出しました -> ${metaIsbn.getAttribute("content").trim()}`);
        return metaIsbn.getAttribute("content").trim();
      }
      const dupAlert = this.doc.querySelector('div#duplicate-alert');
      if (dupAlert && dupAlert.getAttribute("data-isbn-jan") && this.isValidJanCode(dupAlert.getAttribute("data-isbn-jan").trim())) {
        console.log(`ResearchDeck: 楽天ブックスのduplicate-alertからJANコード (ISBN) を検出しました -> ${dupAlert.getAttribute("data-isbn-jan").trim()}`);
        return dupAlert.getAttribute("data-isbn-jan").trim();
      }
      const booklog = this.doc.querySelector('div#booklogData');
      if (booklog && booklog.getAttribute("data-isbn") && this.isValidJanCode(booklog.getAttribute("data-isbn").trim())) {
        console.log(`ResearchDeck: 楽天ブックスのbooklogDataからJANコード (ISBN) を検出しました -> ${booklog.getAttribute("data-isbn").trim()}`);
        return booklog.getAttribute("data-isbn").trim();
      }
    }

    // 隠しinput要素 (トラッキング用など) からの抽出フォールバック
    const hiddenJanSelectors = [
      'input#ratProductCode',
      'input[name="rat"][id="ratProductCode"]',
      'input#chatItemNumber'
    ];
    for (const selector of hiddenJanSelectors) {
      const el = this.doc.querySelector(selector);
      // 店の商品番号が入ることもある。8桁は日付などと区別できないので、13桁だけを使う
      if (el && el.value && /^\d{13}$/.test(el.value.trim()) && this.isValidJanCode(el.value.trim())) {
        console.log(`ResearchDeck: 隠しinput (${selector}) からJANコードを検出しました -> ${el.value.trim()}`);
        return el.value.trim();
      }
    }

    // 方法1: 商品説明テーブル内の「JAN」行を探す
    const tableRows = this.doc.querySelectorAll(
      "table tr, .item-description table tr, .rakutenLimitedId_ItemDescriptionInner table tr"
    );
    for (const row of tableRows) {
      const headerCell = row.querySelector("th, td:first-child");
      if (headerCell && /jan|ジャン|バーコード/i.test(headerCell.textContent)) {
        const valueCell = row.querySelector("td:last-child, td:nth-child(2)");
        if (valueCell) {
          const match = valueCell.textContent.match(/(?<!\d)(?:\d{13}|\d{8}(?!\d))/);
          if (match && this.isValidJanCode(match[0])) return match[0];
        }
      }
    }

    // 方法2: ページ全体のテキストから「JAN:数字」パターンを探す
    const bodyText = this.getScanText();
    const janPatterns = [
      /JAN(?:コード)?[\s:：\n\r]*(\d{13})/i,
      /バーコード[\s:：\n\r]*(\d{13})/i,
      /JAN(?:コード)?[\s:：\n\r]*(\d{8})(?!\d)/i,
      /バーコード[\s:：\n\r]*(\d{8})(?!\d)/i,
    ];

    for (const pattern of janPatterns) {
      const match = bodyText.match(pattern);
      if (match && this.isValidJanCode(match[1])) return match[1];
    }

    // 方法3: 商品番号がそのまま JAN になっている場合（8桁は日付などと区別できないので、13桁だけ）
    const itemNumberEl = this.doc.querySelector(
      ".item-number span, .rakutenLimitedId_ItemNumber span"
    );
    if (itemNumberEl) {
      const numMatch = itemNumberEl.textContent.match(/(?<!\d)\d{13}(?!\d)/);
      if (numMatch && this.isValidJanCode(numMatch[0])) return numMatch[0];
    }

    // 方法4: 見出しの無い番号
    return this.findUnlabeledJan(bodyText);
  }

  /**
   * 楽天の価格表示から価格を抽出する
   */
  extractPrice() {
    // 隠しinput要素 (トラッキング用など) からの価格抽出フォールバック
    const ratPriceEl = this.doc.querySelector('input#ratPrice, input[name="rat"][id="ratPrice"], input#ratItemPrice');
    if (ratPriceEl && ratPriceEl.value) {
      const val = parseFloat(ratPriceEl.value);
      if (!isNaN(val) && val > 0) {
        const num = Math.floor(val);
        console.log(`ResearchDeck: 隠しinputから価格を検出しました -> ${num}`);
        return num;
      }
    }

    const metaSelectors = [
      'meta[property="product:price:amount"]',
      'meta[itemprop="price"]',
      'meta[name="twitter:data1"]'
    ];
    
    for (const selector of metaSelectors) {
      const el = this.doc.querySelector(selector);
      if (el) {
        const content = el.getAttribute("content");
        if (content) {
          const num = parseInt(content.replace(/[^0-9]/g, ""), 10);
          if (!isNaN(num) && num > 0) return num;
        }
      }
    }

    const priceSelectors = [
      ".primary--2kjQA", 
      ".price--OX_YW",
      ".price2",
      "[class*='price'] .important",
      ".price",
      ".item-price",
      "#priceCalculationConfig",
      ".rakutenLimitedId_ItemPrice",
      'span[itemprop="price"]',
      ".sale_price",
      "input#ratItemPrice",
    ];

    for (const selector of priceSelectors) {
      const el = this.doc.querySelector(selector);
      if (el) {
        const contentAttr = el.getAttribute("content");
        if (contentAttr) {
          const num = parseInt(contentAttr, 10);
          if (!isNaN(num) && num > 0) return num;
        }

        const text = el.textContent.replace(/[,、円税込（）()]/g, "").trim();
        const match = text.match(/\d+/);
        if (match) {
          const num = parseInt(match[0], 10);
          if (num > 0) return num;
        }
      }
    }

    return 0;
  }

  /**
   * 楽天のポイント表示から獲得予定ポイントを抽出する
   */
  extractPoints() {
    const allElements = this.doc.getElementsByTagName("*");
    for (const el of allElements) {
      // 共通コンポーネントエリア（ヘッダー、フッター、ナビ、メニュー、おすすめ広告等）をスキップして誤検知を防ぐ
      if (el.closest && el.closest('header, footer, nav, menu, [class*="recommend" i]')) {
        continue;
      }
      if (el.textContent && /^(内訳|ポイントの内訳)$/i.test(el.textContent.trim())) {
        let parent = el.parentElement;
        for (let depth = 0; depth < 3; depth++) {
          if (!parent) break;
          // 親要素が共通コンポーネントエリアに含まれる場合もスキップ
          if (parent.closest && parent.closest('header, footer, nav, menu, [class*="recommend" i]')) {
            break;
          }
          const parentText = parent.textContent.replace(/[,、]/g, "");
          const match = parentText.match(/(\d+)\s*ポイント/);
          if (match) {
            const val = parseInt(match[1], 10);
            if (val > 0 && val < 1000000) return val;
          }
          parent = parent.parentElement;
        }
      }
    }

    const pointSelectors = [
      ".bdg-point-display", 
      "#itemPoint", // 楽天ビックなどのVue/Nuxtバインド要素
      ".getPoint",
      ".point-firing",
      "[class*='point'] .important",
      "[class*='deal'] .important", 
      ".rakutenLimitedId_PointEarning",
      ".item-points",
      "#getPoint",
      ".spu-point",
      ".point-total",
    ];

    for (const selector of pointSelectors) {
      const el = this.doc.querySelector(selector);
      if (el) {
        // 共通コンポーネントエリアのスキップ
        if (el.closest && el.closest('header, footer, nav, menu, [class*="recommend" i]')) {
          continue;
        }
        const text = el.textContent.replace(/[,、]/g, "");
        const match = text.match(/(\d+)\s*ポイント/);
        if (match) return parseInt(match[1], 10);

        const numMatch = text.match(/\d+/);
        if (numMatch) {
          const num = parseInt(numMatch[0], 10);
          if (num > 0 && num < 1000000) return num;
        }
      }
    }

    const candidateElements = this.doc.querySelectorAll(
      "[class*='point'], [class*='Point'], [class*='deal'], [class*='Deal']"
    );
    for (const el of candidateElements) {
      // 共通コンポーネントエリアのスキップ
      if (el.closest && el.closest('header, footer, nav, menu, [class*="recommend" i]')) {
        continue;
      }
      if (el.children.length === 0 || (el.children.length === 1 && el.querySelector("span"))) {
        const text = el.textContent.replace(/[,、]/g, "").trim();
        const match = text.match(/^(\d+)\s*ポイント/);
        if (match) {
          const val = parseInt(match[1], 10);
          if (val > 0 && val < 1000000) return val;
        }
      }
    }

    const bodyText = this.doc.body ? this.doc.body.textContent.replace(/[,、]/g, "") : "";
    const pointPatterns = [
      /獲得予定ポイント[\s:：]*(\d+)/,
      /(\d+)\s*ポイント(?:獲得|進呈|付与)/,
      /(\d+)\s*ポイント\s*(?:内訳|[\(（])/ 
    ];

    for (const pattern of pointPatterns) {
      const match = bodyText.match(pattern);
      if (match) return parseInt(match[1], 10);
    }

    return 0;
  }

  /**
   * 楽天のクーポン表示から金額を抽出する
   */
  extractCoupon(currentPrice = 0) {
    // 「最大2000円OFF」は、この商品でいくら引かれるかが決まらない宣伝なので使わない
    const YEN = "(?<!最大\\s*|\\d)(\\d+)\\s*円\\s*";
    const couponSelectors = [
      ".coupon-area",
      ".coupon",
      "[class*='coupon' i]",
      "[class*='racoupon' i]",
      "[class*='ra-coupon' i]",
      ".rakutenLimitedId_Coupon",
      ".item-coupon",
      "#coupon",
      ".shop-coupon",
      ".coupon-badge",
    ];

    const couponValues = [];

    for (const selector of couponSelectors) {
      try {
        const elements = this.doc.querySelectorAll(selector);
        for (const el of elements) {
          // 除外コンポーネント・キャンペーン枠はスキップ
          if (el.closest && el.closest("header, footer, nav, menu, [class*='recommend' i], [class*='lossleader' i], .benefitSection, .benefit-list, [class*='header-books' i], [class*='footer-books' i], [class*='header-nav' i], [class*='footer-nav' i], .rb-sidebar, .aside, #react-related-slider, #react-related-rank, #recent-checked, #itemReview, .reviewSection")) {
            continue;
          }
           const text = el.textContent.replace(/[,、]/g, "");
          
          // 未獲得のクーポンやキャンペーン広告の誤検知を防ぐ
          if (text.includes("獲得") || text.includes("エントリー") || text.includes("条件") || text.includes("山分け") || text.includes("対象者限定") || text.includes("プレゼント")) {
            continue;
          }

          const minLimit = this.extractMinPurchaseLimit(text);
          if (minLimit > 0 && currentPrice > 0 && currentPrice < minLimit) continue;

          const matches = text.matchAll(new RegExp(`${YEN}(?:OFF|off|オフ|引|クーポン|割引)`, "g"));
          for (const match of matches) {
            couponValues.push(parseInt(match[1], 10));
          }
        }
      } catch (e) {}
    }

    if (this.doc.body) {
      const clone = this.doc.body.cloneNode(true);
      const excludedSelectors = [
        "script", "style", "#commonHeader", "#commonFooter", 
        "#grHeader", "#grFooter", "#partsHeader", "#partsFooter",
        ".shop-header", ".shopHeader", "header", "footer", "nav", "menu",
        "[class*='recommend' i]", "[class*='lossleader' i]", ".benefitSection", ".benefit-list",
        "[class*='header-books' i]", "[class*='footer-books' i]",
        "[class*='header-nav' i]", "[class*='footer-nav' i]",
        ".rb-sidebar", ".aside", "#react-related-slider", "#react-related-rank",
        "#recent-checked", "#itemReview", ".reviewSection"
      ];
      
      for (const sel of excludedSelectors) {
        try {
          const els = clone.querySelectorAll(sel);
          els.forEach(el => el.remove());
        } catch (e) {}
      }

      const bodyText = clone.textContent.replace(/[,、]/g, "");
      const couponPatterns = [
        new RegExp(`${YEN}(?:OFF|オフ)\\s*クーポン`, "gi"),
        /クーポン[\s:：]*(\d+)\s*円/gi,
        new RegExp(`${YEN}(?:OFF|オフ|引|割引)`, "gi"),
      ];

      for (const pattern of couponPatterns) {
        const matches = bodyText.matchAll(pattern);
        for (const match of matches) {
          const couponVal = parseInt(match[1], 10);
          const matchIndex = match.index;
          const start = Math.max(0, matchIndex - 50);
          const end = Math.min(bodyText.length, matchIndex + match[0].length + 50);
          const contextText = bodyText.slice(start, end);

          const minLimit = this.extractMinPurchaseLimit(contextText);
          if (minLimit > 0 && currentPrice > 0 && currentPrice < minLimit) continue;

          // 未獲得のクーポンやキャンペーン広告の誤検知を防ぐ
          if (contextText.includes("獲得") || contextText.includes("エントリー") || contextText.includes("条件") || contextText.includes("山分け") || contextText.includes("対象者限定") || contextText.includes("プレゼント")) {
            continue;
          }

          couponValues.push(couponVal);
        }
      }
    }

    return couponValues.length > 0 ? Math.max(...couponValues) : 0;
  }

  /**
   * 最低購入金額の抽出
   */
  extractMinPurchaseLimit(text) {
    if (!text) return 0;
    const cleanText = text.replace(/[,、]/g, "");
    const yenMatch = cleanText.match(/(\d+)\s*円以上/);
    if (yenMatch) return parseInt(yenMatch[1], 10);

    const manYenMatch = cleanText.match(/(\d+(?:\.\d+)?)\s*万円以上/);
    if (manYenMatch) return Math.floor(parseFloat(manYenMatch[1]) * 10000);

    return 0;
  }

  /**
   * 楽天のポイント表示からポイント倍率を抽出する
   */
  extractPointRate() {
    // 1. ポイント表示用セレクタから直接倍率を抽出
    const pointSelectors = [
      ".bdg-point-display", 
      "#itemPoint",
      ".getPoint",
      ".point-firing",
      "[class*='point'] .important",
      "[class*='deal'] .important", 
      ".rakutenLimitedId_PointEarning",
      ".item-points",
      "#getPoint",
      ".spu-point",
      ".point-total",
    ];

    for (const selector of pointSelectors) {
      const el = this.doc.querySelector(selector);
      if (el) {
        if (el.closest && el.closest('header, footer, nav, menu, [class*="recommend" i]')) {
          continue;
        }
        const text = el.textContent.trim();
        const match = text.match(/(\d+(?:\.\d+)?)\s*倍/);
        if (match) {
          // 店のポイントアップは「3.3倍+9倍UP」と別に出る（「+」は画面だけで、文字には入っていない）ので足す
          const shopUp = text.match(/倍\s*[+＋]?\s*(\d+(?:\.\d+)?)\s*倍\s*UP/i);
          const rate = Math.round((parseFloat(match[1]) + (shopUp ? parseFloat(shopUp[1]) : 0)) * 100) / 100;
          if (rate > 0 && rate < 100) {
            console.log(`ResearchDeck: セレクタからポイント倍率を検出しました -> ${rate}倍`);
            return rate;
          }
          // スーパーDEAL の商品は「0倍」と出る（2026-12 に確かめた）。ほかの場所の「ポイント10倍」などの宣伝を拾わない
          if (rate === 0) return 1.0;
        }
      }
    }

    // 2. ページ全体の「ポイント」を含むテキストの周辺から倍率を探す
    const allElements = this.doc.getElementsByTagName("*");
    for (const el of allElements) {
      if (el.closest && el.closest('header, footer, nav, menu, [class*="recommend" i]')) {
        continue;
      }
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
      if (el.children.length === 0 && el.textContent) {
        const text = el.textContent.trim();
        if (text.includes("ポイント") && text.includes("倍")) {
          const match = text.match(/(\d+(?:\.\d+)?)\s*倍/);
          if (match) {
            const rate = parseFloat(match[1]);
            if (rate > 0 && rate < 100) {
              console.log(`ResearchDeck: 要素テキストからポイント倍率を検出しました -> ${rate}倍`);
              return rate;
            }
          }
        }
      }
    }

    // 3. 親要素を遡って探す
    for (const el of allElements) {
      if (el.closest && el.closest('header, footer, nav, menu, [class*="recommend" i]')) {
        continue;
      }
      if (el.textContent && /^(内訳|ポイントの内訳)$/i.test(el.textContent.trim())) {
        let parent = el.parentElement;
        for (let depth = 0; depth < 3; depth++) {
          if (!parent) break;
          if (parent.closest && parent.closest('header, footer, nav, menu, [class*="recommend" i]')) {
            break;
          }
          const parentText = parent.textContent;
          const match = parentText.match(/(\d+(?:\.\d+)?)\s*倍/);
          if (match) {
            const rate = parseFloat(match[1]);
            if (rate > 0 && rate < 100) {
              console.log(`ResearchDeck: 親要素テキストからポイント倍率を検出しました -> ${rate}倍`);
              return rate;
            }
          }
          parent = parent.parentElement;
        }
      }
    }

    // 4. ページ全体からパターン検索
    const bodyText = this.doc.body ? this.doc.body.textContent : "";
    const ratePatterns = [
      /獲得予定ポイント[^\n]*?(\d+(?:\.\d+)?)\s*倍/,
      /(\d+(?:\.\d+)?)\s*倍\s*(?:内訳|[\(（])/
    ];
    for (const pattern of ratePatterns) {
      const match = bodyText.match(pattern);
      if (match) {
        const rate = parseFloat(match[1]);
        if (rate > 0 && rate < 100) {
          console.log(`ResearchDeck: 正規表現パターンからポイント倍率を検出しました -> ${rate}倍`);
          return rate;
        }
      }
    }

    return 1.0; // デフォルトは1倍
  }

  /**
   * 楽天スーパーDEALの追加ポイント還元率（%）を読む
   * 商品データに還元率と期間が入っているので、それがあれば、その値だけを使う。
   * 無いページ（楽天ブックス・楽天ビックなど）では、表示から探す。
   * 「最大50%還元」のようなキャンペーンの宣伝は、この商品の還元率ではないので使わない。
   */
  extractExtraPointRate(item = null, now = Date.now()) {
    if (item && Array.isArray(item.pointCampaignInfo) && item.pointCampaignInfo.length > 0) {
      const info = item.pointCampaignInfo.find((c) => c.itemSellType === "normal") || item.pointCampaignInfo[0];
      const deal = info && info.pointCampaign && info.pointCampaign.shopSuperDeal;
      if (!deal) return 0;
      const started = !deal.startDate || Date.parse(deal.startDate) <= now;
      const notEnded = !deal.endDate || Date.parse(deal.endDate) >= now;
      const rate = Number(deal.rate);
      return started && notEnded && rate > 0 && rate <= 100 ? rate : 0;
    }

    const RATE = "(\\d+(?:\\.\\d+)?)\\s*[%％]";
    const patterns = [
      new RegExp(`倍\\s*[+＋]\\s*${RATE}`),
      new RegExp(`(?<!最大\\s*|[\\d.])${RATE}\\s*ポイントバック`),
    ];
    const readRate = (text) => {
      for (const pattern of patterns) {
        const match = text.match(pattern);
        const rate = match ? parseFloat(match[1]) : 0;
        if (rate > 0 && rate <= 100) return rate;
      }
      return 0;
    };

    // 1. ポイントやスーパーDEALの表示欄
    for (const el of this.doc.querySelectorAll("[class*='deal' i], [class*='point' i], #itemPoint")) {
      if (el.closest(RakutenProvider.EXCLUDED_AREA_SELECTOR)) continue;
      // 子要素が少ない、またはテキストを直接含む要素をターゲットにする
      if (el.children.length === 0 || (el.children.length === 1 && el.querySelector("span"))) {
        const rate = readRate(el.textContent.trim());
        if (rate > 0) return rate;
      }
    }

    // 2. 本文（「スーパーDEAL 20%ポイントバック」「3.8倍+30%」）
    const bodyText = this.getScanText();
    const dealMatch = bodyText.match(new RegExp(`スーパーDEAL\\s*${RATE}\\s*ポイントバック`, "i"));
    const plusMatch = bodyText.match(patterns[0]);
    const rate = parseFloat((dealMatch || plusMatch || [])[1]) || 0;
    return rate > 0 && rate <= 100 ? rate : 0;
  }
}
