# ResearchDeck 一般公開プラン

作成日: 2026-12-12
前提（決定済み）: 認証は OAuth＋サーバー方式 / まず無料で公開 / セルタナ連携は公開版から外す

## 現状の要点

- 認証: 各ユーザーが自分で LWA Client ID・Client Secret・Refresh Token・出品者 ID を発行して手入力（自分専用アプリの方式）。
- 使用 API: Catalog Items 2022-04-01 / Product Pricing v0 / Product Fees v0 / Listings Restrictions 2021-08-01。個人情報（注文・配送先など）は扱っていない。
- 対応サイト: 楽天市場・楽天ビック・楽天ブックス・Yahoo!ショッピング・LOHACO・Amazon.co.jp、セラーセントラルの料金シミュレーター自動入力。
- 配布: GitHub に zip を置いてデベロッパーモードで読み込む方式。Chrome ウェブストアには未公開。
- 最終更新は 2026-07（約5か月前）。各サイトの画面構成が変わっている可能性がある。

## 公開前に直すべき問題（調査で判明）

1. **公開リポジトリの履歴に、実物と思われるリフレッシュトークンの先頭約110文字が残っている**（2026-06-25 のコミット b12ae67、`manual/index.html` のマスク用テキスト）。末尾は省略されているので単独では使えない可能性が高いが、念のため自分のアプリの承認を取り消して再発行する。マニュアル用スクリーンショット（`docs/images/`、過去の `manual/output/`）に実際の値が写っていないかも確認する。
2. `.DS_Store` と `research-deck.zip` が Git の管理下にある。
3. マニフェストにアイコン指定がない（`CHROMEWEBSTORE.md` が指す `lib/icon128.png` も存在しない）。
4. `http://localhost:3000/*` への通信権限（セルタナ用）が入っている。ストア審査で説明できないため削除が必要。
5. 説明文が「個人リサーチツール」「楽天市場の〜」のままで、実際の対応範囲と合っていない。README のライセンス欄も「個人利用を目的」のまま。
6. 最新コミット d2746dc（auto-sync）は内容の説明がなく、動作確認が済んでいるか不明。

## フェーズ別の作業

### フェーズ0: 安全確認と整理

- [x] 画像の中身を確認（2026-12-12）。**問題1より深刻だった**: 2026-06-25 のコミット `b12ae67` で入り、翌日に管理対象から外された `screenshot/` の生画像（16枚）に、次の値がマスクなしで写っている。公開リポジトリの履歴からは今も取り出せる。
  - LWA クライアント ID（全体）
  - LWA クライアントシークレット（ほぼ全体）
  - リフレッシュトークン（先頭約110文字）
  - セラーセントラルのログインメールアドレス、マーチャント ID、アプリ ID
  - 現在の `docs/images/` はクライアント ID・シークレット・トークンが赤塗りされている。ただし URL 欄のマーチャント ID とアプリ ID は見えている。
  - 写っているシークレットのローテーション期限は 2026-12-06 で、すでに過ぎている。シークレットが失効していて、現在の拡張機能が動かない可能性がある（**未確認**）。
- [x] LWA クライアントシークレットのローテーションと、自己承認の取り消し・リフレッシュトークンの発行し直し（2026-12-12）。古いシークレットは `invalid_client`、取り消し前のトークンは `invalid_grant` で拒否されることを確認した。netseea・rakuteeen・yahusyoo の `.env` は新しい値に更新し、3つともアクセストークンを取得できた。
- [x] ResearchDeck の設定画面に新しいシークレットとトークンを入れ直し、接続テストが成功した（2026-12-12）。実際に有効な権限からも `localhost` が消えたことを確認した（`chrome.permissions.getAll()`）。
- [x] ユーザーの Chrome で動作を確認した（2026-12-12）。
  - Amazon.co.jp: ダッシュボードが表示され、JAN・ASIN・手数料・出品可否・市場データが入った。Amazon のページに出ているポイント（例: 484pt・2%）は読み取っていない（今の作りどおり）。
  - LOHACO: JAN・価格（4,510円）・ポイント（288pt = 今すぐ利用 205pt ＋ 後日付与 83pt）・Amazon 側の情報が入った。ただし LOHACO の4個セットと、Amazon の1個の商品が同じ JAN で照合され、利益が大きくマイナスに出た。セット数の違いを考えない照合は、読み取りの不具合ではなく今の作りの限界（フェーズ3の改善候補）。
  - 楽天市場（スーパーDEAL）: 価格・ポイント倍率 2.3倍・追加ポイント 50%・Amazon 側の情報まで、すべて入った。
