// ============================================================
// ResearchDeck - 家電量販店（ジョーシン・コジマネット・ビックカメラ.com）の読み取りの単体テスト（外部依存ゼロ）
// 実行: node --test tests/stores.test.mjs
// ページの形は、2026-12 に実際のページで確かめたもの
// ============================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.join(path.resolve(import.meta.dirname, ".."), "research-deck");
const read = (file) => fs.readFileSync(path.join(EXT_DIR, file), "utf8");
const JAN = "4550767251420";

const el = (textContent, extra = {}) => ({ textContent, closest: () => null, ...extra });
const row = (label, value) => el(label, { nextElementSibling: el(value) });
const jsonLd = (sku, price) => el(JSON.stringify({ "@type": "Product", name: "商品", sku, offers: { price } }));

/** selectors は「セレクタ → 要素の一覧」。書いていないセレクタは、何も無いページとして扱う */
function extract(name, file, url, selectors) {
  const query = (selector) => selectors[selector] || [];
  const doc = { querySelectorAll: query, querySelector: (selector) => query(selector)[0] || null };
  const ctx = vm.createContext({ URLSearchParams, document: doc, window: { location: new URL(url) } });
  vm.runInContext(`${read("providers/base_provider.js")}\n${read(`providers/${file}.js`)}\nthis.P = ${name};`, ctx);
  return new ctx.P(doc).extractData();
}

const LD = 'script[type="application/ld+json"]';

const joshin = (rows, { price = "680", path: p = `/cg/30000174/${JAN}.html`, sku = JAN } = {}) =>
  extract("JoshinProvider", "joshin_provider", `https://joshinweb.jp${p}`, { [LD]: [jsonLd(sku, price)], ".info_titlebox02_list01 li": rows.map((t) => el(t)) });

test("ジョーシン: JAN・価格・ポイントを読む", () => {
  const data = joshin(["会員様web価格99,000 円 (税込) 送料無料", "ポイント9,900 円相当(10％) ポイント進呈"], { price: "99000" });
  assert.equal(data.janCode, JAN);
  assert.equal(data.price, 99000);
  assert.equal(data.rawPoints, 9900);
  assert.equal(data.shippingFee, 0);
});

test("ジョーシン: 「送料無料」が無いときの送料は、価格と売り場で決める", () => {
  const shipping = (price, p) => joshin([`会員様web価格${price} 円 (税込)`], { price, path: p }).shippingFee;
  assert.equal(shipping("680"), 550);
  assert.equal(shipping("1800", `/dp/${JAN}.html`), 390);
  assert.equal(shipping("2980"), null, "無料のはずの価格なのに表示が無いときは「不明」にする");
  assert.equal(shipping("1980", `/dp/${JAN}.html`), null);
});

test("ジョーシン: 商品データに JAN が無ければ URL から読む", () => {
  assert.equal(joshin([], { sku: "" }).janCode, JAN);
});

const DT = ".molProductText dl.molProductDefinition dt";
const kojima = (rows, coupons = [], { price = "7980", sku = JAN } = {}) =>
  extract("KojimaProvider", "kojima_provider", `https://www.kojima.net/ec/prod_detail.html?prod=${sku}`, {
    [LD]: [jsonLd(sku, price)], [DT]: rows.map(([k, v]) => row(k, v)), ".molProductText p.normal-text b": coupons,
  });

test("コジマネット: 価格・ポイント・送料・クーポンを読む", () => {
  const data = kojima(
    [["コジマネット価格 ：", "7,980 円(税込)"], ["くらし応援ポイント：", "798 ポイント (10%)"], ["基本配送料 ：", "無料"]],
    [el("クーポン利用で 10%引き 【在庫なくなり次第終了】期間限定 2月28日(日)まで")],
  );
  assert.equal(data.janCode, JAN);
  assert.equal(data.price, 7980);
  assert.equal(data.rawPoints, 798);
  assert.equal(data.shippingFee, 0);
  assert.equal(data.coupon, 798);
});

test("コジマネット: ポイント対象外・送料が有料か不明・おすすめ商品のクーポン", () => {
  const data = kojima([["くらし応援ポイント：", "対象外"], ["基本配送料 ：", "550円(税込)"]], [el("クーポン利用で 20%引き", { closest: () => ({}) })]);
  assert.equal(data.rawPoints, 0);
  assert.equal(data.shippingFee, 550);
  assert.equal(data.coupon, 0, "ほかの商品へのリンクの中にあるクーポンは数えない");
  assert.equal(kojima([["基本配送料 ：", "別途お見積り"]]).shippingFee, null);
  assert.equal(kojima([]).shippingFee, null);
});

test("コジマネット: アウトレット品の店内用の番号（2 で始まる13桁）を JAN にしない", () => {
  assert.equal(kojima([], [], { sku: "2133079085536" }).janCode, null);
});

const bic = ({ data = `{\\"goodsStkNo\\":\\"${JAN}\\"}`, ...selectors } = {}) =>
  extract("BiccameraProvider", "biccamera_provider", "https://www.biccamera.com/bc/item/15611404/", {
    [LD]: [jsonLd("15611404", "2980")], "script:not([src])": [el("var a = 1;"), el(`var gParam = JSON.parse('${data}');`)], ...selectors,
  });

test("ビックカメラ.com: JAN はページのデータから読む（sku は店の番号なので使わない）", () => {
  assert.equal(bic().janCode, JAN);
  assert.equal(bic({ data: `{"goodsStkNo":"${JAN}"}` }).janCode, JAN);
  assert.equal(bic({ data: '{"goodsStkNo":""}' }).janCode, null);
});

test("ビックカメラ.com: ポイント・クーポン・送料を読む", () => {
  const data = bic({
    ".bcs_table_price .bcs_point": [el("298ポイント （10%） （298円相当）")],
    "#CPCBOX .coupon_text": [el("特別クーポン [20%引き]")],
    ".bcs_purchaseBox .delv_bold": [el("送料無料、")],
  });
  assert.equal(data.price, 2980);
  assert.equal(data.rawPoints, 298);
  assert.equal(data.coupon, 596);
  assert.equal(data.shippingFee, 0);
  assert.equal(bic().shippingFee, null);
  assert.equal(bic({ "#CPCBOX .coupon_text": [el("最大1,000円引き")] }).coupon, 0);
});

test("商品ページの URL の判定", () => {
  const src = read("content.js").match(/function isDetailPage\(\)[\s\S]*?\n\}/)[0];
  const isDetail = (url) => vm.runInNewContext(`${src}; isDetailPage()`, { window: { location: new URL(url) } });
  for (const url of [
    `https://joshinweb.jp/cg/30000174/${JAN}.html`, `https://joshinweb.jp/dp/${JAN}.html`, "https://joshinweb.jp/toy/75953/49012347.html",
    `https://www.kojima.net/ec/prod_detail.html?prod=${JAN}`, "https://www.biccamera.com/bc/item/15611404/",
  ]) assert.equal(isDetail(url), true, url);
  for (const url of [
    "https://joshinweb.jp/top.html", "https://joshinweb.jp/cg/30000174.html", "https://joshinweb.jp/dp/discpier.html",
    "https://www.kojima.net/ec/prod_list.html", "https://www.biccamera.com/bc/main/", "https://www.biccamera.com/bc/category/?q=a",
  ]) assert.equal(isDetail(url), false, url);
});
