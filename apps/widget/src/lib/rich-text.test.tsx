import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "./rich-text";

const render = (content: string) => renderToStaticMarkup(<RichText content={content} />);

describe("RichText XSS safety (SC-019)", () => {
  it("renders an <img onerror> payload as inert text, not as an element", () => {
    const html = render("<img src=x onerror=alert(1)>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("renders <script> as text", () => {
    const html = render("<script>alert(1)</script>");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });

  it("keeps '5 < 10 dan 10 > 5' intact", () => {
    expect(render("5 < 10 dan 10 > 5")).toContain("5 &lt; 10 dan 10 &gt; 5");
  });

  it("never turns a javascript: URL into a link", () => {
    const html = render("[klik](javascript:alert(1)) javascript:alert(1)");
    expect(html).not.toMatch(/<a [^>]*href="javascript:/i);
  });
});
