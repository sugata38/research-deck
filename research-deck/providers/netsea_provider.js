// ============================================================
// ResearchDeck - NetseaProvider (NETSEA 商品ページデータ抽出)
// BtoB 卸サイト NETSEA（www.netsea.jp/shop/...）の商品詳細ページから
// バリエーション別の JAN・税抜卸単価・消費税率・セット毎数量・在庫状況を読み取ります。
// ============================================================

// Node.js テスト環境で BaseProvider を読み込むためのフォールバック
const NetseaBaseProvider = typeof BaseProvider !== "undefined"
  ? BaseProvider
  : require("./base_provider.js");

class NetseaProvider extends NetseaBaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "NETSEA";
    this.mode = "wholesale";
    this.pointsName = "ポイント";
    this.extraPointName = "追加ポイント";
    this.extraPointRateDefault = 0;
    this.dotClass = "rd-dot-wholesale";
  }

  /**
   * 共通エリア・おすすめ欄に含まれる要素か判定（誤検知防止）
   */
  isExcludedElement(el) {
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(
      el.closest('header, footer, nav, menu, .cxenseReccomend, ul.relatedWord, [class*="recommend" i]')
    );
  }

  /**
   * テキスト内の最初の整数金額（カンマ区切り対応）を取り出す
   * @param {string} text
   * @returns {number|null}
   */
  parseIntPrice(text) {
    if (!text) return null;
    const normalized = String(text).normalize("NFKC");
    const m = normalized.match(/(\d[\d,]*)/);
    if (!m) return null;
    const value = parseInt(m[1].replace(/,/g, ""), 10);
    return Number.isNaN(value) ? null : value;
  }

  /**
   * 商品タイトルを取得する（割引吹き出し .discountPopBalloon を除外）
   * @returns {string}
   */
  extractTitle() {
    const h1 = this.doc.querySelector("h1.itemNameHd");
    if (h1 && !this.isExcludedElement(h1)) {
      const cloned = h1.cloneNode(true);
      cloned.querySelectorAll(".discountPopBalloon, .balloonWrap, .discountBalloon").forEach((el) => el.remove());
      const cleaned = (cloned.textContent || "").replace(/\s+/g, " ").trim();
      if (cleaned) return cleaned;
    }

    // JSON-LD からフォールバック
    const jsonLd = this.extractProductJsonLd();
    if (jsonLd && jsonLd.name) return String(jsonLd.name).trim();

    return (this.doc.title || "").replace(/\s*[\|｜].*$/, "").trim();
  }

  /**
   * JSON-LD の Product オブジェクトを取得する
   * @returns {Object|null}
   */
  extractProductJsonLd() {
    const jsonLdEls = this.doc.querySelectorAll('script[type="application/ld+json"]');
    for (const el of jsonLdEls) {
      try {
        const data = JSON.parse(el.textContent);
        const objects = Array.isArray(data) ? data : [data];
        for (const obj of objects) {
          if (obj && (obj["@type"] === "Product" || (typeof obj["@type"] === "string" && obj["@type"].includes("Product")))) {
            return obj;
          }
        }
      } catch {
        // JSON パース失敗は無視
      }
    }
    return null;
  }

  /**
   * パンくずリストから軽減税率（食品・飲料、ただし酒類を除く）対象か推測する
   * @returns {boolean}
   */
  isFoodCategory() {
    const links = Array.from(this.doc.querySelectorAll("ul.topicsPath li a"));
    const texts = links.map((a) => (a.textContent || "").trim());
    const hrefs = links.map((a) => a.getAttribute("href") || "");
    const joined = texts.join(" ");

    // 酒類は食品カテゴリ配下でも消費税 10%（標準税率）
    if (/お酒|酒類|アルコール|ビール|ワイン|日本酒|焼酎|ウイスキー|チューハイ/.test(joined)) {
      return false;
    }

    const hasFoodCategoryId = hrefs.some((href) => /[?&]category_id=8(?:\d{0,2})?(?:&|$)/.test(href));
    if (hasFoodCategoryId) return true;

    return /食品・飲料|食品|飲料|お菓子|スイーツ|ドリンク|グルメ/.test(joined);
  }

  /**
   * 行の税抜額・税込額・消費税額から 8% / 10% を高精度判定する
   * 金額が小さすぎて 8% と 10% の税額に差が出ない場合はパンくず判定へフォールバックする
   */
  inferTaxRate(exTax, incTax, taxAmount, defaultIsFood) {
    if (exTax > 0) {
      const actualTax = taxAmount !== null
        ? taxAmount
        : (incTax !== null && incTax >= exTax ? incTax - exTax : null);
      if (actualTax !== null) {
        const tax8 = Math.floor(exTax * 0.08);
        const tax10 = Math.floor(exTax * 0.10);
        if (tax8 !== tax10) {
          const diff8 = Math.abs(actualTax - tax8);
          const diff10 = Math.abs(actualTax - tax10);
          if (diff8 <= 1 && diff8 < diff10) return 8;
          if (diff10 <= 1 && diff10 < diff8) return 10;
        }
      }
    }
    return defaultIsFood ? 8 : 10;
  }

  /**
   * p.breakdownTxt（例: "メーカー品番：0726-5011 JAN：4946842700219 商品管理枝番号：-"）を解析
   */
  parseBreakdownMeta(text) {
    const normalized = String(text || "").normalize("NFKC").replace(/\s+/g, " ");
    let janCode = null;
    let mpn = null;

    const janMatch = normalized.match(/JAN\s*[:：]\s*(\d{8,13})/i);
    if (janMatch && this.isValidJanCode(janMatch[1])) {
      janCode = janMatch[1];
    }

    const mpnMatch = normalized.match(/メーカー品番\s*[:：]\s*([^\s]+)/);
    if (mpnMatch && mpnMatch[1] !== "-" && mpnMatch[1] !== "ー") {
      mpn = mpnMatch[1];
    }

    return { janCode, mpn };
  }

  /**
   * 在庫状況のセルからステータスを判定する
   */
  parseStockCell(cell) {
    if (!cell) return { stockStatus: "unknown", stockText: "" };
    const text = (cell.textContent || "").replace(/\s+/g, " ").trim();
    if (/品切れ|在庫なし|売り切れ|売切/.test(text)) {
      return { stockStatus: "out_of_stock", stockText: "品切れ中" };
    }
    if (/残りわずか|△/.test(text)) {
      return { stockStatus: "low_stock", stockText: "残りわずか" };
    }
    if (/在庫あり|[◯○◎]/.test(text)) {
      return { stockStatus: "in_stock", stockText: "在庫あり" };
    }
    return { stockStatus: "unknown", stockText: "" };
  }

  /**
   * 詳細価格表（#detailPriceTable）から全バリエーションを抽出する
   */
  extractVariantsFromDetailTable(defaultIsFood) {
    const rows = Array.from(this.doc.querySelectorAll("#detailPriceTable tbody tr"));
    const variants = [];

    for (const tr of rows) {
      if (this.isExcludedElement(tr)) continue;
      const cells = Array.from(tr.querySelectorAll("td"));
      if (cells.length < 4) continue;

      const directId = (cells[0]?.textContent || "").replace(/\s+/g, " ").trim();
      const breakdownCell = tr.querySelector("td.breakdownName") || cells[1];
      const label = (
        breakdownCell?.querySelector("p.breakdownName")?.textContent ||
        breakdownCell?.textContent ||
        directId ||
        `バリエーション${variants.length + 1}`
      ).replace(/\s+/g, " ").trim();

      const metaText = breakdownCell?.querySelector("p.breakdownTxt")?.textContent || "";
      const { janCode, mpn } = this.parseBreakdownMeta(metaText);

      // 割引時は p.price.afterPrice を優先（p.beforePrice は割引前なので無視）
      const unitPriceEl = tr.querySelector("p.price.afterPrice") || tr.querySelector("p.price");
      let unitPriceExTax = unitPriceEl ? this.parseIntPrice(unitPriceEl.textContent) : null;

      // セット毎数量（例: "24点" → 24）
      let setQuantity = 1;
      const qtyCell = cells[4];
      if (qtyCell) {
        const qtyMatch = (qtyCell.textContent || "").normalize("NFKC").match(/(\d[\d,]*)\s*点/);
        if (qtyMatch) {
          const parsedQty = parseInt(qtyMatch[1].replace(/,/g, ""), 10);
          if (!Number.isNaN(parsedQty) && parsedQty >= 1) {
            setQuantity = parsedQty;
          }
        }
      }

      // セット卸額（税込・税抜・消費税）
      const setPriceIncTax = this.parseIntPrice(tr.querySelector("p.taxIncluded")?.textContent);
      const setPriceExTax = this.parseIntPrice(tr.querySelector("p.excludingTax")?.textContent);
      const taxAmount = this.parseIntPrice(tr.querySelector("p.consumptionTax")?.textContent);

      // 単価が直接取れない場合はセット税抜卸額 ÷ セット数量で補完
      if (unitPriceExTax === null && setPriceExTax !== null && setQuantity > 0) {
        unitPriceExTax = Math.round(setPriceExTax / setQuantity);
      }

      // 希望小売価格（参考上代）
      const msrpText = (cells[2]?.textContent || "").trim();
      const msrpExTax = /オープン/.test(msrpText) ? null : this.parseIntPrice(msrpText);

      const taxRate = this.inferTaxRate(setPriceExTax, setPriceIncTax, taxAmount, defaultIsFood);
      const { stockStatus, stockText } = this.parseStockCell(cells[cells.length - 1]);

      variants.push({
        id: directId || `sku-${variants.length + 1}`,
        label,
        janCode,
        mpn,
        unitPriceExTax: unitPriceExTax ?? 0,
        msrpExTax,
        setQuantity,
        setPriceExTax: setPriceExTax ?? ((unitPriceExTax ?? 0) * setQuantity),
        setPriceIncTax: setPriceIncTax ?? null,
        taxAmount,
        taxRate,
        stockStatus,
        stockText,
      });
    }

    return variants;
  }

  /**
   * ページ上部の簡易価格表（.summaryPriceTable）からのフォールバック抽出
   */
  extractVariantsFromSummaryTable(defaultIsFood) {
    const rows = Array.from(this.doc.querySelectorAll(".summaryPriceTableWrap table.summaryPriceTable tbody tr"));
    const variants = [];

    for (const tr of rows) {
      if (this.isExcludedElement(tr)) continue;
      const label = (tr.querySelector(".summaryName")?.textContent || tr.querySelector("th")?.textContent || "").replace(/\s+/g, " ").trim();
      const unitPriceEl = tr.querySelector("p.price.afterPrice") || tr.querySelector("p.price");
      const unitPriceExTax = unitPriceEl ? this.parseIntPrice(unitPriceEl.textContent) : null;
      const setPriceIncTax = this.parseIntPrice(tr.querySelector("p.taxIncluded")?.textContent);
      const setPriceExTax = this.parseIntPrice(tr.querySelector("p.excludingTax")?.textContent);
      const setNumMatch = (tr.querySelector("p.setNumber")?.textContent || "").normalize("NFKC").match(/(\d[\d,]*)\s*点/);
      const setQuantity = setNumMatch ? Math.max(1, parseInt(setNumMatch[1].replace(/,/g, ""), 10)) : 1;
      const taxRate = this.inferTaxRate(setPriceExTax, setPriceIncTax, null, defaultIsFood);
      const cells = Array.from(tr.querySelectorAll("td"));
      const { stockStatus, stockText } = this.parseStockCell(cells[cells.length - 1]);

      if (unitPriceExTax !== null || setPriceExTax !== null) {
        variants.push({
          id: `summary-${variants.length + 1}`,
          label: label || `バリエーション${variants.length + 1}`,
          janCode: null,
          mpn: null,
          unitPriceExTax: unitPriceExTax ?? Math.round((setPriceExTax || 0) / setQuantity),
          msrpExTax: null,
          setQuantity,
          setPriceExTax: setPriceExTax ?? ((unitPriceExTax ?? 0) * setQuantity),
          setPriceIncTax,
          taxAmount: null,
          taxRate,
          stockStatus,
          stockText,
        });
      }
    }

    return variants;
  }

  /**
   * 初期選択するバリエーションのインデックスを決定する
   * 優先順位: 在庫あり×有効JAN → 有効JAN → 在庫あり → 先頭
   */
  pickDefaultVariantIndex(variants) {
    if (!variants.length) return 0;
    const isAvailable = (v) => v.stockStatus !== "out_of_stock";

    const idx1 = variants.findIndex((v) => isAvailable(v) && Boolean(v.janCode));
    if (idx1 >= 0) return idx1;

    const idx2 = variants.findIndex((v) => Boolean(v.janCode));
    if (idx2 >= 0) return idx2;

    const idx3 = variants.findIndex((v) => isAvailable(v));
    if (idx3 >= 0) return idx3;

    return 0;
  }

  /**
   * データを抽出して卸サイト共通オブジェクトを返す
   */
  extractData() {
    const title = this.extractTitle();
    const defaultIsFood = this.isFoodCategory();
    const jsonLdData = this.extractFromJsonLd();

    let variants = this.extractVariantsFromDetailTable(defaultIsFood);
    if (variants.length === 0) {
      variants = this.extractVariantsFromSummaryTable(defaultIsFood);
    }

    // 単一バリエーションでテーブル側に JAN が無い場合のみ、JSON-LD の JAN で補完する
    if (variants.length === 1 && !variants[0].janCode && jsonLdData && jsonLdData.jan) {
      variants[0].janCode = jsonLdData.jan;
    }

    // 価格テーブル自体が無いケース（取引申請前で卸価格非公開など）
    const priceHidden = variants.length === 0 || variants.every((v) => !(v.unitPriceExTax > 0));
    const selectedVariantIndex = this.pickDefaultVariantIndex(variants);
    const selected = variants[selectedVariantIndex] || null;

    const janCode = selected ? selected.janCode : (jsonLdData && jsonLdData.jan ? jsonLdData.jan : null);
    const wholesalePrice = selected ? selected.unitPriceExTax : 0;
    const taxRate = selected ? selected.taxRate : (defaultIsFood ? 8 : 10);

    return {
      mode: "wholesale",
      title,
      janCode,
      price: wholesalePrice,
      wholesalePrice,
      taxRate,
      packSize: 1,
      shippingPerUnit: 0,
      setQuantity: selected ? selected.setQuantity : 1,
      setPriceExTax: selected ? selected.setPriceExTax : 0,
      setPriceIncTax: selected ? selected.setPriceIncTax : null,
      stockStatus: selected ? selected.stockStatus : "unknown",
      stockText: selected ? selected.stockText : "",
      priceHidden,
      selectedVariantIndex,
      variants,
      // 既存小売プロバイダーとの互換フィールド
      points: 0,
      rawPoints: 0,
      coupon: 0,
      pointRate: 0,
      extraPointRate: 0,
      netCost: 0,
    };
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { NetseaProvider };
}
