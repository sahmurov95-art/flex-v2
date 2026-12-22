/** Explore tab of a featured result, guessed from its prompt (any of az/en/tr/ru). Admin can change it later. */
export const SHOWCASE_CATS = ["cars", "ads", "fashion", "chars", "nature", "other"] as const;
const CAT_RE: Array<[string, RegExp]> = [
  ["cars", /(?<!\p{L})(cars?|race|racing|racer|drift\p{L}*|supercar|sports? ?car|vehicle|motorcycle|motorbike|highway chase|maşın\p{L}*|avtomobil\p{L}*|yarış\p{L}*|araba\p{L}*|otomobil\p{L}*|машин\p{L}*|автомобил\p{L}*|гонк\p{L}*)(?:s|es)?(?!\p{L})/iu],
  ["ads", /(?<!\p{L})(commercial|advert\p{L}*|ads?(?!\p{L})|product|perfume|bottle|packag\p{L}*|brand\p{L}*|cosmetic\p{L}*|cream(?!\p{L})|skincare|reklam\p{L}*|məhsul\p{L}*|ətir\p{L}*|ürün\p{L}*|parfüm\p{L}*|реклам\p{L}*|товар\p{L}*|парфюм\p{L}*|флакон\p{L}*)(?:s|es)?(?!\p{L})/iu],
  ["fashion", /(?<!\p{L})(fashion|model|dress|outfit|runway|pose(?!\p{L})|posing|editorial|portrait|jacket|coat(?!\p{L})|moda|palto\p{L}*|paltar\p{L}*|poz\p{L}*|elbise\p{L}*|manken\p{L}*|мод[аеы]\p{L}*|модел\p{L}*|плать\p{L}*|портрет\p{L}*)(?:s|es)?(?!\p{L})/iu],
  ["chars", /(?<!\p{L})(character|robot|cartoon|animat\p{L}*|3d(?!\p{L})|cute|creature|dragon|mascot|personaj\p{L}*|cizgi\p{L}*|karakter\p{L}*|персонаж\p{L}*|мульт\p{L}*|робот\p{L}*)(?:s|es)?(?!\p{L})/iu],
  ["nature", /(?<!\p{L})(nature|mountain\p{L}*|forest|ocean|sea(?!\p{L})|beach|sunset|sunrise|eagle|wildlife|landscape|waterfall|desert|drone|travel\p{L}*|city(?!\p{L})|street|old town|səyahət\p{L}*|şəhər\p{L}*|küçə\p{L}*|şehir\p{L}*|sokak\p{L}*|город\p{L}*|улиц\p{L}*|təbiət|dağ\p{L}*|meşə\p{L}*|dəniz\p{L}*|doğa|orman\p{L}*|природ\p{L}*|гор[аыу]\p{L}*|лес\p{L}*|мор[еяю]\p{L}*|закат\p{L}*)(?:s|es)?(?!\p{L})/iu],
  ["fashion", /(?<!\p{L})(woman|women|man(?!\p{L})|girl|boy|people|person|qadın\p{L}*|kişi\p{L}*|qız\p{L}*|kadın\p{L}*|adam(?!\p{L})|insan\p{L}*|женщин\p{L}*|мужчин\p{L}*|девушк\p{L}*|люд\p{L}*)(?:s|es)?(?!\p{L})/iu],
];
export function guessCategory(prompt: string): string {
  for (const [cat, re] of CAT_RE) if (re.test(prompt)) return cat;
  return "other";
}
