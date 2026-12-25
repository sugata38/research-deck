// ============================================================
// ResearchDeck - 卸サイト機能・追加対応サイト基盤 単体テスト（外部依存ゼロ）
// 実行: node --test tests/wholesale.test.mjs
// ============================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "..");
const EXT_DIR = path.join(ROOT, "research-deck");

const { OPTIONAL_SITES } = require(path.join(EXT_DIR, "lib/optional-sites.js"));
const { calculateWholesaleCost } = require(path.join(EXT_DIR, "lib/cost-calculator.js"));
const { NetseaProvider } = require(path.join(EXT_DIR, "providers/netsea_provider.js"));
const { SuperdeliveryProvider } = require(path.join(EXT_DIR, "providers/superdelivery_provider.js"));

test("manifest.json と OPTIONAL_SITES の整合性", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  assert.ok(manifest.permissions.includes("scripting"), "scripting 権限が manifest.json に含まれていること");
  assert.ok(Array.isArray(manifest.optional_host_permissions), "optional_host_permissions が配列であること");

  for (const site of OPTIONAL_SITES) {
    for (const origin of site.origins) {
      assert.ok(
        manifest.optional_host_permissions.includes(origin),
        `${site.id} の origin (${origin}) が manifest.json の optional_host_permissions に含まれていること`
      );
    }
    for (const relJs of site.js) {
      const fullPath = path.join(EXT_DIR, relJs);
      assert.ok(fs.existsSync(fullPath), `${site.id} のスクリプト ${relJs} が存在すること`);
    }
  }
});

test("calculateWholesaleCost: 単品・食品8%（NETSEA実例: 161円→173円）", () => {
  const r = calculateWholesaleCost(161, 8, 1, 0);
  assert.equal(r.unitExTax, 161);
  assert.equal(r.unitTax, 12);
  assert.equal(r.unitTaxIncluded, 173);
  assert.equal(r.netCost, 173);
});

test("calculateWholesaleCost: 単価ベース・10%・送料加算（NETSEA実例: 235円 + 10% + 送料20円）", () => {
  const r = calculateWholesaleCost(235, 10, 1, 20);
  assert.equal(r.unitExTax, 235);
  assert.equal(r.unitTax, 23);
  assert.equal(r.unitTaxIncluded, 258);
  assert.equal(r.netCost, 278);
});

test("calculateWholesaleCost: 入数割（6個入りセット 税抜1,200円・10%・送料30円）", () => {
  // 1200 * 1.10 = 1320 → 1320 / 6 = 220 → +30 = 250
  const r = calculateWholesaleCost(1200, 10, 6, 30);
  assert.equal(r.taxIncludedTotal, 1320);
  assert.equal(r.unitExTax, 200);
  assert.equal(r.unitTax, 20);
  assert.equal(r.unitTaxIncluded, 220);
  assert.equal(r.netCost, 250);
});

test("calculateWholesaleCost: 異常値・境界値の防御（負数・入数0・未指定税率）", () => {
  const r = calculateWholesaleCost(-500, 99, 0, -10);
  assert.equal(r.wholesalePrice, 0);
  assert.equal(r.taxRate, 10);
  assert.equal(r.packSize, 1);
  assert.equal(r.shippingPerUnit, 0);
  assert.equal(r.netCost, 0);
});

test("NetseaProvider: 実税額からの 8% / 10% 判定（実例3パターン＋極小額フォールバック）", () => {
  const p = new NetseaProvider({});
  // 梅干し純: 税抜161, 税込173, 税12 -> 8%
  assert.equal(p.inferTaxRate(161, 173, 12, false), 8);
  // 花王24点: 税抜5640, 税込6204, 税564 -> 10%
  assert.equal(p.inferTaxRate(5640, 6204, 564, false), 10);
  // 替え芯: 税抜30, 税込33, 税3 -> 10%
  assert.equal(p.inferTaxRate(30, 33, 3, false), 10);
  // 税抜9円など 8%（0円）と 10%（0円）で税額差が出ない極小額はパンくず判定にフォールバック
  assert.equal(p.inferTaxRate(9, 9, 0, true), 8);
  assert.equal(p.inferTaxRate(9, 9, 0, false), 10);
  // 税抜10円は 8%=0円、10%=1円 で判別できる
  assert.equal(p.inferTaxRate(10, 10, 0, false), 8);
  assert.equal(p.inferTaxRate(10, 11, 1, true), 10);
});

