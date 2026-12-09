/**
 * @module lib/build/html.ts
 * @description Reading built HTML as cf-page's minifier writes it, without
 * a parser: attributes quoted or not, and run together
 * (`href="/a?v=1"rel=icon`).
 */

/**
 * The value of attribute `name` among a tag's `attributes`, quoted or not;
 * `null` if absent. Only a whole attribute name counts: `src` is not found
 * in `data-src`.
 */
export const attributeValue = (
  attributes: string,
  name: string,
): string | null => {
  const match = new RegExp(
    `(?:^|[\\s"'])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
    "i",
  ).exec(attributes);
  return match ? (match[1] ?? match[2] ?? match[3]) : null;
};

/** Attribute `name` among a tag's `attributes`, with its value, removed */
export const withoutAttribute = (attributes: string, name: string): string =>
  attributes.replace(
    new RegExp(
      `(^|[\\s"'])${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'=<>\`]+)`,
      "i",
    ),
    "$1",
  );

/** A root-relative URL: same origin, unlike a protocol-relative `//host` */
export const ROOT_RELATIVE = /^\/(?!\/)/;