- [x] 公開履歴から画像を消す（2026-12-12、案 A で実施）。`screenshot/`、`manual/`、`docs/output/`、`docs/images/backup_user_edits/`、`.DS_Store` を全履歴から削除した。マニュアル画像 03・04 は、URL 欄とアプリ ID を塗りつぶした版に全履歴で差し替えた。そのうえで GitHub に強制プッシュした（新しい最新コミットは `b495683`）。
- [x] GitHub サポートの「Clear cached views」受付で、旧コミット `b12ae67` のキャッシュ削除を依頼し、チケットが作成された（2026-12-12）。受付番号 #5140290（12-12 20:15 に受付確認の自動返信。回答はまだ）。
- [x] GitHub から完了の連絡が来た（2026-12-12 23:08 UTC。参照なしを確認のうえ、ガベージコレクションと Git キャッシュの無効化を実施、チケットは解決済み）。2026-12-13 に確認し、旧コミット `b12ae67` と `d2746dc` は Web で 404、API で 422 になり、開けなくなった。
- [x] `.DS_Store`（2つ）と `research-deck.zip` を Git の管理から外し、`.gitignore` に `*.zip` を追加（ファイル自体は手元に残してある）。※プッシュすると README の zip ダウンロードリンクが切れるので、プッシュ前に README を直すか、GitHub Releases に zip を置く。
- [x] セルタナ連携を削除: ダッシュボードのボタン、オプション画面の設定欄、background の送信処理、関連 CSS、`http://localhost:3000/*` の権限。旧バージョンで保存された設定値は、更新時に自動で消す処理を追加した。
- [x] 各サイトの読み取り確認（2026-12-12、ブラウザで実際の商品ページを開き、拡張機能と同じ読み取り元を確認）。

| サイト | JAN | 価格 | ポイント | 備考 |
|---|---|---|---|---|
| 楽天市場 | 読める | 読める | 読める（29pt・3.3倍） | 本来の読み取り元（ページ内の商品データ）の構造が変わり、JAN はページ本文から13桁の数字を探す予備の方法で拾っている。商品説明に別の JAN が先に出てくる商品では誤検出しうるので、フェーズ3で読み取り元を新しい構造に合わせる |
| 楽天ビック | 読める（URL から） | 読める | 読める（185pt・3.3倍） | 問題なし |
| 楽天ブックス | 読める（ISBN） | 読める | 読める（19pt・3.3倍） | 問題なし |
| Yahoo!ショッピング | 読める | 読める | 読める（254pt） | 問題なし |
| LOHACO | 未確認 | 未確認 | 未確認 | 商品ページでログインのやり直しを求められ、確認できなかった。商品ページの URL が `/store/h-lohaco/item/〜/` 形式になっている |
| Amazon.co.jp | 未確認 | 未確認 | ― | Claude のブラウザからは開けないため、ユーザーの Chrome で確認が必要 |

#### 同じ認証情報を使っている他のプロジェクト（2026-12-12 調査）

ホームフォルダ全体（`~/Library` を除く）と GitHub のコード検索で調べた結果。

| 場所 | 使っているもの | Git・公開範囲 |
|---|---|---|
| `~/dev/netseea/.env` | 同じクライアント ID・シークレット | GitHub 非公開。`.env` は履歴にもない |
| `~/dev/rakuteeen/.env` | 同じクライアント ID・シークレット | GitHub 非公開。`.env` は履歴にもない |
| `~/dev/yahusyoo/.env` | 同じクライアント ID・シークレット | Git 管理外 |
| ResearchDeck（Chrome の拡張機能の保存領域） | 同じクライアント ID・シークレット・漏れたリフレッシュトークン | ― |

