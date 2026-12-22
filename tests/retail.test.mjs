// ============================================================
// ResearchDeck - 楽天・Yahoo! の読み取り、手数料、仕入れ値の計算の単体テスト（外部依存ゼロ）
// 実行: node --test tests/retail.test.mjs
// 商品データの形は、2026-12 に実際のページで確かめたもの
// ============================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.join(path.resolve(import.meta.dirname, ".."), "research-deck");
const read = (file) => fs.readFileSync(path.join(EXT_DIR, file), "utf8");
const quiet = { log() {}, error() {}, warn() {} };
const plain = (value) => JSON.parse(JSON.stringify(value)); // vm の中のオブジェクトを比べられる形にする

const JAN_A = "4901755678963";
const JAN_B = "4946842700219";

// ------------------------------------------------------------
// 手数料
// ------------------------------------------------------------

function loadSpApi(feesEstimateResult) {
  const ctx = vm.createContext({
    console: quiet, URL, setTimeout, chrome: {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ payload: { FeesEstimateResult: feesEstimateResult } }) }),
  });
  vm.runInContext(read("lib/sp-api-client.js"), ctx);
  return ctx;
}

const fee = (FeeType, Amount) => ({ FeeType, FinalFee: { CurrencyCode: "JPY", Amount } });

test("手数料: HTTP 200 でも Status が Success でなければ失敗にする（0円にしない）", async () => {
  for (const Status of ["ClientError", "ServiceError"]) {
    const ctx = loadSpApi({ Status, Error: { Code: "DataNotAvailable" } });
    await assert.rejects(ctx.getFeesEstimate("B000000000", 5000, "t"), /手数料の見積もりに失敗/);
  }
});

test("手数料: 明細が空なら失敗にする", async () => {
  const ctx = loadSpApi({ Status: "Success", FeesEstimate: { FeeDetailList: [] } });
  await assert.rejects(ctx.getFeesEstimate("B000000000", 5000, "t"), /販売手数料が入っていません/);
});

test("手数料: 正しく取れたときの額", async () => {
  const ctx = loadSpApi({ Status: "Success", FeesEstimate: { FeeDetailList: [fee("ReferralFee", 500), fee("FBAFees", 434)] } });
  const result = await ctx.getFeesEstimate("B000000000", 5000, "t");
  assert.equal(result.referralFee, 500);
  assert.equal(result.fbaFulfillmentFee, 434);
  assert.equal(result.closingFee, 0);
});

test("手数料: 本・CD などのカテゴリー成約料も読み、税込みにする", async () => {
  const ctx = loadSpApi({ Status: "Success", FeesEstimate: { FeeDetailList: [fee("ReferralFee", 300), fee("VariableClosingFee", 80), fee("PerItemFee", 0), fee("FBAFees", 288)] } });
  const result = await ctx.getFeesEstimate("B000000000", 2000, "t");
  assert.equal(result.closingFee, 80);
  const taxedFees = vm.runInNewContext(`${read("background.js").match(/function taxedFees\([\s\S]*?\n\}/)[0]}; taxedFees`);
  assert.deepEqual(plain(taxedFees(result)), { referralFee: 330, closingFee: 88, fbaFulfillmentFee: 288 });
});

// ------------------------------------------------------------
// 楽天・Yahoo! の読み取り
// ------------------------------------------------------------

const element = (textContent, extra = {}) => ({ textContent, children: [], closest: () => null, querySelector: () => null, ...extra });

/** 読み取りに使う分だけの、仮のページ。selectors は「セレクタに含まれる文字 → 要素の一覧」 */
function makeProvider(name, { item = null, body = "", url = "https://item.rakuten.co.jp/shop/abc/", selectors = {} } = {}) {
  const query = (selector) => Object.entries(selectors).filter(([key]) => selector.includes(key)).flatMap(([, els]) => els);
  const doc = {
    getElementById: (id) => (item && id === "item-page-app-data" ? { textContent: JSON.stringify({ newApi: { itemInfoSku: item } }) } : null),
    querySelectorAll: query,
    querySelector: (selector) => query(selector)[0] || null,
    getElementsByTagName: () => [],
    body: { textContent: body, cloneNode: () => ({ querySelectorAll: () => [], textContent: body }) },
  };
  const ctx = vm.createContext({ console: quiet, URLSearchParams, document: doc, window: { location: new URL(url) } });
  const file = { RakutenProvider: "rakuten_provider", YahooProvider: "yahoo_provider" }[name];
  vm.runInContext(`${read("providers/base_provider.js")}\n${read(`providers/${file}.js`)}\nthis.P = ${name};`, ctx);
  return new ctx.P(doc);
}

