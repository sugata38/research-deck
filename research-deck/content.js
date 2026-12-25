// ============================================================
// ResearchDeck - Content Script
// 対応サイトの商品ページから、その商品の情報（JANコード・ASIN・価格・ポイント・クーポン）を読み取る。
// ページには何も書き込まない。表示はサイドパネル（sidepanel.html）が行い、
// サイドパネルから頼まれたとき（RD_EXTRACT）にだけ、読み取った結果を返す。
// ============================================================

let provider = null; // 現在のショッピングサイト用プロバイダーのインスタンス
// ページを開くたびに変わる番号。サイドパネルが、同じページを読み直したのかどうかを見分けて、手で入れた値を残すのに使う
const pageId = `${Date.now()}-${Math.random()}`;

// ============================================================
// 1. プロバイダーの初期化
// ============================================================
function initProvider() {
  const hostname = window.location.hostname;
  if (hostname.includes("biccamera.rakuten.co.jp") && typeof RakutenProvider !== "undefined") {
    provider = new RakutenProvider(document);
    provider.siteName = "楽天ビック";
  } else if (hostname.includes("books.rakuten.co.jp") && typeof RakutenProvider !== "undefined") {
    provider = new RakutenProvider(document);
    provider.siteName = "楽天ブックス";
  } else if (hostname.includes("rakuten.co.jp") && typeof RakutenProvider !== "undefined") {
    provider = new RakutenProvider(document);
  } else if (hostname.includes("lohaco.yahoo.co.jp") && typeof YahooProvider !== "undefined") {
    provider = new YahooProvider(document);
    provider.siteName = "LOHACO";
  } else if (hostname.includes("yahoo.co.jp") && typeof YahooProvider !== "undefined") {
    provider = new YahooProvider(document);
  } else if (hostname.includes("amazon.co.jp") && typeof AmazonProvider !== "undefined") {
    provider = new AmazonProvider(document);
  } else if (hostname === "www.netsea.jp" && typeof NetseaProvider !== "undefined") {
    provider = new NetseaProvider(document);
  } else if (hostname === "www.superdelivery.com" && typeof SuperdeliveryProvider !== "undefined") {
    provider = new SuperdeliveryProvider(document);
  } else if (hostname === "joshinweb.jp" && typeof JoshinProvider !== "undefined") {
    provider = new JoshinProvider(document);
  } else if (hostname === "www.kojima.net" && typeof KojimaProvider !== "undefined") {
    provider = new KojimaProvider(document);
  } else if (hostname === "www.biccamera.com" && typeof BiccameraProvider !== "undefined") {
    provider = new BiccameraProvider(document);
  } else if (hostname === "www.zakka.net" && typeof ZakkanetProvider !== "undefined") {
    provider = new ZakkanetProvider(document);
  } else {
    provider = new BaseProvider(document); // 動作しないダミー
  }
}