- 3つの `.env` のリフレッシュトークンは3つとも同じもので、**漏れたトークンとは別物**。
- シークレットをローテーションしたら、3つの `.env` と ResearchDeck の設定をすべて新しい値に書き換える。書き換えないと、それぞれの SP-API 通信が失敗する。
- 3つの `.env` に入っているトークンを取り消すかどうかは任意。漏れたのは ResearchDeck に入れたトークンだけ。
- Sedlee AI（`SedleeAI/emery-auth`）は別のアプリ（別のクライアント ID）なので影響なし。
- GitHub のコード検索ではヒットなし。公開リポジトリは research-deck と sugata38.github.io だけ。
- Cursor や Antigravity などの AI ツールの会話記録（`~/.cursor`、`~/.gemini`、`~/.claude`）にも値が残っている。どれも手元のファイルだが、会話の中でそれぞれのサービスに送られている。

#### 履歴の扱い（要判断）

シークレットとトークンを発行し直せば、漏れた値そのものは使えなくなる。それでもメールアドレスとマーチャント ID は残るので、次のどれかを選ぶ。

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| A. 履歴を書き換える | `git filter-repo` で `screenshot/` と `manual/` を全履歴から消し、強制プッシュする | リポジトリを公開のまま使える | 取り消せない。GitHub 側のキャッシュや、すでに誰かが取ったコピーは消せない |
| B. リポジトリを非公開にする | GitHub の設定で Private に変える | 簡単。ストア配布にソース公開は不要 | 無料プランでは GitHub Pages（マニュアル）が使えなくなる。マニュアルは別の場所に置く必要がある |
| C. そのままにする | シークレットとトークンの発行し直しだけで済ませる | 作業なし | メールアドレスとマーチャント ID は公開されたまま残る |

### フェーズ1: Amazon 側の設定（主にユーザー作業、手順は Claude が用意）

**調査結果（2026-12-12）**

- ポータルにあるアプリは2つだけ（どちらも下書き）: `NETSEA-Research-Tool`（ResearchDeck が今使っているのはこれ。netseea・rakuteeen・yahusyoo も同じアプリ）と `Sedlee AI`。**ResearchDeck 専用のアプリはない。**
- NETSEA-Research-Tool の今の設定: ロールは Pricing・OrderManagement・AmazonFulfillment・ProductListing の4つ。OAuth ログイン URI とリダイレクト URI は空。
- 必要なロール（公式「Role Mappings for SP-API Operations」で照合）: ResearchDeck が使う6つの操作（searchCatalogItems・getCatalogItem・getItemOffers・getCompetitivePricing・getMyFeesEstimateForASIN・getListingsRestrictions）は、**すべて「商品の出品（Product Listing）」1つで足りる**。getItemOffers・getCompetitivePricing は Pricing でも可、手数料見積もりは多くのロールのどれか1つで可。注文管理（OrderManagement）と FBA（AmazonFulfillment）は不要。
- 承認の上限（公式「Authorization Limits」）: 掲載しない公開アプリは、出品者の OAuth 承認が **25件まで**。セラーアプリストアに掲載すれば上限なし。自己承認は10件まで。
- 下書きのアプリは、承認 URL に `version=beta` を付ければ承認できる（公式「Website Authorization Workflow」）。下書きのまま使える期間や件数の別枠は、ドキュメントに記載なし（**不明**）。
- リダイレクト URI は登録したものにしか戻らない。省略すると1つ目の登録 URI が使われる。state による CSRF 対策が必須。
- 承認メールの条件（emery-mart-notes）: 出品者に提供する公開アプリはセラーアプリストアに掲載すること。

**決めること**

- [x] ResearchDeck 専用のアプリを新しく作った（2026-12-12、下書き）。アプリ ID `amzn1.sp.solution.a1436006-1013-46fb-b856-4bc2e97ba5e5`。
  - ロール: 価格（Pricing）・商品の出品（Product Listing）。出品者向けのみ。RDT は「委譲しない」。
  - OAuth ログイン URI: `https://emery-auth.selltana.workers.dev/researchdeck/login`
  - OAuth リダイレクト URI: `https://emery-auth.selltana.workers.dev/researchdeck/callback`
  - 中継は emery-auth を流用する（出品者の情報をサーバーに保存しない作り）。この2つの URL は、フェーズ2で emery-auth に `RESEARCHDECK_*` の設定を足すまで動かない。URL に selltana が入るのが気になれば、独自ドメインに移して登録を書き換える。