const sku = (variantId, label, jan, price, more = {}) => ({
  variantId, selectorValues: [label], hidden: false, taxIncludedPrice: price, articleNumber: jan ? { value: jan } : { exemptionReason: 5 }, ...more,
});
const selectors = (...labels) => [{ key: "Key0", label: "種類", values: labels.map((l) => ({ value: l, label: l })) }];

test("楽天: 複数の SKU で JAN が違い、まだ選ばれていないときは、先頭を勝手に使わない", () => {
  const item = { sku: [sku("1", "本体", JAN_A, 8800), sku("2", "詰め替え", JAN_B, 6600)], variantSelectors: selectors("本体", "詰め替え") };
  const data = plain(makeProvider("RakutenProvider", { item, body: `JAN:${JAN_A}` }).extractData());
  assert.equal(data.janCode, null);
  assert.equal(data.selectedVariantIndex, -1);
  assert.deepEqual(data.variants, [
    { id: "1", label: "本体", janCode: JAN_A, price: 8800 },
    { id: "2", label: "詰め替え", janCode: JAN_B, price: 6600 },
  ]);
});

test("楽天: URL の variantId で選ばれている SKU の JAN と価格を使う", () => {
  const item = { sku: [sku("1", "本体", JAN_A, 8800), sku("2", "詰め替え", JAN_B, 6600)], variantSelectors: selectors("本体", "詰め替え") };
  const data = makeProvider("RakutenProvider", { item, url: "https://item.rakuten.co.jp/shop/abc/?variantId=2" }).extractData();
  assert.equal(data.janCode, JAN_B);
  assert.equal(data.price, 6600);
  assert.equal(data.selectedVariantIndex, 1);
});

test("楽天: どの SKU も JAN と価格が同じなら、選ばなくても出す", () => {
  const item = { sku: [sku("1", "赤", JAN_A, 500), sku("2", "青", JAN_A, 500)] };
  const data = makeProvider("RakutenProvider", { item }).extractData();
  assert.equal(data.janCode, JAN_A);
  assert.equal(data.price, 500);
  assert.equal(data.variants, undefined);
});

test("楽天: 商品コードが独自品番なら、本文の JAN を探す", () => {
  const item = { articleNumber: { value: "abc-001" }, taxIncludedPrice: 3000 };
  assert.equal(makeProvider("RakutenProvider", { item, body: `JAN:${JAN_A}` }).extractData().janCode, JAN_A);
});

test("楽天: 12桁（UPC-A）の商品コードは先頭に 0 を足す", () => {
  const item = { articleNumber: { value: "606449153064" }, taxIncludedPrice: 3000 };
  assert.equal(makeProvider("RakutenProvider", { item }).extractData().janCode, "0606449153064");
});

for (const name of ["RakutenProvider", "YahooProvider"]) {
  test(`${name}: 見出しの無い番号は、日本の JAN が1種類のときだけ使う`, () => {
    const jan = (body) => makeProvider(name, { body }).extractJanCode();
    const provider = makeProvider(name);
    // チェックデジットが偶然合う日付を、JAN にしない
    const dates = [];
    for (let m = 1; m <= 12; m++) for (let d = 1; d <= 28; d++) dates.push(`2026${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}`);
    const validDate = dates.find((date) => provider.isValidJanCode(date));
    assert.ok(validDate, "チェックデジットが合う日付がある（前提の確認）");
    assert.equal(jan(`発売日 ${validDate} 入荷`), null);
    assert.equal(jan(`商品番号 ${JAN_A} です。${JAN_A}`), JAN_A);
    assert.equal(jan(`${JAN_A} と ${JAN_B}`), null, "2種類あるときは決めない");
    assert.equal(jan(`管理番号 9${JAN_A}`), null, "長い番号の一部を切り取らない");
  });
}

test("楽天: 「最大50%還元」の宣伝を、この商品の還元率にしない", () => {
  const extra = (options) => makeProvider("RakutenProvider", options).extractData().extraPointRate;
  assert.equal(extra({ body: "家電がお得 最大50%還元 キャンペーン" }), 0);
  assert.equal(extra({ body: "スーパーDEAL 最大50%ポイントバック" }), 0);
  assert.equal(extra({ body: "スーパーDEAL 20%ポイントバック" }), 20);
  assert.equal(extra({ body: "3.8倍+30%ポイントバック" }), 30);
  assert.equal(extra({ selectors: { deal: [element("最大50%ポイントバック")] } }), 0);
  assert.equal(extra({ selectors: { deal: [element("12.5%ポイントバック")] } }), 12.5);
});

