import { toMatchable } from './text.js';

/** Shopping categories in the order you would walk the aisles. */
export const CATEGORIES = [
  'produce', 'meat & fish', 'dairy & eggs', 'bakery', 'pantry', 'spices & condiments',
  'frozen', 'drinks', 'household', 'other',
] as const;

export type Category = (typeof CATEGORIES)[number];

const KEYWORDS: Partial<Record<Category, string>> = {
  produce: `apple, apricot, artichoke, arugula, asparagus, aubergine, avocado, banana, basil,
    bean sprout, beet, beetroot, bell pepper, berry, blueberry, bok choy, broccoli, brussels sprout,
    cabbage, carrot, cauliflower, celery, chard, cherry, chili, chilli, chive, cilantro, clementine,
    coriander leaf, corn, corn on the cob, courgette, cress, cucumber, dill, eggplant, fennel, fig,
    garlic, ginger, grape, grapefruit, green bean, green onion, herb, jalapeno, kale, kiwi, leek,
    lemon, lemon juice, lemongrass, lettuce, lime, lime juice, mango, melon, mint, mushroom,
    nectarine, okra, onion, orange, papaya, parsley, parsnip, pea, peach, pear, pepper, pineapple,
    plum, pomegranate, potato, pumpkin, radish, raspberry, rocket, romaine, rosemary, salad, scallion,
    shallot, spinach, spring onion, squash, strawberry, sweet potato, sweetcorn, thyme, tomato,
    turnip, watercress, watermelon, yam, zucchini`,
  'meat & fish': `anchovy, bacon, beef, brisket, chicken, chicken breast, chicken thigh, chicken wing,
    chorizo, clam, cod, crab, duck, fish, haddock, halibut, ham, lamb, lobster, mackerel, meat,
    meatball, mince, mussel, octopus, oyster, pancetta, pepperoni, pork, prawn, prosciutto, salami,
    salmon, sardine, sausage, scallop, sea bass, seafood, shrimp, squid, steak, tilapia, trout, tuna,
    turkey, veal, venison`,
  'dairy & eggs': `almond milk, brie, butter, buttermilk, cheddar, cheese, cream, creme fraiche, egg,
    egg white, egg yolk, feta, ghee, gouda, halloumi, kefir, mascarpone, milk, mozzarella, oat milk,
    paneer, parmesan, pecorino, ricotta, sour cream, soy milk, soya milk, tofu, yoghurt, yogurt`,
  bakery: `bagel, baguette, bread, brioche, bun, burger bun, cake, ciabatta, croissant, flatbread,
    focaccia, muffin, naan, pita, sourdough, tortilla, wrap`,
  pantry: `almond, baking powder, baking soda, barley, black bean, bean, breadcrumb, broth, bulgur,
    butter bean, canned tomato, cashew, cereal, chickpea, chocolate, chopped tomato, cocoa, cocoa butter,
    coconut, coconut cream, coconut milk, condensed milk, corn flour, cornflour, cornstarch, couscous,
    cracker, crushed tomato, evaporated milk, fettuccine, flour, golden syrup, granola, hazelnut, honey,
    jam, kidney bean, lasagna, lasagne, lentil, linguine, macaroni, maple syrup, molasses, noodle, nut,
    oat, oil, olive, orzo, panko, pasta, peanut, peanut butter, almond butter, pecan, penne, pistachio,
    polenta, puree, quinoa, raisin, ramen, rice, seed, semolina, spaghetti, split pea, stock,
    stock cube, sugar, syrup, tahini, tomato paste, tomato puree, tomato sauce, pasta sauce, vanilla,
    vanilla extract, walnut, yeast`,
  'spices & condiments': `allspice, bay leaf, black pepper, cardamom, cayenne, cayenne pepper,
    chili flake, chili powder, chilli flake, chilli powder, chutney, cinnamon, clove, coriander,
    cream of tartar, cumin, curry paste, curry powder, dressing, extract, fish sauce, flake, garam masala,
    garlic powder, ground ginger, hot sauce, hoisin, ketchup, mayo, mayonnaise, mirin, miso, mustard,
    nutmeg, onion powder, oregano, oyster sauce, paprika, peppercorn, pesto, powder, red pepper flake,
    relish, saffron, salsa, salt, sauce, seasoning, sesame seed, mustard seed, cumin seed, fennel seed,
    soy sauce, spice, sriracha, sumac, tamari, tabasco, turmeric, vinegar, white pepper, worcestershire,
    ground pepper`,
  frozen: `ice, ice cream, ice cube, sorbet`,
  drinks: `beer, coffee, cola, juice, lemonade, soda, sparkling water, tea, water, wine`,
  household: `aluminium foil, aluminum foil, baking paper, battery, bin bag, bleach, cling film,
    detergent, dish soap, foil, light bulb, napkin, paper towel, parchment paper, shampoo, soap,
    sponge, tissue, toilet paper, toothpaste, trash bag, washing up liquid`,
};

const LOOKUP: { phrase: string; category: Category }[] = Object.entries(KEYWORDS).flatMap(
  ([category, words]) =>
    words.split(',').map((word) => ({
      phrase: toMatchable(word),
      category: category as Category,
    })),
);

/**
 * Guesses a category. English ingredient names end with the head noun ("chicken
 * stock", "tomato paste"), so the right-most match wins, then the longest.
 */
export function categorize(name: string): Category {
  const text = ` ${toMatchable(name)} `;
  if (text.includes(' frozen ')) return 'frozen';
  let best: { category: Category; end: number; length: number } | undefined;
  for (const { phrase, category } of LOOKUP) {
    const start = text.lastIndexOf(` ${phrase} `);
    if (start === -1) continue;
    const end = start + phrase.length;
    if (!best || end > best.end || (end === best.end && phrase.length > best.length)) {
      best = { category, end, length: phrase.length };
    }
  }
  return best?.category ?? 'other';
}