- [ ] このアプリのクライアント ID とシークレットの置き場所を決める（シークレットは emery-auth の Worker シークレットだけに置き、拡張機能にもファイルにも入れない）。
- [ ] 下書きのまま25件まで配るか、セラーアプリストアに掲載するか。
- [ ] LWA Client Secret の定期ローテーション（Amazon は一定期間ごとの更新を求めている）の運用方法を決める。
- [ ] Amazon のデータ保護ポリシー（DPP）と利用規約（AUP）の要件を一覧化し、サーバー設計に反映する。

### フェーズ2: 認証の中継（emery-auth を流用）

役割は「Client Secret をサーバーに閉じ込め、拡張機能には有効期限1時間のアクセストークンだけを渡す」こと。SP-API への通信自体は今までどおり拡張機能から直接行うので、サーバーの負荷と費用は小さい。

**経緯（2026-12-12、下の決定で解決）**: Sedlee AI 用にすでに作った中継サーバー `SedleeAI/emery-auth`（Cloudflare Workers）は「サーバーに出品者の情報を保存しない」作りで、11-27 のケース返信で Amazon にもそう伝えている（`~/dev/emery-mart-notes/sp-api-app-and-auth-relay.md`）。ResearchDeck もリフレッシュトークンをサーバーに保存する作りにすると、その申告と食い違い、プロフィールの申告を直す必要が出る。emery-auth と同じく、トークンは利用者の端末（拡張機能の保存領域）に置き、サーバーは交換の中継だけにする案を第一候補にする。また、掲載していない公開アプリを許可できるセラーは合計25件までという上限がある（同ノート）。

**決定（2026-12-12）**: 新しいサーバーは作らず、emery-auth（`~/dev/SedleeAI/emery-auth`）に ResearchDeck を足す。emery-auth はアプリ名で設定を切り替える作りなので、**コードの変更は不要で、設定だけ足せばよい**。リフレッシュトークンは利用者の拡張機能（chrome.storage）に置き、サーバーには何も保存しない。

流れ: 拡張機能が `chrome.identity.launchWebAuthFlow` で `/researchdeck/start?state=…` を開く → セラーセントラルで承認 → `/researchdeck/callback` で認可コードをリフレッシュトークンに交換 → `https://<拡張機能ID>.chromiumapp.org/?state&refresh_token&selling_partner_id` に戻す → 拡張機能が保存。1時間ごとに `POST /researchdeck/token` でアクセストークンに換える。出品者 ID も一緒に返るので、利用者の手入力は要らなくなる。

- [x] `wrangler.jsonc` に `RESEARCHDECK_*` の設定を足した（アプリ ID・戻り先・表示名・beta）。テストを1件足し、16件すべて成功。README も更新。いずれも SedleeAI リポジトリで未コミット。
- [x] 新アプリのクライアント ID（`amzn1.application-oa2-client.4eb48dd1…`）を `RESEARCHDECK_CLIENT_ID` に入れ、シークレットはユーザーが `wrangler secret put` で登録した（2026-12-12）。
- [x] `npx wrangler deploy` で公開した（2026-12-12、版 `bd553509`）。確認: `/researchdeck/start` は新アプリの同意画面（`version=beta`）へ、`/sedlee/start` は今までどおり Sedlee AI の同意画面へ送る。`/researchdeck/token` に偽のトークンを送ると `invalid_grant`（クライアント ID とシークレットの組は正しい）。
- [ ] 戻り先の拡張機能 ID: いまは手元で読み込んだ開発版の ID（`ipjeedeonnfganpcicpaojcafcpjicba`、フォルダの場所から決まる）。Chrome ウェブストアに上げて ID が決まったら、ストアの公開鍵をマニフェストの `key` に入れて開発版も同じ ID にそろえ、`RESEARCHDECK_RETURN_URL` を書き換える。
- [ ] `launchWebAuthFlow` の画面で、普段の Chrome のセラーセントラルのログインがそのまま使えるか（**未確認**、フェーズ3で試す）。

### フェーズ3: 拡張機能の改修

