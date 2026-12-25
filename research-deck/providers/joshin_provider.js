// ============================================================
// ResearchDeck - JoshinProvider
// Joshin webショップ（joshinweb.jp）の商品ページからデータを読み取るプロバイダー
// JAN と価格は構造化データ（JSON-LD）に、ポイントと送料無料の表示は価格の欄にある（2026-12 に実際のページで確かめた）
// ============================================================

class JoshinProvider extends BaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "ジョーシン";
    this.pointsName = "ジョーシンポイント";
  }

  extractData() {
    const product = this.getJsonLdProduct();
    // 価格・ポイントの欄。おすすめ商品のポイントを拾わないよう、この欄の中だけを見る
    const rows = [...this.doc.querySelectorAll(".info_titlebox02_list01 li")].map((li) => li.textContent || "");
    const priceText = rows.find((text) => /価格/.test(text)) || "";
    const price = this.getJsonLdPrice(product) || this.parseFirstNumber(priceText);
    const points = this.parsePointText(rows.find((text) => /ポイント/.test(text)));

    return {
      title: product?.name || "",
      janCode: this.normalizeStoreJanCode(product?.sku) || this.extractJanFromUrl(),
      price,
      points,
      rawPoints: points,
      coupon: 0,
      shippingFee: this.extractShippingFee(priceText, price),
      netCost: price - points,
    };
  }

  /** 商品ページの URL は「…/<JAN>.html」 */
  extractJanFromUrl() {
    const match = window.location.pathname.match(/\/(\d{8}|\d{13})\.html$/);
    return match ? this.normalizeStoreJanCode(match[1]) : null;
  }

  /**
   * 送料。価格の横に「送料無料」とあれば 0円。
   * 無いときは、送料の決まり（https://joshinweb.jp/delivery.html ）で決める:
   *   2,980円未満は 550円。音楽・映像ソフト・書籍（/dp/ の商品）は 1,980円未満で 390円
   * それ以上の価格で「送料無料」と出ていない商品は、額が分からないので null
   */
  extractShippingFee(priceText, price) {
    if (this.parseShippingText(priceText) === 0) return 0;
    if (!(price > 0)) return null;
    const isSoft = window.location.pathname.startsWith("/dp/");
    if (isSoft) return price < 1980 ? 390 : null;
    return price < 2980 ? 550 : null;
  }
}
