/** Decodes a percent-encoded cookie part, keeping it raw if it isn't valid */
const decode = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/**
 * The cookies in `str` (a `Cookie` header or `document.cookie`) by name.
 * Never throws: any cookie on the domain reaches every request, so one
 * malformed cookie must not fail them all. Parts without `=` are skipped, a
 * value is everything after the first `=`, and a value that isn't valid
 * percent-encoding is kept as is.
 */
export const parseCookie = (str: string): { [name: string]: string } =>
  Object.fromEntries(
    str.split(";").flatMap((part) => {
      const separator = part.indexOf("=");
      if (separator === -1) return [];
      const name = decode(part.slice(0, separator).trim());
      return name ? [[name, decode(part.slice(separator + 1).trim())]] : [];
    }),
  );
