# ResearchDeck のデータの扱いと、その確かめ方

ResearchDeck が通信する相手、送る情報、保存する情報、使う権限を、コードの場所と一緒にまとめました。この文書の説明が正しいかは、示したファイルと関数を読めば確かめられます。食い違いを見つけたときは、下の「連絡先」へお知らせください。

対象のバージョン: 3.7.1（`research-deck/manifest.json` の `version`）。

## 要点

- 通常の通信先は2つだけです。Emery Mart の認証の中継サーバー（`https://emery-auth.sugata38.workers.dev`）と、Amazon の SP-API（`https://sellingpartnerapi-fe.amazon.com`）。
- 任意機能として Keepa API（`https://api.keepa.com`）との連携に対応しています。これは `optional_host_permissions` で定義しており、設定画面で Keepa API キーを入力して明示的に通信許可を与えた利用者のみ通信します。Keepa API キーはブラウザ内にのみ保存し、中継サーバーには一切送りません。
- 商品ページから読んだ価格・ポイント・クーポン・送料などは、ブラウザの中で計算に使うだけで、どこにも送りません。Amazon に送るのは、JAN または ASIN、出品者ID、手数料の見積もりに使う Amazon の販売価格・ポイント数です（詳しくは下の表）。
- 商品ページには何も書き込みません。計算結果は、Chrome のサイドパネル（拡張機能の中の画面）に出します。
- 閲覧履歴、Cookie、タブの一覧、許可されていないほかのサイトの内容は読みません。そのための権限（`history`・`cookies`・`tabs`・`webRequest` など）を持っていません。
- 追加対応サイト（ジョーシン・NETSEA など）の読み取りには、`optional_host_permissions` と `scripting` 権限（`chrome.scripting.registerContentScripts()`）を使います。設定画面で利用者が明示的に有効化・許可した追加サイトの商品ページにだけ読み取りスクリプトを動的登録し、許可していないサイトでは一切動作しません。
- 外部のコードを読み込んで実行することはありません（`eval`・`new Function`・外部の `<script>` はありません）。拡張機能のコードは、このリポジトリの `research-deck/` フォルダにあるものがすべてです。

## 通信先と送る情報

通常の通信は `research-deck/lib/sp-api-client.js` だけです。任意で Keepa API 連携を有効にした場合のみ、`research-deck/lib/keepa-client.js` が Keepa API と直接通信します。

| 送り先 | コードの場所 | 送る情報 | 目的 |
|---|---|---|---|
| 中継サーバー `/researchdeck/invite` | `sp-api-client.js` `verifyInviteCode()` | 招待コード | 連携の前に、招待コードが有効か確かめる |
| 中継サーバー `/researchdeck/token` | `sp-api-client.js` `fetchAccessToken()`（送るのは中の `requestAccessToken()`。同時に頼まれても1回にまとめる） | 出品者のリフレッシュトークンと招待コード | 1時間有効のアクセストークンに換える |
| SP-API | `sp-api-client.js` `spApiRequest()`（`spApiGet()` / `spApiPost()` から呼ぶ） | 下の表のとおり | Amazon の商品情報・価格・手数料・出品の可否を取る |
| Keepa API（任意・許可時のみ） `/token`、`/product` | `keepa-client.js` `checkKeepaToken()`、`fetchKeepaProduct()` | 利用者の Keepa API キーと ASIN（`domain=5&history=0&stats=90`、設定でカート詳細有効時のみ `&buybox=1`） | 接続・残トークン確認、および Amazon 公式購入数・30日/90日平均価格・直販在庫率・新品出品者数平均・平均ランキング・順位変動回数・（任意で）カート獲得率およびカート消失率の取得 |

SP-API に送る内容（アクセストークンはすべての通信のヘッダーに付きます）:

| API | 呼んでいる関数 | 送る情報 |
|---|---|---|
| Catalog Items `/catalog/2022-04-01/items` | `searchCatalogByJan()`、`getCatalogItemByAsin()`、`findItemsByJan()` | JAN（EAN）または ASIN |
| Product Pricing `/products/pricing/v0/...` | `getProductPricing()`、`getLowestPriceFallback()`、`getOfferBreakdown()` | ASIN |
| Product Fees `/products/fees/v0/items/{asin}/feesEstimate` | `getFeesEstimate()` | ASIN と、Amazon の販売価格・その出品に付いているポイント数。どちらも、ふだんは SP-API から取った値です。サイドパネルで Amazon価格かポイントを手で変えたときは、その欄に入っている値を送ります（`background.js` の `handleEstimateFees()`）。商品ページから読んだショップの価格・ポイントは送りません |
| Listings Restrictions `/listings/2021-08-01/restrictions` | `getListingsRestrictions()` | ASIN と出品者ID |

