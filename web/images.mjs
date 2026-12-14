// Game artwork from MrMarble's DRG Editor (https://github.com/MrMarble/drg-editor), © Ghost Ship Games.
export const resourceIcons = {
  credits: "credits", perks: "perks", scrip: "scrip",
  CORES: "cores", DATA: "data", ERROR: "error", PHAZ: "phazyonite",
  BISMOR: "bismor", CROPPA: "croppa", ENOR: "enor", JADIZ: "jadiz", MAGNITE: "magnite", UMANITE: "umanite",
  BARLEY: "barley", MALT: "malt", STARCH: "starch", YEAST: "yeast",
};
export const groupIcons = { currencies: "credits", minerals: "resources", brewing: "barley" };
export const pageIcons = {
  resources: "resources", progress: "level", forge: "forged", collection: "collection", armory: "gear", stats: "stats",
};
export const promotionEmblems = 18;

export function imagePath(name) {
  return `img/${name}.webp`;
}

export function dwarfImage(dwarf) {
  return imagePath(dwarf.toLowerCase());
}

export function promotionImage(rank) {
  return rank > 0 ? imagePath(`promotion/${Math.min(rank, promotionEmblems)}`) : null;
}
