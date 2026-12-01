/** Identifier case helpers for Verse naming conventions. */

export const isPascalCase = (name: string): boolean => /^[A-Z][A-Za-z0-9]*$/.test(name);
export const isSnakeCase = (name: string): boolean => /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(name);

/** Split an identifier into words: `my_HUDElement2` → [my, HUD, Element2]. */
export function splitWords(name: string): string[] {
    return name
        .split('_')
        .flatMap((part) =>
            part
                .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
                .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
                .split(' '),
        )
        .filter((w) => w.length > 0);
}

export function toPascalCase(name: string): string {
    const words = splitWords(name);
    const allCaps = name === name.toUpperCase();
    return words
        .map((w) => {
            const keepAcronym = !allCaps && w.length <= 2 && w === w.toUpperCase();
            if (keepAcronym) return w;
            if (w === w.toUpperCase()) return w[0] + w.slice(1).toLowerCase();
            return w[0].toUpperCase() + w.slice(1);
        })
        .join('');
}

export function toSnakeCase(name: string): string {
    return splitWords(name)
        .map((w) => w.toLowerCase())
        .join('_');
}
