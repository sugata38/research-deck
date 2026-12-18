# ResearchDeck のデータの扱いと、その確かめ方

ResearchDeck が通信する相手、送る情報、保存する情報、使う権限を、コードの場所と一緒にまとめました。この文書の説明が正しいかは、示したファイルと関数を読めば確かめられます。食い違いを見つけたときは、下の「連絡先」へお知らせください。

対象のバージョン: 2.0.3（`research-deck/manifest.json` の `version`）。

## 要点

- 通信する相手は2つだけです。Emery Mart の認証の中継サーバー（`https://emery-auth.selltana.workers.dev`）と、Amazon の SP-API（`https://sellingpartnerapi-fe.amazon.com`）。
- 商品ページから読んだ価格・ポイント・クーポンなどは、ブラウザの中で計算に使うだけで、どこにも送りません。Amazon に送るのは JAN または ASIN です（詳しくは下の表）。
- 商品ページには何も書き込みません。計算結果は、Chrome のサイドパネル（拡張機能の中の画面）に出します。
- 閲覧履歴、Cookie、タブの一覧、ほかのサイトの内容は読みません。そのための権限（`history`・`cookies`・`tabs`・`webRequest`・`scripting` など）を持っていません。
- 外部のコードを読み込んで実行することはありません（`eval`・`new Function`・外部の `<script>` はありません）。拡張機能のコードは、このリポジトリの `research-deck/` フォルダにあるものがすべてです。

## 通信先と送る情報

通信しているのは `research-deck/lib/sp-api-client.js` だけです。`fetch` を呼んでいるのは、次の3か所です。

| 送り先 | コードの場所 | 送る情報 | 目的 |
|---|---|---|---|
| 中継サーバー `/researchdeck/invite` | `verifyInviteCode()` | 招待コード | 連携の前に、招待コードが有効か確かめる |
| 中継サーバー `/researchdeck/token` | `fetchAccessToken()`（送るのは中の `requestAccessToken()`。同時に頼まれても1回にまとめる） | 出品者のリフレッシュトークンと招待コード | 1時間有効のアクセストークンに換える |
| SP-API | `spApiRequest()`（`spApiGet()` / `spApiPost()` から呼ぶ） | 下の表のとおり | Amazon の商品情報・価格・手数料・出品の可否を取る |

SP-API に送る内容（アクセストークンはすべての通信のヘッダーに付きます）:

| API | 呼んでいる関数 | 送る情報 |
|---|---|---|
| Catalog Items `/catalog/2022-04-01/items` | `searchCatalogByJan()`、`getCatalogItemByAsin()`、`findItemsByJan()` | JAN（EAN）または ASIN |
| Product Pricing `/products/pricing/v0/...` | `getProductPricing()`、`getLowestPriceFallback()`、`getOfferBreakdown()` | ASIN |
| Product Fees `/products/fees/v0/items/{asin}/feesEstimate` | `getFeesEstimate()` | ASIN と、Amazon の販売価格・その出品に付いているポイント数（どちらも SP-API から取った値。ショップの価格ではありません） |
| Listings Restrictions `/listings/2021-08-01/restrictions` | `getListingsRestrictions()` | ASIN と出品者ID |

Amazon と連携するときは、`connectAmazon()` が `chrome.identity.launchWebAuthFlow()` でセラーセントラルの承認画面を開きます。流れは次のとおりです。

1. 中継サーバーの `/researchdeck/start` を開きます。送るのは、なりすまし防止のためのランダムな文字列（`state`）と、招待コードだけです。
2. セラーセントラルで、出品者が承認します。
3. 中継サーバーの `/researchdeck/callback` に戻ります。
4. `https://kpgehbgbomembhilebobkpdpjebboeem.chromiumapp.org/` に戻ります。この URL は Chrome が拡張機能に直接渡すもので、インターネット上のサーバーには届きません。

拡張機能の画面から通信を頼めるのは、`research-deck/background.js` の `chrome.runtime.onMessage` に並んでいる5つの依頼だけです。受け付けるのは、この拡張機能のページ（サイドパネルと設定画面）から来た依頼だけで、商品ページで動く `content.js` から来た依頼は受けません。

- `FETCH_AMAZON_DATA`: 送るのは JAN と ASIN だけ
- `TEST_SP_API_CONNECTION`
- `CONNECT_AMAZON`: 設定画面で入れた招待コードを渡す
- `DISCONNECT_AMAZON`
- `GET_CONNECTION_STATUS`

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
| 同上 | `rd_theme` | 設定画面の「見た目」（`auto`・`light`・`dark` のどれか） | `options.js`（`theme.js` が読む） |
| 同上 | `rd_fold` | サイドパネルの「手数料」「詳しいこと」の帯を開いているかどうか | `sidepanel.js` の `setupFolds()` |

ショップのページの `localStorage` や Cookie には、何も保存しません。

設定画面の「連携を解除する」（`disconnectAmazon()`）で、`chrome.storage.local` の連携の情報とアクセストークンを消します。招待コードは、連携し直すときのために残します。Amazon 側の承認は、セラーセントラルの「アプリとサービス」→「アプリの管理」でいつでも取り消せます。

## 権限

`research-deck/manifest.json` の内容です。

| 権限 | 使い道 |
|---|---|
| `storage` | 上の「保存する情報」の `chrome.storage.local` |
| `identity` | `connectAmazon()` でセラーセントラルの承認画面を開く |
| `sidePanel` | 計算結果をサイドパネルに出す（`research-deck/sidepanel.html`）。拡張機能のアイコンを押すと開きます |
| `host_permissions`: `https://emery-auth.selltana.workers.dev/*`、`https://sellingpartnerapi-fe.amazon.com/*` | 上の2つの通信先 |

## 商品ページで読むもの

`content_scripts` に書いたページでだけ動きます。

| ページ | 読み込むスクリプト | 読むもの |
|---|---|---|
| 楽天市場（`item.rakuten.co.jp`）、楽天ビック、楽天ブックス、Yahoo!ショッピング（`store.shopping.yahoo.co.jp`）、LOHACO、Amazon.co.jp | `research-deck/providers/*.js`、`research-deck/content.js` | 商品の JAN・ASIN・価格・ポイント・クーポン・ページのタイトル |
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