test("楽天: 商品データにスーパーDEAL の還元率と期間があれば、それだけを使う", () => {
  const rate = (pointCampaign, now) => makeProvider("RakutenProvider", { body: "スーパーDEAL 50%ポイントバック" })
    .extractExtraPointRate({ pointCampaignInfo: [{ itemSellType: "normal", pointCampaign }] }, Date.parse(now));
  const deal = { shopSuperDeal: { rate: 10, startDate: "2026-12-19T01:00:00.000Z", endDate: "2026-12-24T00:59:59.000Z" } };
  assert.equal(rate(deal, "2026-12-22T00:00:00Z"), 10);
  assert.equal(rate(deal, "2026-12-25T00:00:00Z"), 0, "期間が終わったあと");
  assert.equal(rate({}, "2026-12-22T00:00:00Z"), 0, "DEAL ではない商品");
});

test("楽天: スーパーDEAL の「0倍」のとき、ほかの場所の倍率の宣伝を拾わない", () => {
  const provider = makeProvider("RakutenProvider", { selectors: { ".bdg-point-display": [element("1,540ポイント内訳0倍20%ポイントバック")] }, body: "獲得予定ポイント 10倍" });
  assert.equal(provider.extractPointRate(), 1);
});

test("楽天: 店のポイントアップ（+9倍UP）を倍率に足す", () => {
  const rate = (text) => makeProvider("RakutenProvider", { selectors: { ".bdg-point-display": [element(text)] } }).extractPointRate();
  assert.equal(rate("359ポイント3.3倍9倍UP内訳ポイントアップ期間：2026/12/25(金) 23:59まで"), 12.3);
  assert.equal(rate("359ポイント（3.3倍＋9倍UP）"), 12.3);
  assert.equal(rate("282ポイント3.8倍内訳"), 3.8);
  assert.equal(rate("4,547ポイント内訳2.3倍10%ポイントバック"), 2.3);
});

test("楽天: 別の商品の「最大2000円OFF」をクーポンにしない", () => {
  const coupon = (body) => makeProvider("RakutenProvider", { body }).extractCoupon(6600);
  assert.equal(coupon("＼超トクで 最大2000円OFF+全品Pアップ／"), 0);
  assert.equal(coupon("最大 2,000円OFFクーポン"), 0);
  assert.equal(coupon("500円OFFクーポン"), 500);
  assert.equal(coupon("このショップで使える 1,000円引き"), 1000);
});

test("送料: 楽天ビック・楽天ブックス・LOHACO", () => {
  const rakuten = (selectors) => makeProvider("RakutenProvider", { selectors }).extractShippingFee(null, null);
  assert.equal(rakuten({ ".p-productDetailv2__price": [element("3,284円(税込)+送料550円")] }), 550);
  assert.equal(rakuten({ ".productPrice": [element("7,216円（税込） 送料無料")] }), 0);

  const lohaco = (body, price) => makeProvider("YahooProvider", { body, url: "https://lohaco.yahoo.co.jp/store/h-lohaco/item/j694873/" }).extractShippingFee(price);
  const rule = "3,780円(税込)以上で基本配送料550円(税込)無料";
  assert.equal(lohaco(`単品購入で送料無料 ${rule}`, 2160), 0);
  assert.equal(lohaco(rule, 497), 550);
  assert.equal(lohaco(rule, 3780), 0);
  assert.equal(lohaco("配送料について", 497), null);
});

test("送料: 価格の横の表示と商品データから読む", () => {
  const p = makeProvider("RakutenProvider");
  assert.equal(p.parseShippingText("3,950円送料無料"), 0);
  assert.equal(p.parseShippingText("3,284円＋送料1,550円"), 1550);
  assert.equal(p.parseShippingText("+ 送料550円（全国一律）"), 550);
  assert.equal(p.parseShippingText("送料無料（東京都）"), 0);
  for (const text of ["3,980円以上で送料無料", "送料あり", "送料別", "", null]) assert.equal(p.parseShippingText(text), null, String(text));

  const fee = (options) => makeProvider("RakutenProvider", options).extractData().shippingFee;
  assert.equal(fee({ item: { taxIncludedPrice: 3000, shipping: { postageIncluded: true } } }), 0);
  const paid = { taxIncludedPrice: 3284, shipping: { postageIncluded: false } };
  assert.equal(fee({ item: paid, selectors: { "item-price": [element("3,284円＋送料550円")] } }), 550);
  assert.equal(fee({ item: paid }), null, "読めないときは 0 円と決めつけない");
  assert.equal(makeProvider("YahooProvider", { selectors: { postageMainText: [element("+ 送料550円（全国一律）")] } }).extractData().shippingFee, 550);
});

