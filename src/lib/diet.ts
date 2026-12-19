/**
 * Heuristic dietary engine.
 *
 * NOT AN ALLERGEN GUARANTEE. It matches keywords in ingredient names; it knows
 * nothing about brands, cross-contamination or ingredients nobody wrote down.
 * Where a name is ambiguous it leans towards reporting a problem.
 */
import { containsPhrase, lookup, simplify, toMatchable } from './text.js';

export type NeedType = 'diet' | 'allergy' | 'dislike';

interface Group {
  /** Phrases that put an ingredient in the group. */
  keywords: string[];
  /** Phrases removed from the name before looking for keywords ("coconut milk"). */
  exceptions: string[];
  /** Qualifiers that cancel the keyword following them ("vegan" butter). */
  qualifiers: string[];
}

const list = (text: string): string[] =>
  text.split(',').map(toMatchable).filter(Boolean).sort((a, b) => b.length - a.length);

const group = (keywords: string, exceptions = '', qualifiers = ''): Group => ({
  keywords: list(keywords),
  exceptions: list(exceptions),
  qualifiers: list(qualifiers),
});

const PLANT = 'vegan, plant based, meatless, meat free, vegetarian, veggie, beyond, impossible, mock';

const TREE_NUTS = `almond, cashew, walnut, pecan, pistachio, hazelnut, macadamia, chestnut, praline,
  marzipan, frangipane, nutella, amaretti, pesto, baklava`;
const NOT_NUTS = 'nut meg, butter nut, coco nut, water chestnut, tiger nut, dough nut';

