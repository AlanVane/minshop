import { describe, expect, it } from "vitest";
import { enI18n } from "../../i18n/core";
import { parseCategoryForm } from "./form";

function parse(entries: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return parseCategoryForm(form);
}

function data(entries: Record<string, string>) {
  const parsed = parse(entries);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.data;
}

describe("parseCategoryForm", () => {
  it("keeps a category indexable when the checkbox is submitted", () => {
    expect(data({ name: "Hats", robots_index: "1" }).robots_index).toBe(1);
  });

  it("marks a category noindex when the checkbox is absent", () => {
    expect(data({ name: "Hats" }).robots_index).toBe(0);
  });

  it("parses members_only, trims the name, and keeps a valid parent public id", () => {
    const parsed = data({
      name: "  Beanies  ",
      slug: "  beanies ",
      parent_id: "cat_0123456789",
      members_only: "1",
    });
    expect(parsed).toEqual({
      name: "Beanies",
      slugInput: "beanies",
      parentPublicId: "cat_0123456789",
      members_only: 1,
      robots_index: 0,
    });
  });

  it("accepts an omitted parent id", () => {
    expect(data({ name: "Hats" }).parentPublicId).toBeNull();
  });

  it("rejects a missing or blank name", () => {
    expect(parse({})).toEqual({
      error: enI18n.t("adminProducts.categoryForm.nameRequired"),
    });
    expect(parse({ name: "   " })).toEqual({
      error: enI18n.t("adminProducts.categoryForm.nameRequired"),
    });
  });

  it("rejects a numeric or wrongly scoped parent id", () => {
    expect(parse({ name: "Hats", parent_id: "1" })).toEqual({
      error: enI18n.t("adminProducts.categoryForm.invalidParent"),
    });
    expect(parse({ name: "Hats", parent_id: "page_0123456789" })).toEqual({
      error: enI18n.t("adminProducts.categoryForm.invalidParent"),
    });
  });
});
