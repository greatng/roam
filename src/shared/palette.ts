export const palettes = [
  { id: "roam", english: "Roam", thai: "Roam", swatch: "#155b57" },
  { id: "frost", english: "Frost", thai: "ฟรอสต์", swatch: "#365e96" },
  { id: "dune", english: "Dune", thai: "เนินทราย", swatch: "#795220" },
  { id: "plum", english: "Plum", thai: "พลัม", swatch: "#694187" },
] as const;

export type Palette = (typeof palettes)[number]["id"];

const storageKey = "paikan-palette";
const listeners = new Set<(palette: Palette) => void>();

function resolve(value: string | null): Palette {
  return palettes.find(({ id }) => id === value)?.id ?? "roam";
}

function readPalette(): Palette {
  try {
    return resolve(localStorage.getItem(storageKey));
  } catch {
    return "roam";
  }
}

let current = readPalette();

function apply(palette: Palette) {
  current = palette;
  document.documentElement.dataset.palette = palette;
  for (const listener of listeners) listener(palette);
}

apply(current);

window.addEventListener("storage", (event) => {
  if (event.key === storageKey) apply(resolve(event.newValue));
  if (event.key === null) apply(readPalette());
});

export function getPalette(): Palette {
  return current;
}

export function setPalette(palette: Palette) {
  try {
    localStorage.setItem(storageKey, palette);
  } catch {
    // The current page can still use the selected palette.
  }
  apply(palette);
}

export function subscribePalette(listener: (palette: Palette) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
