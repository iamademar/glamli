/**
 * Assistant markdown sanitisation — bold/code render; raw HTML (script, img with
 * onerror, javascript: links) is stripped by rehype-sanitize and never reaches
 * the DOM (master §4 "safe assistant text").
 */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";

import { Markdown } from "@/features/assistant/Markdown";

describe("Markdown", () => {
  it("renders bold and inline code", () => {
    const { container } = render(<Markdown text={"This is **bold** and `code`."} />);
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("code")?.textContent).toBe("code");
  });

  it("strips a raw <script> tag (no executable element survives)", () => {
    const { container } = render(<Markdown text={"before <script>alert(1)</script> after"} />);
    // The <script> element is removed entirely; any residual text is inert.
    expect(container.querySelector("script")).toBeNull();
    expect(container.innerHTML).not.toContain("<script");
  });

  it("strips an <img onerror=...> injection", () => {
    const { container } = render(<Markdown text={'<img src=x onerror="alert(1)">'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML).not.toContain("onerror");
  });

  it("does not produce a javascript: link", () => {
    const { container } = render(<Markdown text={"[click](javascript:alert(1))"} />);
    const anchor = container.querySelector("a");
    // The restricted schema strips anchors entirely (no `a` in allowed tags),
    // so no javascript: href can reach the DOM either way.
    expect(anchor).toBeNull();
    expect(container.innerHTML).not.toContain("javascript:");
  });
});
