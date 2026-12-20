// ============================================================
// ResearchDeck - SuperdeliveryProvider (スーパーデリバリー商品ページデータ抽出)
// BtoB 卸サイト スーパーデリバリー（www.superdelivery.com/p/r/pd_p/...）の商品詳細ページから
// バリエーション別の JAN・税抜卸単価・消費税率（軽減税率判定）・セット点数・在庫状況を読み取ります。
// 取引申請前で卸価格が非公開のページでも、バリエーション別の JAN・数量・在庫状況を取得します。
// ============================================================

// Node.js テスト環境で BaseProvider を読み込むためのフォールバック
const SuperdeliveryBaseProvider = typeof BaseProvider !== "undefined"
  ? BaseProvider
  : require("./base_provider.js");

class SuperdeliveryProvider extends SuperdeliveryBaseProvider {
  constructor(doc = document) {
    super(doc);
    this.siteName = "スーパーデリバリー";
    this.mode = "wholesale";
    this.pointsName = "ポイント";
    this.extraPointName = "追加ポイント";
    this.extraPointRateDefault = 0;
    this.dotClass = "rd-dot-wholesale";
  }

  /**
   * 共通エリア・おすすめ欄・閲覧履歴に含まれる要素か判定（誤検知防止）
   */
  isExcludedElement(el) {
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(
      el.closest(
        'header, footer, nav, menu, #sd-header, .sd-header, ' +
        '#dl-info-area, .product-word-link, #relatedBox, #recommendBox, ' +
        '#btm-recent-chk-common, #cheer-comment-excerpt, #footer-area-common3, ' +
        '[class*="recommend" i]'
      )
    );
  }

  /**
   * 商品詳細のルートコンテナを取得（見つからなければ document 全体）
   */
  getDetailRoot() {
    if (!this.doc || typeof this.doc.querySelector !== "function") return null;
    return (
      this.doc.querySelector("#product-detail-wrap") ||
      this.doc.querySelector("#jsp-tiles-productdetail-c") ||
      this.doc
    );
  }

  /**
   * テキスト内の最初の整数金額（カンマ区切り・全角数字対応）を取り出す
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
   * 商品タイトルを取得する
   * @returns {string}
   */
  extractTitle() {
    const root = this.getDetailRoot();
    const h1 = root?.querySelector("h1.product-name") || this.doc.querySelector?.("h1.product-name");
    if (h1 && !this.isExcludedElement(h1)) {
      const cleaned = (h1.textContent || "").replace(/\s+/g, " ").trim();
      if (cleaned) return cleaned;
    }

    // document.title から末尾のサイト名サフィックスを除去してフォールバック
    return (this.doc.title || "")
      .replace(/の商品ページ\s*[\|｜].*$/, "")
      .replace(/\s*[\|｜].*$/, "")
      .trim();
  }

  /**
   * 消費税率（8% 軽減税率 / 10% 標準税率）を判定する
   * スーパーデリバリーは div.reduce-tax に「（軽減税率対象商品）」を明示出力するため最優先で参照する。
   * div.reduce-tax が存在しない場合のみ、パンくずリスト（酒類除外）へフォールバックする。
   * @returns {number} 8 または 10
   */
  detectTaxRate() {
    const root = this.getDetailRoot();
    const reduceTaxEl = root?.querySelector(".reduce-tax") || this.doc.querySelector?.(".reduce-tax");
    if (reduceTaxEl && !this.isExcludedElement(reduceTaxEl)) {
      const text = (reduceTaxEl.textContent || "").replace(/\s+/g, " ");
      return /軽減税率対象/.test(text) ? 8 : 10;
    }

    // フォールバック: パンくずリストのカテゴリ名から推測（酒類カテゴリは 10%）
    const links = Array.from(this.doc.querySelectorAll?.(".co-pankuzu-list a") || []);
    if (links.length > 0) {
      const texts = links.map((a) => (a.textContent || "").trim());
      // 階層3以降（サブカテゴリ）に酒類が含まれる場合は標準税率 10%
      const subCategories = texts.slice(3).join(" ");
      if (/お酒|酒類|アルコール|ビール|ワイン|日本酒|焼酎|ウイスキー|チューハイ|リキュール/.test(subCategories)) {
        return 10;
      }
      // パンくずのトップ配下に食品・菓子・飲料カテゴリがある場合
      const allText = texts.join(" ");
      const hasFoodHref = links.some((a) => /\/p\/do\/psl\/2900(?:\/|$)/.test(a.getAttribute("href") || ""));
      if (hasFoodHref || /菓子|スナック|食品|パン|ドリンク|飲料|スイーツ/.test(subCategories || allText)) {
        // ただしサブカテゴリに明確な酒類がなく、トップの「食品・菓子・飲料・酒」のみの場合は 8%
        if (!/酒類|アルコール|ビール|ワイン|日本酒|焼酎|ウイスキー|チューハイ/.test(subCategories)) {
          return 8;
        }
      }
    }

    return 10;
  }

