// ============================================================
// ResearchDeck - 追加対応サイト定義（共通レジストリ）
// 今後対応サイト（卸サイト・ECサイト）を増やす際は、ここへ定義を 1 件追加し、
// manifest.json の optional_host_permissions にドメインを追記するだけで
// 設定画面の ON/OFF と動的コンテンツスクリプト登録が自動で連動します。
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
];

// Node.js 等の単体テスト環境からも読み込めるようにエクスポート
if (typeof module !== "undefined" && module.exports) {
  module.exports = { OPTIONAL_SITES };
}
