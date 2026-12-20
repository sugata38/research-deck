// ============================================================
// ResearchDeck - 月間販売数推定ロジック
// BSR（ベストセラーランキング）とカテゴリから
// 月間の販売個数を推定する計算モジュール
// ============================================================

/**
 * Amazon.co.jp のカテゴリごとの推定係数テーブル
 *
 * 推定式: 月間販売数 ≈ coefficient × BSR^(-exponent)
 *
 * この式は対数関数ベースの近似。係数はカテゴリごとの市場規模（総商品数・総売上）に依存する。
 * ※値はあくまで概算。係数を実際の販売数と比べて決めた記録は無く、どのくらいずれるかは分かっていない
 *   （2026-12 時点）。パネルでは丸めた数で出し、推定であることを添える。
 *
 * categoryId はAmazonの内部カテゴリ番号（browse node ID）の
 * 上位分類に対応している。SP-APIから取得できるカテゴリ名で照合する。
 */
const CATEGORY_COEFFICIENTS = {
  // --- 大規模カテゴリ（商品数が非常に多い） ---
  "ホーム＆キッチン": { coefficient: 120000, exponent: 0.82 },
  "Home & Kitchen": { coefficient: 120000, exponent: 0.82 },

  "ドラッグストア": { coefficient: 100000, exponent: 0.80 },
  "Health & Beauty": { coefficient: 100000, exponent: 0.80 },

  "ビューティー": { coefficient: 90000, exponent: 0.80 },
  "Beauty": { coefficient: 90000, exponent: 0.80 },

  "食品・飲料・お酒": { coefficient: 85000, exponent: 0.79 },
  "Grocery": { coefficient: 85000, exponent: 0.79 },

  // --- 中規模カテゴリ ---
  "家電&カメラ": { coefficient: 80000, exponent: 0.80 },
  "Electronics": { coefficient: 80000, exponent: 0.80 },

  "パソコン・周辺機器": { coefficient: 70000, exponent: 0.79 },
  "Computers": { coefficient: 70000, exponent: 0.79 },

  "スポーツ&アウトドア": { coefficient: 75000, exponent: 0.80 },
  "Sports & Outdoors": { coefficient: 75000, exponent: 0.80 },

  "おもちゃ": { coefficient: 80000, exponent: 0.81 },
  "Toys & Games": { coefficient: 80000, exponent: 0.81 },

  "ペット用品": { coefficient: 65000, exponent: 0.78 },
  "Pet Supplies": { coefficient: 65000, exponent: 0.78 },

  "DIY・工具・ガーデン": { coefficient: 60000, exponent: 0.78 },
  "Tools & Home Improvement": { coefficient: 60000, exponent: 0.78 },

  "ベビー&マタニティ": { coefficient: 55000, exponent: 0.78 },
  "Baby": { coefficient: 55000, exponent: 0.78 },

  "車&バイク": { coefficient: 55000, exponent: 0.77 },
  "Automotive": { coefficient: 55000, exponent: 0.77 },

  "文房具・オフィス用品": { coefficient: 50000, exponent: 0.77 },
  "Office Products": { coefficient: 50000, exponent: 0.77 },

  // --- 小規模カテゴリ ---
  "本": { coefficient: 200000, exponent: 0.85 },
  "Books": { coefficient: 200000, exponent: 0.85 },

  "ミュージック": { coefficient: 40000, exponent: 0.78 },
  "Music": { coefficient: 40000, exponent: 0.78 },

  "DVD": { coefficient: 40000, exponent: 0.78 },

  "ゲーム": { coefficient: 50000, exponent: 0.78 },
  "Video Games": { coefficient: 50000, exponent: 0.78 },

  "楽器・音響機器": { coefficient: 35000, exponent: 0.76 },
  "Musical Instruments": { coefficient: 35000, exponent: 0.76 },

  "産業・研究開発用品": { coefficient: 30000, exponent: 0.75 },
  "Industrial & Scientific": { coefficient: 30000, exponent: 0.75 },

  "腕時計": { coefficient: 30000, exponent: 0.75 },
  "Watches": { coefficient: 30000, exponent: 0.75 },

  "ジュエリー": { coefficient: 25000, exponent: 0.74 },
  "Jewelry": { coefficient: 25000, exponent: 0.74 },

  "シューズ&バッグ": { coefficient: 45000, exponent: 0.77 },
  "Shoes & Bags": { coefficient: 45000, exponent: 0.77 },

  "服&ファッション小物": { coefficient: 60000, exponent: 0.78 },
  "Clothing": { coefficient: 60000, exponent: 0.78 },

  "大型家電": { coefficient: 20000, exponent: 0.73 },
  "Large Appliances": { coefficient: 20000, exponent: 0.73 },
};

/**
 * 表と同じ係数を使う別の呼び名（Amazon の店の名前の変わったもの・短いもの）
 * 全角・半角、「&」「＆」「・」、空白の違いは normalizeCategoryName() で吸収するので、ここには書かない
 */
