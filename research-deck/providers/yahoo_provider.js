// ============================================================
// ResearchDeck - YahooProvider
// Yahoo!ショッピングの商品詳細ページからデータを抽出するプロバイダー
// ============================================================

class YahooProvider extends BaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "Yahoo!ショッピング";
    this.pointsName = "PayPayポイント等";
    this.extraPointName = "追加ポイント";
    this.extraPointRateDefault = 0;
    this.dotClass = "rd-dot-yahoo";
  }

  /**
   * Yahoo!ショッピングの商品ページから全データを抽出する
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

    // 2. Next.jsの __NEXT_DATA__ からの抽出を試みる
    const nextDataEl = this.doc.getElementById("__NEXT_DATA__");
    if (nextDataEl) {
      try {
        const nextData = JSON.parse(nextDataEl.textContent);
        
        // 商品情報の場所をオブジェクトから再帰的に探索
        const itemInfo = this.findValInObj(nextData, "item");
        if (itemInfo) {
          // JANコード (gtin13, ean, janCode, jan)
          const gtin = itemInfo.gtin13 || itemInfo.ean || itemInfo.janCode || itemInfo.jan;
          if (gtin && this.isValidJanCode(gtin)) {
            janCode = gtin;
          }
          // 価格
          if (price === 0) {
            price = itemInfo.price || (itemInfo.priceWithoutTax ? Math.floor(itemInfo.priceWithoutTax * 1.1) : 0);
          }
        }
      } catch (e) {
        console.log("ResearchDeck: __NEXT_DATA__のパースに失敗しました", e);
      }
    }

    // 3. DOMからのフォールバック抽出
    if (!janCode) {
      janCode = this.extractJanCode();
    }
    
    if (price === 0) {
      price = this.extractPrice();
    }

    // 獲得予定ポイントの抽出
    const domPoints = this.extractPoints();
    if (domPoints > 0) {
      points = domPoints;
    } else if (price > 0) {
      // ヤフショの基本ポイントは税抜に対して付与されるため、税抜価格の1%を仮定
      const taxExcludedPrice = Math.floor(price / 1.10);
      points = Math.floor(taxExcludedPrice * 0.01);
    }

    // クーポンの抽出（価格を基にパーセント引きも計算できるようにする）
    coupon = this.extractCoupon(price);

    const absolutePoints = Math.abs(points);

    return {
      janCode,
      price,
      points: absolutePoints,
      rawPoints: absolutePoints, // クーポン値引き前の生のポイント
      coupon,
      shippingFee: this.extractShippingFee(price), // 読めないときは null（サイドパネルが「読み取れません」と出す）
      netCost: price - absolutePoints - coupon
    };
  }

  /**
   * オブジェクト内を再帰探索して指定キーの値を見つけるヘルパー
   */
  findValInObj(obj, keyToFind) {
    if (!obj || typeof obj !== "object") return null;
    if (obj[keyToFind] !== undefined) return obj[keyToFind];
    
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        const found = this.findValInObj(obj[key], keyToFind);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * JANコードの抽出
   */
  extractJanCode() {
    // 方法1: 商品仕様テーブルやスペック欄から「JAN」「JANコード」「商品コード」行を探す
    const specRows = this.doc.querySelectorAll(
      ".elSpecVal, .SpecVal, table tr, dl div, dt"
    );
    for (const el of specRows) {
      const text = el.textContent || "";
      if (/jan|ジャン|バーコード|商品コード/i.test(text)) {
        let parent = el.parentElement;
        if (parent) {
          const valMatch = parent.textContent.match(/(?<!\d)(?:\d{13}|\d{8}(?!\d))/);
          if (valMatch && this.isValidJanCode(valMatch[0])) return valMatch[0];
        }
      }
    }

    // 方法2: ページ全体のテキストからJANコードパターンを探す
    const bodyText = this.getScanText({ scripts: false });
    const janPatterns = [
      /JAN(?:コード)?[\s:：\n\r]*(\d{13})/i,
      /JAN(?:コード)?[\s:：\n\r]*(\d{8})(?!\d)/i,
      /コード[\s:：\n\r]*(\d{13})/i,
    ];

    for (const pattern of janPatterns) {
      const match = bodyText.match(pattern);
      if (match && this.isValidJanCode(match[1])) return match[1];
    }

    // 方法3: URL末尾の商品ID自体がJANになっている場合（8桁は日付などと区別できないので、13桁だけ）
    const idMatch = window.location.pathname.split("/").pop().match(/(?<!\d)\d{13}(?!\d)/);
    if (idMatch && this.isValidJanCode(idMatch[0])) return idMatch[0];

    // 方法4: 見出しの無い番号
    return this.findUnlabeledJan(bodyText);
  }

  /**
   * 価格の横の送料を読む。読めなければ null（「送料あり」だけで額が分からないときなど）
   */
  extractShippingFee(price = 0) {
    if (window.location.hostname === "lohaco.yahoo.co.jp") return this.extractLohacoShippingFee(price);
    const el = [...this.doc.querySelectorAll("[class*='postageMainText' i]")]
      .find((candidate) => !candidate.closest(YahooProvider.EXCLUDED_AREA_SELECTOR));
    return el ? this.parseShippingText(el.textContent) : null;
  }

  /**
   * LOHACO の送料。「単品購入で送料無料」の商品は 0円、
   * ほかは「3,780円(税込)以上で基本配送料550円(税込)無料」の案内と価格から決める
   */
  extractLohacoShippingFee(price) {
    const text = this.getScanText({ scripts: false }).normalize("NFKC").replace(/[,\s]/g, "");
    if (text.includes("単品購入で送料無料")) return 0;
    const rule = text.match(/(\d+)円(?:\(税込\))?以上で基本配送料(\d+)円/);
    if (!rule || !(price > 0)) return null;
    return price >= parseInt(rule[1], 10) ? 0 : parseInt(rule[2], 10);
  }

  /**
   * 価格（税込）の抽出
   */
  extractPrice() {
    // 1. メタタグ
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

    // 2. ヤフショ用の価格セレクタ
    const priceSelectors = [
      ".elPriceValue",         
      ".elPriceNumber",
      "[class*='PriceValue' i]",
      "[class*='PriceNumber' i]",
      ".price",
      ".item-price",
      'span[itemprop="price"]',
    ];

    for (const selector of priceSelectors) {
      const el = this.doc.querySelector(selector);
      if (el) {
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
   * ポイントやクーポンを探すときに除外する、共通エリア・おすすめ欄のセレクタ
   * （ヘッダー・フッター・おすすめ欄にある、ほかの商品のポイントやクーポンを拾わないため）
   */
  static get EXCLUDED_AREA_SELECTOR() {
    return "header, footer, nav, menu, [class*='recommend' i], #commonHeader, #commonFooter, #ycgheader, #ycgfooter";
  }

  /** 共通エリア・おすすめ欄を除いた本文のテキスト */
  getScanText({ scripts = true } = {}) {
    if (!this.doc.body) return "";
    const clone = this.doc.body.cloneNode(true);
    if (!scripts) clone.querySelectorAll("script, style, noscript").forEach((el) => el.remove());
    clone.querySelectorAll(YahooProvider.EXCLUDED_AREA_SELECTOR).forEach((el) => el.remove());
    return clone.textContent || "";
  }

  /**
   * 獲得PayPayポイントの抽出
   */
  extractPoints() {
    let totalPoints = 0;
    let hasFoundPoints = false;

    // 1. ページ全文からすべての空白・改行・カンマを排除し、キーワード周辺からpt付き数値を抽出
    if (this.doc.body) {
      // 共通エリア・おすすめ欄を除いた本文から、全角半角スペース、改行、タブ、ノーブレークスペース(\u00a0)、カンマを完全に消去
      const text = this.getScanText()
        .replace(/[,、]/g, "")
        .replace(/[\s\u00a0\t\r\n]/g, "");

      // 「今すぐ利用」のポイント数を厳密に狙い撃ち (直後にパーセンテージ % が含まれる内訳の構造のみ)
      const immediateMatch = text.match(/今すぐ利用.{0,10}?\d+(?:\.\d+)?%.{0,10}?(\d+)(?:pt|ポイント|円相当)/i);
      let immediatePoints = 0;
      if (immediateMatch) {
        immediatePoints = parseInt(immediateMatch[1], 10);
        totalPoints += immediatePoints;
        hasFoundPoints = true;
        console.log("ResearchDeck: 「今すぐ利用」を検出:", immediatePoints);
      }

      // 「獲得」のポイント数を厳密に狙い撃ち (直後にパーセンテージ % が含まれる内訳の構造のみ)
      const afterMatch = text.match(/獲得.{0,15}?\d+(?:\.\d+)?%.{0,10}?(\d+)(?:pt|ポイント|円相当)/i);
      let afterPoints = 0;
      if (afterMatch) {
        afterPoints = parseInt(afterMatch[1], 10);
        totalPoints += afterPoints;
        hasFoundPoints = true;
        console.log("ResearchDeck: 「獲得」を検出:", afterPoints);
      }

      // 右側サイドバーなどの「X%獲得(Ypt)」の記述を、獲得側が0だった場合のフォールバックで検索
      if (afterPoints === 0) {
        const sidebarMatch = text.match(/\d+(?:\.\d+)?%獲得\(?(\d+)(?:pt|ポイント)/i);
        if (sidebarMatch) {
          const sidebarPoints = parseInt(sidebarMatch[1], 10);
          totalPoints += sidebarPoints;
          hasFoundPoints = true;
          console.log("ResearchDeck: 「%獲得」を検出:", sidebarPoints);
        }
      }
    }

    if (hasFoundPoints && totalPoints > 0) {
      console.log(`ResearchDeck: ヤフショ「今すぐ利用＋獲得」ポイントの自動合計に成功: ${totalPoints}pt`);
      return totalPoints;
    }

    // --- 従来のフォールバック抽出 ---
    // 「内訳」周辺からの抽出（最も頑健）
    const allElements = this.doc.getElementsByTagName("*");
    for (const el of allElements) {
      if (el.closest(YahooProvider.EXCLUDED_AREA_SELECTOR)) continue;
      if (el.textContent && /^(内訳|ポイントの内訳|PayPayの内訳)$/i.test(el.textContent.trim())) {
        let parent = el.parentElement;
        for (let depth = 0; depth < 4; depth++) {
          if (!parent) break;
          const parentText = parent.textContent.replace(/[,、]/g, "");
          const match = parentText.match(/(\d+)\s*(?:ポイント|円相当|円分)/);
          if (match) {
            const val = parseInt(match[1], 10);
            if (val > 0 && val < 1000000) return val;
          }
          parent = parent.parentElement;
        }
      }
    }

    // セレクタによる抽出
    const pointSelectors = [
      ".elItemGrandPoint",
      ".elPointCount",
      "[class*='GrandPoint' i]",
      "[class*='PointCount' i]",
      "[class*='PointDisplay' i]",
    ];

    for (const selector of pointSelectors) {
      const el = Array.from(this.doc.querySelectorAll(selector))
        .find((candidate) => !candidate.closest(YahooProvider.EXCLUDED_AREA_SELECTOR));
      if (el) {
        const text = el.textContent.replace(/[,、]/g, "");
        const match = text.match(/(\d+)\s*(?:ポイント|円相当|円分)/);
        if (match) return parseInt(match[1], 10);

        const numMatch = text.match(/\d+/);
        if (numMatch) {
          const num = parseInt(numMatch[0], 10);
          if (num > 0 && num < 1000000) return num;
        }
      }
    }

    return 0;
  }

  /**
   * クーポンの抽出（%割引・値引き上限・初回/アプリ限定クーポンの除外に対応）
   * Yahoo!ショッピングでは、商品価格の近くに「50%OFFクーポン」のような要約表示があり、
   * 少し離れた詳細カードに「お買い物が初めての方へ アプリ限定」「値引き上限500円」などの条件が書かれる。
   * そのため 2 段階でスキャンし、詳細カード側の条件・上限を要約表示側にも反映する。
   */
  extractCoupon(currentPrice = 0) {
    const couponSelectors = [
      ".elItemCoupon",
      ".elCoupon",
      ".shop-coupon",
      ".coupon-badge",
      "[class*='coupon' i]"
    ];

    const matchedElements = new Set();
    for (const selector of couponSelectors) {
      try {
        const elements = this.doc.querySelectorAll(selector);
        for (const el of elements) {
          // ヘッダー、フッター、ナビゲーション、メニュー、おすすめ等の共通・広告エリアにあるものは除外
          if (el.closest(YahooProvider.EXCLUDED_AREA_SELECTOR) || el.closest("[class*='header' i], [class*='footer' i], [class*='menu' i]")) {
            continue;
          }
          matchedElements.add(el);
        }
      } catch (e) {}
    }

    const YEN_PATTERN = /(\d+)\s*円\s*(?:OFF|off|オフ|引|クーポン|割引)/g;
    const PERCENT_PATTERN = /(\d+)\s*%\s*(?:OFF|off|オフ|引|クーポン|割引)/g;

    const getDiscountTokens = (text) => {
      const clean = (text || "").replace(/[,、]/g, "");
      const tokens = new Set();
      for (const m of clean.matchAll(PERCENT_PATTERN)) tokens.add(`p:${m[1]}`);
      for (const m of clean.matchAll(YEN_PATTERN)) tokens.add(`y:${m[1]}`);
      return tokens;
    };

    // 要素自身と、兄弟要素に条件（「値引き上限500円」「初めての方へ」等）が置かれている場合の親カード文脈をまとめる
    const getCouponContextText = (el) => {
      let target = el;
      const baseTokens = getDiscountTokens(el.textContent || "");
      let parent = el.parentElement;
      for (let depth = 0; depth < 2 && parent; depth++) {
        if (parent.matches(YahooProvider.EXCLUDED_AREA_SELECTOR)) break;
        const pText = (parent.textContent || "").replace(/\s+/g, " ").trim();
        // 複数クーポンや商品情報全体を含む巨大コンテナは参照しない
        if (pText.length > 220) break;
        // 親要素に別の金額・別パーセントのクーポンが混ざる場合は、複数クーポン一覧の枠なので遡らない
        const parentTokens = getDiscountTokens(pText);
        if (baseTokens.size > 0 && parentTokens.size > baseTokens.size) break;
        if (this.extractMaxDiscountLimit(pText) > 0 || this.isRestrictedCouponText(pText) || this.extractMinPurchaseLimit(pText) > 0) {
          target = parent;
        }
        parent = parent.parentElement;
      }
      return (target.textContent || "").replace(/[,、]/g, "");
    };

    // --- パス 1: 詳細カード側から、各 % / 円クーポンの制限（初回・アプリ限定）と値引き上限・最低購入額を収集 ---
    const restrictedPercents = new Set();
    const restrictedYens = new Set();
    const percentMaxLimits = new Map();
    const percentMinLimits = new Map();
    const yenMinLimits = new Map();

    const candidates = [];
    for (const el of matchedElements) {
      const rawText = (el.textContent || "").replace(/[,、]/g, "");
      const contextText = getCouponContextText(el);
      candidates.push({ rawText, contextText });

      // 巨大コンテナや複数クーポンを束ねた一覧枠は他クーポンを巻き込む恐れがあるため条件収集から除外
      if (contextText.length > 250 || getDiscountTokens(contextText).size > 1) continue;

      const isRestricted = this.isRestrictedCouponText(contextText);
      const maxLimit = this.extractMaxDiscountLimit(contextText);
      const minLimit = this.extractMinPurchaseLimit(contextText);

      for (const match of contextText.matchAll(PERCENT_PATTERN)) {
        const pct = parseInt(match[1], 10);
        if (pct <= 0 || pct > 100) continue;
        if (isRestricted) restrictedPercents.add(pct);
        if (maxLimit > 0) {
          const prev = percentMaxLimits.get(pct);
          percentMaxLimits.set(pct, prev ? Math.min(prev, maxLimit) : maxLimit);
        }
        if (minLimit > 0) {
          const prev = percentMinLimits.get(pct);
          percentMinLimits.set(pct, prev ? Math.max(prev, minLimit) : minLimit);
        }
      }

      for (const match of contextText.matchAll(YEN_PATTERN)) {
        const yen = parseInt(match[1], 10);
        if (yen <= 0) continue;
        if (isRestricted) restrictedYens.add(yen);
        if (minLimit > 0) {
          const prev = yenMinLimits.get(yen);
          yenMinLimits.set(yen, prev ? Math.max(prev, minLimit) : minLimit);
        }
      }
    }

    // --- パス 2: 収集した制限・上限を踏まえて有効なクーポン割引額を算出 ---
    const couponValues = [];
    for (const { rawText, contextText } of candidates) {
      if (this.isRestrictedCouponText(contextText)) continue;

      const localMinLimit = this.extractMinPurchaseLimit(contextText);
      const localMaxLimit = this.extractMaxDiscountLimit(contextText);

      // 1. 円引きクーポンの判定 (例: 500円OFF, 500円引き)
      for (const match of rawText.matchAll(YEN_PATTERN)) {
        const yen = parseInt(match[1], 10);
        if (yen <= 0 || restrictedYens.has(yen)) continue;
        const minLimit = Math.max(localMinLimit, yenMinLimits.get(yen) || 0);
        if (minLimit > 0 && currentPrice > 0 && currentPrice < minLimit) continue;
        couponValues.push(yen);
      }

      // 2. %引きクーポンの判定 (例: 5%OFF, 10%引き。値引き上限があれば上限でキャップ)
      for (const match of rawText.matchAll(PERCENT_PATTERN)) {
        const pct = parseInt(match[1], 10);
        if (pct <= 0 || pct > 100 || currentPrice <= 0) continue;
        if (restrictedPercents.has(pct)) continue;
        const minLimit = Math.max(localMinLimit, percentMinLimits.get(pct) || 0);
        if (minLimit > 0 && currentPrice < minLimit) continue;

        let discount = Math.floor(currentPrice * (pct / 100));
        const sharedMax = percentMaxLimits.get(pct) || 0;
        const cap = (localMaxLimit > 0 && sharedMax > 0)
          ? Math.min(localMaxLimit, sharedMax)
          : (localMaxLimit || sharedMax);
        if (cap > 0) {
          discount = Math.min(discount, cap);
        }
        couponValues.push(discount);
      }
    }

    return couponValues.length > 0 ? Math.max(...couponValues) : 0;
  }

  /**
   * 値引き上限額の抽出（例: 「値引き上限500円」「割引上限1,000円」「最大500円OFF」「上限1万円」）
   */
  extractMaxDiscountLimit(text) {
    if (!text) return 0;
    const cleanText = text.replace(/[,、]/g, "");
    const yenMatch = cleanText.match(/(?:値引き|割引|利用)?上限\s*[:：]?\s*(\d+)\s*円/)
      || cleanText.match(/最大\s*(\d+)\s*円\s*(?:OFF|off|オフ|引|割引|まで)/);
    if (yenMatch) return parseInt(yenMatch[1], 10);

    const manYenMatch = cleanText.match(/(?:値引き|割引|利用)?上限\s*[:：]?\s*(\d+(?:\.\d+)?)\s*万円/)
      || cleanText.match(/最大\s*(\d+(?:\.\d+)?)\s*万円\s*(?:OFF|off|オフ|引|割引|まで)/);
    if (manYenMatch) return Math.floor(parseFloat(manYenMatch[1]) * 10000);

    return 0;
  }

  /**
   * 通常のブラウザ仕入れでは使えない初回限定・アプリ限定クーポンかどうかを判定
   */
  isRestrictedCouponText(text) {
    if (!text) return false;
    return /お買い物が初めての方|初めてのお買い物|初回購入限定|初回限定|アプリ限定|アプリでの購入限定/.test(text);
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
}
