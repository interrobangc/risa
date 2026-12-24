// One word of a shell line.
/** A word safe in a shell line as is, else single-quoted. */
export const sh = (s: string) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