test("NetseaProvider: breakdownTxt からの JAN・メーカー品番抽出と不正チェックデジット除外", () => {
  const p = new NetseaProvider({});
  assert.deepEqual(
    p.parseBreakdownMeta("メーカー品番：0726-5011 JAN：4946842700219 商品管理枝番号：-"),
    { janCode: "4946842700219", mpn: "0726-5011" }
  );
  assert.deepEqual(
    p.parseBreakdownMeta("メーカー品番：ballpen-shin JAN：- 商品管理枝番号：-"),
    { janCode: null, mpn: "ballpen-shin" }
  );
  // チェックデジット不正な 13 桁は拒否される
  assert.deepEqual(
    p.parseBreakdownMeta("メーカー品番：- JAN：4946842700210 商品管理枝番号：-"),
    { janCode: null, mpn: null }
  );
});

test("NetseaProvider: 初期バリエーション選択の優先順位（在庫あり×JAN → JAN → 在庫あり → 先頭）", () => {
  const p = new NetseaProvider({});
  // 0番が品切れ＋JANあり、1番が在庫あり＋JANなし、2番が在庫あり＋JANあり → 2番を選ぶ
  assert.equal(
    p.pickDefaultVariantIndex([
      { stockStatus: "out_of_stock", janCode: "4946842700219" },
      { stockStatus: "in_stock", janCode: null },
      { stockStatus: "in_stock", janCode: "4901301018755" },
    ]),
    2
  );
  // JANなし複数バリエーションで0番品切れ・1番在庫あり → 1番を選ぶ
  assert.equal(
    p.pickDefaultVariantIndex([
      { stockStatus: "out_of_stock", janCode: null },
      { stockStatus: "in_stock", janCode: null },
    ]),
    1
  );
});

test("SuperdeliveryProvider: JAN抽出（13桁/8桁/12桁UPC-A補完・不正桁/不正チェックデジット除外）", () => {
  const p = new SuperdeliveryProvider({});
  // 標準 13桁 JAN
  assert.equal(p.extractJanFromText("JAN：4573634922735"), "4573634922735");
  assert.equal(p.extractJanFromText("JAN: 4901755678963"), "4901755678963");
  // 12桁 UPC-A は国際規格の EAN-13（先頭0付加）として採用
  assert.equal(p.extractJanFromText("JAN：012044030042"), "0012044030042");
  // 先頭0落ちの 11桁やチェックデジット不正は誤照合防止のため除外
  assert.equal(p.extractJanFromText("JAN：12044030042"), null);
  assert.equal(p.extractJanFromText("JAN：4573634922730"), null);
  assert.equal(p.extractJanFromText("JAN：-"), null);
});

test("SuperdeliveryProvider: 数量・在庫ステータス・初期バリエーション選択", () => {
  const p = new SuperdeliveryProvider({});
  assert.equal(p.parseSetQuantity("1セット（15点）", "15"), 15);
  assert.equal(p.parseSetQuantity("1セット（5点）", null), 5);
  assert.equal(p.parseSetQuantity("12点", ""), 12);
  assert.equal(p.parseSetQuantity("", null), 1);

  assert.deepEqual(p.parseStockStatus({ textContent: "SOLD OUT 再入荷通知" }, "0"), {
    stockStatus: "out_of_stock",
    stockText: "SOLD OUT",
  });
  assert.deepEqual(p.parseStockStatus({ textContent: "" }, "394"), {
    stockStatus: "in_stock",
    stockText: "在庫あり",
  });
  assert.deepEqual(p.parseStockStatus({ textContent: "在庫有り" }, null), {
    stockStatus: "in_stock",
    stockText: "在庫あり",
  });
  assert.deepEqual(p.parseStockStatus({ textContent: "残りわずか" }, "2"), {
    stockStatus: "low_stock",
    stockText: "残りわずか",
  });

  // 在庫あり×JAN → JAN → 在庫あり → 先頭
  assert.equal(
    p.pickDefaultVariantIndex([
      { stockStatus: "out_of_stock", janCode: "4573634922735" },
      { stockStatus: "in_stock", janCode: null },
      { stockStatus: "in_stock", janCode: "4901755678963" },
    ]),
    2
  );
});