const GROUPS = {
  meat: group(
    `meat, beef, pork, chicken, turkey, lamb, mutton, veal, duck, goose, venison, rabbit, goat, quail,
     bacon, ham, gammon, prosciutto, pancetta, guanciale, salami, pepperoni, chorizo, nduja, mortadella,
     sausage, bratwurst, kielbasa, frankfurter, hot dog, hamburger, meatball, mince, steak, brisket,
     oxtail, rib, liver, foie gras, gelatin, gelatine, lard, suet, tallow, bone broth, poultry, bolognese`,
    `goat cheese, goat milk, goat yogurt, goat butter, duck egg, goose egg, quail egg, chicken egg,
     turkey egg, beef tomato, lamb lettuce, coconut meat, crab meat, lobster meat, clam meat,
     mussel meat, tuna steak, salmon steak, cod steak, swordfish steak, halibut steak, fish steak,
     cauliflower steak, cabbage steak, steak sauce, steak seasoning, chicken seasoning,
     poultry seasoning, rib seasoning, celery rib, rib celery, cod liver oil, hamburger bun, hot dog bun,
     chicken of the wood, soy mince, soya mince, quorn mince, soy chorizo, tofu sausage`,
    PLANT,
  ),
  fish: group(
    `fish, seafood, salmon, tuna, cod, haddock, halibut, anchovy, sardine, mackerel, trout, tilapia,
     sea bass, seabass, snapper, herring, kipper, swordfish, catfish, monkfish, eel, pollock, hake,
     plaice, caviar, roe, bonito, dashi, surimi, worcestershire, caesar dressing`,
    '',
    `${PLANT}, fish free`,
  ),
  shellfish: group(
    `shellfish, seafood, shrimp, prawn, crab, lobster, crayfish, langoustine, clam, mussel, oyster,
     scallop, cockle, whelk, squid, calamari, octopus, cuttlefish`,
    `oyster mushroom, lobster mushroom, crab mushroom, crab apple, oyster cracker`,
    `${PLANT}, shellfish free`,
  ),
  dairy: group(
    `dairy, milk, cheese, butter, cream, yogurt, yoghurt, ghee, whey, casein, lactose, buttermilk,
     custard, curd, kefir, paneer, mozzarella, cheddar, parmesan, parmigiano, pecorino, feta, ricotta,
     mascarpone, brie, camembert, gouda, gruyere, emmental, edam, halloumi, provolone, manchego,
     gorgonzola, stilton, burrata, queso, monterey jack, creme fraiche, half and half, dulce de leche,
     bechamel, alfredo, pesto, nutella`,
    `coconut milk, coconut cream, coconut yogurt, coconut yoghurt, coconut butter, cream of coconut,
     almond milk, oat milk, oat cream, soy milk, soya milk, soy cream, soya cream, soy yogurt,
     soya yogurt, soy yoghurt, soya yoghurt, rice milk, cashew milk, cashew cream, hazelnut milk,
     hemp milk, pea milk, nut milk, peanut butter, almond butter, cashew butter, hazelnut butter,
     nut butter, seed butter, sunflower butter, tahini butter, apple butter, cocoa butter, shea butter,
     butter bean, butter lettuce, butter nut, cream of tartar, cream tartar, bean curd, tofu curd,
     milk thistle`,
    'dairy free, non dairy, milk free, vegan, plant based',
  ),
  egg: group(
    `egg, mayonnaise, mayo, aioli, meringue, hollandaise, bearnaise, custard, brioche, tartare sauce`,
    'egg plant, flax egg, chia egg, egg replacer',
    'egg free, eggless, vegan, plant based',
  ),
  honey: group('honey, beeswax, royal jelly', 'honey dew, honey mushroom', 'vegan'),
  gluten: group(
    `gluten, wheat, flour, bread, breadcrumb, flatbread, cornbread, gingerbread, shortbread, sourdough,
     panko, crouton, toast, bun, bagel, baguette, ciabatta, focaccia, brioche, croissant, muffin, naan,
     pita, pitta, chapati, roti, tortilla, wrap, pasta, spaghetti, penne, macaroni, fusilli, rigatoni,
     farfalle, lasagna, lasagne, fettuccine, linguine, tagliatelle, ravioli, tortellini, orzo, gnocchi,
     noodle, ramen, udon, soba, couscous, bulgur, semolina, spelt, farro, freekeh, barley, rye, triticale,
     malt, beer, ale, lager, stout, seitan, cracker, pretzel, biscuit, cookie, cake, pastry, filo, phyllo,
     pizza dough, pizza base, pie crust, soy sauce, teriyaki, hoisin, bechamel, wonton, dumpling wrapper`,
    `rice flour, almond flour, coconut flour, corn flour tortilla, corn flour, maize flour, masa flour,
     chickpea flour, gram flour, buckwheat flour, buckwheat noodle, tapioca flour, potato flour, oat flour,
     cassava flour, sorghum flour, millet flour, quinoa flour, teff flour, lentil flour, arrowroot flour,
     soy flour, peanut flour, rice noodle, glass noodle, cellophane noodle, shirataki noodle, kelp noodle,
     zucchini noodle, courgette noodle, rice pasta, corn pasta, lentil pasta, chickpea pasta,
     quinoa pasta, buckwheat pasta, corn tortilla, tortilla chip, rice cracker, rice cake, rice wrap,
     lettuce wrap, fish cake, crab cake, ginger beer, root beer, ginger ale`,
    'gluten free',
  ),
  treeNut: group(
    `nut, ${TREE_NUTS}`,
    `peanut, ground nut, ${NOT_NUTS}`,
    'nut free',
  ),
  peanut: group(
    'peanut, groundnut, ground nut, satay, nut, trail mix',
    `pine nut, brazil nut, cashew nut, macadamia nut, pecan nut, pistachio nut, hazel nut, kola nut,
     almond nut, ${NOT_NUTS}`,
    'peanut free, nut free',
  ),
  soy: group(
    `soy, soya, soybean, tofu, tempeh, edamame, miso, tamari, natto, bean curd, teriyaki, hoisin,
     textured vegetable protein, tvp`,
    '',
    'soy free, soya free',
  ),
  sesame: group(
    'sesame, tahini, hummus, houmous, halva, halvah, zaatar, gomasio, benne, furikake',
    '',
    'sesame free',
  ),
  pork: group(
    `pork, bacon, ham, gammon, prosciutto, pancetta, guanciale, salami, pepperoni, chorizo, nduja,
     mortadella, lard, bratwurst, kielbasa`,
    `turkey bacon, beef bacon, duck bacon, lamb bacon, turkey ham, chicken ham, beef salami,
     turkey salami, beef pepperoni, turkey pepperoni, beef chorizo, chicken chorizo, soy chorizo`,
    `${PLANT}, pork free, halal, kosher`,
  ),
  alcohol: group(
    `alcohol, wine, beer, ale, lager, stout, vodka, rum, gin, whisky, whiskey, bourbon, brandy, cognac,
     sherry, port wine, vermouth, marsala, sake, mirin, liqueur, tequila, champagne, prosecco, hard cider,
     amaretto, kahlua, schnapps`,
    `wine vinegar, sherry vinegar, champagne vinegar, beer vinegar, malt vinegar, ginger beer,
     root beer, ginger ale, wine gum`,
    'alcohol free, non alcoholic, halal',
  ),
} satisfies Record<string, Group>;

