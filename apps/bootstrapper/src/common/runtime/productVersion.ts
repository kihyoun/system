/** Stable product releases use a canonical MAJOR.MINOR.PATCH in VERSION. */
export function productVersion(text: string): string {
  const value = text.endsWith('\n') ? text.slice(0, -1) : text;

  if (
    value.length > 127 ||
    !/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(value)
  ) {
    throw Error('A canonical product VERSION is required.');
  }

  return value;
}
