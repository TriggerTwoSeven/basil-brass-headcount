const SYNONYMS: Record<string, string> = {
  veg: "vegetarian",
  vegetarian: "vegetarian",
  "pure veg": "vegetarian",
  "pure vegetarian": "vegetarian",
  veggie: "vegetarian",
  vegan: "vegan",
  jain: "jain",
  "gluten free": "gluten-free",
  "gluten-free": "gluten-free",
  gf: "gluten-free",
  celiac: "gluten-free",
  coeliac: "gluten-free",
  "dairy free": "dairy-free",
  "dairy-free": "dairy-free",
  "lactose intolerant": "dairy-free",
  halal: "halal",
  kosher: "kosher",
  "nut allergy": "nut allergy",
  "nut-free": "nut allergy",
  "peanut allergy": "nut allergy",
  "no onion garlic": "no onion/garlic",
  "no onion/garlic": "no onion/garlic",
  "eggless": "eggless",
  "no egg": "eggless",
  pescatarian: "pescatarian",
};

const NONE = new Set(["", "none", "no", "nil", "n/a", "na", "nothing", "no restrictions", "no requirements", "anything", "any"]);

export function normaliseDietary(raw: string): string | null {
  const s = raw.toLowerCase().replace(/[.,;!]+$/g, "").replace(/\s+/g, " ").trim();
  if (NONE.has(s)) return null;
  return SYNONYMS[s] ?? s.slice(0, 40);
}