Amazon と連携するときは、`connectAmazon()` が `chrome.identity.launchWebAuthFlow()` でセラーセントラルの承認画面を開きます。流れは次のとおりです。

1. 中継サーバーの `/researchdeck/start` を開きます。送るのは、なりすまし防止のためのランダムな文字列（`state`）と、招待コードだけです。
2. セラーセントラルで、出品者が承認します。
3. 中継サーバーの `/researchdeck/callback` に戻ります。
4. `https://kpgehbgbomembhilebobkpdpjebboeem.chromiumapp.org/` に戻ります。この URL は Chrome が拡張機能に直接渡すもので、インターネット上のサーバーには届きません。

拡張機能の画面から通信を頼めるのは、`research-deck/background.js` の `chrome.runtime.onMessage` に並んでいる依頼だけです。受け付けるのは、この拡張機能のページ（サイドパネルと設定画面）から来た依頼だけで、商品ページで動く `content.js` から来た依頼は受けません。

- `FETCH_AMAZON_DATA`: 送るのは JAN と ASIN だけ
- `ESTIMATE_FEES`: 手入力した価格・ポイントと ASIN で手数料を見積もり直す
- `TEST_SP_API_CONNECTION`
- `CONNECT_AMAZON`: 設定画面で入れた招待コードを渡す
- `DISCONNECT_AMAZON`
- `GET_CONNECTION_STATUS`
- `GET_KEEPA_STATUS`: Keepa 連携の状態と残りトークン数を取得（API キー本体は返さない）
- `SAVE_KEEPA_KEY`: 設定画面で入れた Keepa API キーを検証して保存
- `TEST_KEEPA_CONNECTION`: Keepa の接続と残りトークン数を確認
- `DISCONNECT_KEEPA`: Keepa API キーとキャッシュを削除
- `GET_OPTIONAL_SITES_STATUS` / `SYNC_OPTIONAL_SITES`: 追加対応サイトの許可状態の確認と、動的コンテンツスクリプトの登録・解除を同期

拡張機能の中のやりとりは、ほかに2つあります。どちらも拡張機能の外には出ません。

- `RD_EXTRACT`: サイドパネル（`research-deck/sidepanel.js`）が、開いているタブの `content.js` に、商品ページから読んだ値を聞く
- `RD_PAGE_READY`: `content.js` が、商品ページを開いたことをサイドパネルに知らせる（中身はありません）

## 中継サーバーについて

