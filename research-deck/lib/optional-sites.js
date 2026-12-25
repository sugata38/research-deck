// ============================================================
// ResearchDeck - 追加対応サイト定義（共通レジストリ）
// 今後対応サイト（卸サイト・ECサイト）を増やす際は、ここへ定義を 1 件追加し、
// manifest.json の optional_host_permissions にドメインを追記するだけで
// 設定画面の ON/OFF と動的コンテンツスクリプト登録が自動で連動します。
// notice は、規約の注意など、有効にする前に知らせること（無ければ書かない）。設定画面に出ます。
// background.js（importScripts）と options.html（<script>）の両方から読み込みます。
// ============================================================

const OPTIONAL_SITES = [
  {
    id: "netsea",
    scriptId: "rd-site-netsea",
    name: "NETSEA（ネッシー）",
    category: "BtoB 卸サイト",
    domainLabel: "www.netsea.jp",
    description: "商品ページの税抜卸値・消費税（10%/8%）・セット毎数量・複数バリエーションの JAN を読み取り、卸専用の仕入れ条件で利益を計算します。",
    origins: ["https://www.netsea.jp/*"],
    matches: ["https://www.netsea.jp/shop/*"],
    js: [
      "providers/base_provider.js",
      "providers/netsea_provider.js",
      "content.js",
    ],
  },
  {
    id: "superdelivery",
    scriptId: "rd-site-superdelivery",
    name: "スーパーデリバリー（SUPER DELIVERY）",
    category: "BtoB 卸サイト",
    domainLabel: "www.superdelivery.com",
    description: "商品ページの税抜卸単価・消費税（10%/8%・軽減税率判定）・セット点数・複数バリエーションの JAN を読み取り、卸専用の仕入れ条件で利益を計算します。",
    origins: ["https://www.superdelivery.com/*"],
    matches: ["https://www.superdelivery.com/p/r/pd_p/*"],
    js: [
      "providers/base_provider.js",
      "providers/superdelivery_provider.js",
      "content.js",
    ],
  },
  {
    id: "joshin",
    scriptId: "rd-site-joshin",
    name: "ジョーシン（Joshin webショップ）",
    category: "家電量販店",
    domainLabel: "joshinweb.jp",
    description: "商品ページの JAN・価格・ポイント・送料を読み取り、実質の仕入れ値で利益を計算します。",
    notice: "利用規約では、転売・営利目的の注文は取り消されることがあります。",
    origins: ["https://joshinweb.jp/*"],
    matches: ["https://joshinweb.jp/*"],
    js: [
      "providers/base_provider.js",
      "providers/joshin_provider.js",
      "content.js",
    ],
  },
  {
    id: "kojima",
    scriptId: "rd-site-kojima",
    name: "コジマネット",
    category: "家電量販店",
    domainLabel: "www.kojima.net",
    description: "商品ページの JAN・価格・ポイント・クーポン・送料を読み取り、実質の仕入れ値で利益を計算します。",
    notice: "会員規約では、転売目的の注文は取り消されることがあります。",
    origins: ["https://www.kojima.net/*"],
    matches: ["https://www.kojima.net/ec/prod_detail.html*"],
    js: [
      "providers/base_provider.js",
      "providers/kojima_provider.js",
      "content.js",
    ],
  },
  {
    id: "biccamera",
    scriptId: "rd-site-biccamera",
    name: "ビックカメラ.com",
    category: "家電量販店",
    domainLabel: "www.biccamera.com",
    description: "商品ページの JAN・価格・ポイント・クーポン・送料を読み取り、実質の仕入れ値で利益を計算します。",
    notice: "利用規約で、転売など営利目的の購入が禁じられています。注文が取り消されることがあります。",
    origins: ["https://www.biccamera.com/*"],
    matches: ["https://www.biccamera.com/bc/item/*"],
    js: [
      "providers/base_provider.js",
      "providers/biccamera_provider.js",
      "content.js",
    ],
  },
  {
    id: "zakkanet",
    scriptId: "rd-site-zakkanet",
    name: "ザッカネット",
    category: "BtoB 卸サイト",
    domainLabel: "www.zakka.net",
    description: "商品ページの JAN・消費税率・最低発注数を読み取り、卸専用の仕入れ条件で利益を計算します。税抜卸値はパネルに入れてください。",
    origins: ["https://www.zakka.net/*"],
    matches: ["https://www.zakka.net/*/item/*"],
    js: [
      "providers/base_provider.js",
      "providers/zakkanet_provider.js",
      "content.js",
    ],
  },
];

// Node.js 等の単体テスト環境からも読み込めるようにエクスポート
if (typeof module !== "undefined" && module.exports) {
  module.exports = { OPTIONAL_SITES };
}