// ============================================================
// 2. 商品の詳細ページかどうか
// ============================================================
function isDetailPage() {
  const hostname = window.location.hostname;
  const path = window.location.pathname;

  if (hostname.includes("item.rakuten.co.jp")) return true;

  // 楽天ブックスの商品詳細ページは /rb/商品ID/ の構造
  if (hostname.includes("books.rakuten.co.jp")) return /\/rb\/\d+\b/.test(path);

  // 楽天ビックの商品詳細ページは /item/JANコード/ の構造
  if (hostname.includes("biccamera.rakuten.co.jp")) return /\/item\/(\d{13}|\d{8})\b/.test(path);

  if (hostname.includes("store.shopping.yahoo.co.jp")) {
    // Yahoo!ショッピングの商品詳細ページは /ストア名/商品ID.html の構造。ストアトップや search.html などは除く
    const pathParts = path.split("/").filter(p => p);
    if (pathParts.length !== 2) return false;
    const lastPart = pathParts[1];
    const isSystemPage = /^(search|info|custom|news|calendar|index|category|guide)\.html$/i.test(lastPart);
    return lastPart.endsWith(".html") && !isSystemPage;
  }

  if (hostname.includes("lohaco.yahoo.co.jp")) {
    // LOHACOの商品詳細ページは /store/ストアID/item/商品ID/ の構造
    const pathParts = path.split("/").filter(p => p);
    return pathParts.length === 4 && pathParts[0] === "store" && pathParts[2] === "item";
  }

  if (hostname.includes("amazon.co.jp")) return /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i.test(path);

  // NETSEA の商品詳細ページは /shop/<サプライヤーID>/<商品コード> の構造
  if (hostname === "www.netsea.jp") {
    const pathParts = path.split("/").filter((p) => p);
    return pathParts.length >= 3 && pathParts[0] === "shop";
  }

  // スーパーデリバリーの商品詳細ページは /p/r/pd_p/<商品ID>/ の構造
  if (hostname === "www.superdelivery.com") {
    return /^\/p\/r\/pd_p\/\d+(?:\/|$)/.test(path);
  }

  // ジョーシンの商品詳細ページは /<売り場>/<分類>/<JAN>.html か /dp/<JAN>.html の構造（分類の一覧は /<売り場>/<分類>.html）
  if (hostname === "joshinweb.jp") return /\/\d{13}\.html$/.test(path) || /^\/[^/]+\/\d+\/\d{8}\.html$/.test(path);

  if (hostname === "www.kojima.net") return path === "/ec/prod_detail.html";

  if (hostname === "www.biccamera.com") return /^\/bc\/item\/\d+(?:\/|$)/.test(path);

  // ザッカネットの商品詳細ページは /cp/<会社>/item/<商品ID>/ か /<会社>/item/<商品ID>/ の構造
  if (hostname === "www.zakka.net") return /^\/(?:cp\/)?[^/]+\/item\/\d+(?:\/|$)/.test(path);

  return false;
}

// ============================================================
// 3. サイドパネルからの問い合わせに答える
// ============================================================
initProvider();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.type !== "RD_EXTRACT") return;
  // Amazon はページを読み込み直さずに URL を変えることがあるので、問い合わせのたびに確かめる
  if (!isDetailPage()) {
    sendResponse({ isDetail: false });
    return;
  }
  try {
    const shopData = provider.extractData();
    sendResponse({
      isDetail: true,
      pageId,
      site: {
        siteName: provider.siteName,
        mode: provider.mode || "retail",
        pointsName: provider.pointsName,
        extraPointName: provider.extraPointName,
        extraPointRateDefault: provider.extraPointRateDefault,
        dotClass: provider.dotClass,
      },
      shopData,
      pageTitle: shopData.title || document.title || "",
    });
  } catch (err) {
    console.error("ResearchDeck: 商品の情報を読み取れませんでした -", err);
    sendResponse({ isDetail: true, error: String(err?.message || err) });
  }
});

// 商品ページを開いたことをサイドパネルに知らせる（パネルが開いていなければ誰も受け取らない）
function notifyPageReady() {
  chrome.runtime.sendMessage({ type: "RD_PAGE_READY" }).catch(() => {});
}

if (isDetailPage()) {
  notifyPageReady();
}

// ============================================================
// 4. Amazon でバリエーションを切り替えたとき
// Amazon はバリエーション（色・サイズなど）を切り替えても、ページを読み込み直さずに
// URL とページの中身だけを書き換えることがある。そのままだとパネルが前の商品のままになるので、
// 1秒ごとに今の ASIN を見て、変わったらサイドパネルに知らせて読み直してもらう。
// ============================================================
if (typeof AmazonProvider !== "undefined" && provider instanceof AmazonProvider) {
  const currentAsin = () => (isDetailPage() ? provider.extractAsin() : null);
  let lastAsin = currentAsin();
  setInterval(() => {
    if (document.hidden) return;
    const asin = currentAsin();
    if (asin !== lastAsin) {
      lastAsin = asin;
      notifyPageReady();
    }
  }, 1000);
}

// 楽天で色・サイズなどを選ぶと、ページを読み込み直さずに URL の variantId だけが変わる。
// JAN と価格が変わるので、同じように知らせる
if (window.location.hostname === "item.rakuten.co.jp") {
  const currentVariant = () => new URLSearchParams(window.location.search).get("variantId");
  let lastVariant = currentVariant();
  setInterval(() => {
    if (document.hidden) return;
    const variant = currentVariant();
    if (variant !== lastVariant) {
      lastVariant = variant;
      notifyPageReady();
    }
  }, 1000);
}