- [x] オプション画面を「Amazonと連携する」ボタン中心に作り直し、4つのキーの手入力を廃止（2026-12-12）。連携中は出品者ID・連携日・「接続を確認する」「連携を解除する」を出す。旧版（自分の開発者キーを入れる方式）の値は、更新時に消す（旧トークンは別アプリのものなので連携し直しが要る）。
- [x] `lib/sp-api-client.js` のトークン取得を emery-auth 経由に変更。`chrome.identity.launchWebAuthFlow` で承認し、state を照合。連携が取り消されたとき（`invalid_grant`）は「連携が切れています」と案内する。未連携のときもダッシュボードで案内する。
- [x] マニフェスト: `identity` 権限を追加、`api.amazon.com` を外して emery-auth を追加、説明文を更新、バージョンを 2.0.0 に。**アイコンはまだ**（フェーズ5の素材と一緒に作る）。
- [x] 楽天の JAN と価格: SKU のない商品で `itemInfoSku` 直下の `articleNumber`・`taxIncludedPrice` を読むように修正（実際のページで形を確認）。
- [x] ユーザーの Chrome で、新しい ResearchDeck アプリ（下書き・`version=beta`）を実際に承認できた（2026-12-12）。設定画面に出品者ID と連携日が出て、「接続を確認する」も成功（emery-auth 経由のトークン取得まで通った）。
- [x] 連携後に、楽天（スーパーDEAL）のダッシュボードで Amazon 側の情報（ASIN・手数料・出品可能・ランキング・販売数の目安）が出た（2026-12-12）。Yahoo!（ECOVACS）・LOHACO（チャーミー 1個）・Amazon（Anker）でも、新方式で Amazon 側の情報まで出た（2026-12-12）。
  - Yahoo! のポイント（2026-12-12 修正）: ECOVACS でダッシュボードが 26,732pt、ページは「42%獲得 49,618pt」と食い違った。注文確認画面（注文は確定していない）では、今すぐ利用 5% 2,535pt ＋ 獲得 42% 21,385pt = 23,920pt。付与の元は「税抜価格 118,000円 − クーポン 67,300円 = 50,700円」で、クーポンは税抜価格から引かれていた。Yahoo! 等の計算をこの方式に直した（同じ商品で 23,853pt、差 67pt は内訳ごとの端数）。楽天は従来どおり。ユーザーの Chrome で 23,853pt と表示されることを確認した。
- [ ] レート制限（429）のときの表示（今は3回まで待って再試行し、だめならエラー表示。文言の見直しは後回し）。
- [ ] LOHACO などのセット商品と Amazon の単品が同じ JAN で照合される問題（フェーズ0で発見）。

### フェーズ4: 公開用の文書

**決定（2026-12-12）**: 配布は「招待した出品者だけ」（ウェブストアは限定公開）。ソースは公開のまま、無断転用不可。プライバシーポリシーと利用規約は、Amazon に登録済みの Emery Mart サイト（`~/dev/sugata38.github.io/emery-mart/`）のものを ResearchDeck にも使う（すでに ResearchDeck を含めて書かれていた）。

- [x] プライバシーポリシー（Emery Mart サイト）に ResearchDeck の扱いを追記: 読み取る範囲（対応サイトの商品ページの JAN・ASIN・価格・ポイント・クーポンだけ。ほかのページや閲覧履歴は読まない）、保存場所（拡張機能の保存領域）、中継サーバー（保存しない）、SP-API への送信、解除の方法。
- [x] 利用規約（同）に、楽天グループ・LINEヤフー・アスクル等と提携関係がないこと、ポイント・実質仕入れ値・販売数の目安は推定であることを追記。
- [x] README を一般向けに書き直し（キー取得手順を削除し、連携ボタンの手順と仕組み、2.0.0 の更新履歴に）。
- [x] 使い方のページ（`docs/index.html`、GitHub Pages）を、キー取得マニュアルから使い方の案内に作り直し。旧マニュアル専用の画像 `docs/images/01〜05` は管理から外した。
- [x] LICENSE を追加（著作権はエメリーマート、無断の複製・改変・再配布は不可）。
- [x] 問い合わせ窓口: emerymart2021@gmail.com（Emery Mart サイトと同じ）。
- [x] 使い方のページに、ダッシュボードと設定画面のスクリーンショットを入れた（2.0.1 の作業で。`docs/images/dashboard.png`、`docs/images/settings.png`）。