test("SuperdeliveryProvider: content.js の商品詳細ページ URL 判定", () => {
  const src = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  const match = src.match(/function isDetailPage\(\)[\s\S]*?\n\}/);
  assert.ok(match, "content.js に isDetailPage が見つかりません");

  const checkUrl = (urlStr) => {
    const u = new URL(urlStr);
    const ctx = { window: { location: { hostname: u.hostname, pathname: u.pathname } } };
    vm.runInNewContext(`${match[0]}\nthis.result = isDetailPage();`, ctx);
    return ctx.result;
  };

  // スーパーデリバリー詳細ページ
  assert.equal(checkUrl("https://www.superdelivery.com/p/r/pd_p/11400932/"), true);
  assert.equal(checkUrl("https://www.superdelivery.com/p/r/pd_p/14329786"), true);
  // 一覧・検索・ホーム・サプライヤーページ・取引申請は対象外
  assert.equal(checkUrl("https://www.superdelivery.com/p/index.do"), false);
  assert.equal(checkUrl("https://www.superdelivery.com/p/do/psl/2900/"), false);
  assert.equal(checkUrl("https://www.superdelivery.com/p/do/dpsl/23919/"), false);
  assert.equal(checkUrl("https://www.superdelivery.com/p/do/apply?code=1004236"), false);
  // NETSEA の既存判定が壊れていないことも併せて確認
  assert.equal(checkUrl("https://www.netsea.jp/shop/12345/item001"), true);
  assert.equal(checkUrl("https://www.netsea.jp/shop/12345/"), false);
});

// ------------------------------------------------------------
// ザッカネット（卸値は手で入れる）。ページの形は、2026-12 に実際のページで確かめたもの
// ------------------------------------------------------------

const { ZakkanetProvider } = require(path.join(EXT_DIR, "providers/zakkanet_provider.js"));

/** selectors は「セレクタ → 要素の一覧」 */
const fakeDoc = (selectors) => ({
  querySelectorAll: (selector) => selectors[selector] || [],
  querySelector: (selector) => (selectors[selector] || [])[0] || null,
});
const zakkaRow = (label, subs, lot) => {
  const cells = [
    { textContent: [label, ...subs].join(" "), querySelectorAll: () => subs.map((textContent) => ({ textContent })) },
    { textContent: lot },
    { textContent: "オープン" },
  ];
  return { querySelectorAll: () => cells };
};

test("ZakkanetProvider: JAN・最低発注数・税率を読み、卸値は未入力にする", () => {
  const page = (rate) => new ZakkanetProvider(fakeDoc({
    "h1.item-title": [{ textContent: " スクエア\n ポーチ " }],
    "table.variant-table tr": [{ querySelectorAll: () => [] }, zakkaRow("ばら売り", ["品番B: 4901234567894"], "1個"), zakkaRow("1種", ["品番B: 530249", "JAN: 4548387331745"], "12個"), zakkaRow("2種", ["JAN: 4977642730861"], "48個")],
    "table.spec-table th": [{ textContent: "品番" }, { textContent: "消費税率", nextElementSibling: { textContent: rate } }],
  })).extractData();

  const data = page("10%");
  assert.equal(data.title, "スクエア ポーチ");
  assert.equal(data.variants.length, 3, "見出しの行は数えない");
  assert.equal(data.variants[0].janCode, null, "品番は JAN として読まない");
  assert.equal(data.variants[2].janCode, "4977642730861");
  assert.equal(data.selectedVariantIndex, 1, "JAN のあるものを先に選ぶ");
  assert.equal(data.janCode, "4548387331745");
  assert.equal(data.variants[1].label, "1種", "名前に品番と JAN を含めない");
  assert.equal(data.setQuantity, 12);
  assert.equal(data.taxRate, 10);
  assert.equal(data.priceHidden, true);
  assert.equal(page("8%").taxRate, 8);
});

test("ザッカネットの商品ページの URL の判定", () => {
  const src = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8").match(/function isDetailPage\(\)[\s\S]*?\n\}/)[0];
  const isDetail = (url) => vm.runInNewContext(`${src}; isDetailPage()`, { window: { location: new URL(url) } });
  assert.equal(isDetail("https://www.zakka.net/cp/72461/item/1467259/"), true);
  assert.equal(isDetail("https://www.zakka.net/ninestage1123/item/1467260/"), true);
  assert.equal(isDetail("https://www.zakka.net/category/new_item.php"), false);
});