const CATEGORY_ALIASES = {
  "ファッション": "服&ファッション小物",
  "Fashion": "服&ファッション小物",
  "Apparel": "服&ファッション小物",
  "ヘルス&ビューティー": "ドラッグストア",
  "Health & Personal Care": "ドラッグストア",
  "Kitchen": "ホーム＆キッチン",
  "Toys": "おもちゃ",
  "Car & Bike Products": "車&バイク",
  "Pet Products": "ペット用品",
  "Stationery & Office Products": "文房具・オフィス用品",
};

/**
 * カテゴリ名を比べやすい形にする。
 * Amazon が返す名前と表の書き方で、「＆」と「&」、「・」の有無、全角・半角、空白、大文字・小文字が
 * 違っても同じものとして扱う（例: 「ホーム&キッチン」と「ホーム＆キッチン」、「家電・カメラ」と「家電&カメラ」）
 */
function normalizeCategoryName(name) {
  return String(name || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s&・･,、/]/g, "");
}

// 比べやすい形にした名前 → 係数
const NORMALIZED_COEFFICIENTS = [
  ...Object.entries(CATEGORY_COEFFICIENTS).map(([k, v]) => [normalizeCategoryName(k), v]),
  ...Object.entries(CATEGORY_ALIASES).map(([alias, target]) => [normalizeCategoryName(alias), CATEGORY_COEFFICIENTS[target]]),
];

/**
 * どのカテゴリにも該当しない場合のデフォルト係数
 * 中規模カテゴリの平均的な値を使用
 */
const DEFAULT_COEFFICIENTS = { coefficient: 60000, exponent: 0.78 };

/**
 * カテゴリ名からランキング係数を取得する
 * 比べやすい形（normalizeCategoryName）にしてから、名前全体が同じものだけを当てる。
 * 名前の一部での照らし合わせはしない。「Notebooks」が「Books（本）」に、「ボードゲーム」が「ゲーム」に、
 * 「DVDプレーヤー」が「DVD」に当たるなど、別のカテゴリの係数に当たってしまうため。
 * 当たらなければ既定の係数を使い、パネルにはそのことを出す（isDefaultCategory）。
 *
 * @param {string} categoryName - SP-APIから取得したカテゴリ名
 * @returns {Object} { coefficient, exponent } の係数オブジェクト
 */
function getCategoryCoefficients(categoryName) {
  const name = normalizeCategoryName(categoryName);
  if (!name) return DEFAULT_COEFFICIENTS;
  const exact = NORMALIZED_COEFFICIENTS.find(([key]) => key === name);
  return exact ? exact[1] : DEFAULT_COEFFICIENTS;
}

/**
 * BSRとカテゴリから月間販売個数を推定する
 *
 * 推定式: 月間販売数 ≈ coefficient × BSR^(-exponent)
 *
 * 例: ホーム＆キッチンでBSR 1,000位の場合
 *     120000 × 1000^(-0.82) ≈ 約274個/月
 *
 * @param {number} bsr - ベストセラーランキング（順位）
 * @param {string} categoryName - Amazonのカテゴリ名
 * @returns {Object} { estimatedMonthlySales, confidence, categoryUsed }
 */
function estimateMonthlySales(bsr, categoryName) {
  // BSRが無効な場合は推定不可
  if (!bsr || bsr <= 0) {
    return {
      estimatedMonthlySales: null,
      confidence: "推定不可",
      categoryUsed: categoryName || "不明",
    };
  }

  const coefficients = getCategoryCoefficients(categoryName);

  // 对数ベースの推定計算
  const rawEstimate = coefficients.coefficient * Math.pow(bsr, -coefficients.exponent);

  // 悲観的バッファ（20%削減）を適用し、安全に見積もる
  const pessimisticEstimate = rawEstimate * 0.8;

  // 小数点以下を切り捨て（より厳しい悲観的な見積もり）、最低値を0個とする（売れない商品は0個と表示）
  const estimatedMonthlySales = Math.max(0, Math.floor(pessimisticEstimate));

  // ランキングの位置（上位・中位・下位）。推定が当たっているかどうかを示すものではない
  // （係数を実際の販売数で確かめた記録は無い。以前は「高・中・低」と出していたが、確からしさと誤解されるのでやめた）
  let confidence;
  if (estimatedMonthlySales === 0) {
    confidence = "";
  } else if (bsr <= 1000) {
    confidence = "上位";
  } else if (bsr <= 10000) {
    confidence = "中位";
  } else {
    confidence = "下位";
  }

  // デフォルト係数を使ったかどうかの情報
  const usedDefault = coefficients === DEFAULT_COEFFICIENTS;

  return {
    estimatedMonthlySales,
    confidence,
    categoryUsed: categoryName || "汎用（デフォルト）",
    isDefaultCategory: usedDefault,
  };
}
