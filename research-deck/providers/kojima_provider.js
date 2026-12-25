// ============================================================
// ResearchDeck - KojimaProvider
// コジマネット（www.kojima.net）の商品ページからデータを読み取るプロバイダー
// JAN と価格は構造化データ（JSON-LD）に、ポイント・送料は商品情報の表にある（2026-12 に実際のページで確かめた）
// ============================================================

class KojimaProvider extends BaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "コジマネット";
    this.pointsName = "くらし応援ポイント";
  }

  extractData() {
    const product = this.getJsonLdProduct();
    const price = this.getJsonLdPrice(product) || this.parseFirstNumber(this.readRow("コジマネット価格"));
    const points = this.parsePointText(this.readRow("ポイント"));
    const coupon = this.extractCoupon(price);

    return {
      title: product?.name || "",
      janCode: this.normalizeStoreJanCode(product?.sku)
        || this.normalizeStoreJanCode(new URLSearchParams(window.location.search).get("prod")),
      price,
      points,
      rawPoints: points,
      coupon,
      shippingFee: this.extractShippingFee(),
      netCost: price - points - coupon,
    };
  }

  /** 商品情報の表（dt が見出し、dd が値）から、見出しに label を含む行の値を読む。最初に見つかったもの */
  readRow(label) {
    for (const dt of this.doc.querySelectorAll(".molProductText dl.molProductDefinition dt")) {
      if ((dt.textContent || "").includes(label)) return dt.nextElementSibling?.textContent || "";
    }
    return "";
  }

  /** 基本配送料。「無料」は 0円、額が無いとき（「別途」など）は null */
  extractShippingFee() {
    const text = this.readRow("基本配送料").normalize("NFKC").replace(/[,\s]/g, "");
    const yen = text.match(/(\d+)円/);
    if (yen) return parseInt(yen[1], 10);
    return text.startsWith("無料") ? 0 : null;
  }

  /**
   * 商品名の下の「クーポン利用で 10%引き」。おすすめ商品のクーポンは a.block-link の中にあるので除く
   */
  extractCoupon(price) {
    const texts = [...this.doc.querySelectorAll(".molProductText p.normal-text b")]
      .filter((el) => !el.closest("a"))
      .map((el) => el.textContent || "")
      .filter((text) => /クーポン/.test(text));
    return Math.max(0, ...texts.map((text) => this.parseCouponText(text, price)));
  }
}
