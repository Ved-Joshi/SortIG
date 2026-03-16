import { scanSavedGrid } from "@/content/domAdapter";

describe("scanSavedGrid", () => {
  it("extracts reel cards from a saved-like grid", async () => {
    document.body.innerHTML = `
      <main>
        <section>
          <article aria-label="@chef Easy weeknight dinner ideas #dinner #mealprep">
            <a href="/reel/ABC123/">
              <img src="https://example.com/thumb.jpg" alt="Dinner reel" />
            </a>
          </article>
          <article aria-label="@design Interior ideas #homedecor">
            <a href="/p/XYZ987/">
              <img src="https://example.com/thumb2.jpg" alt="Decor post" />
            </a>
          </article>
        </section>
      </main>
    `;
    window.history.replaceState({}, "", "/ved/saved/all-posts/");

    const result = await scanSavedGrid({ type: "SCAN_SAVED", maxScrolls: 0 });

    expect(result.payload.items).toHaveLength(2);
    expect(result.payload.items[0]?.hashtags).toContain("#dinner");
    expect(result.warnings).toEqual([]);
  });

  it("keeps scanning while the page grows during scroll", async () => {
    document.body.innerHTML = `
      <main>
        <section id="grid">
          <article aria-label="@chef Pasta ideas #dinner">
            <a href="/reel/AAA111/"><img src="https://example.com/a.jpg" alt="Pasta" /></a>
          </article>
        </section>
      </main>
    `;
    window.history.replaceState({}, "", "/ved/saved/all-posts/");

    let scrollCalls = 0;
    const scroller = document.documentElement as HTMLElement;
    Object.defineProperty(document, "scrollingElement", {
      value: scroller,
      configurable: true,
    });
    Object.defineProperty(scroller, "clientHeight", {
      value: 1000,
      configurable: true,
    });
    let dynamicHeight = 1600;
    Object.defineProperty(scroller, "scrollHeight", {
      get: () => dynamicHeight,
      configurable: true,
    });
    Object.defineProperty(scroller, "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(scroller, "scrollTo", {
      value: ({ top }: { top: number }) => {
        scroller.scrollTop = top;
        scrollCalls += 1;
        if (scrollCalls === 1) {
          window.setTimeout(() => {
            dynamicHeight = 2600;
            document.querySelector("#grid")?.insertAdjacentHTML(
              "beforeend",
              `
                <article aria-label="@design Lamp ideas #decor">
                  <a href="/reel/BBB222/"><img src="https://example.com/b.jpg" alt="Lamp" /></a>
                </article>
              `,
            );
          }, 0);
        }
      },
      configurable: true,
    });

    const result = await scanSavedGrid({ type: "SCAN_SAVED", maxScrolls: 5, idleRounds: 2, pauseMs: 0 });

    expect(result.payload.items).toHaveLength(2);
    expect(result.payload.scrollCount).toBeGreaterThan(0);
  });

  it("uses an inner scroll container when the document itself is not the scroller", async () => {
    document.body.innerHTML = `
      <main id="main-scroller" style="height: 400px; overflow-y: auto;">
        <section id="grid">
          <article aria-label="@chef Pasta ideas #dinner">
            <a href="/reel/AAA111/"><img src="https://example.com/a.jpg" alt="Pasta" /></a>
          </article>
        </section>
      </main>
    `;
    window.history.replaceState({}, "", "/ved/saved/all-posts/");

    const main = document.getElementById("main-scroller") as HTMLElement;
    Object.defineProperty(main, "clientHeight", { value: 400, configurable: true });
    let dynamicHeight = 1100;
    Object.defineProperty(main, "scrollHeight", {
      get: () => dynamicHeight,
      configurable: true,
    });
    Object.defineProperty(main, "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(main, "scrollTo", {
      value: ({ top }: { top: number }) => {
        main.scrollTop = top;
        if (top > 900) {
          window.setTimeout(() => {
            dynamicHeight = 1800;
            document.querySelector("#grid")?.insertAdjacentHTML(
              "beforeend",
              `
                <article aria-label="@design Lamp ideas #decor">
                  <a href="/reel/BBB222/"><img src="https://example.com/b.jpg" alt="Lamp" /></a>
                </article>
              `,
            );
          }, 0);
        }
      },
      configurable: true,
    });

    const result = await scanSavedGrid({ type: "SCAN_SAVED", maxScrolls: 5, idleRounds: 2, pauseMs: 0 });

    expect(result.payload.items).toHaveLength(2);
    expect(result.warnings).toEqual([]);
  });

  it("can discover media links from role-link style wrappers", async () => {
    document.body.innerHTML = `
      <main>
        <article aria-label="@chef Quick pasta #dinner">
          <div role="link" href="/reel/ROLE123/">
            <img src="https://example.com/role.jpg" alt="Role link reel" />
          </div>
        </article>
      </main>
    `;
    window.history.replaceState({}, "", "/ved/saved/all-posts/");

    const result = await scanSavedGrid({ type: "SCAN_SAVED", maxScrolls: 0 });

    expect(result.payload.items).toHaveLength(1);
    expect(result.payload.items[0]?.canonicalUrl).toContain("/reel/ROLE123/");
  });
});
