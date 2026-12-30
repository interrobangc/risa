// The id of an entry of the ledger of the user's words (scheduling/ledger.ts): `p<n>`. It is in the base since
// landing, which scheduling asks and may not ask back, reads one from its command line too (RISA-5940).

/** The id of the ledger's entry number SEQ. */
export const ledgerId = (seq: number): string => `p${seq}`;

/** Whether TEXT is written as an entry's id; whether there is such an entry is the ledger's to say. */
export const isLedgerId = (text: string): boolean => /^p\d+$/.test(text);
