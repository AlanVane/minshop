import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { I18n } from "../../i18n/core";
import type { Page } from "./db";
import { savePageBody, saveWarning, type SaveResult } from "./save";

const i18n = {
  t: (key: string, params?: Record<string, unknown>) =>
    `${key}:${params?.count ?? ""}`,
  th: (key: string, params?: Record<string, unknown>) =>
    `${key}:${params?.count ?? ""}`,
  intl: undefined,
} as unknown as I18n;

function page(overrides: Partial<Page> = {}): Page {
  return {
    id: 1,
    title: "About",
    slug: "about",
    body_markdown: "",
    published: 0,
    layout: "standard",
    public_id: "page_aaaaaaaaaa",
    created_at: "2026-01-01 00:00:00",
    updated_at: "2026-01-01 00:00:00",
    ...overrides,
  };
}

interface FakeState {
  media: Array<{ id: number; image_key: string }>;
  claimableIds: Set<number>;
  pageMedia: Set<number>;
  page: Page;
  recordedBatches: number;
}

function fakeD1(initial: Partial<FakeState> = {}) {
  const state: FakeState = {
    media: [],
    claimableIds: new Set(),
    pageMedia: new Set(),
    page: page(),
    recordedBatches: 0,
    ...initial,
  };

  const prepare = (sql: string) => {
    let binds: unknown[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        binds = args;
        return stmt;
      },
      async all() {
        if (sql.startsWith("SELECT * FROM media WHERE image_key IN")) {
          const keys = new Set(binds as string[]);
          return {
            results: state.media.filter((m) => keys.has(m.image_key)),
          };
        }
        return { results: [] };
      },
      async run() {
        if (sql.startsWith("DELETE FROM page_media")) {
          state.pageMedia.clear();
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO page_media")) {
          // ?1 = pageId, rest = media ids
          const ids = binds.slice(1) as number[];
          for (const id of ids) {
            const exists =
              state.claimableIds.has(id) &&
              state.media.some((m) => m.id === id);
            if (exists) state.pageMedia.add(id);
          }
          return { meta: { changes: ids.length } };
        }
        if (sql.startsWith("UPDATE pages")) {
          const id = binds[0] as number;
          const title = binds[1] as string;
          const slug = binds[2] as string;
          const body = binds[3] as string;
          const layout = binds[4] as string;
          const expectedCount = binds[5] as number;
          const okValue = binds[6] as number;
          const blockedValue = binds[7] as number;
          if (state.page.id === id) {
            state.page = {
              ...state.page,
              title,
              slug,
              body_markdown: body,
              layout,
              published:
                state.pageMedia.size === expectedCount ? okValue : blockedValue,
            };
          }
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
      async first<T>() {
        if (sql.startsWith("SELECT published FROM pages WHERE id = ?")) {
          const id = binds[0] as number;
          return (
            state.page.id === id ? { published: state.page.published } : null
          ) as T | null;
        }
        return null as T | null;
      },
    };
    return stmt;
  };

  const db = {
    prepare,
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      state.recordedBatches += 1;
      const out = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
  return { db: db as unknown as D1Database, state };
}

const bodyWith = (...keys: string[]) =>
  keys.map((k) => `![img](/images/${k})`).join("\n\n");

describe("saveWarning", () => {
  const result = (overrides: Partial<SaveResult> = {}): SaveResult => ({
    unresolved: [],
    publishRefused: false,
    published: 0,
    ...overrides,
  });

  it("returns an empty string when everything resolved", () => {
    expect(saveWarning(result(), i18n)).toBe("");
  });

  it("reports a refused publish", () => {
    expect(
      saveWarning(
        result({ unresolved: ["a"], publishRefused: true, published: 0 }),
        i18n,
      ),
    ).toBe("adminContent.save.publishRefused:1");
  });

  it("reports a live page with broken images", () => {
    expect(
      saveWarning(
        result({ unresolved: ["a", "b"], publishRefused: false, published: 1 }),
        i18n,
      ),
    ).toBe("adminContent.save.liveBroken:2");
  });

  it("reports a draft saved with missing images", () => {
    expect(
      saveWarning(
        result({ unresolved: ["a"], publishRefused: false, published: 0 }),
        i18n,
      ),
    ).toBe("adminContent.save.draftMissing:1");
  });

  it("pluralizes through the real English catalog", () => {
    const warning = saveWarning(
      result({ unresolved: ["a", "b"], published: 0 }),
    );
    expect(warning).toContain("2 images");
    const one = saveWarning(result({ unresolved: ["a"], published: 0 }));
    expect(one).toContain("1 image is");
  });
});

describe("savePageBody", () => {
  it("saves a draft even when referenced media is unresolved", async () => {
    const { db, state } = fakeD1({ page: page({ published: 0 }) });
    const result = await savePageBody(db, page({ published: 0 }), {
      title: "About",
      slug: "about",
      body_markdown: bodyWith("media/missing.png"),
      published: 0,
      layout: "standard",
    });
    expect(result).toEqual({
      unresolved: ["media/missing.png"],
      publishRefused: false,
      published: 0,
    });
    expect(state.page.body_markdown).toContain("/images/media/missing.png");
  });

  it("refuses publishing a draft that references missing media", async () => {
    const { db, state } = fakeD1({ page: page({ published: 0 }) });
    const result = await savePageBody(db, page({ published: 0 }), {
      title: "About",
      slug: "about",
      body_markdown: bodyWith("media/missing.png"),
      published: 1,
      layout: "standard",
    });
    expect(result).toEqual({
      unresolved: ["media/missing.png"],
      publishRefused: true,
      published: 0,
    });
    expect(state.page.published).toBe(0);
  });

  it("keeps an already-published page live when media goes missing", async () => {
    const { db } = fakeD1({ page: page({ published: 1 }) });
    const result = await savePageBody(db, page({ published: 1 }), {
      title: "About",
      slug: "about",
      body_markdown: bodyWith("media/missing.png"),
      published: 1,
      layout: "standard",
    });
    expect(result).toEqual({
      unresolved: ["media/missing.png"],
      publishRefused: false,
      published: 1,
    });
  });

  it("honours an explicit unpublish even when media is missing", async () => {
    const { db, state } = fakeD1({ page: page({ published: 1 }) });
    const result = await savePageBody(db, page({ published: 1 }), {
      title: "About",
      slug: "about",
      body_markdown: bodyWith("media/missing.png"),
      published: 0,
      layout: "standard",
    });
    expect(result).toEqual({
      unresolved: ["media/missing.png"],
      publishRefused: false,
      published: 0,
    });
    expect(state.page.published).toBe(0);
  });

  it("claims resolved media and publishes in the same batch", async () => {
    const { db, state } = fakeD1({
      page: page({ published: 0 }),
      media: [{ id: 9, image_key: "media/photo.png" }],
      claimableIds: new Set([9]),
    });
    const result = await savePageBody(db, page({ published: 0 }), {
      title: "About",
      slug: "about",
      body_markdown: bodyWith("media/photo.png"),
      published: 1,
      layout: "standard",
    });
    expect(result).toEqual({
      unresolved: [],
      publishRefused: false,
      published: 1,
    });
    expect([...state.pageMedia]).toEqual([9]);
    expect(state.page.published).toBe(1);
  });

  it("refuses the publish when a claim loses to a concurrent media delete", async () => {
    const { db, state } = fakeD1({
      page: page({ published: 0 }),
      // Lookup returned the row, but the claimable set no longer has it —
      // exactly what a delete between lookup and the transaction produces.
      media: [{ id: 9, image_key: "media/photo.png" }],
      claimableIds: new Set(),
    });
    const result = await savePageBody(db, page({ published: 0 }), {
      title: "About",
      slug: "about",
      body_markdown: bodyWith("media/photo.png"),
      published: 1,
      layout: "standard",
    });
    expect(result).toEqual({
      unresolved: [],
      publishRefused: true,
      published: 0,
    });
    expect(state.pageMedia.size).toBe(0);
  });
});