### フェーズ5: Chrome ウェブストアへの公開

- [ ] Chrome ウェブストアのデベロッパー登録（登録料が必要。アカウントの有無は**未確認**。ユーザーが行う）。
- [x] アイコン（16/32/48/128、`research-deck/icons/`）を作り、manifest の `icons` と `action.default_icon` に登録。
- [x] プロモーションタイル 440x280 と 1400x560（`store/`）。
- [x] スクリーンショット 1280x800 を2枚（`store/screenshot_1_dashboard.png`、`store/screenshot_2_settings.png`。出品者IDは、2.0.1 の作業でぼかしからベタ塗りに変えた）。
- [x] デベロッパー登録（トレーダーとして申告）、アイテム作成、zip のアップロード、掲載情報・プライバシー・販売地域（日本、無料、限定公開）の入力。ダッシュボードは Claude in Chrome でも操作できない（Chrome が拡張機能からのウェブストアの操作を禁止）ので、入力はユーザーが行う。
- [x] 拡張機能 ID を `kpgehbgbomembhilebobkpdpjebboeem` に固定（manifest の `key`）。emery-auth の戻り先を書き換えて deploy（d65685e7）。emery-auth の設定は SedleeAI の別ブランチ `chore/emery-auth-researchdeck`（5d35437、未プッシュ）にある。開発版で連携し直して動作を確認（2026-12-13）。
- [x] 掲載文・単一用途・権限ごとの理由・データ使用の申告を `CHROMEWEBSTORE.md` に書き直し。カテゴリは「仕事効率化」系に。
- [x] 使っていないホスト権限（`sellercentral.amazon.co.jp`・`store.shopping.yahoo.co.jp`・`www.amazon.co.jp`）を外した。これらのページはコンテンツスクリプトの対象なので、動作は変わらない。
- [x] 提出用の zip（`store/research-deck-2.0.0.zip`、git の管理外）。
- [ ] 「限定公開」で提出（提出はユーザーの承認を得てから）。公開範囲は招待した出品者だけ（フェーズ4の決定）。
- [x] 「テスト手順」タブの入力。連絡先メールアドレス（emerymart2021@gmail.com）を設定して確認。
- [x] 審査に提出（2026-12-13 0:46、ステータス「審査待ち」）。「合格後に自動で公開」は外した（手動で公開。合格後30日以内に公開しないと期限切れ）。
- [x] 初回は「キーワード スパム」（Yellow Argon、説明文の対応サイトの羅列）で不承認。説明文を直して再提出（2026-12-13）。
- [x] 審査に合格（2026-12-14 にステータス「公開の準備完了」を確認）。2026-12-14 本人確認（トレーダー）完了のメールも届いた。
- [x] SedleeAI の `chore/emery-auth-researchdeck` を main へマージ（2026-12-14、PR sugata38/SedleeAI#328、マージコミット `feb2233`。SedleeAI の main は直接プッシュ不可のルールがあるので PR 経由）。本番の `/researchdeck/start` が Amazon の承認画面へ 302 で飛ぶことを確認。
- [x] 手動で公開（2026-12-14、v2.0.0、限定公開）。ストアのページ: https://chromewebstore.google.com/detail/researchdeck/kpgehbgbomembhilebobkpdpjebboeem
- [x] トレーダー申告のため、ストアのページにデベロッパーの住所・メール・電話が表示される。このままにする（2026-12-14 ユーザー判断）。
- [x] 大口出品契約を解除していたため、デベロッパーセントラルが「アクセス権が必要です」で開けなくなっていた（メニューの「アプリを開発」も消えていた）。2026-12-14 に大口契約を戻した。**ResearchDeck と SedleeAI（emery-auth）の連携を続けるあいだは、大口契約を解除しない。**
- [x] ストア版（v2.0.0）を入れて、Amazon と連携できることを確認（2026-12-14、大口契約を戻したあと）。
- [ ] 出品者にリンクを渡すのは 2.0.1 の公開後（フェーズ5.1）。

