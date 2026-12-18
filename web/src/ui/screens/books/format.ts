/** Library shelf tag: "AUD" over the first three letters of the author's surname, like a call number. */
export function callNumber(retailerLabel: string, authors: string): { shelf: string; mark: string } {
  const first = authors.split(/,|&| and /)[0]?.trim() ?? "";
  const surname = first.split(/\s+/).filter(Boolean).pop() ?? "";
  const letters = surname.normalize("NFD").replace(/[^A-Za-z]/g, "");
  return { shelf: retailerLabel.slice(0, 3).toUpperCase(), mark: (letters.slice(0, 3) || "—").toUpperCase() };
}
