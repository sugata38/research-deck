// ============================================================
// ResearchDeck - ZakkanetProvider
// 卸サイト ザッカネット（www.zakka.net）の商品ページからデータを読み取るプロバイダー
// JAN・最低発注数・消費税率は、ログインしなくても読める（2026-12 に実際のページで確かめた）。
// 卸価格は会員にだけ出る。税抜か税込かをまだ確かめていないので読まず、サイドパネルで入れてもらう
// ============================================================

// Node.js テスト環境で BaseProvider を読み込むためのフォールバック
const ZakkanetBaseProvider = typeof BaseProvider !== "undefined" ? BaseProvider : require("./base_provider.js");

class ZakkanetProvider extends ZakkanetBaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "ザッカネット";
    this.mode = "wholesale";
  }

  extractData() {
    const title = (this.doc.querySelector("h1.item-title")?.textContent || "").replace(/\s+/g, " ").trim();
    return this.buildManualPriceWholesaleData(title, this.extractVariants(this.detectTaxRate()));
  }

  /** 発注情報の表。1行目の列は「バリエーション（JAN）・最低発注・希望小売価格」 */
  extractVariants(taxRate) {
    return [...this.doc.querySelectorAll("table.variant-table tr")]
      .map((tr) => [...tr.querySelectorAll("td")])
      .filter((cells) => cells.length > 0)
      .map((cells, index) => {
        // 名前の下に「品番B: …」「JAN: …」が1行ずつ並ぶ。品番が先に来る商品もあるので、JAN と書いてある行を選ぶ
        const subTexts = [...cells[0].querySelectorAll(".serial-sub")].map((el) => el.textContent || "");
        const janText = subTexts.map((text) => text.normalize("NFKC")).find((text) => /JAN/i.test(text)) || "";
        const label = subTexts.reduce((text, sub) => text.replace(sub, ""), cells[0].textContent || "").replace(/\s+/g, " ").trim();
        return {
          id: `row-${index + 1}`,
          label: label || `バリエーション${index + 1}`,
          janCode: this.normalizeStoreJanCode((janText.match(/\d+/) || [])[0]),
          setQuantity: this.parseFirstNumber(cells[1]?.textContent) || 1,
          taxRate,
        };
      });
  }

  /** 商品情報の表の「消費税率」。8% と書いてあるときだけ 8% にする */
  detectTaxRate() {
    for (const th of this.doc.querySelectorAll("table.spec-table th")) {
      if ((th.textContent || "").includes("消費税率")) return this.parseFirstNumber(th.nextElementSibling?.textContent) === 8 ? 8 : 10;
    }
    return 10;
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { ZakkanetProvider };
}
