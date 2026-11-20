import { escapeHtml, sanitizePlainText, truncate } from "./sanitize";

describe("sanitizePlainText", () => {
  it("keeps text that merely contains < or > (SC-019)", () => {
    expect(sanitizePlainText("5 < 10 dan 10 > 5")).toBe("5 < 10 dan 10 > 5");
    expect(sanitizePlainText("a<b dan c>d")).toBe("a<b dan c>d");
  });

  it("does not delete markup-looking input; it is stored verbatim and escaped on output", () => {
    const payload = "<img src=x onerror=alert(1)>";
    expect(sanitizePlainText(payload)).toBe(payload);
    expect(escapeHtml(payload)).toBe("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("strips non-printable control characters but keeps newlines and tabs", () => {
    const withControlChars = "Halo\x07 dunia\nbaris kedua\ttab\x1b";
    expect(sanitizePlainText(withControlChars)).toBe("Halo dunia\nbaris kedua\ttab");
  });

  it("trims surrounding whitespace", () => {
    expect(sanitizePlainText("   halo   ")).toBe("halo");
  });

  it("leaves ordinary text untouched", () => {
    expect(sanitizePlainText("Bagaimana cara daftar akun?")).toBe("Bagaimana cara daftar akun?");
  });
});

describe("escapeHtml", () => {
  it("escapes the HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
  it("leaves ordinary text alone", () => {
    expect(escapeHtml("Bagaimana cara daftar?")).toBe("Bagaimana cara daftar?");
  });
});

describe("truncate", () => {
  it("leaves short strings untouched", () => {
    expect(truncate("halo", 10)).toBe("halo");
  });

  it("truncates long strings and appends an ellipsis", () => {
    expect(truncate("halo dunia", 4)).toBe("halo…");
  });
});