  /**
   * JAN 文字列を正規化・検証する
   * - 13桁・8桁の標準 JAN はチェックデジット検証を通過したもののみ採用
   * - 輸入品で多い 12桁 UPC-A は国際規格どおり先頭 0 を補完した 13桁 EAN-13 で検証し採用
   * @param {string} text
   * @returns {string|null}
   */
  extractJanFromText(text) {
    if (!text) return null;
    const normalized = String(text).normalize("NFKC").replace(/\s+/g, " ");
    const match = normalized.match(/JAN\s*[:：]\s*(\d{8,13})/i) || normalized.match(/\b(\d{8}|\d{12}|\d{13})\b/);
    if (!match) return null;

    const digits = match[1];
    if (this.isValidJanCode(digits)) {
      return digits;
    }
    // 12桁 UPC-A は先頭 0 付加で 13桁 EAN-13（GTIN-13）として検証
    if (digits.length === 12) {
      const ean13 = `0${digits}`;
      if (this.isValidJanCode(ean13)) {
        return ean13;
      }
    }
    return null;
  }

  /**
   * 内訳セル（td.td-set-detail）からバリエーション名・メーカー品番・JAN を抽出する
   */
  parseSetDetailCell(detailCell, fallbackLabel, attrDealerCode) {
    let janCode = null;
    let mpn = attrDealerCode ? String(attrDealerCode).trim() : null;
    let label = "";

    if (detailCell) {
      const janEl = detailCell.querySelector(".td-jan");
      if (janEl) {
        janCode = this.extractJanFromText(janEl.textContent);
      }

      if (!mpn) {
        const mpnEl = detailCell.querySelector(".co-mt3");
        const mpnText = (mpnEl?.textContent || "").normalize("NFKC").replace(/\s+/g, " ").trim();
        const mpnMatch = mpnText.match(/^[（(]([^）)]+)[）)]$/);
        if (mpnMatch && mpnMatch[1] !== "-" && mpnMatch[1] !== "ー") {
          mpn = mpnMatch[1].trim();
        }
      }

      // メーカー品番・JAN 表示を除いたテキストをバリエーション名とする
      const cloned = detailCell.cloneNode(true);
      cloned.querySelectorAll(".td-jan, .co-mt3").forEach((el) => el.remove());
      label = (cloned.textContent || "").replace(/\s+/g, " ").trim();
    }

