// ============================================================
// ResearchDeck - AmazonProvider (Amazon商品ページデータ抽出)
// Amazonの商品詳細ページからASINと価格などのデータを抽出します
// ============================================================

class AmazonProvider extends BaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "Amazon.co.jp";
    this.pointsName = "還元ポイント";
    this.extraPointName = "その他還元";
    this.extraPointRateDefault = 0;
    this.dotClass = "rd-dot-market";
  }

  /**
   * データを抽出して共通オブジェクトを返す
   * @returns {Object} 共通データ構造
   */
  extractData() {
    const asin = this.extractAsin();
    const price = this.extractPrice();

    return {
      asin: asin,
      janCode: null, // SP-API結果から後で補完される
      price: price, // Amazonでの販売価格（初期値）
      points: 0,
      rawPoints: 0,
      coupon: 0,
      pointRate: 0,
      extraPointRate: 0,
      netCost: 0, // 最初は仕入れ値未入力のため実質 0
      monthlyBought: this.extractMonthlyBought() // 「過去1か月で◯点以上購入されました」（無ければ null）
    };
  }

  /**
   * 商品ページの「過去1か月で◯点以上購入されました」を読む（Amazon 自身の数字。出ない商品も多い）。
   * 「1万点以上」「1K+ bought in past month」（英語表示）も読む。
   * おすすめ欄や「新しいモデル」の枠など、ほかの商品にも同じ文が出るので、この文のための欄
   * （id に social-proofing / socialProofing を含む要素）の中だけを見る。中央の列全体は見ない。
   * @returns {{count: number, text: string}|null}
   */
  extractMonthlyBought() {
    const els = this.doc.querySelectorAll('[id*="social-proofing" i], [id*="socialProofing" i]');
    for (const el of els) {
      const text = (el.textContent || "").replace(/\s+/g, " ");
      const ja = text.match(/過去\s*1\s*[かヶケカヵ]\s*月で\s*(\d[\d,.]*)\s*(万)?\s*点以上購入/);
      if (ja) {
        const count = Math.round(parseFloat(ja[1].replace(/,/g, "")) * (ja[2] ? 10000 : 1));
        if (count > 0) return { count, text: ja[0] };
      }
      const en = text.match(/(\d[\d,.]*)\s*(K|M)?\+\s*bought in past month/i);
      if (en) {
        const unit = en[2] ? (en[2].toUpperCase() === "M" ? 1000000 : 1000) : 1;
        const count = Math.round(parseFloat(en[1].replace(/,/g, "")) * unit);
        if (count > 0) return { count, text: en[0] };
      }
    }
    return null;
  }

  /**
   * Amazonの商品詳細ページからASINを抽出
   * @returns {string|null} ASIN
   */
  extractAsin() {
    // 1. input#ASIN から取得
    const asinInput = this.doc.getElementById("ASIN") || this.doc.querySelector("input[name='ASIN']");
    if (asinInput && asinInput.value && asinInput.value.trim().length === 10) {
      return asinInput.value.trim();
    }

    // 2. URLから取得
    const match = this.doc.location.href.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (match) {
      return match[1];
    }
    return null;
  }

  /**
   * Amazonの商品詳細ページから価格を抽出
   * ページの作りは商品の種類で違うので、上から順に試して、最初に読めた値を使う。
   * ファッションなどのページでは span.a-price の a-offscreen が空で、価格は span.priceToPay と
   * #twister-plus-price-data-price（隠し入力欄）にだけ入っている（2026-12 にサンリオのマスコットで確かめた）。
   * span.a-price は広告やほかの出品の価格にも使われるので、最後の手段にする。
   * @returns {number} 価格
   */
  extractPrice() {
    const priceSelectors = [
      "span.apexPriceToPay span.a-offscreen",
      "#price_inside_buybox",
      "#priceblock_ourprice",
      "#priceblock_dealprice",
      "span.priceToPay span.a-offscreen",
      "span.priceToPay span.a-price-whole",
      "span.priceToPay",
      "#twister-plus-price-data-price",
      "#corePrice_feature_div span.a-price-whole",
      "span.a-price span.a-offscreen"
    ];
    for (const selector of priceSelectors) {
      const el = this.doc.querySelector(selector);
      if (el) {
        const text = el.tagName === "INPUT" ? (el.value || "") : (el.textContent || "");
        const parsed = parseInt(text.replace(/[^0-9]/g, ""), 10);
        if (!isNaN(parsed) && parsed > 0) {
          return parsed;
        }
      }
    }
    return 0;
  }
}
