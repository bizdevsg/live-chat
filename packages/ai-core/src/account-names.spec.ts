import { normalizeAccountNames, stripLegacyAccountNames } from "./account-names";

describe("normalizeAccountNames", () => {
  it.each([
    ["Minimum deposit akun prime berapa?", "Minimum deposit akun mini berapa?"],
    ["AKUN PRIME", "AKUN MINI"],
    ["Akun Reguler komisinya?", "Akun Standard komisinya?"],
    ["akun regular marginnya?", "akun standard marginnya?"],
    ["Akun Reguler Bilateral", "Akun Standard Bilateral"],
    ["prime account fee?", "mini account fee?"],
    ["regular account fee?", "standard account fee?"],
    ["Beda akun  prime dan akun reguler apa?", "Beda akun  mini dan akun standard apa?"],
  ])("%s", (input, expected) => {
    expect(normalizeAccountNames(input)).toBe(expected);
  });

  it("leaves unrelated words and the new names alone", () => {
    for (const text of ["Solid Prime AI siap membantu", "email regular saja", "akun mini dan akun standard", "akun micro", "reguler saja"]) {
      expect(normalizeAccountNames(text)).toBe(text);
    }
  });
});

describe("stripLegacyAccountNames", () => {
  it("collapses 'Akun Mini (Akun Prime)' instead of duplicating the name", () => {
    expect(stripLegacyAccountNames("Di Akun Mini (Akun Prime) ada Gold.")).toBe("Di Akun Mini ada Gold.");
    expect(stripLegacyAccountNames("Akun Standard (Akun Reguler) minimal 1 lot")).toBe("Akun Standard minimal 1 lot");
  });

  it("renames legacy names in customer-facing text", () => {
    const out = stripLegacyAccountNames("Akun Prime setoran Rp5.000.000, Akun Reguler Rp100.000.000.");
    expect(out).toBe("Akun Mini setoran Rp5.000.000, Akun Standard Rp100.000.000.");
    expect(out).not.toMatch(/prime|reguler/i);
  });
});