- Amazon のアプリのクライアントシークレットを拡張機能に入れないために、中継サーバーを置いています。シークレットはサーバーにだけあります。
- サーバーは、受け取ったトークンを Amazon との受け渡しに使うだけで、保存しません。
- 中継サーバーは、アクセストークンを取り直すたびにリフレッシュトークンを受け取ります。仕組みの上では、サーバーの運営者がこれを保存することもできてしまいます。保存していないことは、今はコードで示せていません。中継サーバーのコードを公開していないためで、ここは上の説明を信じていただくしかない部分です。
- 運営者は、[プライバシーポリシー](https://sugata38.github.io/emery-mart/privacy-policy.html)と[利用規約](https://sugata38.github.io/emery-mart/terms.html)で、次のことを約束しています。
  - 受け渡す接続情報を、利用者の操作のためだけに使う。利用者の操作によらずに、利用者の出品・在庫・仕入れや販売の情報を見ない。
  - 知り得た情報（調べた商品、出品している商品、仕入れ値、利益など）を、運営者自身の仕入れや販売に使わない。
- ResearchDeck は招待した出品者だけが使えます。中継サーバーは、連携の開始（`/start`）と、アクセストークンの取得（`/token`）のたびに招待コードを確かめます。コードを取り消すと、その利用者は次のアクセストークンの取得から使えなくなります。中継サーバーが保存しているのは、発行した招待コードとそのメモだけです。
- 心配なときは、セラーセントラルの「アプリとサービス」→「アプリの管理」で ResearchDeck の承認を取り消してください。取り消すと、そのリフレッシュトークンは誰にも使えなくなります。
- Amazon のアプリに付けている権限（ロール）は「価格（Pricing）」と「商品の出品（Product Listing）」の2つです。注文や顧客の情報を扱う「在庫と注文の追跡」は付けていません。
  - 「商品の出品」のロールでは、仕組みの上では出品の登録や変更もできます。ただ、拡張機能のコードが呼ぶのは、上の表にある読み取りの API だけです。

## 保存する情報

| 保存場所 | キー | 中身 | コードの場所 |
|---|---|---|---|
| `chrome.storage.local`（この拡張機能専用の保存領域） | `sp_refresh_token`、`sp_seller_id`、`sp_connected_at` | 連携の情報（リフレッシュトークン、出品者ID、連携した日時） | `connectAmazon()` |
| 同上 | `sp_access_token`、`sp_token_expires_at` | 1時間有効のアクセストークンと期限。SP-API から期限切れ・無効と返ったときは消して取り直す | `fetchAccessToken()`、`spApiRequest()` |
| 同上 | `rd_invite_code` | 招待コード | `connectAmazon()` |
| 同上 | `rd_price_mode` | 設定画面の「Amazon価格の出し方」 | `options.js` |
| 同上 | `rd_selling` | 設定画面の「利益の計算」（目標の利益率・最低利益額・出品方法・1出品あたりの費用）。どこにも送りません | `options.js`（`sidepanel.js` が読む） |
| 同上 | `rd_theme` | 設定画面の「見た目」（`auto`・`light`・`dark` のどれか） | `options.js`（`theme.js` が読む） |
| 同上 | `rd_fold` | サイドパネルの「手数料」「詳しいこと」の帯を開いているかどうか | `sidepanel.js` の `setupFolds()` |
| 同上 | `keepa_api_key`、`keepa_tokens_left`、`keepa_tokens_updated_at`、`keepa_include_buybox` | 任意設定の Keepa API キー、最後に確認した残りトークン数・時刻、およびカート詳細取得モード（ON/OFF） | `keepa-client.js`・`options.js` |
| `chrome.storage.session`（ブラウザ終了で自動消去） | `keepa_product_cache_v4` | Keepa から取得した統計データの 6 時間キャッシュ（最大 200 件・トークン重複消費の防止） | `keepa-client.js` の `writeKeepaCache()` |

ショップのページの `localStorage` や Cookie には、何も保存しません。

設定画面の「連携を解除する」（`disconnectAmazon()`）で、`chrome.storage.local` の連携の情報とアクセストークンを消します。招待コードは、連携し直すときのために残します。Amazon 側の承認は、セラーセントラルの「アプリとサービス」→「アプリの管理」でいつでも取り消せます。
Keepa 連携の「Keepa連携を解除する」（`disconnectKeepa()`）では、Keepa API キー・残トークン情報・キャッシュをすべて削除し、`https://api.keepa.com/*` の通信許可も取り消します。

## 権限

`research-deck/manifest.json` の内容です。

| 権限 | 使い道 |
|---|---|
| `storage` | 上の「保存する情報」の `chrome.storage.local` および `chrome.storage.session` |
| `identity` | `connectAmazon()` でセラーセントラルの承認画面を開く |
| `sidePanel` | 計算結果をサイドパネルに出す（`research-deck/sidepanel.html`）。拡張機能のアイコンを押すと開きます |
| `scripting` | 設定画面で利用者が有効化した追加対応サイト（ジョーシン・NETSEA など）の商品ページにだけ、読み取り用コンテンツスクリプトを動的登録・解除するため（`chrome.scripting.registerContentScripts()` / `unregisterContentScripts()`） |
| `host_permissions`: `https://emery-auth.sugata38.workers.dev/*`、`https://sellingpartnerapi-fe.amazon.com/*` | 上の通常の2つの通信先 |
| `optional_host_permissions`: `https://api.keepa.com/*`、`https://www.netsea.jp/*`、`https://www.superdelivery.com/*`、`https://joshinweb.jp/*`、`https://www.kojima.net/*`、`https://www.biccamera.com/*`、`https://www.zakka.net/*` | 任意機能（Keepa API 連携、および ジョーシン・NETSEA などの追加対応サイト）を設定画面で有効化した利用者のみ許可を求める対象 |

## 商品ページで読むもの

`content_scripts` に書いたページでだけ動きます。

| ページ | 読み込むスクリプト | 読むもの |
|---|---|---|
| 楽天市場（`item.rakuten.co.jp`）、楽天ビック、楽天ブックス、Yahoo!ショッピング（`store.shopping.yahoo.co.jp`）、LOHACO、Amazon.co.jp | `research-deck/providers/*.js`、`research-deck/content.js` | 商品の JAN・ASIN・価格・ポイント・クーポン・送料・色やサイズなどのバリエーション・ページのタイトル（Amazon.co.jp では、ASIN・「過去1か月で◯点以上購入されました」の表示・ページのタイトルだけ） |
| 追加対応サイト（任意・設定画面で有効化時のみ）: NETSEA（`www.netsea.jp/shop/*`） | `research-deck/providers/base_provider.js`、`research-deck/providers/netsea_provider.js`、`research-deck/content.js`（`chrome.scripting.registerContentScripts()` で動的登録） | 商品のタイトル・バリエーション別の JAN・税抜卸値・消費税率・セット毎数量・在庫状況 |
| 追加対応サイト（任意・設定画面で有効化時のみ）: スーパーデリバリー（`www.superdelivery.com/p/r/pd_p/*`） | `research-deck/providers/base_provider.js`、`research-deck/providers/superdelivery_provider.js`、`research-deck/content.js`（`chrome.scripting.registerContentScripts()` で動的登録） | 商品のタイトル・バリエーション別の JAN・税抜卸単価・消費税率（軽減税率判定）・セット点数・在庫状況 |
| 追加対応サイト（任意・設定画面で有効化時のみ）: ジョーシン（`joshinweb.jp/*`） | `research-deck/providers/base_provider.js`、`research-deck/providers/joshin_provider.js`、`research-deck/content.js`（`chrome.scripting.registerContentScripts()` で動的登録） | 商品名・JAN・価格・ポイント・送料（商品ページでだけ読みます） |
| 追加対応サイト（任意・設定画面で有効化時のみ）: コジマネット（`www.kojima.net/ec/prod_detail.html`） | `research-deck/providers/base_provider.js`、`research-deck/providers/kojima_provider.js`、`research-deck/content.js`（`chrome.scripting.registerContentScripts()` で動的登録） | 商品名・JAN・価格・ポイント・クーポン・送料 |
| 追加対応サイト（任意・設定画面で有効化時のみ）: ビックカメラ.com（`www.biccamera.com/bc/item/*`） | `research-deck/providers/base_provider.js`、`research-deck/providers/biccamera_provider.js`、`research-deck/content.js`（`chrome.scripting.registerContentScripts()` で動的登録） | 商品名・JAN・価格・ポイント・クーポン・送料 |
| 追加対応サイト（任意・設定画面で有効化時のみ）: ザッカネット（`www.zakka.net/*/item/*`） | `research-deck/providers/base_provider.js`、`research-deck/providers/zakkanet_provider.js`、`research-deck/content.js`（`chrome.scripting.registerContentScripts()` で動的登録） | 商品名・バリエーション別の JAN・最低発注数・消費税率（卸価格は読みません） |
| セラーセントラルの料金シミュレーター（URL に `revcal` か `profitabilitycalculator` を含むページだけ） | `research-deck/amazon_calculator.js` | URL に `asin` が付いているときだけ、その ASIN を検索欄に入れて検索ボタンを押します。セラーセントラルのほかのページでは読み込まれません。どこにも送りません |

商品の情報を探すために、ページの文字を読みます（`providers/*.js` の `extractData()`）。`content.js` はページに何も書き込まず、サイドパネルに聞かれたとき（`RD_EXTRACT`）に、読んだ値を返すだけです。読んだ値はサイドパネルの表示と計算に使います。拡張機能の外に出るのは、`FETCH_AMAZON_DATA` で送る JAN と ASIN だけです。

## 配っているコードと、このリポジトリのコードが同じか確かめる

- バージョンごとに、Git のタグ（例: `v2.0.1`）を付けています。
- Chrome ウェブストアに上げた zip は、GitHub の Releases に置いています。SHA-256（ファイルの指紋）も載せています。
  - ストアに上げる zip では、`manifest.json` から `key`（開発中に拡張機能の ID をそろえるための公開鍵）を抜いています。それ以外は、タグの時点の `research-deck/` フォルダと同じです。
- インストールした拡張機能のファイルは、パソコンの中に置かれています（Chrome のプロファイルのフォルダの `Extensions/kpgehbgbomembhilebobkpdpjebboeem/<バージョン>/`）。このファイルとタグのコードを比べれば、同じかどうかを確かめられます。
  - Chrome ウェブストアは、配るときに `_metadata` フォルダ（署名の情報）を足します。比べるときは、このフォルダを除いてください。

## 自分で通信を見て確かめる

1. Chrome で `chrome://extensions` を開き、右上の「デベロッパー モード」をオンにします。
2. ResearchDeck の「Service Worker」のリンクを押すと、開発者ツールが開きます。
3. 「Network」（ネットワーク）タブを開いたまま、商品ページを開きます。通信先が、上の2つだけであることを確かめられます。
4. サイドパネルの中を右クリックして「検証」を選ぶと、サイドパネルの開発者ツールも開けます。

## 連絡先

Emery Mart（エメリーマート） emerymart2021@gmail.com
