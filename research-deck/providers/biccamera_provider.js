// ============================================================
// ResearchDeck - BiccameraProvider
// ビックカメラ.com（www.biccamera.com）の商品ページからデータを読み取るプロバイダー
// （楽天ビックは rakuten_provider.js）
// 価格は構造化データ（JSON-LD）に、JAN はページの中のデータ（goodsStkNo）にある（2026-12 に実際のページで確かめた）
// ============================================================

class BiccameraProvider extends BaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "ビックカメラ.com";
    this.pointsName = "ビックポイント";
  }

  extractData() {
    const product = this.getJsonLdProduct();
    const price = this.getJsonLdPrice(product) || this.parseFirstNumber(this.readText(".bcs_table_price .bcs_price"));
    const points = this.parsePointText(this.readText(".bcs_table_price .bcs_point"));
    const coupon = this.extractCoupon(price);

    return {
      title: product?.name || "",
      janCode: this.extractJanCode(),
      price,
      points,
      rawPoints: points,
      coupon,
      shippingFee: this.parseShippingText(this.readText(".bcs_purchaseBox .delv_bold")),
      netCost: price - points - coupon,
    };
  }

  readText(selector) {
    return this.doc.querySelector(selector)?.textContent || "";
  }

  /** 画面には JAN が出ないので、ページの中のデータから読む */
  extractJanCode() {
    for (const script of this.doc.querySelectorAll("script:not([src])")) {
      const match = (script.textContent || "").match(/goodsStkNo\\?"\s*:\s*\\?"(\d+)/);
      if (match) return this.normalizeStoreJanCode(match[1]);
    }
    return null;
  }

  /** 「この商品のキャンペーン」の欄のクーポン（「特別クーポン [20%引き]」） */
  extractCoupon(price) {
    const texts = [...this.doc.querySelectorAll("#CPCBOX .coupon_text")].map((el) => el.textContent || "");
    return Math.max(0, ...texts.map((text) => this.parseCouponText(text, price)));
  }
}