type GroupName = keyof typeof GROUPS;

const matchers = new Map<GroupName, (matchable: string) => boolean>(
  (Object.keys(GROUPS) as GroupName[]).map((name) => {
    const { keywords, exceptions, qualifiers } = GROUPS[name] as Group;
    const alternatives = (phrases: string[]) => `(?:${phrases.join('|')})`;
    const removals: RegExp[] = [];
    if (qualifiers.length > 0) {
      const qualifier = alternatives(qualifiers);
      // "gluten free plain flour": allow up to two words between qualifier and keyword, but
      // never cross "or"/"and", so "vegan or regular butter" still counts as butter.
      removals.push(
        new RegExp(
          `\\b${qualifier}(?: (?!or |and )[^ ]+){0,2}? ${alternatives(keywords)}(?: ${alternatives(keywords)})*(?= |$)`,
          'g',
        ),
        new RegExp(`\\b${qualifier}(?= |$)`, 'g'),
      );
    }
    if (exceptions.length > 0) {
      removals.push(new RegExp(`\\b${alternatives(exceptions)}(?= |$)`, 'g'));
    }
    const match = (matchable: string): boolean => {
      // "|" marks the gap so that words either side of a removal never join into a phrase.
      const remaining = removals.reduce((text, pattern) => text.replace(pattern, '|'), matchable);
      return remaining
        .split('|')
        .some((part) => keywords.some((keyword) => containsPhrase(part.trim(), keyword)));
    };
    return [name, match];
  }),
);

const inGroups = (ingredient: string, groups: readonly GroupName[]): boolean => {
  const matchable = toMatchable(ingredient);
  return groups.some((name) => matchers.get(name)!(matchable));
};

// ---------------------------------------------------------------------------
// Diets

/** Diets that can be inferred: an ingredient in any listed group breaks them. */
const INFERRED_DIETS: Record<string, readonly GroupName[]> = {
  vegetarian: ['meat', 'fish', 'shellfish'],
  vegan: ['meat', 'fish', 'shellfish', 'dairy', 'egg', 'honey'],
  pescatarian: ['meat'],
  'gluten-free': ['gluten'],
  'dairy-free': ['dairy'],
  'nut-free': ['treeNut', 'peanut'],
  'egg-free': ['egg'],
};

/** Diets that must be declared, though ingredients can still contradict them. */
const DECLARED_DIETS: Record<string, readonly GroupName[]> = {
  halal: ['pork', 'alcohol'],
  kosher: ['pork', 'shellfish'],
};

const CONTRADICTIONS: Record<string, readonly GroupName[]> = { ...INFERRED_DIETS, ...DECLARED_DIETS };

const DIET_ALIASES: Record<string, string> = {
  veggie: 'vegetarian',
  'plant-based': 'vegan',
  pescetarian: 'pescatarian',
  celiac: 'gluten-free',
  coeliac: 'gluten-free',
  'lactose-free': 'dairy-free',
  'no-gluten': 'gluten-free',
  'no-dairy': 'dairy-free',
};

/** "Gluten Free" -> "gluten-free". Unknown diets pass through as slugs. */
export function normalizeDiet(name: string): string {
  const slug = simplify(name).replaceAll(' ', '-');
  return lookup(DIET_ALIASES, slug) ?? slug;
}