### フェーズ5.1: v2.0.1（審査の合格後に直す）

2026-12-13 のコードレビューで見つかった不具合。v2.0.0 の再審査を止めないよう、合格後に 2.0.1 として直す（2026-12-13 ユーザー判断）。2.0.0 を公開するか、公開せずに 2.0.1 を出し直すかは、合格時に決める。

- [x] SP-API: `!response.ok` の throw が catch に捕まり、4xx でも3回リトライされる。リトライ対象をネットワーク例外・429・5xx に限り、`spApiGet` / `spApiPost` を `spApiRequest` にまとめる。
- [x] 「接続を確認する」がキャッシュしたアクセストークン（最大55分）で成功扱いになる。`fetchAccessToken(credentials, { forceRefresh })` を足し、確認時は再取得する。
- [x] 再連携が必要かの判定を 400 / 401 の両方に広げる。`connectAmazon()` で `redirectedTo` が空のときの TypeError を防ぐ。
- [x] `GET_CONNECTION_STATUS` でリフレッシュトークンの有無も見る。使われていない `CHECK_SP_API_CONFIGURED` を消す。
- [x] 手数料が取れないと手数料0円で利益が多めに出る。15% の概算と警告を出すか、エラー表示にする。
- [x] `content.js`: 初回計算と更新ボタンの税抜価格を `calculatePointBasePrice` にそろえる。更新ボタンで ASIN だけの Amazon 商品の Amazon 欄が消える。%クーポンが自動更新のたびに二重に引かれる（`shopData.coupon` に合算値を上書きしている）。
- [x] `escapeHtml()` を足し、`innerHTML` に入れる外部データと API エラー文字列をエスケープする。`approvalLink` は `https://` だけ許す。
- [x] Yahoo の `extractPoints()` / `extractCoupon()` で、共通エリアとおすすめ欄を除外する。LOHACO の表示名を「LOHACO」にする。
- [x] `console.warn`（8箇所）を `console.log` にそろえる。カタログ項目の抽出処理の重複をまとめる。未使用の CSS（`options.css`、`docs/style.css`）を消す。
- [x] 文書: 使い方のページの「画面の左」を「画面の右（ドラッグで動かせる）」に直し、`<footer class="manual-header">` を `manual-footer` に直す。`CHROMEWEBSTORE.md` の `storage` の説明から「ダッシュボードの表示位置」を消す（実装は `localStorage`）。
- [x] ストア用スクリーンショット: 出品者 ID をぼかしからベタ塗りにする。配送先の地名も消す。使い方のページにも載せる。
- [x] 2.0.1 の zip を作った（`store/research-deck-2.0.1.zip`、18ファイル、`key` と隠しファイルなし。2026-12-14）。zip はリポジトリに入れない方針のまま。ルート直下の `research-deck.zip` は Git のフックが毎回作り直すので、そのままにした。
- [x] 手元で 2.0.1 を読み込んで動作確認（2026-12-14、ユーザー）。連携と「接続を確認する」、楽天、Yahoo! の%クーポン（自動更新で二重に引かれない）、Amazon の更新ボタン（Amazon の欄が消えない）、手数料の概算警告が出ないこと、すべて問題なし。更新ボタンで入力欄が最初の値に戻るのは「ページを読み直す」ボタンなので仕様どおりとした。
- [x] 2.0.1 の zip と、隠し方を直したスクリーンショット2枚をストアに上げて、審査に提出（2026-12-14 14:17、ユーザー。ステータス「審査待ち」、手動で公開。合格後30日以内に公開）。
- [ ] 2.0.1 の合格後: 手動で公開し、ストア版で連携を確かめてから、招待する出品者にリンクを渡す。

### フェーズ6: 公開後

- [ ] サーバーのエラー監視、Client Secret のローテーション予定の登録。
- [ ] 各サイトの画面変更への追従（抽出処理が壊れたことに気づける仕組み）。
- [ ] 必要に応じて Amazon セラーセントラルの Appstore への掲載を検討。

## 進め方

フェーズ0 → 1 → 2 → 3 → 4 → 5 の順に進める。フェーズ1（Amazon 側の設定）とフェーズ4（文書）は、フェーズ2・3と並行できる。