// ------------------------------------------------------------
// 仕入れ値の計算（lib/cost-calculator.js）と、入力の引き継ぎ・注意文（sidepanel.js）
// ------------------------------------------------------------

function loadPanel(siteName = "楽天市場", pageTitle = "") {
  const src = read("sidepanel.js");
  const names = [
    "isWholesaleMode", "onAmazonPage", "updateCosts", "readCostInput", "setManualValue", "applyVariant", "carryOverInputs", "applySellingSettings", "prepareShopData",
    "rememberAmazonData", "chosenAsin", "escapeHtml", "formatNumber", "formatPercent", "profitRateText", "amazonErrorText", "amazonAlerts",
    "isAmazonDirectOverpriced", "keepaPriceSurgeAlert", "keepaAmazonRestockAlert", "keepaExclusiveSellerAlert", "keepaBuyBoxLostAlert", "keepaOfferSurgeAlert",
  ];
  const tables = ["AMAZON_ERRORS", "FEE_NOTES", "FEE_NOTES_SELF_SHIPPING"].map((name) => src.match(new RegExp(`const ${name} = \\{[\\s\\S]*?\\n\\};`))[0]).join("\n");
  const code = names.map((name) => {
    const match = src.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`));
    assert.ok(match, `sidepanel.js に ${name} が見つかりません`);
    return match[0];
  }).join("\n");
  const ctx = vm.createContext({ console: quiet });
  const mode = siteName === "NETSEA" ? "wholesale" : "retail";
  vm.runInContext(`let provider = ${JSON.stringify({ siteName, mode, extraPointRateDefault: 0 })}; let currentPageTitle = ${JSON.stringify(pageTitle)}; let currentAmazonData = null; const lastShopData = new Map();\n${read("lib/cost-calculator.js")}\nlet sellingSettings = normalizeSellingSettings(null);\n${tables}\n${code}`, ctx);
  return ctx;
}

const shop = (more) => ({ price: 11000, coupon: 0, couponPercentRate: 0, rawPoints: 110, pointRate: 1, extraPointRate: 0, ...more });
const calc = (panel, data) => { panel.updateCosts(data); return data; };

test("実質仕入れ値: 送料を足す", () => {
  const panel = loadPanel();
  assert.equal(calc(panel, shop()).netCost, 10890);
  assert.equal(calc(panel, shop({ shippingFee: 550 })).netCost, 11440);
  assert.equal(calc(panel, shop({ shippingFee: null })).netCost, 10890, "不明なときは 0 円（画面に注意を出す）");
});

test("実質仕入れ値: Amazon のページの仕入れ想定も送料を足す", () => {
  const data = calc(loadPanel("Amazon.co.jp"), shop({ price: 3000, rawPoints: 0, pointRate: 12.5, coupon: 100, shippingFee: 500 }));
  assert.equal(data.points, 375);
  assert.equal(data.netCost, 3025);
});

test("Amazon のページ: 仕入れ値は空欄から始め、入れるまで利益を出さない", () => {
  const panel = loadPanel("Amazon.co.jp");
  const empty = calc(panel, shop({ price: null, rawPoints: 0, pointRate: 0, shippingFee: 500 }));
  assert.equal(empty.netCost, null, "送料だけを仕入れ値にしない");
  assert.deepEqual(plain(panel.calculateProfit(3389, 808, empty.netCost)), { profit: null, profitRate: null });
  assert.equal(panel.readCostInput("", { integer: true, empty: null }), null, "消したら空欄に戻る");
  const typed = calc(panel, shop({ price: 2000, rawPoints: 0, pointRate: 0, shippingFee: 500 }));
  assert.equal(panel.calculateProfit(3389, 808, typed.netCost).profit, 81);
  assert.equal(calc(panel, shop({ price: 0, rawPoints: 0, pointRate: 0 })).netCost, 0, "0 と入れたときは 0円の仕入れ");
});

test("実質仕入れ値: 追加ポイントの小数をそのまま使う", () => {
  assert.equal(calc(loadPanel(), shop({ extraPointRate: 12.5 })).extraPoints, 1250);
  assert.equal(loadPanel().floorPercent(100, 29), 29, "小数の誤差で 1 少なくならない");
});

test("実質仕入れ値: 買う数と出品できる数（クーポンと送料は合計に1回だけ）", () => {
  const panel = loadPanel();
  // 500円 × 3 = 1,500、ポイント 15、クーポン 100（ポイントの元は 1,400 → 14）、送料 550
  const set = calc(panel, shop({ price: 500, coupon: 100, shippingFee: 550, buyQuantity: 3 }));
  assert.equal(set.points, 14);
  assert.equal(set.netCost, 1500 - 14 - 100 + 550);
  // 3個セットを買って3出品に分ける。端数は切り上げる
  const split = calc(panel, shop({ price: 1000, shippingFee: 0, listingCount: 3 }));
  assert.equal(split.purchaseTotal, 990);
  assert.equal(calc(panel, shop({ price: 1000, shippingFee: 1, listingCount: 3 })).netCost, 331);
  // Yahoo! はページの獲得ポイント（1点分）を買う数だけ増やす
  assert.equal(calc(loadPanel("Yahoo!ショッピング"), shop({ price: 1100, rawPoints: 50, buyQuantity: 2 })).points, 100);
});

test("実質仕入れ値: クーポンは商品の合計より多く引かない", () => {
  assert.equal(calc(loadPanel(), shop({ price: 300, coupon: 500, shippingFee: 100 })).netCost, 100);
});

test("卸: 1出品の個数をかける", () => {
  const data = { mode: "wholesale", wholesalePrice: 1000, taxRate: 10, packSize: 1, shippingPerUnit: 50, unitsPerListing: 3 };
  assert.equal(calc(loadPanel("NETSEA"), data).netCost, 3450);
});

test("入力欄: マイナス・範囲外・空・小数", () => {
  const { readCostInput } = loadPanel();
  assert.equal(readCostInput("-500", { integer: true }), 0);
  assert.equal(readCostInput("", { empty: 1 }), 1);
  assert.equal(readCostInput("abc", {}), 0);
  assert.equal(readCostInput("150", { max: 100 }), 100);
  assert.equal(readCostInput("12.5", { max: 100 }), 12.5);
  assert.equal(readCostInput("2.9", { integer: true, min: 1 }), 2);
  assert.equal(readCostInput("0", { min: 1 }), 1);
});

test("消費税: 香水・防水・化粧水・水着を食品にしない。お酒は 10%", () => {
  for (const title of ["シャネル 香水 50ml", "防水 Bluetooth スピーカー", "化粧水 200ml", "レディース 水着", "お茶碗 2個", "食品保存容器"]) {
    assert.equal(loadPanel().guessCategoryFromTitle(title), "", title);
  }
  for (const title of ["お茶 500ml×24本", "緑茶 ティーバッグ", "天然水 2L", "冷凍食品 セット"]) {
    assert.equal(loadPanel().guessCategoryFromTitle(title), "食品", title);
  }
  const { consumptionTaxRate } = loadPanel();
  const food = "食品・飲料・お酒";
  assert.equal(consumptionTaxRate(food, "見本 緑茶 500ml×24本"), 8);
  assert.equal(consumptionTaxRate(food, "見本 純米大吟醸 720ml"), 10);
  assert.equal(consumptionTaxRate(food, "見本 ノンアルコールビール 350ml×24"), 8);
  assert.equal(consumptionTaxRate("香水・化粧水", ""), 10);
  assert.equal(consumptionTaxRate("ホーム＆キッチン", "ワイングラス"), 10);
  assert.equal(loadPanel().calculateTaxExcludedPrice(11000, { categoryName: food, title: "純米酒 1.8L" }), 10000);
});

test("読み直し: 手で入れた値だけを引き継ぐ", () => {
  const panel = loadPanel();
  const prev = shop({ _pageId: "p1", shippingFee: 550, coupon: 0, _janItems: { [JAN_A]: [] }, _asinByJan: { [JAN_A]: "B0SINGLE01" } });
  panel.setManualValue(prev, "shippingFee", 300);
  const next = shop({ _pageId: "p1", shippingFee: 550, coupon: 200 });
  panel.carryOverInputs(prev, next);
  assert.equal(next.shippingFee, 300, "手で入れた送料");
  assert.equal(next.coupon, 200, "手で入れていないクーポンは、読み直した値");
  assert.equal(next._asinByJan[JAN_A], "B0SINGLE01");

  const reopened = shop({ _pageId: "p2", shippingFee: 550 });
  panel.carryOverInputs(prev, reopened);
  assert.equal(reopened.shippingFee, 550, "ページを開き直したら引き継がない");
});

test("読み直し: 卸で選んだバリエーションと入数を引き継ぐ", () => {
  const panel = loadPanel("NETSEA");
  const variants = [{ id: "1", label: "赤", janCode: JAN_A, unitPriceExTax: 220 }, { id: "2", label: "青", janCode: JAN_B, unitPriceExTax: 235 }];
  const page = () => ({ mode: "wholesale", _pageId: "p1", variants, selectedVariantIndex: 1, _pageVariantIndex: 1, janCode: JAN_B, wholesalePrice: 235, packSize: 1, shippingPerUnit: 20 });
  const prev = page();
  panel.applyVariant(prev, 0);
  panel.setManualValue(prev, "packSize", 6);
  panel.setManualValue(prev, "wholesalePrice", 200);
  const next = page();
  panel.carryOverInputs(prev, next);
  assert.equal(next.selectedVariantIndex, 0);
  assert.equal(next.janCode, JAN_A);
  assert.equal(next.packSize, 6);
  assert.equal(next.wholesalePrice, 200);
  assert.equal(next.shippingPerUnit, 20);

  panel.applyVariant(next, 1);
  assert.equal(next.wholesalePrice, 235, "別のバリエーションに変えたら、手で入れた卸値は使わない");
});

test("同じ JAN の別 ASIN: 切り替えても一覧を保つ", () => {
  const panel = loadPanel();
  const data = shop({ janCode: JAN_A });
  panel.rememberAmazonData(data, { asin: "B0SET00003", title: "3個セット", sameJanItems: [{ asin: "B0SINGLE01", title: "単品" }] });
  assert.equal(panel.chosenAsin(data), null);
  data._asinByJan = { [JAN_A]: "B0SINGLE01" };
  panel.rememberAmazonData(data, { asin: "B0SINGLE01", title: "単品", sameJanItems: [] });
  assert.deepEqual(plain(data._janItems[JAN_A]).map((item) => item.asin), ["B0SET00003", "B0SINGLE01"]);
  assert.equal(panel.chosenAsin(data), "B0SINGLE01");
  assert.equal(data._amazonByAsin.B0SET00003.title, "3個セット");
});

test("卸値が非公開: 入れるまで利益を出さない。0 と入れたときだけ 0円の仕入れにする", () => {
  const panel = loadPanel("NETSEA");
  const page = () => ({ pageId: "p1", shopData: { mode: "wholesale", price: 0, wholesalePrice: 0, taxRate: 10, packSize: 1, shippingPerUnit: 50, priceHidden: true } });
  const data = panel.prepareShopData(1, page());
  assert.equal(data.wholesalePrice, null);
  assert.equal(data.netCost, null, "送料だけを仕入れ値にしない");
  assert.equal(panel.calculateProfit(1180, 530, data.netCost).profit, null);
  assert.equal(panel.profitRateText(null, data.netCost), "税抜卸値を入れてください");

  panel.setManualValue(data, "wholesalePrice", 300);
  assert.equal(calc(panel, data).netCost, 380);
  const reread = page().shopData;
  Object.assign(data, { _pageId: "p1" });
  panel.carryOverInputs(data, Object.assign(reread, { _pageId: "p1", wholesalePrice: null }));
  assert.equal(calc(panel, reread).netCost, 380, "読み直しても、手で入れた卸値を引き継ぐ");
  panel.setManualValue(data, "wholesalePrice", 0);
  assert.equal(calc(panel, data).netCost, 50);
});

test("卸値が非公開: 価格のあるバリエーションから、非公開のものに切り替えても 0円にしない", () => {
  const panel = loadPanel("NETSEA");
  const variants = [{ janCode: JAN_A, unitPriceExTax: 220 }, { janCode: JAN_B, unitPriceExTax: 0 }];
  const data = { mode: "wholesale", variants, packSize: 1, shippingPerUnit: 0 };
  panel.applyVariant(data, 0);
  assert.equal(calc(panel, data).netCost, 242);
  panel.applyVariant(data, 1);
  assert.equal(calc(panel, data).netCost, null);
  assert.equal(data.priceHidden, true);
});

test("価格を読み取れない: 0円の仕入れとして利益を出さない", () => {
  const panel = loadPanel();
  const data = calc(panel, shop({ price: 0, shippingFee: 550 }));
  assert.equal(data.netCost, null);
  assert.equal(panel.profitRateText(null, data.netCost), "価格を読み取れません");
});

test("注意: 見出しに判断の数字を入れ、詳しい説明を分ける", () => {
  const panel = loadPanel();
  const alerts = (more, selling = { sellMethod: "fba" }) => plain(panel.amazonAlerts({ amazonPrice: 5000, ...more }, selling));
  assert.deepEqual(alerts({}), []);
  assert.deepEqual(alerts({ error: "PRODUCT_NOT_FOUND", feesError: "FBA_MISSING" }), []);
  assert.equal(alerts({ feesError: "FBA_MISSING" })[0].title, "実際の利益は表示より少なくなります");
  const found = alerts({
    numberOfNewOffers: 12, fbaLowestPrice: 5000,
    keepaStats: { avg90BuyBoxPrice: 3000, amazonBuyBoxWinRate90: 60, buyBoxTopSellerIsAmazon: false, buyBoxTopSellerShare90: 85, buyBoxOosRate90: 55, avg90NewOfferCount: 5 },
  });
  assert.deepEqual(found.map((a) => a.title), [
    "価格が高騰中の可能性（平均 ¥3,000）", "Amazon直販が戻る可能性（カート率 60%）", "1社がカートを独占（85%）", "カートが無い期間が長い（90日の 55%）", "出品者が急増（平均5人→12人）",
  ]);
  assert.ok(found.every((a) => a.body.length > a.title.length));
});

test("エラー文: 英語の応答を画面に出さず、次にすることを日本語で出す", () => {
  const src = read("lib/sp-api-client.js");
  const ctx = vm.createContext({});
  vm.runInContext(`${src.match(/class SpApiHttpError[\s\S]*?\n\}/)[0]}\n${src.match(/function describeAmazonError[\s\S]*?\n\}/)[0]}\nconst http = (status) => describeAmazonError(new SpApiHttpError('{"errors":[{"message":"Access denied"}]}', status));\nthis.http = http; this.network = describeAmazonError(new TypeError("Failed to fetch")); this.other = describeAmazonError(new Error("Invalid ASIN")); this.reauth = describeAmazonError(new Error("SP-API_REAUTH_REQUIRED"));`, ctx);
  assert.match(ctx.http(429), /混み合って/);
  assert.match(ctx.http(503), /一時的なエラー.*HTTP 503/);
  assert.match(ctx.http(403), /接続を確認する.*HTTP 403/);
  assert.match(ctx.network, /通信できませんでした/);
  assert.equal(ctx.reauth, "SP-API_REAUTH_REQUIRED");
  for (const text of [ctx.http(400), ctx.http(403), ctx.http(500), ctx.network, ctx.other]) assert.doesNotMatch(text, /denied|Failed|Invalid|errors/i);

  const panel = loadPanel();
  assert.match(panel.amazonErrorText({ error: "SP-API_REAUTH_REQUIRED" }), /連携が切れています/);
  assert.equal(panel.amazonErrorText({ error: "<b>x</b>" }), "&lt;b&gt;x&lt;/b&gt;");
});

// ------------------------------------------------------------
// 売り方（FBA・自己発送）と経費、仕入れ上限額
// ------------------------------------------------------------

const AMAZON = { amazonPrice: 3280, amazonPoints: 30, referralFee: 328, closingFee: 88, fbaFulfillmentFee: 434, monthlyStorageFee: 20 };

test("売り方: 設定が無い・おかしいときは、FBA・経費 0円・目標なし（これまでと同じ計算）", () => {
  const { normalizeSellingSettings } = loadPanel();
  const empty = { sellMethod: "fba", fbaCost: 0, fbmCost: 0, targetRate: null, minProfit: null };
  for (const saved of [undefined, null, "fbm", {}, { sellMethod: "x", fbaCost: -5, fbmCost: "800", targetRate: 101, minProfit: NaN }]) {
    assert.deepEqual(plain(normalizeSellingSettings(saved)), empty);
  }
  const saved = { sellMethod: "fbm", fbaCost: 50.9, fbmCost: 800, targetRate: 12.5, minProfit: 0 };
  assert.deepEqual(plain(normalizeSellingSettings(saved)), { ...saved, fbaCost: 50 });
});

test("売り方: FBA は納品の費用を、自己発送は送料・梱包だけを引き、FBA と保管の手数料は引かない", () => {
  const panel = loadPanel();
  const costs = { fbaCost: 50, fbmCost: 800 };
  const fba = { sellMethod: "fba", ...costs };
  const fbm = { sellMethod: "fbm", ...costs };
  assert.equal(panel.amazonFees(AMAZON, fba), 870);
  assert.equal(panel.amazonPayout(AMAZON, fba), 2380);
  assert.equal(panel.calculateProfit(3280, panel.amazonDeductions(AMAZON, fba), 1500).profit, 830);
  assert.equal(panel.amazonFees(AMAZON, fbm), 416);
  assert.equal(panel.amazonPayout(AMAZON, fbm), 2834);
  assert.equal(panel.calculateProfit(3280, panel.amazonDeductions(AMAZON, fbm), 1500).profit, 534);
  assert.equal(panel.amazonPayout({ ...AMAZON, amazonPrice: null }, fba), null);
});

test("仕入れ上限額: 上限ちょうどなら目標に届き、1円高いと届かない", () => {
  const panel = loadPanel();
  const fba = { sellMethod: "fba", fbaCost: 50, fbmCost: 0 };
  for (const [targetRate, minProfit] of [[10, null], [12.5, null], [null, 500], [10, 500], [30, 500], [0, null], [null, 0]]) {
    const limit = panel.purchaseLimit(AMAZON, fba, { targetRate, minProfit });
    const reached = (cost) => {
      const profit = 3280 - panel.amazonDeductions(AMAZON, fba) - cost;
      return profit >= (3280 * (targetRate || 0)) / 100 && profit >= (minProfit || 0);
    };
    assert.ok(reached(limit) && !reached(limit + 1), `利益率 ${targetRate}%・最低利益 ${minProfit}円 → ${limit}`);
  }
  assert.equal(panel.purchaseLimit(AMAZON, fba, { targetRate: null, minProfit: null }), null, "目標が無ければ出さない");
  assert.equal(panel.purchaseLimit({ ...AMAZON, amazonPrice: null }, fba, { targetRate: 10, minProfit: null }), null);
  assert.ok(panel.purchaseLimit(AMAZON, fba, { targetRate: null, minProfit: 5000 }) < 0, "0円で仕入れても届かない");
});

test("売り方: 商品ごとに変えた値は、読み直しても設定を変えても残る", () => {
  const panel = loadPanel();
  const page = () => ({ pageId: "p1", shopData: shop({}) });
  const data = panel.prepareShopData(1, page());
  assert.deepEqual([data.sellMethod, data.fbaCost, data.fbmCost], ["fba", 0, 0]);
  panel.setManualValue(data, "sellMethod", "fbm");
  panel.setManualValue(data, "fbmCost", 700);
  vm.runInContext("sellingSettings = normalizeSellingSettings({ sellMethod: 'fba', fbaCost: 60, fbmCost: 900 })", panel);
  panel.applySellingSettings(data);
  assert.deepEqual([data.sellMethod, data.fbaCost, data.fbmCost], ["fbm", 60, 700]);
  panel.__data = data;
  vm.runInContext("lastShopData.set(1, __data)", panel);
  const reread = panel.prepareShopData(1, page());
  assert.deepEqual([reread.sellMethod, reread.fbaCost, reread.fbmCost], ["fbm", 60, 700]);
});

test("注意: 自己発送では FBA の手数料の注意を出さず、送料が 0円なら知らせる", () => {
  const panel = loadPanel();
  const titles = (feesError, selling) => plain(panel.amazonAlerts({ amazonPrice: 5000, feesError }, selling)).map((a) => a.title);
  assert.deepEqual(titles("FBA_MISSING", { sellMethod: "fba" }), ["実際の利益は表示より少なくなります"]);
  assert.deepEqual(titles("FBA_MISSING", { sellMethod: "fbm", fbmCost: 700 }), []);
  assert.deepEqual(titles("ESTIMATED_WITHOUT_FBA", { sellMethod: "fbm", fbmCost: 700 }), ["手数料は概算です"]);
  assert.deepEqual(titles(null, { sellMethod: "fbm", fbmCost: 0 }), ["自己発送の送料が 0円です"]);
});
