import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  createDraft,
  deletePage,
  getPage,
  getPageByPublicId,
  getPublishedPageBySlug,
  listPages,
  listPublishedPageLinks,
  listPublishedPageOptions,
  listPublishedPages,
  MAX_FOOTER_PAGE_LINKS,
  updatePage,
} from "./db";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO media (id, image_key, original_name) VALUES (1, 'media/hero.png', 'hero.png');
      INSERT INTO pages (id, title, slug, body_markdown, published, layout, public_id, updated_at)
        VALUES
          (1, 'Zebra', 'zebra', '# Zebra', 1, 'standard', 'page_aaaaaaaaaa', '2026-01-01 10:00:00'),
          (2, 'About', 'about', '# About', 1, 'wide', 'page_bbbbbbbbbb', '2026-01-03 10:00:00'),
          (3, 'Draft', 'draft', '# Draft', 0, 'standard', 'page_cccccccccc', '2026-01-02 10:00:00'),
          (4, 'alpha', 'alpha', '# alpha', 1, 'standard', 'page_dddddddddd', '2026-01-02 10:00:00');
      INSERT INTO page_media (page_id, media_id) VALUES (2, 1);
    `,
  });
}

describe("pages/db reads", () => {
  it("reads a page by id, public id, and published slug", async () => {
    const fake = seeded();
    expect((await getPage(fake.db, 2))?.title).toBe("About");
    expect(await getPage(fake.db, 999)).toBeNull();
    expect((await getPageByPublicId(fake.db, "page_bbbbbbbbbb"))?.id).toBe(2);
    expect(await getPageByPublicId(fake.db, "page_missing000")).toBeNull();
    expect((await getPublishedPageBySlug(fake.db, "about"))?.id).toBe(2);
    expect(await getPublishedPageBySlug(fake.db, "draft")).toBeNull();
    expect(await getPublishedPageBySlug(fake.db, "nope")).toBeNull();
    fake.close();
  });

  it("lists admin pages including drafts, newest activity first", async () => {
    const fake = seeded();
    const pages = await listPages(fake.db);
    expect(pages.map((p) => p.id)).toEqual([2, 4, 3, 1]);
    fake.close();
  });

  it("lists published links in case-insensitive title order", async () => {
    const fake = seeded();
    expect(await listPublishedPageLinks(fake.db)).toEqual([
      { title: "About", slug: "about" },
      { title: "alpha", slug: "alpha" },
      { title: "Zebra", slug: "zebra" },
    ]);
    fake.close();
  });

  it("caps footer links at MAX_FOOTER_PAGE_LINKS but sitemap pages are uncapped", async () => {
    const fake = createFakeD1();
    for (let i = 1; i <= MAX_FOOTER_PAGE_LINKS + 2; i++) {
      await fake.db
        .prepare("INSERT INTO pages (title, slug, published) VALUES (?, ?, 1)")
        .bind(`Page ${String(i).padStart(2, "0")}`, `page-${i}`)
        .run();
    }
    expect(await listPublishedPageLinks(fake.db)).toHaveLength(
      MAX_FOOTER_PAGE_LINKS,
    );
    expect(await listPublishedPages(fake.db)).toHaveLength(
      MAX_FOOTER_PAGE_LINKS + 2,
    );
    fake.close();
  });

  it("listPublishedPages includes updated_at and excludes drafts", async () => {
    const fake = seeded();
    const pages = await listPublishedPages(fake.db);
    expect(pages).toEqual([
      { title: "About", slug: "about", updated_at: "2026-01-03 10:00:00" },
      { title: "alpha", slug: "alpha", updated_at: "2026-01-02 10:00:00" },
      { title: "Zebra", slug: "zebra", updated_at: "2026-01-01 10:00:00" },
    ]);
    fake.close();
  });

  it("listPublishedPageOptions returns published picker rows only", async () => {
    const fake = seeded();
    expect(await listPublishedPageOptions(fake.db)).toEqual([
      { id: 2, public_id: "page_bbbbbbbbbb", title: "About" },
      { id: 4, public_id: "page_dddddddddd", title: "alpha" },
      { id: 1, public_id: "page_aaaaaaaaaa", title: "Zebra" },
    ]);
    fake.close();
  });
});

describe("pages/db fallbacks", () => {
  const emptyResultsDb = () =>
    ({
      prepare() {
        const stmt = {
          bind() {
            return stmt;
          },
          async all() {
            return {};
          },
          async first() {
            return null;
          },
          async run() {
            return {};
          },
        };
        return stmt;
      },
      async batch() {
        return [];
      },
    }) as unknown as D1Database;

  it("returns empty lists when D1 omits the results field", async () => {
    const db = emptyResultsDb();
    expect(await listPages(db)).toEqual([]);
    expect(await listPublishedPageLinks(db)).toEqual([]);
    expect(await listPublishedPages(db)).toEqual([]);
    expect(await listPublishedPageOptions(db)).toEqual([]);
  });

  it("createDraft throws when the insert returns no row", async () => {
    await expect(
      createDraft(emptyResultsDb(), "Title", "title"),
    ).rejects.toThrow("page insert returned no row");
  });
});

describe("pages/db writes", () => {
  it("createDraft inserts an unpublished page with a page_ public id", async () => {
    const fake = createFakeD1();
    const id = await createDraft(fake.db, "New Page", "new-page");
    const row = await getPage(fake.db, id);
    expect(row).toMatchObject({
      title: "New Page",
      slug: "new-page",
      published: 0,
      layout: "standard",
    });
    expect(row?.public_id).toMatch(/^page_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);
    fake.close();
  });

  it("updatePage writes fields and bumps updated_at", async () => {
    const fake = seeded();
    await updatePage(fake.db, 1, {
      title: "Renamed",
      slug: "renamed",
      body_markdown: "new body",
      published: 1,
      layout: "narrow",
    });
    const row = await getPage(fake.db, 1);
    expect(row).toMatchObject({
      title: "Renamed",
      slug: "renamed",
      body_markdown: "new body",
      published: 1,
      layout: "narrow",
    });
    expect(row?.updated_at).not.toBe("2026-01-01 10:00:00");
    fake.close();
  });

  it("deletePage removes media associations but keeps the media and other pages", async () => {
    const fake = seeded();
    await deletePage(fake.db, 2);
    expect(await getPage(fake.db, 2)).toBeNull();
    expect(
      await fake.db
        .prepare("SELECT COUNT(*) AS n FROM page_media")
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(
      await fake.db
        .prepare("SELECT COUNT(*) AS n FROM media")
        .first<{ n: number }>(),
    ).toEqual({ n: 1 });
    expect(await getPage(fake.db, 1)).not.toBeNull();
    fake.close();
  });
});