/** Ingredients that contradict a diet. Empty for diets the engine does not know. */
export function contradictions(diet: string, ingredients: string[]): string[] {
  const groups = lookup(CONTRADICTIONS, diet);
  return groups ? ingredients.filter((ingredient) => inGroups(ingredient, groups)) : [];
}

/** Inferred plus declared tags, minus any that the ingredients contradict. */
export function effectiveTags(ingredients: string[], declared: string[]): string[] {
  // An empty ingredient list proves nothing, so only declared tags apply.
  const inferred = ingredients.length > 0 ? Object.keys(INFERRED_DIETS) : [];
  const candidates = new Set([...inferred, ...declared.map(normalizeDiet)]);
  return [...candidates].filter((tag) => contradictions(tag, ingredients).length === 0).sort();
}

// ---------------------------------------------------------------------------
// Allergies and dislikes

const NEED_GROUPS: Record<string, readonly GroupName[]> = Object.fromEntries(
  (
    [
      ['dairy, milk, lactose', ['dairy']],
      ['gluten, wheat', ['gluten']],
      ['nut', ['treeNut', 'peanut']],
      ['tree nut', ['treeNut']],
      ['peanut, groundnut', ['peanut']],
      ['egg', ['egg']],
      ['fish', ['fish']],
      ['shellfish, crustacean, mollusc, mollusk', ['shellfish']],
      ['seafood', ['fish', 'shellfish']],
      ['soy, soya, soybean', ['soy']],
      ['sesame', ['sesame']],
      ['meat', ['meat']],
      ['pork', ['pork']],
      ['alcohol', ['alcohol']],
    ] as const
  ).flatMap(([names, groups]) => list(names).map((name) => [name, groups])),
);

/** Ingredients matching an allergy or dislike, by group if known, else literally. */
export function matchNeed(name: string, ingredients: string[]): string[] {
  const phrase = toMatchable(name).replace(/ (allergy|intolerance)$/, '');
  const groups = lookup(NEED_GROUPS, phrase);
  return ingredients.filter((ingredient) =>
    groups ? inGroups(ingredient, groups) : containsPhrase(toMatchable(ingredient), phrase),
  );
}

// ---------------------------------------------------------------------------
// Compatibility

export interface MemberNeed {
  userId: string;
  userName: string;
  type: NeedType;
  name: string;
}

export interface DietIssue {
  severity: 'conflict' | 'warning';
  userId: string;
  userName: string;
  type: NeedType;
  need: string;
  ingredients: string[];
  message: string;
}

export interface Compatibility {
  /** True when there are no conflicts. Warnings do not affect it. */
  compatible: boolean;
  issues: DietIssue[];
}

export function checkCompatibility(
  ingredients: string[],
  declaredTags: string[],
  needs: MemberNeed[],
): Compatibility {
  const tags = effectiveTags(ingredients, declaredTags);
  const issues: DietIssue[] = [];

  for (const need of needs) {
    const isDiet = need.type === 'diet';
    const diet = normalizeDiet(need.name);
    if (isDiet && tags.includes(diet)) continue;

    const matched = isDiet ? contradictions(diet, ingredients) : matchNeed(need.name, ingredients);
    if (!isDiet && matched.length === 0) continue;

    const found = matched.join(', ');
    let message: string;
    if (need.type === 'allergy') message = `${need.userName} is allergic to ${need.name}: ${found}`;
    else if (need.type === 'dislike') message = `${need.userName} dislikes ${need.name}: ${found}`;
    else if (matched.length > 0) message = `Not ${diet} for ${need.userName}: ${found}`;
    else message = `Not marked as ${diet} for ${need.userName}`;

    issues.push({
      severity: need.type === 'dislike' ? 'warning' : 'conflict',
      userId: need.userId,
      userName: need.userName,
      type: need.type,
      need: need.name,
      ingredients: matched,
      message,
    });
  }
  return { compatible: issues.every((issue) => issue.severity !== 'conflict'), issues };
}