    return {
      label: label || fallbackLabel,
      janCode,
      mpn: mpn || null,
    };
  }

  /**
   * 数量テキスト（例: "1セット（15点）", "12点"）からセット毎点数を抽出する
   */
  parseSetQuantity(text, attrQty) {
    if (attrQty !== null && attrQty !== undefined && String(attrQty).trim() !== "") {
      const parsedAttr = parseInt(String(attrQty).normalize("NFKC").replace(/,/g, ""), 10);
      if (!Number.isNaN(parsedAttr) && parsedAttr >= 1) {
        return parsedAttr;
      }
    }
    if (text) {
      const m = String(text).normalize("NFKC").match(/(\d[\d,]*)\s*点/);
      if (m) {
        const parsed = parseInt(m[1].replace(/,/g, ""), 10);
        if (!Number.isNaN(parsed) && parsed >= 1) {
          return parsed;
        }
      }
    }
    return 1;
  }

  /**
   * 在庫ステータスを判定する（取引可能行の data-stock + 数量セル、または取引申請前行の stock-info セル）
   */
  parseStockStatus(cell, attrStock) {
    const text = (cell?.textContent || "").normalize("NFKC").replace(/\s+/g, " ").trim();
    const hasAttrStock = attrStock !== null && attrStock !== undefined && String(attrStock).trim() !== "";
    const parsedStock = hasAttrStock ? parseInt(String(attrStock).trim(), 10) : null;

    if (
      /SOLD\s*OUT|品切れ|在庫なし|在庫切れ|売り切れ|売切|欠品/i.test(text) ||
      (parsedStock !== null && !Number.isNaN(parsedStock) && parsedStock <= 0)
    ) {
      return { stockStatus: "out_of_stock", stockText: "SOLD OUT" };
    }

    if (/残りわずか|僅少|△/.test(text)) {
      return { stockStatus: "low_stock", stockText: "残りわずか" };
    }

    if (
      /在庫有|在庫あり|[◯○◎]/.test(text) ||
      (parsedStock !== null && !Number.isNaN(parsedStock) && parsedStock > 0) ||
      Boolean(cell?.querySelector?.("input.quantity-input"))
    ) {
      return { stockStatus: "in_stock", stockText: "在庫あり" };
    }

    return { stockStatus: "unknown", stockText: "" };
  }

  /**
   * 価格セルから金額を抽出する（キャンペーン割引時は .cmp-price を最優先し、割引前 .list-price を無視する）
   */
  parseWholesalePriceCell(cell) {
    if (!cell) return null;
    const cmpEl = cell.querySelector(".cmp-price");
    if (cmpEl) {
      const cmpVal = this.parseIntPrice(cmpEl.textContent);
      if (cmpVal !== null) return cmpVal;
    }

    // 割引前価格要素を除いたテキストからパース
    const cloned = cell.cloneNode(true);
    cloned.querySelectorAll(".list-price").forEach((el) => el.remove());
    return this.parseIntPrice(cloned.textContent);
  }

  /**
   * 取引可能（価格公開）テーブル（tr.product-set-row を起点とする 3行1グループ）から全バリエーションを抽出する
   */
  extractApprovedVariants(table, taxRate) {
    const startRows = Array.from(table.querySelectorAll("tr.product-set-row"));
    const variants = [];

    for (const row1 of startRows) {
      if (this.isExcludedElement(row1)) continue;

      // 2行目（卸単価）・3行目（1セット点数・セット卸額）を取得（次の product-set-row に踏み込まない）
      const next1 = row1.nextElementSibling;
      const row2 = next1 && !next1.classList.contains("product-set-row") ? next1 : null;
      const next2 = row2 ? row2.nextElementSibling : null;
      const row3 = next2 && !next2.classList.contains("product-set-row") ? next2 : null;

      const setCodeAttr = row1.getAttribute("data-product-set-code");
      const firstCellText = (row1.querySelector("td")?.textContent || "").replace(/\s+/g, " ").trim();
      const setId = firstCellText || (setCodeAttr ? `S${setCodeAttr}` : `sku-${variants.length + 1}`);

      const detailCell = row1.querySelector("td.td-set-detail");
      const { label, janCode, mpn } = this.parseSetDetailCell(
        detailCell,
        setId || `バリエーション${variants.length + 1}`,
        row1.getAttribute("data-dealer-product-code")
      );

      // 参考上代（オープンプライスは null。入れ子の .co-ts-only セルではなく PC 列を優先）
      const msrpCell = row1.querySelector("td.td-price01.co-pc-only") || row1.querySelector("td.td-price01");
      const msrpText = (msrpCell?.textContent || "").trim();
      const msrpExTax = /オープン/.test(msrpText) ? null : this.parseIntPrice(msrpText);

      // 税抜卸単価（2行目 td.td-price02、無ければ row1 内をフォールバック）
      const unitPriceCell = row2?.querySelector("td.td-price02") || row1.querySelector("td.td-price02");
      let unitPriceExTax = this.parseWholesalePriceCell(unitPriceCell);

      // セット毎数量（data-quantity-per-lot 優先、無ければ 3行目 td.set-num）
      const setNumCell = row3?.querySelector("td.set-num") || row2?.querySelector("td.set-num");
      const setQuantity = this.parseSetQuantity(
        setNumCell?.textContent || "",
        row1.getAttribute("data-quantity-per-lot")
      );

      // セット税抜卸額（3行目 td.maker-wholesale-set-price）
      const setPriceCell =
        row3?.querySelector("td.maker-wholesale-set-price") ||
        row2?.querySelector("td.maker-wholesale-set-price");
      const setPriceExTax = this.parseWholesalePriceCell(setPriceCell);

      // 単価が直接取れない場合はセット税抜卸額 ÷ セット点数で補完
      if (unitPriceExTax === null && setPriceExTax !== null && setQuantity > 0) {
        unitPriceExTax = Math.round(setPriceExTax / setQuantity);
      }

      const qtyCell = row1.querySelector("td.td-quantities");
      const { stockStatus, stockText } = this.parseStockStatus(qtyCell, row1.getAttribute("data-stock"));

      variants.push({
        id: setId,
        label,
        janCode,
        mpn,
        unitPriceExTax: unitPriceExTax ?? 0,
        msrpExTax,
        setQuantity,
        setPriceExTax: setPriceExTax ?? ((unitPriceExTax ?? 0) * setQuantity),
        // スーパーデリバリーの価格表は税抜表記のみのため、セット税込は null にして UI でセット税抜を表示する
        setPriceIncTax: null,
        taxAmount: null,
        taxRate,
        stockStatus,
        stockText,
      });
    }

    return variants;
  }

  /**
   * 取引申請前（価格非公開）テーブル（1SKU = 1行の tr.ts-tr02）からバリエーション・JAN・数量・在庫を抽出する
   */
  extractUnapprovedVariants(table, taxRate) {
    const rows = Array.from(table.querySelectorAll("tr.ts-tr02"));
    const variants = [];

    for (const tr of rows) {
      if (this.isExcludedElement(tr)) continue;
      if (tr.classList.contains("product-set-row")) continue;

      const cells = Array.from(tr.querySelectorAll("td"));
      if (cells.length < 3) continue;

      const setId = (cells[0]?.textContent || "").replace(/\s+/g, " ").trim() || `sku-${variants.length + 1}`;
      const detailCell = tr.querySelector("td.td-set-detail") || cells[1];
      const { label, janCode, mpn } = this.parseSetDetailCell(
        detailCell,
        setId || `バリエーション${variants.length + 1}`,
        null
      );

      // 数量列（3列目）
      const setQuantity = this.parseSetQuantity(cells[2]?.textContent || "", null);

      // 参考上代（4列目 td.maker-product-price）
      const msrpCell = tr.querySelector("td.maker-product-price") || cells[3];
      const msrpText = (msrpCell?.textContent || "").trim();
      const msrpExTax = /オープン/.test(msrpText) ? null : this.parseIntPrice(msrpText);

      // 在庫状況（5列目 td.stock-info）
      const stockCell = tr.querySelector("td.stock-info") || cells[cells.length - 1];
      const { stockStatus, stockText } = this.parseStockStatus(stockCell, null);

      variants.push({
        id: setId,
        label,
        janCode,
        mpn,
        unitPriceExTax: 0,
        msrpExTax,
        setQuantity,
        setPriceExTax: 0,
        setPriceIncTax: null,
        taxAmount: null,
        taxRate,
        stockStatus,
        stockText,
      });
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
    const taxRate = this.detectTaxRate();
    const root = this.getDetailRoot();

    // 商品詳細エリア内の set-list テーブルを優先探索（おすすめ欄等の誤検知を除外）
    const tables = Array.from(root?.querySelectorAll?.("table.set-list") || []).filter(
      (t) => !this.isExcludedElement(t)
    );

    let variants = [];
    for (const table of tables) {
      if (table.querySelector("tr.product-set-row")) {
        variants = this.extractApprovedVariants(table, taxRate);
      } else {
        variants = this.extractUnapprovedVariants(table, taxRate);
      }
      if (variants.length > 0) break;
    }

    const priceHidden = variants.length === 0 || variants.every((v) => !(v.unitPriceExTax > 0));
    const selectedVariantIndex = this.pickDefaultVariantIndex(variants);
    const selected = variants[selectedVariantIndex] || null;

    const janCode = selected ? selected.janCode : null;
    const wholesalePrice = selected ? selected.unitPriceExTax : 0;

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
  module.exports = { SuperdeliveryProvider };
}
