export interface LocalizedText {
  uz: string;
  ru: string;
}

export interface CharacteristicValue {
  title: LocalizedText;
  value: string;
  skuValue: string;
}

export interface Characteristic {
  characteristicId: number;
  characteristicTitle: LocalizedText;
  characteristicValues: CharacteristicValue[];
}

export type Combo = { characteristic: Characteristic; value: CharacteristicValue }[];

export function combinations(characteristics: Characteristic[]): Combo[] {
  return characteristics.reduce<Combo[]>(
    (combos, characteristic) =>
      combos.flatMap((combo) =>
        characteristic.characteristicValues.map((value) => [...combo, { characteristic, value }]),
      ),
    [[]],
  );
}

/** Uzum yangi mahsulotda SKU nomini "SHOP-null-ЧЕРН-43" qilib qaytaradi. */
export function fillSkuTitle(template: string, productSku: string): string {
  return template.replace(/-null(?=-|$)/, `-${productSku}`);
}

/** SKU nomi oxiridagi qiymatlar ("ЧЕРН-43") qaysi xususiyatlarga tegishli ekanini topadi. */
export function comboForSku(skuTitle: string, prefix: string, combos: Combo[]): Combo | undefined {
  const suffix = skuTitle.slice(prefix.length).replace(/^-/, '');
  return combos.find((combo) =>
    permutations(combo.map((c) => c.value.skuValue)).some((p) => p.join('-') === suffix),
  );
}

function permutations(items: string[]): string[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

export function sameText(text: Partial<LocalizedText> | undefined | null, wanted: string): boolean {
  const w = wanted.trim().toLowerCase();
  return [text?.uz, text?.ru].some((t) => t?.trim().toLowerCase() === w);
}
